import { query, rows, one, tx } from '../db.js';
import { reconcileStaleReservations } from '../services/ai-budget.js';
import { authService } from '../services/auth.js';
import { createBrevoMailer } from '../services/email.js';
import { todoReminderEmail } from '../services/auth-email-templates.js';
import { config } from '../config.js';
import { clearAuthCache } from '../middleware/auth.js';
import { getStorageAdapter } from '../services/storage.js';
import { hostname } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import type { StorageProvider } from '../storage/interfaces/StorageProvider.js';
import { isStudyPathStorageObjectKey } from '../storage/validation.js';
import { prepareStorageAccountCleanup } from '../services/storage-account-cleanup.js';

import { purgeStaleYouTubeData, saveVideosAhead } from '../services/youtube.js';
import { purgeCourseSearches } from '../services/course-search.js';

import { checkPendingQuestions } from '../services/question-check.js';

const storageWorkerId = `storage-worker:${hostname()}:${process.pid}:${randomUUID()}`;
type StorageObjectDeleter = (provider: 'supabase' | 'b2' | 'r2', objectKey: string) => Promise<void>;
type MultipartAbortSession = {
  provider: 'supabase' | 'b2' | 'r2';
  session_id: string;
  object_key: string;
  provider_upload_id: string;
};
type MultipartAborter = (session: MultipartAbortSession) => Promise<void>;

const deleteStorageObject: StorageObjectDeleter = async (provider, objectKey) => {
  await getStorageAdapter(provider).deleteObjects({ objectKeys: [objectKey] });
};
const abortStorageMultipartUpload: MultipartAborter = async session => {
  await getStorageAdapter(session.provider).abortMultipartUpload({
    sessionId: session.session_id,
    objectKey: session.object_key,
    providerUploadId: session.provider_upload_id,
  });
};

export async function cleanupExpiredMultipartUploads(): Promise<number> {
  const expiredCount = await one('select public.expire_storage_upload_sessions($1) as count', [100]);
  return Number(expiredCount?.count ?? 0) + await processMultipartAbortQueue();
}

async function processMultipartAbortQueue(
  abortMultipartUpload: MultipartAborter = abortStorageMultipartUpload,
): Promise<number> {
  const claimed = await rows(
    'select * from public.claim_storage_multipart_abort($1,$2,$3)',
    [storageWorkerId, 300, 100],
  );
  let processed = 0;
  for (const session of claimed) {
    try {
      await abortMultipartUpload(session);
      await query(
        `select public.finish_storage_multipart_abort($1,$2,$3,$4,NULL)`,
        [session.session_id, storageWorkerId, session.lease_generation, session.lease_token],
      );
      processed++;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown provider error';
      if (/NoSuchUpload|NoSuchKey|NotFound|404/i.test(message)) {
        await query(
          'select public.finish_storage_multipart_abort($1,$2,$3,$4,NULL)',
          [session.session_id, storageWorkerId, session.lease_generation, session.lease_token],
        );
        processed++;
        continue;
      }
      await query(
        'select public.finish_storage_multipart_abort($1,$2,$3,$4,$5)',
        [session.session_id, storageWorkerId, session.lease_generation, session.lease_token, message.slice(0, 1000)],
      );
      console.error(JSON.stringify({
        event: 'storage.multipart-abort-failed',
        sessionId: session.session_id,
        provider: session.provider,
        error: error instanceof Error ? error.name : 'unknown',
      }));
    }
  }
  return processed;
}

export async function abortCancelledMultipartUploads(
  abortMultipartUpload: MultipartAborter = abortStorageMultipartUpload,
): Promise<number> {
  return processMultipartAbortQueue(abortMultipartUpload);
}

export async function processNormalDeletions(
  deleteObject: StorageObjectDeleter = deleteStorageObject,
): Promise<number> {
  // A queued file that someone uses again is kept. Files of an account being deleted have their own check.
  await query(`
    delete from public.storage_deletion_outbox d
     using public.files f
     where f.id = d.file_id and f.deleted_at is null
       and d.state = 'pending' and d.attempt_count = 0
       and not exists (select 1 from public.v_orphan_files o where o.id = f.id)
       and not exists (select 1 from public.storage_account_normal_deletion_objects a where a.outbox_id = d.id)
  `);
  const outboxes = await rows(`
    select id
      from public.storage_deletion_outbox
     where state in ('pending','retry_wait')
       and (next_attempt_at is null or next_attempt_at <= now())
       and attempt_count < max_attempt_count
     order by created_at
     limit 20
  `);

  let processed = 0;

  for (const outbox of outboxes) {
    let claim: {
      provider_operation_id: string;
      provider_attempt_id: string;
      lease_generation: number;
      lease_token: string;
    } | null = null;

    try {
      claim = await one(
        'select * from public.claim_normal_deletion($1,$2,$3)',
        [outbox.id, storageWorkerId, 300],
      ) as {
        provider_operation_id: string;
        provider_attempt_id: string;
        lease_generation: number;
        lease_token: string;
      } | null;

      if (!claim) continue;

      const deletion = await one(
        `
          select provider, object_key
            from public.storage_deletion_outbox
           where id=$1
        `,
        [outbox.id],
      );

      await deleteObject(deletion.provider, deletion.object_key);

      await query(
        `select public.record_provider_confirmed_success($1,$2,$3,$4,$5)`,
        [
          claim.provider_operation_id,
          claim.provider_attempt_id,
          storageWorkerId,
          claim.lease_generation,
          claim.lease_token,
        ],
      );

      await query(
        `select public.finalize_storage_file_deletion($1,$2,$3,$4,$5,$6)`,
        [
          outbox.id,
          claim.provider_operation_id,
          claim.provider_attempt_id,
          storageWorkerId,
          claim.lease_generation,
          claim.lease_token,
        ],
      );

      processed++;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';

      if (claim) {
        try {
          await query(
            `select public.record_provider_confirmed_failure($1,$2,$3,$4,$5,$6)`,
            [
              claim.provider_operation_id,
              claim.provider_attempt_id,
              message.slice(0, 1000),
              storageWorkerId,
              claim.lease_generation,
              claim.lease_token,
            ],
          );
        } catch (failureError) {
          console.error(
            '[job:storage-deletion] failure transition failed:',
            failureError instanceof Error
              ? failureError.message
              : failureError,
          );
        }
      }

      console.error('[job:storage-deletion] failed:', message);
    }
  }

  return processed;
}
export async function processOrphanDeletions(deleteObject: StorageObjectDeleter = deleteStorageObject): Promise<number> {
  const orphans = await rows(`
    select id
      from public.storage_orphan_cleanup
     where state in ('pending','retry_wait')
       and (next_attempt_at is null or next_attempt_at <= now())
       and attempt_count < max_attempt_count
     order by created_at
     limit 20
  `);
  let processed = 0;
  for (const orphan of orphans) {
    let claim: { provider_operation_id: string; provider_attempt_id: string; lease_generation: number; lease_token: string } | null = null;
    try {
      claim = await one(
        'select * from public.claim_orphan_cleanup($1,$2,$3)',
        [orphan.id, storageWorkerId, 300],
      ) as { provider_operation_id: string; provider_attempt_id: string; lease_generation: number; lease_token: string } | null;
      if (!claim) continue;
      const item = await one(
        'select provider, object_key from public.storage_orphan_cleanup where id=$1',
        [orphan.id],
      );
      await deleteObject(item.provider, item.object_key);
      await query(
        'select public.record_provider_confirmed_success($1,$2,$3,$4,$5)',
        [claim.provider_operation_id, claim.provider_attempt_id, storageWorkerId, claim.lease_generation, claim.lease_token],
      );
      await query(
        'select public.finalize_orphan_cleanup($1,$2,$3,$4,$5,$6)',
        [orphan.id, claim.provider_operation_id, claim.provider_attempt_id, storageWorkerId, claim.lease_generation, claim.lease_token],
      );
      processed++;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';
      if (claim) {
        await query(
          `select public.record_provider_confirmed_failure($1,$2,$3,$4,$5,$6)`,
          [
            claim.provider_operation_id,
            claim.provider_attempt_id,
            message.slice(0, 1000),
            storageWorkerId,
            claim.lease_generation,
            claim.lease_token,
          ],
        ).catch(() => undefined);
        await query(
          `select public.retry_provider_queue('orphan',$1,$2,$3,$4,$5)`,
          [
            orphan.id,
            storageWorkerId,
            claim.lease_generation,
            claim.lease_token,
            message.slice(0, 1000),
          ],
        ).catch(() => undefined);
      }
      console.error('[job:orphan-storage-deletion] failed:', message);
    }
  }
  return processed;
}

/**
 * Background jobs run inside the API process (fine for a course project / single instance).
 * Both are idempotent, so running two instances only costs a duplicate attempt, never duplicate data.
 */
const timers = [];

const sendTodoReminderEmail = createBrevoMailer({
  apiKey: config.email.brevoApiKey,
  fromAddress: config.email.fromAddress,
  fromName: config.email.fromName,
});

function formatTaskScheduleLabel(dueDate: string, dueTime: string | null): string {
  return dueTime ? `${dueDate} at ${dueTime}` : `${dueDate} (9:00 AM default reminder)`;
}

function formatLeadTime(minutes: number | null): string {
  if (!minutes) return 'soon';
  if (minutes % 1440 === 0) {
    const d = minutes / 1440;
    return `in ${d} day${d === 1 ? '' : 's'}`;
  }
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return `in ${h} hour${h === 1 ? '' : 's'}`;
  }
  return `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export async function todoTaskReminders(): Promise<number> {
  const claimed = await tx(async t => {
    const list = await t.rows(
      `with due as (
         select t.id
           from todo_tasks t
           join users u on u.id = t.user_id
          where u.status = 'active'
            and t.reminder_enabled
            and not t.is_done
            and t.reminder_sent_at is null
            and t.remind_at is not null
            and t.remind_at <= now()
          order by t.remind_at asc
          limit 50
          for update of t skip locked
       ),
       marked as (
         update todo_tasks t
            set reminder_sent_at = now()
           from due
          where t.id = due.id
          returning t.id, t.user_id, t.task_text, t.description, t.priority,
                    t.category_id, t.due_date, t.due_time, t.reminder_offset_minutes, t.remind_email
       )
       select m.id, m.user_id, m.task_text, m.description, m.priority,
              to_char(m.due_date, 'YYYY-MM-DD') as due_date,
              to_char(m.due_time, 'HH24:MI') as due_time,
              m.reminder_offset_minutes, m.remind_email,
              u.email, u.full_name, u.username,
              cat.name as category_name
         from marked m
         join users u on u.id = m.user_id
         left join todo_categories cat on cat.id = m.category_id`,
    );

    for (const item of list) {
      const lead = formatLeadTime(item.reminder_offset_minutes);
      const dueStr = formatTaskScheduleLabel(item.due_date, item.due_time);
      const notifMsg = `Reminder: "${item.task_text}" is scheduled ${lead} (${dueStr}).`;
      const inserted = await t.one(
        `insert into notifications(user_id, type, message)
         values ($1, 'todo_task_reminder', $2)
         returning id`,
        [item.user_id, notifMsg],
      );
      item.notification_id = inserted?.id ?? null;
    }
    return list;
  });

  if (!claimed.length) return 0;

  const emailReady = Boolean(config.email.brevoApiKey && config.email.fromAddress);
  for (const item of claimed) {
    if (!item.remind_email || !item.email || !emailReady) continue;
    try {
      await sendTodoReminderEmail(
        item.email,
        todoReminderEmail({
          recipientName: item.full_name || item.username,
          taskTitle: item.task_text,
          categoryName: item.category_name,
          priority: item.priority || 'medium',
          dueLabel: formatTaskScheduleLabel(item.due_date, item.due_time),
          description: item.description,
          appUrl: config.email.appUrl,
        }),
      );
      if (item.notification_id) {
        await query('update notifications set email_sent_at = now() where id = $1', [item.notification_id]);
      }
    } catch (error) {
      console.error('[job:todo-task-reminders] email delivery failed:', error instanceof Error ? error.message : 'unknown');
    }
  }

  return claimed.length;
}

// FR-42: tell students with unfinished daily-reset tasks that today's list resets within an hour (local 23:00-23:59).
export async function todoReminders() {
  const r = await query(
    `insert into notifications(user_id, type, message)
     select p.user_id, 'todo_reset_reminder',
            'Your daily to-do list is about to reset within 1h. Check out what you haven''t completed yet!'
       from user_profiles p
      where extract(hour from (now() at time zone p.timezone)) = 23
        and exists (select 1 from todo_tasks t
                     where t.user_id = p.user_id
                       and t.daily_reset
                       and not t.is_done
                       and t.task_date = (now() at time zone p.timezone)::date)
        and not exists (select 1 from notifications n
                         where n.user_id = p.user_id and n.type = 'todo_reset_reminder'
                           and n.created_at > now() - interval '20 hours')`);
  return r.rowCount;
}

// Unreferenced file rows enter the guarded normal-deletion lifecycle.
export async function cleanupOrphanFiles(): Promise<number> {
  return tx(async transaction => {
    const orphans = await transaction.rows(`
      select id, owner_id
        from public.v_orphan_files
       where created_at < now() - interval '1 day'
       order by id
       limit 100
       for update skip locked
    `);
    for (const orphan of orphans) {
      await transaction.one(
        'select public.request_storage_file_deletion($1,$2)',
        [orphan.id, orphan.owner_id],
      );
    }
    return orphans.length;
  });
}

async function providerInventory(provider: 'b2' | 'r2', prefix?: string) {
  const adapter: StorageProvider = getStorageAdapter(provider);
  if (!adapter.listObjects) throw new Error(`Provider ${provider} does not support object listing`);
  const objects = [];
  let continuationToken: string | undefined;
  let pages = 0;
  do {
    const page = await adapter.listObjects({ prefix, continuationToken, maxKeys: 1000 });
    objects.push(...page.objects);
    continuationToken = page.continuationToken;
    pages++;
    if (pages > 10000) throw new Error('Provider inventory exceeded the safe pagination limit');
  } while (continuationToken);
  return objects;
}

export async function discoverOrphanedProviderObjects(): Promise<number> {
  const provider = config.storage.provider;
  if (provider !== 'b2' && provider !== 'r2') return 0;
  const adapter: StorageProvider = getStorageAdapter(provider);
  if (!adapter.listObjects) throw new Error(`Provider ${provider} does not support object listing`);
  let queued = 0;
  let continuationToken: string | undefined;
  let pageCount = 0;
  do {
    const inventory = await adapter.listObjects({ continuationToken, maxKeys: 500 });
    const keys = inventory.objects.map(object => object.objectKey);
    if (keys.length) {
      const referenced = await rows(`
        select object_key from (
          select coalesce(provider_object_id, storage_key) as object_key
            from public.files
           where storage_provider=$1 and coalesce(provider_object_id, storage_key)=any($2::text[])
          union
          select object_key from public.storage_upload_sessions
           where provider=$1 and object_key=any($2::text[])
          union
          select storage_key from public.storage_upload_intents
           where provider=$1 and storage_key=any($2::text[])
          union
          select object_key from public.storage_deletion_outbox
           where provider=$1 and object_key=any($2::text[])
          union
          select object_key from public.storage_orphan_cleanup
           where provider=$1 and object_key=any($2::text[])
        ) known
      `, [provider, keys]);
      const known = new Set(referenced.map(row => row.object_key));
      const candidates = inventory.objects.filter(object =>
        isStudyPathStorageObjectKey(object.objectKey)
        && !known.has(object.objectKey)
        && object.lastModified instanceof Date
        && object.lastModified.getTime() < Date.now() - 24 * 60 * 60 * 1000,
      );
      if (candidates.length) {
        const inserted = await query(`
          insert into public.storage_orphan_cleanup(provider, object_key, state, next_attempt_at)
          select $1, key, 'pending', now()
            from unnest($2::text[]) as candidates(key)
          on conflict (provider, object_key) do nothing
        `, [provider, candidates.map(object => object.objectKey)]);
        queued += inserted.rowCount ?? 0;
      }
    }
    continuationToken = inventory.continuationToken;
    pageCount++;
    if (pageCount > 10000) throw new Error('Provider inventory exceeded the safe pagination limit');
  } while (continuationToken);
  if (queued) console.info(JSON.stringify({ event: 'storage.orphan-discovered', provider, count: queued }));
  return queued;
}

export async function reconcileStorageQuotas(): Promise<number> {
  const provider = config.storage.provider;
  if (provider !== 'b2' && provider !== 'r2') return 0;
  const owners = await rows(`
    select q.user_id, q.used_bytes
      from public.storage_quotas q
     where q.used_bytes <> 0
        or q.reserved_bytes <> 0
        or exists (select 1 from public.files f where f.owner_id=q.user_id and f.deleted_at is null)
     order by q.user_id
  `);
  let reconciled = 0;
  for (const owner of owners) {
    try {
      const mixedProviders = await one(`
        select count(*)::int as count
          from public.files
         where owner_id=$1 and deleted_at is null
           and storage_provider is distinct from $2
      `, [owner.user_id, provider]);
      if (mixedProviders.count) {
        console.info(JSON.stringify({
          event: 'storage.quota-reconciliation-skipped',
          reason: 'mixed-providers',
          provider,
          ownerId: owner.user_id,
          count: mixedProviders.count,
        }));
        continue;
      }

      const files = await rows(`
        select id, coalesce(provider_object_id, storage_key) as object_key, size_bytes
          from public.files
         where owner_id=$1 and storage_provider=$2 and deleted_at is null
         order by id
      `, [owner.user_id, provider]);
      const inventory = await providerInventory(provider, `${owner.user_id}/`);
      const actual = new Map(inventory.map(object => [object.objectKey, object.sizeBytes]));
      const missing = files.filter(file => actual.get(file.object_key) !== file.size_bytes);
      const calculated = files.reduce((total, file) => total + Number(file.size_bytes), 0);
      if (!missing.length && calculated === Number(owner.used_bytes)) continue;

      const requestHash = createHash('sha256')
        .update(JSON.stringify({ provider, owner: owner.user_id, inventory: inventory.map(o => [o.objectKey, o.sizeBytes]).sort() }))
        .digest('hex');
      const receipt = await one(
        `select * from public.reconcile_storage_usage($1,$2,$3,$4,$5,$6,$7)`,
        [
          owner.user_id,
          randomUUID(),
          requestHash,
          provider,
          inventory.map(object => object.objectKey),
          JSON.stringify(inventory.map(object => ({
            provider,
            object_key: object.objectKey,
            size_bytes: object.sizeBytes,
          }))),
          missing.length === 0,
        ],
      );
      if (receipt?.state === 'completed') reconciled++;
      else console.warn(JSON.stringify({
        event: 'storage.quota-reconciliation-manual-review',
        provider,
        receiptId: receipt?.id,
        missingFileCount: missing.length,
      }));
    } catch (error) {
      const details: { errorType: string; errorMessage: string; code?: string } = {
        errorType: error instanceof Error ? error.name : 'unknown',
        errorMessage: error instanceof Error ? error.message.slice(0, 500) : 'Unknown provider error',
      };
      if (typeof error === 'object' && error !== null && 'code' in error
        && typeof error.code === 'string') {
        details.code = error.code;
      }
      console.error(JSON.stringify({
        event: 'storage.quota-reconciliation-failed',
        provider,
        ownerId: owner.user_id,
        error: details.errorType,
        ...details,
      }));
    }
  }
  return reconciled;
}

export async function processStorageAccountCleanup(auth = authService): Promise<number> {
  const accounts = await rows(
    'select * from public.claim_storage_account_cleanup($1,$2,$3)',
    [storageWorkerId, 300, 100],
  );
  let processed = 0;
  for (const account of accounts) {
    try {
      if (account.state === 'starting' || account.state === 'waiting') {
        await tx(transaction => prepareStorageAccountCleanup(transaction, account.user_id, {
          owner: account.lease_owner,
          generation: account.lease_generation,
          token: account.lease_token,
        }));
        processed++;
      }
      const ready = await one(`
        select not exists (
            select 1 from public.storage_account_normal_deletion_objects
             where account_deletion_user_id=$1 and state<>'completed'
          ) and not exists (
            select 1 from public.storage_account_orphan_objects
             where account_deletion_user_id=$1 and state<>'completed'
          ) and not exists (
            select 1 from public.storage_upload_intents
             where owner_id=$1 and status in ('pending','verifying')
          ) and not exists (
            select 1 from public.storage_upload_sessions
             where user_id=$1 and state in ('initiated','uploading','verifying')
          ) and not exists (
            select 1 from public.storage_upload_sessions
             where user_id=$1
               and abort_requested_at is not null
               and abort_completed_at is null
          ) and not exists (
            select 1 from public.files
             where owner_id=$1 and deleted_at is null
          ) and not exists (
            select 1 from public.storage_quotas
             where user_id=$1 and (used_bytes<>0 or reserved_bytes<>0)
          ) and not exists (
            select 1 from public.storage_provider_operations o
            join public.storage_account_normal_deletion_objects n
              on n.provider=o.provider and n.object_key=o.object_key
             where n.account_deletion_user_id=$1
               and o.state in ('pending','claimed','running','unknown','recovery_required')
          ) and not exists (
            select 1 from public.storage_provider_operations o
            join public.storage_account_orphan_objects n
              on n.provider=o.provider and n.object_key=o.object_key
             where n.account_deletion_user_id=$1
               and o.state in ('pending','claimed','running','unknown','recovery_required')
          ) as ready
      `, [account.user_id]);
      if (ready?.ready) {
        await query(
          'select public.complete_storage_account_deletion($1,$2,$3,$4)',
          [account.user_id, account.lease_owner, account.lease_generation, account.lease_token],
        );
        processed++;
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: 'storage.account-cleanup-failed',
        userId: account.user_id,
        error: error instanceof Error ? error.name : 'unknown',
      }));
    }
  }
  const completedAccounts = await rows(
    'select * from public.claim_storage_account_auth_deletion($1,$2,$3)',
    [storageWorkerId, 300, 100],
  );
  for (const account of completedAccounts) {
    try {
      await auth.deleteUser(account.user_id);
      const completion = await one(
        'select public.finish_storage_account_auth_deletion($1,$2,$3,$4,NULL) as completed',
        [account.user_id, account.lease_owner, account.lease_generation, account.lease_token],
      );
      if (!completion?.completed) {
        console.warn(JSON.stringify({
          event: 'storage.account-auth-delete-stale-completion-ignored',
          userId: account.user_id,
        }));
      }
      clearAuthCache();
      processed++;
    } catch (error) {
      const errorType = error instanceof Error ? error.name : 'unknown';
      try {
        const recorded = await one(
          'select public.finish_storage_account_auth_deletion($1,$2,$3,$4,$5) as recorded',
          [account.user_id, account.lease_owner, account.lease_generation, account.lease_token, errorType],
        );
        if (!recorded?.recorded) {
          console.warn(JSON.stringify({
            event: 'storage.account-auth-delete-stale-failure-ignored',
            userId: account.user_id,
          }));
        }
      } catch (recordError) {
        console.error(JSON.stringify({
          event: 'storage.account-auth-retry-schedule-failed',
          userId: account.user_id,
          error: recordError instanceof Error ? recordError.name : 'unknown',
        }));
      }
      console.error(JSON.stringify({
        event: 'storage.account-auth-deletion-failed',
        userId: account.user_id,
        error: errorType,
      }));
    }
  }
  return processed;
}

let jobChain: Promise<void> = Promise.resolve();
let jobIndex = 0;

const every = (ms, name, fn) => {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    // Serialize background jobs so they never stampede Supabase's session-mode connection pool.
    jobChain = jobChain.then(async () => {
      try {
        const n = await fn();
        if (n) console.log(JSON.stringify({ event: `job.${name}.processed`, count: n }));
      } catch (error) {
        const details: { error: string; errorType?: string; code?: string } = {
          error: error instanceof Error ? error.message.slice(0, 500) : 'Unknown job error',
        };
        if (error instanceof Error) {
          details.errorType = error.name;
          if ('code' in error && typeof error.code === 'string') details.code = error.code;
        }
        console.error(JSON.stringify({ event: `job.${name}.failed`, ...details }));
      } finally {
        running = false;
      }
    });
  };
  const initialDelayMs = 15_000 + jobIndex * 4_000;
  jobIndex++;
  const t = setInterval(run, ms); t.unref(); timers.push(t);
  const startTimer = setTimeout(run, initialDelayMs); startTimer.unref(); timers.push(startTimer);
};
export async function pruneAiTables() {
  const a = await query(`DELETE FROM rate_limit_hits WHERE window_start < now() - interval '2 days'`);
  const b = await query(`DELETE FROM ai_requests WHERE state <> 'reserved' AND created_at < now() - interval '35 days'`);
  return (a.rowCount ?? 0) + (b.rowCount ?? 0);
}


// Old daily-reset rows are never shown again (the daily list only shows "today"), so remove old daily-reset rows.
export async function cleanupOldTodos() {
  const r = await query(`delete from todo_tasks where daily_reset and task_date < current_date - 7`);
  return r.rowCount ?? 0;
}
export function startJobs() {
  every(60 * 1000, 'todo-task-reminders', todoTaskReminders);
  every(10 * 60 * 1000, 'todo-reminders', todoReminders);
  every(24 * 60 * 60 * 1000, 'todo-cleanup', cleanupOldTodos);
  every(6 * 60 * 60 * 1000, 'file-cleanup', () => cleanupOrphanFiles());
  every(5 * 60 * 1000, 'ai-reconcile', () => reconcileStaleReservations());
  every(24 * 60 * 60 * 1000, 'ai-prune', pruneAiTables);
  every(5 * 60 * 1000, 'question-check', checkPendingQuestions);
  every(24 * 60 * 60 * 1000, 'youtube-purge', purgeStaleYouTubeData);
  every(24 * 60 * 60 * 1000, 'course-search-purge', purgeCourseSearches);
  every(60 * 1000, 'expired-storage-upload', cleanupExpiredMultipartUploads);
  every(60 * 1000, 'cancelled-storage-upload', abortCancelledMultipartUploads);
  every(60 * 1000, 'storage-deletion', processNormalDeletions);
  every(60 * 1000, 'storage-orphan', processOrphanDeletions);
  every(6 * 60 * 60 * 1000, 'storage-orphan-discovery', discoverOrphanedProviderObjects);
  every(24 * 60 * 60 * 1000, 'storage-quota-reconcile', reconcileStorageQuotas);
  every(60 * 1000, 'storage-account-cleanup', processStorageAccountCleanup);
  every(10 * 60 * 1000, 'playlist-videos', saveVideosAhead);
}
export function stopJobs() { timers.forEach(t => { clearInterval(t); clearTimeout(t); }); timers.length = 0; jobIndex = 0; }
