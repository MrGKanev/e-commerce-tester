import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'optimization-batch4.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 30000,
  expect: { timeout: 1000 },
  use: { actionTimeout: 1000 },
  outputDir: '../reports/local-optimization-batch4/artifacts',
  reporter: [['list'], ['json', { outputFile: process.env.OPTIMIZATION_RESULTS! }]],
  projects: [{ name: 'Desktop Chrome', use: { viewport: { width: 1280, height: 800 } } }],
});
