import { test, expect } from '../tests/fixtures';
import fs from 'node:fs';
import path from 'node:path';
import { auditOverlay, auditVariantPicker } from '../tests/a11y-dynamic';
import { A11Y_CHECKS, auditA11yExtras, type A11yCheck } from '../tests/a11y-extras';
import AxeBuilder from '@axe-core/playwright';
import { HOMEPAGE_AXE_GROUPS, homepageAxeGroups } from '../tests/homepage-axe';
import { createRequire } from 'node:module';

const tailwind = fs.readFileSync(path.resolve(__dirname, '../web/tailwind.css'), 'utf8');

test('shared homepage axe rules retain separate scan findings and exclusions', async ({ page }) => {
  test.setTimeout(60000);
  await page.setContent(`<!doctype html><html lang="en"><head><title>Fixture</title><style>${tailwind}</style></head><body class="bg-white">
    <main><h1>Store</h1><h3>Skipped heading level</h3><img src="data:," id="missing-alt">
    <p class="text-[#999999]">Low contrast text</p>
    <button id="missing-name"></button><div id="chat"><button id="excluded"></button></div></main>
    </body></html>`);
  const excludes = ['[id*="chat"]', 'iframe'];
  const excludeSelectors = (builder: AxeBuilder) => {
    for (const selector of excludes) builder = builder.exclude(selector);
    return builder;
  };
  // Compare a candidate union to both existing scans on the same unchanged page.
  // withRules and withTags overwrite one another, so derive the union from axe's
  // own rule metadata instead of chaining those methods.
  const axe = createRequire(require.resolve('@axe-core/playwright'))('axe-core') as {
    getRules: () => { ruleId: string; tags: string[] }[];
  };
  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
  const wcagIds = axe
    .getRules()
    .filter(rule => rule.tags.some(tag => tags.includes(tag)))
    .map(rule => rule.ruleId);
  const targetedIds = Object.values(HOMEPAGE_AXE_GROUPS).flat() as readonly string[];
  const wcag = await excludeSelectors(new AxeBuilder({ page }).withTags(tags)).analyze();
  const union = await excludeSelectors(
    new AxeBuilder({ page }).withRules([...new Set([...wcagIds, ...targetedIds])]),
  ).analyze();
  const normalize = (violations: typeof wcag.violations) =>
    violations
      .map(({ id, impact, nodes }) => ({
        id,
        impact,
        nodes: nodes.map(({ target }) => target),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  expect(normalize(union.violations.filter(item => wcagIds.includes(item.id)))).toEqual(
    normalize(wcag.violations),
  );
  const shared = homepageAxeGroups(page, excludes);
  for (const group of Object.keys(HOMEPAGE_AXE_GROUPS) as Array<keyof typeof HOMEPAGE_AXE_GROUPS>) {
    const separate = await excludeSelectors(
      new AxeBuilder({ page }).withRules([...HOMEPAGE_AXE_GROUPS[group]]),
    ).analyze();
    const findings = await shared(group);
    const normalized = (violations: typeof findings) =>
      violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        nodes: nodes.map(({ target }) => target),
      }));
    expect(normalized(findings), group).toEqual(normalized(separate.violations));
    expect(
      normalize(
        union.violations.filter(item =>
          (HOMEPAGE_AXE_GROUPS[group] as readonly string[]).includes(item.id),
        ),
      ),
      group,
    ).toEqual(normalize(separate.violations));
    if (group === 'images') expect(findings.map(item => item.id)).toContain('image-alt');
    if (group === 'names') {
      expect(findings.map(item => item.id)).toContain('button-name');
      expect(findings.flatMap(item => item.nodes.flatMap(node => node.target))).not.toContain(
        '#excluded',
      );
    }
    if (group === 'headings') expect(findings.map(item => item.id)).toContain('heading-order');
    if (group === 'contrast') expect(findings.map(item => item.id)).toContain('color-contrast');
  }
  // A later observation of a changed document is not equivalent to a cached scan.
  await page.locator('#missing-name').evaluate(button => button.setAttribute('aria-label', 'Buy'));
  const later = await excludeSelectors(
    new AxeBuilder({ page }).withRules([...HOMEPAGE_AXE_GROUPS.names]),
  ).analyze();
  const missingButton = (violations: typeof later.violations) =>
    violations.some(item =>
      item.nodes.some(node => node.target.some(target => target === '#missing-name')),
    );
  expect(missingButton(await shared('names'))).toBe(true);
  expect(missingButton(later.violations)).toBe(false);
});

const good = `<!doctype html><html lang="bg"><head><title>Добра страница</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>a:focus-visible,button:focus-visible{outline:3px solid #005fcc}</style></head><body>
<a href="#content">Към съдържанието</a>
<header><nav aria-label="Основна"><a href="/a">Начало</a><a href="/b">Каталог</a></nav></header>
<main id="content"><h1>Магазин</h1><a href="/p" aria-label="Прочети повече за продукта">Прочети повече</a>
<button aria-label="Добави в количката">Добави</button></main>
<footer><nav aria-label="Футър"><a href="/c">Контакти</a></nav></footer></body></html>`;

const bad = `<!doctype html><html lang="en"><head><title>Bad</title>
<meta name="viewport" content="width=device-width, user-scalable=no">
<style>a:focus,button:focus{outline:none}a,button{display:block}body{min-width:900px}</style></head><body>
<a href="#nowhere">Skip to content</a>
<nav><a href="/a">Home</a></nav><nav><a href="/b">Shop</a></nav>
<div><a href="/p">Read more</a><a href="/q" tabindex="3">Details</a>
<button aria-label="Buy now">Add</button></div></body></html>`;

test('candidate WCAG and targeted union matches independent scans on stable pages', async ({
  page,
}) => {
  test.setTimeout(120000);
  const axe = createRequire(require.resolve('@axe-core/playwright'))('axe-core') as {
    getRules: () => { ruleId: string; tags: string[] }[];
  };
  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
  const wcagIds = axe
    .getRules()
    .filter(rule => rule.tags.some(tag => tags.includes(tag)))
    .map(rule => rule.ruleId);
  const groups = Object.values(HOMEPAGE_AXE_GROUPS);
  const allIds = [...new Set([...wcagIds, ...groups.flat()])];
  const normalize = (violations: Awaited<ReturnType<AxeBuilder['analyze']>>['violations']) =>
    violations
      .map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map(({ target }) => target) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  for (const [label, html] of [
    ['good', good],
    ['bad', bad],
  ] as const) {
    await page.setContent(html);
    const separateStart = Date.now();
    const wcag = await new AxeBuilder({ page }).withTags(tags).analyze();
    const targeted = await new AxeBuilder({ page }).withRules(groups.flat()).analyze();
    const separateMs = Date.now() - separateStart;
    const unionStart = Date.now();
    const union = await new AxeBuilder({ page }).withRules(allIds).analyze();
    const unionMs = Date.now() - unionStart;
    expect(normalize(union.violations.filter(item => wcagIds.includes(item.id))), label).toEqual(
      normalize(wcag.violations),
    );
    for (const rules of groups) {
      const selected = (items: typeof union.violations) =>
        normalize(items.filter(item => (rules as readonly string[]).includes(item.id)));
      expect(selected(union.violations), label).toEqual(selected(targeted.violations));
    }
    console.log(`axe fixture ${label}: separate ${separateMs}ms; union ${unionMs}ms`);
  }
});

test('targeted scans retry each group independently after a shared inspector failure', async ({
  page,
}) => {
  await page.setContent(bad);
  const original = AxeBuilder.prototype.analyze;
  let calls = 0;
  AxeBuilder.prototype.analyze = function (...args) {
    calls++;
    if (calls === 1) return Promise.reject(new Error('owned shared scan failure'));
    return original.apply(this, args);
  };
  try {
    const shared = homepageAxeGroups(page, []);
    await shared('images');
    await shared('names');
    expect(calls).toBe(3);
  } finally {
    AxeBuilder.prototype.analyze = original;
  }
});

test('good page has no extra accessibility problems; bad page trips every static check', async ({
  page,
}) => {
  await page.route('**/*', route =>
    route.fulfill({
      contentType: 'text/html',
      body: route.request().url().includes('bad') ? bad : good,
    }),
  );
  await page.goto('http://127.0.0.1:45993/good');
  const ok = await auditA11yExtras(page, 'bg-BG');
  expect(ok).toEqual(Object.fromEntries(Object.keys(A11Y_CHECKS).map(k => [k, []])));

  await page.goto('http://127.0.0.1:45993/bad');
  const broken = await auditA11yExtras(page, 'bg-BG');
  for (const check of [
    'landmarks',
    'skipLinks',
    'language',
    'zoom',
    'tabindex',
    'linkPurpose',
    'labelInName',
    'focusVisible',
    'reflow',
  ] as A11yCheck[])
    expect(broken[check].length, check).toBeGreaterThan(0);
});

const overlayPage = (
  good: boolean,
) => `<!doctype html><html lang="en"><head><title>Overlay</title><style>a,button,input{min-width:44px;min-height:44px;display:inline-block;margin:4px}</style></head><body>
<header><button id="open" aria-expanded="false">Menu</button></header>
<main><h1>Shop</h1>
<fieldset><legend>Size</legend>
<label><input type="radio" name="size" value="s" checked> Small</label>
<label><input type="radio" name="size" value="m"> Medium</label></fieldset>
<div ${good ? '' : 'data-bad'}><label><input type="radio" name="color" value="r" checked> Red</label>
<label><input type="radio" name="color" value="g"> Green</label></div></main>
<div id="dlg" role="dialog" aria-modal="true" ${good ? 'aria-label="Menu"' : ''} hidden>
<a href="#a" id="first">One</a><a href="#b">Two</a></div>
<script>
const open=document.getElementById('open'),dlg=document.getElementById('dlg');
open.addEventListener('click',()=>{dlg.hidden=false;${good ? "open.setAttribute('aria-expanded','true');" : ''}${good ? "document.getElementById('first').focus();" : ''}});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&${good}){dlg.hidden=true;open.setAttribute('aria-expanded','false');open.focus();}
  if(e.key==='Tab'&&${good}&&!dlg.hidden){const l=[...dlg.querySelectorAll('a')];const i=l.indexOf(document.activeElement);
    e.preventDefault();l[(i+(e.shiftKey?-1:1)+l.length)%l.length].focus();}
});

</script></body></html>`;

test('overlay and variant audits pass a well-built page and flag a broken one', async ({
  page,
}) => {
  for (const good of [true, false]) {
    await page.route('**/*', route =>
      route.fulfill({ contentType: 'text/html', body: overlayPage(good) }),
    );
    await page.goto(`http://127.0.0.1:45993/${good ? 'good' : 'bad'}-overlay`);
    const overlay = await auditOverlay(page, page.locator('#open'));
    const variants = await auditVariantPicker(page);
    expect(overlay.applicable).toBe(true);
    if (good) {
      expect(overlay.problems).toEqual([]);
      expect(variants.problems.filter(p => p.includes('Option group "size"'))).toEqual([]);
    } else {
      expect(overlay.problems.join('\n')).toMatch(/aria-expanded/);
      expect(overlay.problems.join('\n')).toMatch(/accessible name/);
      expect(overlay.problems.join('\n')).toMatch(/Focus did not move/);
      expect(overlay.problems.join('\n')).toMatch(/Escape/);
    }
    expect(variants.problems.some(p => p.includes('Option group "color"'))).toBe(
      !good ? true : true,
    );
    await page.unroute('**/*');
  }
});

test('native modal dialogs and popovers work without redundant ARIA or custom focus traps', async ({
  page,
}) => {
  for (const kind of ['dialog', 'popover']) {
    await page.route('**/*', route =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><title>Native overlay</title></head><body>
        <header><button id="open" ${kind === 'popover' ? 'popovertarget="native"' : ''}>Menu</button></header>
        <main><h1>Shop</h1></main>
        ${
          kind === 'dialog'
            ? '<dialog id="native" aria-labelledby="title"><h2 id="title">Menu</h2><form method="dialog"><button autofocus>Close</button></form></dialog>'
            : '<div id="native" popover><button popovertarget="native" popovertargetaction="hide">Close menu</button></div>'
        }
        ${kind === 'dialog' ? '<script>document.getElementById("open").onclick=()=>document.getElementById("native").showModal()</script>' : ''}
        </body></html>`,
      }),
    );
    await page.goto(`http://127.0.0.1:45993/native-${kind}`);
    const result = await auditOverlay(page, page.locator('#open'));
    expect(result.applicable, kind).toBe(true);
    expect(result.problems, kind).toEqual([]);
    await page.unroute('**/*');
  }
});

test('declarative dialog controls respect developer dismissal policy and light-dismiss boundaries', async ({
  page,
}) => {
  for (const policy of ['any', 'none', 'manual']) {
    await page.route('**/*', route =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><title>Policy fixture</title><style>${tailwind}</style></head><body>
      <main><h1>Shop</h1><button id="open" ${policy === 'manual' ? 'popovertarget="dlg"' : 'commandfor="dlg" command="show-modal"'}>Menu</button></main>
      ${policy === 'manual' ? '<div id="dlg" popover="manual"><button popovertarget="dlg" popovertargetaction="hide">Close</button></div>' : `<dialog id="dlg" class="m-auto p-6" closedby="${policy}" aria-label="Menu"><form method="dialog"><button>Close</button></form></dialog>`}
      <script>const dlg=document.getElementById('dlg');if(!('commandForElement' in HTMLButtonElement.prototype)&&${policy !== 'manual'})document.getElementById('open').onclick=()=>dlg.showModal();if(${policy === 'none'})dlg.addEventListener('cancel',e=>e.preventDefault());</script>
      </body></html>`,
      }),
    );
    await page.goto('http://127.0.0.1:45993/' + policy);
    const result = await auditOverlay(page, page.locator('#open'));
    expect(result.problems, policy).toEqual([]);
    if (policy === 'any')
      expect(result.observations?.lightDismiss).toMatch(/outside-click|native-unsupported/);
    else expect(result.observations?.dismissal).toContain('developer-controlled');
    await page.unroute('**/*');
  }
});

test('menu arrow navigation is verified rather than inferred from menu roles', async ({ page }) => {
  for (const working of [true, false]) {
    await page.route('**/*', route =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><head><title>Menu fixture</title><style>${tailwind}</style></head><body><main><h1>Shop</h1><button id="open">Menu</button></main>
      <div id="dlg" role="dialog" aria-modal="true" aria-label="Actions" hidden><div id="menu" role="menu" aria-label="Actions"><button class="min-h-8 min-w-8" role="menuitem">One</button><button class="min-h-8 min-w-8" role="menuitem">Two</button></div></div>
      <script>const trigger=document.getElementById('open'),dlg=document.getElementById('dlg'),items=[...document.querySelectorAll('[role=menuitem]')];trigger.onclick=()=>{dlg.hidden=false;items[0].focus()};document.addEventListener('keydown',e=>{if(dlg.hidden)return;let i=items.indexOf(document.activeElement);if(e.key==='Tab'){e.preventDefault();items[(i+(e.shiftKey?-1:1)+2)%2].focus()}if(e.key==='ArrowDown'&&${working}){e.preventDefault();items[(i+1)%2].focus()}if(e.key==='Escape'){dlg.hidden=true;trigger.focus()}});</script></body></html>`,
      }),
    );
    await page.goto('http://127.0.0.1:45993/menu');
    const result = await auditOverlay(page, page.locator('#open'));
    if (working) expect(result.problems).toEqual([]);
    else expect(result.problems.join('\n')).toContain('Menu arrow navigation');
    await page.unroute('**/*');
  }
});
