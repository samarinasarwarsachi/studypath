import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

test('storage health reports server-side validation and legacy quarantine fail closed', async () => {
  process.env.NODE_ENV = 'test';
  process.env.ENABLE_JOBS = '0';
  delete process.env.ENABLE_STORAGE_SCAN_JOBS;
  delete process.env.CLAMSCAN_PATH;
  delete process.env.CLAMSCAN_DOCKER_CONTAINER;

  const [{ default: express }, { default: storageRoutes }, { authService }, { storageService }] = await Promise.all([
    import('express'),
    import('../../src/routes/storage.js'),
    import('../../src/services/auth.js'),
    import('../../src/services/storage.js'),
  ]);
  const app = express();
  app.use((req, _res, next) => {
    (req as any).user = { id: '11111111-1111-1111-1111-111111111111' };
    next();
  });
  app.use('/api', storageRoutes({ auth: authService, storage: storageService }));
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/storage/health`);
    const body = await response.json() as {
      serverValidationEnabled: boolean;
      legacyQuarantineFailClosed: boolean;
    };
    assert.equal(response.status, 200);
    assert.equal(body.serverValidationEnabled, true);
    assert.equal(body.legacyQuarantineFailClosed, true);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
