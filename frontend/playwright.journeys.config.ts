// The real website with the real backend, on a local test database.
//   npm run test:journeys   desktop Chromium: student journeys, every screen, accessibility
//   npm run test:devices    Firefox, Safari's engine (WebKit), an Android phone and an iPhone
import { freemem } from 'node:os';
import { defineConfig, devices } from '@playwright/test';

const api = 'http://127.0.0.1:4100';
const web = 'http://127.0.0.1:5175';
const site = 'node_modules/.cache/journeys-site';
// Each browser needs about 1 GB of memory.
const workers = Math.max(1, Math.min(3, Math.floor(freemem() / 1024 ** 3) - 1));

export default defineConfig({
  testDir: './tests/journeys',
  testMatch: '**/*.journey.ts',
  workers,
  fullyParallel: true,
  timeout: 180_000, // generous, for a busy computer
  expect: { timeout: 30_000 },
  reporter: [['list']],
  outputDir: './node_modules/.cache/journeys',
  use: { baseURL: web, screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: '**/devices.journey.ts' },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: /(student|devices)\.journey\.ts/ },
    { name: 'safari', use: { ...devices['Desktop Safari'] }, testMatch: /(student|devices)\.journey\.ts/ },
    { name: 'android', use: { ...devices['Pixel 7'] }, testMatch: '**/devices.journey.ts' },
    { name: 'iphone', use: { ...devices['iPhone 15'] }, testMatch: '**/devices.journey.ts' },
  ],
  webServer: [
    {
      command: 'npx tsx tests/helpers/journeys-server.ts',
      cwd: '../backend',
      url: `${api}/api/health/db`,
      env: { JOURNEYS_API_PORT: '4100', JOURNEYS_WEB_ORIGIN: web },
      reuseExistingServer: false,
      timeout: 300_000,
      stdout: 'pipe',
    },
    {
      // A finished build is much lighter than a second development server, and is what students really get.
      command: `npx vite build --outDir ${site} && npx vite preview --outDir ${site} --host 127.0.0.1 --port 5175 --strictPort`,
      url: web, // includes the time to build the website
      // No Supabase: the tests must never reach the real project in .env.
      env: { VITE_API_URL: api, VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' },
      reuseExistingServer: false,
      timeout: 300_000,
    },
  ],
});
