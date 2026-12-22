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

for (const mutation of ['link', 'wrapper']) {
  test(`navigation ownership: moving a retained ${mutation} between wrappers stops before Escape`, async ({ page }) => {
    const isolation = await load(page, `
      const one=document.createElement('div'),two=document.createElement('div'),inner=document.createElement('div');
      nav.prepend(one,two);one.append(inner);inner.append(nav.querySelector('a'));
      document.addEventListener('keydown',event=>{if(event.key==='Tab'){
        ${mutation === 'link' ? "two.append(inner.querySelector('a'));" : 'two.append(inner);'}
      }});`);
    const report = await inspectDisclosureNavigation(page);
    expect(report.observations[0]).toMatchObject({ status: 'unverified', keysSent: 2,
      reason: 'sequential-navigation-unverified' });
    expect(report.findings).toEqual([]);
    expect(await stats(page)).toEqual({ activations: 1, linksActivated: 0, keys: ['Enter', 'Tab'] });
    await expect(page.locator('#trigger')).toHaveAttribute('aria-expanded', 'true');
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

for (const depth of [50, 51]) {
  test(`navigation ownership: ancestor depth ${depth} respects the bounded sample`, async ({ page }) => {
    await load(page, `let parent=nav;const link=nav.querySelector('a');
      for(let i=0;i<${depth};i++){const wrapper=document.createElement('div');parent.append(wrapper);parent=wrapper;}
      parent.append(link);`);
    const report = await inspectDisclosureNavigation(page);
    expect(report.observations[0]).toMatchObject(depth === 50
      ? { status: 'observed', keysSent: 3 }
      : { status: 'unverified', keysSent: 1, reason: 'opening-or-navigation-unverified' });
    expect(report.findings).toEqual([]);
    expect((await stats(page)).keys).toEqual(depth === 50 ? ['Enter', 'Tab', 'Escape'] : ['Enter']);
  });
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

for (const scenario of [
  { name: 'collapsed state', mutation: "button.setAttribute('aria-expanded','false');", expected: 'false' },
  { name: 'removed state', mutation: "button.removeAttribute('aria-expanded');", expected: null },
  { name: 'invalid state', mutation: "button.setAttribute('aria-expanded','private-invalid');", expected: 'private-invalid' },
]) {
  test(`navigation open state: ${scenario.name} during Tab stops before Escape`, async ({ page }) => {
    const isolation = await load(page, `document.addEventListener('keydown',event=>{
      if(event.key==='Tab')queueMicrotask(()=>{${scenario.mutation}});
    });`);
    const report = await inspectDisclosureNavigation(page);
    expect(report.observations[0]).toMatchObject({ status: 'unverified', keysSent: 2,
      reason: 'sequential-navigation-unverified' });
    expect(report.findings).toEqual([]);
    expect(await stats(page)).toEqual({ activations: 1, linksActivated: 0, keys: ['Enter', 'Tab'] });
    expect(await page.locator('#trigger').getAttribute('aria-expanded')).toBe(scenario.expected);
    await expect(page.locator('#private-nav')).toBeVisible();
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-invalid');
  });
}

test('navigation open state: canceled Tab with changed state does not create an advisory', async ({ page }) => {
  await load(page, `document.addEventListener('keydown',event=>{
    if(event.key==='Tab'){event.preventDefault();button.setAttribute('aria-expanded','false');}
  });`);
  const report = await inspectDisclosureNavigation(page);
  expect(report.observations[0]).toMatchObject({ status: 'unverified', keysSent: 2,
    reason: 'sequential-navigation-unverified' });
  expect(report.findings).toEqual([]);
  expect((await stats(page)).keys).toEqual(['Enter', 'Tab']);
});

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

for (const scenario of [
  { name: 'initial focus redirected', setup: "button.addEventListener('focus',()=>document.getElementById('outside').focus(),{once:true});", keys: 0, reason: 'navigation-changed-focus-or-dependent-work' },
  { name: 'initial focus leaves and returns', setup: "button.addEventListener('focus',()=>{document.getElementById('outside').focus();button.focus();},{once:true});", keys: 0, reason: 'navigation-changed-focus-or-dependent-work' },
  { name: 'queued opening focus departure', setup: "button.addEventListener('click',()=>queueMicrotask(()=>document.getElementById('outside').focus()));", keys: 1, reason: 'opening-or-navigation-unverified' },
  { name: 'queued opening departure and return', setup: "button.addEventListener('click',()=>queueMicrotask(()=>{document.getElementById('outside').focus();button.focus();}));", keys: 1, reason: 'navigation-changed-focus-or-dependent-work' },
  { name: 'Tab redirected outside navigation', setup: "button.addEventListener('keydown',event=>{if(event.key==='Tab'){event.preventDefault();document.getElementById('outside').focus();}});", keys: 2, reason: 'sequential-navigation-unverified' },
  { name: 'Tab focus leaves and returns to a link', setup: "button.addEventListener('keydown',event=>{if(event.key==='Tab'){event.preventDefault();document.getElementById('outside').focus();nav.querySelector('a').focus();}});", keys: 2, reason: 'navigation-changed-focus-or-dependent-work' },
  { name: 'queued focus departure after closure', setup: "nav.addEventListener('keydown',event=>{if(event.key==='Escape')queueMicrotask(()=>document.getElementById('outside').focus());});", keys: 3, reason: 'navigation-changed-focus-or-dependent-work' },
  { name: 'Tab enters an owned iframe', setup: "const frame=document.createElement('iframe');frame.title='Owned focus surface';document.body.append(frame);button.addEventListener('keydown',event=>{if(event.key==='Tab'){event.preventDefault();frame.focus();}});", keys: 2, reason: 'navigation-changed-focus-or-dependent-work' },
  { name: 'Tab enters an open shadow root', setup: "const host=document.createElement('div');const root=host.attachShadow({mode:'open'});const input=document.createElement('input');input.setAttribute('aria-label','Owned shadow field');root.append(input);document.body.append(host);button.addEventListener('keydown',event=>{if(event.key==='Tab'){event.preventDefault();input.focus();}});", keys: 2, reason: 'navigation-changed-focus-or-dependent-work' },
]) {
  test(`navigation focus safety: ${scenario.name}`, async ({ page }) => {
    const isolation = await load(page, scenario.setup);
    const report = await inspectDisclosureNavigation(page);
    expect(report.observations).toHaveLength(1);
    expect(report.observations[0]).toMatchObject({ status: 'unverified', keysSent: scenario.keys, reason: scenario.reason });
    expect(report.findings).toEqual([]);
    expect(report.observations[0]).not.toHaveProperty('restoration');
    expect(await stats(page)).toEqual({ activations: scenario.keys === 0 ? 0 : 1, linksActivated: 0,
      keys: ['Enter', 'Tab', 'Escape'].slice(0, scenario.keys) });
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

test('navigation focus safety: refocusing the same trigger adds no false focus departure', async ({ page }) => {
  await load(page, "button.addEventListener('focus',()=>button.focus(),{once:true});");
  const report = await inspectDisclosureNavigation(page);
  expect(report.observations[0]).toMatchObject({ status: 'observed', keysSent: 3,
    restoration: { status: 'restored' } });
  expect(report.findings).toEqual([]);
  expect(await stats(page)).toEqual({ activations: 1, linksActivated: 0, keys: ['Enter', 'Tab', 'Escape'] });
});

for (const stage of [
  { name: 'opening', event: 'click', keys: 1 },
  { name: 'Tab traversal', event: 'Tab', keys: 2 },
  { name: 'Escape closure', event: 'Escape', keys: 3 },
]) {
  for (const method of ['GET', 'POST']) {
    test(`navigation dependency: ${method} during ${stage.name} is blocked and unverified`, async ({ page }) => {
      const request = `fetch('/private-dependent-work?token=private-request',{method:${JSON.stringify(method)}}).catch(()=>{});`;
      const setup = stage.event === 'click'
        ? `button.addEventListener('click',()=>{${request}});`
        : `document.addEventListener('keydown',event=>{if(event.key===${JSON.stringify(stage.event)}){${request}}});`;
      const isolation = await load(page, setup);
      const report = await inspectDisclosureNavigation(page);
      expect(report.observations[0]).toMatchObject({ status: 'unverified', keysSent: stage.keys,
        reason: 'navigation-changed-focus-or-dependent-work' });
      expect(report.findings).toEqual([]);
      expect(report.observations[0]).not.toHaveProperty('restoration');
      expect(await stats(page)).toEqual({ activations: 1, linksActivated: 0,
        keys: ['Enter', 'Tab', 'Escape'].slice(0, stage.keys) });
      expect(isolation.guard.counts()).toEqual({ blockedRequests: 1, blockedSockets: 0 });
      expect(isolation.requests()).toBe(1);
      expect(JSON.stringify(report)).not.toContain('private-');
    });
  }
}

for (const scenario of [
  { name: 'successful restoration', setup: '', status: 'observed', keys: 3 },
  { name: 'excluded trigger', setup: "button.setAttribute('aria-disabled','true');", status: 'not-probed', keys: 0 },
  { name: 'lost opening ownership', setup: "button.addEventListener('click',()=>button.setAttribute('aria-controls','holder'));", status: 'unverified', keys: 1 },
  { name: 'cancelled Tab advisory', setup: "button.addEventListener('keydown',event=>{if(event.key==='Tab')event.preventDefault();});", status: 'unverified', keys: 2 },
  { name: 'unverified closure policy', setup: "nav.addEventListener('keydown',event=>{if(event.key==='Escape'){panel.hidden=false;button.setAttribute('aria-expanded','true');}});", status: 'unverified', keys: 3 },
]) {
  test(`navigation listener cleanup: ${scenario.name}`, async ({ page }) => {
    await load(page, scenario.setup + `
      const nativeAdd=document.addEventListener,nativeRemove=document.removeEventListener;
      const retained=new Map([['focusin',new Set()],['keydown',new Set()]]);
      const audit=window.probeListenerAudit={added:0,removed:0,active:0,restore:()=>{
        document.addEventListener=nativeAdd;document.removeEventListener=nativeRemove;
      }};
      document.addEventListener=function(type,listener,options){
        const listeners=retained.get(type);
        if(options===true&&listeners&&!listeners.has(listener)){listeners.add(listener);audit.added++;audit.active++;}
        return Reflect.apply(nativeAdd,this,[type,listener,options]);
      };
      document.removeEventListener=function(type,listener,options){
        if(options===true&&retained.get(type)?.delete(listener)){audit.removed++;audit.active--;}
        return Reflect.apply(nativeRemove,this,[type,listener,options]);
      };`);
    const report = await inspectDisclosureNavigation(page);
    const audit = await page.evaluate(() => {
      const audit = (window as unknown as { probeListenerAudit: {
        added: number; removed: number; active: number; restore(): void;
      } }).probeListenerAudit;
      audit.restore();
      return { added: audit.added, removed: audit.removed, active: audit.active };
    });
    expect(report.observations[0]).toMatchObject({ status: scenario.status, keysSent: scenario.keys });
    expect(audit).toEqual({ added: 2, removed: 2, active: 0 });
    expect(report.findings.map(item => item.rule)).toEqual(
      scenario.keys === 2 ? ['navigation-disclosure-tab-blocked'] : [],
    );
    expect((await stats(page)).linksActivated).toBe(0);
  });
}
