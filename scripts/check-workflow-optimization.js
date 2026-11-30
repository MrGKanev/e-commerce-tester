'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'reports/local-workflow-optimization');
const specs = suites =>
  suites.flatMap(suite => [...(suite.specs || []), ...specs(suite.suites || [])]);
const steps = list => list.flatMap(step => [step, ...steps(step.steps || [])]);
async function main() {
  fs.mkdirSync(output, { recursive: true });
  const css = fs.readFileSync(path.join(root, 'web/tailwind.css'));
  let mode = '',
    requests = {},
    observedCookie,
    sorts = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests[url.pathname] = (requests[url.pathname] || 0) + 1;
    if (url.pathname === '/fixture.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end(css);
      return;
    }
    if (url.pathname === '/mutator' || url.pathname === '/setcookie') {
      res.writeHead(200, {
        'cache-control': 'public, max-age=60',
        'set-cookie': 'session_probe=1; Path=/',
      });
      res.end('Cookie');
      return;
    }
    if (url.pathname === '/shared' || url.pathname === '/private') {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'cache-control': url.pathname === '/private' ? 'private' : 'public, max-age=60',
      });
      res.end('Local link');
      return;
    }
    if (url.searchParams.has('sort_by')) sorts.push(url.searchParams.get('sort_by'));
    if (url.searchParams.get('sort_by') === 'title-ascending')
      observedCookie = (req.headers.cookie || '').includes('sort_probe=changed');
    const cookie =
      url.searchParams.get('sort_by') === 'price-ascending'
        ? 'sort_probe=changed; Path=/'
        : undefined;
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      ...(cookie ? { 'set-cookie': cookie } : {}),
    });
    res.end(
      `<!doctype html><html lang="en"><head><title>Local</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><header><nav>${mode === 'links' ? '<a href="/setcookie">Cookie</a>' : ''}<a href="/shared">Shared</a>${mode === 'cookiechange' ? '<a href="/mutator">Change</a>' : ''}<a href="/private">Private</a></nav><a href="/cart" class="inline-block min-h-11">Cart</a><button class="min-h-11" aria-label="Menu">Menu</button></header><main><h1>Local fixture</h1><p>Owned fixture page content for readiness checks and collection discovery.</p><a href="/collections/all">Collection</a><a class="product-card" href="/products/a">Product</a></main><footer><a href="/shared">Shared</a><a href="/private">Private</a><a href="/other">Other</a>${mode === 'links' ? '<a href="/setcookie">Cookie</a>' : ''}</footer></body></html>`,
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    for (mode of [
      'links',
      'cookiechange',
      'mobile',
      'state',
      'focus',
      'focus-sort',
      'focus-skip',
      'invalid',
    ]) {
      requests = {};
      observedCookie = false;
      sorts = [];
      const focused =
        mode === 'focus' || mode === 'focus-sort' || mode === 'focus-skip' || mode === 'invalid';
      const group =
        mode === 'mobile'
          ? 'homepage — shared mobile touch targets'
          : mode === 'state' || mode === 'focus-sort'
            ? 'collection — shared sort discovery'
            : 'footer — shared passive navigation checks';
      const env = {
        ...process.env,
        STORE_URL: origin,
        SITE_SLUG: 'workflow-local',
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
        WORKFLOW_RESULTS: path.join(output, mode + '.json'),
        CHECK_STEP: focused
          ? mode === 'focus'
            ? 'footer has at least 3 links'
            : mode === 'focus-sort'
              ? 'sort param is preserved in the URL after navigation'
              : mode === 'focus-skip'
                ? 'footer social media links open in new tab or are external'
                : 'not a real step'
          : '',
      };
      const code = await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            require.resolve('@playwright/test/cli'),
            'test',
            '--config=checks/workflow-optimization.config.ts',
            '--grep',
            group,
          ],
          { cwd: root, env, stdio: 'inherit' },
        );
        child.once('error', reject);
        child.once('exit', resolve);
      });
      assert.equal(code, mode === 'invalid' || mode === 'focus-skip' ? 1 : 0, mode);
      const report = JSON.parse(fs.readFileSync(env.WORKFLOW_RESULTS));
      const all = specs(report.suites).flatMap(spec => spec.tests.flatMap(test => test.results));
      const nested = steps(all.flatMap(result => result.steps || []));
      if (mode === 'links') {
        assert.equal(requests['/shared'], 1, 'Safe repeated link is fetched once');
        assert.equal(requests['/private'], 2, 'Private responses are not reused');
        assert.equal(requests['/setcookie'], 2, 'Set-Cookie responses are not reused');
        assert.ok(
          nested.some(step => step.title === 'all header nav links respond without 404/500'),
        );
        assert.ok(nested.some(step => step.title === 'all footer links respond without 404/500'));
      }
      if (mode === 'cookiechange')
        assert.equal(requests['/shared'], 2, 'Changed cookies invalidate cached link status');
      if (mode === 'mobile')
        for (const title of [
          'body text font-size is at least 14px',
          'cart icon touch target is ≥44x44px',
          'hamburger menu touch target is ≥44x44px',
          'homepage images do not exceed viewport width',
        ])
          assert.ok(
            nested.some(step => step.title === title),
            title,
          );
      if (mode === 'state') {
        assert.equal(
          observedCookie,
          true,
          'Fixture must expose shared-context state across sort navigations',
        );
        assert.equal(sorts.length, 5);
      }
      if (mode === 'focus-sort') {
        assert.deepEqual(sorts, ['price-ascending']);
        assert.ok(
          nested.some(step => step.title === 'sort param is preserved in the URL after navigation'),
        );
      }
      if (mode === 'focus') {
        assert.ok(nested.some(step => step.title === 'footer has at least 3 links'));
        assert.ok(!nested.some(step => step.title === 'all footer links respond without 404/500'));
        assert.equal(requests['/shared'], undefined);
      }
      if (mode === 'invalid') assert.match(JSON.stringify(all), /No grouped check matched/);
      if (mode === 'focus-skip')
        assert.match(JSON.stringify(all), /Selected check could not be evaluated/);
      console.log(
        `${mode}: ${JSON.stringify(requests)}${mode === 'state' ? `; later sort received earlier cookie: ${observedCookie}` : ''}`,
      );
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
