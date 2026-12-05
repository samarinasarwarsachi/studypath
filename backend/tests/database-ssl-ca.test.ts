import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveDatabaseSslCa } from '../src/config/database-ssl-ca.js';

const certificate = [
  '-----BEGIN CERTIFICATE-----',
  'test-certificate-content',
  '-----END CERTIFICATE-----',
].join('\n');

test('database SSL CA loads the bundled Supabase certificate when the override is empty', () => {
  const bundledCertificate = readFileSync(
    new URL('../certs/prod-ca-2021.crt', import.meta.url),
    'utf8',
  );
  assert.equal(resolveDatabaseSslCa(''), bundledCertificate);
});

test('database SSL CA accepts PEM certificate content with escaped newlines', () => {
  assert.equal(resolveDatabaseSslCa(certificate.replace(/\n/g, '\\n')), certificate);
});

test('database SSL CA reads PEM certificate content from a file path', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'studypath-db-ca-'));
  const filePath = join(directory, 'ca.crt');
  try {
    await writeFile(filePath, certificate, 'utf8');
    assert.equal(resolveDatabaseSslCa(filePath), certificate);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('database SSL CA reports an unreadable certificate path without exposing contents', () => {
  assert.throws(
    () => resolveDatabaseSslCa(join(tmpdir(), 'missing-studypath-ca.crt')),
    {
      message: 'DATABASE_SSL_CA must contain PEM certificate content or a readable certificate file path.',
    },
  );
});
