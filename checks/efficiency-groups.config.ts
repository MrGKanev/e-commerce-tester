import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'efficiency-groups.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 30000,
  expect: { timeout: 1000 },
  grep:
    process.env.EFFICIENCY_GROUPS_BEFORE === '1'
      ? /header contains at least 2 navigation links|all header nav links are visible and have non-empty text|cart icon is visible in header and links to \/cart|02 · Desktop navigation.*search icon\/button is visible in header|footer has at least 3 links|all footer links respond without 404\/500|footer social media links open in new tab or are external|search results page loads for a known product name|search results show at least one product for|refund \/ return policy link is in the footer|privacy policy link exists on site|contact information \(email, phone, or form\) is accessible|footer contains at least a copyright or company name|product page has a related products \/ recommendations section|recommendations section contains at least one product card|recommended product cards have valid \/products\/ links|recommended products do not include the current product|recommended product images are not broken/
      : /header — shared passive navigation checks|footer — shared passive navigation checks|known search — shared results checks|homepage — shared trust checks|product — shared recommendation checks/,
  reporter: [['list'], ['json', { outputFile: process.env.EFFICIENCY_GROUPS_RESULTS! }]],
  outputDir: '../reports/local-efficiency-groups/artifacts',
  use: { actionTimeout: 1000 },
  projects: [
    { name: 'Desktop Chrome', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'Mobile Chrome', use: { ...devices['Pixel 7'] } },
  ],
});
