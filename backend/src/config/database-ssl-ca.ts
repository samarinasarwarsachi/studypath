import { readFileSync } from 'node:fs';

const bundledDatabaseSslCaUrl = new URL('../../certs/prod-ca-2021.crt', import.meta.url);

export function resolveDatabaseSslCa(value: string | undefined): string {
  const configured = value?.trim();
  if (!configured) return readFileSync(bundledDatabaseSslCaUrl, 'utf8');

  if (configured.startsWith('-----BEGIN CERTIFICATE-----')) {
    return configured.replace(/\\n/g, '\n');
  }

  try {
    return readFileSync(configured, 'utf8');
  } catch {
    throw new Error(
      'DATABASE_SSL_CA must contain PEM certificate content or a readable certificate file path.',
    );
  }
}
