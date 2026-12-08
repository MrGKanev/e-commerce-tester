// Source: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/privacy/privacy.md
// Owned, locally fulfilled requests only. Configured-host observations do not establish legal compliance or all data flows.
import type { Page } from '@playwright/test';
import { test, expect } from '@playwright/test';
import { verifyTrackingConsent } from '../tests/commerce-expectations';
import type { AnalyticsSettings } from '../config/site-settings';

const config: AnalyticsSettings = {
  enabled: true, productId: 'fixture-only', observeMs: 100,
  acceptSelector: '#accept', rejectSelector: '#reject', trackers: ['tracker.example.test'],
  events: { view: 'view_item', add: 'add_to_cart', checkout: 'begin_checkout' },
};
const tracker = 'https://tracker.example.test/collect?token=private-consent-token';
type Mode = 'good' | 'early' | 'ignores-rejection' | 'forgets-rejection' | 'missing';
type Transport = 'fetch' | 'beacon' | 'image' | 'frame';

async function fixture(page: Page, endpoint = tracker, mode: Mode = 'good', transport: Transport = 'fetch') {
  let attempts = 0;
  const expected = new URL(endpoint).href;
  // Use the ordinary Playwright fixture, as the existing tracking suite does:
  // automatic consent handlers must not accept before the explicit test choice.
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.href === expected) attempts++;
    if (url.hostname !== 'fixture.test' || url.pathname !== '/')
      return route.fulfill({ contentType: route.request().resourceType() === 'image' ? 'image/svg+xml' : 'text/plain',
        body: route.request().resourceType() === 'image'
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' : 'fixture response' });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <html lang="en"><head><title>Owned consent calibration</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main>
      <h1>Consent fixture</h1><button id="accept" type="button">Accept</button><button id="reject" type="button">Reject</button>
      </main><script>
        const endpoint=${JSON.stringify(endpoint)},mode=${JSON.stringify(mode)},transport=${JSON.stringify(transport)};
        window.consentClicks=0;
        const ping=()=>{
          if(transport==='fetch')fetch(endpoint,{mode:'no-cors'}).catch(()=>{});
          else if(transport==='beacon')navigator.sendBeacon(endpoint,'fixture-only');
          else if(transport==='image'){const image=new Image();image.src=endpoint;document.body.append(image);}
          else{const frame=document.createElement('iframe');frame.title='Fixture request';frame.src=endpoint;document.body.append(frame);}
        };
        if(mode==='early'||(mode==='forgets-rejection'&&localStorage.fixtureConsent==='reject'))ping();
        document.getElementById('accept').onclick=()=>{window.consentClicks++;if(mode!=='missing')ping();};
        document.getElementById('reject').onclick=()=>{window.consentClicks++;localStorage.fixtureConsent='reject';if(mode==='ignores-rejection')ping();};
      </script></body></html>` });
  });
  return { attempts: () => attempts };
}

for (const [name, endpoint] of [
  ['exact', tracker],
  ['subdomain', 'https://cdn.tracker.example.test/collect?token=private-consent-token'],
  ['deep subdomain', 'https://deep.cdn.tracker.example.test/collect?token=private-consent-token'],
  ['uppercase normalization', 'https://TRACKER.EXAMPLE.TEST/collect?token=private-consent-token'],
  ['explicit port', 'https://tracker.example.test:8443/collect?token=private-consent-token'],
] as const) {
  const location = new URL(endpoint);
  test(`consent calibration: acceptance observes ${name} host ${location.host}`, async ({ page }) => {
    const isolation = await fixture(page, endpoint);
    const observed = await verifyTrackingConsent(page, config, 'accept', 'http://fixture.test/');
    expect(observed).toEqual(['tracker.example.test']);
    expect(isolation.attempts()).toBe(1);
    expect(JSON.stringify(observed)).not.toMatch(/private-consent|collect|8443|cdn/);
  });
}

for (const endpoint of [
  'https://tracker.example.test.attacker.test/collect',
  'https://nottracker.example.test/collect',
  'http://fixture.test/collect?destination=tracker.example.test',
]) {
  for (const choice of ['accept', 'reject'] as const) {
    test(`consent calibration: ${choice} does not match hostname text in ${new URL(endpoint).host}`, async ({ page }) => {
      const observed = new Set<string>();
      const isolation = await fixture(page, endpoint, choice === 'accept' ? 'good' : 'ignores-rejection');
      const run = verifyTrackingConsent(page, config, choice, 'http://fixture.test/', observed);
      if (choice === 'accept') await expect(run).rejects.toThrow('Expected trackers after acceptance');
      else await expect(run).resolves.toEqual([]);
      expect([...observed]).toEqual([]);
      // Traffic outside the configured domain scope is still real fixture traffic.
      expect(isolation.attempts()).toBe(1);
    });
  }
}

for (const transport of ['fetch', 'beacon', 'image', 'frame'] as const) {
  test(`consent calibration: ${transport} before choice is observed without activating consent`, async ({ page }) => {
    const isolation = await fixture(page, tracker, 'early', transport);
    const observed = new Set<string>();
    await expect(verifyTrackingConsent(page, config, 'accept', 'http://fixture.test/', observed))
      .rejects.toThrow('Tracking before consent');
    expect([...observed]).toEqual(['tracker.example.test']);
    expect(isolation.attempts()).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { consentClicks: number }).consentClicks)).toBe(0);
    expect(JSON.stringify([...observed])).not.toContain('private-consent-token');
  });
}

for (const mode of ['good', 'forgets-rejection'] as const) {
  test(`consent calibration: rejection reload policy ${mode}`, async ({ page }) => {
    const isolation = await fixture(page, tracker, mode);
    const run = verifyTrackingConsent(page, config, 'reject', 'http://fixture.test/');
    if (mode === 'good') await expect(run).resolves.toEqual([]);
    else await expect(run).rejects.toThrow('Rejection must survive reload');
    expect(isolation.attempts()).toBe(mode === 'good' ? 0 : 1);
    expect(await page.evaluate(() => localStorage.fixtureConsent)).toBe('reject');
  });
}

for (const mode of ['good', 'missing'] as const) {
  test(`consent calibration: ${mode} result removes the configured request listener`, async ({ page }) => {
    await fixture(page, tracker, mode);
    const observed = new Set<string>();
    const run = verifyTrackingConsent(page, config, 'accept', 'http://fixture.test/', observed);
    if (mode === 'good') await expect(run).resolves.toEqual(['tracker.example.test']);
    else await expect(run).rejects.toThrow('Expected trackers after acceptance');
    observed.clear();
    await page.evaluate(endpoint => fetch(endpoint, { mode: 'no-cors' }).then(() => {}).catch(() => {}), tracker);
    expect([...observed]).toEqual([]);
  });
}

test('consent calibration: a fresh no-choice load sends no configured fixture traffic', async ({ page }) => {
  const isolation = await fixture(page);
  await page.goto('http://fixture.test/', { waitUntil: 'load' });
  expect(isolation.attempts()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { consentClicks: number }).consentClicks)).toBe(0);
  expect(await page.evaluate(() => localStorage.fixtureConsent ?? null)).toBeNull();
});
