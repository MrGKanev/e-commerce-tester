'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawn, execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'reports/local-optimization-batch2');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'optimization-batch2-'));
const specs = suites =>
  suites.flatMap(suite => [...(suite.specs || []), ...specs(suite.suites || [])]);
const steps = list => list.flatMap(step => [step, ...steps(step.steps || [])]);
async function main() {
  fs.mkdirSync(output, { recursive: true });
  const key = path.join(temporary, 'key.pem'),
    cert = path.join(temporary, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdio: 'ignore' },
  );
  const css = fs.readFileSync(path.join(root, 'web/tailwind.css'));
  let mode = 'positive',
    documents = 0,
    sortPaths = [];
  const server = https.createServer(
    { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
    (req, res) => {
      const url = new URL(req.url, 'https://localhost');
      if (url.pathname === '/fixture.css') {
        res.writeHead(200, { 'content-type': 'text/css' });
        res.end(css);
        return;
      }
      if (req.headers['sec-fetch-dest'] === 'document') documents++;
      if (url.searchParams.has('sort_by')) sortPaths.push(url.searchParams.get('sort_by'));
      const bad = mode === 'negative',
        missing = mode === 'missing';
      const badSort = bad && url.searchParams.get('sort_by') === 'price-descending';
      const newsletter = missing
        ? ''
        : `<form action="/newsletter"><input type="email" name="email" ${bad ? 'hidden' : ''}><button type="submit">Subscribe</button><a href="/privacy">Privacy</a></form>`;
      const links = missing
        ? ''
        : `<a href="/collections/all">Collection</a><a href="/cart" class="${bad ? 'inline-block h-4' : 'inline-block h-12'}">Cart</a><button aria-label="Menu" class="${bad ? 'h-4' : 'h-12'}">Menu</button>`;
      const product = `<div class="product__description ${bad ? 'text-xs' : 'text-base'}">Product description</div><label>Size<input name="size" class="text-base"></label><div class="product__media"><img alt="Product" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" width="${bad ? '900' : '100'}" height="40"></div>`;
      const cookie = missing
        ? undefined
        : `session_fixture=local; Path=/; SameSite=Lax${bad ? '' : '; Secure'}`;
      res.writeHead(badSort ? 500 : 200, {
        'content-type': 'text/html; charset=utf-8',
        ...(cookie ? { 'set-cookie': cookie } : {}),
      });
      res.end(
        `<!doctype html><html lang="en"><head><title>Local fixture</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><header>${links}</header><main><h1>Local store</h1><p>Owned fixture content for the local readiness checks.</p>${product}<a class="product-card" href="/products/product-a">Product</a></main><footer>${newsletter}</footer></body></html>`,
      );
    },
  );
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `https://127.0.0.1:${server.address().port}`;
  try {
    const before = process.env.OPTIMIZATION_BEFORE === '1';
    for (mode of before ? ['positive'] : ['positive', 'negative', 'missing']) {
      const missing = mode === 'missing';
      documents = 0;
      sortPaths = [];
      const resultPath = path.join(output, `${before ? 'before' : mode}.json`);
      const env = {
        ...process.env,
        STORE_URL: origin,
        SITE_SLUG: 'optimization-batch2',
        PRODUCT_HANDLE: 'product-a',
        PRODUCT_HANDLE_2: 'product-b',
        SITE_SETTINGS_JSON: JSON.stringify({
          platform: 'shopify',
          cookieConsent: { mode: 'none' },
          performanceMetrics: { enabled: false },
        }),
        TEST_DELAY_MS: '0',
        TEST_JITTER_MS: '0',
        REQUEST_DELAY_MS: '0',
        REQUEST_JITTER_MS: '0',
        OPTIMIZATION_NEGATIVE: mode === 'negative' ? '1' : '0',
        OPTIMIZATION_RESULTS: resultPath,
      };
      const code = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            require.resolve('@playwright/test/cli'),
            'test',
            '--config=checks/optimization-batch2.config.ts',
          ],
          { cwd: root, env, stdio: 'inherit' },
        );
        child.on('error', reject);
        child.on('exit', resolve);
      });
      assert.equal(code, 0, `${mode} execution`);
      const report = JSON.parse(fs.readFileSync(resultPath));
      const cases = specs(report.suites).flatMap(spec =>
        spec.tests.map(test => ({ title: spec.title, ...test })),
      );
      assert.equal(cases.length, before ? 32 : 10);
      assert.equal(documents, before ? 42 : missing ? 10 : 20, 'Document visits');
      assert.equal(sortPaths.length, missing ? 0 : 10, 'Every sort option runs per profile');
      if (before) {
        console.log(
          `before: ${cases.length} cases, ${documents} documents, ${sortPaths.length} sort targets`,
        );
        continue;
      }
      for (const item of cases) {
        const nested = steps(item.results.flatMap(result => result.steps || []));
        const title = item.title;
        if (missing && title.includes('sort discovery')) {
          assert.equal(item.results[0].status, 'skipped');
          continue;
        }
        const expected = title.startsWith('product')
          ? [
              'product description font-size',
              'form inputs font-size',
              'product images do not exceed',
            ]
          : title.includes('touch targets')
            ? ['cart icon touch target', 'hamburger menu touch target']
            : title.includes('sort discovery')
              ? [
                  'sort_by=price-ascending',
                  'sort_by=price-descending',
                  'sort_by=created-descending',
                ]
              : title.includes('cookie flag')
                ? ['session cookies have Secure flag', 'cookies have SameSite']
                : [
                    'email signup form or input exists',
                    'email input is inside a form',
                    'submit button is visible',
                    'form has a privacy notice',
                  ];
        for (const name of expected)
          assert.ok(
            nested.some(step => step.title.includes(name)),
            `${mode}: missing ${name}`,
          );
        const annotations = item.results.flatMap(result => result.annotations || []);
        if (missing && title.includes('newsletter'))
          assert.equal(annotations.filter(a => a.type === 'component-skip').length, 4);
        if (missing && title.includes('cookie flag'))
          assert.equal(annotations.filter(a => a.type === 'component-skip').length, 2);
        if (mode === 'negative' && title.includes('sort discovery')) {
          assert.ok(nested.some(step => step.title.includes('price-descending') && step.error));
          assert.ok(nested.some(step => step.title.includes('created-descending') && !step.error));
          const attachments = item.results.flatMap(result => result.attachments || []);
          assert.ok(attachments.some(a => a.name === 'sort-price-descending-screenshot'));
          assert.ok(attachments.some(a => a.name === 'sort-price-descending-trace'));
        }
        if (mode === 'negative' && title.includes('cookie flag')) {
          assert.ok(nested.some(step => step.title.includes('Secure flag') && step.error));
          assert.ok(nested.some(step => step.title.includes('SameSite') && !step.error));
        }
      }
      console.log(
        `${mode}: ${cases.length} cases, ${documents} documents, ${sortPaths.length} sort targets`,
      );
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(temporary, { recursive: true, force: true }));
