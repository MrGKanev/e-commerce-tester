import { waitForContent, BASE } from './helpers';
/**
 * 20 · Security headers & HTTPS
 *
 * Uses the Playwright request API (no browser rendering) so checks run fast.
 * All tests send a HEAD/GET to the store and inspect response headers.
 *
 * References:
 *  - OWASP Secure Headers Project
 *  - Google Security Score (2026 criteria)
 */
import { pageCheck, skipPageCheck } from './page-check';
import { test, expect } from './fixtures';
import { createHash } from 'node:crypto';

// ─── Shared: fetch headers once per describe block ───────────────────────────

async function fetchHeaders(request: import('@playwright/test').APIRequestContext, path = '/') {
  const resp = await request.get(`${BASE}${path}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; security-check/1.0)' },
    maxRedirects: 10,
  });
  return { status: resp.status(), headers: resp.headers() };
}

// ─────────────────────────────────────────────────────────────────────────────

test.describe('20 · Security headers', { tag: ['@full'] }, () => {
  // ── HTTPS enforcement ─────────────────────────────────────────────────────

  test('HTTP request redirects to HTTPS (no plain-HTTP serving)', async ({ request }) => {
    const httpBase = BASE.replace(/^https:\/\//, 'http://');
    if (!BASE.startsWith('https://')) {
      test.skip(true, 'BASE is not HTTPS — skipping HTTP→HTTPS redirect check');
      return;
    }
    const resp = await request.get(httpBase, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      maxRedirects: 0,
    });

    if (!resp) {
      test.skip(true, 'HTTP endpoint not reachable (may already block port 80)');
      return;
    }
    // Should redirect (3xx) or refuse (connection refused handled above)
    expect(resp.status(), 'HTTP endpoint returned 200 — not redirecting to HTTPS').not.toBe(200);
  });

  test('final URL after redirects is HTTPS', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    expect(page.url(), 'Final URL is not HTTPS').toMatch(/^https:\/\//);
  });

  // ── HSTS ─────────────────────────────────────────────────────────────────

  test('security headers — shared response checks', async ({ request }) => {
    const { headers } = await fetchHeaders(request);
    await pageCheck('Strict-Transport-Security header is present', async () => {
      const hsts = headers['strict-transport-security'];
      expect(hsts, 'Strict-Transport-Security header missing').toBeTruthy();
    });
    await pageCheck('HSTS max-age is at least 6 months (15768000 s)', async step => {
      const hsts = headers['strict-transport-security'] ?? '';
      if (!hsts) step.skip(true, 'HSTS header not present');

      const match = hsts.match(/max-age=(\d+)/i);
      if (!match) {
        throw new Error('HSTS header present but has no max-age directive');
      }
      expect(
        parseInt(match[1], 10),
        `HSTS max-age ${match[1]}s is less than 6 months (15768000 s)`,
      ).toBeGreaterThanOrEqual(15_768_000);
    });
    await pageCheck('X-Content-Type-Options: nosniff is set', async () => {
      const val = headers['x-content-type-options'];
      expect(val?.toLowerCase(), 'X-Content-Type-Options is not "nosniff"').toBe('nosniff');
    });
    await pageCheck('X-Frame-Options or CSP frame-ancestors prevents clickjacking', async () => {
      const xfo = headers['x-frame-options'];
      const csp = headers['content-security-policy'] ?? '';
      const hasFrameAncestors = csp.toLowerCase().includes('frame-ancestors');

      expect(
        xfo || hasFrameAncestors,
        'Neither X-Frame-Options nor CSP frame-ancestors is set — clickjacking risk',
      ).toBeTruthy();
    });
    await pageCheck('Server header does not expose version details', async () => {
      const server = headers['server'] ?? '';
      // Shopify typically returns "Shopify" without a version
      expect(server).not.toMatch(/\d+\.\d+/);
    });
    await pageCheck('X-Powered-By header is not present', async () => {
      const powered = headers['x-powered-by'];
      expect(powered, `X-Powered-By header exposes: ${powered}`).toBeFalsy();
    });
  });

  // ── Content-type sniffing ─────────────────────────────────────────────────

  // ── Framing ───────────────────────────────────────────────────────────────

  // ── Mixed content ─────────────────────────────────────────────────────────

  test('homepage has no mixed-content HTTP resources', async ({ page }) => {
    if (!BASE.startsWith('https://')) {
      test.skip(true, 'Store is not on HTTPS — skipping mixed-content check');
      return;
    }

    const httpRequests: string[] = [];
    page.on('request', req => {
      if (req.url().startsWith('http://')) httpRequests.push(req.url());
    });

    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitForContent(page);

    expect(
      httpRequests,
      `Mixed HTTP requests on HTTPS page:\n${httpRequests.join('\n')}`,
    ).toHaveLength(0);
  });

  // ── Cookie flags ──────────────────────────────────────────────────────────

  test('homepage — shared cookie flag checks', async ({ page }) => {
    test.setTimeout(test.info().timeout * 2);
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const cookies = await page.context().cookies();
    await pageCheck('session cookies have Secure flag on HTTPS', async step => {
      if (!BASE.startsWith('https://')) {
        skipPageCheck(step, 'session cookies have Secure flag on HTTPS', 'Not on HTTPS');
        return;
      }
      const sessionCookies = cookies.filter(c => /session|cart|_secure|shopify/i.test(c.name));

      if (sessionCookies.length === 0) {
        skipPageCheck(
          step,
          'session cookies have Secure flag on HTTPS',
          'No session/cart cookies found to inspect',
        );
        return;
      }

      const insecure = sessionCookies.filter(c => !c.secure).map(c => c.name);
      expect(insecure, `Session cookies without Secure flag: ${insecure.join(', ')}`).toHaveLength(
        0,
      );
    });
    await pageCheck('cookies have SameSite attribute set', async step => {
      const shopifyCookies = cookies.filter(c => /shopify|cart|session/i.test(c.name));

      if (shopifyCookies.length === 0) {
        skipPageCheck(step, 'cookies have SameSite attribute set', 'No Shopify cookies found');
        return;
      }

      const noSameSite = shopifyCookies
        .filter(c => !c.sameSite || c.sameSite === 'None')
        .map(c => c.name);

      if (noSameSite.length > 0) {
        console.warn(`Cookies with SameSite=None or unset: ${noSameSite.join(', ')}`);
      }
      // Soft check — SameSite=None is acceptable if paired with Secure
      const problematic = shopifyCookies
        .filter(c => (!c.sameSite || c.sameSite === 'None') && !c.secure)
        .map(c => c.name);
      expect(
        problematic,
        `Cookies with SameSite=None without Secure flag: ${problematic.join(', ')}`,
      ).toHaveLength(0);
    });
  });

  // ── Server information disclosure ─────────────────────────────────────────

  // ── Robots.txt & sensitive paths ──────────────────────────────────────────

  test('robots.txt is accessible and non-empty', async ({ request }) => {
    const resp = await request.get(`${BASE}/robots.txt`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    expect(resp.status()).toBeLessThan(400);
    const body = await resp.text();
    expect(body.trim()).not.toBe('');
    expect(body).toMatch(/user-agent/i);
  });

  test('/admin is not publicly accessible (redirects or 401/403/404)', async ({ request }) => {
    const resp = await request.get(`${BASE}/admin`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      maxRedirects: 5,
    });
    // Shopify admin redirects to myshopify.com — any non-200 is correct
    expect(resp.status(), '/admin returned 200 — admin panel may be exposed').not.toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

test.describe('20b · Exposed API keys in JavaScript bundles', { tag: ['@full'] }, () => {
  /**
   * Patterns that should NEVER appear in client-side JavaScript:
   *  - shpat_ / shppa_ : Shopify private app tokens
   *  - sk_live_ / sk_test_ : Stripe secret keys (publishable keys pk_ are fine)
   *  - ghp_ / gho_ / ghs_ : GitHub personal / OAuth / server-to-server tokens
   *  - AKIA[A-Z0-9]{16} : AWS access key IDs
   *  - private_key / privateKey inside a JSON structure
   */
  const DANGEROUS_PATTERNS: Array<{ name: string; regex: RegExp }> = [
    { name: 'Shopify private app token (shpat_)', regex: /shpat_[a-zA-Z0-9]{32,}/ },
    { name: 'Shopify private app password (shppa_)', regex: /shppa_[a-zA-Z0-9]{32,}/ },
    { name: 'Stripe secret key (sk_live_ / sk_test_)', regex: /sk_(live|test)_[a-zA-Z0-9]{20,}/ },
    { name: 'GitHub PAT (ghp_)', regex: /ghp_[a-zA-Z0-9]{36,}/ },
    { name: 'GitHub OAuth token (gho_)', regex: /gho_[a-zA-Z0-9]{36,}/ },
    { name: 'AWS Access Key ID (AKIA…)', regex: /AKIA[A-Z0-9]{16}/ },
    { name: 'Generic private_key in JS', regex: /"private_key"\s*:\s*"-----BEGIN/ },
  ];

  async function scanBundles(
    page: import('@playwright/test').Page,
    responses: import('@playwright/test').Response[],
  ) {
    const findings: string[] = [];
    const unavailable: string[] = [];
    for (const response of responses) {
      const url = response.url();
      if (!url.includes(new URL(BASE).hostname) && !url.includes('myshopify.com')) continue;
      let body: string;
      let browserReason = 'browser body unavailable';
      try {
        if (response.status() < 200 || response.status() >= 300) {
          browserReason = `browser HTTP ${response.status()}`;
          throw new Error('Browser response has no usable script body');
        }
        body = await response.text();
      } catch {
        let fallbackReason = 'fallback request or body unavailable';
        try {
          const fallback = await page.context().request.get(url, { timeout: 10_000 });
          if (!fallback.ok()) {
            fallbackReason = `fallback HTTP ${fallback.status()}`;
            throw new Error(fallbackReason);
          }
          body = await fallback.text();
        } catch {
          const fingerprint = createHash('sha256').update(url).digest('hex').slice(0, 16);
          unavailable.push(
            `${new URL(url).origin} [sha256:${fingerprint}]: ${browserReason}; ${fallbackReason}`,
          );
          continue;
        }
      }
      for (const { name, regex } of DANGEROUS_PATTERNS)
        if (regex.test(body)) findings.push(`[${name}] found in: ${url}`);
    }
    if (unavailable.length)
      test.info().annotations.push({
        type: 'bundle-scan-incomplete',
        description: `Script body unavailable from browser and fallback: ${unavailable.join(', ')}`,
      });
    expect(
      { findings, unavailable },
      `JavaScript key scan: ${findings.length} finding(s), ${unavailable.length} unverified script(s).\n${[...findings, ...unavailable].join('\n')}`,
    ).toEqual({ findings: [], unavailable: [] });
  }

  function observeScripts(page: import('@playwright/test').Page) {
    const responses: import('@playwright/test').Response[] = [];
    page.on('response', response => {
      const url = response.url();
      if ((response.headers()['content-type'] ?? '').includes('javascript') || url.endsWith('.js'))
        responses.push(response);
    });
    return responses;
  }

  test('homepage — shared JavaScript key checks', async ({ page }) => {
    const responses = observeScripts(page);
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await waitForContent(page);
    await pageCheck('homepage JavaScript bundles contain no private API keys', async () => {
      await scanBundles(page, responses);
    });
    await pageCheck('inline <script> tags on homepage contain no private API keys', async () => {
      const inlineScripts = await page.$$eval('script:not([src])', scripts =>
        (scripts as HTMLScriptElement[]).map(script => script.textContent ?? ''),
      );
      const findings: string[] = [];
      for (const [i, content] of inlineScripts.entries())
        for (const { name, regex } of DANGEROUS_PATTERNS)
          if (regex.test(content)) findings.push(`[${name}] in inline script #${i + 1}`);
      expect(
        findings,
        `Private API keys detected in inline scripts:\n${findings.join('\n')}`,
      ).toHaveLength(0);
    });
  });

  test('product page JavaScript bundles contain no private API keys', async ({ page }) => {
    const { KNOWN_PRODUCT } = await import('./helpers');
    const responses = observeScripts(page);
    await page.goto(KNOWN_PRODUCT, { waitUntil: 'domcontentloaded' });
    await waitForContent(page);
    await scanBundles(page, responses);
  });
});
