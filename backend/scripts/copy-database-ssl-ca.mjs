import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(backendRoot, 'certs/prod-ca-2021.crt');
const destination = resolve(backendRoot, 'dist/certs/prod-ca-2021.crt');

mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
