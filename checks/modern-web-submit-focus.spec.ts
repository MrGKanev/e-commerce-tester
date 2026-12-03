// Owned fixtures only: these experiments do not enable submission probes on stores.
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';

for (const scenario of ['native', 'custom-guarded', 'custom-owned'] as const) {
  test(`failed submission focus experiment: ${scenario}`, async ({ page }) => {
    let unexpectedRequests = 0;
    await page.context().route('**/*', route => {
      if (route.request().url() !== 'http://fixture.test/') {
        unexpectedRequests++;
        return route.abort();
      }
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><title>Local form fixture</title>
          <form ${scenario === 'native' ? '' : 'novalidate'} action="http://fixture.test/write" method="post">
            <label for="first">First</label><input id="first" required>
            <label for="second">Second</label><input id="second" required>
            <div id="summary" tabindex="-1" hidden>Correct the errors</div>
            <button type="submit">Continue</button>
          </form>
          <script>
            window.handlerCalls = 0;
            document.querySelector('form').addEventListener('submit', event => {
              window.handlerCalls++;
              event.preventDefault();
              const summary = document.querySelector('#summary');
              summary.hidden = false;
              summary.focus();
            });
          </script>`,
      });
    });
    const guard = await prepareInteractionProbe(page);
    await page.goto('http://fixture.test/');
    if (scenario !== 'custom-owned') await guard.freeze();
    await page.locator('button').click();
    if (scenario === 'native') {
      await expect(page.locator('#first')).toBeFocused();
    } else if (scenario === 'custom-guarded') {
      await expect(page.locator('#summary')).toBeHidden();
      await expect(page.locator('#summary')).not.toBeFocused();
    } else {
      await expect(page.locator('#summary')).toBeFocused();
    }
    expect(await page.evaluate(() => (window as unknown as { handlerCalls: number }).handlerCalls)).toBe(
      scenario === 'custom-owned' ? 1 : 0,
    );
    expect(unexpectedRequests).toBe(0);
    expect(guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
  });
}
