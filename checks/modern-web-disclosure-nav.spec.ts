import { test, expect } from '../tests/fixtures';
import { prepareInteractionProbe } from '../tests/modern-web-interactions';
import { inspectDisclosureNavigation } from '../tests/modern-web-disclosure-nav';
import { auditModernWebProbes } from '../tests/modern-web-page-audit';

for (const scenario of [
  'good',
  'tab-blocked',
  'no-escape',
  'wrong-return',
  'focus-theft',
  'focus-theft-return',
  'request',
  'duplicate',
  'submitter',
  'link-replaced',
] as const) {
  test(`navigation disclosure keyboard: ${scenario}`, async ({ page }) => {
    let unexpectedRequests = 0;
    await page.context().route('**/*', route => {
      if (route.request().url() !== 'http://fixture.test/') {
        unexpectedRequests++;
        return route.abort();
      }
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><title>Local navigation</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
        <input id="outside" aria-label="Outside"><header><button id="trigger" type="${scenario === 'submitter' ? 'submit' : 'button'}" aria-controls="links" aria-expanded="false">Menu</button></header>
        <nav id="links" aria-label="Shop" hidden><a href="/one">One</a><a href="/two">Two</a></nav>
        ${scenario === 'duplicate' ? '<nav id="links" hidden><a href="/three">Three</a></nav>' : ''}
        <script>
          const button = document.querySelector('#trigger'), nav = document.querySelector('nav');
          window.activationCount = 0;
          button.addEventListener('click', () => { window.activationCount++; nav.hidden = !nav.hidden; button.setAttribute('aria-expanded', String(!nav.hidden));
            ${scenario === 'focus-theft' ? "document.querySelector('#outside').focus();" : ''}
            ${scenario === 'focus-theft-return' ? "document.querySelector('#outside').focus(); button.focus();" : ''}
            ${scenario === 'request' ? "fetch('/blocked', {method:'POST'}).catch(()=>{});" : ''}
          });
          button.addEventListener('keydown', event => { if (event.key === 'Tab' && ${scenario === 'tab-blocked'}) event.preventDefault(); });
          ${scenario === 'link-replaced' ? "button.addEventListener('keydown', event => { if (event.key === 'Tab') nav.querySelector('a').replaceWith(nav.querySelector('a').cloneNode(true)); });" : ''}
          nav.addEventListener('keydown', event => { if (event.key === 'Escape' && ${scenario !== 'no-escape'}) {
            event.preventDefault(); nav.hidden = true; button.setAttribute('aria-expanded', 'false');
            ${scenario === 'wrong-return' ? "document.querySelector('#outside').focus();" : 'button.focus();'}
          }});
          document.addEventListener('click', event => { if (event.target.closest('a')) window.linkActivated = true; });
        </script></body></html>`,
      });
    });
    const guard = await prepareInteractionProbe(page);
    await page.goto('http://fixture.test/');
    await guard.freeze();
    const report = await inspectDisclosureNavigation(page);
    const observed = report.observations[0];
    if (scenario === 'good') {
      expect(observed).toMatchObject({
        status: 'observed',
        keysSent: 3,
        restoration: { status: 'restored' },
      });
      await expect(page.locator('#trigger')).toBeFocused();
      await expect(page.locator('nav').first()).toBeHidden();
    } else if (['duplicate', 'submitter'].includes(scenario)) {
      expect(observed).toMatchObject({ status: 'not-probed', keysSent: 0 });
    } else {
      expect(observed.status).toBe('unverified');
    }
    expect(
      report.findings.some(finding => finding.rule === 'navigation-disclosure-focus-return'),
    ).toBe(scenario === 'wrong-return');
    expect(
      report.findings.some(finding => finding.rule === 'navigation-disclosure-tab-blocked'),
    ).toBe(scenario === 'tab-blocked');
    if (scenario === 'tab-blocked') {
      expect(observed).toMatchObject({ keysSent: 2, reason: 'sequential-navigation-unverified' });
      expect(report.findings[0]).toMatchObject({ severity: 'warning', guide: 'navbar',
        evidence: { tabCanceled: true, focusStayedOnTrigger: true, observationWindowMs: 200 } });
    }
    if (scenario === 'no-escape') {
      expect(observed).toMatchObject({ keysSent: 3, reason: 'escape-policy-or-restoration-unverified' });
      await expect(page.locator('#trigger')).toHaveAttribute('aria-expanded', 'true');
    }
    if (scenario === 'wrong-return') {
      expect(observed).toMatchObject({ keysSent: 3, reason: 'focus-return-unverified',
        restoration: { status: 'not-restored' } });
      await expect(page.locator('#outside')).toBeFocused();
    }
    expect(report.findings.map(finding => finding.rule)).toEqual(
      scenario === 'tab-blocked' ? ['navigation-disclosure-tab-blocked']
        : scenario === 'wrong-return' ? ['navigation-disclosure-focus-return'] : [],
    );
    expect(
      await page.evaluate(() => (window as unknown as { linkActivated?: boolean }).linkActivated),
    ).toBeUndefined();
    expect(unexpectedRequests).toBe(0);
    expect(guard.counts().blockedRequests).toBe(scenario === 'request' ? 1 : 0);
  });
}

test('production probe attaches navigation evidence after earlier safe stages', async ({
  page,
}, info) => {
  await page.context().route('**/*', route =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Local navigation entry</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
    <header><button type="button" id="menu" aria-controls="nav" aria-expanded="false">Menu</button></header><nav id="nav" aria-label="Shop" hidden><a href="/local">Local</a></nav>
    <script>const button=document.querySelector('#menu'),nav=document.querySelector('#nav');button.addEventListener('click',()=>{nav.hidden=!nav.hidden;button.setAttribute('aria-expanded',String(!nav.hidden));});nav.addEventListener('keydown',event=>{if(event.key==='Escape'){nav.hidden=true;button.setAttribute('aria-expanded','false');button.focus();}});</script></body></html>`,
    }),
  );
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await auditModernWebProbes(page, info, guard);
  const attachment = info.attachments.find(
    item => item.name === 'modern-web-disclosure-navigation.json',
  );
  expect(attachment?.body).toBeTruthy();
  const report = JSON.parse(attachment!.body!.toString());
  expect(report.coverage.observations[0]).toMatchObject({ status: 'observed', keysSent: 3 });
  expect(report.coverage.linkActivationAttempted).toBe(false);
  expect(guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
});

test('production probe skips navigation after earlier blocked dependent work', async ({
  page,
}, info) => {
  await page.context().route('**/*', route =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><title>Local probe isolation</title><body>
    <header><button type="button" id="menu" aria-controls="nav" aria-expanded="false">Menu</button></header><nav id="nav" aria-label="Shop" hidden><a href="/local">Local</a></nav>
    <label><input id="choice" type="checkbox">Choice</label><script>window.menuActivations=0;document.querySelector('#menu').onclick=()=>window.menuActivations++;document.querySelector('#choice').addEventListener('change',()=>fetch('/blocked',{method:'POST'}).catch(()=>{}));</script></body></html>`,
    }),
  );
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await auditModernWebProbes(page, info, guard);
  const attachment = info.attachments.find(
    item => item.name === 'modern-web-disclosure-navigation.json',
  );
  const report = JSON.parse(attachment!.body!.toString());
  expect(report.coverage).toMatchObject({
    status: 'not-probed',
    reason: 'earlier-probe-context-unverified',
  });
  expect(guard.counts().blockedRequests).toBeGreaterThan(0);
  expect(
    await page.evaluate(() => (window as unknown as { menuActivations: number }).menuActivations),
  ).toBe(0);
});

test('production probe skips navigation after unverified checkbox ownership', async ({
  page,
}, info) => {
  await page.context().route('**/*', route =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><title>Local focus isolation</title><body>
    <button type="button" id="outside">Outside</button><header><button type="button" id="menu" aria-controls="nav" aria-expanded="false">Menu</button></header><nav id="nav" aria-label="Shop" hidden><a href="/local">Local</a></nav>
    <label><input id="choice" type="checkbox">Choice</label><script>window.menuActivations=0;document.querySelector('#menu').onclick=()=>window.menuActivations++;document.querySelector('#choice').addEventListener('focus',()=>document.querySelector('#outside').focus());</script></body></html>`,
    }),
  );
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await auditModernWebProbes(page, info, guard);
  const attachment = info.attachments.find(
    item => item.name === 'modern-web-disclosure-navigation.json',
  );
  const report = JSON.parse(attachment!.body!.toString());
  expect(report.coverage).toMatchObject({
    status: 'not-probed',
    reason: 'earlier-probe-context-unverified',
  });
  expect(guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
  expect(
    await page.evaluate(() => (window as unknown as { menuActivations: number }).menuActivations),
  ).toBe(0);
});
