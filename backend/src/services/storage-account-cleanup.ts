import type { DbTransaction } from '../db.js';

type AccountCleanupLease = {
  owner: string;
  generation: number | string;
  token: string;
};

export async function prepareStorageAccountCleanup(
  transaction: DbTransaction,
  userId: string,
  lease: AccountCleanupLease,
): Promise<void> {
  await transaction.query(
    'select public.cancel_account_uploads($1,$2,$3,$4)',
    [userId, lease.owner, lease.generation, lease.token],
  );

  const activeSessions = await transaction.rows(`
    select id
      from public.storage_upload_sessions
     where user_id=$1
       and state in ('initiated','uploading','verifying')
     order by id
     for update
  `, [userId]) as Array<{ id: string }>;

  for (const session of activeSessions) {
    const cancellation = await transaction.one(
      'select public.cancel_storage_upload_session($1,$2,$3) as cancelled',
      [session.id, userId, 'account deletion'],
    );
    if (cancellation?.cancelled !== true) {
      throw new Error(`Could not cancel active storage upload session ${session.id}`);
    }
  }

  await transaction.query(
    'select public.create_account_cleanup_work($1,$2,$3,$4)',
    [userId, lease.owner, lease.generation, lease.token],
  );
}
