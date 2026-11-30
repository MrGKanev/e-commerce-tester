'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../reports/local-monitoring');
for (const platform of ['shopify', 'woocommerce']) {
  for (const mismatch of [false, true]) {
    const dir = path.join(root, platform + (mismatch ? '-mismatch' : '-expected'));
    fs.mkdirSync(dir, { recursive: true });
    const settings = {
      platform,
      monitorScripts: true,
      cookieConsent: { mode: 'none' },
      performanceMetrics: { enabled: false },
      expectations: {
        minProducts: mismatch ? 3 : 2,
        currency: mismatch ? 'USD' : 'BGN',
        paymentSelector: mismatch ? '#missing-payment' : '#payment',
        paymentPath: '/checkout',
      },
    };
    const result = spawnSync(
      'pnpm',
      ['exec', 'playwright', 'test', '--config=checks/monitoring.config.ts'],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          STORE_URL: 'http://127.0.0.1:45994',
          SITE_SETTINGS_JSON: JSON.stringify(settings),
          TEST_DELAY_MS: '0',
          TEST_JITTER_MS: '0',
          REQUEST_DELAY_MS: '0',
          REQUEST_JITTER_MS: '0',
          MONITORING_RESULTS: path.join(dir, 'results.json'),
          MONITORING_METADATA: path.join(dir, 'run-metadata.json'),
        },
      },
    );
    assert.equal(result.status, mismatch ? 1 : 0);
    const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json')));
    assert.equal(results.stats.unexpected, mismatch ? (platform === 'woocommerce' ? 2 : 3) : 0);
    if (mismatch && platform === 'woocommerce') {
      const allSpecs = suites =>
        suites.flatMap(suite => [...(suite.specs || []), ...allSpecs(suite.suites || [])]);
      const grouped = allSpecs(results.suites).find(
        spec => spec.title === 'public products — shared inventory and currency',
      );
      const steps = grouped.tests.flatMap(test => test.results.flatMap(attempt => attempt.steps || []));
      for (const title of ['minimum public product count', 'expected store currency'])
        assert.ok(steps.some(step => step.title === title && step.error), `${title} must fail`);
      const payment = allSpecs(results.suites).find(spec => spec.title === 'expected payment control is visible and enabled');
      assert.equal(payment.tests[0].status, 'unexpected');
    }
    const scripts = JSON.parse(fs.readFileSync(path.join(dir, 'third-party-scripts.json')));
    assert.deepEqual(scripts.scripts, ['http://localhost:45994/tracker.js']);
  }
}
console.log('Local monitoring expectations and script capture verified for both platforms.');
