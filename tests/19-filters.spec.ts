/**
 * 19 · Collection filters & sorting
 *
 * Verifies that sort-by URL params work, the product grid survives a re-sort,
 * and that tag/type filters (if available) update the URL correctly.
 */
import { test, expect, type Page } from './fixtures';
import { BASE, goto } from './helpers';
import { pageCheck, skipPageCheck } from './page-check';

const PRODUCT_GRID_SEL = [
  '.product-card',
  '.card--product',
  '.grid__item',
  '[data-product-id]',
  '.product-item',
  'li[class*="product"]',
].join(', ');

/** Returns the first accessible collection URL, or null. */
async function getFirstCollectionUrl(page: Page): Promise<string | null> {
  await goto(page);
  const link = page.locator('a[href*="/collections/"]').first();
  if ((await link.count()) === 0) return null;
  const href = await link.getAttribute('href');
  if (!href) return null;
  return href.startsWith('http') ? href : `${BASE}${href}`;
}

// ─────────────────────────────────────────────────────────────────────────────

test.describe('19 · Filters & sorting', { tag: ['@full'] }, () => {
  // ── Sort by ──────────────────────────────────────────────────────────────

  const SORT_OPTIONS = [
    { label: 'price ascending', param: 'price-ascending' },
    { label: 'price descending', param: 'price-descending' },
    { label: 'title A→Z', param: 'title-ascending' },
    { label: 'title Z→A', param: 'title-descending' },
    { label: 'newest', param: 'created-descending' },
  ];

  test('collection — shared sort discovery', async ({ page, browser }) => {
    test.setTimeout(test.info().timeout * (SORT_OPTIONS.length + 3));
    const collectionUrl = await getFirstCollectionUrl(page);
    if (!collectionUrl) {
      test.skip(true, 'No collection link found on homepage');
      return;
    }
    const initialState = await page.context().storageState({ indexedDB: true });
    for (const { label, param } of SORT_OPTIONS) {
      const selection = process.env.CHECK_STEP;
      const checks = [`sort_by=${param} — collection page still shows products`];
      if (param === 'price-ascending')
        checks.push(
          'sort param is preserved in the URL after navigation',
          'active filter shows a clear/reset link',
        );
      if (param === 'title-ascending')
        checks.push('collection shows pagination or load-more when there are many products');
      if (selection && !checks.includes(selection)) continue;
      const info = test.info();
      const sortContext = await browser.newContext({
        ...info.project.use,
        ...info.project.use.contextOptions,
        storageState: initialState,
      });
      const page = await sortContext.newPage();
      const errorsBefore = info.errors.length;
      await sortContext.tracing.start({ screenshots: true, snapshots: true, sources: true });
      try {
        let visited = false;
        let navigationError: unknown;
        let response: Awaited<ReturnType<Page['goto']>>;
        try {
          response = await page.goto(`${collectionUrl}?sort_by=${param}`, {
            waitUntil: 'domcontentloaded',
          });
          visited = true;
        } catch (error) {
          navigationError = error;
          response = null;
        }
        await pageCheck(`sort_by=${param} — collection page still shows products`, async () => {
          if (navigationError) throw navigationError;
          expect(
            response?.status(),
            `${label}: collection returned ${response?.status()}`,
          ).toBeLessThan(400);
          const cards = page.locator(PRODUCT_GRID_SEL);
          await expect(cards.first()).toBeVisible({ timeout: 10_000 });
          expect(await cards.count(), `${label}: no products visible after sort`).toBeGreaterThan(
            0,
          );
        });
        if (param === 'price-ascending')
          await pageCheck('sort param is preserved in the URL after navigation', async step => {
            if (!visited) {
              skipPageCheck(
                step,
                'sort param is preserved in the URL after navigation',
                'Sort navigation failed',
              );
              return;
            }

            const url = new URL(page.url());
            expect(url.searchParams.get('sort_by'), 'sort_by param was stripped from URL').toBe(
              'price-ascending',
            );
          });
        if (param === 'price-ascending')
          await pageCheck('active filter shows a clear/reset link', async step => {
            if (!visited) {
              skipPageCheck(
                step,
                'active filter shows a clear/reset link',
                'Sort navigation failed',
              );
              return;
            }

            // Navigate with a sort param — this is a mild "active filter" state

            const clearSel = [
              'a[href*="reset"]',
              'a:has-text("Clear")',
              'a:has-text("Reset")',
              'button:has-text("Clear")',
              'button:has-text("Reset")',
              'a:has-text("Изчисти")',
              'a:has-text("Нулиране")',
            ].join(', ');

            // This is not universal — many Shopify themes don't show a clear button just for sort
            const clearLink = page.locator(clearSel);
            if ((await clearLink.count()) === 0) {
              skipPageCheck(
                step,
                'active filter shows a clear/reset link',
                'Theme does not render a clear/reset link for sort state',
              );
              return;
            }
            await expect(clearLink.first()).toBeVisible();
          });
        if (param === 'title-ascending')
          await pageCheck(
            'collection shows pagination or load-more when there are many products',
            async step => {
              if (!visited) {
                skipPageCheck(
                  step,
                  'collection shows pagination or load-more when there are many products',
                  'Sort navigation failed',
                );
                return;
              }
              const cards = page.locator(PRODUCT_GRID_SEL);
              const count = await cards.count();
              if (count < 12) {
                skipPageCheck(
                  step,
                  'collection shows pagination or load-more when there are many products',
                  `Only ${count} products — pagination not expected`,
                );
                return;
              }

              const paginationSel = [
                '.pagination',
                'a[href*="page=2"]',
                'button:has-text("Load more")',
                'button:has-text("Зареди още")',
                '[data-load-more]',
                '[class*="pagination"]',
              ].join(', ');

              const pager = page.locator(paginationSel);
              if ((await pager.count()) === 0) {
                skipPageCheck(
                  step,
                  'collection shows pagination or load-more when there are many products',
                  'No pagination element found — infinite scroll may be used',
                );
                return;
              }
              await expect(pager.first()).toBeVisible();
            },
          );
      } finally {
        if (info.errors.length > errorsBefore) {
          try {
            await info.attach(`sort-${param}-screenshot`, {
              body: await page.screenshot(),
              contentType: 'image/png',
            });
          } catch {
            info.annotations.push({
              type: 'artifact-unavailable',
              description: `Screenshot unavailable for ${param}`,
            });
          }
          const tracePath = info.outputPath(`sort-${param}-trace.zip`);
          try {
            await sortContext.tracing.stop({ path: tracePath });
            await info.attach(`sort-${param}-trace`, {
              path: tracePath,
              contentType: 'application/zip',
            });
          } catch {
            info.annotations.push({
              type: 'artifact-unavailable',
              description: `Trace unavailable for ${param}`,
            });
          }
        } else {
          await sortContext.tracing.stop();
        }
        await sortContext.close();
      }
    }
  });

  test('collection sort UI dropdown exists (if rendered)', async ({ page }) => {
    const collectionUrl = await getFirstCollectionUrl(page);
    if (!collectionUrl) {
      test.skip(true, 'No collection link found');
      return;
    }

    await page.goto(collectionUrl, { waitUntil: 'domcontentloaded' });

    const sortSel = [
      'select[name="sort_by"]',
      '[data-sort-by]',
      '.sort-by select',
      '[class*="sort"] select',
      'button[aria-label*="Sort"]',
      'button[aria-label*="sort"]',
      'button[aria-label*="Сортиране"]',
      'label:has-text("Sort")',
      'label:has-text("Сортиране")',
    ].join(', ');

    const sortUi = page.locator(sortSel);
    if ((await sortUi.count()) === 0) {
      test.skip(true, 'No sort UI element found — theme may not expose one');
      return;
    }
    await expect(sortUi.first()).toBeVisible();
  });

  // ── Tag / type filters ───────────────────────────────────────────────────

  test('filter by tag URL returns a valid collection page', async ({ page }) => {
    const collectionUrl = await getFirstCollectionUrl(page);
    if (!collectionUrl) {
      test.skip(true, 'No collection link found');
      return;
    }

    // Shopify tag filter URL pattern: /collections/{handle}/{tag}
    // We can discover available tags from the page links
    await page.goto(collectionUrl, { waitUntil: 'domcontentloaded' });

    const tagLink = page
      .locator(
        'a[href*="/collections/"][href*="/collections/"][href$=""],' +
          'a[href*="filter.p.tag"], a[href*="/+"], [data-tag] a',
      )
      .first();

    // Also look for filter facet links
    const facetLink = page
      .locator('a[href*="filter"], [class*="filter"] a[href*="/collections/"]')
      .first();

    const filterLink = (await tagLink.count()) > 0 ? tagLink : facetLink;
    if ((await filterLink.count()) === 0) {
      test.skip(true, 'No filter/tag links found on collection page');
      return;
    }

    const filterHref = await filterLink.getAttribute('href');
    if (!filterHref) {
      test.skip(true, 'Filter link has no href');
      return;
    }

    const filterUrl = filterHref.startsWith('http') ? filterHref : `${BASE}${filterHref}`;
    const resp = await page.goto(filterUrl, { waitUntil: 'domcontentloaded' });
    expect(resp?.status(), `Filter page returned ${resp?.status()}`).toBeLessThan(400);

    // Should still show at least one product or a "no results" message
    const cards = page.locator(PRODUCT_GRID_SEL);
    const noResults = page.locator(
      '[class*="no-result"], [class*="empty"], :has-text("No products"), :has-text("Няма продукти")',
    );
    const hasContent = (await cards.count()) > 0 || (await noResults.count()) > 0;
    expect(hasContent, 'Filter page shows neither products nor a "no results" message').toBe(true);
  });

  // ── Pagination / load more ────────────────────────────────────────────────
});
