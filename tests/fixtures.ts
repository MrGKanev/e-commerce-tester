import { consentButton, acceptCookieConsent } from './cookie-consent';
import { controlEvent } from '../config/control-events';
import { installWebVitals, attachWebVitals, type VitalsSession } from './web-vitals';
let vitalSessions: VitalsSession[] = [];
import path from 'node:path';
import { readSiteSettings, type Capability } from '../config/site-settings';
const settings = readSiteSettings();
import { compatibleSpec } from '../scripts/platform-config';
import { beginComponentSelection, assertComponentSelected } from './component-selection';
let visitedUrls = new Set<string>();
import { test as base, chromium as originalChromium, type Browser } from '@playwright/test';
import {
  assertNotLimited,
  isLimited,
  paceAPI,
  paceContext,
  pauseBetweenTests,
  runTraffic,
} from './pacing';

export { expect } from '@playwright/test';
export type { Page, BrowserContext } from '@playwright/test';

let actualBrowserVersion: string | undefined;
let automateConsent = true;

function paceBrowser(browser: Browser): Browser {
  actualBrowserVersion = browser.version();
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const context = await newContext({ ...options, serviceWorkers: 'block' });
    await paceContext(context);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      if (automateConsent && settings.cookieConsent.mode === 'accept-all')
        await page.addLocatorHandler(consentButton(page, settings), async () => {
          await acceptCookieConsent(page, settings);
        });
      return page;
    };
    vitalSessions.push(await installWebVitals(context));
    context.on('page', page =>
      page.on('framenavigated', frame => {
        if (frame === page.mainFrame() && /^https?:/.test(frame.url())) {
          visitedUrls.add(frame.url());
          controlEvent({ type: 'url', url: frame.url() });
        }
      }),
    );
    return context;
  };
  return browser;
}

// Also covers explicitly launched Chromium contexts (e.g. Lighthouse).
export const chromium = {
  launch: async (...args: Parameters<typeof originalChromium.launch>) =>
    paceBrowser(await originalChromium.launch(...args)),
};

export const test = base.extend<{ politeRun: void }>({
  browser: [
    async ({ browser }, use) => {
      await use(paceBrowser(browser));
    },
    { scope: 'worker' },
  ],
  request: async ({ request }, use) => {
    paceAPI(request);
    await use(request);
  },
  politeRun: [
    async ({}, use, testInfo) => {
      visitedUrls = new Set();
      beginComponentSelection();
      if (process.env.CHECK_STEP)
        testInfo.annotations.push({ type: 'focused-check', description: process.env.CHECK_STEP });
      Object.assign(runTraffic, {
        browserRequests: 0,
        documentRequests: 0,
        apiRequests: 0,
        testPacingMs: 0,
        requestPacingMs: 0,
      });
      vitalSessions = [];
      const file = path.basename(testInfo.file);
      automateConsent = ![
        '15-gdpr.spec.ts',
        '44-security-monitoring.spec.ts',
        'security-monitoring.spec.ts',
      ].includes(file);
      if (!compatibleSpec(file, settings.platform)) {
        testInfo.annotations.push({
          type: 'not-applicable',
          description: `${file} is not a ${settings.platform} suite`,
        });
        base.skip(true, 'This test belongs to another commerce platform');
      }
      if (file === '29-content.spec.ts' && settings.spelling.mode === 'off') {
        testInfo.annotations.push({
          type: 'not-applicable',
          description: 'Spelling disabled for this store',
        });
        base.skip(true, 'Spelling disabled for this store');
      }
      const features: Record<string, Capability> = {
        '17-checkout.spec.ts': 'checkout',
        '25-discount-codes.spec.ts': 'discounts',
        '27-cross-sell.spec.ts': 'recommendations',
        '28-recently-viewed.spec.ts': 'recentlyViewed',
        '22-newsletter.spec.ts': 'newsletter',
        '19-filters.spec.ts': 'filters',
        '33-commerce-consistency.spec.ts': 'commerceConsistency',
        '18-variants.spec.ts': 'variants',
      };
      let feature = features[file];
      if (file === '26-currency-i18n.spec.ts')
        feature = /language|locale/i.test(testInfo.title) ? 'language' : 'currency';
      if (/mobile menu|hamburger/i.test(testInfo.title)) feature = 'mobileMenu';
      if (file === '21-trust.spec.ts' && /reviews|ratings/i.test(testInfo.title))
        feature = 'reviews';
      if (file === '05-cart.spec.ts' && /checkout/i.test(testInfo.title)) feature = 'checkout';
      if (feature && settings.capabilities[feature] === false) {
        testInfo.annotations.push({
          type: 'not-applicable',
          description: `${feature} disabled for this store`,
        });
        base.skip(true, `${feature} disabled for this store`);
      }
      base.skip(isLimited(), 'HTTP 429 received earlier; no more requests to this store');
      await pauseBetweenTests();
      try {
        await use();
      } finally {
        await attachWebVitals(vitalSessions, testInfo);
        await testInfo.attach('run-efficiency.json', {
          body: JSON.stringify(runTraffic),
          contentType: 'application/json',
        });
        for (const url of visitedUrls) testInfo.annotations.push({ type: 'url', description: url });
        if (actualBrowserVersion)
          testInfo.annotations.push({ type: 'browser-version', description: actualBrowserVersion });
        if (testInfo.status === testInfo.expectedStatus) assertComponentSelected();
      }
      assertNotLimited();
    },
    { auto: true },
  ],
});
