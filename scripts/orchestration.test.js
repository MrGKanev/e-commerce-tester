'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'store-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.cpSync(path.join(__dirname, '../config/schemas'), path.join(root, 'config/schemas'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '../config/config-validation.js'), path.join(root, 'config/config-validation.js'));
  fs.symlinkSync(path.join(__dirname, '../node_modules'), path.join(root, 'node_modules'), 'dir');
  fs.copyFileSync(path.join(__dirname, '../config/site-settings.js'), path.join(root, 'config/site-settings.js'));
  fs.mkdirSync(path.join(root, 'reports'));
  for (const name of ['run-sites.js', 'test-categories.js', 'site-config.js', 'platform-config.js', 'artifact-privacy.js', 'update-history.js', 'report-model.js', 'monitoring.js', 'notify-run.js', 'issues.js', 'retention.js']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(root, 'scripts', name));
  }
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  // Stub the browser runner: regression checks must never contact a real store.
  fs.writeFileSync(path.join(bin, 'pnpm'), `#!/usr/bin/env node
require('fs').appendFileSync('invocations.jsonl', JSON.stringify({args: process.argv.slice(2), url: process.env.STORE_URL, handle: process.env.PRODUCT_HANDLE, slug: process.env.SITE_SLUG, run: process.env.TEST_RUN_DATE, platform: process.env.STORE_PLATFORM, sharedInventory: process.env.SHARED_INVENTORY_RUN, categories: process.env.RUN_CATEGORIES, checkStep: process.env.CHECK_STEP, settings: JSON.parse(process.env.SITE_SETTINGS_JSON)}) + '\\n');
process.exit(Number(process.env.STUB_EXIT || 0));
`, { mode: 0o755 });
  return { root, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } };
}

function run(f, script = 'run-sites.js', args = []) {
  return spawnSync(process.execPath, [path.join(f.root, 'scripts', script), ...args], {
    cwd: f.root, env: f.env, encoding: 'utf8',
  });
}

function sites(f, data) {
  fs.writeFileSync(path.join(f.root, 'sites.json'), JSON.stringify(data));
}

function report(f, slug, date, stats, errors = []) {
  const dir = path.join(f.root, 'reports', slug, date);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ stats, errors }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
}

test('loads .env, preserves environment overrides, forwards arguments and creates precise run IDs', t => {
  const f = fixture(t);
  for (const key of ['STORE_URL', 'PRODUCT_HANDLE', 'PRODUCT_HANDLE_2', 'SEARCH_TERM']) delete f.env[key];
  fs.writeFileSync(path.join(f.root, '.env'), 'STORE_URL=https://example.test\nPRODUCT_HANDLE=from-file\n');
  f.env.PRODUCT_HANDLE = 'explicit';
  const result = run(f, 'run-sites.js', ['--project=Desktop Chrome']);
  assert.equal(result.status, 0, result.stderr);
  const call = JSON.parse(fs.readFileSync(path.join(f.root, 'invocations.jsonl'), 'utf8'));
  assert.equal(call.url, 'https://example.test');
  assert.equal(call.handle, 'explicit');
  assert.match(call.run, /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}$/);
  assert.ok(call.args.includes('--project=Desktop Chrome'));
});
test('focused grouped step requires a group and reaches the runner', t => {
  const f = fixture(t);
  sites(f, [{ url: 'https://example.test', slug: 'store' }]);
  assert.equal(run(f, 'run-sites.js', ['--check-step', 'selected step']).status, 1);
  assert.equal(fs.existsSync(path.join(f.root, 'invocations.jsonl')), false);
  const result = run(f, 'run-sites.js', ['--grep', 'selected group', '--check-step', 'selected step']);
  assert.equal(result.status, 0, result.stderr);
  const call = JSON.parse(fs.readFileSync(path.join(f.root, 'invocations.jsonl'), 'utf8'));
  assert.equal(call.checkStep, 'selected step');
  assert.equal(call.sharedInventory, '0');
  assert.ok(!call.args.includes('--check-step'));
  const metadata = JSON.parse(fs.readFileSync(path.join(f.root, 'reports/store', call.run, 'run-metadata.json')));
  assert.equal(metadata.selection.checkStep, 'selected step');
});

test('one runner keeps Shopify and WooCommerce configuration in separate child environments', t => {
 const f=fixture(t);sites(f,[{url:'https://shop.example.test',slug:'shop',productHandle:'shop-only',productHandle2:'second'},
  {url:'https://woo.example.test/wp',slug:'woo',platform:'woocommerce',commerce:{productUrls:['/wp/goods/item/']}}]);
 const result=run(f);assert.equal(result.status,0,result.stderr);
 const calls=fs.readFileSync(path.join(f.root,'invocations.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(calls[0].platform,'shopify');assert.equal(calls[0].handle,'shop-only');
 assert.equal(calls[1].platform,'woocommerce');assert.equal(calls[1].handle,'');
 assert.deepEqual(calls[1].settings.commerce.productUrls,['https://woo.example.test/wp/goods/item/']);
 assert.equal(calls[1].settings.commerce.apiRoot,'https://woo.example.test/wp/wp-json/wc/store/v1');
});

test('rejects invalid URLs, traversal slugs and duplicate slugs before launching browsers', t => {
  const f = fixture(t);
  for (const data of [
    [{ url: 'file:///etc/passwd' }],
    [{ url: 'https://example.test', slug: '../escape' }],
    [{ url: 'https://example.test', slug: 'same' }, { url: 'https://other.test', slug: 'same' }],
    [{ url: 'https://example.test', productHandle: 42 }],
    [null],
  ]) {
    sites(f, data);
    assert.equal(run(f).status, 1);
    assert.equal(fs.existsSync(path.join(f.root, 'invocations.jsonl')), false);
  }
});

test('propagates failures while continuing other stores', t => {
  const f = fixture(t);
  sites(f, [{ url: 'https://a.test' }, { url: 'https://b.test' }]);
  f.env.STUB_EXIT = '1';
  assert.equal(run(f).status, 1);
  const calls = fs.readFileSync(path.join(f.root, 'invocations.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.handle.length > 0));
});

test('prunes before generating dashboard and reads both legacy and precise timestamps', t => {
  const f = fixture(t);
  sites(f, [{ url: 'https://example.test', slug: 'store' }]);
  for (let i = 1; i <= 31; i++) report(f, 'store', `2026-01-${String(i).padStart(2, '0')}_10-00`, { expected: 1 });
  report(f, 'store', '2026-02-01_10-00-01-001', { expected: 1 });
  assert.equal(run(f).status, 0);
  const html = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.equal(fs.existsSync(path.join(f.root, 'reports/store/2026-01-01_10-00')), false);
  assert.ok(!html.includes('./store/2026-01-01_10-00/index.html'));
  assert.ok(html.includes('./store/2026-02-01_10-00-01-001/index.html'));
});

test('empty, setup-error and flaky reports cannot appear green', t => {
  const f = fixture(t);
  for (const [slug, stats, errors] of [
    ['empty', {}, []],
    ['setup', { expected: 2 }, [{ message: 'Setup failed' }]],
    ['flaky', { expected: 2, flaky: 1 }, []],
  ]) {
    report(f, slug, '2026-01-01_10-00', stats, errors);
  }
  const result = run(f, 'update-history.js');
  assert.equal(result.status, 0, result.stderr);
  const html = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.ok(!html.includes('>Passed</span>'));
  assert.ok(html.includes('Errors: 1'));
  assert.ok(html.includes('Flaky: 1'));
});


test('links to the separated HTML report while preserving legacy report links', t => {
  const f = fixture(t);
  report(f, 'store', '2026-01-01_10-00', { expected: 1 });
  report(f, 'store', '2026-01-02_10-00-01-001', { expected: 1 });
  const htmlDir = path.join(f.root, 'reports/store/2026-01-02_10-00-01-001/html');
  fs.mkdirSync(htmlDir);
  fs.writeFileSync(path.join(htmlDir, 'index.html'), '<html></html>');
  assert.equal(run(f, 'update-history.js').status, 0);
  const html = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.ok(html.includes('./store/2026-01-01_10-00/index.html'));
  assert.ok(html.includes('./store/2026-01-02_10-00-01-001/html/index.html'));
  assert.ok(html.includes('>Passed</span>'));
});


test('runner saves metadata before launch and records interruption without final results', t => {
  const f = fixture(t);
  sites(f, [{ url: 'https://example.test', slug: 'store' }]);
  f.env.STUB_EXIT = '130';
  assert.equal(run(f, 'run-sites.js', ['--grep', '@smoke', '--project=Desktop Chrome']).status, 1);
  const call = JSON.parse(fs.readFileSync(path.join(f.root, 'invocations.jsonl'), 'utf8'));
  const file = path.join(f.root, 'reports/store', call.run, 'run-metadata.json');
  const metadata = JSON.parse(fs.readFileSync(file));
  assert.equal(metadata.status, 'interrupted');
  assert.equal(metadata.site.slug, 'store');
  assert.ok(metadata.selection.args.includes('@smoke'));
  const html = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.ok(html.includes('>Interrupted</span>'));
  assert.ok(html.includes('No HTML report'));
  assert.ok(html.includes('Metadata JSON'));
});

test('unfinished, corrupt and legacy direct runs remain visible', t => {
  const f = fixture(t);
  const interrupted = path.join(f.root, 'reports/store/2026-01-01_10-00');
  fs.mkdirSync(interrupted, { recursive: true });
  fs.writeFileSync(path.join(interrupted, 'run-metadata.json'), JSON.stringify({ phase: 'running' }));
  const corrupt = path.join(f.root, 'reports/store/2026-01-02_10-00');
  fs.mkdirSync(corrupt, { recursive: true });
  fs.writeFileSync(path.join(corrupt, 'results.json'), '{');
  const legacy = path.join(f.root, 'reports/2026-01-03_10-00');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'results.json'), JSON.stringify({ stats: { expected: 1 } }));
  assert.equal(run(f, 'update-history.js').status, 0);
  const html = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.ok(html.includes('>Incomplete</span>'));
  assert.ok(html.includes('Unreadable results.json'));
  assert.ok(html.includes('Direct runs (legacy)'));
  assert.ok(html.includes('Versions not recorded'));
});


test('dashboard escapes scenario reasons, global errors and metadata', t => {
  const f = fixture(t);
  const dir = path.join(f.root, 'reports/store/2026-01-01_10-00');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
    errors: [{ message: '<script>global</script>' }],
    suites: [{ title: 'Cart', specs: [{ title: 'Scenario <script>title</script>', file: 'cart.ts', tests: [{
      projectName: 'Chrome', status: 'skipped', annotations: [{ type: 'skip', description: '<img onerror="bad">' }],
      results: [{ status: 'skipped', workerIndex: 0 }],
    }] }] }],
  }));
  fs.writeFileSync(path.join(dir, 'run-metadata.json'), JSON.stringify({ phase: 'finished', versions: { node: '<script>version</script>' } }));
  assert.equal(run(f, 'update-history.js').status, 0);
  const html = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.ok(html.includes('&lt;script&gt;global&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img onerror=&quot;bad&quot;&gt;'));
  assert.ok(html.includes('&lt;script&gt;version&lt;/script&gt;'));
  assert.ok(!html.includes('<script>global'));
});


test('selects one store and consumes scheduler options instead of forwarding them to Playwright', t => {
  const f = fixture(t);
  sites(f, [{ url: 'https://a.test', slug: 'a' }, { url: 'https://b.test', slug: 'b' }]);
  const result = run(f, 'run-sites.js', ['--sites-file', 'sites.json', '--site=b', '--mode=smoke']);
  assert.equal(result.status, 0, result.stderr);
  const calls = fs.readFileSync(path.join(f.root, 'invocations.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].slug, 'b');
  assert.ok(calls[0].args.includes('@smoke'));
  assert.ok(!calls[0].args.some(arg => arg.startsWith('--site')));
  assert.equal(run(f, 'run-sites.js', ['--site', 'missing']).status, 1);
});
test('commerce evidence is rendered with its failed/unverified state and escaped observations', t => {
  const f = fixture(t);
  const date = '2026-10-10_10-00-00-001';
  report(f, 'store', date, { expected: 1 });
  const dir = path.join(f.root, 'reports', 'store', date);
  fs.writeFileSync(path.join(dir, 'commerce-consistency.json'), JSON.stringify({ checks: [{
    productHandle: 'sample', kind: 'schema', project: 'Chrome', status: 'unverified',
    reason: '<script>unexpected()</script>', observations: [{ ui: '<img src=x onerror=unexpected()>' }],
  }] }));
  const result = run(f, 'update-history.js');
  assert.equal(result.status, 0, result.stderr);
  const dashboard = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.match(dashboard, /Public storefront price and availability/);
  assert.match(dashboard, /sample · schema · Chrome · unverified/);
  assert.ok(dashboard.includes('&lt;script&gt;unexpected()&lt;/script&gt;'));
  assert.ok(!dashboard.includes('<img src=x onerror=unexpected()>'));
});

test('buyer journey appears separately with exact step, status and escaped expected/observed evidence', t => {
  const f = fixture(t);
  const date = '2026-10-10_10-00-00-001';
  report(f, 'store', date, { expected: 1 });
  fs.writeFileSync(path.join(f.root, 'reports', 'store', date, 'buyer-journeys.json'), JSON.stringify({ checks: [{ platform: 'woocommerce', project: 'Chrome', status: 'failed', failedStep: 'quantity', reason: '<script>bad()</script>', steps: [{ name: 'quantity', status: 'failed', expected: { quantity: 2 }, actual: { quantity: 1, note: '<img src=x onerror=bad()>' } }] }] }));
  const result = run(f, 'update-history.js');
  assert.equal(result.status, 0, result.stderr);
  const dashboard = fs.readFileSync(path.join(f.root, 'reports/dashboard.html'), 'utf8');
  assert.match(dashboard, /Buyer journey \(/);
  assert.match(dashboard, /woocommerce · Chrome · failed · step: quantity/);
  assert.ok(dashboard.includes('&lt;script&gt;bad()&lt;/script&gt;'));
  assert.ok(!dashboard.includes('<img src=x onerror=bad()>'));
});


test('only unfocused Full runs batch inventory; explicit modes, grep and file selections stay standalone', t => {
  const f = fixture(t);
  sites(f, [{ url: 'https://example.test', slug: 'store' }]);
  for (const [args, expected] of [
    [[], '1'], [['--project', 'Mobile Chrome'], '1'],
    [['--mode=visual'], '0'], [['--mode=content'], '0'], [['--mode=pages'], '0'],
    [['--grep', '@modern-web'], '0'], [['-g', '@seo'], '0'],
    [['tests/30-inventory-visual.spec.ts'], '0'], [['04-product'], '0'],
    [['--config=checks/seo.config.ts'], '0'], [['--categories=seo'], '0'],
  ]) {
    f.env.SHARED_INVENTORY_RUN = '1';
    const result = run(f, 'run-sites.js', args);
    assert.equal(result.status, 0, result.stderr);
    const calls = fs.readFileSync(path.join(f.root, 'invocations.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    const call = calls.at(-1);
    assert.equal(call.sharedInventory, expected, JSON.stringify(args));
    if (args.includes('-g')) assert.equal(call.args.filter(arg => arg === '--grep').length, 0);
  }
});


test('category runner validates its allowlist and carries explicit selection without preset widening', t => {
  const f = fixture(t);
  sites(f, [{ url: 'https://example.test', slug: 'store' }]);
  f.env.RUN_CATEGORIES = 'security';
  const calls = () => fs.readFileSync(path.join(f.root, 'invocations.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  let result = run(f, 'run-sites.js', ['--categories=ux,seo', '--project=Mobile Chrome']);
  assert.equal(result.status, 0, result.stderr);
  let call = calls().at(-1);
  assert.equal(call.categories, 'seo,ux');
  assert.equal(call.sharedInventory, '0');
  assert.deepEqual(call.args, ['exec', 'playwright', 'test', '--project=Mobile Chrome']);
  const metadata = JSON.parse(fs.readFileSync(path.join(f.root, 'reports/store', call.run, 'run-metadata.json')));
  assert.deepEqual(metadata.selection.categories, ['seo', 'ux']);
  result = run(f, 'run-sites.js', ['--mode', 'smoke']);
  assert.equal(result.status, 0, result.stderr);
  call = calls().at(-1);
  assert.equal(call.categories, '');
  assert.ok(call.args.includes('@smoke'));
  const before = calls().length;
  for (const args of [
    ['--categories', 'seo|.*'], ['--categories', 'seo,seo'], ['--categories', 'seo', '--mode', 'smoke'],
    ['--categories', 'seo', '--config', 'other.ts'], ['--categories', 'seo', '-cother.ts'],
  ]) {
    result = run(f, 'run-sites.js', args);
    assert.notEqual(result.status, 0);
    assert.equal(calls().length, before, 'Invalid categories must fail before spawning a runner');
  }
});
