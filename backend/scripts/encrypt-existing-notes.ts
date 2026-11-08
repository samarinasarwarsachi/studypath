/**
 * scripts/encrypt-existing-notes.ts
 *
 * One-time migration script to encrypt all existing unencrypted notes in the database.
 * - Idempotent: Skips rows that already start with "enc:v1:" or have null/empty content.
 * - Batched: Processes in batches of 100 to avoid loading large payloads into memory.
 * - Supports --dry-run: Simulates the migration without modifying the database.
 * - Safe: Sanitises content before encryption and never logs note content or keys.
 *
 * Usage:
 *   npx tsx scripts/encrypt-existing-notes.ts
 *   npx tsx scripts/encrypt-existing-notes.ts --dry-run
 */

import { assertConfig } from '../src/config.js';
import { rows, query, closePool } from '../src/db.js';
import { encrypt, getMasterKey } from '../src/services/crypto.js';
import { sanitizeNoteHtml } from '../src/services/sanitize.js';

const BATCH_SIZE = 100;
const isDryRun = process.argv.includes('--dry-run');

async function main() {
  console.log(`Starting note encryption migration${isDryRun ? ' [DRY RUN]' : ''}...`);

  // Ensure config & master key are valid
  assertConfig();
  getMasterKey();

  let lastId = 0;
  let totalProcessed = 0;

  while (true) {
    const batch = (await rows(
      `select n.id, n.content, c.user_id
         from notes n
         join note_collections c on c.id = n.collection_id
        where n.id > $1
          and n.content is not null
          and n.content != ''
          and n.content not like 'enc:v1:%'
        order by n.id asc
        limit $2`,
      [lastId, BATCH_SIZE]
    )) as Array<{ id: number | string; content: string; user_id: string }>;

    if (!batch.length) {
      break;
    }

    for (const note of batch) {
      const clean = sanitizeNoteHtml(note.content);
      const cipher = encrypt(clean, note.user_id);

      if (!isDryRun) {
        await query(`update notes set content = $1 where id = $2`, [cipher, note.id]);
      }
      totalProcessed++;
      lastId = Number(note.id);
    }

    console.log(`  Processed batch up to note id ${lastId} (${totalProcessed} notes total)`);
  }

  if (totalProcessed === 0) {
    console.log('No unencrypted notes found. Everything is up to date.');
  } else {
    console.log(
      `Done! Successfully ${isDryRun ? 'simulated encryption for' : 'encrypted'} ${totalProcessed} notes.`
    );
  }
}

main()
  .catch(err => {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
