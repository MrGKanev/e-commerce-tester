// Owned calibration only; controlled timers do not establish live-store autoplay or AT speech.
// Sources: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/ui-components/carousel.md
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/ui-behaviors/motion.md
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/accessibility/accessibility.md
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';
import { inspectCarousels } from '../tests/modern-web-carousel';

// The shared context teardown flushes page metrics using timers. Unpause the
// fixture clock first, including when a test assertion fails.
test.afterEach(async ({ page }) => {
  await page.clock.resume();
});

type Behavior =
  | 'working'
  | 'label-only'
  | 'inert'
  | 'ignores-motion'
  | 'delayed-safe'
  | 'delayed-leak'
  | 'replace-control';

async function fixture(page: Page, behavior: Behavior = 'working', reducedMotion = false) {
  await page.emulateMedia({ reducedMotion: reducedMotion ? 'reduce' : 'no-preference' });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  let unexpectedRequests = 0;
  await page.context().route('**/*', route => {
    if (route.request().url() !== 'http://fixture.test/' || route.request().method() !== 'GET') {
      unexpectedRequests++;
      return route.abort('blockedbyclient');
    }
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="en"><head><title>Owned autoplay fixture</title>
        <meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main>
        <h1>Autoplay fixture</h1><button id="prior" type="button">Before carousel</button>
        <section id="carousel" aria-roledescription="carousel" aria-label="Highlights">
          <button id="rotation" type="button" aria-controls="slides">Pause rotation</button>
          <div id="slides">
            <div role="group" aria-roledescription="slide" aria-label="1 of 2">private-autoplay-one</div>
            <div role="group" aria-roledescription="slide" aria-label="2 of 2" hidden>private-autoplay-two</div>
          </div>
        </section><button id="after" type="button">After carousel</button></main>
        <script>
          const behavior = ${JSON.stringify(behavior)};
          const root = document.getElementById('carousel');
          const button = document.getElementById('rotation');
          const slides = [...document.getElementById('slides').children];
          const motion = matchMedia('(prefers-reduced-motion: reduce)');
          let paused = behavior !== 'ignores-motion' && motion.matches;
          let advances = 0, activations = 0, active = 0;
          const render = () => {
            root.dataset.advances = advances;
            root.dataset.activations = activations;
            button.textContent = paused ? 'Resume rotation' : 'Pause rotation';
            slides.forEach((slide, index) => slide.hidden = index !== active);
          };
          const advance = () => { advances++; active = 1 - active; render(); };
          setInterval(() => {
            if (paused) return;
            if (behavior.startsWith('delayed-')) {
              setTimeout(() => {
                if (!paused || behavior === 'delayed-leak') advance();
              }, 250);
            } else advance();
          }, 1000);
          button.addEventListener('click', () => {
            activations++;
            root.dataset.activations = activations;
            if (behavior === 'inert') return;
            if (behavior === 'label-only') {
              button.textContent = 'Resume rotation';
              return;
            }
            paused = !paused;
            render();
            if (behavior === 'replace-control') {
              setTimeout(() => button.replaceWith(button.cloneNode(true)), 100);
            }
          });
          motion.addEventListener('change', event => {
            if (behavior !== 'ignores-motion' && event.matches) { paused = true; render(); }
          });
          render();
        </script></body></html>`,
    });
  });
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await guard.freeze();
  return { guard, unexpectedRequests: () => unexpectedRequests };
}

async function state(page: Page) {
  return page.locator('#carousel').evaluate(root => ({
    advances: Number((root as HTMLElement).dataset.advances),
    activations: Number((root as HTMLElement).dataset.activations),
    active: [...root.querySelectorAll<HTMLElement>('[aria-roledescription="slide"]')].findIndex(
      slide => !slide.hidden,
    ),
  }));
}

for (const key of ['Enter', 'Space']) {
  test(`owned autoplay: ${key} pauses across several ticks and explicitly resumes`, async ({ page }) => {
    const isolation = await fixture(page);
    await page.clock.runFor(1000);
    expect(await state(page)).toEqual({ advances: 1, activations: 0, active: 1 });
    await page.locator('#prior').focus();
    await page.keyboard.press('Tab');
    const button = page.getByRole('button', { name: 'Pause rotation', exact: true });
    await expect(button).toBeFocused();
    await expect(button).not.toHaveAttribute('aria-pressed');
    await page.keyboard.press(key);
    await expect(page.getByRole('button', { name: 'Resume rotation', exact: true })).toBeFocused();
    const paused = await state(page);
    await page.clock.runFor(3000);
    expect(await state(page)).toEqual(paused);
    expect(paused).toEqual({ advances: 1, activations: 1, active: 1 });
    await page.keyboard.press(key);
    await page.clock.runFor(1000);
    expect(await state(page)).toEqual({ advances: 2, activations: 2, active: 0 });
    await page.keyboard.press('Tab');
    await expect(page.locator('#after')).toBeFocused();
    expect(isolation.unexpectedRequests()).toBe(0);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
  });
}

for (const behavior of ['label-only', 'inert'] as const) {
  test(`owned autoplay: ${behavior} control does not establish a pause`, async ({ page }) => {
    await fixture(page, behavior);
    await page.locator('#rotation').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#rotation')).toHaveAccessibleName(
      behavior === 'label-only' ? 'Resume rotation' : 'Pause rotation',
    );
    const before = await state(page);
    await page.clock.runFor(1000);
    expect(await state(page)).toEqual({ advances: 1, activations: 1, active: 1 });
    expect((await state(page)).advances).toBeGreaterThan(before.advances);
    await expect(page.locator('#rotation')).toHaveAccessibleName('Pause rotation');
  });
}

for (const behavior of ['working', 'ignores-motion'] as const) {
  test(`owned autoplay: initial reduced motion with ${behavior} behavior`, async ({ page }) => {
    await fixture(page, behavior, true);
    await page.clock.runFor(6000);
    // Counts distinguish continued rotation even when an even number of ticks restores the slide.
    expect(await state(page)).toEqual({
      advances: behavior === 'working' ? 0 : 6,
      activations: 0,
      active: 0,
    });
    await expect(page.locator('[aria-roledescription="slide"]:visible')).toHaveCount(1);
  });

  test(`owned autoplay: changed reduced motion with ${behavior} behavior`, async ({ page }) => {
    await fixture(page, behavior);
    await page.clock.runFor(1000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.runFor(32);
    // Synchronize the owned media listener before starting the observation window.
    if (behavior === 'working')
      await expect(page.locator('#rotation')).toHaveAccessibleName('Resume rotation');
    const before = await state(page);
    await page.clock.runFor(3000);
    expect((await state(page)).advances - before.advances).toBe(behavior === 'working' ? 0 : 3);
    expect((await state(page)).activations).toBe(0);
  });
}

test('owned autoplay: clearing reduced motion preserves the pause until explicit resume', async ({ page }) => {
  await fixture(page, 'working', true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.runFor(32);
  await page.clock.runFor(3000);
  expect((await state(page)).advances).toBe(0);
  await page.locator('#rotation').focus();
  await page.keyboard.press('Enter');
  await page.clock.runFor(1000);
  expect(await state(page)).toEqual({ advances: 1, activations: 1, active: 1 });
});

for (const behavior of ['delayed-safe', 'delayed-leak'] as const) {
  test(`owned autoplay: ${behavior} work queued before pause`, async ({ page }) => {
    await fixture(page, behavior);
    await page.clock.runFor(1000);
    expect((await state(page)).advances).toBe(0);
    await page.locator('#rotation').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#rotation')).toHaveAccessibleName('Resume rotation');
    await page.clock.runFor(250);
    expect((await state(page)).advances).toBe(behavior === 'delayed-safe' ? 0 : 1);
    const settled = await state(page);
    await page.clock.runFor(3000);
    expect(await state(page)).toEqual(settled);
  });
}

test('owned autoplay: replaced resume control keeps its label but loses its handler', async ({ page }) => {
  await fixture(page, 'replace-control');
  const retained = await page.locator('#rotation').elementHandle();
  await page.locator('#rotation').focus();
  await page.keyboard.press('Enter');
  await page.clock.runFor(100);
  expect(await retained!.evaluate(button => button.isConnected)).toBe(false);
  await expect(page.locator('#rotation')).toHaveAccessibleName('Resume rotation');
  await page.locator('#rotation').focus();
  await page.keyboard.press('Enter');
  await page.clock.runFor(2000);
  expect(await state(page)).toEqual({ advances: 0, activations: 1, active: 0 });
  await retained!.dispose();
});

test('store carousel probe leaves rotation controls untouched and autoplay unverified', async ({ page }) => {
  const isolation = await fixture(page);
  await page.clock.resume();
  const report = await inspectCarousels(page);
  expect(report.coverage).toMatchObject({ autoplayVerified: false, applicationResetVerified: false });
  expect((await state(page)).activations).toBe(0);
  expect(JSON.stringify(report)).not.toContain('private-autoplay-');
  expect(isolation.unexpectedRequests()).toBe(0);
  expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
});
