// Owned calibration of the existing bounded non-modal probe; no link is activated.
// Sources: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/ui-components/navbar.md
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/accessibility/accessibility.md
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';
import { inspectDisclosureNavigation } from '../tests/modern-web-disclosure-nav';

async function load(page: Page, setup = '', links = 2) {
  let requests = 0;
  await page.context().route('**/*', route => {
    requests++;
    if (route.request().url() !== 'http://fixture.test/' || route.request().method() !== 'GET')
      return route.abort('blockedbyclient');
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <html lang="en"><head><title>Navigation ownership calibration</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main>
      <h1>Owned navigation</h1><header><button id="trigger" type="button" aria-controls="private-nav" aria-expanded="false">private-trigger-label</button></header>
      <nav id="private-nav" aria-label="private-navigation-label" hidden>${Array.from({ length: links }, (_, index) =>
        `<a href="/private-destination-${index}?token=private-query">private-link-${index}</a>`).join(' ')}</nav>
      <button id="outside" type="button">Outside</button><div id="holder"></div></main><script>
        const button=document.getElementById('trigger'),nav=document.getElementById('private-nav');
        let panel=nav;
        const stats=window.navigationCalibration={activations:0,linksActivated:0,keys:[]};
        document.addEventListener('keydown',event=>stats.keys.push(event.key),true);
        document.addEventListener('click',event=>{if(event.target.closest('a')){stats.linksActivated++;event.preventDefault();}},true);
        button.addEventListener('click',()=>{stats.activations++;panel.hidden=!panel.hidden;button.setAttribute('aria-expanded',String(!panel.hidden));});
        nav.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();panel.hidden=true;button.setAttribute('aria-expanded','false');button.focus();}});
        ${setup}
      </script></body></html>` });
  });
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await guard.freeze();
  return { guard, requests: () => requests };
}

async function stats(page: Page) {
  return page.evaluate(() => (window as unknown as {
    navigationCalibration: { activations: number; linksActivated: number; keys: string[] };
  }).navigationCalibration);
}

for (const scenario of [
  { name: 'form-associated button', setup: "const form=document.createElement('form');form.id='form';document.body.append(form);button.setAttribute('form','form');" },
  { name: 'ARIA disabled trigger', setup: "button.setAttribute('aria-disabled','true');" },
  { name: 'popup trigger', setup: "button.setAttribute('aria-haspopup','true');" },
  { name: 'native popover invoker', setup: "button.setAttribute('popovertarget','private-nav');" },
  { name: 'command invoker', setup: "button.setAttribute('command','--owned-action');button.setAttribute('commandfor','private-nav');" },
  { name: 'missing controlled target', setup: "button.setAttribute('aria-controls','private-missing');" },
  { name: 'multiple controlled targets', setup: "button.setAttribute('aria-controls','private-nav holder');" },
  { name: 'visible target with collapsed state', setup: 'nav.hidden=false;' },
  { name: 'menu-role target', setup: "nav.setAttribute('role','menu');" },
  { name: 'nested menu context', setup: "nav.innerHTML+='<div role=\"menu\">Commands</div>';" },
  { name: 'visible unrelated modal context', setup: "const modal=document.createElement('div');modal.setAttribute('aria-modal','true');modal.textContent='Modal context';document.body.append(modal);" },
  { name: 'wrapper with two navigation landmarks', setup: "const wrapper=document.createElement('div');nav.before(wrapper);wrapper.append(nav);const other=nav.cloneNode(true);other.removeAttribute('id');wrapper.append(other);wrapper.id='wrapper';wrapper.hidden=true;panel=wrapper;nav.hidden=false;button.setAttribute('aria-controls','wrapper');" },
]) {
  test(`navigation eligibility: ${scenario.name} stays untouched`, async ({ page }) => {
    const isolation = await load(page, scenario.setup);
    await page.locator('#outside').focus();
    const before = await page.locator('body').innerHTML();
    const report = await inspectDisclosureNavigation(page);
    expect(report.observations).toEqual([
      { status: 'not-probed', reason: 'ambiguous-unsafe-or-open-navigation', keysSent: 0 },
    ]);
    expect(report.findings).toEqual([]);
    expect(await stats(page)).toEqual({ activations: 0, linksActivated: 0, keys: [] });
    await expect(page.locator('#outside')).toBeFocused();
    expect(await page.locator('body').innerHTML()).toBe(before);
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

for (const scenario of [
  { name: 'wrapper around one navigation', setup: "const wrapper=document.createElement('div');wrapper.id='wrapper';wrapper.hidden=true;nav.before(wrapper);wrapper.append(nav);nav.hidden=false;panel=wrapper;button.setAttribute('aria-controls','wrapper');" },
  { name: 'explicit navigation role on ordinary element', setup: "const replacement=document.createElement('div');replacement.id=nav.id;replacement.setAttribute('role','navigation');replacement.setAttribute('aria-label','Owned navigation');replacement.hidden=true;while(nav.firstChild)replacement.append(nav.firstChild);nav.replaceWith(replacement);panel=replacement;replacement.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();panel.hidden=true;button.setAttribute('aria-expanded','false');button.focus();}});" },
  { name: 'punctuation in controlled ID', setup: "nav.id='private:nav.with[punctuation]';button.setAttribute('aria-controls',nav.id);" },
]) {
  test(`navigation association: ${scenario.name} completes without link activation`, async ({ page }) => {
    const isolation = await load(page, scenario.setup);
    const report = await inspectDisclosureNavigation(page);
    expect(report.observations[0]).toMatchObject({ status: 'observed', keysSent: 3,
      restoration: { status: 'restored', applicationResetVerified: false } });
    expect(report.findings).toEqual([]);
    expect(await stats(page)).toEqual({ activations: 1, linksActivated: 0, keys: ['Enter', 'Tab', 'Escape'] });
    await expect(page.locator('#trigger')).toBeFocused();
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

for (const links of [0, 50, 51]) {
  test(`navigation link inventory: exact count ${links}`, async ({ page }) => {
    const isolation = await load(page, '', links);
    const report = await inspectDisclosureNavigation(page);
    if (links === 50) {
      expect(report.observations[0]).toMatchObject({ status: 'observed', keysSent: 3,
        opened: { links: 50 }, restoration: { status: 'restored' } });
      await expect(page.locator('#trigger')).toHaveAttribute('aria-expanded', 'false');
    } else {
      expect(report.observations[0]).toMatchObject({ status: 'unverified', keysSent: 1,
        reason: 'opening-or-navigation-unverified', opened: { links } });
      await expect(page.locator('#trigger')).toHaveAttribute('aria-expanded', 'true');
    }
    expect((await stats(page)).keys).toEqual(links === 50 ? ['Enter', 'Tab', 'Escape'] : ['Enter']);
    expect((await stats(page)).linksActivated).toBe(0);
    expect(report.findings).toEqual([]);
    expect(isolation.requests()).toBe(1);
  });
}

for (const scenario of [
  { name: 'trigger reassociated', event: 'click', mutation: "button.setAttribute('aria-controls','holder');", keys: 1 },
  { name: 'trigger reparented', event: 'click', mutation: "document.getElementById('holder').append(button);", keys: 1 },
  { name: 'panel reparented', event: 'click', mutation: "document.getElementById('holder').append(nav);", keys: 1 },
  { name: 'panel replaced', event: 'click', mutation: 'nav.replaceWith(nav.cloneNode(true));', keys: 1 },
  { name: 'duplicate target introduced', event: 'click', mutation: "const duplicate=document.createElement('div');duplicate.id=nav.id;document.body.append(duplicate);", keys: 1 },
  { name: 'link destination changed', event: 'Tab', mutation: "nav.querySelector('a').setAttribute('href','/private-authored-destination');", keys: 2 },
  { name: 'link role changed', event: 'Tab', mutation: "nav.querySelector('a').setAttribute('role','button');", keys: 2 },
  { name: 'link order changed', event: 'Tab', mutation: 'nav.append(nav.firstElementChild);', keys: 2 },
  { name: 'link removed', event: 'Tab', mutation: 'nav.lastElementChild.remove();', keys: 2 },
  { name: 'link replaced during closure', event: 'Escape', mutation: "nav.querySelector('a').replaceWith(nav.querySelector('a').cloneNode(true));", keys: 3 },
]) {
  test(`navigation ownership: ${scenario.name} stops later keys and cleanup`, async ({ page }) => {
    const setup = scenario.event === 'click'
      ? `button.addEventListener('click',()=>{${scenario.mutation}});`
      : `document.addEventListener('keydown',event=>{if(event.key===${JSON.stringify(scenario.event)}){${scenario.mutation}}});`;
    const isolation = await load(page, setup);
    const report = await inspectDisclosureNavigation(page);
    expect(report.observations[0]).toMatchObject({ status: 'unverified', keysSent: scenario.keys,
      reason: scenario.keys === 1 ? 'navigation-changed-focus-or-dependent-work'
        : scenario.keys === 2 ? 'sequential-navigation-unverified' : 'escape-policy-or-restoration-unverified' });
    expect(report.findings).toEqual([]);
    expect(await stats(page)).toEqual({ activations: 1, linksActivated: 0,
      keys: ['Enter', 'Tab', 'Escape'].slice(0, scenario.keys) });
    // The application-owned change survives; the probe does not reopen or undo it.
    await expect(page.locator('#trigger')).toHaveAttribute('aria-expanded', scenario.keys === 3 ? 'false' : 'true');
    expect(report.observations[0]).not.toHaveProperty('restoration');
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

test('navigation candidate limit never falls through from an excluded first trigger', async ({ page }) => {
  await load(page, `button.setAttribute('aria-disabled','true');
    const later=button.cloneNode(true);later.id='later';later.removeAttribute('aria-disabled');button.after(later);
    later.addEventListener('click',()=>stats.activations++);`);
  const report = await inspectDisclosureNavigation(page);
  expect(report).toMatchObject({ candidateCount: 2, limit: 1, sampleTruncated: true });
  expect(report.observations).toEqual([
    { status: 'not-probed', reason: 'ambiguous-unsafe-or-open-navigation', keysSent: 0 },
  ]);
  expect(await stats(page)).toEqual({ activations: 0, linksActivated: 0, keys: [] });
});

test('navigation probe requires the frozen interaction guard before any input', async ({ page }) => {
  await page.setContent('<header><button type="button" aria-controls="nav" aria-expanded="false">Menu</button></header><nav id="nav" hidden><a href="/never">Never</a></nav>');
  const before = await page.locator('body').innerHTML();
  await expect(inspectDisclosureNavigation(page)).rejects.toThrow('freeze() first');
  expect(await page.locator('body').innerHTML()).toBe(before);
});
