import test from 'node:test';
import assert from 'node:assert/strict';
import { assertDisposableTestDatabaseUrl } from './helpers/test-database-safety.js';

test('database tests require a confirmed loopback PostgreSQL test database', () => {
  const localUrl = 'postgresql://postgres@127.0.0.1:15440/studypath_release_test';
  assert.equal(assertDisposableTestDatabaseUrl(undefined), undefined);
  assert.equal(
    assertDisposableTestDatabaseUrl(localUrl, 'studypath_release_test'),
    localUrl,
  );
  assert.throws(
    () => assertDisposableTestDatabaseUrl(localUrl, 'another_test'),
    /exact disposable database name/,
  );
  assert.throws(
    () => assertDisposableTestDatabaseUrl('postgresql://postgres@db.example.com/app_test', 'app_test'),
    /loopback PostgreSQL URL/,
  );
  assert.throws(
    () => assertDisposableTestDatabaseUrl('postgresql://postgres@127.0.0.1/postgres', 'postgres'),
    /database name containing/,
  );
});
