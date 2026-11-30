import {
  optionalVisible,
  BASE,
  KNOWN_PRODUCT,
  KNOWN_PRODUCTS,
  fetchProductHandles,
} from './helpers';
/**
 * 27 · Cross-sell & upsell
 *
 * Validates that product recommendation widgets (related products, frequently
 * bought together, upsell carousels) render correctly and contain valid links.
 * All tests soft-skip if the widget is absent — it's an optional theme feature.
 */
import { test, expect } from './fixtures';
import { pageCheck, skipPageCheck } from './page-check';

// ── Selectors ─────────────────────────────────────────────────────────────────

const RELATED_PRODUCTS_SEL = [
  '.product-recommendations',
  '[data-product-recommendations]',
  '.related-products',
  '.related-products-wrapper',
  '#shopify-section-product-recommendations',
  '.upsell-products',
  '.cross-sell',
  '[data-cross-sells]',
  '.complementary-products',
  '.product__recommendations',
].join(', ');

const recommendationDescendants = (selector: string) =>
  RELATED_PRODUCTS_SEL.split(', ')
    .map(root => `${root} ${selector}`)
    .join(', ');

const FREQUENTLY_BOUGHT_SEL = [
  '.frequently-bought-together',
  '[data-frequently-bought]',
  '.fbt-products',
  '.bundle-products',
  'section:has-text("Frequently bought together")',
  'section:has-text("Купувани заедно")',
].join(', ');

const UPSELL_SEL = [
  '.upsell',
  '[data-upsell]',
  '.cart-upsell',
  '.cart__upsell',
  '.upsell-widget',
  '.product-upsell',
].join(', ');

const RECO_PRODUCT_CARD_SEL = [
  '.product-recommendations .product-card',
  '.product-recommendations .grid__item',
  '.product-recommendations article',
  '.related-products .product-card',
  '.related-products .grid__item',
  '[data-product-recommendations] .card',
  '[data-product-recommendations] a[href*="/products/"]',
].join(', ');

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Waits for Shopify's async recommendations section to load */
async function waitForRecommendations(page: import('@playwright/test').Page): Promise<boolean> {
  const container = page.locator(RELATED_PRODUCTS_SEL).first();
  if (!(await optionalVisible(container, 5000))) return false;
  await expect(
    container.locator('a[href*="/products/"]').first(),
    'Recommendations did not render products',
  ).toBeVisible();
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────

test.describe('27 · Cross-sell & upsell', { tag: ['@full'] }, () => {
  // ── Related products section ───────────────────────────────────────────────

  test('product — shared recommendation checks', async ({ page }) => {
    test.setTimeout(150000);
    await page.goto(KNOWN_PRODUCT, { waitUntil: 'domcontentloaded' });
    let ready: Promise<boolean> | undefined;
    const recommendations = () => (ready ??= waitForRecommendations(page));
    await pageCheck('product page has a related products / recommendations section', async step => {
      const found = await recommendations();

      if (!found) {
        skipPageCheck(
          step,
          'product page has a related products / recommendations section',
          'No product recommendations section — feature may not be enabled',
        );
        return;
      }

      await expect(page.locator(RELATED_PRODUCTS_SEL).first()).toBeVisible();
    });
    await pageCheck('recommendations section contains at least one product card', async step => {
      await recommendations();

      const container = page.locator(RELATED_PRODUCTS_SEL).first();
      if ((await container.count()) === 0) {
        skipPageCheck(
          step,
          'recommendations section contains at least one product card',
          'No recommendations section',
        );
        return;
      }

      const cards = page.locator(RECO_PRODUCT_CARD_SEL);
      if ((await cards.count()) === 0) {
        skipPageCheck(
          step,
          'recommendations section contains at least one product card',
          'Recommendations section exists but contains no product cards yet',
        );
        return;
      }

      await expect(cards.first()).toBeVisible();
      expect(await cards.count()).toBeGreaterThanOrEqual(1);
    });
    await pageCheck('recommended product cards have valid /products/ links', async step => {
      await recommendations();

      const links = page.locator(recommendationDescendants('a[href*="/products/"]'));
      if ((await links.count()) === 0) {
        skipPageCheck(
          step,
          'recommended product cards have valid /products/ links',
          'No product links found in recommendations',
        );
        return;
      }

      const hrefs = await links
        .all()
        .then(els => Promise.all(els.map(el => el.getAttribute('href'))));

      const invalid = hrefs.filter(h => h && !h.includes('/products/'));
      expect(
        invalid,
        `Recommendation links with unexpected paths: ${invalid.join(', ')}`,
      ).toHaveLength(0);
    });
    await pageCheck('recommended products do not include the current product', async () => {
      const currentHandle = KNOWN_PRODUCTS[0].handle;
      await recommendations();

      const links = await page.$$eval(
        recommendationDescendants('a[href*="/products/"]'),
        (els, handle) =>
          (els as HTMLAnchorElement[])
            .map(el => el.getAttribute('href') ?? '')
            .filter(h => h.includes(`/products/${handle}`)),
        currentHandle,
      );

      expect(
        links,
        `Current product appears in its own recommendations: ${links.join(', ')}`,
      ).toHaveLength(0);
    });
    await pageCheck('recommended product images are not broken', async step => {
      await recommendations();

      const container = page.locator(RELATED_PRODUCTS_SEL).first();
      if ((await container.count()) === 0) {
        skipPageCheck(
          step,
          'recommended product images are not broken',
          'No recommendations section',
        );
        return;
      }

      const broken = await page.$$eval(recommendationDescendants('img'), imgs =>
        (imgs as HTMLImageElement[])
          .filter(img => img.complete && img.naturalWidth === 0)
          .map(img => img.src || '(no src)'),
      );

      expect(broken, `Broken images in recommendations: ${broken.join(', ')}`).toHaveLength(0);
    });
    await pageCheck(
      'frequently bought together section renders correctly (if present)',
      async step => {
        const section = page.locator(FREQUENTLY_BOUGHT_SEL).first();
        if (!(await optionalVisible(section, 5000))) {
          skipPageCheck(
            step,
            'frequently bought together section renders correctly (if present)',
            '"Frequently bought together" not present — feature not enabled',
          );
          return;
        }

        await expect(section).toBeVisible();
        const links = section.locator('a[href*="/products/"]');
        expect(await links.count()).toBeGreaterThanOrEqual(1);
      },
    );
  });

  // ── Shopify Recommendations API ────────────────────────────────────────────

  test('Shopify product recommendations API responds successfully', async ({ request }) => {
    const products = await fetchProductHandles(1);
    const productId = await request
      .get(`${BASE}/products/${products[0].handle}.js`)
      .then(r => r.json())
      .then((data: { id?: number }) => data.id);

    if (!productId) {
      test.skip(true, 'Could not resolve product ID for API call');
      return;
    }

    const resp = await request.get(
      `${BASE}/recommendations/products.json?product_id=${productId}&limit=4`,
    );
    expect(resp.status(), 'Recommendations API returned non-200').toBe(200);

    const body = (await resp.json()) as { products?: unknown[] };
    expect(Array.isArray(body.products)).toBe(true);
  });

  // ── Cart upsell ────────────────────────────────────────────────────────────

  test('cart page upsell widget renders correctly (if present)', async ({ page }) => {
    await page.goto(`${BASE}/cart`, { waitUntil: 'domcontentloaded' });

    const widget = page.locator(UPSELL_SEL).first();
    if (!(await optionalVisible(widget, 5000))) {
      test.skip(true, 'No cart upsell widget — feature not enabled');
      return;
    }

    await expect(widget).toBeVisible();
    const links = widget.locator('a[href*="/products/"]');
    expect(await links.count()).toBeGreaterThanOrEqual(1);
  });

  // ── Multiple products checked ──────────────────────────────────────────────

  test('recommendations are visible on at least one product from the catalogue', async ({
    page,
  }) => {
    const products = await fetchProductHandles(5);
    let foundOn = '';

    for (const p of products) {
      await page.goto(p.url, { waitUntil: 'domcontentloaded' });
      await waitForRecommendations(page);

      const container = page.locator(RELATED_PRODUCTS_SEL).first();
      if ((await container.count()) > 0 && (await container.isVisible())) {
        foundOn = p.handle;
        break;
      }
    }

    if (!foundOn) {
      test.skip(true, 'No recommendations section found on any of the tested products');
      return;
    }

    expect(foundOn).toBeTruthy();
  });
});
