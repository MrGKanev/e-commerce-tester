// Owned fixture only: synthetic events do not establish trusted OS IME behavior.
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/forms/ime-safe-enter-submit.md
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';

for (const safe of [true, false]) {
  test(`owned search IME contract: ${safe ? 'guarded handler' : 'premature handler'}`, async ({
    page,
  }) => {
    let blockedRequests = 0;
    await page.context().route('**/*', route => {
      if (route.request().url() !== 'http://fixture.test/' || route.request().method() !== 'GET') {
        blockedRequests++;
        return route.abort('blockedbyclient');
      }
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="ja"><head><title>Owned IME fixture</title></head><body>
        <form action="http://fixture.test/search"><label for="search">Search</label><input id="search" type="search" value="仮の検索語"><button type="submit">Search</button></form>
        <script>
          const form = document.querySelector('form'), input = document.querySelector('#search');
          let composing = false; window.submissions = 0; window.trustedKeys = 0;
          input.addEventListener('compositionstart', () => composing = true);
          input.addEventListener('compositionend', () => composing = false);
          input.addEventListener('keydown', event => {
            if (event.isTrusted) window.trustedKeys++;
            if (event.key !== 'Enter') return;
            ${safe ? 'if (event.isComposing || event.keyCode === 229 || composing) return;' : ''}
            event.preventDefault(); form.requestSubmit();
          });
          form.addEventListener('submit', event => { event.preventDefault(); window.submissions++; });
        </script></body></html>`,
      });
    });
    // Socket routing is installed before navigation; submit interception stays
    // dormant only for this owned page, whose form handler prevents navigation.
    const guard = await prepareInteractionProbe(page);
    await page.goto('http://fixture.test/');
    const outcomes = await page.locator('#search').evaluate(input => {
      const state = window as unknown as { submissions: number; trustedKeys: number };
      const key = (composing: boolean, keyCode: number) =>
        input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
            isComposing: composing,
            keyCode,
          }),
        );
      key(true, 13);
      const eventFlagOnly = state.submissions;
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '仮' }));
      key(true, 13);
      const duringComposition = state.submissions;
      key(false, 13);
      const composingFallback = state.submissions;
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '仮' }));
      key(false, 229);
      const legacyCode = state.submissions;
      key(false, 13);
      return {
        eventFlagOnly,
        duringComposition,
        composingFallback,
        legacyCode,
        afterCommit: state.submissions,
        trustedKeys: state.trustedKeys,
        valuePreserved: (input as HTMLInputElement).value === '仮の検索語',
      };
    });
    expect(outcomes).toEqual(
      safe
        ? {
            eventFlagOnly: 0,
            duringComposition: 0,
            composingFallback: 0,
            legacyCode: 0,
            afterCommit: 1,
            trustedKeys: 0,
            valuePreserved: true,
          }
        : {
            eventFlagOnly: 1,
            duringComposition: 2,
            composingFallback: 3,
            legacyCode: 4,
            afterCommit: 5,
            trustedKeys: 0,
            valuePreserved: true,
          },
    );
    expect(blockedRequests).toBe(0);
    expect(guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(outcomes)).not.toContain('仮の検索語');
  });
}
