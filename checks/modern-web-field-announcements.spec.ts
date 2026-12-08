// Owned calibration of the existing required-field observer, never successful submission.
// Sources: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/forms/accessible-error-announcement.md
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/forms/required-field-feedback.md
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';
import { inspectInteractions, prepareInteractionProbe } from '../tests/modern-web-interactions';

const region = (attributes = 'aria-live="polite"') =>
  `<div id="region" ${attributes}><span id="message">private-initial</span></div>`;
const update = "document.getElementById('message').firstChild.data='private-announcement';";

async function load(page: Page, markup = region(), onEmptyBlur = update, setup = '') {
  let requests = 0;
  await page.context().route('**/*', route => {
    requests++;
    if (route.request().url() !== 'http://fixture.test/' || route.request().method() !== 'GET')
      return route.abort('blockedbyclient');
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <html lang="en"><head><title>Owned field announcement calibration</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main>
      <h1>Field feedback</h1><form action="/never-submit" method="post"><fieldset><legend>Contact</legend>
      <label for="field">Email (required)</label><input id="field" name="email" type="email" autocomplete="email" required aria-invalid="false">
      <p id="error" hidden>private-description</p><button id="next" type="button">Next</button></fieldset></form>${markup}
      </main><script>
        const field=document.getElementById('field'),error=document.getElementById('error');
        window.fieldCalibration={inputs:0,submits:0};
        const sync=()=>{const invalid=!field.validity.valid;field.setAttribute('aria-invalid',String(invalid));error.hidden=!invalid;
          if(invalid)field.setAttribute('aria-describedby','error');else field.removeAttribute('aria-describedby');};
        field.addEventListener('input',()=>{window.fieldCalibration.inputs++;if(field.validity.valid)sync();});
        field.addEventListener('invalid',sync);
        field.addEventListener('blur',()=>{sync();if(!field.value){${onEmptyBlur}}});
        document.querySelector('form').addEventListener('submit',event=>{window.fieldCalibration.submits++;event.preventDefault();});
        ${setup}
      </script></body></html>` });
  });
  const guard = await prepareInteractionProbe(page);
  await page.goto('http://fixture.test/');
  await guard.freeze();
  return { guard, requests: () => requests };
}

for (const scenario of [
  { name: 'explicit polite', markup: region(), politeness: 'polite' },
  { name: 'explicit assertive', markup: region('aria-live="assertive"'), politeness: 'assertive' },
  { name: 'implicit status', markup: region('role="status"'), politeness: 'polite' },
  { name: 'implicit alert', markup: region('role="alert"'), politeness: 'assertive' },
  { name: 'off overrides alert', markup: region('role="alert" aria-live="off"'), politeness: null },
  { name: 'unknown politeness keyword', markup: region('aria-live="loud"'), politeness: null },
  { name: 'ordinary text is not a live region', markup: region(''), politeness: null },
  { name: 'nearest explicit region', markup: `<div aria-live="assertive">${region()}</div>`, politeness: 'polite' },
]) {
  test(`field live-region observation: ${scenario.name}`, async ({ page }) => {
    const isolation = await load(page, scenario.markup);
    const report = await inspectInteractions(page);
    const field = report.coverage.fields[0];
    expect(field).toMatchObject({ status: 'observed', announcementWindowMs: 600,
      speechVerified: false, announcementCausalityVerified: false, restoration: { status: 'restored' } });
    expect(field.liveRegionObservations).toEqual(scenario.politeness ? [
      { elapsedMs: expect.any(Number), politeness: scenario.politeness, textPresent: true },
    ] : []);
    expect(report.findings).toEqual([]);
    await expect(page.locator('#field')).toHaveValue('');
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

test('field live-region observation: replaced text child retains only normalized evidence', async ({ page }) => {
  await load(page, region(), "document.getElementById('message').textContent='private-announcement';");
  const report = await inspectInteractions(page);
  expect(report.coverage.fields[0].liveRegionObservations).toEqual([
    { elapsedMs: expect.any(Number), politeness: 'polite', textPresent: true },
  ]);
  expect(JSON.stringify(report)).not.toContain('private-');
  expect(report.coverage.successfulSubmissionAttempted).toBe(false);
  expect(await page.evaluate(() => (window as unknown as { fieldCalibration: { submits: number } }).fieldCalibration.submits)).toBe(0);
});

test('clearing live text records an empty mutation without claiming speech', async ({ page }) => {
  await load(page, region(), "document.getElementById('message').textContent='';");
  const report = await inspectInteractions(page);
  expect(report.coverage.fields[0]).toMatchObject({ speechVerified: false,
    liveRegionObservations: [{ politeness: 'polite', textPresent: false }] });
});

test('existing live text without a mutation does not count as an observed announcement', async ({ page }) => {
  await load(page, region(), '');
  const report = await inspectInteractions(page);
  expect(report.coverage.fields[0]).toMatchObject({ status: 'observed', liveRegionObservations: [], speechVerified: false });
});

for (const mutations of [19, 20, 21]) {
  test(`field live-region inventory: exact mutation count ${mutations}`, async ({ page }) => {
    await load(page, region(), `for(let index=0;index<${mutations};index++)document.getElementById('message').firstChild.data='private-announcement-'+index;`);
    const report = await inspectInteractions(page);
    const changes = report.coverage.fields[0].liveRegionObservations as Array<{ elapsedMs: number; politeness: string; textPresent: boolean }>;
    expect(changes).toHaveLength(Math.min(mutations, 20));
    expect(changes.every(change => Number.isInteger(change.elapsedMs) && change.elapsedMs >= 0 &&
      change.politeness === 'polite' && change.textPresent)).toBe(true);
    expect(report.coverage.fields[0]).toMatchObject({ status: 'observed', announcementCausalityVerified: false });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

test('an unrelated status mutation remains global evidence without field causality', async ({ page }) => {
  await load(page, `<aside aria-label="Unrelated fixture status">${region('role="status"')}</aside>`);
  const report = await inspectInteractions(page);
  expect(report.coverage.fields[0]).toMatchObject({ announcementCausalityVerified: false,
    speechVerified: false, liveRegionObservations: [{ politeness: 'polite', textPresent: true }] });
  expect(report.findings).toEqual([]);
});

for (const hidden of ['hidden', 'inert', 'aria-hidden="true"']) {
  test(`live text in ${hidden} content is a DOM mutation, not proof of announcement`, async ({ page }) => {
    await load(page, region(`aria-live="polite" ${hidden}`));
    const report = await inspectInteractions(page);
    expect(report.coverage.fields[0]).toMatchObject({ speechVerified: false,
      announcementCausalityVerified: false, liveRegionObservations: [{ textPresent: true, politeness: 'polite' }] });
    expect(report.findings).toEqual([]);
  });
}

const ownershipChanges = [
  { name: 'queued authored value after blur', setup: "field.addEventListener('blur',()=>queueMicrotask(()=>field.value='private-authored@example.test'),{once:true});", authored: true, detached: false },
  { name: 'queued readonly state after blur', setup: "field.addEventListener('blur',()=>queueMicrotask(()=>field.readOnly=true),{once:true});", authored: false, detached: false },
  { name: 'queued ARIA disabled state after blur', setup: "field.addEventListener('blur',()=>queueMicrotask(()=>field.setAttribute('aria-disabled','true')),{once:true});", authored: false, detached: false },
  { name: 'queued disabled fieldset after blur', setup: "field.addEventListener('blur',()=>queueMicrotask(()=>field.closest('fieldset').disabled=true),{once:true});", authored: false, detached: false },
  { name: 'queued authored value after invalid', setup: "field.addEventListener('invalid',()=>queueMicrotask(()=>field.value='private-authored@example.test'),{once:true});", authored: true, detached: false },
  { name: 'queued replacement after invalid', setup: "field.addEventListener('invalid',()=>queueMicrotask(()=>{const replacement=field.cloneNode();replacement.value='private-authored@example.test';field.replaceWith(replacement);}),{once:true});", authored: true, detached: true },
];

for (const scenario of ownershipChanges) {
  test(`field async ownership: ${scenario.name} survives probe cleanup`, async ({ page }) => {
    const isolation = await load(page, region(), update, scenario.setup);
    const report = await inspectInteractions(page);
    expect(report.coverage.fields[0]).toMatchObject({ status: 'unverified',
      reason: 'control-changed-or-blocked-dependent-work', restoration: { status: 'not-restored',
        reason: scenario.detached ? 'detached-control' : 'control-ownership-changed' } });
    expect(report.findings).toEqual([]);
    await expect(page.locator('#field')).toHaveValue(scenario.authored ? 'private-authored@example.test' : '');
    expect(await page.evaluate(() => (window as unknown as { fieldCalibration: { inputs: number; submits: number } }).fieldCalibration))
      .toEqual({ inputs: 2, submits: 0 });
    expect(isolation.requests()).toBe(1);
    expect(isolation.guard.counts()).toEqual({ blockedRequests: 0, blockedSockets: 0 });
    expect(JSON.stringify(report)).not.toContain('private-');
  });
}

for (const scenario of [
  { name: 'success', setup: '', status: 'observed' },
  { name: 'ownership loss during blur', setup: ownershipChanges[0].setup, status: 'unverified' },
  { name: 'ownership loss after validation', setup: ownershipChanges[4].setup, status: 'unverified' },
]) {
  test(`field announcement observer cleanup: ${scenario.name}`, async ({ page }) => {
    await load(page, region(), update, scenario.setup + `
      const NativeObserver=window.MutationObserver,tracked=new Set();
      const audit=window.fieldObserverAudit={observed:0,disconnected:0,active:0,restore:()=>window.MutationObserver=NativeObserver};
      window.MutationObserver=class extends NativeObserver {
        observe(target,options){
          super.observe(target,options);
          if(target===document.documentElement&&options.subtree&&options.childList&&options.characterData&&!options.attributes&&!tracked.has(this)){
            tracked.add(this);audit.observed++;audit.active++;
          }
        }
        disconnect(){super.disconnect();if(tracked.delete(this)){audit.disconnected++;audit.active--;}}
      };`);
    const report = await inspectInteractions(page);
    const audit = await page.evaluate(() => {
      const value = (window as unknown as { fieldObserverAudit: {
        observed: number; disconnected: number; active: number; restore(): void;
      } }).fieldObserverAudit;
      value.restore();
      return { observed: value.observed, disconnected: value.disconnected, active: value.active };
    });
    expect(report.coverage.fields[0].status).toBe(scenario.status);
    expect(audit).toEqual({ observed: 1, disconnected: 1, active: 0 });
  });
}
