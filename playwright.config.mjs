// Browser tests. Run them with `pnpm test:e2e` (scripts/test-e2e.mjs), which starts the app they need.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.spec.mjs',
  outputDir: 'test-results/e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  // A test that passes only the second time has a fault that should be seen, so nothing is repeated.
  retries: 0,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:3100',
    // The company's time zone in these tests, whatever the computer uses.
    timezoneId: 'UTC',
    locale: 'en-US',
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
