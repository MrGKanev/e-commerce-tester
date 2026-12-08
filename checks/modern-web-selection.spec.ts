import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { inspectSelectionSemantics } from '../tests/modern-web-selection';
import { inspectModernWeb, attachModernWeb } from '../tests/modern-web';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';

const options = '<div id="one" role="option" aria-selected="true">private-option-one</div><div id="two" role="option" aria-selected="false">private-option-two</div>';
const listbox = (attributes = '', content = options) =>
  `<div id="list" role="listbox" aria-label="private-list-label" ${attributes}>${content}</div>`;
const combo = (attributes = '', popup = listbox()) =>
  `<label for="combo">Search</label><input id="combo" role="combobox" value="private-query" ${attributes}>${popup}`;

async function load(page: Page, body: string) {
  let requests = 0;
  await page.context().route('**/*', route => {
    requests++;
    if (route.request().url() !== 'http://fixture.test/' || route.request().method() !== 'GET')
      return route.abort('blockedbyclient');
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <html lang="en"><head><title>Selection semantics</title><meta name="viewport" content="width=device-width,initial-scale=1"></head>
      <body><main><h1>Selection semantics</h1><button id="prior" type="button">Before</button>${body}</main>
      <script>window.selectionEvents=[];for(const type of ['focusin','click','keydown','input','change','submit'])
      document.addEventListener(type,()=>window.selectionEvents.push(type),true);</script></body></html>` });
  });
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await guard.freeze();
  await page.locator('#prior').focus();
  return { guard, requests: () => requests };
}

async function retainedState(page: Page) {
  return page.evaluate(() => ({
    body: document.body.innerHTML,
    focus: document.activeElement?.id,
    events: [...(window as unknown as { selectionEvents: string[] }).selectionEvents],
    x: scrollX, y: scrollY,
  }));
}

const cases: Array<{ name: string; body: string; rules: string[]; reason?: string; activeReason?: string; samples?: number }> = [
  { name: 'absent optional controls', body: '<p>No listbox</p>', rules: [], samples: 0 },
  { name: 'single selected option', body: listbox(), rules: [] },
  { name: 'explicit false multiselect', body: listbox('aria-multiselectable="false"'), rules: [] },
  { name: 'selection is optional', body: listbox('', options.replace('"true"', '"false"')), rules: [] },
  { name: 'two selections in single-select', body: listbox('', options.replace('"false"', '"true"')), rules: ['listbox-single-selection'] },
  { name: 'declared multi-select', body: listbox('aria-multiselectable="true"', options.replace('"false"', '"true"')), rules: [] },
  { name: 'invalid selection mode stays unknown', body: listbox('aria-multiselectable="sometimes"'), rules: [], reason: 'selection-mode' },
  { name: 'grouped options', body: listbox('', `<div role="group" aria-label="Group">${options}</div>`), rules: [] },
  { name: 'hidden selected option is outside rendered sample', body: listbox('', options + '<div role="option" hidden aria-selected="true">Hidden</div>'), rules: [] },
  { name: 'checked state is not selected state', body: listbox('', options + '<div role="option" aria-checked="true">Checked</div>'), rules: [] },
  { name: 'active and selected may differ', body: listbox('tabindex="0" aria-activedescendant="two"'), rules: [] },
  { name: 'missing active option', body: listbox('aria-activedescendant="private-missing"'), rules: ['listbox-active-descendant'] },
  { name: 'outside option cannot be active', body: listbox('aria-activedescendant="external"') + '<div id="external" role="option">External</div>', rules: ['listbox-active-descendant'] },
  { name: 'wrong active role', body: listbox('aria-activedescendant="label"', options + '<p id="label">Not an option</p>'), rules: ['listbox-active-descendant'] },
  { name: 'duplicate active IDs stay unknown', body: listbox('aria-activedescendant="one"') + '<p id="one">Duplicate</p>', rules: [] },
  { name: 'external ownership stays unknown', body: listbox('aria-owns="external"') + '<div id="external" role="option">External</div>', rules: [], reason: 'external-ownership' },
  { name: 'group external ownership stays unknown', body: listbox('', '<div role="group" aria-owns="external">Group</div>'), rules: [], reason: 'external-ownership' },
  { name: 'custom element internals stay unknown', body: '<custom-list role="listbox">Custom content</custom-list>', rules: [], reason: 'custom-element-semantics' },
  { name: 'custom option internals stay unknown', body: listbox('', '<custom-option role="option">Custom option</custom-option>'), rules: [], reason: 'custom-element-semantics' },
  { name: 'native listbox stays native', body: '<select role="listbox" size="2" aria-label="Native"><option>First</option><option>Second</option></select>', rules: [], reason: 'native-select-contract' },
  { name: 'hidden widget excluded', body: `<div hidden>${listbox('aria-activedescendant="missing"')}</div>`, rules: [], samples: 0 },
  { name: 'inert widget excluded', body: `<div inert>${listbox('aria-activedescendant="missing"')}</div>`, rules: [], samples: 0 },
  { name: 'ARIA hidden widget excluded', body: `<div aria-hidden="true">${listbox()}</div>`, rules: [], samples: 0 },
  { name: 'option inventory cap', body: listbox('', '<div role="option" aria-selected="true">Option</div>'.repeat(101)), rules: [], reason: 'option-limit' },
  { name: 'collapsed combo need not reference an unrendered popup', body: combo('aria-expanded="false"', ''), rules: [] },
  { name: 'missing combo expanded state', body: combo('', ''), rules: ['combobox-expanded-state'] },
  { name: 'malformed combo expanded state', body: combo('aria-expanded="mixed"', ''), rules: ['combobox-expanded-state'] },
  { name: 'expanded combo missing controls', body: combo('aria-expanded="true"'), rules: ['combobox-popup-reference'] },
  { name: 'expanded combo missing popup', body: combo('aria-expanded="true" aria-controls="private-missing"', ''), rules: ['combobox-popup-reference'] },
  { name: 'expanded combo references an ordinary region', body: combo('aria-expanded="true" aria-controls="popup"', '<div id="popup">Not a popup role</div>'), rules: ['combobox-popup-reference'] },
  { name: 'combo listbox active option', body: combo('aria-expanded="true" aria-controls="list" aria-activedescendant="two"'), rules: [] },
  { name: 'combo missing active option', body: combo('aria-expanded="true" aria-controls="list" aria-activedescendant="private-missing"'), rules: ['combobox-active-descendant'] },
  { name: 'combo active option outside popup', body: combo('aria-expanded="true" aria-controls="list" aria-activedescendant="external"') + '<div id="external" role="option">Outside</div>', rules: ['combobox-active-descendant'] },
  { name: 'multiple controlled regions stay unknown', body: combo('aria-expanded="true" aria-controls="list other"') + '<div id="other">Help</div>', rules: [], reason: 'multiple-controlled-regions' },
  { name: 'duplicate popup ID stays unknown', body: combo('aria-expanded="true" aria-controls="list"') + '<div id="list">Duplicate</div>', rules: [], reason: 'duplicate-target-id' },
  { name: 'native dialog popup stays unknown', body: combo('aria-expanded="true" aria-controls="popup"', '<dialog id="popup">Native dialog</dialog>'), rules: [], reason: 'implicit-or-custom-popup-semantics' },
  { name: 'fallback popup roles stay unknown', body: combo('aria-expanded="true" aria-controls="popup"', '<div id="popup" role="listbox region">Fallback</div>'), rules: [], reason: 'fallback-popup-roles' },
  { name: 'oversized controls reference stays unknown', body: combo(`aria-expanded="true" aria-controls="${'x'.repeat(1025)}"`, ''), rules: [], reason: 'reference-limit' },
  { name: 'empty expanded state', body: combo('aria-expanded=""', ''), rules: ['combobox-expanded-state'] },
  { name: 'menu is not a combobox popup', body: combo('aria-expanded="true" aria-controls="popup"', '<div id="popup" role="menu">Menu</div>'), rules: ['combobox-popup-reference'] },
  { name: 'custom popup semantics stay unknown', body: combo('aria-expanded="true" aria-controls="popup"', '<custom-popup id="popup">Popup</custom-popup>'), rules: [], reason: 'implicit-or-custom-popup-semantics' },
  { name: 'ASCII controls whitespace is tokenized', body: combo('aria-expanded="true" aria-controls="  list&#9; "'), rules: [] },
  { name: 'ASCII active reference whitespace is tokenized', body: listbox('aria-activedescendant="  one&#9; "'), rules: [] },
  { name: 'fallback option role is not called missing', body: listbox('aria-activedescendant="one"', options.replace('role="option"', 'role="option presentation"')), rules: [], activeReason: 'implicit-or-fallback-option-semantics' },
  { name: 'multi-token active reference is not guessed', body: listbox('aria-activedescendant="one two"'), rules: [], activeReason: 'active-reference-syntax' },
  { name: 'oversized active reference stays unknown', body: listbox(`aria-activedescendant="${'x'.repeat(1025)}"`), rules: [], activeReason: 'reference-limit' },
  { name: 'collapsed combo stale reference is not exercised', body: combo('aria-expanded="false" aria-controls="private-missing" aria-activedescendant="private-stale"', ''), rules: [] },
];

for (const popupRole of ['tree', 'grid', 'dialog'])
  cases.push({ name: `valid ${popupRole} popup has a separate active-descendant contract`,
    body: combo('aria-expanded="true" aria-controls="popup" aria-activedescendant="private-unknown"',
      `<div id="popup" role="${popupRole}">Popup</div>`), rules: [], activeReason: 'other-popup-or-external-ownership' });

for (const scenario of cases) {
  test(`passive selection: ${scenario.name}`, async ({ page }) => {
    const isolation = await load(page, scenario.body);
    const before = await retainedState(page);
    const report = await inspectSelectionSemantics(page);
    expect(report.findings.map(item => item.rule).sort()).toEqual([...scenario.rules].sort());
    expect(report.findings.every(item => item.severity === 'warning' && item.guide === 'select-menu-interaction')).toBe(true);
    expect(report.coverage).toMatchObject({ passive: true, keyboardOperationVerified: false,
      selectionCommitted: false, accessibilityTreeVerified: false, scanTruncated: false });
    if (scenario.reason) expect(report.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'unverified', reason: scenario.reason }),
    ]));
    if (scenario.samples !== undefined) expect(report.observations).toHaveLength(scenario.samples);
    if (scenario.activeReason) expect(report.observations[0]).toMatchObject({
      activeDescendant: { status: 'unverified', reason: scenario.activeReason },
    });
    expect(await retainedState(page)).toEqual(before);
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toMatch(/private-|Group|Not an option/);
  });
}

for (const count of [100, 101]) {
  test(`passive selection: exact option boundary ${count}`, async ({ page }) => {
    const isolation = await load(page, listbox('', '<div role="option" aria-selected="true">Option</div>'.repeat(count)));
    const before = await retainedState(page);
    const report = await inspectSelectionSemantics(page);
    expect(report.coverage).toMatchObject({ optionLimit: 100, scanTruncated: false });
    if (count === 100) {
      expect(report.observations[0]).toMatchObject({ status: 'observed', options: 100, selectedOptions: 100 });
      expect(report.findings.map(item => item.rule)).toEqual(['listbox-single-selection']);
    } else {
      expect(report.observations[0]).toMatchObject({ status: 'unverified', reason: 'option-limit' });
      expect(report.findings).toEqual([]);
    }
    expect(await retainedState(page)).toEqual(before);
    expect(isolation.requests()).toBe(1);
  });
}

for (const count of [20, 21]) {
  test(`passive selection: exact widget boundary ${count}`, async ({ page }) => {
    await load(page, '<div role="combobox" aria-expanded="false">Control</div>'.repeat(19) +
      '<div role="combobox">Missing state</div>' +
      (count === 21 ? '<div role="combobox" aria-expanded="true">Outside sample</div>' : ''));
    const report = await inspectSelectionSemantics(page);
    expect(report.coverage).toMatchObject({ widgets: count, sampledWidgets: 20, widgetSampleTruncated: count > 20 });
    expect(report.findings.map(item => item.rule)).toEqual(['combobox-expanded-state']);
    expect(report.observations[19]).toMatchObject({ status: 'observed', popup: { status: 'not-expanded' } });
  });
}

for (const count of [2000, 2001]) {
  test(`passive selection: exact document boundary ${count}`, async ({ page }) => {
    await load(page, combo('aria-expanded="true" aria-controls="private-missing"', ''));
    await page.evaluate(count => {
      const current = document.querySelectorAll('*').length;
      if (current > count) throw new Error('Boundary fixture exceeds requested element count');
      for (let index = current; index < count; index++) document.body.append(document.createElement('span'));
    }, count);
    expect(await page.locator('*').count()).toBe(count);
    const before = await retainedState(page);
    const report = await inspectSelectionSemantics(page);
    expect(report.coverage).toMatchObject({ elementLimit: 2000, visitedElements: 2000, scanTruncated: count > 2000 });
    if (count === 2000) {
      expect(report.observations[0]).toMatchObject({ status: 'observed', popup: { status: 'observed', valid: false } });
      expect(report.findings.map(item => item.rule)).toEqual(['combobox-popup-reference']);
    } else {
      expect(report.observations[0]).toMatchObject({ status: 'unverified', reason: 'document-scan-limit' });
      expect(report.findings).toEqual([]);
    }
    expect(await retainedState(page)).toEqual(before);
  });
}

for (const owner of ['popup', 'group']) {
  test(`passive selection: external option ownership on ${owner} withholds active validation`, async ({ page }) => {
    const popup = listbox(owner === 'popup' ? 'aria-owns="external"' : '',
      owner === 'group' ? '<div role="group" aria-owns="external">Group</div>' : options);
    await load(page, combo('aria-expanded="true" aria-controls="list" aria-activedescendant="private-missing"', popup) +
      '<div id="external" role="option">External option</div>');
    const report = await inspectSelectionSemantics(page);
    expect(report.observations[0]).toMatchObject({ status: 'observed', popup: { status: 'observed', valid: true },
      activeDescendant: { status: 'unverified', reason: 'other-popup-or-external-ownership' } });
    expect(report.findings).toEqual([]);
    expect(JSON.stringify(report)).not.toMatch(/private-missing|External option|aria-owns/);
  });
}

test('passive selection: nested listboxes retain independent option ownership', async ({ page }) => {
  await load(page, listbox('', options + '<div role="listbox" aria-label="Nested" aria-multiselectable="true"><div role="option" aria-selected="true">Nested one</div><div role="option" aria-selected="true">Nested two</div></div>'));
  const report = await inspectSelectionSemantics(page);
  expect(report.findings).toEqual([]);
  expect(report.observations).toEqual([
    expect.objectContaining({ selectedOptions: 1, options: 2 }),
    expect.objectContaining({ selectedOptions: 2, options: 2, multiselectable: true }),
  ]);
});

test('passive selection: incomplete document scan withholds inferred reference errors', async ({ page }) => {
  await load(page, combo('aria-expanded="true" aria-controls="list" aria-activedescendant="one"', '') + '<span>Filler</span>'.repeat(2001) + listbox());
  const report = await inspectSelectionSemantics(page);
  expect(report.coverage.scanTruncated).toBe(true);
  expect(report.findings).toEqual([]);
  expect(report.observations[0]).toMatchObject({ status: 'unverified', reason: 'document-scan-limit' });
});

test('passive selection: widget cap is explicit and does not activate excess widgets', async ({ page }) => {
  await load(page, '<div role="combobox" aria-expanded="false" tabindex="0">Control</div>'.repeat(21));
  const report = await inspectSelectionSemantics(page);
  expect(report.coverage).toMatchObject({ widgets: 21, sampledWidgets: 20, widgetSampleTruncated: true });
  expect(report.findings).toEqual([]);
});

test('passive selection: NBSP inside an ID is not a token separator', async ({ page }) => {
  await load(page, combo('aria-expanded="true" aria-controls="popup&#160;list"', listbox().replace('id="list"', 'id="popup&#160;list"')));
  expect((await inspectSelectionSemantics(page)).findings).toEqual([]);
});

test('passive selection: duplicate active target is explicitly unverified', async ({ page }) => {
  await load(page, listbox('aria-activedescendant="one"') + '<div id="one">Duplicate</div>');
  const report = await inspectSelectionSemantics(page);
  expect(report.observations[0]).toMatchObject({
    activeDescendant: { status: 'unverified', reason: 'duplicate-target-id' },
  });
  expect(report.findings).toEqual([]);
});

test('passive selection: supported control element reflection is not a missing ID reference', async ({ page }) => {
  await load(page, combo('aria-expanded="true"'));
  const supported = await page.locator('#combo').evaluate(el => {
    if (!('ariaControlsElements' in el)) return false;
    (el as Element & { ariaControlsElements: Element[] }).ariaControlsElements = [document.getElementById('list')!];
    return true;
  });
  const report = await inspectSelectionSemantics(page);
  if (supported) {
    expect(report.findings).toEqual([]);
    expect(report.observations[0]).toMatchObject({ status: 'unverified', reason: 'element-reflection' });
  } else {
    expect(report.findings.map(item => item.rule)).toEqual(['combobox-popup-reference']);
  }
});

test('passive selection: supported active element reflection stays outside ID-only verification', async ({ page }) => {
  await load(page, listbox());
  const supported = await page.locator('#list').evaluate(el => {
    if (!('ariaActiveDescendantElement' in el)) return false;
    (el as Element & { ariaActiveDescendantElement: Element }).ariaActiveDescendantElement = document.getElementById('one')!;
    return true;
  });
  const report = await inspectSelectionSemantics(page);
  expect(report.findings).toEqual([]);
  if (supported) expect(report.observations[0]).toMatchObject({
    activeDescendant: { status: 'unverified', reason: 'element-reflection' },
  });
  else expect(report.observations[0]).toMatchObject({ activeDescendant: { status: 'absent' } });
});

test('selection advisories reach the shared passive report and redacted attachment', async ({ page }, info) => {
  await load(page, combo('aria-expanded="true" aria-controls="private-missing"', ''));
  const report = await inspectModernWeb(page);
  await attachModernWeb(report, info);
  expect(report.selection).toMatchObject({ passive: true, sampledWidgets: 1, selectionCommitted: false });
  expect(report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ rule: 'combobox-popup-reference', severity: 'warning' }),
  ]));
  const attachment = info.attachments.find(item => item.name === 'modern-web.json');
  expect(attachment?.body?.toString()).toContain('combobox-popup-reference');
  expect(attachment?.body?.toString()).not.toContain('private-missing');
  await expect(page.locator('#combo')).toHaveValue('private-query');
  await expect(page.locator('#prior')).toBeFocused();
});
