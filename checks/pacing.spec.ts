import { expect } from '@playwright/test';
import { test } from '../tests/fixtures';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs';
import { RATE_LIMIT_FILE, paceAPI, paceContext, isLimited, assertNotLimited, recordRateLimit, runTraffic } from '../tests/pacing';

let server: Server;
const requests: number[] = [];
const origin = process.env.STORE_URL!;

test.beforeAll(async () => {
  fs.rmSync(RATE_LIMIT_FILE, { force: true });
  server = createServer((req, res) => {
    requests.push(Date.now());
    res.setHeader('Content-Type', 'text/html');
    if (req.url?.split('?')[0] === '/limited') {
      res.statusCode = 429;
      res.setHeader('Retry-After', '60');
    }
    res.end('<html><title>Local pacing test</title></html>');
  });
  await new Promise<void>(resolve =>
    server.listen(Number(new URL(origin).port), '127.0.0.1', resolve),
  );
});

test.afterAll(async () => {
  fs.rmSync(RATE_LIMIT_FILE, { force: true });
  await new Promise<void>(resolve => server.close(() => resolve()));
});

test('paces direct browser navigations and API get/post calls', async ({ browser, request }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await paceContext(context);
    const page = await context.newPage();
    await page.goto(origin);
    await page.goto(`${origin}/second`);
    await page.reload();
    await page.goto(`${origin}/second#same-document`);
    paceAPI(request);
    await request.get(origin);
    await context.request.post(origin);
    expect(runTraffic.documentRequests).toBe(3);
    expect(runTraffic.apiRequests).toBe(2);
    expect(runTraffic.requestPacingMs).toBeGreaterThanOrEqual(250);
    expect(runTraffic.testPacingMs).toBeGreaterThanOrEqual(0);
    expect(requests.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < requests.length; i++) {
      expect(requests[i] - requests[i - 1]).toBeGreaterThanOrEqual(50);
    }
  } finally {
    await context.close();
  }
});

test('shared fixture also paces pages created by Playwright', async ({ page }) => {
  const count = requests.length;
  await page.goto(origin);
  expect(requests.length).toBeGreaterThan(count);
  expect(runTraffic.documentRequests).toBe(1);
  expect(runTraffic.apiRequests).toBe(0);
});

test('rate-limit marker retains retry timing without recording the request URL', async ({ request }) => {
  paceAPI(request);
  try {
    const response = await request.get(`${origin}/limited?token=private-canary-value`);
    expect(response.status()).toBe(429);
    const contents = fs.readFileSync(RATE_LIMIT_FILE, 'utf8');
    const marker = JSON.parse(contents);
    expect(Date.parse(marker.retryAfter) - Date.parse(marker.time)).toBe(60_000);
    expect(Number.isFinite(Date.parse(marker.time))).toBe(true);
    expect(Object.keys(marker).sort()).toEqual(['retryAfter', 'time']);
    expect(contents).not.toContain('private-canary-value');
    expect(contents).not.toContain('/limited');
    expect(() => assertNotLimited()).toThrow('HTTP 429');
  } finally {
    fs.rmSync(RATE_LIMIT_FILE, { force: true });
  }
});

test('rate-limit marker normalizes supported retry deadlines and rejects raw header text', async () => {
  try {
    for (const [header, expected] of [
      ['0.0001', 'delta'],
      ['Wed, 01 Jan 2031 00:00:00 GMT', 'date'],
      ['private-header-canary', 'invalid'],
      ['9'.repeat(400), 'invalid'],
    ]) {
      recordRateLimit(429, `${origin}/private-path?token=private-query`, header);
      const contents = fs.readFileSync(RATE_LIMIT_FILE, 'utf8');
      const marker = JSON.parse(contents);
      expect(contents).not.toContain('private-');
      if (expected === 'delta')
        expect(Date.parse(marker.retryAfter) - Date.parse(marker.time)).toBe(1);
      else if (expected === 'date')
        expect(Date.parse(marker.retryAfter)).toBe(Date.parse(header));
      else expect(marker.retryAfter).toBeNull();
    }
  } finally {
    fs.rmSync(RATE_LIMIT_FILE, { force: true });
  }
});

test('records Retry-After and blocks requests after HTTP 429', async ({ browser, request }) => {
  test.fail(true, 'The automatic guard must mark a rate-limited test as failed');
  paceAPI(request);
  await request.get(`${origin}/limited`);
  expect(isLimited()).toBe(true);
  const marker = JSON.parse(fs.readFileSync(RATE_LIMIT_FILE, 'utf8'));
  expect(Date.parse(marker.retryAfter) - Date.parse(marker.time)).toBe(60_000);
  const count = requests.length;
  await expect(request.post(origin)).rejects.toThrow('HTTP 429');
  const context = await browser.newContext();
  try {
    await paceContext(context);
    const page = await context.newPage();
    await expect(page.goto(origin)).rejects.toThrow();
    expect(requests).toHaveLength(count);
  } finally {
    await context.close();
  }
});

test('shared fixture skips further tests after 429', async ({ page }) => {
  await page.goto(origin);
  throw new Error('This test must be skipped before sending a request');
});
