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
    requests = {};
  const server = http.createServer((req, res) => {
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
      res.writeHead(200, { 'content-type': 'application/javascript' });
      return res.end(
        (mode === 'security-negative' || mode === 'security-redirect') ? `/* sk_test_${'x'.repeat(24)} */` : '/* safe */',
      );
    }
    if (url.pathname.startsWith('/policies/')) {
      res.writeHead(200, { 'cache-control': 'public, max-age=60' });
      return res.end('Policy');
    }
    if (url.pathname === '/cart/add') {
      res.writeHead(303, { location: '/cart' });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const cart = url.pathname === '/cart';
    const product = url.pathname.startsWith('/products/');
    const inline = mode === 'security-negative' ? `/* ghp_${'x'.repeat(36)} */` : '/* safe */';
    res.end(
      `<!doctype html><html lang="en"><head><title>Local store</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><script src="${mode === 'security-redirect' ? '/redirect.js' : '/bundle.js'}"></script><script>${inline}</script></head><body><header><nav><a href="/policies/privacy-policy">Privacy</a></nav></header><main><h1>Local store</h1><p>Owned fixture content for local readiness checks.</p>${product ? '<form action="/cart/add"><button name="add" class="h-12">Add to cart</button></form><div class="product__media"><img alt="Product" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" width="220" height="50"></div><section class="frequently-bought-together"><a href="/products/b">Product</a></section>' : ''}${cart ? '<div class="cart-item">a</div><div class="cart__subtotal">12.00</div><a href="/checkout">Checkout</a>' : ''}</main><footer><a href="/policies/privacy-policy">Privacy</a><a href="/policies/terms">Terms</a><a href="/other">Other</a></footer></body></html>`,
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    for (mode of ['mobile', 'security', 'security-negative', 'security-redirect', 'cart', 'recommendations', 'policy']) {
      requests = {};
      const grep = {
        mobile: '04 · Product page — a.*product — shared mobile viewport checks',
        security: 'homepage — shared JavaScript key checks',
        'security-negative': 'homepage — shared JavaScript key checks',
        'security-redirect': 'homepage — shared JavaScript key checks',
        cart: 'cart — shared populated cart checks',
        recommendations: 'product — shared recommendation checks',
        policy: 'footer — shared passive navigation checks',
      }[mode];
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
        OPTIMIZATION_RESULTS: path.join(output, mode + '.json'),
      };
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
      assert.equal(code, mode === 'security-negative' || mode === 'security-redirect' ? 1 : 0, mode);
      const report = JSON.parse(fs.readFileSync(env.OPTIMIZATION_RESULTS));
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
        cart: [
          'cart shows product name',
          'cart shows a price',
          'checkout button is visible',
          'checkout button links',
        ],
        recommendations: ['frequently bought together'],
        policy: ['all header nav links', 'all footer links', 'policy links in footer'],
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
        assert.ok(nested.some(step => step.title.includes('homepage JavaScript bundles') && step.error));
        assert.equal(requests['/redirect.js'], 2, 'Redirect response uses fallback');
      }
      if (mode === 'security' || mode === 'security-negative')
        assert.equal(requests['/bundle.js'], 1, 'Browser script body reused');
      if (mode === 'mobile' || mode === 'recommendations' || mode === 'cart')
        assert.equal(requests['/products/a'], 1, 'Product loaded once');
      if (mode === 'policy')
        assert.equal(requests['/policies/privacy-policy'], 1, 'Public policy response reused');
      console.log(`${mode}: ${JSON.stringify(requests)}`);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
