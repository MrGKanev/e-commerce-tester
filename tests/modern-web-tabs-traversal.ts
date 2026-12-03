// Observe real sequential focus around a retained tablist without activating controls.
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/ui-components/tabs.md
import type { ElementHandle, Page } from '@playwright/test';
import type { WebFinding } from './modern-web';

export async function inspectTabTraversal(
  page: Page,
  root: ElementHandle<HTMLElement>,
  items: ElementHandle<HTMLElement>[],
  entry: ElementHandle<HTMLElement>,
  selector: string,
) {
  const findings: WebFinding[] = [];
  // Avoid pushing focus into browser chrome when there is no plausible next
  // light-DOM stop. This is eligibility only, not a computed tab order.
  const hasLaterStop = await entry.evaluate(origin =>
    [...document.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]')]
      .slice(0, 2000)
      .some(candidate => {
        const rect = candidate.getBoundingClientRect();
        const style = getComputedStyle(candidate);
        return (
          Boolean(origin.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) &&
          candidate.tabIndex >= 0 &&
          !candidate.matches(':disabled') &&
          !candidate.closest('[hidden],[inert],[aria-hidden="true"]') &&
          style.display !== 'none' &&
          style.visibility === 'visible' &&
          rect.width > 0 &&
          rect.height > 0
        );
      }),
  );
  if (!hasLaterStop) return { status: 'not-probed', reason: 'no-later-light-dom-stop', findings };
  let requests = 0;
  const onRequest = () => requests++;
  page.on('request', onRequest);
  const lease = await root.evaluateHandle((node, controls) => {
    const rootParent = node.parentElement;
    const candidates = [
      ...node.querySelectorAll('[role="tab"], :scope[focusgroup~="tablist"] > button'),
    ];
    const parents = controls.map(control => control.parentElement);
    const selected = controls.map(control => control.getAttribute('aria-selected'));
    const stops = controls.map(control => control.tabIndex);
    const focusEvents: EventTarget[] = [];
    const onFocus = (event: FocusEvent) => focusEvents.push(event.target as EventTarget);
    document.addEventListener('focusin', onFocus, true);
    return {
      events: () => focusEvents.length,
      stable: () =>
        node.isConnected &&
        node.parentElement === rootParent &&
        !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
        candidates.length <= 100 &&
        (() => {
          const current = [
            ...node.querySelectorAll('[role="tab"], :scope[focusgroup~="tablist"] > button'),
          ];
          return (
            current.length === candidates.length &&
            current.every((item, i) => item === candidates[i])
          );
        })() &&
        controls.every(
          (control, i) =>
            control.isConnected &&
            node.contains(control) &&
            control.parentElement === parents[i] &&
            control instanceof HTMLButtonElement &&
            control.type === 'button' &&
            !control.matches(':disabled,[aria-disabled="true"]') &&
            control.getAttribute('aria-selected') === selected[i] &&
            control.tabIndex === stops[i],
        ),
      dispose: () => document.removeEventListener('focusin', onFocus, true),
    };
  }, items);
  try {
    if (
      !(await entry.evaluate(node => node === document.activeElement)) ||
      !(await lease.evaluate(value => value.stable()))
    )
      throw new Error('entry-changed');
    await page.keyboard.press('Tab');
    // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe bounded focus handlers.
    await page.waitForTimeout(100);
    const state = await root.evaluate(node => {
      const active = document.activeElement;
      const rect = active?.getBoundingClientRect();
      const style = active instanceof HTMLElement ? getComputedStyle(active) : null;
      return {
        inside: Boolean(active && node.contains(active)),
        outsideRendered: Boolean(
          active &&
          !node.contains(active) &&
          active !== document.body &&
          active !== document.documentElement &&
          rect &&
          rect.width &&
          rect.height &&
          style &&
          style.display !== 'none' &&
          style.visibility === 'visible' &&
          !active.closest('[hidden],[inert],[aria-hidden="true"]'),
        ),
        browserFocus:
          !document.hasFocus() ||
          !active ||
          active === document.body ||
          active === document.documentElement,
        unsupported: active instanceof HTMLIFrameElement || Boolean(active?.shadowRoot),
      };
    });
    if (
      requests ||
      !(await lease.evaluate(value => value.stable())) ||
      (await lease.evaluate(value => value.events())) > 1
    )
      return {
        status: 'unverified',
        reason: 'focus-context-or-dependency-changed',
        state,
        findings,
      };
    if (state.unsupported)
      return { status: 'unverified', reason: 'unsupported-focus-surface', state, findings };
    if (state.browserFocus)
      return { status: 'unverified', reason: 'browser-or-document-focus', state, findings };
    if (state.inside || !state.outsideRendered) {
      findings.push({
        rule: 'widget-tabs-tab-exit',
        guide: 'tabs',
        severity: 'warning',
        selector,
        evidence: { state },
        recommendation: 'Allow Tab to leave the tablist for the next available content.',
      });
      return { status: 'observed', state, reentryAttempted: false, findings };
    }
    const outside = await page.evaluateHandle(() => document.activeElement);
    try {
      if (!(await outside.evaluate(node => node?.isConnected && node === document.activeElement)))
        throw new Error('outside-owner-changed');
      await page.keyboard.press('Shift+Tab');
      // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe bounded inverse traversal.
      await page.waitForTimeout(100);
      const returned = await entry.evaluate(node => node === document.activeElement);
      if (
        requests ||
        !(await lease.evaluate(value => value.stable())) ||
        (await lease.evaluate(value => value.events())) > 2
      )
        return {
          status: 'unverified',
          reason: 'return-context-or-dependency-changed',
          state,
          findings: [],
        };
      // A missed reentry may be caused by browser/OS sequential focus policy.
      return {
        status: returned ? 'observed' : 'unverified',
        state,
        reentryAttempted: true,
        sequentialEntryObserved: returned,
        findings,
      };
    } finally {
      await outside.dispose();
    }
  } catch {
    return { status: 'unverified', reason: 'focus-owner-or-widget-changed', findings: [] };
  } finally {
    page.off('request', onRequest);
    await lease.evaluate(value => value.dispose()).catch(() => {});
    await lease.dispose();
  }
}
