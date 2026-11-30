'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'reports/local-efficiency-groups');
const specs = suites =>
  suites.flatMap(suite => [...(suite.specs || []), ...specs(suite.suites || [])]);
const steps = list => list.flatMap(step => [step, ...steps(step.steps || [])]);
async function main() {
  fs.mkdirSync(output, { recursive: true });
  let mode = 'positive',
    documents = 0;
  const server = http.createServer((req, res) => {
    if (req.headers['sec-fetch-dest'] === 'document') documents++;
    const url = new URL(req.url, 'http://localhost');
    const negative = mode === 'negative';
    const product = url.pathname.startsWith('/products/');
    const search = url.pathname === '/search';
    const image = url.pathname === '/broken.png';
    if (image) {
      res.writeHead(404);
      res.end();
      return;
    }
    const recommendations =
      mode === 'missing'
        ? ''
        : `<section class="product-recommendations"><a class="product-card" href="/products/${negative ? 'product-a' : 'product-b'}">Related product</a>${negative ? '<img src="/broken.png" alt="Broken">' : ''}</section>`;
    const header = negative
      ? '<nav><a href="/">Home</a></nav>'
      : '<nav><a href="/">Home</a><a href="/collections/all">Collection</a></nav><a href="/cart">Cart</a><a href="/search">Search</a>';
    const footer = negative
      ? '<a href="/policies/refund" hidden>Refund</a><a href="/privacy" hidden>Privacy</a>'
      : '<a href="/policies/refund">Refund policy</a><a href="/privacy">Privacy</a><a href="/contact">Contact</a><a href="https://instagram.com/example">Instagram</a> Copyright 2026 Local Shop';
    const result =
      search && !negative ? '<a class="product-card" href="/products/product-a">Product</a>' : '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html lang="en"><head><title>${search && negative ? '404 not found' : 'Local fixture'}</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><header>${header}</header><main><h1>Local store</h1>${result}${product ? recommendations : ''}</main><footer>${footer}</footer></body></html>`,
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const before = process.env.EFFICIENCY_GROUPS_BEFORE === '1';
    for (mode of before ? ['positive'] : ['positive', 'negative', 'missing']) {
      documents = 0;
      const resultPath = path.join(output, `${mode}.json`);
      const env = {
        ...process.env,
        STORE_URL: origin,
        SITE_SLUG: 'efficiency-local',
        PRODUCT_HANDLE: 'product-a',
        PRODUCT_HANDLE_2: 'product-b',
        SEARCH_TERM: 'local',
        SITE_SETTINGS_JSON: JSON.stringify({
          platform: 'shopify',
          cookieConsent: { mode: 'none' },
          performanceMetrics: { enabled: false },
        }),
        TEST_DELAY_MS: '0',
        TEST_JITTER_MS: '0',
        REQUEST_DELAY_MS: '0',
        REQUEST_JITTER_MS: '0',
        EFFICIENCY_GROUPS_NEGATIVE: mode === 'negative' ? '1' : '0',
        EFFICIENCY_GROUPS_RESULTS: resultPath,
      };
      const code = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            require.resolve('@playwright/test/cli'),
            'test',
            '--config=checks/efficiency-groups.config.ts',
          ],
          { cwd: root, env, stdio: 'inherit' },
        );
        child.on('error', reject);
        child.on('exit', resolve);
      });
      assert.equal(code, 0, `${mode} fixture run`);
      const report = JSON.parse(fs.readFileSync(resultPath));
      const cases = specs(report.suites).flatMap(spec =>
        spec.tests.map(test => ({ title: spec.title, ...test })),
      );
      assert.equal(cases.length, before ? 36 : 10);
      assert.equal(documents, before ? 36 : 10, 'document count');
      if (before) {
        console.log(`before: ${cases.length} scenarios, ${documents} document visits`);
        continue;
      }
      for (const item of cases) {
        const nested = steps(item.results.flatMap(result => result.steps || []));
        const name = item.title;
        const required = name.startsWith('header')
          ? [
              'header contains at least 2 navigation links',
              'search icon/button is visible in header',
            ]
          : name.startsWith('footer')
            ? [
                'footer has at least 3 links',
                'footer social media links open in new tab or are external',
              ]
            : name.startsWith('known search')
              ? [
                  'search results page loads for a known product name',
                  'search results show at least one product',
                ]
              : name.startsWith('homepage')
                ? [
                    'refund / return policy link is in the footer',
                    'footer contains at least a copyright or company name',
                  ]
                : [
                    'product page has a related products / recommendations section',
                    'recommended products do not include the current product',
                    'recommended product images are not broken',
                  ];
        for (const part of required)
          assert.ok(
            nested.some(step => step.title.includes(part)),
            `${mode}: missing ${part}`,
          );
        if (mode === 'negative')
          assert.ok(
            nested.some(step => step.error),
            `${name} should retain failures`,
          );
        if (mode === 'negative' && name.startsWith('product'))
          for (const title of [
            'recommended products do not include the current product',
            'recommended product images are not broken',
          ])
            assert.ok(
              nested.some(step => step.title === title && step.error),
              `${title} must fail`,
            );
        if (mode === 'missing' && name.startsWith('product')) {
          assert.ok(
            nested.some(
              step =>
                step.title === 'recommended products do not include the current product' &&
                !step.error,
            ),
          );
          const reasons = item.results
            .flatMap(result => result.annotations || [])
            .filter(a => a.type === 'component-skip');
          assert.equal(reasons.length, 5, 'Missing recommendation checks retain skip reasons');
          assert.ok(reasons.some(reason => reason.description.includes('frequently bought together')));
        }
      }
      console.log(`${mode}: ${cases.length} groups, ${documents} document visits`);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
