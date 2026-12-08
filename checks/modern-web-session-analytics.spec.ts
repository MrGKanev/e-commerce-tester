// Owned fallback calibration, with synthetic lifecycle events; no native fetchLater/OS exit delivery claim.
// Source: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/performance/full-session-analytics.md
// https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/privacy/privacy.md
import type { Page } from '@playwright/test';
import { test, expect } from '@playwright/test';

type Mode = 'working' | 'ignores-abort' | 'beacon-declined' | 'beacon-throws' | 'quota-error' | 'request-fails';
type Payload = { revision: number; eventCount: number; total: number };
type Info = { pendingEvents: number; revision: number; consent: boolean; fallbackCalls: number;
  scheduleFailed: boolean; nativeFetchLaterPresent: boolean; serverDeliveryVerified: false };

async function fixture(page: Page, mode: Mode = 'working') {
  const requests: Array<{ method: string; payload: Payload }> = [];
  await page.context().route('**/*', route => {
    const request = route.request();
    if (request.url() === 'https://fixture.test/telemetry') {
      requests.push({ method: request.method(), payload: JSON.parse(request.postData() || '{}') });
      return mode === 'request-fails' ? route.abort('failed') : route.fulfill({ status: 204 });
    }
    if (request.url() !== 'https://fixture.test/' || request.method() !== 'GET') return route.abort('blockedbyclient');
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><title>Owned session fallback</title></head><body><h1>Session calibration</h1><script>
      const mode=${JSON.stringify(mode)};let visibility='visible',consent=false,entries=[],revision=0,controller=null;
      let fallbackCalls=0,scheduleFailed=false;
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
      function fixtureFetchLater(url,init){
        if(mode==='quota-error')throw new DOMException('Owned scheduling failure','QuotaExceededError');
        let activated=false;
        const destroy=()=>{document.removeEventListener('visibilitychange',onVisibility);removeEventListener('pagehide',send);init.signal.removeEventListener('abort',onAbort);};
        const onAbort=()=>{if(mode!=='ignores-abort')destroy();};
        const send=()=>{
          if(activated||(init.signal.aborted&&mode!=='ignores-abort'))return;
          destroy();
          let queued=false;
          try{if(mode==='beacon-throws')throw new Error('Owned beacon failure');queued=mode!=='beacon-declined'&&navigator.sendBeacon(url,init.body);}catch{}
          if(!queued){fallbackCalls++;fetch(url,{method:'POST',body:init.body,keepalive:true,headers:{'content-type':'application/json'}}).catch(()=>{});}
          activated=true;
        };
        const onVisibility=()=>{if(document.visibilityState==='hidden')send();};
        if(init.signal.aborted)return{get activated(){return activated;}};
        document.addEventListener('visibilitychange',onVisibility);addEventListener('pagehide',send);
        init.signal.addEventListener('abort',onAbort,{once:true});
        if(document.visibilityState==='hidden')queueMicrotask(send);
        return{get activated(){return activated;}};
      }
      function schedule(){
        if(!consent||!entries.length)return;
        controller?.abort();controller=new AbortController();
        const body=JSON.stringify({revision,eventCount:entries.length,total:entries.reduce((a,b)=>a+b,0)});
        try{fixtureFetchLater('/telemetry',{method:'POST',body,signal:controller.signal});}
        catch{scheduleFailed=true;}
      }
      window.sessionFixture={
        accept(){consent=true;schedule();},
        reject(){consent=false;controller?.abort();entries=[];},
        record(value){if(!consent||typeof value!=='number'||!Number.isFinite(value))return false;entries.push(value);revision++;schedule();return true;},
        visibility(value){visibility=value;document.dispatchEvent(new Event('visibilitychange'));},
        hide(persisted=false){dispatchEvent(new PageTransitionEvent('pagehide',{persisted}));},
        restore(){visibility='visible';dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));},
        info(){return{pendingEvents:entries.length,revision,consent,fallbackCalls,scheduleFailed,nativeFetchLaterPresent:'fetchLater'in globalThis,serverDeliveryVerified:false};}
      };
    </script></body></html>` });
  });
  await page.goto('https://fixture.test/');
  return requests;
}

type SessionFixture = { accept(): void; reject(): void; record(value: unknown): boolean;
  visibility(value: 'visible' | 'hidden'): void; hide(persisted?: boolean): void; restore(): void; info(): Info };
async function info(page: Page) {
  return page.evaluate(() => (window as unknown as { sessionFixture: SessionFixture }).sessionFixture.info());
}

test('owned session: no-consent events are neither retained nor sent', async ({ page }) => {
  const requests = await fixture(page);
  const recorded = await page.evaluate(() => {
    const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture;
    const recorded = fixture.record(10); fixture.visibility('hidden'); fixture.hide(); return recorded;
  });
  expect(recorded).toBe(false);
  expect(await info(page)).toMatchObject({ pendingEvents: 0, revision: 0, consent: false });
  expect(requests).toEqual([]);
});

test('owned session: accepting without data does not queue an empty beacon', async ({ page }) => {
  const requests = await fixture(page);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.hide(); });
  expect(requests).toEqual([]);
  expect(await info(page)).toMatchObject({ pendingEvents: 0, consent: true });
});

test('owned session: visible work stays queued without an eager request', async ({ page }) => {
  const requests = await fixture(page);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(3); });
  expect(requests).toEqual([]);
  expect(await info(page)).toMatchObject({ pendingEvents: 1, revision: 1 });
});

test('owned session: hidden transition sends the latest minimized snapshot', async ({ page }) => {
  const requests = await fixture(page);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(3); fixture.record(4); fixture.visibility('hidden'); });
  await expect.poll(() => requests.length).toBe(1);
  expect(requests).toEqual([{ method: 'POST', payload: { revision: 2, eventCount: 2, total: 7 } }]);
  expect(await info(page)).toMatchObject({ serverDeliveryVerified: false });
});

test('owned session: a visible visibilitychange does not flush the queue', async ({ page }) => {
  const requests = await fixture(page);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(3); fixture.visibility('visible'); });
  expect(requests).toEqual([]);
  await page.evaluate(() => (window as unknown as { sessionFixture: SessionFixture }).sessionFixture.visibility('hidden'));
  await expect.poll(() => requests.length).toBe(1);
});

for (const hideFirst of [false, true])
  test(`owned session: hidden/pagehide order hide-first=${hideFirst} dispatches once`, async ({ page }) => {
    const requests = await fixture(page);
    await page.evaluate(hideFirst => {
      const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture;
      fixture.accept(); fixture.record(2);
      if (hideFirst) { fixture.hide(); fixture.visibility('hidden'); }
      else { fixture.visibility('hidden'); fixture.hide(); }
    }, hideFirst);
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0].payload).toEqual({ revision: 1, eventCount: 1, total: 2 });
  });

test('owned session: scheduling while already hidden flushes after synchronous updates', async ({ page }) => {
  const requests = await fixture(page);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.visibility('hidden'); fixture.accept(); fixture.record(1); fixture.record(2); });
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0].payload).toEqual({ revision: 2, eventCount: 2, total: 3 });
});

for (const mode of ['working', 'ignores-abort'] as const)
  test(`owned session: superseded snapshots with ${mode} abort behavior`, async ({ page }) => {
    const requests = await fixture(page, mode);
    await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(1); fixture.record(2); fixture.record(3); fixture.hide(); });
    await expect.poll(() => requests.length).toBe(mode === 'working' ? 1 : 3);
    expect(requests.map(item => item.payload.revision).sort((a, b) => a - b)).toEqual(mode === 'working' ? [3] : [1, 2, 3]);
  });

test('owned session: revocation aborts pending delivery and clears collected counters', async ({ page }) => {
  const requests = await fixture(page);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(5); fixture.reject(); fixture.hide(); });
  expect(requests).toEqual([]);
  expect(await info(page)).toMatchObject({ consent: false, pendingEvents: 0 });
});

test('owned session: records after revocation are ignored', async ({ page }) => {
  const requests = await fixture(page);
  const recorded = await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(5); fixture.reject(); const result=fixture.record(10); fixture.visibility('hidden'); return result; });
  expect(recorded).toBe(false);
  expect(requests).toEqual([]);
  expect(await info(page)).toMatchObject({ revision: 1, pendingEvents: 0 });
});

for (const mode of ['beacon-declined', 'beacon-throws'] as const)
  test(`owned session: ${mode} falls back to one keepalive request`, async ({ page }) => {
    const requests = await fixture(page, mode);
    await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(6); fixture.hide(); });
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toEqual({ method: 'POST', payload: { revision: 1, eventCount: 1, total: 6 } });
    expect(await info(page)).toMatchObject({ fallbackCalls: 1, serverDeliveryVerified: false });
  });

test('owned session: scheduling exception stays unverified and retains the snapshot', async ({ page }) => {
  const requests = await fixture(page, 'quota-error');
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(1); fixture.hide(); });
  expect(requests).toEqual([]);
  expect(await info(page)).toMatchObject({ scheduleFailed: true, pendingEvents: 1, serverDeliveryVerified: false });
});

test('owned session: an observed failed request does not establish server delivery', async ({ page }) => {
  const requests = await fixture(page, 'request-fails');
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(1); fixture.hide(); });
  await expect.poll(() => requests.length).toBe(1);
  expect(await info(page)).toMatchObject({ serverDeliveryVerified: false });
});

test('owned session: synthetic pageshow retains counters and later work uses a newer revision', async ({ page }) => {
  const requests = await fixture(page);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); fixture.record(1); fixture.hide(true); });
  await expect.poll(() => requests.length).toBe(1);
  await page.evaluate(() => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.restore(); fixture.record(2); fixture.hide(); });
  await expect.poll(() => requests.length).toBe(2);
  expect(requests.map(item => item.payload)).toEqual([
    { revision: 1, eventCount: 1, total: 1 }, { revision: 2, eventCount: 2, total: 3 },
  ]);
});

for (const [name, value] of [['string', 'private-event-value'], ['object', { token: 'private-token' }], ['infinite', Infinity]] as const)
  test(`owned session: ${name} input is not collected into telemetry`, async ({ page }) => {
    const requests = await fixture(page);
    const recorded = await page.evaluate(value => { const fixture = (window as unknown as { sessionFixture: SessionFixture }).sessionFixture; fixture.accept(); const recorded=fixture.record(value); fixture.hide(); return recorded; }, value);
    expect(recorded).toBe(false);
    expect(requests).toEqual([]);
    expect(await info(page)).toMatchObject({ pendingEvents: 0, revision: 0 });
    expect(JSON.stringify(await info(page))).not.toMatch(/private-/);
  });
