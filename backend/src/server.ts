import { config, assertConfig } from './config.js';
import { createApp } from './app.js';
import { ping, checkProfileAuthSchema, closePool } from './db.js';
import { authService } from './services/auth.js';
import { storageService } from './services/storage.js';
import { initChatKeys } from './services/key-provider.js';
import { startJobs, stopJobs } from './jobs/index.js';

async function main() {
  assertConfig();
  await initChatKeys();

  // Fail fast with a clear message if the database is unreachable (wrong URL, IPv6-only host, bad password...).
  try {
    const { now } = await ping();
    console.log(`[db] connected (server time ${now.toISOString()})`);
    await checkProfileAuthSchema();
    console.log('[db] profile and authentication schema ready');
  } catch (err) {
    console.error(`[db] cannot connect or schema is not ready: ${err.message}`);
    if (!err.message.startsWith('Database schema is missing')) {
      console.error('     Check DATABASE_URL. For Supabase use the "Session pooler" string (IPv4) and the real database password.');
    }
    process.exit(1);
  }
  if (storageService.provider === 'supabase') {
    try { await storageService.ensureBucket(); console.log(`[storage] bucket "${config.supabase.bucket}" ready`); }
    catch (err) { console.error(`[storage] bucket check failed: ${err.message} (uploads will fail until fixed)`); }
  } else {
    console.log(`[storage] provider configured: ${storageService.provider} (remote connectivity not checked)`);
  }

  const app = createApp({ auth: authService, storage: storageService });
  const server = app.listen(config.port, () => console.log(`StudyPath API listening on :${config.port} (${config.env})`));
  if (config.jobs.enabled) startJobs();

  let closing = false;
  const shutdown = async signal => {
    if (closing) return; closing = true;
    console.log(`\n${signal} received, shutting down...`);
    stopJobs();
    server.close(async () => { await closePool(); process.exit(0); });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', err => console.error('[unhandledRejection]', err));
main().catch(err => { console.error(`\nStartup failed: ${err.message}\n`); process.exit(1); });