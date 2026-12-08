import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results/playwright-artifacts',
  use: {
    ...devices['Pixel 7'],
    headless: true,
    // Specs that use relative URLs (mobile-pairing) need a running host: PLAYWRIGHT_BASE_URL=http://127.0.0.1:9871
    ...(process.env.PLAYWRIGHT_BASE_URL ? { baseURL: process.env.PLAYWRIGHT_BASE_URL } : {}),
    // Set CHROMIUM_PATH to use an already-installed Chromium instead of Playwright's download.
    ...(process.env.CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.CHROMIUM_PATH } } : {}),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
