export type ReliabilityStatus =
  | 'Not rated yet'
  | 'New sharer'
  | 'Highly reliable'
  | 'Mostly reliable'
  | 'Low reliability';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SEVEN_DAYS_MS = 7 * DAY_MS;

export function deliveredRequestScore(createdAt: Date | string, sentAt: Date | string): number {
  const created = new Date(createdAt).getTime();
  const sent = new Date(sentAt).getTime();
  if (!Number.isFinite(created) || !Number.isFinite(sent) || sent < created) return 0;
  const hours = (sent - created) / HOUR_MS;
  if (hours <= 24) return 100;
  if (hours <= 72) return 80;
  if (hours <= 168) return 50;
  return 30;
}

export type ReliabilityRequestInput = {
  status: 'pending' | 'accepted' | 'sent' | 'fulfilled' | 'rejected' | 'cancelled';
  created_at: Date | string;
  responded_at?: Date | string | null;
  cancelled_at?: Date | string | null;
  sent_at?: Date | string | null;
  rating?: 'right' | 'wrong' | null;
};

/** Pure counterpart of the SQL reliability scoring rules for a single request. */
export function scoreReliabilityRequest(
  request: ReliabilityRequestInput,
  now: Date | string = new Date(),
): number | null {
  const nowMs = new Date(now).getTime();
  const createdMs = new Date(request.created_at).getTime();
  if (!Number.isFinite(nowMs) || !Number.isFinite(createdMs) || createdMs > nowMs) return null;

  if (request.rating === 'wrong') return 0;
  if (request.rating === 'right' && request.sent_at) {
    return deliveredRequestScore(request.created_at, request.sent_at);
  }

  if (request.rating == null && request.sent_at) {
    const sentMs = new Date(request.sent_at).getTime();
    if (!Number.isFinite(sentMs)) return null;
    if (sentMs <= nowMs - SEVEN_DAYS_MS) {
      return deliveredRequestScore(request.created_at, request.sent_at);
    }
    // Delivered > 7 days after creation: already scored 0 for lateness while rating window is open.
    if (sentMs - createdMs > SEVEN_DAYS_MS) return 0;
    return null;
  }

  if (request.status === 'rejected') {
    if (!request.responded_at) return null;
    const rejectedMs = new Date(request.responded_at).getTime();
    return Number.isFinite(rejectedMs) && rejectedMs - createdMs > SEVEN_DAYS_MS ? 0 : null;
  }

  if (request.status === 'cancelled') {
    if (!request.cancelled_at) return null;
    const cancelledMs = new Date(request.cancelled_at).getTime();
    return Number.isFinite(cancelledMs) && cancelledMs - createdMs > SEVEN_DAYS_MS ? 0 : null;
  }

  if (
    (request.status === 'pending' || request.status === 'accepted' || request.status === 'sent') &&
    !request.sent_at &&
    createdMs <= nowMs - SEVEN_DAYS_MS
  ) {
    return 0;
  }

  return null;
}

export function reliabilityStatus(rated: number, pct: number | null): ReliabilityStatus {
  if (rated === 0 || pct === null) return 'Not rated yet';
  if (rated <= 2) return 'New sharer';
  if (pct >= 90) return 'Highly reliable';
  if (pct >= 70) return 'Mostly reliable';
  return 'Low reliability';
}

export type ReliabilityRequest = {
  id: number;
  requester_id: string;
  created_at: Date | string;
  score: number;
};

/** Pure counterpart of the SQL latest-3-per-requester / latest-20-overall policy. */
export function limitReliabilityRequests(requests: ReliabilityRequest[]): ReliabilityRequest[] {
  const newest = [...requests].sort((a, b) => {
    const time = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    return time || b.id - a.id;
  });
  const byRequester = new Map<string, number>();
  const threePerRequester: ReliabilityRequest[] = [];
  for (const request of newest) {
    const count = byRequester.get(request.requester_id) ?? 0;
    if (count >= 3) continue;
    byRequester.set(request.requester_id, count + 1);
    threePerRequester.push(request);
  }
  return threePerRequester.slice(0, 20);
}

/**
 * Query-time reliability for a sharer. A request becomes eligible at:
 * - immediately for an explicitly right/wrong rating;
 * - 7 days after delivery for a delivered, unrated file (unless already >7 days late,
 *   in which case it stays 0 while the 7-day rating window is still open);
 * - 7 days after request creation for an unresolved or sent-without-file request;
 * - rejected/cancelled strictly after 7 days from creation score 0; before/at 7 days are excluded.
 *
 * Latest 3 eligible requests are taken from each requester, then latest 20 overall.
 * This deliberately does not use membership points or the points pair cap.
 */
export const ratingJson = (owner: string, _resetAt?: string) =>
  `(select json_build_object(
       'rated', count(*)::int,
       'right', count(*) filter (where score > 0)::int,
       'pct',
         case when count(*) = 0 then null
              else round(avg(score))::int end,
       'status',
         case
           when count(*) = 0 then 'Not rated yet'
           when count(*) <= 2 then 'New sharer'
           when avg(score) >= 90 then 'Highly reliable'
           when avg(score) >= 70 then 'Mostly reliable'
           else 'Low reliability'
         end,
       'calculated_at', now(),
       'response_seconds',
         round(percentile_cont(0.5) within group (order by response_seconds))::int)
     from (
       select *, row_number() over (
         order by created_at desc, id desc
       )::int as overall_rank
       from (
         select *, row_number() over (
           partition by requester_id
           order by created_at desc, id desc
         )::int as requester_rank
         from (
           select rr.id,
                  rr.requester_id,
                  rr.created_at,
                  greatest(0, extract(epoch from (rr.sent_at - rr.created_at)))::int as response_seconds,
                  case
                    when rr.rating = 'wrong' then 0
                    when rr.rating = 'right' and rr.sent_at is not null then
                      case
                        when rr.sent_at < rr.created_at then 0
                        when extract(epoch from (rr.sent_at - rr.created_at)) <= 86400 then 100
                        when extract(epoch from (rr.sent_at - rr.created_at)) <= 259200 then 80
                        when extract(epoch from (rr.sent_at - rr.created_at)) <= 604800 then 50
                        else 30
                      end
                    when rr.rating is null and rr.sent_at is not null
                      and rr.sent_at <= now() - interval '7 days' then
                      case
                        when rr.sent_at < rr.created_at then 0
                        when extract(epoch from (rr.sent_at - rr.created_at)) <= 86400 then 100
                        when extract(epoch from (rr.sent_at - rr.created_at)) <= 259200 then 80
                        when extract(epoch from (rr.sent_at - rr.created_at)) <= 604800 then 50
                        else 30
                      end
                    when rr.rating is null and rr.sent_at is not null
                      and rr.sent_at > now() - interval '7 days'
                      and rr.sent_at - rr.created_at > interval '7 days' then 0
                    when rr.status = 'rejected'
                      and rr.responded_at is not null
                      and rr.responded_at - rr.created_at > interval '7 days' then 0
                    when rr.status = 'cancelled'
                      and (to_jsonb(rr)->>'cancelled_at') is not null
                      and (to_jsonb(rr)->>'cancelled_at')::timestamptz - rr.created_at > interval '7 days' then 0
                    when rr.status in ('pending','accepted','sent')
                      and rr.sent_at is null
                      and rr.created_at <= now() - interval '7 days' then 0
                    else null
                  end as score
             from resource_requests rr
            where rr.owner_id = ${owner}
              and rr.created_at <= now()
         ) scored
        where score is not null
       ) requester_scored
       where requester_rank <= 3
     ) requester_limited
     where overall_rank <= 20)`;
