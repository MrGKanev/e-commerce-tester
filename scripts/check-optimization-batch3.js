'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..'),
  output = path.join(root, 'reports/local-optimization-batch3');
const specs = suites =>
  suites.flatMap(suite => [...(suite.specs || []), ...specs(suite.suites || [])]);
const steps = list => list.flatMap(step => [step, ...steps(step.steps || [])]);
async function main() {
  fs.mkdirSync(output, { recursive: true });
  let mode = '',
    counts = {};
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://local'),
      bad = mode.includes('negative');
    counts[u.pathname] = (counts[u.pathname] || 0) + 1;
    if (u.pathname === '/robots.txt') {
      const browser = (req.headers['user-agent'] || '').includes('Chrome');
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(browser ? 'User-agent: *\nAllow: /\n' : 'User-agent: *\nDisallow: /\n');
      return;
    }
    if (u.pathname.endsWith('/wc/store/v1/products')) {
      const products = Array.from({ length: bad ? 1 : 2 }, () => ({
        prices: { currency_code: 'EUR' },
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(products));
      return;
    }
    if (u.pathname === '/products.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ products: [{}, {}] }));
      return;
    }
    if (u.pathname === '/cart.js') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ currency: 'EUR' }));
      return;
    }
    const product = u.pathname.startsWith('/products/'),
      hidden = bad ? 'hidden' : '';
    const header =
      '<a href="/collections/all">Collection</a><select name="locale"><option>English</option></select><select name="currency"><option>EUR</option></select>';
    const price = `<span class="money">10 EUR</span><span class="money">20 ${bad ? 'USD' : 'EUR'}</span>`;
    const details = product
      ? `<div class="shipping" ${hidden}>Shipping</div><div class="return" ${hidden}>Returns</div><a class="share" ${hidden} href="/share">Share</a>`
      : '';
    const sortBad = bad && u.searchParams.get('sort_by') === 'price-descending';
    res.writeHead(sortBad ? 500 : 200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html lang="en"><head><meta name="currency" content="EUR"><title>Local</title></head><body><header>${header}</header><main><h1>Local shop</h1><p>Owned fixture page with enough content for readiness.</p>${price}${details}<a class="product-card" href="/products/a">Product</a></main></body></html>`,
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const before = process.env.BATCH3_BEFORE === '1';
    for (mode of before
      ? ['shopify', 'woo']
      : [
          'shopify',
          'shopify-negative',
          'currency-disabled',
          'woo',
          'woo-negative',
          'woo-currency-only',
          'woo-count-only',
        ]) {
      counts = {};
      const woo = mode.startsWith('woo'),
        negative = mode.includes('negative');
      const expected = {
        minProducts: mode === 'woo-currency-only' ? 0 : 2,
        currency: mode === 'woo-count-only' ? '' : 'EUR',
      };
      const settings = {
        platform: woo ? 'woocommerce' : 'shopify',
        url: origin,
        cookieConsent: { mode: 'none' },
        performanceMetrics: { enabled: false },
        expectations: expected,
        ...(mode === 'currency-disabled'
          ? { capabilities: { currency: false, language: true } }
          : {}),
      };
      const outputFile = path.join(output, (before ? 'before-' : '') + mode + '.json');
      const env = {
        ...process.env,
        STORE_URL: origin,
        SITE_SLUG: 'batch3',
        PRODUCT_HANDLE: 'a',
        PRODUCT_HANDLE_2: 'b',
        SITE_SETTINGS_JSON: JSON.stringify(settings),
        TEST_DELAY_MS: '0',
        TEST_JITTER_MS: '0',
        REQUEST_DELAY_MS: '0',
        REQUEST_JITTER_MS: '0',
        BATCH3_RESULTS: outputFile,
        BATCH3_NEGATIVE: negative ? '1' : '0',
      };
      const selector = woo
        ? 'public products — shared inventory and currency|minimum public product count|expected store currency'
        : before
          ? 'product page mentions shipping or delivery information|product page mentions return or money-back information|product page has social share buttons|currency switcher is present in the page|prices on the page share a consistent currency symbol|Shopify Markets meta tag or JSON|language / locale switcher is present|collection — shared sort discovery|sort param is preserved in the URL|active filter shows a clear/reset link|collection shows pagination or load-more|robots.txt is accessible'
          : 'product — shared trust information|currency — shared passive observations|language / locale switcher is present|collection — shared sort discovery|robots.txt is accessible';
      const code = await new Promise((resolve, reject) => {
        const c = spawn(
          process.execPath,
          [
            require.resolve('@playwright/test/cli'),
            'test',
            '--config=checks/optimization-batch3.config.ts',
            '--grep',
            selector,
          ],
          { cwd: root, env, stdio: 'inherit' },
        );
        c.on('error', reject);
        c.on('exit', resolve);
      });
      assert.equal(code, 0, mode);
      const report = JSON.parse(fs.readFileSync(outputFile));
      const cases = specs(report.suites).flatMap(s => s.tests.map(t => ({ title: s.title, ...t })));
      if (before) {
        console.log(`before ${mode}: ${cases.length} scenarios; traffic ${JSON.stringify(counts)}`);
        continue;
      }
      if (woo) {
        assert.equal(counts['/wp-json/wc/store/v1/products'], 1, mode);
        if (mode === 'woo-negative') {
          const nested = steps(cases.flatMap(t => t.results.flatMap(r => r.steps || [])));
          assert.ok(nested.some(s => s.title === 'minimum public product count' && s.error));
          assert.ok(nested.some(s => s.title === 'expected store currency' && !s.error));
        }
      } else {
        assert.equal(counts['/robots.txt'], 2, 'Both distinct robots clients are retained');
        const sort = cases.find(t => t.title.includes('shared sort'));
        const nested = steps(sort.results.flatMap(r => r.steps || []));
        for (const title of [
          'sort param is preserved in the URL after navigation',
          'active filter shows a clear/reset link',
          'collection shows pagination or load-more when there are many products',
        ])
          assert.ok(
            nested.some(s => s.title === title),
            title,
          );
        if (mode === 'currency-disabled') {
          assert.equal(
            cases.find(t => t.title.includes('currency —')).results[0].status,
            'skipped',
          );
          assert.equal(cases.find(t => t.title.includes('language /')).results[0].status, 'passed');
        }
        if (negative) {
          assert.ok(nested.some(s => s.title.includes('price-descending') && s.error));
          assert.ok(nested.some(s => s.title.includes('created-descending') && !s.error));
        }
      }
      console.log(`${mode}: ${cases.length} scenarios; traffic ${JSON.stringify(counts)}`);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
