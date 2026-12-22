'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {
  transition,
  classification,
  scope,
  compareReports,
  scriptChanges,
} = require('./monitoring');
const { processRun } = require('./notify-run');
const { resolveSiteSettings } = require('../config/site-settings');
const scenario = outcome => ({
  name: 'cart',
  file: 'cart.ts',
  project: 'Chrome',
  outcome,
  attempts: [],
});
const summary = outcome => ({ metadata: { mode: 'smoke' }, scenarios: [scenario(outcome)] });
test('incident transitions group repeats and never recover a skipped check', () => {
  let prior = {};
  for (const [index, outcome] of ['failed', 'failed', 'failed', 'skipped', 'passed'].entries()) {
    const result = transition(prior, summary(outcome), String(index));
    assert.deepEqual(
      result.events.map(e => e.state),
      [['new'], ['confirmed'], [], [], ['recovered']][index],
    );
    prior = result.state;
  }
  assert.equal(transition(prior, summary('failed'), '4').events.length, 0);
  assert.notEqual(
    scope(summary('passed')),
    scope({ ...summary('passed'), metadata: { mode: 'full' } }),
  );
});
test('classification and candidate comparisons preserve unknown checks', () => {
  for (const [text, category] of [
    ['HTTP 429', 'blocked'],
    ['Cloudflare challenge', 'blocked'],
    ['Product not found', 'product-missing'],
    ['strict mode violation', 'selector'],
    ['ECONNRESET', 'infrastructure'],
    ['expect(price) Expected: 4', 'storefront'],
  ])
    assert.equal(
      classification({ ...scenario('failed'), attempts: [{ errors: [text] }] }),
      category,
    );
  assert.equal(compareReports(summary('failed'), summary('passed'))[0].change, 'regression');
  assert.equal(compareReports(summary('skipped'), summary('failed'))[0].change, 'unverified');
  assert.deepEqual(scriptChanges(['b'], ['a']), { baseline: false, added: ['b'], removed: ['a'] });
  assert.equal(scriptChanges(['b'], null).baseline, true);
});
test('monitoring configuration validates expectation limits and maintenance dates', () => {
  assert.throws(() => resolveSiteSettings({ expectations: { minProducts: 101 } }));
  assert.throws(() => resolveSiteSettings({ expectations: { currency: 'bad' } }));
  assert.throws(() => resolveSiteSettings({ expectations: { paymentPath: '//elsewhere.test' } }));
  assert.throws(() =>
    resolveSiteSettings({ notifications: { maintenance: [{ start: 'bad', end: 'bad' }] } }),
  );
});
test('webhook delivery retries after failure and maintenance, records recovery and does not repeat', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'monitoring-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let status = 500;
  const messages = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    messages.push(JSON.parse(body));
    response.writeHead(status);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {
    MONITORING_WEBHOOK_URL: `http://127.0.0.1:${server.address().port}`,
    REPORT_BASE_URL: 'https://reports.example.test',
  };
  async function run(id, outcome, options = { enabled: true }) {
    const dir = path.join(root, 'shop', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'run-metadata.json'),
      JSON.stringify({
        phase: 'finished',
        mode: 'smoke',
        site: { slug: 'shop' },
        scenarios: [scenario(outcome)],
      }),
    );
    await processRun(dir, options, env);
    return JSON.parse(fs.readFileSync(path.join(dir, 'notifications.json')));
  }
  assert.equal((await run('one', 'failed')).status, 'failed');
  status = 200;
  assert.equal(
    (
      await run('two', 'failed', {
        enabled: true,
        maintenance: [{ start: '2000-01-01', end: '2100-01-01' }],
      })
    ).suppressed,
    true,
  );
  assert.equal(messages.length, 1);
  assert.equal((await run('three', 'failed')).status, 'delivered');
  assert.deepEqual(
    messages[1].events.map(e => e.state),
    ['new', 'confirmed'],
  );
  await run('three', 'failed');
  assert.equal(messages.length, 2);
  await run('four', 'skipped');
  assert.equal(messages.length, 2);
  await run('five', 'passed');
  assert.equal(messages[2].events[0].state, 'recovered');
  assert.match(messages[2].reportUrl, /^https:\/\/reports.example.test\/reports\/shop\//);
});
test('notification records configuration, HTTP and missing-response failures without losing pending events', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-diagnostics-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let mode = 'http';
  const received = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    received.push(JSON.parse(body));
    if (mode === 'lost') return request.socket.destroy();
    response.writeHead(mode === 'http' ? 429 : 204);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/private-webhook`;
  async function run(id, webhook) {
    const dir = path.join(root, 'shop', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-metadata.json'), JSON.stringify({
      phase: 'finished', mode: 'smoke', site: { slug: 'shop' }, scenarios: [scenario('failed')],
    }));
    await processRun(dir, { enabled: true }, { MONITORING_WEBHOOK_URL: webhook });
    return JSON.parse(fs.readFileSync(path.join(dir, 'notifications.json')));
  }
  const invalid = await run('one', 'http://private-user:private-password@example.test/');
  assert.equal(invalid.failureKind, 'configuration');
  assert.equal(invalid.status, 'failed');
  assert.equal(received.length, 0);
  const rejected = await run('two', endpoint);
  assert.equal(rejected.failureKind, 'http-response');
  assert.equal(rejected.httpStatus, 429);
  assert.deepEqual(received[0].events.map(event => event.state), ['new', 'confirmed']);
  mode = 'lost';
  const lost = await run('three', endpoint);
  assert.equal(lost.failureKind, 'no-response');
  assert.equal(lost.status, 'failed');
  assert.ok(received.length >= 2, 'receiver observed a request before the response was lost');
  mode = 'ok';
  const delivered = await run('four', endpoint);
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.failureKind, undefined);
  assert.deepEqual(received.at(-1).events.map(event => event.state), ['new', 'confirmed']);
  for (const result of [invalid, rejected, lost, delivered])
    assert.doesNotMatch(JSON.stringify(result), /private-user|private-password|private-webhook/);
});
test('notification records accepted response when saving delivery state fails', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const server = http.createServer((request, response) => {
    request.resume();
    request.on('end', () => { response.writeHead(204); response.end(); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const dir = path.join(root, 'shop', 'one');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-metadata.json'), JSON.stringify({
    phase: 'finished', mode: 'smoke', site: { slug: 'shop' }, scenarios: [scenario('failed')],
  }));
  const rename = fs.renameSync;
  let stateWrites = 0;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target.includes(`${path.sep}.monitoring${path.sep}`) && ++stateWrites === 2)
      throw new Error('simulated write failure');
    return rename(source, target);
  });
  await processRun(dir, { enabled: true }, {
    MONITORING_WEBHOOK_URL: `http://127.0.0.1:${server.address().port}/`,
  });
  const delivery = JSON.parse(fs.readFileSync(path.join(dir, 'notifications.json')));
  assert.equal(delivery.status, 'failed');
  assert.equal(delivery.failureKind, 'state-save');
  const stateDir = path.join(root, 'shop', '.monitoring');
  const stateFile = fs.readdirSync(stateDir).find(name => name.endsWith('.json'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, stateFile))).pending.length, 1);
});
test('a missing notification record is marked unverified without resending the same run', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-missing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let mode = 'accepted';
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests++;
    request.resume();
    request.on('end', () => {
      if (mode === 'lost') return request.socket.destroy();
      response.writeHead(204); response.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { MONITORING_WEBHOOK_URL: `http://127.0.0.1:${server.address().port}/` };
  for (const [site, initialMode, pendingCount] of [['accepted', 'accepted', 0], ['lost', 'lost', 1]]) {
    mode = initialMode;
    const dir = path.join(root, site, 'one');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-metadata.json'), JSON.stringify({
      phase: 'finished', mode: 'smoke', site: { slug: site }, scenarios: [scenario('failed')],
    }));
    await processRun(dir, { enabled: true }, env);
    const file = path.join(dir, 'notifications.json');
    fs.unlinkSync(file);
    const before = requests;
    await processRun(dir, { enabled: true }, env);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
      status: 'unverified', failureKind: 'record-missing', pendingCount,
    });
    assert.equal(requests, before);
    await processRun(dir, { enabled: true }, env);
    assert.equal(requests, before);
  }
});
test('script drift uses a successful inventory and preserves its baseline when collection is skipped', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'script-drift-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  async function run(id, scripts, outcome = 'passed') {
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    fs.writeFileSync(
      path.join(dir, 'run-metadata.json'),
      JSON.stringify({
        phase: 'finished',
        scenarios: [{ ...scenario(outcome), name: 'third-party script inventory' }],
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'third-party-scripts.json'),
      JSON.stringify({ complete: true, scripts }),
    );
    await processRun(dir);
    return fs.existsSync(path.join(dir, 'script-changes.json'))
      ? JSON.parse(fs.readFileSync(path.join(dir, 'script-changes.json')))
      : null;
  }
  assert.equal((await run('one', ['old.js'])).baseline, true);
  assert.equal(await run('two', [], 'skipped'), null);
  assert.deepEqual(await run('three', ['new.js']), {
    baseline: false,
    added: ['new.js'],
    removed: ['old.js'],
  });
});
test('global runner errors are reported separately and recover only after a completed run', () => {
  const failed = transition(
    {},
    { ...summary('not-run'), globalErrors: ['ECONNRESET'], status: 'global-errors' },
    'one',
  );
  assert.equal(failed.events[0].category, 'infrastructure');
  const skipped = transition(failed.state, { ...summary('skipped'), status: 'incomplete' }, 'two');
  assert.equal(skipped.events.length, 0);
  assert.equal(
    transition(skipped.state, { ...summary('passed'), status: 'passed' }, 'three').events[0].state,
    'recovered',
  );
});
test('history preserves missing metrics and calculates the median of measured samples', t => {
  const { catalog } = require('./report-catalog');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'shop', '2026-10-13_12-00-00-001');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'results.json'),
    JSON.stringify({ stats: { expected: 2, unexpected: 1 } }),
  );
  assert.equal(catalog(root)[0].runs[0].lcp, null);
  assert.deepEqual(catalog(root)[0].runs[0].categories, []);
  fs.writeFileSync(path.join(dir, 'run-metadata.json'), JSON.stringify({
    phase: 'finished', mode: 'full', selection: { categories: ['seo', 'ux', null, 7] },
  }));
  fs.writeFileSync(
    path.join(dir, 'web-vitals.json'),
    JSON.stringify({
      documents: [
        { metrics: { lcp: { status: 'measured', value: 1000 } } },
        { metrics: { lcp: { status: 'measured', value: 3000 } } },
        { metrics: { lcp: { status: 'unmeasured', value: 0 } } },
      ],
    }),
  );
  const run = catalog(root)[0].runs[0];
  assert.equal(run.lcp, 2000);
  assert.equal(run.passRate, 67);
  assert.deepEqual(run.categories, ['seo', 'ux']);
});
test('muting one problem defers its webhook events without hiding failures', async t => {
  const { listIssues, updateIssue } = require('./issues');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mute-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const messages = [];
  const server = http.createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    messages.push(JSON.parse(body)); response.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function run(id, outcome) {
    const dir = path.join(root, 'shop', id); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-metadata.json'), JSON.stringify({ phase: 'finished', mode: 'smoke', site: { slug: 'shop' }, scenarios: [scenario(outcome)] }));
    await processRun(dir, { enabled: true }, { MONITORING_WEBHOOK_URL: `http://127.0.0.1:${server.address().port}` });
  }
  await run('one', 'failed');
  const issue = listIssues(root)[0];
  const update = { site: 'shop', id: issue.id, severity: 'high', owner: '', note: '', mutedUntil: '2100-01-01T00:00:00Z' };
  updateIssue(root, update);
  await run('two', 'failed');
  assert.equal(messages.length, 1); assert.equal(listIssues(root)[0].count, 2);
  updateIssue(root, { ...update, mutedUntil: '', revision: 1 });
  await run('three', 'passed');
  assert.deepEqual(messages[1].events.map(e => e.state), ['confirmed', 'recovered']);
  assert.equal(listIssues(root).length, 0);
});
