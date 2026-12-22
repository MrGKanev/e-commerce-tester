import { controlEvent } from '../config/control-events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { APIRequestContext, BrowserContext } from '@playwright/test';

const origin = new URL(process.env.STORE_URL || 'https://zerno.co').origin;
export const RATE_LIMIT_FILE = path.resolve(
  process.env.RATE_LIMIT_DIR || '.',
  `.rate-limit.${process.env.SITE_SLUG || new URL(origin).hostname}.json`,
);

function milliseconds(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be non-negative`);
  return value;
}

export async function pauseBetweenTests(): Promise<void> {
  const started = performance.now();
  try {
    await delay(
      milliseconds('TEST_DELAY_MS', 5000) + Math.random() * milliseconds('TEST_JITTER_MS', 3000),
    );
  } finally {
    runTraffic.testPacingMs += performance.now() - started;
  }
}

// One queue per worker: concurrent navigations/API calls are spaced as well.
let queue = Promise.resolve();
export function paceRequest(): Promise<void> {
  queue = queue.then(async () => {
    assertNotLimited();
    const started = performance.now();
    try {
      await delay(
        milliseconds('REQUEST_DELAY_MS', 2000) +
          Math.random() * milliseconds('REQUEST_JITTER_MS', 2000),
      );
    } finally {
      runTraffic.requestPacingMs += performance.now() - started;
    }
    assertNotLimited();
  });
  return queue;
}

export function isLimited(): boolean {
  return fs.existsSync(RATE_LIMIT_FILE);
}

export function assertNotLimited(): void {
  if (isLimited())
    throw new Error('Store returned HTTP 429; remaining store requests are stopped. Retry later.');
}

// Persist a deadline, not arbitrary response-header text. Rounding up avoids
// shortening a fractional delay; invalid/unrepresentable values use backoff.
function retryDeadline(value: string | null, observedAt: number): string | null {
  if (!value?.trim()) return null;
  const text = value.trim();
  const deadline = /^\d+(?:\.\d+)?$/.test(text)
    ? observedAt + Number(text) * 1000
    : Date.parse(text);
  if (!Number.isFinite(deadline) || Math.abs(deadline) > 8640000000000000) return null;
  return new Date(Math.ceil(deadline)).toISOString();
}

export function recordRateLimit(status: number, url: string, retryAfter: string | null): void {
  if (status !== 429 || new URL(url).origin !== origin) return;
  const observedAt = Date.now();
  fs.writeFileSync(
    RATE_LIMIT_FILE,
    JSON.stringify({ retryAfter: retryDeadline(retryAfter, observedAt), time: new Date(observedAt).toISOString() }),
  );
}

// Worker-local attempt counts; no URLs, extra requests or response bodies are retained.
export const runTraffic = {
  browserRequests: 0,
  documentRequests: 0,
  apiRequests: 0,
  testPacingMs: 0,
  requestPacingMs: 0,
};

const wrapped = new WeakSet<APIRequestContext>();
const observedContexts = new WeakSet<BrowserContext>();
export function paceAPI(request: APIRequestContext): void {
  if (wrapped.has(request)) return;
  wrapped.add(request);
  // Playwright verbs (get/post/etc.) delegate to fetch; pace each call once.
  const original = request.fetch.bind(request);
  request.fetch = async (...args: Parameters<APIRequestContext['fetch']>) => {
    await paceRequest();
    controlEvent({ type: 'url', url: typeof args[0] === 'string' ? args[0] : args[0].url() });
    runTraffic.apiRequests++;
    const response = await original(...args);
    recordRateLimit(response.status(), response.url(), response.headers()['retry-after'] ?? null);
    return response;
  };
}

export async function paceContext(context: BrowserContext): Promise<void> {
  paceAPI(context.request);
  if (!observedContexts.has(context)) {
    observedContexts.add(context);
    context.on('request', request => {
      if (!/^https?:/.test(request.url())) return;
      runTraffic.browserRequests++;
      if (request.isNavigationRequest() && request.frame().parentFrame() === null)
        runTraffic.documentRequests++;
    });
  }
  context.on('response', response => {
    recordRateLimit(response.status(), response.url(), response.headers()['retry-after'] ?? null);
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.fallback();
    if (isLimited()) return route.abort('blockedbyclient');
    // Leave static asset loading intact; pace documents and dynamic API requests.
    if (request.isNavigationRequest() || ['xhr', 'fetch'].includes(request.resourceType())) {
      try {
        await paceRequest();
      } catch {
        return route.abort('blockedbyclient');
      }
    }
    await route.fallback();
  });
}
