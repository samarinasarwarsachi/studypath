import { one, rows, tx } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';

/**
 * Per-user daily quota + global daily spending cap, both in PostgreSQL (a restart cannot reset them).
 *   reserve() - one transaction: +1 to the student's count AND reserve the estimated cost against the global cap.
 *               If either check fails the whole transaction rolls back, so nothing is half-counted.
 *   settle()  - idempotent (guarded by ai_requests.state): commits actual cost, optionally refunds the student's count.
 * Money is integer micro-USD. "USD per million tokens" is numerically equal to "micro-USD per token".
 * "A day" and the reset time follow config.ai.resetTimezone, for the quota and the global cap alike.
 */
const TZ = () => config.ai.resetTimezone;
const DAY = `(now() AT TIME ZONE $1::text)::date`;

export const usdToMicros = (usd: number) => Math.round(usd * 1_000_000);
export const costMicros = (inputTokens: number, outputTokens: number) => {
  const p = config.ai.pricing;
  return Math.ceil((Math.max(0, inputTokens) * p.inputPerMTokUsd + Math.max(0, outputTokens) * p.outputPerMTokUsd) * p.safetyFactor);
};

export const MESSAGES = {
  userQuota: "You've reached your daily AI chat limit. You can continue exploring your courses and return when your quota resets.",
  globalCap: 'The Study Assistant has reached its shared daily capacity for all students. Please try again after it resets.',
};

// The shared (all students) daily counter. Used by reserve() and reserveBackground() so both follow the same rules.
const SPEND_UPSERT = `INSERT INTO ai_spend_daily(usage_date, reserved_micros, request_count) VALUES ($1::date, $2, 1)
       ON CONFLICT (usage_date) DO UPDATE SET
         reserved_micros = ai_spend_daily.reserved_micros + EXCLUDED.reserved_micros,
         request_count   = ai_spend_daily.request_count + 1
         WHERE ai_spend_daily.reserved_micros + ai_spend_daily.spent_micros + EXCLUDED.reserved_micros <= $3
           AND ($4::int = 0 OR ai_spend_daily.request_count < $4::int)
       RETURNING usage_date`;

export type Reservation = { id: number; limit: number; remaining: number; resetsAt: string };

export async function getUsage(userId: string) {
  const r = await one(
    `WITH d AS (SELECT ${DAY} AS day)
     SELECT COALESCE(u.request_count, 0) AS used, ((d.day + 1)::timestamp AT TIME ZONE $1::text) AS resets_at
       FROM d LEFT JOIN ai_usage_daily u ON u.user_id = $2 AND u.usage_date = d.day`,
    [TZ(), userId],
  );
  const used = r?.used ?? 0;
  return { used, limit: config.ai.dailyLimit, remaining: Math.max(0, config.ai.dailyLimit - used), resets_at: new Date(r.resets_at).toISOString() };
}

export async function reserve(userId: string, estimateMicros: number): Promise<Reservation> {
  const cap = usdToMicros(config.ai.globalDailyCapUsd);
  return tx(async t => {
    const day = await t.one(
      `SELECT to_char(${DAY}, 'YYYY-MM-DD') AS d, ((${DAY} + 1)::timestamp AT TIME ZONE $1::text) AS resets_at`, [TZ()]);
    const resetsAt = new Date(day.resets_at).toISOString();

    // Fail early when this request alone could never fit (also guards the INSERT branch below, which has no WHERE).
    if (estimateMicros > cap) throw new HttpError(503, MESSAGES.globalCap, 'GLOBAL_CAP', { resets_at: resetsAt });

    const quota = await t.one(
      `INSERT INTO ai_usage_daily(user_id, usage_date, request_count) VALUES ($1, $2::date, 1)
       ON CONFLICT (user_id, usage_date) DO UPDATE SET request_count = ai_usage_daily.request_count + 1
         WHERE ai_usage_daily.request_count < $3
       RETURNING request_count`,
      [userId, day.d, config.ai.dailyLimit],
    );
    if (!quota) throw new HttpError(429, MESSAGES.userQuota, 'USER_QUOTA', { resets_at: resetsAt });

    // Atomic check-and-add: concurrent requests queue on the row lock and each re-evaluates the WHERE.
    const spend = await t.one(SPEND_UPSERT, [day.d, estimateMicros, cap, config.ai.globalDailyRequestLimit]);
    if (!spend) throw new HttpError(503, MESSAGES.globalCap, 'GLOBAL_CAP', { resets_at: resetsAt }); // rolls back quota +1

    const req = await t.one(
      `INSERT INTO ai_requests(user_id, usage_date, reserved_micros) VALUES ($1, $2::date, $3) RETURNING id`,
      [userId, day.d, estimateMicros],
    );
    return { id: req.id, limit: config.ai.dailyLimit, remaining: Math.max(0, config.ai.dailyLimit - quota.request_count), resetsAt };
  });
}

/**
 * Background provider calls (conversation summaries): they count against the global spending cap and the global
 * request limit (they really use free-tier quota) but NEVER against the student's own daily question quota.
 */
export async function reserveBackground(userId: string, estimateMicros: number): Promise<number> {
  const cap = usdToMicros(config.ai.globalDailyCapUsd);
  return tx(async t => {
    const day = await t.one(`SELECT to_char(${DAY}, 'YYYY-MM-DD') AS d`, [TZ()]);
    if (estimateMicros > cap) throw new HttpError(503, MESSAGES.globalCap, 'GLOBAL_CAP');
    if (!(await t.one(SPEND_UPSERT, [day.d, estimateMicros, cap, config.ai.globalDailyRequestLimit]))) throw new HttpError(503, MESSAGES.globalCap, 'GLOBAL_CAP');
    return (await t.one(`INSERT INTO ai_requests(user_id, usage_date, reserved_micros) VALUES ($1, $2::date, $3) RETURNING id`, [userId, day.d, estimateMicros])).id as number;
  });
}

export type Settlement = { state: 'completed' | 'refunded'; costMicros: number; inputTokens?: number; outputTokens?: number; refundQuota: boolean };

/** Returns false if the request was already settled, so a refund can never be applied twice. */
export async function settle(requestId: number, s: Settlement): Promise<boolean> {
  return tx(async t => {
    const r = await t.one(
      `UPDATE ai_requests SET state = $2, cost_micros = $3, input_tokens = $4, output_tokens = $5, settled_at = now()
        WHERE id = $1 AND state = 'reserved'
        RETURNING user_id, usage_date::text AS usage_date, reserved_micros`,
      [requestId, s.state, Math.round(s.costMicros), s.inputTokens ?? null, s.outputTokens ?? null],
    );
    if (!r) return false;
    await t.query(
      `UPDATE ai_spend_daily SET reserved_micros = GREATEST(0, reserved_micros - $2), spent_micros = spent_micros + $3
        WHERE usage_date = $1::date`,
      [r.usage_date, r.reserved_micros, Math.round(s.costMicros)],
    );
    if (s.refundQuota) {
      await t.query(
        `UPDATE ai_usage_daily SET request_count = GREATEST(0, request_count - 1) WHERE user_id = $1 AND usage_date = $2::date`,
        [r.user_id, r.usage_date],
      );
    }
    return true;
  });
}

/** Never throws: a failed refund must not hide the original error. The reconciliation job repairs it later. */
export async function safeSettle(requestId: number, s: Settlement): Promise<void> {
  try { await settle(requestId, s); }
  catch (err) { console.error(`[ai-budget] could not settle request ${requestId} (${(err as Error).name}); reconciliation will retry`); }
}

/**
 * Requests still 'reserved' long after any provider timeout were interrupted (crash, deploy). The student gets the
 * quota back; the global counter keeps the reserved estimate as spent, because the provider may have charged.
 */
export async function reconcileStaleReservations(olderThanMinutes = 10): Promise<number> {
  const stale = await rows(
    `SELECT id, reserved_micros FROM ai_requests
      WHERE state = 'reserved' AND created_at < now() - make_interval(mins => $1::int) ORDER BY id LIMIT 200`,
    [olderThanMinutes],
  );
  let fixed = 0;
  for (const r of stale) {
    try { if (await settle(r.id, { state: 'refunded', costMicros: r.reserved_micros, refundQuota: true })) fixed++; }
    catch (err) { console.error(`[ai-budget] reconcile failed for request ${r.id} (${(err as Error).name})`); }
  }
  return fixed;
}