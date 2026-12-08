// Owned research: arrows/Tab can commit application state even when all network traffic is frozen.
// Sources: https://www.w3.org/WAI/ARIA/apg/patterns/combobox/
// https://www.w3.org/WAI/ARIA/apg/patterns/listbox/
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/forms/select-menu-interaction.md
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';
import { inspectSelectionSemantics } from '../tests/modern-web-selection';

type Mode = 'manual' | 'tab-commits' | 'focus-commits' | 'inert-arrows' | 'request' | 'focus-redirect' | 'replace-option';

async function fixture(page: Page, mode: Mode = 'manual') {
  await page.context().route('**/*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <html lang="en"><head><title>Owned listbox keyboard contract</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main>
    <h1>Listbox calibration</h1><button id="prior" type="button">Before</button>
    <div id="combo" role="combobox" tabindex="0" aria-label="Choice" aria-controls="popup" aria-haspopup="listbox" aria-expanded="false">Choose</div>
    <div id="popup" role="listbox" aria-label="Choices" hidden>
      <div id="option-0" role="option" aria-selected="true">private-choice-one</div>
      <div id="option-1" role="option" aria-selected="false" aria-disabled="true">private-choice-disabled</div>
      <div id="option-2" role="option" aria-selected="false">private-choice-three</div>
      <div id="option-3" role="option" aria-selected="false">private-choice-four</div>
    </div><input id="value" type="hidden" value="0"><button id="after" type="button">After</button>
    </main><script>
      const mode=${JSON.stringify(mode)}, combo=document.getElementById('combo'), popup=document.getElementById('popup');
      const value=document.getElementById('value'); let active=0, selected=0; window.listboxCommits=0;
      const options=()=>[...popup.children];
      const sync=()=>{combo.setAttribute('aria-activedescendant','option-'+active);options().forEach((option,index)=>option.setAttribute('aria-selected',String(index===selected)));};
      const commit=()=>{selected=active;value.value=String(selected);window.listboxCommits++;value.dispatchEvent(new Event('change',{bubbles:true}));sync();};
      const close=()=>{popup.hidden=true;combo.setAttribute('aria-expanded','false');active=selected;combo.removeAttribute('aria-activedescendant');};
      combo.addEventListener('keydown',event=>{
        if(popup.hidden){
          if(!['Enter',' ','ArrowDown','ArrowUp'].includes(event.key))return;
          event.preventDefault();popup.hidden=false;combo.setAttribute('aria-expanded','true');active=selected;sync();return;
        }
        if(event.key==='Escape'){event.preventDefault();close();return;}
        if(event.key==='Tab'){if(mode==='tab-commits')commit();close();return;}
        if(event.key==='Enter'||event.key===' '){event.preventDefault();commit();close();return;}
        if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
        event.preventDefault();
        if(mode==='inert-arrows')return;
        if(mode==='request'){fetch('/blocked-selection',{method:'POST'}).catch(()=>{});return;}
        const enabled=options().map((option,index)=>option.getAttribute('aria-disabled')==='true'?-1:index).filter(index=>index>=0);
        let next=event.key==='Home'?0:event.key==='End'?enabled.length-1:enabled.indexOf(active)+(event.key==='ArrowDown'?1:-1);
        active=enabled[Math.max(0,Math.min(enabled.length-1,next))];
        if(mode==='replace-option'){const option=options()[active];option.replaceWith(option.cloneNode(true));}
        if(mode==='focus-commits')commit();
        sync();
        if(mode==='focus-redirect')document.getElementById('after').focus();
      });
    </script></body></html>` })));
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await guard.freeze();
  await page.locator('#prior').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#combo')).toBeFocused();
  return guard;
}

async function state(page: Page) {
  return page.evaluate(() => ({
    commits: (window as unknown as { listboxCommits: number }).listboxCommits,
    selected: Number((document.getElementById('value') as HTMLInputElement).value),
    active: document.getElementById('combo')!.getAttribute('aria-activedescendant'),
    expanded: document.getElementById('combo')!.getAttribute('aria-expanded'),
  }));
}

for (const key of ['Enter', 'Space']) {
  test(`owned listbox: ${key} opens without committing a selection`, async ({ page }) => {
    const guard = await fixture(page);
    await page.keyboard.press(key);
    expect(await state(page)).toEqual({ commits: 0, selected: 0, active: 'option-0', expanded: 'true' });
    await expect(page.locator('#popup')).toBeVisible();
    await expect(page.locator('#combo')).toBeFocused();
    expect(guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
  });
}

for (const key of ['ArrowDown', 'ArrowUp']) {
  test(`owned listbox: ${key} skips disabled options and separates focus from selection`, async ({ page }) => {
    await fixture(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    if (key === 'ArrowUp') await page.keyboard.press('ArrowUp');
    expect(await state(page)).toEqual({ commits: 0, selected: 0,
      active: key === 'ArrowDown' ? 'option-2' : 'option-0', expanded: 'true' });
    expect((await inspectSelectionSemantics(page)).findings).toEqual([]);
  });
}

for (const key of ['Home', 'End']) {
  test(`owned listbox: optional ${key} navigation does not imply a commit`, async ({ page }) => {
    await fixture(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press(key);
    expect(await state(page)).toMatchObject({ commits: 0, selected: 0,
      active: key === 'Home' ? 'option-0' : 'option-3' });
  });
}

for (const key of ['ArrowUp', 'ArrowDown']) {
  test(`owned listbox: ${key} boundary clamps without wrapping or selecting`, async ({ page }) => {
    await fixture(page);
    await page.keyboard.press('Enter');
    if (key === 'ArrowDown') await page.keyboard.press('End');
    await page.keyboard.press(key);
    expect(await state(page)).toMatchObject({ commits: 0, selected: 0,
      active: key === 'ArrowUp' ? 'option-0' : 'option-3' });
  });
}

test('owned listbox: Escape cancels the tentative option and keeps the entry focus', async ({ page }) => {
  await fixture(page);
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  expect(await state(page)).toEqual({ commits: 0, selected: 0, active: null, expanded: 'false' });
  await expect(page.locator('#popup')).toBeHidden();
  await expect(page.locator('#combo')).toBeFocused();
});

for (const mode of ['manual', 'tab-commits'] as const) {
  test(`owned listbox: Tab exits with the declared ${mode} policy`, async ({ page }) => {
    await fixture(page, mode);
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    expect(await state(page)).toEqual({ commits: mode === 'manual' ? 0 : 1,
      selected: mode === 'manual' ? 0 : 2, active: null, expanded: 'false' });
    await expect(page.locator('#after')).toBeFocused();
  });
}

for (const key of ['Enter', 'Space']) {
  test(`owned listbox: ${key} commits once and a later opening preserves the choice`, async ({ page }) => {
    await fixture(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press(key);
    expect(await state(page)).toEqual({ commits: 1, selected: 2, active: null, expanded: 'false' });
    await page.keyboard.press(key);
    expect(await state(page)).toEqual({ commits: 1, selected: 2, active: 'option-2', expanded: 'true' });
  });
}

test('owned listbox: selection-following-focus commits despite network quarantine', async ({ page }) => {
  const guard = await fixture(page, 'focus-commits');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  expect(await state(page)).toMatchObject({ commits: 1, selected: 2, active: 'option-2' });
  expect(guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
});

test('owned listbox: inert arrows remain keyboard-unverified in the passive report', async ({ page }) => {
  await fixture(page, 'inert-arrows');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  const report = await inspectSelectionSemantics(page);
  expect(await state(page)).toMatchObject({ commits: 0, selected: 0, active: 'option-0' });
  expect(report.findings).toEqual([]);
  expect(report.coverage.keyboardOperationVerified).toBe(false);
});

test('owned listbox: dependency requests are blocked before any network selection', async ({ page }) => {
  const guard = await fixture(page, 'request');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => guard.counts().blockedRequests).toBe(1);
  expect(await state(page)).toMatchObject({ commits: 0, selected: 0, active: 'option-0' });
});

test('owned listbox: authored focus redirect is observed without passive refocusing', async ({ page }) => {
  await fixture(page, 'focus-redirect');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await inspectSelectionSemantics(page);
  await expect(page.locator('#after')).toBeFocused();
  expect(await state(page)).toMatchObject({ commits: 0, selected: 0, active: 'option-2' });
});

test('owned listbox: matching replacement semantics do not establish retained node ownership', async ({ page }) => {
  await fixture(page, 'replace-option');
  const retained = await page.locator('#option-2').elementHandle();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  expect(await retained!.evaluate(option => option.isConnected)).toBe(false);
  const report = await inspectSelectionSemantics(page);
  expect(report.findings).toEqual([]);
  expect(report.coverage.applicationResetVerified).toBe(false);
  expect(JSON.stringify(report)).not.toContain('private-choice');
  await retained!.dispose();
});
