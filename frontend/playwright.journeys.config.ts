// npm run test:journeys -> the real website with the real backend, on a local test database.
import { defineConfig, devices } from '@playwright/test';

const api = 'http://127.0.0.1:4100';
const web = 'http://127.0.0.1:5175';

export default defineConfig({
  testDir: './tests/journeys',
  testMatch: '**/*.journey.ts',
  workers: 2,
  fullyParallel: true,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  outputDir: './node_modules/.cache/journeys',
  use: { ...devices['Desktop Chrome'], baseURL: web, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    {
      command: 'npx tsx tests/helpers/journeys-server.ts',
      cwd: '../backend',
      url: `${api}/api/health/db`,
      env: { JOURNEYS_API_PORT: '4100', JOURNEYS_WEB_ORIGIN: web },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 5175 --strictPort',
      url: web,
      // No Supabase: the tests must never reach the real project in .env.
      env: { VITE_API_URL: api, VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
