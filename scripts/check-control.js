'use strict';
/* global document, innerWidth, window, MutationObserver -- Used only inside Playwright page.evaluate callbacks. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createControlServer } = require('./control-server');
const { digest, approved } = require('./visual-baselines');
(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'control-browser-'));
  const configFile = path.join(directory, 'config/configuration.json');
  const server = createControlServer({
    configFile,
    stateDir: path.join(directory, 'state'),
    reportsDir: path.join(directory, 'reports'),
  });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    await page.goto(`${origin}/settings`);
    await expect(page).toHaveTitle('Stores & schedules · Store Health');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();
    await expect(page.locator('body'), 'Tailwind CSS must be built with pnpm build:css').toHaveCSS(
      'display',
      'flex',
    );
    await page.getByRole('button', { name: 'Add a store', exact: true }).click();
    await page.getByLabel('Store name', { exact: true }).fill('Example Shop');
    await page.getByLabel('Store address', { exact: true }).fill('https://example.test');
    await expect(page.getByLabel('Store address', { exact: true })).toHaveAttribute(
      'autocapitalize',
      'none',
    );
    assert.equal(
      await page
        .getByLabel('Store name', { exact: true })
        .evaluate(input => input.labels[0].htmlFor === input.id && Boolean(input.id)),
      true,
    );
    await page
      .getByLabel('First product URL or handle', { exact: true })
      .fill('https://example.test/products/one?variant=123');
    await page.getByLabel('Second product URL or handle', { exact: true }).fill('two');
    await page.getByLabel('At least (hours between checks)').fill('3');
    await page.getByLabel('At most (hours between checks)').fill('6');
    await page.getByLabel('Only start within a time window').check();
    await page.getByLabel('Window timezone', { exact: true }).fill('Europe/Sofia');
    await page.getByLabel('Start time', { exact: true }).fill('09:15');
    await page.getByLabel('Enable scheduled checks for this store').check();
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    let saved = JSON.parse(fs.readFileSync(configFile));
    const storeId = saved.sites[0].slug;
    assert.equal(saved.sites[0].name, 'Example Shop');
    assert.equal(saved.sites[0].productHandle, 'one');
    assert.deepEqual(saved.scheduler.sites[storeId].jobs[0].intervalMinutes, [180, 360]);
    assert.equal(saved.scheduler.sites[storeId].enabled, true);
    assert.equal(saved.scheduler.sites[storeId].jobs[0].window.timezone, 'Europe/Sofia');
    // Category edits automatically replace the preset, survive reload and can be cleared.
    await page.locator('#editor summary').filter({ hasText: 'Choose test categories (optional)' }).click();
    await page.locator('#editor [data-job-category="seo"]').check();
    await page.locator('#editor [data-job-category="ux"]').check();
    await expect(page.getByLabel('What to check', { exact: true })).toHaveValue('full');
    await expect(page.getByLabel('What to check', { exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    saved = JSON.parse(fs.readFileSync(configFile));
    assert.deepEqual(saved.scheduler.sites[storeId].jobs[0].categories, ['seo', 'ux']);
    await page.reload();
    await expect(page.locator('#editor [data-job-category-summary="0"]')).toContainText('2 selected');
    await page.locator('#editor summary').filter({ hasText: 'Choose test categories (optional)' }).click();
    await expect(page.locator('#editor [data-job-category="seo"]')).toBeChecked();
    await expect(page.locator('#editor [data-job-category="ux"]')).toBeChecked();
    await expect(page.getByLabel('What to check', { exact: true })).toBeDisabled();
    await page.locator('#editor [data-job-category="seo"]').uncheck();
    await page.locator('#editor [data-job-category="ux"]').uncheck();
    await expect(page.locator('#editor [data-job-category-summary="0"]')).toBeEmpty();
    await expect(page.getByLabel('What to check', { exact: true })).toBeEnabled();
    await page.getByLabel('What to check', { exact: true }).selectOption('smoke');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    saved = JSON.parse(fs.readFileSync(configFile));
    assert.equal(saved.scheduler.sites[storeId].jobs[0].categories, undefined);
    // Editing common fields must preserve advanced configuration from an import.
    saved.sites[0].spelling = { acceptedFindings: ['reviewed-id'], excludeSelectors: ['.reviews'] };
    saved.sites[0].selectors = { price: '.custom-price' };
    fs.writeFileSync(configFile, JSON.stringify(saved));
    await page.reload();
    await page.getByLabel('Store name', { exact: true }).fill('Updated Shop');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    saved = JSON.parse(fs.readFileSync(configFile));
    assert.deepEqual(saved.sites[0].spelling.acceptedFindings, ['reviewed-id']);
    assert.equal(saved.sites[0].selectors.price, '.custom-price');
    await page.getByText('Store expectations and monitoring', { exact: true }).click();
    await page.getByLabel('Minimum public products (0 disables)', { exact: true }).fill('3');
    await page.getByLabel('Expected currency (ISO code)', { exact: true }).fill('BGN');
    await page.getByLabel('Monitor third-party scripts', { exact: true }).check();
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    await page.reload();
    await page.getByText('Store expectations and monitoring', { exact: true }).click();
    await expect(page.getByLabel('Expected currency (ISO code)', { exact: true })).toHaveValue(
      'BGN',
    );
    assert.equal(JSON.parse(fs.readFileSync(configFile)).sites[0].expectations.minProducts, 3);
    await expect(page.getByLabel('Monitor third-party scripts', { exact: true })).toBeChecked();
    await page.getByText('Checkout expectations', { exact: true }).click();
    await page
      .getByLabel('Shipping address expectation', { exact: true })
      .selectOption('not-applicable');
    await page.getByLabel('Checkout interface', { exact: true }).selectOption('supported');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    await page.reload();
    await page.getByText('Checkout expectations', { exact: true }).click();
    await expect(page.getByLabel('Shipping address expectation', { exact: true })).toHaveValue(
      'not-applicable',
    );
    assert.equal(JSON.parse(fs.readFileSync(configFile)).sites[0].checkout.mode, 'supported');

    await page.getByRole('button', { name: 'Scheduling & pauses', exact: true }).click();
    await page.getByLabel('Spread first checks over (hours)').fill('2');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    assert.equal(JSON.parse(fs.readFileSync(configFile)).scheduler.startupSpreadMinutes, 120);
    await page.getByRole('button', { name: /Updated Shop/ }).click();
    const desktopAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    assert.deepEqual(
      desktopAxe.violations.map(v => ({
        id: v.id,
        nodes: v.nodes.map(node => ({ html: node.html, summary: node.failureSummary })),
      })),
      [],
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: path.join(os.tmpdir(), 'store-control-desktop.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
      'Mobile editor must not overflow',
    );
    await page.screenshot({
      path: path.join(os.tmpdir(), 'store-control-mobile.png'),
      fullPage: true,
    });
    const touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await touchContext.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const touchPage = await touchContext.newPage();
    await touchPage.goto(`${origin}/settings`);
    await expect(touchPage.getByLabel('Store name', { exact: true })).toHaveCSS(
      'font-size',
      '16px',
    );
    await expect(touchPage.getByLabel('Store name', { exact: true })).toHaveCSS(
      'min-height',
      '48px',
    );
    await expect(touchPage.locator('#activity-dock')).toBeVisible();
    assert.equal(
      await touchPage.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await touchPage.screenshot({
      path: path.join(os.tmpdir(), 'store-control-touch-mobile.png'),
      fullPage: true,
    });
    await touchContext.close();
    await page.bringToFront();
    await page.getByLabel('Enable scheduled checks for this store').uncheck();
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    assert.equal(JSON.parse(fs.readFileSync(configFile)).scheduler.sites[storeId].enabled, false);
    await page.reload();
    await expect(page.getByLabel('Store name', { exact: true })).toHaveValue('Updated Shop');
    await expect(page.getByLabel('Enable scheduled checks for this store')).not.toBeChecked();
    await page.getByText('Import existing configuration', { exact: true }).click();
    const imported = JSON.parse(fs.readFileSync(configFile));
    await page.locator('#import-sites').setInputFiles({
      name: 'sites.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(imported.sites)),
    });
    await page.locator('#import-scheduler').setInputFiles({
      name: 'scheduler.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(imported.scheduler)),
    });
    await page.getByRole('button', { name: 'Load files into editor', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Configuration loaded into the editor');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
    assert.deepEqual(JSON.parse(fs.readFileSync(configFile)).sites[0].spelling.acceptedFindings, [
      'reviewed-id',
    ]);
    // Reports stay within the current browser tab and settings keep unsaved edits.
    const reportRoot = path.join(directory, 'reports');
    for (const [date, content] of [
      ['2026-10-09_09-00-00-001', 'Older report'],
      ['2026-10-09_10-00-00-001', 'Latest report'],
    ]) {
      const reportDir = path.join(reportRoot, storeId, date, 'html');
      fs.mkdirSync(reportDir, { recursive: true });
      fs.writeFileSync(
        path.join(reportDir, 'index.html'),
        '<html lang="en"><title>Fixture report</title><body><h1>' + content + '</h1></body></html>',
      );
      fs.writeFileSync(
        path.join(reportDir, '../results.json'),
        JSON.stringify({ stats: { expected: 1 } }),
      );
      fs.writeFileSync(
        path.join(reportDir, '../run-metadata.json'),
        JSON.stringify({ phase: 'finished', mode: 'smoke' }),
      );
      fs.writeFileSync(path.join(reportDir, '../notifications.json'), JSON.stringify(
        content === 'Latest report'
          ? { status: 'failed', failureKind: 'http-response', httpStatus: 429 }
          : { status: 'delivered' },
      ));
    }
    await page.getByLabel('Store name', { exact: true }).fill('Unsaved store edit');
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    await expect(page.locator('#reports-submenu')).toBeVisible();
    await page
      .locator('#reports-submenu')
      .getByRole('button', { name: /Updated Shop/ })
      .click();
    await expect(page.locator('#report-list').getByRole('button')).toHaveCount(2);
    await expect(page.locator('#monitoring-history')).toContainText('HTTP 429');
    await expect(page.locator('#monitoring-history')).toContainText('receiver may have processed');
    const notificationFile = path.join(reportRoot, storeId, '2026-10-09_10-00-00-001', 'notifications.json');
    for (const [failureKind, text] of [
      ['configuration', 'Webhook configuration is invalid'],
      ['no-response', 'No usable response was available'],
      ['state-save', 'A later retry may duplicate it'],
      ['unknown', 'Delivery failed; the cause was not recorded'],
      ['__proto__', 'Delivery failed; the cause was not recorded'],
    ]) {
      fs.writeFileSync(notificationFile, JSON.stringify({ status: 'failed', failureKind }));
      await page.locator('#refresh-reports').click();
      await expect(page.locator('#monitoring-history')).toContainText(text);
    }
    fs.writeFileSync(notificationFile, JSON.stringify({ status: 'unverified', failureKind: 'record-missing', pendingCount: 1 }));
    await page.locator('#refresh-reports').click();
    await expect(page.locator('#monitoring-history')).toContainText('delivery record is missing');
    await expect(page.locator('#monitoring-history')).toContainText('This run will not resend it');
    if (process.env.CONTROL_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.CONTROL_SCREENSHOT_DIR, { recursive: true });
      const previousViewport = page.viewportSize();
      for (const [name, size] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
        await page.setViewportSize(size);
        const status = page.locator('#monitoring-history p').filter({ hasText: 'Notification delivery:' });
        await status.scrollIntoViewIfNeeded();
        await page.evaluate(() => window.scrollBy(0, 200));
        const statusBox = await status.boundingBox();
        const activityBox = await page.locator('#activity-dock').boundingBox();
        assert.ok(statusBox && activityBox && statusBox.y + statusBox.height <= activityBox.y,
          'Notification status must be readable above persistent Activity');
        await page.screenshot({ path: path.join(process.env.CONTROL_SCREENSHOT_DIR, `missing-record-${name}.png`) });
      }
      if (previousViewport) await page.setViewportSize(previousViewport);
    }
    fs.writeFileSync(notificationFile, JSON.stringify({ status: 'failed', failureKind: 'http-response', httpStatus: 429 }));
    await page.locator('#refresh-reports').click();
    await expect(page.locator('#monitoring-history')).toContainText('HTTP 429');
    await expect(
      page
        .frameLocator('#report-frame')
        .getByRole('heading', { name: 'Latest report', exact: true }),
    ).toBeVisible();
    await page.locator('#report-list').getByRole('button').nth(1).click();
    await expect(
      page
        .frameLocator('#report-frame')
        .getByRole('heading', { name: 'Older report', exact: true }),
    ).toBeVisible();
    await expect(page.locator('#monitoring-history')).toContainText('human acknowledgement is not verified');
    assert.equal(context.pages().length, 1, 'Reports must not open another tab');
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByLabel('Store name', { exact: true })).toHaveValue('Unsaved store edit');
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
    // Visual candidates require a deliberate selection and confirmation.
    const visualRun = '2026-10-09_10-00-00-001';
    const visualDir = path.join(reportRoot, storeId, visualRun, 'visual');
    fs.mkdirSync(path.join(visualDir, 'entries'), { recursive: true });
    const id = 'a'.repeat(32);
    const pixels = await page.screenshot();
    fs.writeFileSync(path.join(visualDir, id + '-current.png'), pixels);
    fs.writeFileSync(
      path.join(visualDir, 'entries', id + '.json'),
      JSON.stringify({
        id,
        site: storeId,
        run: visualRun,
        name: 'homepage-fold.png',
        project: 'Desktop Chrome',
        status: 'missing',
        sha256: digest(pixels),
        environment: { platform: 'local-test' },
        baselineRevision: null,
        maxDiffPixelRatio: 0.03,
        hasBaseline: false,
        hasDiff: false,
      }),
    );
    fs.writeFileSync(
      path.join(reportRoot, storeId, visualRun, 'run-metadata.json'),
      JSON.stringify({
        phase: 'finished',
        mode: 'smoke',
        site: { platform: 'shopify' },
        projects: [{ name: 'Desktop Chrome' }],
        scenarios: [
          {
            name: 'cart',
            file: 'cart.ts',
            project: 'Desktop Chrome',
            outcome: 'passed',
            attempts: [],
          },
        ],
      }),
    );
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    await page.locator('#report-list').getByRole('button').first().click();
    await expect(page.locator('#visual-review')).toBeVisible();
    await expect(page.locator('#approve-visual')).toBeDisabled();
    assert.equal(approved(path.join(directory, 'visual-baselines'), storeId).revision, null);
    await page.locator('[data-visual-id]').check();
    page.once('dialog', dialog => dialog.dismiss());
    await page.locator('#approve-visual').click();
    assert.equal(approved(path.join(directory, 'visual-baselines'), storeId).revision, null);
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#approve-visual').click();
    await expect(page.locator('#visual-message')).toContainText('Approved 1 screenshot(s)');
    assert.ok(approved(path.join(directory, 'visual-baselines'), storeId).revision);
    await expect(page.locator('[data-visual-id]')).toBeDisabled();
    await page.reload();
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    await page
      .locator('#reports-submenu')
      .getByRole('button', { name: /Updated Shop/ })
      .click();
    await expect(page.locator('#visual-summary')).toContainText('Approved version:');
    const candidateDir = path.join(reportRoot, 'candidate-fixture', visualRun);
    fs.mkdirSync(candidateDir, { recursive: true });
    fs.writeFileSync(
      path.join(candidateDir, 'run-metadata.json'),
      JSON.stringify({
        phase: 'finished',
        mode: 'smoke',
        site: { platform: 'shopify' },
        projects: [{ name: 'Desktop Chrome' }],
        scenarios: [
          {
            name: 'cart',
            file: 'cart.ts',
            project: 'Desktop Chrome',
            outcome: 'failed',
            attempts: [{ errors: ['Expected: cart contents'] }],
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(candidateDir, 'results.json'),
      JSON.stringify({ stats: { unexpected: 1 } }),
    );
    await page.locator('#refresh-reports').click();
    await expect(page.locator('#comparison-candidate option')).toHaveCount(2);
    await page.locator('#comparison-candidate').selectOption('0');
    await expect(page.locator('#comparison-result')).toContainText('regression: cart');
    await expect(
      page.getByText('Trends for the selected check scope', { exact: true }),
    ).toBeVisible();
    await expect(page.locator('#monitoring-history')).toContainText('HTTP 429');
    await page.setViewportSize({ width: 1280, height: 900 });
    if (process.env.CONTROL_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.CONTROL_SCREENSHOT_DIR, { recursive: true });
      await page.locator('#monitoring-history').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(process.env.CONTROL_SCREENSHOT_DIR, 'notification-desktop.png'), fullPage: true });
    }
    await page.screenshot({
      path: path.join(os.tmpdir(), 'store-control-monitoring-desktop.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    if (process.env.CONTROL_SCREENSHOT_DIR) {
      await page.locator('#monitoring-history').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(process.env.CONTROL_SCREENSHOT_DIR, 'notification-mobile.png'), fullPage: true });
    }
    fs.rmSync(path.join(reportRoot, 'candidate-fixture'), { recursive: true, force: true });
    const visualAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    assert.deepEqual(
      visualAxe.violations.map(violation => violation.id),
      [],
    );
    await page.screenshot({
      path: path.join(os.tmpdir(), 'store-control-visual-mobile.png'),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    assert.deepEqual(errors, []);
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.locator('#add-store').click();
    await page.getByLabel('Platform', { exact: true }).selectOption('woocommerce');
    await page.getByLabel('Store name', { exact: true }).fill('Woo fixture');
    await page.getByLabel('Store address', { exact: true }).fill('https://woo.example.test/wp');
    await page.getByLabel('WooCommerce product URLs', { exact: true }).fill('/wp/goods/item/');
    await page.getByLabel('Cart path', { exact: true }).fill('/wp/basket/');
    await page.getByLabel('Cart prices include tax', { exact: true }).selectOption('including');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Settings saved' })).toBeVisible();
    const mixed = JSON.parse(fs.readFileSync(configFile));
    assert.equal(mixed.sites.length, 2);
    assert.equal(mixed.sites[1].platform, 'woocommerce');
    assert.deepEqual(mixed.sites[1].commerce.productUrls, ['/wp/goods/item/']);
    await page.reload();
    await page
      .locator('#store-list')
      .getByRole('button', { name: /Woo fixture/ })
      .click();
    await expect(page.getByLabel('Platform', { exact: true })).toHaveValue('woocommerce');
    await expect(page.getByLabel('WooCommerce product URLs', { exact: true })).toHaveValue(
      '/wp/goods/item/',
    );
    await page.getByLabel('Cookie consent behavior', { exact: true }).selectOption('none');
    await page.getByLabel('Wait for cookie banner (seconds)', { exact: true }).fill('2.5');
    await page
      .getByLabel('Accept all button selector (optional)', { exact: true })
      .fill('#agree-all');
    await page
      .getByLabel('Consent iframe selector (optional)', { exact: true })
      .fill('#consent-frame');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('#message')).toContainText('Settings saved');
    await page.reload();
    await page
      .locator('#store-list')
      .getByRole('button', { name: /Woo fixture/ })
      .click();
    await expect(page.getByLabel('Cookie consent behavior', { exact: true })).toHaveValue('none');
    await expect(page.getByLabel('Wait for cookie banner (seconds)', { exact: true })).toHaveValue(
      '2.5',
    );
    await expect(
      page.getByLabel('Accept all button selector (optional)', { exact: true }),
    ).toHaveValue('#agree-all');
    await expect(
      page.getByLabel('Consent iframe selector (optional)', { exact: true }),
    ).toHaveValue('#consent-frame');
    await page.getByLabel('Cookie consent behavior', { exact: true }).selectOption('accept-all');
    await page.getByLabel('Accept all button selector (optional)', { exact: true }).fill('');
    await page.getByLabel('Consent iframe selector (optional)', { exact: true }).fill('');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('#message')).toContainText('Settings saved');
    assert.equal(
      JSON.parse(fs.readFileSync(configFile)).sites[1].selectors?.consentAccept,
      undefined,
    );
    // Exercise manual enqueue and persistent activity without external traffic.
    const stateDirectory = path.join(directory, 'state');
    fs.mkdirSync(stateDirectory, { recursive: true });
    await page.getByRole('link', { name: 'Runs', exact: true }).click();
    await page.getByLabel('Saved store', { exact: true }).selectOption(storeId);
    await expect(page.getByRole('radio', { name: /Quick/ })).toBeChecked();
    await page.getByRole('radio', { name: /Full/ }).check();
    await expect(page.locator('#run-mode')).toHaveValue('full');
    assert.equal(await page.locator('[name="run-project"]:checked').count(), 5);
    await page.getByRole('radio', { name: /Standard/ }).check();
    await expect(page.locator('#run-mode')).toHaveValue('full');
    assert.equal(await page.locator('[name="run-project"]:checked').count(), 1);
    await page.locator('#run-mode').selectOption('visual');
    assert.equal(await page.locator('[name="run-profile"]:checked').count(), 0);
    await page.getByRole('radio', { name: /Quick/ }).focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#run-mode')).toHaveValue('smoke');

    await page.locator('#run-category-seo').focus();
    await page.keyboard.press('Space');
    await page.locator('#run-category-ux').check();
    await expect(page.locator('#run-mode')).toHaveValue('full');
    await expect(page.locator('#run-mode')).toBeDisabled();
    assert.equal(await page.locator('[name="run-profile"]:checked').count(), 0);
    assert.equal(fs.existsSync(path.join(stateDirectory, 'commands')), false, 'Changing categories must not enqueue automatically');
    await page.getByRole('radio', { name: /Quick/ }).check();
    assert.equal(await page.locator('[name="run-category"]:checked').count(), 0);
    await expect(page.locator('#run-mode')).toBeEnabled();
    await expect(page.locator('#run-mode')).toHaveValue('smoke');
    await page.locator('#run-category-seo').check();
    await page.locator('#run-category-ux').check();
    await expect(page.locator('#activity-dock')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: path.join(os.tmpdir(), 'store-control-categories-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false,
      'Category labels and Activity must fit the mobile viewport');
    await expect(page.locator('#activity-dock')).toBeVisible();
    await expect(page.locator('#run-category-seo')).toBeChecked();
    await page.screenshot({ path: path.join(os.tmpdir(), 'store-control-categories-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.getByRole('button', { name: 'Add to queue', exact: true }).click();
    await expect(page.locator('#runs-message')).toContainText('Run submitted');
    const commandDirectory = path.join(stateDirectory, 'commands');
    const request = JSON.parse(
      fs.readFileSync(path.join(commandDirectory, fs.readdirSync(commandDirectory)[0])),
    );
    assert.equal(request.run.site, storeId);
    assert.equal(request.run.mode, 'full');
    assert.deepEqual(request.run.categories, ['seo', 'ux']);
    assert.deepEqual(request.run.job.categories, ['seo', 'ux']);
    const active = { ...request.run, status: 'running', startedAt: Date.now() };
    const waiting = { ...active, id: require('node:crypto').randomUUID(), status: 'queued' };
    const queueFile = path.join(stateDirectory, 'runs.json');
    const { atomicWrite } = require('./scheduler');
    atomicWrite(queueFile, { active, pending: [waiting], history: [] });
    const logs = path.join(stateDirectory, 'run-logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, active.id + '.log'), 'Fixture browser output');
    fs.writeFileSync(
      path.join(logs, active.id + '.events'),
      [
        {
          type: 'test',
          title: 'Checking product price',
          project: 'Desktop Chrome',
          file: 'product.spec.ts',
          total: 9,
          completed: 2,
        },
        { type: 'url', url: 'https://example.test/products/one' },
        { type: 'step', title: 'Compare displayed price' },
        {
          type: 'efficiency',
          title: 'Time and request counts updated',
          stages: [
            {
              name: 'Desktop Chrome / product.spec.ts',
              durationMs: 2500,
              attempts: 2,
              measuredAttempts: 2,
              documentRequests: 1,
              browserRequests: 4,
              apiRequests: 1,
              pacingMeasuredAttempts: 2,
              testPacingMs: 600,
              requestPacingMs: 900,
            },
          ],
        },
      ]
        .map(event => JSON.stringify({ ...event, time: Date.now() }))
        .join('\n') + '\n',
    );
    await expect(page.locator('#run-active')).toContainText('running');
    await expect(page.locator('#run-active')).toContainText('SEO + UX');
    await expect(page.locator('#activity-state')).toContainText('SEO + UX');
    await expect(page.locator('#run-events')).toContainText('Compare displayed price');
    await expect(page.locator('#run-progress')).toContainText('2 / 9');
    await expect(page.locator('#run-efficiency')).toContainText('2.5 s');
    await expect(page.locator('#run-efficiency')).toContainText('Main-document requests: 1');
    await expect(page.locator('#run-efficiency')).toContainText('Pacing delays: test 0.6 s · requests 0.9 s');
    await expect(page.locator('#run-events')).toContainText('Time and request counts updated');
    await expect(page.locator('#activity-test')).toContainText('Checking product price');
    await expect(page.locator('#activity-url')).toContainText('/products/one');
    const removeRun = page
      .locator('#run-pending')
      .getByRole('button', { name: 'Remove', exact: true });
    await removeRun.focus();
    await page.evaluate(() => {
      window.pollMutations = 0;
      window.pollObserver = new MutationObserver(records => {
        window.pollMutations += records.length;
      });
      window.pollObserver.observe(document.querySelector('#run-pending'), {
        childList: true,
        subtree: true,
      });
    });
    // Wait for two real polling cycles, rather than a fixed delay.
    for (let cycle = 0; cycle < 2; cycle++)
      await page.waitForResponse(response => response.url().includes('/api/runs/details'));
    await expect(removeRun).toBeFocused();
    assert.equal(
      await page.evaluate(() => {
        window.pollObserver.disconnect();
        return window.pollMutations;
      }),
      0,
      'Unchanged polling results must not replace controls',
    );
    const backgroundRequests = [];
    const observeBackground = request => backgroundRequests.push(request.url());
    page.on('request', observeBackground);
    await page.evaluate(async () => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      try {
        await window.refreshRuns();
        await window.refreshStatus();
      } finally {
        delete document.hidden;
      }
    });
    page.off('request', observeBackground);
    assert.deepEqual(backgroundRequests, [], 'Hidden tabs must not initiate polling');
    await page.locator('#run-pending').getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.locator('#runs-message')).toContainText('Stop/remove requested');
    assert.ok(
      fs
        .readdirSync(commandDirectory)
        .some(
          file => JSON.parse(fs.readFileSync(path.join(commandDirectory, file))).id === waiting.id,
        ),
    );
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.locator('#activity-dock')).toBeVisible();
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    await expect(page.locator('#activity-feed')).toContainText('Compare displayed price');
    await Promise.all([
      page.waitForResponse(
        response => response.url().endsWith('/api/runs/cancel') && response.status() === 202,
      ),
      page
        .locator('#activity-controls')
        .getByRole('button', { name: 'Stop run', exact: true })
        .click(),
    ]);
    assert.ok(
      fs
        .readdirSync(commandDirectory)
        .some(
          file => JSON.parse(fs.readFileSync(path.join(commandDirectory, file))).id === active.id,
        ),
    );
    await page.getByRole('button', { name: 'Open queue', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    const runsAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    assert.deepEqual(
      runsAxe.violations.map(violation => ({
        id: violation.id,
        nodes: violation.nodes.map(node => node.html),
      })),
      [],
    );
    await page.screenshot({
      path: path.join(
        process.env.CONTROL_SCREENSHOTS_DIR || os.tmpdir(),
        'store-control-runs-desktop.png',
      ),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({
      path: path.join(
        process.env.CONTROL_SCREENSHOTS_DIR || os.tmpdir(),
        'store-control-runs-mobile.png',
      ),
      fullPage: true,
    });
    atomicWrite(queueFile, {
      active: null,
      pending: [],
      history: [{ ...active, status: 'cancelled', finishedAt: Date.now() }],
    });
    await expect(page.locator('#activity-state')).toContainText('No active run');
    await expect(page.locator('#activity-feed')).toContainText('Compare displayed price');
    assert.deepEqual(errors, []);
    for (const section of ['settings', 'reports', 'runs']) {
      await page.goto(`${origin}/${section}`);
      await expect(page.locator(`#${section}-view`)).toBeVisible();
      await expect(page.locator(`#${section}-tab`)).toHaveAttribute('aria-current', 'page');
      await expect(page).toHaveTitle(/Store Health/);
      await page.reload();
      await expect(page.locator(`#${section}-view`)).toBeVisible();
      assert.equal(new URL(page.url()).pathname, `/${section}`);
      await expect(page.locator('#activity-dock')).toBeVisible();
    }
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.locator('#settings-view h1')).toBeFocused();
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    await page.goBack();
    await expect(page.locator('#settings-view')).toBeVisible();
    await page.goForward();
    await expect(page.locator('#reports-view')).toBeVisible();
    await page
      .locator('#reports-submenu')
      .getByRole('button', { name: /Updated Shop/ })
      .click();
    await expect(page.locator('#delete-report')).toBeEnabled();
    const beforeDelete = fs.readdirSync(path.join(reportRoot, storeId)).length;
    page.once('dialog', dialog => dialog.dismiss());
    await page.locator('#delete-report').click();
    assert.equal(fs.readdirSync(path.join(reportRoot, storeId)).length, beforeDelete);
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#delete-report').click();
    await expect(page.locator('#reports-message')).toContainText(
      '1 report(s) moved to local trash',
    );
    assert.equal(fs.readdirSync(path.join(reportRoot, storeId)).length, beforeDelete - 1);
    assert.ok(approved(path.join(directory, 'visual-baselines'), storeId).revision);
    await expect(page.locator('#delete-store-reports')).toBeEnabled();
    const deleteAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    assert.deepEqual(
      deleteAxe.violations.map(violation => violation.id),
      [],
    );
    await page.screenshot({
      path: path.join(os.tmpdir(), 'store-control-delete-mobile.png'),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#delete-store-reports').click();
    await expect(page.locator('#reports-message')).toContainText('report(s) moved to local trash');
    assert.equal(fs.readdirSync(path.join(reportRoot, storeId)).length, 0);
    await expect(page.locator('#delete-report')).toBeDisabled();
    assert.deepEqual(errors, []);
    console.log(
      'Control panel browser checks passed: onboarding, schedule/window edits, save/reload, advanced setting preservation, pause, manual queue controls, persistent activity, direct section URLs, reload/back/forward navigation, report deletion, cookie settings, mobile layout and axe. No store requests made.',
    );
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
