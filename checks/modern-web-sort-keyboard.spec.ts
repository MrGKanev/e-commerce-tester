// Owned sorting only: native button activation and explicit raw column values, never a live-store sort action.
// Source: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/ui-behaviors/sortable-table.md
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';
import { inspectDataWidgets } from '../tests/modern-web-data-widgets';

type Mode = 'working' | 'lexical-numbers' | 'stale-state' | 'replace-rows' | 'replace-header' | 'inert' | 'request';

async function fixture(page: Page, mode: Mode = 'working') {
  await page.context().route('**/*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <html lang="en"><head><title>Owned sortable table</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main>
    <h1>Sort calibration</h1><table><caption>Owned data</caption><thead><tr>
    <th scope="col" data-type="text"><button id="label" type="button" aria-description="Sortable">Name</button></th>
    <th scope="col" data-type="number"><button id="price" type="button" aria-description="Sortable">Price</button></th>
    <th scope="col" data-type="date"><button id="date" type="button" aria-description="Sortable">Date</button></th>
    <th scope="col">Note</th></tr></thead><tbody>
    <tr data-key="a"><td>Item 10</td><td data-value="10">€10.00</td><td><time datetime="2026-03-01">March</time></td><td><label>Note A<input id="note-a" value="private-default"></label><label><input id="choice-a" type="checkbox">Selected A</label></td></tr>
    <tr data-key="b"><td>Item 2</td><td data-value="2">€2.00</td><td><time datetime="2026-01-01">January</time></td><td>Note B</td></tr>
    <tr data-key="c"><td>Item 2</td><td data-value="-4">−€4.00</td><td><time datetime="2026-02-01">February</time></td><td>Note C</td></tr>
    </tbody></table><p id="status" role="status"></p></main><script>
      const mode=${JSON.stringify(mode)}, table=document.querySelector('table'), body=table.tBodies[0];
      const collator=new Intl.Collator('en',{numeric:true,sensitivity:'base'});window.sortActivations=0;
      for(const button of table.tHead.querySelectorAll('button'))button.addEventListener('click',()=>{
        window.sortActivations++;
        if(mode==='inert')return;
        if(mode==='request'){fetch('/blocked-sort',{method:'POST'}).catch(()=>{});return;}
        const header=button.closest('th'),index=header.cellIndex,type=header.dataset.type;
        const direction=header.getAttribute('aria-sort')==='ascending'?'descending':'ascending';
        if(mode!=='stale-state')for(const cell of table.tHead.rows[0].cells)cell.removeAttribute('aria-sort');
        header.setAttribute('aria-sort',direction);
        const records=[...body.rows].map(row=>{
          const cell=row.cells[index],raw=cell.dataset.value??cell.querySelector('time')?.dateTime??cell.textContent.trim();
          const value=type==='number'&&mode!=='lexical-numbers'?Number(raw):type==='date'?Date.parse(raw):raw;
          return{row,value};
        });
        records.sort((a,b)=>(direction==='ascending'?1:-1)*
          ((type==='text'||mode==='lexical-numbers'&&type==='number')?collator.compare(a.value,b.value):a.value-b.value));
        // The negative number fixture deliberately ignores numeric comparison.
        if(mode==='lexical-numbers'&&type==='number')records.sort((a,b)=>String(a.value).localeCompare(String(b.value)));
        if(mode==='replace-rows')body.innerHTML=records.map(record=>record.row.outerHTML).join('');
        else for(const{row}of records){if(typeof body.moveBefore==='function')body.moveBefore(row,null);else body.append(row);}
        document.getElementById('status').textContent='Sorted '+type+' '+direction;
        if(mode==='replace-header')button.replaceWith(button.cloneNode(true));
      });
    </script></body></html>` })));
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await guard.freeze();
  return guard;
}

async function order(page: Page) {
  return page.locator('tbody > tr').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.key));
}

const columns = [
  { id: 'label', ascending: ['b', 'c', 'a'], descending: ['a', 'b', 'c'] },
  { id: 'price', ascending: ['c', 'b', 'a'], descending: ['a', 'b', 'c'] },
  { id: 'date', ascending: ['b', 'c', 'a'], descending: ['a', 'c', 'b'] },
];

for (const key of ['Enter', 'Space']) {
  for (const column of columns) {
    test(`owned sort: ${key} toggles ${column.id} with stable equal rows`, async ({ page }) => {
      const guard = await fixture(page);
      await page.locator('#' + column.id).focus();
      await page.keyboard.press(key);
      expect(await order(page)).toEqual(column.ascending);
      await expect(page.locator('#' + column.id)).toBeFocused();
      await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort', 'ascending');
      await page.keyboard.press(key);
      expect(await order(page)).toEqual(column.descending);
      await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort', 'descending');
      expect(await page.evaluate(() => (window as unknown as { sortActivations: number }).sortActivations)).toBe(2);
      expect(guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    });
  }
}

test('owned sort: changing columns starts ascending and removes the old sort state', async ({ page }) => {
  await fixture(page);
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.locator('#date').focus();
  await page.keyboard.press('Enter');
  expect(await order(page)).toEqual(['b', 'c', 'a']);
  await expect(page.locator('th[aria-sort]')).toHaveCount(1);
  await expect(page.locator('#date')).toBeFocused();
  await expect(page.locator('#status')).toHaveText('Sorted date ascending');
});

test('owned sort: moving retained rows preserves edited values, checked state and event listeners', async ({ page }) => {
  await fixture(page);
  await page.locator('#note-a').fill('private-edited');
  await page.locator('#choice-a').check();
  const retained = await page.locator('tbody').evaluateHandle(body => ({ rows: [...body.children], events: 0 }));
  await retained.evaluate(state => state.rows[0].addEventListener('fixture-identity', () => state.events++));
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  expect(await retained.evaluate(state => state.rows.every(row => row.isConnected))).toBe(true);
  await page.locator('tr[data-key="a"]').dispatchEvent('fixture-identity');
  expect(await retained.evaluate(state => state.events)).toBe(1);
  await expect(page.locator('#note-a')).toHaveValue('private-edited');
  await expect(page.locator('#choice-a')).toBeChecked();
  await expect(page.locator('#price')).toBeFocused();
  await retained.dispose();
});

test('owned sort: lexical number order is not certified by a correct aria-sort value', async ({ page }) => {
  await fixture(page, 'lexical-numbers');
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  expect(await order(page)).not.toEqual(['c', 'b', 'a']);
  const report = await inspectDataWidgets(page);
  expect(report.findings.filter(item => item.rule.startsWith('table-sort-'))).toEqual([]);
  expect(report.observations.tables[0].sorting.comparatorVerified).toBe(false);
});

test('owned sort: stale state on the previous column receives a passive advisory', async ({ page }) => {
  await fixture(page, 'stale-state');
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  await page.locator('#date').focus();
  await page.keyboard.press('Enter');
  const report = await inspectDataWidgets(page);
  expect(report.findings.filter(item => item.rule === 'table-sort-multiple')).toHaveLength(1);
});

test('owned sort: rebuilding rows loses identity and authored input state', async ({ page }) => {
  await fixture(page, 'replace-rows');
  await page.locator('#note-a').fill('private-edited');
  const retained = await page.locator('tr[data-key="a"]').elementHandle();
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  expect(await retained!.evaluate(row => row.isConnected)).toBe(false);
  await expect(page.locator('#note-a')).toHaveValue('private-default');
  await retained!.dispose();
});

test('owned sort: replacing the header disconnects its retained keyboard target', async ({ page }) => {
  await fixture(page, 'replace-header');
  const retained = await page.locator('#price').elementHandle();
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  expect(await retained!.evaluate(button => button.isConnected)).toBe(false);
  await expect(page.locator('#price')).not.toBeFocused();
  await retained!.dispose();
});

test('owned sort: an inert handler leaves sorting behavior unverified', async ({ page }) => {
  await fixture(page, 'inert');
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  expect(await order(page)).toEqual(['a', 'b', 'c']);
  const report = await inspectDataWidgets(page);
  expect(report.observations.tables[0].sorting.behaviorVerified).toBe(false);
});

test('owned sort: a network dependency is blocked without submitting a sort', async ({ page }) => {
  const guard = await fixture(page, 'request');
  await page.locator('#price').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => guard.counts().blockedRequests).toBe(1);
  expect(await order(page)).toEqual(['a', 'b', 'c']);
});

for (const reducedMotion of ['reduce', 'no-preference'] as const)
  test(`owned sort: static sorting remains usable with motion preference ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await fixture(page);
    await page.locator('#price').focus();
    await page.keyboard.press('Enter');
    expect(await order(page)).toEqual(['c', 'b', 'a']);
    await expect(page.locator('#price')).toBeFocused();
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(reducedMotion === 'reduce');
  });
