'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'reports/local-ai-discovery');
const specs = suites => suites.flatMap(suite => [...(suite.specs || []), ...specs(suite.suites || [])]);
function attachment(test, name) {
  const item = test.results.flatMap(result => result.attachments || []).find(entry => entry.name === name);
  assert.ok(item, `Missing ${name}`);
  return JSON.parse(item.path ? fs.readFileSync(item.path, 'utf8') : Buffer.from(item.body, 'base64').toString('utf8'));
}
async function main() {
  fs.mkdirSync(output, { recursive: true });
  let mode = '';
  const counts = {};
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://fixture').pathname;
    counts[pathname] = (counts[pathname] || 0) + 1;
    if (pathname === '/robots.txt') {
      if (mode === 'robots-html') {
        response.writeHead(200); response.end('<!doctype html><title>Error</title><p>User-agent: * Disallow: /</p>'); return;
      }
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('User-agent: *\nAllow: /\nUser-agent: GPTBot\nDisallow: /\nUser-agent: OAI-SearchBot\nDisallow: /products/private\n');
    } else if (pathname === '/llms.txt' && mode === 'absent') {
      response.writeHead(404, { 'content-type': 'text/plain' }); response.end('Missing');
    } else if (pathname === '/llms.txt' && mode === 'valid') {
      response.writeHead(200, { 'content-type': 'text/plain' }); response.end('# Store\n\n- [Catalog](/catalog)');
    } else if (pathname === '/llms.txt' && mode === 'redirect') {
      response.writeHead(302, { location: '/elsewhere' }); response.end();
    } else if (pathname === '/llms.txt' && mode === 'unavailable') {
      response.writeHead(503, { 'content-type': 'text/plain' }); response.end('Unavailable');
    } else if (pathname === '/llms.txt') {
      response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>Fallback</title>');
    } else { response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    for (mode of ['absent', 'html', 'valid', 'redirect', 'unavailable', 'robots-html']) {
      const outputFile = path.join(output, `${mode}.json`);
      const env = { ...process.env, STORE_URL: origin, SITE_SLUG: `ai-discovery-${mode}`, PRODUCT_HANDLE: 'private', PRODUCT_HANDLE_2: 'public', SITE_SETTINGS_JSON: JSON.stringify({ platform: 'shopify', url: origin, cookieConsent: { mode: 'none' } }), AI_DISCOVERY_RESULTS: outputFile, TEST_DELAY_MS: '0', TEST_JITTER_MS: '0', REQUEST_DELAY_MS: '0', REQUEST_JITTER_MS: '0' };
      const code = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '--config=checks/ai-discovery-entry.config.ts'], { cwd: root, env, stdio: 'inherit' });
        child.once('error', reject); child.once('exit', resolve);
      });
      assert.equal(code, 0, mode);
      const cases = specs(JSON.parse(fs.readFileSync(outputFile, 'utf8')).suites).flatMap(spec => spec.tests.map(test => ({ title: spec.title, ...test })));
      const robots = attachment(cases.find(test => test.title.includes('robots.txt')), 'ai-crawler-policy.json');
      if (mode === 'robots-html') assert.equal(robots.status, 'unverified');
      else {
        const product = robots.pages.find(page => page.path === '/products/private');
        assert.equal(product.decisions.find(item => item.token === 'GPTBot').status, 'disallowed');
        assert.equal(product.decisions.find(item => item.token === 'OAI-SearchBot').status, 'disallowed');
        assert.equal(product.decisions.find(item => item.token === 'Googlebot').status, 'allowed');
      }
      const llms = attachment(cases.find(test => test.title.includes('llms.txt')), 'llms-txt.json');
      const expected = { absent: 'absent', html: 'html-response', valid: 'present', redirect: 'unverified', unavailable: 'unverified', 'robots-html': 'html-response' };
      assert.equal(llms.status, expected[mode]);
      if (mode === 'valid') { assert.equal(llms.hasHeading, true); assert.equal(llms.hasMarkdownLink, true); }
    }
    assert.equal(counts['/robots.txt'], 6);
    assert.equal(counts['/llms.txt'], 6);
    assert.equal(counts['/elsewhere'] || 0, 0, 'Redirects must not be followed');
    console.log('AI discovery entry: bot-specific policy and optional llms responses passed; one request per resource per run.');
  } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
