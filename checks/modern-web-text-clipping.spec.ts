import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../tests/fixtures';
import { inspectTextClipping } from '../tests/modern-web-text-clipping';
import { inspectPresentation } from '../tests/modern-web-presentation';

const css = fs.readFileSync(path.resolve(__dirname, '../web/tailwind.css'), 'utf8');
const examples = [
  {
    name: 'horizontal heading',
    markup:
      '<div class="w-24 overflow-hidden"><h1 class="w-72 whitespace-nowrap text-base">Private long Bulgarian заглавие за продукт</h1></div>',
    clipped: true,
  },
  {
    name: 'vertical heading',
    markup:
      '<div class="h-4 overflow-hidden"><h2 class="text-base leading-8">Private заглавие</h2></div>',
    clipped: true,
  },
  {
    name: 'action link',
    markup:
      '<div class="w-24 overflow-hidden"><a class="block w-72 whitespace-nowrap" href="/private-target">Private product action label</a></div>',
    clipped: true,
  },
  {
    name: 'wrapping',
    markup:
      '<div class="w-24 overflow-hidden"><h1 class="break-all text-base">Private long Bulgarian заглавие за продукт</h1></div>',
    clipped: false,
  },
  {
    name: 'scrollable alternative',
    markup:
      '<div class="w-24 overflow-auto"><h1 class="w-72 whitespace-nowrap">Private product heading with scroll</h1></div>',
    clipped: false,
    unknown: true,
  },
  {
    name: 'hidden ancestor',
    markup:
      '<div aria-hidden="true" class="w-24 overflow-hidden"><h1 class="w-72 whitespace-nowrap">Private invisible heading</h1></div>',
    clipped: false,
  },
  {
    name: 'decorative text in button',
    markup:
      '<div class="w-24 overflow-hidden"><button type="button" class="block w-72 whitespace-nowrap" aria-label="Open"><span aria-hidden="true">Private decorative text</span></button></div>',
    clipped: false,
  },
  {
    name: 'transformed unknown',
    markup:
      '<div class="w-24 overflow-hidden translate-x-1"><h1 class="w-72 whitespace-nowrap">Private transformed heading</h1></div>',
    clipped: false,
    unknown: true,
  },
] as const;

for (const example of examples) {
  test(`text clipping geometry: ${example.name}`, async ({ page }, info) => {
    let requests = 0;
    await page.route('**/*', route => {
      requests++;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="bg"><head><title>Local text fixture</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-white text-slate-900"><main class="space-y-4 p-4">${example.markup}</main></body></html>`,
      });
    });
    await page.goto('http://127.0.0.1:45996/text-clipping');
    if (example.name === 'horizontal heading' || example.name === 'wrapping')
      await expect(page.locator('h1')).toContainText('заглавие');
    const before = {
      requests,
      html: await page.content(),
      focus: await page.evaluate(() => document.activeElement?.tagName),
    };
    const report = await inspectTextClipping(page);
    expect(report.observations.length > 0, JSON.stringify(report)).toBe(example.clipped);
    if ('unknown' in example && example.unknown)
      expect(report.unverifiedCandidates).toBeGreaterThan(0);
    expect(JSON.stringify(report)).not.toMatch(/Private|заглавие|private-target/);
    expect(await page.content()).toEqual(before.html);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(before.focus);
    expect(requests).toBe(before.requests);
    if (
      ['horizontal heading', 'wrapping'].includes(example.name) &&
      ['Desktop Chrome', 'Mobile Chrome'].includes(info.project.name)
    )
      await page.screenshot({ path: info.outputPath('text-clipping.png'), fullPage: true });
  });
}

test('presentation reports clipped long text without recording it and restores viewport', async ({
  page,
}) => {
  await page.route('**/*', route =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="bg"><head><title>Local presentation fixture</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><main class="p-4"><div class="w-24 overflow-hidden"><h1 class="w-72 whitespace-nowrap">Private дълго заглавие за магазин</h1></div></main></body></html>`,
    }),
  );
  await page.goto('http://127.0.0.1:45996/text-presentation');
  const viewport = page.viewportSize();
  const before = await page.content();
  const report = await inspectPresentation(page);
  expect(report.findings.some(item => item.rule === 'presentation-text-fragment-clipped')).toBe(
    true,
  );
  expect(JSON.stringify(report)).not.toMatch(/Private|дълго заглавие/);
  expect(page.viewportSize()).toEqual(viewport);
  expect(await page.content()).toEqual(before);
});

test('sampling bounds do not silently certify the omitted headings', async ({ page }) => {
  await page.route('**/*', route =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><title>Local bounds</title><main>${'<h2>Heading</h2>'.repeat(55)}</main>`,
    }),
  );
  await page.goto('http://127.0.0.1:45996/text-bounds');
  const report = await inspectTextClipping(page);
  expect(report).toMatchObject({
    candidateCount: 55,
    sampled: 50,
    sampleTruncated: true,
    glyphVisibilityVerified: false,
  });
});

test('text-node budgets explicitly mark oversized and truncated samples', async ({ page }) => {
  const manyNodes = '<h2>' + '<span>word</span>'.repeat(11) + '</h2>';
  await page.route('**/*', route =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><title>Local bounds</title><main><h1>${'x'.repeat(8193)}</h1>${manyNodes.repeat(50)}</main>`,
    }),
  );
  await page.goto('http://127.0.0.1:45996/text-node-bounds');
  const report = await inspectTextClipping(page);
  expect(report.unverifiedCandidates).toBeGreaterThan(0);
  expect(report.nodeBudgetExhausted).toBe(true);
  expect(report.sampleTruncated).toBe(true);
  expect(report.sampled).toBeLessThan(50);
});

for (const mode of ['unchanged', 'replaced', 'mutated'] as const) {
  test(`text resizing ${mode === 'unchanged' ? 'reports new ancestor clipping' : `ignores ${mode} targets`}`, async ({
    page,
  }) => {
    await page.route('**/*', route =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en"><head><title>Local resize</title><style>${css}</style></head><body><main><div class="h-[28px] w-[280px] overflow-hidden"><h1 class="text-base leading-tight">A localized product heading</h1></div></main>
      ${mode !== 'unchanged' ? `<script>new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)if(n.tagName==='STYLE'&&n.textContent.includes('html{font-size:200%')){const h=document.querySelector('h1');${mode === 'replaced' ? 'h.replaceWith(h.cloneNode(true));' : "h.setAttribute('title','authored-change');"}}}).observe(document.head,{childList:true});</script>` : ''}</body></html>`,
      }),
    );
    await page.goto('http://127.0.0.1:45996/text-resize');
    const report = await inspectPresentation(page);
    const resize = report.findings.filter(
      item =>
        item.rule === 'presentation-text-fragment-clipped' &&
        item.evidence.probe === 'root-font-resize',
    );
    expect(resize.length > 0).toBe(mode === 'unchanged');
    expect(JSON.stringify(report)).not.toContain('localized product heading');
  });
}
