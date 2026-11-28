import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'optimization-batch2.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 30000,
  expect: { timeout: 1000 },
  grep: process.env.OPTIMIZATION_BEFORE === '1'
    ? /product description font-size is at least 14px|form inputs font-size is ≥16px|product images do not exceed viewport width|cart icon touch target is ≥44x44px|hamburger menu touch target is ≥44x44px|sort_by=.*collection page still shows products|session cookies have Secure flag on HTTPS|cookies have SameSite attribute set|email signup form or input exists on the homepage|email input is inside a form element|submit button is visible and enabled alongside the email input|form has a privacy notice or link near it/
    : /product — shared mobile presentation checks|homepage — shared mobile touch targets|collection — shared sort discovery|homepage — shared cookie flag checks|homepage — shared newsletter checks/,
  reporter: [['list'], ['json', { outputFile: process.env.OPTIMIZATION_RESULTS! }]],
  outputDir: '../reports/local-optimization-batch2/artifacts',
  use: { ignoreHTTPSErrors: true, actionTimeout: 1000 },
  projects: [
    { name: 'Desktop Chrome', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'Mobile Chrome', use: { ...devices['Pixel 7'] } },
  ],
});
