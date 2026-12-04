import { readFileSync } from 'node:fs';

export function resolveDatabaseSslCa(value: string | undefined): string {
  if (!value) return '';

  const configured = value.trim();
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
