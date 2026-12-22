// Bounded keyboard observation for explicitly associated non-modal navigation.
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/ui-components/navbar.md
// Links are never activated. The network quarantine is not a JavaScript sandbox.
import type { ElementHandle, JSHandle, Page } from '@playwright/test';
import type { WebFinding } from './modern-web';

type NavigationState = {
  safe: boolean;
  expanded: string | null;
  visible: boolean;
  triggerFocused: boolean;
  focusInNavigation: boolean;
  focusInsidePanel: boolean;
  links: number;
  focusIsLink: boolean;
  focusRendered: boolean;
  browserFocus: boolean;
  unsupported: boolean;
  transitioning: boolean;
  focusEvents: number;
};
type NavigationOwner = {
  eligible(): boolean;
  state(): NavigationState;
  focus(): void;
  retainLinks(): boolean;
  stableLinks(): boolean;
  captureFocus(): void;
  hasFocus(): boolean;
  tabCanceled(): boolean;
  dispose(): void;
};

export async function inspectDisclosureNavigation(page: Page) {
  if (
    !(await page.evaluate(
      () => (window as unknown as { __modernWebProbe?: boolean }).__modernWebProbe,
    ))
  )
    throw new Error('Navigation probes require prepareInteractionProbe(...).freeze() first');
  const findings: WebFinding[] = [];
  const observations: Array<Record<string, unknown>> = [];
  const candidates = (await page
    .locator(
      'header button[aria-controls][aria-expanded="false"],nav button[aria-controls][aria-expanded="false"]',
    )
    .filter({ visible: true })
    .elementHandles()) as ElementHandle<HTMLButtonElement>[];
  // One sample per page limits navigation state changes and restoration exposure.
  for (const trigger of candidates.slice(0, 1)) {
    let keysSent = 0;
    let requests = 0;
    const request = () => requests++;
    let owner: JSHandle<NavigationOwner> | undefined;
    page.context().on('request', request);
    try {
      owner = await trigger.evaluateHandle(button => {
        const ids = (button.getAttribute('aria-controls') || '')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const target = ids.length === 1 ? document.getElementById(ids[0]) : null;
        const navs = target?.matches('nav,[role="navigation"]')
          ? [target]
          : [...(target?.querySelectorAll('nav,[role="navigation"]') || [])];
        const nav = navs.length === 1 ? navs[0] : null;
        const unique =
          ids.length === 1 && document.querySelectorAll('#' + CSS.escape(ids[0])).length === 1;
        const parent = button.parentElement;
        const targetParent = target?.parentElement;
        const refs = button.getAttribute('aria-controls');
        let retainedLinks: HTMLAnchorElement[] | null = null;
        let linkSignatures: string[] = [];
        let linkAncestors: Element[][] = [];
        const navLinks = () => (nav ? [...nav.querySelectorAll<HTMLAnchorElement>('a[href]')] : []);
        const ancestors = (link: HTMLAnchorElement): Element[] | null => {
          const chain: Element[] = [];
          for (let node = link.parentElement; node && node !== nav; node = node.parentElement) {
            if (chain.length === 50) return null;
            chain.push(node);
          }
          return nav && (chain.at(-1)?.parentElement ?? link.parentElement) === nav ? chain : null;
        };
        const signature = (link: HTMLAnchorElement) =>
          JSON.stringify([
            link.getAttribute('href'),
            link.getAttribute('tabindex'),
            link.getAttribute('role'),
          ]);
        const rendered = (element: Element | null) => {
          if (!element) return false;
          for (let node: Element | null = element; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (
              node.matches('[hidden],[inert],[aria-hidden="true"]') ||
              style.display === 'none' ||
              style.visibility !== 'visible' ||
              style.contentVisibility === 'hidden'
            )
              return false;
          }
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };
        const safe = () =>
          Boolean(
            unique &&
            target &&
            nav &&
            button.isConnected &&
            target.isConnected &&
            button.parentElement === parent &&
            target.parentElement === targetParent &&
            button.getAttribute('aria-controls') === refs &&
            document.getElementById(ids[0]) === target &&
            document.querySelectorAll('#' + CSS.escape(ids[0])).length === 1 &&
            (target === nav ||
              (target.contains(nav) &&
                target.querySelectorAll('nav,[role="navigation"]').length === 1)) &&
            button.type === 'button' &&
            !button.form &&
            !button.matches(
              ':disabled,[aria-disabled="true"],[aria-haspopup],[popovertarget],[command],[commandfor]',
            ) &&
            !target.matches(
              'dialog,[role="dialog"],[role="alertdialog"],[popover],[role="menu"]',
            ) &&
            !target.querySelector('[role="menu"],dialog,[aria-modal="true"]') &&
            !button.closest('[hidden],[inert],[aria-hidden="true"]') &&
            rendered(button) &&
            ![...document.querySelectorAll('dialog[open],[aria-modal="true"]')].some(modal =>
              rendered(modal),
            ),
          );
        let focusEvents = 0;
        let currentFocus: Element | null = null;
        const focus = () => focusEvents++;
        let tabEvent: KeyboardEvent | null = null;
        const keydown = (event: KeyboardEvent) => {
          if (event.key === 'Tab' && event.target === button) tabEvent = event;
        };
        document.addEventListener('focusin', focus, true);
        document.addEventListener('keydown', keydown, true);
        return {
          eligible: () =>
            safe() && !rendered(target) && button.getAttribute('aria-expanded') === 'false',
          state: () => {
            const active = document.activeElement;
            const links = navLinks().filter(link => rendered(link) && link.tabIndex >= 0);
            const expanded = button.getAttribute('aria-expanded');
            return {
              safe: safe(),
              expanded: expanded === 'true' || expanded === 'false' || expanded === null
                ? expanded : 'invalid',
              visible: rendered(target),
              triggerFocused: active === button,
              focusInNavigation: Boolean(active && nav?.contains(active)),
              focusInsidePanel: Boolean(active && target?.contains(active)),
              focusIsLink: Boolean(active && links.includes(active as HTMLAnchorElement)),
              focusRendered: rendered(active),
              links: links.length,
              browserFocus:
                !document.hasFocus() ||
                !active ||
                active === document.body ||
                active === document.documentElement,
              unsupported: active instanceof HTMLIFrameElement || Boolean(active?.shadowRoot),
              transitioning: Boolean(
                target
                  ?.getAnimations({ subtree: true })
                  .some(animation => animation.playState === 'running'),
              ),
              focusEvents,
            };
          },
          retainLinks: () => {
            const links = navLinks();
            if (!links.length || links.length > 50) return false;
            const chains = links.map(ancestors);
            if (chains.some(chain => chain === null)) return false;
            retainedLinks = links;
            linkSignatures = links.map(signature);
            linkAncestors = chains as Element[][];
            return true;
          },
          stableLinks: () => {
            const links = navLinks();
            return Boolean(
              retainedLinks &&
              links.length === retainedLinks.length &&
              links.every((link, index) => {
                const chain = ancestors(link);
                return link === retainedLinks![index] && signature(link) === linkSignatures[index] &&
                  chain !== null && chain.length === linkAncestors[index].length &&
                  chain.every((element, depth) => element === linkAncestors[index][depth]);
              }),
            );
          },
          captureFocus: () => {
            currentFocus = document.activeElement;
          },
          hasFocus: () => currentFocus === document.activeElement,
          tabCanceled: () => Boolean(tabEvent && (tabEvent as KeyboardEvent).defaultPrevented),
          focus: () => button.focus({ preventScroll: true }),
          dispose: () => {
            document.removeEventListener('focusin', focus, true);
            document.removeEventListener('keydown', keydown, true);
          },
        };
      });
      const state = async () => owner!.evaluate(value => value.state());
      if (!(await owner.evaluate(value => value.eligible()))) {
        observations.push({
          status: 'not-probed',
          reason: 'ambiguous-unsafe-or-open-navigation',
          keysSent,
        });
        continue;
      }
      await owner.evaluate(value => value.focus());
      let before = await state();
      if (!before.safe || !before.triggerFocused || before.focusEvents > 1 || requests)
        throw new Error('focus-changed');
      await owner.evaluate(value => value.captureFocus());
      const press = async (key: string) => {
        const current = await state();
        if (
          !current.safe ||
          requests ||
          current.focusEvents !== before.focusEvents ||
          !(await owner!.evaluate(value => value.hasFocus()))
        )
          throw new Error('focus-owner-changed');
        if (key !== 'Enter' &&
          (!current.visible || current.expanded !== 'true' || current.transitioning))
          throw new Error('navigation-open-state-changed');
        if (key !== 'Enter' && !(await owner!.evaluate(value => value.stableLinks())))
          throw new Error('navigation-links-changed');
        keysSent++;
        await page.keyboard.press(key);
        // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe bounded authored focus/visibility changes.
        await page.waitForTimeout(200);
        const next = await state();
        if (!next.safe || next.unsupported || requests || next.focusEvents > before.focusEvents + 1)
          throw new Error('ownership-or-dependency-changed');
        before = next;
        await owner!.evaluate(value => value.captureFocus());
        return next;
      };
      const opened = await press('Enter');
      if (
        !opened.visible ||
        opened.expanded !== 'true' ||
        opened.transitioning ||
        !opened.links ||
        (!opened.triggerFocused && !opened.focusIsLink) ||
        !(await owner.evaluate(value => value.retainLinks()))
      ) {
        observations.push({
          status: 'unverified',
          reason: 'opening-or-navigation-unverified',
          keysSent,
          opened,
        });
        break;
      }
      const moved = await press('Tab');
      const linksStable = await owner.evaluate(value => value.stableLinks());
      if (!moved.visible || moved.expanded !== 'true' || moved.browserFocus ||
        !moved.focusIsLink || moved.transitioning || !linksStable) {
        if (
          linksStable &&
          moved.visible &&
          moved.expanded === 'true' &&
          opened.triggerFocused &&
          moved.triggerFocused &&
          !moved.transitioning &&
          (await owner.evaluate(value => value.tabCanceled()))
        )
          findings.push({
            rule: 'navigation-disclosure-tab-blocked',
            guide: 'navbar',
            severity: 'warning',
            selector: 'button[aria-controls][aria-expanded]',
            evidence: { tabCanceled: true, focusStayedOnTrigger: true, observationWindowMs: 200 },
            recommendation: 'Allow Tab to reach navigation links after opening the disclosure.',
          });
        observations.push({
          status: 'unverified',
          reason: 'sequential-navigation-unverified',
          keysSent,
          opened,
          moved,
        });
        break;
      }
      const closed = await press('Escape');
      if (
        closed.transitioning ||
        closed.visible ||
        closed.expanded !== 'false' ||
        !(await owner.evaluate(value => value.stableLinks()))
      ) {
        observations.push({
          status: 'unverified',
          reason: 'escape-policy-or-restoration-unverified',
          keysSent,
          opened,
          moved,
          closed,
        });
        break;
      }
      if (
        !closed.triggerFocused &&
        closed.focusRendered &&
        !closed.unsupported &&
        !closed.browserFocus
      )
        findings.push({
          rule: 'navigation-disclosure-focus-return',
          guide: 'navbar',
          severity: 'warning',
          selector: 'button[aria-controls][aria-expanded]',
          evidence: { focusReturned: false },
          recommendation:
            'Return focus to the navigation trigger when Escape closes the disclosure.',
        });
      observations.push({
        status: closed.triggerFocused ? 'observed' : 'unverified',
        reason: closed.triggerFocused ? null : 'focus-return-unverified',
        keysSent,
        opened,
        moved,
        closed,
        restoration: {
          status: closed.triggerFocused ? 'restored' : 'not-restored',
          applicationResetVerified: false,
        },
      });
    } catch {
      observations.push({
        status: 'unverified',
        reason: 'navigation-changed-focus-or-dependent-work',
        keysSent,
      });
    } finally {
      page.context().off('request', request);
      if (owner) {
        await owner.evaluate(value => value.dispose()).catch(() => {});
        await owner.dispose();
      }
    }
  }
  return {
    findings,
    observations,
    candidateCount: candidates.length,
    limit: 1,
    sampleTruncated: candidates.length > 1,
    localSettleWindowMs: 200,
    linkActivationAttempted: false,
    applicationResetVerified: false,
  };
}
