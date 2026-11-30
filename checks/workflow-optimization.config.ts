import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'workflow-optimization.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 30000,
  expect: { timeout: 1000 },
  use: { actionTimeout: 1000 },
  outputDir: '../reports/local-workflow-optimization/artifacts',
  reporter: [['list'], ['json', { outputFile: process.env.WORKFLOW_RESULTS! }]],
  projects: [{ name: 'Desktop Chrome', use: { viewport: { width: 1280, height: 800 } } }],
});
