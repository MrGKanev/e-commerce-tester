import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'ai-discovery-entry.spec.ts',
  grep: /robots\.txt is accessible and reports crawler policy|AI discovery — optional llms\.txt/,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: process.env.AI_DISCOVERY_RESULTS! }]],
  outputDir: '../reports/local-ai-discovery/artifacts',
  projects: [{ name: 'Desktop Chrome', use: { viewport: { width: 1280, height: 800 } } }],
});
