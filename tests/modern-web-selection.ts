// Sources: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/forms/select-menu-interaction.md
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/accessibility/accessibility.md
// https://www.w3.org/TR/wai-aria-1.2/#listbox and #combobox
// Passive explicit light-DOM contracts only: never focus, open, select or dispatch business events.
import type { Page } from '@playwright/test';
import { safeAuditUrl, type WebFinding } from './modern-web';

export async function inspectSelectionSemantics(page: Page) {
  const snapshot = await page.evaluate(() => {
    const elementLimit = 2000, widgetLimit = 20, optionLimit = 100;
    const elements: Element[] = [];
    const ids = new Map<string, Element[]>();
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node && elements.length < elementLimit) {
      const el = node as Element;
      elements.push(el);
      if (el.id) {
        const matches = ids.get(el.id) || [];
        matches.push(el);
        ids.set(el.id, matches);
      }
      node = walker.nextNode();
    }
    const scanTruncated = Boolean(node);
    const findings: WebFinding[] = [];
    const visible = (el: Element) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      for (let current: Element | null = el; current; current = current.parentElement) {
        const style = getComputedStyle(current);
        if (current.matches('[hidden],[inert],[aria-hidden="true"]') ||
          style.display === 'none' || style.visibility !== 'visible' ||
          style.contentVisibility === 'hidden') return false;
      }
      return true;
    };
    // Structural positions omit private IDs, labels, option text and input values.
    const selector = (el: Element) => {
      const parts: string[] = [];
      let current: Element | null = el;
      while (current && parts.length < 40) {
        const parent: Element | null = current.parentElement;
        const index = parent ? [...parent.children].indexOf(current) + 1 : 1;
        parts.unshift(`${current.localName}:nth-child(${index})`);
        current = parent;
      }
      return parts.join(' > ');
    };
    const add = (rule: string, el: Element, evidence: Record<string, unknown>, recommendation: string) =>
      findings.push({ rule, guide: 'select-menu-interaction', severity: 'warning',
        selector: selector(el), evidence, recommendation });
    const role = (el: Element) => el.getAttribute('role');
    const widgets = elements.filter(el => ['listbox', 'combobox'].includes(role(el) || '') && visible(el));
    const observations = widgets.slice(0, widgetLimit).map(el => {
      const kind = role(el)!;
      const base = { selector: selector(el), kind };
      const unknown = (reason: string) => ({ ...base, status: 'unverified', reason });
      if (scanTruncated) return unknown('document-scan-limit');
      if (el instanceof HTMLSelectElement) return unknown('native-select-contract');
      if (el.localName.includes('-')) return unknown('custom-element-semantics');
      if (el.hasAttribute('aria-owns') || elements.some(child =>
        el.contains(child) && child.hasAttribute('aria-owns'))) return unknown('external-ownership');

      const checkActive = (owner: Element, listbox: Element, rule: string) => {
        const raw = owner.getAttribute('aria-activedescendant');
        const reflected = (owner as Element & { ariaActiveDescendantElement?: Element | null })
          .ariaActiveDescendantElement;
        if (reflected && !raw) return { status: 'unverified', reason: 'element-reflection' };
        if (raw === null || raw === '') return { status: 'absent' };
        if (raw.length > 1024) return { status: 'unverified', reason: 'reference-limit' };
        const references = raw.split(/[\t\n\f\r ]+/).filter(Boolean);
        if (references.length !== 1) return { status: 'unverified', reason: 'active-reference-syntax' };
        const matches = ids.get(references[0]) || [];
        if (matches.length > 1) return { status: 'unverified', reason: 'duplicate-target-id' };
        const target = matches[0];
        if (target?.localName.includes('-')) return { status: 'unverified', reason: 'custom-element-semantics' };
        if (target instanceof HTMLOptionElement || (target && /[\t\n\f\r ]/.test(role(target) || '')))
          return { status: 'unverified', reason: 'implicit-or-fallback-option-semantics' };
        const valid = Boolean(target && role(target) === 'option' &&
          target.closest('[role="listbox"]') === listbox);
        if (!valid) add(rule, owner, {
          targetPresent: Boolean(target), ownedOption: false,
          accessibilityTreeVerified: false,
        }, 'Point aria-activedescendant to a unique option owned by the associated listbox; verify virtualized and reflected relationships in the accessibility tree.');
        return { status: 'observed', valid };
      };

      if (kind === 'listbox') {
        const options = elements.filter(child => role(child) === 'option' &&
          child.closest('[role="listbox"]') === el);
        if (options.length > optionLimit) return unknown('option-limit');
        if (options.some(option => option.localName.includes('-'))) return unknown('custom-element-semantics');
        const multiple = el.getAttribute('aria-multiselectable');
        if (multiple !== null && !['true', 'false'].includes(multiple)) return unknown('selection-mode');
        const rendered = options.filter(visible);
        const selected = rendered.filter(option => option.getAttribute('aria-selected') === 'true').length;
        if (multiple !== 'true' && selected > 1) add('listbox-single-selection', el, {
          renderedOptions: rendered.length, selectedOptions: selected, multiselectable: false,
        }, 'Expose at most one selected option in a single-select listbox, or declare the intended multi-select interaction contract.');
        return { ...base, status: 'observed', options: options.length,
          renderedOptions: rendered.length, selectedOptions: selected,
          multiselectable: multiple === 'true',
          activeDescendant: checkActive(el, el, 'listbox-active-descendant') };
      }

      const expanded = el.getAttribute('aria-expanded');
      if (!['true', 'false'].includes(expanded || '')) add('combobox-expanded-state', el, {
        expandedAttributePresent: expanded !== null, recognizedBoolean: false,
      }, 'Expose the combobox popup state with aria-expanded="true" or "false".');
      if (expanded !== 'true') return { ...base, status: 'observed', popup: { status: 'not-expanded' } };
      const raw = el.getAttribute('aria-controls') || '';
      const reflected = (el as Element & { ariaControlsElements?: Element[] | null }).ariaControlsElements;
      if (!raw && reflected?.length) return unknown('element-reflection');
      if (raw.length > 1024) return unknown('reference-limit');
      const references = raw.split(/[\t\n\f\r ]+/).filter(Boolean);
      // Multiple controlled regions can be legitimate; no popup is guessed among them.
      if (references.length > 1) return unknown('multiple-controlled-regions');
      const matches = ids.get(references[0]) || [];
      if (matches.length > 1) return unknown('duplicate-target-id');
      const popup = matches[0];
      if (popup?.localName.includes('-') || popup instanceof HTMLSelectElement || popup instanceof HTMLDialogElement)
        return unknown('implicit-or-custom-popup-semantics');
      const popupRole = popup ? role(popup) : null;
      if (!popup || !['listbox', 'tree', 'grid', 'dialog'].includes(popupRole || '')) {
        // A fallback role list needs computed-role inspection; exact explicit roles are the contract.
        if (popupRole && /[\t\n\f\r ]/.test(popupRole)) return unknown('fallback-popup-roles');
        add('combobox-popup-reference', el, {
          referencePresent: references.length > 0, targetPresent: Boolean(popup),
          recognizedPopupRole: false, accessibilityTreeVerified: false,
        }, 'Associate the expanded combobox with its listbox, tree, grid or dialog popup through aria-controls.');
        return { ...base, status: 'observed', popup: { status: 'observed', valid: false } };
      }
      const externalOwnership = popup.hasAttribute('aria-owns') || elements.some(child =>
        popup.contains(child) && child.hasAttribute('aria-owns'));
      return { ...base, status: 'observed', popup: { status: 'observed', valid: true },
        activeDescendant: popupRole === 'listbox' && !externalOwnership
          ? checkActive(el, popup, 'combobox-active-descendant')
          : { status: 'unverified', reason: 'other-popup-or-external-ownership' } };
    });
    return { schemaVersion: 1, findings, observations, coverage: {
      widgets: widgets.length, sampledWidgets: observations.length, widgetLimit, optionLimit,
      elementLimit, visitedElements: elements.length, scanTruncated, widgetSampleTruncated: widgets.length > widgetLimit,
      passive: true, keyboardOperationVerified: false, selectionCommitted: false,
      applicationResetVerified: false, accessibilityTreeVerified: false,
      scope: 'bounded-explicit-main-document-light-dom',
    } };
  });
  return { ...snapshot, url: safeAuditUrl(page.url()) };
}
