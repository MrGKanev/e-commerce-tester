// Owned fixtures only. Never import this experiment into store probes.
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/forms/forms.md
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';

type Scenario =
  | 'native'
  | 'first'
  | 'summary'
  | 'second'
  | 'incomplete-summary'
  | 'hidden-summary-link'
  | 'hidden-summary-heading'
  | 'delayed'
  | 'late'
  | 'network'
  | 'click-side-effect';
const windowMs = 400;

// Both the HTML and origin are fixed and owned by this test. All other HTTP
// requests abort; the existing socket guard is installed before navigation.
async function loadOwned(page: Page, scenario: Scenario) {
  let blocked = 0;
  await page.context().route('**/*', route => {
    if (route.request().url() !== 'http://fixture.test/' || route.request().method() !== 'GET') {
      blocked++;
      return route.abort('blockedbyclient');
    }
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="en"><head><title>Owned form recovery</title></head><body>
      <button type="button" id="outside">Outside</button>
      <form ${scenario === 'native' ? '' : 'novalidate'} action="http://fixture.test/write" method="post">
        <label for="first">First</label><input id="first" required>
        <label for="second">Second</label><input id="second" required>
        <section id="summary" tabindex="-1" hidden><h2 ${scenario === 'hidden-summary-heading' ? 'hidden' : ''}>Correct the errors</h2><ul><li><a href="#first">First field</a></li>${scenario === 'incomplete-summary' ? '' : `<li><a href="#second" ${scenario === 'hidden-summary-link' ? 'hidden' : ''}>Second field</a></li>`}</ul></section>
        <button id="submit" type="submit">Continue</button>
      </form>
      <script>
        const form=document.querySelector('form'), first=document.querySelector('#first'), second=document.querySelector('#second'), summary=document.querySelector('#summary');
        window.submitCalls=0; window.clickCalls=0;
        document.querySelector('#submit').addEventListener('click',()=>{
          window.clickCalls++;
          ${scenario === 'click-side-effect' ? "localStorage.setItem('owned-side-effect','1');fetch('/owned-write',{method:'POST'}).catch(()=>{});" : ''}
        });
        form.addEventListener('submit',event=>{
          window.submitCalls++;event.preventDefault();
          first.setAttribute('aria-invalid','true');second.setAttribute('aria-invalid','true');
          const show=()=>{ ${scenario === 'first' ? 'first.focus();' : scenario === 'second' ? 'second.focus();' : 'summary.hidden=false;summary.focus();'} };
          ${scenario === 'network' ? "fetch('/owned-write',{method:'POST'}).catch(()=>{});" : ''}
          ${scenario === 'delayed' ? 'setTimeout(show,120);' : scenario === 'late' ? 'setTimeout(show,800);' : 'show();'}
        });
      </script></body></html>`,
    });
  });
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  if (scenario === 'click-side-effect') await guard.freeze();
  return { guard, blocked: () => blocked };
}

async function observeOwnedFocus(page: Page, dependentRequests: () => number) {
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Deliberate fixed observation window, not a readiness wait.
  await page.waitForTimeout(windowMs);
  const observation = await page.evaluate(() => {
    const visible = (el: Element) => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (
          node.matches('[hidden],[inert],[aria-hidden="true"]') ||
          style.display === 'none' ||
          style.visibility !== 'visible' ||
          style.contentVisibility === 'hidden'
        )
          return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const form = document.querySelector('form')!;
    const controls = [...form.querySelectorAll<HTMLInputElement>('input[required]')].filter(
      el => !el.disabled,
    );
    const invalid = controls.filter(
      el => !el.validity.valid || el.getAttribute('aria-invalid') === 'true',
    );
    const active = document.activeElement;
    const summary = document.querySelector<HTMLElement>('#summary')!;
    const inSummary = active === summary || Boolean(active && summary.contains(active));
    const anchors = [...summary.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
    const allLinked =
      invalid.length > 0 &&
      invalid.every(
        field =>
          field.id &&
          anchors.some(anchor => {
            const id = anchor.getAttribute('href')?.slice(1);
            return (
              id === field.id &&
              document.querySelectorAll('#' + CSS.escape(id)).length === 1 &&
              visible(anchor) &&
              Boolean(anchor.textContent?.trim())
            );
          }),
      );
    const summaryValid =
      inSummary &&
      visible(summary) &&
      [...summary.querySelectorAll('h1,h2,h3,h4,h5,h6')].some(
        heading => visible(heading) && Boolean(heading.textContent?.trim()),
      ) &&
      allLinked;
    return {
      invalidCount: invalid.length,
      firstInvalidFocused: invalid[0] === active,
      otherInvalidFocused: invalid.slice(1).includes(active as HTMLInputElement),
      inSummary,
      summaryValid,
      focusStayedOnSubmit: active === document.querySelector('#submit'),
      focusElsewhere: active === document.querySelector('#outside'),
      submitCalls: (window as unknown as { submitCalls: number }).submitCalls,
    };
  });
  const blockedRequests = dependentRequests();
  const outcome = blockedRequests
    ? 'network-dependent-unverified'
    : observation.firstInvalidFocused
      ? 'first-invalid'
      : observation.summaryValid
        ? 'error-summary'
        : observation.inSummary
          ? 'summary-unverified'
          : observation.otherInvalidFocused || observation.focusElsewhere
            ? 'other-focus'
            : 'not-observed-in-window';
  return {
    outcome,
    observation,
    blockedRequests,
    observationWindowMs: windowMs,
    actualSpeechVerified: false,
    applicationResetVerified: false,
  };
}

for (const [scenario, expected] of [
  ['native', 'first-invalid'],
  ['first', 'first-invalid'],
  ['summary', 'error-summary'],
  ['second', 'other-focus'],
  ['incomplete-summary', 'summary-unverified'],
  ['hidden-summary-link', 'summary-unverified'],
  ['hidden-summary-heading', 'summary-unverified'],
  ['delayed', 'error-summary'],
  ['late', 'not-observed-in-window'],
  ['network', 'network-dependent-unverified'],
] as const) {
  test(`owned failed-submit focus: ${scenario}`, async ({ page }) => {
    const isolation = await loadOwned(page, scenario);
    await page.locator('#submit').click();
    const result = await observeOwnedFocus(page, isolation.blocked);
    expect(result.outcome).toBe(expected);
    expect(result.observation.invalidCount).toBe(2);
    expect(result.observation.submitCalls).toBe(scenario === 'native' ? 0 : 1);
    expect(result.blockedRequests > 0).toBe(scenario === 'network');
    if (scenario === 'late') await expect(page.locator('#summary')).toBeFocused({ timeout: 1500 });
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(result)).not.toMatch(
      /First field|Second field|fixture\.test|Correct the errors/,
    );
  });
}

test('owned submit guard does not prevent click-handler side effects', async ({ page }) => {
  const isolation = await loadOwned(page, 'click-side-effect');
  await page.locator('#submit').click();
  await expect.poll(() => isolation.guard.counts().blockedRequests).toBe(1);
  const effects = await page.evaluate(() => ({
    clickCalls: (window as unknown as { clickCalls: number }).clickCalls,
    submitCalls: (window as unknown as { submitCalls: number }).submitCalls,
    storageChanged: localStorage.getItem('owned-side-effect') === '1',
  }));
  expect(effects).toEqual({ clickCalls: 1, submitCalls: 0, storageChanged: true });
  expect(isolation.blocked()).toBe(0);
});
