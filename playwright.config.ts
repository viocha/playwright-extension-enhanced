import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: process.env.CI ? 1 : undefined,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: 'list',
  outputDir: 'test-results',
  projects: [
    {
      name: 'chromium-headless',
      use: {
        browserName: 'chromium',
        headless: true,
      },
    },
  ],
});
