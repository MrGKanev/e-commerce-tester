'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'reports/local-optimization-batch4');
const specs = suites =>
  suites.flatMap(suite => [...(suite.specs || []), ...specs(suite.suites || [])]);
const steps = list => list.flatMap(step => [step, ...steps(step.steps || [])]);
async function main() {
  fs.mkdirSync(output, { recursive: true });
  const css = fs.readFileSync(path.join(root, 'web/tailwind.css'));
  let mode,
    requests = {},
    documents = 0;
  const server = http.createServer((req, res) => {
    if (req.headers['sec-fetch-dest'] === 'document') documents++;
    const url = new URL(req.url, 'http://localhost');
    requests[url.pathname] = (requests[url.pathname] || 0) + 1;
    if (url.pathname === '/fixture.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      return res.end(css);
    }
    if (url.pathname === '/redirect.js') {
      res.writeHead(302, { location: '/bundle.js', 'content-type': 'application/javascript' });
      return res.end();
    }
    if (url.pathname === '/bundle.js') {
      if (mode === 'security-unavailable') {
        res.writeHead(503, { 'content-type': 'application/javascript' });
        return res.end('Unavailable');
      }
      res.writeHead(200, { 'content-type': 'application/javascript' });
      return res.end(
        mode === 'security-negative' || mode === 'security-redirect'
          ? `/* sk_test_${'x'.repeat(24)} */`
          : '/* safe */',
      );
    }
    if (url.pathname === '/mutator') {
      res.writeHead(200, { 'set-cookie': 'policy_probe=changed; Path=/' });
      return res.end('Cookie changed');
    }
    if (url.pathname.startsWith('/policies/')) {
      const changed =
        mode === 'policy-cookie' &&
        url.pathname.endsWith('privacy-policy') &&
        (req.headers.cookie || '').includes('policy_probe=changed');
      res.writeHead(changed ? 404 : 200, {
        'cache-control': mode === 'policy-private' ? 'private' : 'public, max-age=60',
        ...(mode === 'policy-vary' ? { vary: 'Cookie' } : {}),
      });
      return res.end('Policy');
    }
    if (url.pathname === '/cart/add') {
      res.writeHead(303, { location: '/cart' });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const cart = url.pathname === '/cart';
    const product = url.pathname.startsWith('/products/');
    const cartMarkup =
      mode === 'cart-missing'
        ? '<div class="cart-item">a</div>'
        : `<div class="cart-item">a</div><div class="cart__subtotal">${mode === 'cart-negative' ? 'missing' : '12.00'}</div><a href="/checkout">Checkout</a>`;
    const inline = mode === 'security-negative' ? `/* ghp_${'x'.repeat(36)} */` : '/* safe */';
    res.end(
      `<!doctype html><html lang="en"><head><title>Local store</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><script src="${mode === 'security-redirect' ? '/redirect.js' : '/bundle.js'}"></script><script>${inline}</script></head><body><header><nav><a href="/policies/privacy-policy">Privacy</a>${mode === 'policy-cookie' ? '<a href="/mutator">Change</a>' : ''}</nav></header><main><h1>Local store</h1><p>Owned fixture content for local readiness checks.</p>${product ? '<form action="/cart/add"><button name="add" class="h-12">Add to cart</button></form><div class="product__media"><img alt="Product" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" width="220" height="50"></div><section class="frequently-bought-together"><a href="/products/b">Product</a></section>' : ''}${cart ? cartMarkup : ''}</main><footer><a href="/policies/privacy-policy">Privacy</a><a href="/policies/terms">Terms</a><a href="/other">Other</a></footer></body></html>`,
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const comparison = Boolean(process.env.BATCH4_BEFORE_ROOT);
    const measurements = [];
    const modes = [
      'mobile',
      'security',
      'security-negative',
      'security-redirect',
      'security-unavailable',
      'cart',
      'cart-negative',
      'cart-missing',
      'recommendations',
      'policy',
      'policy-private',
      'policy-vary',
      'policy-cookie',
    ];
    const runs = comparison
      ? ['before', 'after'].flatMap(run =>
          ['mobile', 'security', 'cart', 'recommendations', 'policy'].map(mode => ({ run, mode })),
        )
      : modes.map(mode => ({ run: 'normal', mode }));
    for (const entry of runs) {
      mode = entry.mode;
      requests = {};
      documents = 0;
      const currentGrep = {
        mobile: '04 · Product page — a.*product — shared mobile viewport checks',
        security: 'homepage — shared JavaScript key checks',
        'security-negative': 'homepage — shared JavaScript key checks',
        'security-redirect': 'homepage — shared JavaScript key checks',
        'security-unavailable': 'homepage — shared JavaScript key checks',
        cart: 'cart — shared populated cart checks',
        'cart-negative': 'cart — shared populated cart checks',
        'cart-missing': 'cart — shared populated cart checks',
        recommendations: 'product — shared recommendation checks',
        policy: 'footer — shared passive navigation checks',
        'policy-private': 'footer — shared passive navigation checks',
        'policy-vary': 'footer — shared passive navigation checks',
        'policy-cookie': 'footer — shared passive navigation checks',
      }[mode];
      const beforeGrep = {
        mobile:
          '04 · Product page — a.*(add-to-cart is accessible on mobile viewport|product image fills appropriate width on mobile|no horizontal overflow on mobile product page)',
        security:
          'homepage JavaScript bundles contain no private API keys|inline <script> tags on homepage contain no private API keys',
        cart: 'cart shows product name after adding|cart shows a price / subtotal|checkout button is visible when cart has items|checkout button links to /checkout',
        recommendations:
          'product — shared recommendation checks|frequently bought together section renders correctly',
        policy: 'footer — shared passive navigation checks|policy links in footer are reachable',
      }[mode];
      const grep = entry.run === 'before' ? beforeGrep : currentGrep;
      const env = {
        ...process.env,
        STORE_URL: origin,
        SITE_SLUG: 'batch4',
        PRODUCT_HANDLE: 'a',
        PRODUCT_HANDLE_2: 'b',
        SITE_SETTINGS_JSON: JSON.stringify({
          platform: 'shopify',
          cookieConsent: { mode: 'none' },
          performanceMetrics: { enabled: false },
        }),
        TEST_DELAY_MS: '0',
        TEST_JITTER_MS: '0',
        REQUEST_DELAY_MS: '0',
        REQUEST_JITTER_MS: '0',
        BATCH4_SOURCE: entry.run === 'before' ? process.env.BATCH4_BEFORE_ROOT : root,
        OPTIMIZATION_RESULTS: path.join(output, `${comparison ? entry.run + '-' : ''}${mode}.json`),
      };
      const started = Date.now();
      const code = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            require.resolve('@playwright/test/cli'),
            'test',
            '--config=checks/optimization-batch4.config.ts',
            '--grep',
            grep,
          ],
          { cwd: root, env, stdio: 'inherit' },
        );
        child.once('error', reject);
        child.once('exit', resolve);
      });
      assert.equal(
        code,
        [
          'security-negative',
          'security-redirect',
          'security-unavailable',
          'cart-negative',
          'cart-missing',
          'policy-cookie',
        ].includes(mode)
          ? 1
          : 0,
        mode,
      );
      const report = JSON.parse(fs.readFileSync(env.OPTIMIZATION_RESULTS));
      if (comparison) {
        const cases = specs(report.suites).flatMap(spec => spec.tests);
        assert.ok(cases.length, `${entry.run} ${mode} selected no cases`);
        assert.ok(cases.every(test => test.status === 'expected' || test.status === 'skipped'));
        measurements.push({
          run: entry.run,
          mode,
          cases: cases.length,
          skipped: cases.filter(test => test.status === 'skipped').length,
          documents,
          requests: { ...requests },
          elapsedMs: Date.now() - started,
          summedAttemptMs: cases
            .flatMap(test => test.results)
            .reduce((sum, result) => sum + result.duration, 0),
        });
        continue;
      }
      const results = specs(report.suites).flatMap(spec =>
        spec.tests.flatMap(test => test.results),
      );
      assert.equal(results.length, 1, `${mode} test count`);
      const nested = steps(results.flatMap(result => result.steps || []));
      const names = {
        mobile: ['add-to-cart is accessible', 'product image fills', 'no horizontal overflow'],
        security: ['homepage JavaScript bundles', 'inline <script>'],
        'security-negative': ['homepage JavaScript bundles', 'inline <script>'],
        'security-redirect': ['homepage JavaScript bundles', 'inline <script>'],
        'security-unavailable': ['homepage JavaScript bundles', 'inline <script>'],
        cart: [
          'cart shows product name',
          'cart shows a price',
          'checkout button is visible',
          'checkout button links',
        ],
        'cart-negative': [
          'cart shows a price',
          'checkout button is visible',
          'checkout button links',
        ],
        'cart-missing': [
          'cart shows a price',
          'checkout button is visible',
          'checkout button links',
        ],
        recommendations: ['frequently bought together'],
        policy: ['all header nav links', 'all footer links', 'policy links in footer'],
        'policy-private': ['all header nav links', 'all footer links', 'policy links in footer'],
        'policy-vary': ['all header nav links', 'all footer links', 'policy links in footer'],
        'policy-cookie': ['all header nav links', 'all footer links', 'policy links in footer'],
      }[mode];
      for (const name of names)
        assert.ok(
          nested.some(step => step.title.includes(name)),
          `${mode}: missing ${name}`,
        );
      if (mode === 'security-negative')
        for (const name of names)
          assert.ok(
            nested.some(step => step.title.includes(name) && step.error),
            `must detect ${name}`,
          );
      if (mode === 'security-redirect') {
        assert.ok(
          nested.some(step => step.title.includes('homepage JavaScript bundles') && step.error),
        );
        assert.equal(requests['/redirect.js'], 2, 'Redirect response uses fallback');
      }
      if (mode === 'security-unavailable') {
        assert.equal(requests['/bundle.js'], 2, 'Unavailable browser body is retried');
        const annotations = results.flatMap(result => result.annotations || []);
        assert.ok(
          annotations.some(
            a =>
              a.type === 'bundle-scan-incomplete' &&
              /browser HTTP 503; fallback HTTP 503/.test(a.description),
          ),
        );
        assert.ok(
          nested.some(step => step.title.includes('homepage JavaScript bundles') && step.error),
        );
        assert.ok(nested.some(step => step.title.includes('inline <script>') && !step.error));
      }
      if (mode === 'security' || mode === 'security-negative')
        assert.equal(requests['/bundle.js'], 1, 'Browser script body reused');
      if (mode === 'mobile' || mode === 'recommendations' || mode === 'cart')
        assert.equal(requests['/products/a'], 1, 'Product loaded once');
      if (mode === 'cart-negative') {
        assert.ok(nested.some(step => step.title.includes('cart shows a price') && step.error));
        assert.ok(nested.some(step => step.title.includes('checkout button links') && !step.error));
      }
      if (mode === 'cart-missing') {
        const annotations = results.flatMap(result => result.annotations || []);
        assert.ok(
          annotations.some(
            a => a.type === 'component-skip' && a.description.includes('No subtotal'),
          ),
        );
        assert.ok(
          annotations.some(
            a => a.type === 'component-skip' && a.description.includes('No checkout'),
          ),
        );
      }
      if (mode === 'policy-private' || mode === 'policy-vary')
        assert.equal(
          requests['/policies/privacy-policy'],
          3,
          'Private or varying responses are requested independently',
        );
      if (mode === 'policy-cookie') {
        assert.equal(requests['/policies/privacy-policy'], 3);
        assert.ok(nested.some(step => step.title.includes('all header nav links') && !step.error));
        assert.ok(nested.some(step => step.title.includes('all footer links') && step.error));
        assert.ok(nested.some(step => step.title.includes('policy links in footer') && step.error));
      }
      if (mode === 'policy')
        assert.equal(requests['/policies/privacy-policy'], 1, 'Public policy response reused');
      console.log(`${mode}: ${JSON.stringify(requests)}`);
    }
    if (comparison) {
      fs.writeFileSync(path.join(output, 'comparison.json'), JSON.stringify(measurements, null, 2));
      console.log('Batch 4 fixture comparison:', JSON.stringify(measurements));
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
