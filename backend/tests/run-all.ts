// npm run test:all -> runs every backend test file, several at a time, each on its own fresh database.
// Needs only a local PostgreSQL server (TEST_DATABASE_SERVER); it never uses or resets studypath_test.
//   npm run test:all            every file
//   npm run test:all -- chat    only files with "chat" in their name
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildTestDatabase, copyTestDatabase, dropTestDatabase } from './helpers/build-test-database.js';

const TEMPLATE = 'studypath_runall_test';
const AT_ONCE = Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));
const LIMIT_MS = 5 * 60 * 1000;
const backend = fileURLToPath(new URL('..', import.meta.url));
const only = process.argv[2] ?? '';

const files = ['tests', 'tests/storage-verification']
  .flatMap(dir => readdirSync(`${backend}/${dir}`).filter(name => name.endsWith('.test.ts')).map(name => `${dir}/${name}`))
  .filter(file => file.includes(only));
if (!files.length) throw new Error(`No test file has "${only}" in its name`);

type Result = { file: string; code: number; output: string; pass: number; fail: number; skipped: number };
const count = (output: string, name: string) => Number(output.match(new RegExp(`^\\S+ ${name} (\\d+)`, 'm'))?.[1] ?? 0);

function runFile(file: string, url: string, name: string) {
  return new Promise<Result>(resolve => {
    let output = '';
    const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=spec', file], {
      cwd: backend,
      env: { ...process.env, TEST_DATABASE_URL: url, STUDYPATH_TEST_DB_CONFIRM: name },
    });
    const timer = setTimeout(() => { output += '\nStopped: this file took longer than 5 minutes.\n'; child.kill(); }, LIMIT_MS);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ file, code: code ?? 1, output, pass: count(output, 'pass'), fail: count(output, 'fail'), skipped: count(output, 'skipped') });
    });
  });
}

const started = Date.now();
await buildTestDatabase(TEMPLATE);
const results: Result[] = [];
const waiting = files.map((file, index) => ({ file, name: `studypath_runall_test_${index}` }));
let copying: Promise<unknown> = Promise.resolve(); // PostgreSQL copies a template one at a time
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const { file, name } = next;
    const copy = copying.then(() => copyTestDatabase(TEMPLATE, name));
    copying = copy.catch(() => undefined);
    const result = await runFile(file, await copy, name);
    await dropTestDatabase(name);
    results.push(result);
    console.log(`${result.code === 0 ? 'PASS' : 'FAIL'}  ${file}  (${result.pass} passed, ${result.fail} failed, ${result.skipped} skipped)`);
  }
}));
await dropTestDatabase(TEMPLATE);

const failed = results.filter(result => result.code !== 0);
for (const { file, output } of failed) {
  const at = output.indexOf('failing tests:');
  console.log(`\n----- ${file}\n${(at < 0 ? output.slice(-4000) : output.slice(at)).trim()}`);
}
const sum = (key: 'pass' | 'fail' | 'skipped') => results.reduce((total, result) => total + result[key], 0);
console.log(`\n${results.length} files in ${Math.round((Date.now() - started) / 1000)}s: ${sum('pass')} passed, ${sum('fail')} failed, ${sum('skipped')} skipped`);
process.exitCode = failed.length ? 1 : 0;
