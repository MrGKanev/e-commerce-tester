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
    if (scenario.unknown) expect(sorting.observations[0]).toMatchObject({ status: 'unverified' });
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
  await load(page, table('<th id="private-header-id" aria-sort="private-value">Header</th>'));
  const report = await inspectModernWeb(page);
  await attachModernWeb(report, info);
  expect(report.findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ rule: 'table-sort-state', severity: 'warning' }),
  ]));
  expect(report.dataWidgets.observations.tables[0].sorting.behaviorVerified).toBe(false);
  const attachment = info.attachments.find(item => item.name === 'modern-web.json');
  expect(attachment?.body?.toString()).toContain('table-sort-state');
  expect(attachment?.body?.toString()).not.toContain('private-value');
});
