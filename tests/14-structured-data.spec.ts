/**
 * Structured Data & Open Graph tests
 *
 * Validates JSON-LD schemas and OG meta tags for:
 *  - SEO rich snippets (Product, WebSite, Organization)
 *  - Social sharing previews (og:title, og:image, og:description)
 *  - Technical SEO (canonical URLs, sitemap, robots.txt)
 */
import { test, expect } from './fixtures';
import { pageCheck } from './page-check';
import { BASE, KNOWN_PRODUCT } from './helpers';
import { inspectCrawlerPolicy, inspectLlmsText } from './ai-discovery';
import { pageInventory } from './inventory';
import { assertNotLimited } from './pacing';

// ─── Shared helpers ──────────────────────────────────────────────────────────

type AnyPage = import('@playwright/test').Page;

/** Parse all JSON-LD script tags on the current page. */
async function getJsonLd(page: AnyPage): Promise<unknown[]> {
  return page.$$eval('script[type="application/ld+json"]', scripts =>
    scripts
      .map(s => {
        try {
          return JSON.parse(s.textContent ?? '');
        } catch {
          return null;
        }
      })
      .filter(Boolean),
  );
}

/** Find the first schema of a given @type (also searches @graph arrays). */
function findSchema(schemas: unknown[], type: string): Record<string, unknown> | undefined {
  for (const s of schemas as Record<string, unknown>[]) {
    if (s['@type'] === type) return s;
    const graph = s['@graph'];
    if (Array.isArray(graph)) {
      const found = (graph as Record<string, unknown>[]).find(g => g['@type'] === type);
      if (found) return found;
    }
  }
  return undefined;
}

/** Read a <meta property|name="…"> content attribute. */
async function getMeta(page: AnyPage, prop: string): Promise<string | null> {
  const meta = page.locator(`meta[property="${prop}"], meta[name="${prop}"]`).first();
  if ((await meta.count()) === 0) return null;
  return meta.getAttribute('content');
}

// ─── Tests ───────────────────────────────────────────────────────────────────

test.describe('14 · Structured Data & Open Graph', { tag: ['@full'] }, () => {
  // ── Homepage JSON-LD ───────────────────────────────────────────────────────

  test('homepage — structured data and Open Graph', async ({ page }) => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await pageCheck('homepage — has WebSite, Organization, or Store JSON-LD', async () => {
      const schemas = await getJsonLd(page);
      console.log(
        `Homepage JSON-LD types: ${(schemas as Record<string, unknown>[]).map(s => s['@type']).join(', ')}`,
      );

      const found =
        findSchema(schemas, 'WebSite') ??
        findSchema(schemas, 'Organization') ??
        findSchema(schemas, 'Store');

      expect(found, `No WebSite / Organization / Store schema found on homepage`).toBeDefined();
    });
    await pageCheck('homepage — og:title and og:description are present', async () => {
      const ogTitle = await getMeta(page, 'og:title');
      const ogDescription = await getMeta(page, 'og:description');

      expect(ogTitle, 'og:title meta tag is missing or empty').toBeTruthy();
      expect(ogDescription, 'og:description meta tag is missing or empty').toBeTruthy();
    });
    await pageCheck('homepage — og:image is an absolute URL', async () => {
      const ogImage = await getMeta(page, 'og:image');
      console.log(`Homepage og:image: ${ogImage?.slice(0, 80)}`);

      expect(ogImage, 'og:image meta tag is missing').toBeTruthy();
      expect(
        ogImage?.startsWith('http') || ogImage?.startsWith('//'),
        `og:image "${ogImage}" is not an absolute URL`,
      ).toBe(true);
    });
  });

  // ── Product page JSON-LD ──────────────────────────────────────────────────

  test('product page — structured data and Open Graph', async ({ page }) => {
    await page.goto(KNOWN_PRODUCT, { waitUntil: 'domcontentloaded' });
    await pageCheck('product page — has Product JSON-LD schema', async () => {
      const schemas = await getJsonLd(page);

      const product = findSchema(schemas, 'Product');
      expect(
        product,
        `No Product schema found. Schemas: ${(schemas as Record<string, unknown>[]).map(s => s['@type']).join(', ')}`,
      ).toBeDefined();
    });
    await pageCheck('product page — Product schema has name and offers', async step => {
      const schemas = await getJsonLd(page);
      const product = findSchema(schemas, 'Product');

      if (!product) {
        step.skip(true, 'No Product schema — covered by previous test');
        return;
      }

      expect(product['name'], 'Product schema missing "name"').toBeTruthy();
      expect(product['offers'], 'Product schema missing "offers"').toBeDefined();

      // Validate offers fields
      const raw = product['offers'];
      const offer = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown>;
      if (offer && typeof offer === 'object') {
        expect(
          offer['price'] ?? offer['lowPrice'],
          'Offer missing "price" or "lowPrice"',
        ).toBeDefined();
        expect(offer['priceCurrency'], 'Offer missing "priceCurrency"').toBeTruthy();
      }
    });
    await pageCheck('product page — Product schema has image field', async step => {
      const schemas = await getJsonLd(page);
      const product = findSchema(schemas, 'Product');

      if (!product) {
        step.skip(true, 'No Product schema');
        return;
      }

      expect(product['image'], 'Product schema missing "image"').toBeDefined();

      if (!product['description']) {
        console.warn('Product schema is missing "description" (recommended for rich snippets)');
      }
    });
    await pageCheck('product page — og:title and og:image are present', async () => {
      const ogTitle = await getMeta(page, 'og:title');
      const ogImage = await getMeta(page, 'og:image');
      const ogType = await getMeta(page, 'og:type');

      console.log(
        `Product OG: title="${ogTitle}", type="${ogType}", image="${ogImage?.slice(0, 60)}"`,
      );

      expect(ogTitle, 'og:title missing on product page').toBeTruthy();
      expect(ogImage, 'og:image missing on product page').toBeTruthy();

      if (ogType) {
        expect(
          ['product', 'website'].includes(ogType),
          `og:type "${ogType}" should be "product" or "website"`,
        ).toBe(true);
      }
    });
    await pageCheck('product page — has absolute canonical URL', async () => {
      const canonical = await page.$eval('link[rel="canonical"]', el => el.getAttribute('href'));

      expect(canonical, 'Missing <link rel="canonical"> on product page').toBeTruthy();
      expect(canonical?.startsWith('http'), `Canonical URL "${canonical}" should be absolute`).toBe(
        true,
      );
    });
  });

  // ── Collections page ──────────────────────────────────────────────────────

  test('collections page — og:title is set', async ({ page }) => {
    await page.goto(`${BASE}/collections`, { waitUntil: 'domcontentloaded' });
    const ogTitle = await getMeta(page, 'og:title');
    expect(ogTitle, 'og:title missing on collections page').toBeTruthy();
  });

  // ── Technical SEO ─────────────────────────────────────────────────────────

  test('sitemap.xml is accessible and valid', async ({ page }) => {
    const resp = await page.goto(`${BASE}/sitemap.xml`, { waitUntil: 'domcontentloaded' });
    expect(resp?.status(), 'sitemap.xml should return HTTP 200').toBe(200);

    const body = await page.evaluate(() => document.documentElement.innerHTML);
    expect(
      body.includes('urlset') || body.includes('sitemapindex'),
      'sitemap.xml does not contain expected XML elements',
    ).toBe(true);
  });

  test(
    'robots.txt is accessible and reports crawler policy',
    { tag: ['@seo'] },
    async ({ page }, testInfo) => {
      const resp = await page.goto(`${BASE}/robots.txt`, { waitUntil: 'domcontentloaded' });
      expect(resp?.status(), 'robots.txt should return HTTP 200').toBe(200);

      const body = await page.evaluate(
        () => document.body.innerText ?? document.documentElement.innerHTML,
      );
      expect(
        body.toLowerCase().includes('user-agent'),
        'robots.txt should contain User-agent directive',
      ).toBe(true);

      const type = resp?.headers()['content-type'] || '';
      const renderedType = await page.evaluate(() => document.contentType);
      const finalOrigin = new URL(resp!.url()).origin;
      const usable =
        finalOrigin === new URL(BASE).origin &&
        /^text\/plain(?:\s*;|\s*$)/i.test(type || renderedType) &&
        Buffer.byteLength(body, 'utf8') <= 512_000;
      const report = usable
        ? inspectCrawlerPolicy(new URL('/robots.txt', BASE).href, body, pageInventory())
        : {
            schemaVersion: 1,
            status: 'unverified',
            reason: 'response-origin-content-type-or-size',
          };
      await testInfo.attach('ai-crawler-policy.json', {
        body: JSON.stringify(report, null, 2),
        contentType: 'application/json',
      });
      testInfo.annotations.push({
        type: 'info',
        description:
          'AI crawler decisions describe robots.txt policy, not actual access, indexing or AI visibility; review ai-crawler-policy.json.',
      });
    },
  );

  test('AI discovery — optional llms.txt', { tag: ['@seo'] }, async ({ request }, testInfo) => {
    let report: ReturnType<typeof inspectLlmsText> | { status: string; reason: string };
    try {
      const response = await request.get(new URL('/llms.txt', BASE).href, {
        maxRedirects: 0,
        timeout: 10_000,
      });
      assertNotLimited();
      const length = Number(response.headers()['content-length']);
      report =
        response.status() !== 200
          ? inspectLlmsText(response.status(), response.headers()['content-type'] || '', '')
          : length > 512_000
            ? { status: 'unverified', reason: 'size-limit' }
            : inspectLlmsText(
                response.status(),
                response.headers()['content-type'] || '',
                await response.text(),
              );
    } catch {
      assertNotLimited();
      report = { status: 'unverified', reason: 'request-failed' };
    }
    await testInfo.attach('llms-txt.json', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json',
    });
    testInfo.annotations.push({
      type: ['html-response', 'non-text-response'].includes(report.status) ? 'warning' : 'info',
      description: `Optional llms.txt: ${report.status}. It is not required for Google Search or AI features.`,
    });
  });
});
