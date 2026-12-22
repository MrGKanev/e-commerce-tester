import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { inspectDataWidgets } from '../tests/modern-web-data-widgets';
import { inspectModernWeb, attachModernWeb } from '../tests/modern-web';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';

const table = (headers: string, attributes = '') =>
  `<table ${attributes}><caption>private-caption</caption><thead><tr>${headers}</tr></thead><tbody><tr><td>private-cell</td></tr></tbody></table>`;

async function load(page: Page, body: string) {
  let requests = 0;
  await page.context().route('**/*', route => {
    requests++;
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><title>Sort semantics</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>
      <main><h1>Sort semantics</h1><button id="prior" type="button">Before</button>${body}</main>
      <script>window.sortActions=0;for(const type of ['click','keydown','input','change'])document.addEventListener(type,()=>window.sortActions++,true);</script></body></html>` });
  });
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await guard.freeze();
  await page.locator('#prior').focus();
  return { guard, requests: () => requests };
}

const scenarios: Array<{ name: string; body: string; rules: string[]; active?: number; unknown?: boolean }> = [
  { name: 'plain table does not require sorting', body: table('<th>Header</th>'), rules: [], active: 0 },
  { name: 'attribute on data cell', body: table('<td aria-sort="ascending">Header</td>'), rules: ['table-sort-header'], active: 0 },
  { name: 'explicit cell role suppresses native header', body: table('<th role="cell" aria-sort="ascending">Header</th>'), rules: ['table-sort-header'], active: 0 },
  { name: 'presentation role is not a sortable header', body: table('<th role="presentation" aria-sort="ascending">Header</th>'), rules: ['table-sort-header'], active: 0 },
  { name: 'grid cell is not a sortable header', body: table('<td role="gridcell" aria-sort="ascending">Header</td>'), rules: ['table-sort-header'], active: 0 },
  { name: 'empty role retains native header', body: table('<th role="" aria-sort="ascending">Header</th>'), rules: [], active: 1 },
  { name: 'whitespace role retains native header', body: table('<th role="  " aria-sort="ascending">Header</th>'), rules: [], active: 1 },
  { name: 'fallback header roles stay unknown', body: table('<th role="columnheader cell" aria-sort="ascending">Header</th>'), rules: [], unknown: true },
  { name: 'non-table root role stays unknown', body: table('<th aria-sort="ascending">Header</th>', 'role="menu"'), rules: [], unknown: true },
  { name: 'two active headers require review', body: table('<th aria-sort="ascending">One</th><th aria-sort="descending">Two</th>'), rules: ['table-sort-multiple'], active: 2 },
  { name: 'other is also an active ordering', body: table('<th aria-sort="other">One</th><th aria-sort="descending">Two</th>'), rules: ['table-sort-multiple'], active: 2 },
  { name: 'none is not an active ordering', body: table('<th aria-sort="ascending">One</th><th aria-sort="none">Two</th>'), rules: [], active: 1 },
  { name: 'two none states are accepted', body: table('<th aria-sort="none">One</th><th aria-sort="none">Two</th>'), rules: [], active: 0 },
  { name: 'hidden header is excluded', body: table('<th aria-sort="ascending">One</th><th aria-sort="descending" hidden>Two</th>'), rules: [], active: 1 },
  { name: 'ARIA hidden header is excluded', body: table('<th aria-sort="ascending">One</th><th aria-sort="descending" aria-hidden="true">Two</th>'), rules: [], active: 1 },
];
for (const state of ['ascending', 'descending', 'other', 'none'])
  scenarios.push({ name: `recognized ${state} state`, body: table(`<th aria-sort="${state}">Header</th>`), rules: [], active: state === 'none' ? 0 : 1 });
for (const state of ['', 'up', 'mixed', 'private-sort-value'])
  scenarios.push({ name: `unrecognized state ${state || 'empty'}`, body: table(`<th id="private-header-id" aria-sort="${state}">Header</th>`), rules: ['table-sort-state'], active: 0 });
for (const role of ['columnheader', 'rowheader'])
  for (const tag of ['th', 'td'])
    scenarios.push({ name: `${tag} with explicit ${role}`, body: table(`<${tag} role="${role}" aria-sort="ascending">Header</${tag}>`), rules: [], active: 1 });
for (const role of ['table', 'grid', 'treegrid'])
  scenarios.push({ name: `native table with ${role} role`, body: table('<th aria-sort="ascending">Header</th>', `role="${role}"`), rules: [], active: 1 });

for (const scenario of scenarios) {
  test(`passive table sorting: ${scenario.name}`, async ({ page }) => {
    const isolation = await load(page, scenario.body);
    const before = await page.locator('body').innerHTML();
    const report = await inspectDataWidgets(page);
    const findings = report.findings.filter(item => item.rule.startsWith('table-sort-'));
    expect(findings.map(item => item.rule).sort()).toEqual([...scenario.rules].sort());
    const sorting = report.observations.tables[0].sorting;
    expect(sorting).toMatchObject({ behaviorVerified: false, comparatorVerified: false,
      accessibilityTreeVerified: false, cellsTruncated: false });
    if (scenario.active !== undefined) expect(sorting.activeSortHeaders).toBe(scenario.active);
    if (scenario.unknown) expect(sorting.observations[0]).toMatchObject({ status: 'unverified', reason: 'effective-role-unverified' });
    expect(findings.every(item => item.severity === 'warning' && item.guide === 'sortable-table')).toBe(true);
    expect(JSON.stringify({ sorting, findings })).not.toMatch(/private-/);
    expect(await page.locator('body').innerHTML()).toBe(before);
    await expect(page.locator('#prior')).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { sortActions: number }).sortActions)).toBe(0);
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
  });
}

test('passive table sorting: separate tables each own an active header', async ({ page }) => {
  await load(page, table('<th aria-sort="ascending">One</th>') + table('<th aria-sort="descending">Two</th>'));
  const report = await inspectDataWidgets(page);
  expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
  expect(report.observations.tables.map(item => item.sorting.activeSortHeaders)).toEqual([1, 1]);
});

test('passive table sorting: nested tables are not counted as outer sort headers', async ({ page }) => {
  await load(page, `<table><caption>Outer</caption><tr><th aria-sort="ascending">Outer header</th></tr><tr><td>${table('<th aria-sort="descending">Inner header</th>')}</td></tr></table>`);
  const report = await inspectDataWidgets(page);
  expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
  expect(report.observations.tables.map(item => item.sorting.activeSortHeaders)).toEqual([1, 1]);
});

test('passive table sorting: cells beyond the shared sample cap stay uninspected', async ({ page }) => {
  await load(page, table('<th>First</th>') + `<table><tr>${'<th>Filler</th>'.repeat(200)}<th aria-sort="private-late-value">Outside sample</th></tr></table>`);
  const report = await inspectDataWidgets(page);
  expect(report.observations.tables[1].sorting).toMatchObject({ cellsTruncated: true, activeSortHeaders: 0, observations: [] });
  expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
});

test('passive table sorting: oversized sort state stays unknown without exporting its value', async ({ page }) => {
  await load(page, table(`<th aria-sort="${'private-'.repeat(1200)}">Header</th>`));
  const report = await inspectDataWidgets(page);
  expect(report.observations.tables[0].sorting.observations[0]).toMatchObject({
    status: 'unverified', reason: 'sort-attribute-limit',
  });
  expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
  expect(JSON.stringify(report.observations.tables[0].sorting)).not.toContain('private-');
});

for (const attribute of ['hidden', 'inert', 'aria-hidden="true"'])
  test(`passive table sorting: ${attribute} table contributes no sort claims`, async ({ page }) => {
    await load(page, `<div ${attribute}>${table('<th aria-sort="private-value">Hidden</th>')}</div>`);
    const report = await inspectDataWidgets(page);
    expect(report.observations.tables).toEqual([]);
    expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
  });

test('table sort advisory is attached through the shared passive entry', async ({ page }, info) => {
  await load(page, table('<th id="private-header-id" aria-sort="private-value"><button aria-sort="private-button-value">Header</button></th>'));
  const report = await inspectModernWeb(page);
  await attachModernWeb(report, info);
  expect(report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ rule: 'table-sort-state', severity: 'warning' }),
    expect.objectContaining({ rule: 'table-sort-header', severity: 'warning', evidence: expect.objectContaining({ nativeButton: true }) }),
  ]));
  expect(report.dataWidgets.observations.tables[0].sorting.behaviorVerified).toBe(false);
  const attachment = info.attachments.find(item => item.name === 'modern-web.json');
  expect(attachment?.body?.toString()).toContain('table-sort-state');
  expect(attachment?.body?.toString()).toContain('table-sort-header');
  expect(attachment?.body?.toString()).not.toContain('private-button-value');
  expect(attachment?.body?.toString()).not.toContain('private-value');
});

for (const length of [8192, 8193]) {
  test(`passive table sorting: exact attribute boundary ${length}`, async ({ page }) => {
    await load(page, table(`<th aria-sort="${'private-'.padEnd(length, 'x')}">Header</th>`));
    const report = await inspectDataWidgets(page);
    expect(report.coverage.headerAttributeLimit).toBe(8192);
    const sorting = report.observations.tables[0].sorting;
    const findings = report.findings.filter(item => item.rule.startsWith('table-sort-'));
    if (length === 8192) {
      expect(sorting.observations[0]).toMatchObject({ status: 'observed', header: true, state: null, active: false });
      expect(findings.map(item => item.rule)).toEqual(['table-sort-state']);
    } else {
      expect(sorting.observations[0]).toMatchObject({ status: 'unverified', reason: 'sort-attribute-limit' });
      expect(findings).toEqual([]);
    }
    expect(sorting.activeSortHeaders).toBe(0);
    expect(JSON.stringify({ sorting, findings })).not.toContain('private-');
  });
}

for (const count of [200, 201]) {
  test(`passive table sorting: defect in terminal cell ${count}`, async ({ page }) => {
    const isolation = await load(page, `<table><caption>Owned boundary</caption><tr>${'<th>Filler</th>'.repeat(count - 1)}<td aria-sort="ascending">private-terminal-cell</td></tr></table>`);
    const before = await page.locator('body').innerHTML();
    const report = await inspectDataWidgets(page);
    const observed = report.observations.tables[0];
    expect(observed).toMatchObject({ sampledCells: 200, cellsTruncated: count > 200 });
    expect(observed.sorting.observations).toHaveLength(count === 200 ? 1 : 0);
    expect(report.findings.filter(item => item.rule.startsWith('table-sort-')).map(item => item.rule))
      .toEqual(count === 200 ? ['table-sort-header'] : []);
    expect(await page.locator('body').innerHTML()).toBe(before);
    await expect(page.locator('#prior')).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { sortActions: number }).sortActions)).toBe(0);
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(observed.sorting)).not.toContain('private-');
  });

  test(`passive table sorting: multiple-header evidence declares inventory completeness for ${count} cells`, async ({ page }) => {
    await load(page, `<table><caption>Owned cardinality</caption><tr><th aria-sort="ascending">One</th><th aria-sort="descending">Two</th>${'<th>Filler</th>'.repeat(count - 2)}</tr></table>`);
    const report = await inspectDataWidgets(page);
    expect(report.observations.tables[0].sorting).toMatchObject({ activeSortHeaders: 2, cellsTruncated: count > 200,
      behaviorVerified: false, comparatorVerified: false, accessibilityTreeVerified: false });
    const findings = report.findings.filter(item => item.rule.startsWith('table-sort-'));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: 'table-sort-multiple', severity: 'warning', guide: 'sortable-table',
      evidence: { activeSortHeaders: 2, sampledCells: 200, fullCellInventory: count === 200, compoundSortIntentUnverified: true } });
  });
}

for (const count of [20, 21]) {
  test(`passive table sorting: exact table boundary ${count}`, async ({ page }) => {
    const body = table('<th>Plain</th>').repeat(19) + table('<th aria-sort="private-invalid-state">Boundary</th>') +
      (count === 21 ? table('<td aria-sort="ascending">Outside sample</td>') : '');
    const isolation = await load(page, body);
    const report = await inspectDataWidgets(page);
    expect(report.coverage).toMatchObject({ tables: count, tableLimit: 20, tableSampleTruncated: count > 20 });
    expect(report.observations.tables).toHaveLength(20);
    expect(report.observations.tables[19].sorting.observations[0]).toMatchObject({ status: 'observed', state: null });
    expect(report.findings.filter(item => item.rule.startsWith('table-sort-')).map(item => item.rule)).toEqual(['table-sort-state']);
    expect(isolation.requests()).toBe(1);
    expect(JSON.stringify(report.observations.tables.map(item => item.sorting))).not.toContain('private-');
  });
}

test('passive table sorting: hidden cells consume the bounded inventory without resampling later visible cells', async ({ page }) => {
  await load(page, `<table><tr>${'<th hidden>Hidden</th>'.repeat(200)}<th aria-sort="private-outside-sample">Visible</th></tr></table>`);
  const report = await inspectDataWidgets(page);
  expect(report.observations.tables[0]).toMatchObject({ sampledCells: 200, renderedSampledCells: 0,
    sorting: { observations: [], cellsTruncated: true, activeSortHeaders: 0 } });
  expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
});

for (const scenario of [
  { name: 'fallback table roles with an invalid state', body: table('<th aria-sort="private-invalid">Header</th>', 'role="table grid"') },
  { name: 'unrelated root role with an invalid state', body: table('<td aria-sort="private-invalid">Data</td>', 'role="menu"') },
  { name: 'tab-separated header roles with an invalid state', body: table('<th role="columnheader&#9;cell" aria-sort="private-invalid">Header</th>') },
  { name: 'newline-separated header roles with an invalid state', body: table('<th role="columnheader&#10;cell" aria-sort="private-invalid">Header</th>') },
]) {
  test(`passive table sorting: ${scenario.name} withholds inferred defects`, async ({ page }) => {
    await load(page, scenario.body);
    const report = await inspectDataWidgets(page);
    const sorting = report.observations.tables[0].sorting;
    expect(sorting.observations).toEqual([
      expect.objectContaining({ status: 'unverified', reason: 'effective-role-unverified' }),
    ]);
    expect(sorting.observations[0]).not.toHaveProperty('state');
    expect(sorting.activeSortHeaders).toBe(0);
    expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
    expect(JSON.stringify(sorting)).not.toContain('private-');
  });
}

for (const scenario of [
  { name: 'padded explicit root and header roles', body: table('<th role="  columnheader  " aria-sort="ascending">Header</th>', 'role="  grid  "') },
  { name: 'empty root role keeps the native table contract', body: table('<th aria-sort="ascending">Header</th>', 'role=""') },
]) {
  test(`passive table sorting: ${scenario.name}`, async ({ page }) => {
    await load(page, scenario.body);
    const report = await inspectDataWidgets(page);
    expect(report.observations.tables[0].sorting.observations[0]).toMatchObject({ status: 'observed', header: true, state: 'ascending', active: true });
    expect(report.observations.tables[0].sorting.activeSortHeaders).toBe(1);
    expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
  });
}

test('passive table sorting: inert active header is outside the rendered sort sample', async ({ page }) => {
  await load(page, table('<th aria-sort="ascending">Active</th><th inert aria-sort="descending">Inert</th>'));
  const report = await inspectDataWidgets(page);
  expect(report.observations.tables[0].sorting).toMatchObject({ activeSortHeaders: 1, observations: [
    { status: 'observed', header: true, state: 'ascending', active: true },
  ] });
  expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
});

test('passive table sorting: independent state/header/cardinality advisories all survive', async ({ page }) => {
  await load(page, table('<th aria-sort="ascending">One</th><th aria-sort="descending">Two</th><td aria-sort="private-invalid">Data</td>'));
  const report = await inspectDataWidgets(page);
  expect(report.observations.tables[0].sorting.activeSortHeaders).toBe(2);
  const findings = report.findings.filter(item => item.rule.startsWith('table-sort-'));
  expect(findings.map(item => item.rule).sort()).toEqual(['table-sort-header', 'table-sort-multiple', 'table-sort-state']);
  expect(findings.every(item => item.severity === 'warning' && item.guide === 'sortable-table')).toBe(true);
  expect(JSON.stringify(findings)).not.toContain('private-');
});

for (const scenario of [
  { name: 'non-native ARIA table', body: '<div role="table"><div role="row"><div role="columnheader" aria-sort="private-invalid">Header</div></div></div>' },
  { name: 'presentation table', body: table('<th aria-sort="private-invalid">Header</th>', 'role="presentation"') },
  { name: 'none-role table', body: table('<th aria-sort="private-invalid">Header</th>', 'role="none"') },
]) {
  test(`passive table sorting: ${scenario.name} produces no out-of-scope sort verdict`, async ({ page }) => {
    await load(page, scenario.body);
    const report = await inspectDataWidgets(page);
    expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
    expect(report.observations.tables).toEqual([]);
  });
}

test('passive table sorting: direct native button with sort state is reported without activation or private evidence', async ({ page }) => {
  const isolation = await load(page, table('<th><button id="private-button" type="button" aria-sort="private-value">private-label</button></th>'));
  const before = await page.locator('body').innerHTML();
  const report = await inspectDataWidgets(page);
  const findings = report.findings.filter(item => item.rule === 'table-sort-header');
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ severity: 'warning', evidence: { nativeButton: true, directHeaderChild: true } });
  expect(report.observations.tables[0].sorting).toMatchObject({ misplacedSortButtons: 1, activeSortHeaders: 0 });
  expect(JSON.stringify(findings)).not.toContain('private-');
  expect(await page.locator('body').innerHTML()).toBe(before);
  await expect(page.locator('#prior')).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { sortActions: number }).sortActions)).toBe(0);
  expect(isolation.requests()).toBe(1);
});

test('passive table sorting: valid header state and ambiguous or hidden buttons do not create button warnings', async ({ page }) => {
  await load(page, table('<th aria-sort="ascending"><button type="button">Sort</button><button role="columnheader" aria-sort="descending">Other</button><button hidden aria-sort="ascending">Hidden</button></th>'));
  const report = await inspectDataWidgets(page);
  expect(report.findings.filter(item => item.rule === 'table-sort-header')).toEqual([]);
  expect(report.observations.tables[0].sorting).toMatchObject({ misplacedSortButtons: 0, activeSortHeaders: 1 });
});

test('passive table sorting: direct-child budget reports truncation without inspecting later buttons', async ({ page }) => {
  await load(page, table(`<th>${'<span></span>'.repeat(200)}<button aria-sort="ascending">Late</button></th>`));
  const report = await inspectDataWidgets(page);
  expect(report.observations.tables[0].sorting).toMatchObject({ misplacedSortButtons: 0,
    sortButtonChildrenSampled: 200, sortButtonChildrenTruncated: true });
  expect(report.findings.filter(item => item.rule === 'table-sort-header')).toEqual([]);
});
