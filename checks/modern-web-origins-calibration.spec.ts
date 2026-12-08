// Owned URL/message contracts only; never inject messages or redirect commands into a merchant page.
// Source: https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/security/validate-origins.md
import type { Page } from '@playwright/test';
import { test, expect } from '../tests/fixtures';

const trusted = 'https://app.example.test';
const candidates = [
  { name: 'exact tuple', value: trusted, allowed: true },
  { name: 'normalized uppercase host', value: 'https://APP.EXAMPLE.TEST', allowed: true },
  { name: 'explicit default port', value: 'https://app.example.test:443/path?token=private-origin-token', allowed: true },
  { name: 'zero-prefixed default port', value: 'https://app.example.test:0443', allowed: true },
  { name: 'path is separate from origin', value: 'https://app.example.test/private-path#private-fragment', allowed: true },
  { name: 'surrounding URL whitespace', value: '  https://app.example.test/path  ', allowed: true },
  { name: 'different port', value: 'https://app.example.test:8443', allowed: false },
  { name: 'scheme downgrade', value: 'http://app.example.test', allowed: false },
  { name: 'sibling subdomain', value: 'https://cdn.app.example.test', allowed: false },
  { name: 'hostname suffix spoof', value: 'https://app.example.test.attacker.test', allowed: false },
  { name: 'hostname prefix spoof', value: 'https://notapp.example.test', allowed: false },
  { name: 'userinfo spoof', value: 'https://app.example.test@attacker.test', allowed: false },
  { name: 'query text spoof', value: 'https://attacker.test/?next=https://app.example.test', allowed: false },
  { name: 'fragment text spoof', value: 'https://attacker.test/#https://app.example.test', allowed: false },
  { name: 'trusted blob origin', value: 'blob:https://app.example.test/fixture-id', allowed: true },
  { name: 'foreign blob origin', value: 'blob:https://attacker.test/fixture-id', allowed: false },
  { name: 'opaque data URL', value: 'data:text/plain,private-opaque-data', allowed: false },
  { name: 'about URL', value: 'about:blank', allowed: false },
  { name: 'script URL', value: 'javascript:void(0)', allowed: false },
  { name: 'opaque serialized null', value: 'null', allowed: false },
  { name: 'malformed URL', value: 'not an absolute URL', allowed: false },
  { name: 'relative path without a base', value: '/private-relative', allowed: false },
  { name: 'network path without a scheme', value: '//app.example.test/path', allowed: false },
  { name: 'file URL', value: 'file:///private-fixture', allowed: false },
  { name: 'trailing-dot host is a different tuple', value: 'https://app.example.test.', allowed: false },
  { name: 'different protocol', value: 'ftp://app.example.test', allowed: false },
];

async function blank(page: Page) {
  let requests = 0;
  await page.context().route('**/*', route => {
    requests++;
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><title>Owned origin parser</title><body><h1>Origin calibration</h1></body></html>' });
  });
  await page.goto('https://receiver.example.test/');
  return () => requests;
}

for (const preferNative of [false, true]) {
  for (const candidate of candidates) {
    test(`origin calibration ${preferNative ? 'native when available' : 'URL fallback'}: ${candidate.name}`, async ({ page }) => {
      const requests = await blank(page);
      const result = await page.evaluate(({ value, trusted, preferNative }) => {
        type OriginValue = { opaque: boolean; isSameOrigin(other: OriginValue): boolean };
        const NativeOrigin = (globalThis as unknown as { Origin?: { from(value: string): OriginValue } }).Origin;
        const nativeAvailable = typeof NativeOrigin?.from === 'function';
        const backend = preferNative && nativeAvailable ? 'native' : 'url';
        let allowed = false;
        try {
          if (backend === 'native') {
            const origin = NativeOrigin!.from(value);
            allowed = !origin.opaque && origin.isSameOrigin(NativeOrigin!.from(trusted));
          } else {
            const origin = new URL(value).origin;
            allowed = origin !== 'null' && origin === new URL(trusted).origin;
          }
        } catch { /* Invalid and opaque serialized origins fail closed. */ }
        return { allowed, backend, nativeAvailable, redirectsAttempted: false };
      }, { value: candidate.value, trusted, preferNative });
      expect(result.allowed).toBe(candidate.allowed);
      expect(result.backend).toBe(preferNative && result.nativeAvailable ? 'native' : 'url');
      expect(result.redirectsAttempted).toBe(false);
      expect(JSON.stringify(result)).not.toMatch(/private-|attacker|fixture-id/);
      expect(requests()).toBe(1);
    });
  }
}

type MessageObservation = { accepted: boolean; sourceMatch: boolean; originMatch: boolean; opaque: boolean; trusted: boolean };

for (const scenario of [
  { name: 'pinned tuple peer', sender: 'pinned', expected: 'pinned', opaque: false, accepted: true, sourceMatch: true, originMatch: true },
  { name: 'same-origin sibling is not pinned peer', sender: 'sibling', expected: 'pinned', opaque: false, accepted: false, sourceMatch: false, originMatch: true },
  { name: 'expected source with foreign origin', sender: 'foreign', expected: 'foreign', opaque: false, accepted: false, sourceMatch: true, originMatch: false },
  { name: 'pinned opaque peer', sender: 'opaque-a', expected: 'opaque-a', opaque: true, accepted: true, sourceMatch: true, originMatch: false },
  { name: 'two serialized null origins are different peers', sender: 'opaque-b', expected: 'opaque-a', opaque: true, accepted: false, sourceMatch: false, originMatch: false },
]) {
  test(`owned postMessage: ${scenario.name}`, async ({ page }) => {
    let escapedRequests = 0;
    const child = `<script>addEventListener('message',event=>{if(event.source===parent&&event.origin==='https://receiver.example.test'&&event.data?.type==='fixture-emit')parent.postMessage({type:'fixture-result',value:'private-message-value'},'https://receiver.example.test');});</script>`;
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url());
      if (!['receiver.example.test', 'peer.example.test', 'peer.example.test.attacker.test'].includes(url.hostname)) {
        escapedRequests++;
        return route.abort('blockedbyclient');
      }
      if (url.hostname !== 'receiver.example.test')
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><title>Owned peer</title><body>${child}</body></html>` });
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><title>Owned receiver</title></head><body><h1>Message calibration</h1>
        <iframe id="pinned" title="Pinned peer" src="https://peer.example.test/pinned"></iframe>
        <iframe id="sibling" title="Sibling peer" src="https://peer.example.test/sibling"></iframe>
        <iframe id="foreign" title="Foreign peer" src="https://peer.example.test.attacker.test/foreign"></iframe>
        <iframe id="opaque-a" title="Opaque peer A" sandbox="allow-scripts" srcdoc="${child.replace(/"/g, '&quot;')}"></iframe>
        <iframe id="opaque-b" title="Opaque peer B" sandbox="allow-scripts" srcdoc="${child.replace(/"/g, '&quot;')}"></iframe>
        <script>
          const expectedWindow=document.getElementById(${JSON.stringify(scenario.expected)}).contentWindow;
          window.fixtureMessages=[];
          addEventListener('message',event=>{
            if(event.data?.type!=='fixture-result')return;
            const sourceMatch=event.source===expectedWindow;
            let originMatch=false;
            try{const origin=new URL(event.origin).origin;originMatch=origin!=='null'&&origin==='https://peer.example.test';}catch{}
            const opaque=event.origin==='null';
            window.fixtureMessages.push({accepted:sourceMatch&&(${scenario.opaque} ? opaque : originMatch),sourceMatch,originMatch,opaque,trusted:event.isTrusted});
          });
        </script></body></html>` });
    });
    await page.goto('https://receiver.example.test/');
    await page.locator('#' + scenario.sender).evaluate(frame => {
      // The bootstrap contains no secrets; opaque peers need '*', then the receiver pins source identity.
      (frame as HTMLIFrameElement).contentWindow!.postMessage({ type: 'fixture-emit' }, '*');
    });
    const messages = () => page.evaluate(() => (window as unknown as { fixtureMessages: MessageObservation[] }).fixtureMessages);
    await expect.poll(async () => (await messages()).length).toBe(1);
    expect(await messages()).toEqual([{ accepted: scenario.accepted, sourceMatch: scenario.sourceMatch,
      originMatch: scenario.originMatch, opaque: scenario.opaque, trusted: true }]);
    expect(JSON.stringify(await messages())).not.toContain('private-message-value');
    expect(escapedRequests).toBe(0);
  });
}
