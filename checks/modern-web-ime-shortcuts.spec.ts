// Source: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/forms/ime-safe-enter-submit.md
// Synthetic composition calibrates handler contracts, never an actual OS IME or live store submission.
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';

type Control = 'search' | 'textarea';
type Handler = 'guarded' | 'flag-only' | 'unguarded' | 'no-default-prevention';

async function fixture(page: Page, control: Control, handler: Handler = 'guarded') {
  let blockedRequests = 0;
  await page.context().route('**/*', route => {
    if (route.request().url() !== 'http://fixture.test/' || route.request().method() !== 'GET') {
      blockedRequests++;
      return route.abort('blockedbyclient');
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <html lang="ja"><head><title>Owned IME shortcuts</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>
      <main><h1>IME shortcuts</h1><form action="/must-not-submit" method="post"><label for="field">Text</label>
      ${control === 'search' ? '<input id="field" type="search" value="private-shortcut-text">' : '<textarea id="field">private-shortcut-text</textarea>'}
      <button id="send" type="submit">Send</button></form></main><script>
        const field = document.getElementById('field'), form = document.querySelector('form');
        let composing = false; window.shortcutSubmissions = 0; window.shortcutTrustedKeys = 0;
        field.addEventListener('compositionstart', () => composing = true);
        field.addEventListener('compositionend', () => composing = false);
        field.addEventListener('keydown', event => {
          if (event.isTrusted) window.shortcutTrustedKeys++;
          if (event.key !== 'Enter' || (field.localName === 'textarea' && event.shiftKey)) return;
          ${handler === 'no-default-prevention' ? '' : 'event.preventDefault();'}
          ${handler === 'guarded' ? 'if (event.isComposing || event.keyCode === 229 || composing) return;' : ''}
          ${handler === 'flag-only' ? 'if (event.isComposing) return;' : ''}
          form.requestSubmit();
        });
        form.addEventListener('submit', event => { event.preventDefault(); window.shortcutSubmissions++; });
      </script></body></html>` });
  });
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  // Only this owned fixture permits submit events; its handler cancels navigation.
  return { guard, blockedRequests: () => blockedRequests };
}

async function submissions(page: Page) {
  return page.evaluate(() => (window as unknown as { shortcutSubmissions: number }).shortcutSubmissions);
}

const sequences = [
  { name: 'native composition flag', composing: true, code: 13, start: false, end: false },
  { name: 'tracked composition with missing event flag', composing: false, code: 13, start: true, end: false },
  { name: 'compositionend before confirming 229 Enter', composing: false, code: 229, start: true, end: true },
  { name: 'ordinary committed Enter', composing: false, code: 13, start: true, end: true },
];

for (const control of ['search', 'textarea'] as const) {
  for (const handler of ['guarded', 'flag-only', 'unguarded'] as const) {
    for (const sequence of sequences) {
      test(`owned IME ${control}/${handler}: ${sequence.name}`, async ({ page }) => {
        const isolation = await fixture(page, control, handler);
        const outcome = await page.locator('#field').evaluate((element, sequence) => {
          const field = element as HTMLInputElement | HTMLTextAreaElement;
          const before = field.value;
          if (sequence.start) field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '仮' }));
          if (sequence.end) field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '仮' }));
          const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: sequence.code,
            isComposing: sequence.composing, bubbles: true, cancelable: true });
          field.dispatchEvent(event);
          const state = window as unknown as { shortcutSubmissions: number; shortcutTrustedKeys: number };
          return { submissions: state.shortcutSubmissions, trustedKeys: state.shortcutTrustedKeys,
            defaultPrevented: event.defaultPrevented, valuePreserved: field.value === before };
        }, sequence);
        const composing = sequence.composing || sequence.code === 229 || (sequence.start && !sequence.end);
        const prevented = handler === 'guarded' ? composing : handler === 'flag-only' && sequence.composing;
        expect(outcome).toEqual({ submissions: prevented ? 0 : 1, trustedKeys: 0,
          defaultPrevented: true, valuePreserved: true });
        expect(isolation.blockedRequests()).toBe(0);
        expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
        expect(JSON.stringify(outcome)).not.toMatch(/private-shortcut|仮/);
      });
    }
  }

  test(`owned IME ${control}: trusted Enter uses one submit path and preserves the value`, async ({ page }) => {
    const isolation = await fixture(page, control);
    await page.locator('#field').focus();
    await page.keyboard.press('Enter');
    expect(await submissions(page)).toBe(1);
    await expect(page.locator('#field')).toHaveValue('private-shortcut-text');
    expect(await page.evaluate(() => (window as unknown as { shortcutTrustedKeys: number }).shortcutTrustedKeys)).toBe(1);
    expect(isolation.blockedRequests()).toBe(0);
  });

  test(`owned IME ${control}: explicit native submit remains available`, async ({ page }) => {
    const isolation = await fixture(page, control);
    await page.locator('#send').focus();
    await page.keyboard.press('Enter');
    expect(await submissions(page)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { shortcutTrustedKeys: number }).shortcutTrustedKeys)).toBe(0);
    expect(isolation.blockedRequests()).toBe(0);
  });

  test(`owned IME ${control}: unrelated Escape never submits`, async ({ page }) => {
    const isolation = await fixture(page, control);
    await page.locator('#field').focus();
    await page.keyboard.press('Escape');
    expect(await submissions(page)).toBe(0);
    expect(isolation.blockedRequests()).toBe(0);
  });

  test(`owned IME ${control}: Shift+Enter follows the control's own contract`, async ({ page }) => {
    const isolation = await fixture(page, control);
    await page.locator('#field').focus();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Shift+Enter');
    expect(await submissions(page)).toBe(control === 'textarea' ? 0 : 1);
    await expect(page.locator('#field')).toHaveValue(control === 'textarea' ? 'private-shortcut-text\n' : 'private-shortcut-text');
    expect(isolation.blockedRequests()).toBe(0);
  });

  for (const key of ['a', 'Process', 'Escape']) {
    test(`owned IME ${control}: code 229 does not swallow non-Enter ${key}`, async ({ page }) => {
      const isolation = await fixture(page, control);
      const prevented = await page.locator('#field').evaluate((field, key) => {
        const event = new KeyboardEvent('keydown', { key, keyCode: 229,
          isComposing: true, bubbles: true, cancelable: true });
        field.dispatchEvent(event);
        return event.defaultPrevented;
      }, key);
      expect(prevented).toBe(false);
      expect(await submissions(page)).toBe(0);
      expect(isolation.blockedRequests()).toBe(0);
    });
  }

  test(`owned IME ${control}: repeated composition sessions release the tracked guard`, async ({ page }) => {
    const isolation = await fixture(page, control);
    const counts = await page.locator('#field').evaluate(field => {
      const counts: number[] = [];
      const enter = () => field.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', keyCode: 13, bubbles: true, cancelable: true,
      }));
      for (let session = 0; session < 2; session++) {
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        enter();
        counts.push((window as unknown as { shortcutSubmissions: number }).shortcutSubmissions);
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        enter();
        counts.push((window as unknown as { shortcutSubmissions: number }).shortcutSubmissions);
      }
      return counts;
    });
    expect(counts).toEqual([0, 1, 1, 2]);
    expect(isolation.blockedRequests()).toBe(0);
  });

  test(`owned IME ${control}: composition shortcut guard does not disable the explicit submit button`, async ({ page }) => {
    const isolation = await fixture(page, control);
    await page.locator('#field').dispatchEvent('compositionstart', { data: '仮' });
    await page.locator('#send').focus();
    await page.keyboard.press('Enter');
    expect(await submissions(page)).toBe(1);
    expect(isolation.blockedRequests()).toBe(0);
  });

  test(`owned IME ${control}: missing preventDefault exposes the native second action`, async ({ page }) => {
    const isolation = await fixture(page, control, 'no-default-prevention');
    await page.locator('#field').focus();
    await page.locator('#field').evaluate(element => {
      const field = element as HTMLInputElement | HTMLTextAreaElement;
      field.setSelectionRange(field.value.length, field.value.length);
    });
    await page.keyboard.press('Enter');
    expect(await submissions(page)).toBe(control === 'search' ? 2 : 1);
    await expect(page.locator('#field')).toHaveValue(control === 'textarea' ? 'private-shortcut-text\n' : 'private-shortcut-text');
    expect(isolation.blockedRequests()).toBe(0);
  });
}
