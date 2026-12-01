import { test, expect } from '../tests/fixtures';

// Owned fixtures only: neither right-click nor calibration screenshots run against merchants.
for (const alternate of [false, true])
  test(`context menu fixture observes right-click and keyboard alternative=${alternate}`, async ({ page }) => {
    await page.setContent(`<!doctype html><html lang="en"><title>Context calibration</title><body>
      <div id="item" tabindex="0">Item</div>
      ${alternate ? '<button id="open" type="button">Actions</button>' : ''}
      <div id="menu" role="menu" hidden><button type="button" role="menuitem">Action</button></div>
      <script>
        window.opens = []; window.actions = 0;
        const menu = document.getElementById('menu');
        document.getElementById('item').addEventListener('contextmenu', event => {
          event.preventDefault(); window.opens.push('contextmenu'); menu.hidden = false;
        });
        document.getElementById('open')?.addEventListener('click', () => {
          window.opens.push('button'); menu.hidden = false;
        });
        menu.addEventListener('click', () => window.actions++);
      </script></body></html>`);
    await page.locator('#item').click({ button: 'right' });
    await expect(page.locator('#menu')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { opens: string[] }).opens)).toEqual(['contextmenu']);
    await page.locator('#menu').evaluate(element => { (element as HTMLElement).hidden = true; });
    if (alternate) {
      await page.locator('#open').focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#menu')).toBeVisible();
      expect(await page.evaluate(() => (window as unknown as { opens: string[] }).opens)).toEqual(['contextmenu', 'button']);
    } else {
      await page.locator('#item').focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#menu')).toBeHidden();
    }
    expect(await page.evaluate(() => (window as unknown as { actions: number }).actions)).toBe(0);
  });

test('context calibration does not infer matching actions from matching labels', async ({ page }) => {
  await page.setContent(`<!doctype html><html lang="en"><title>Action ambiguity</title><body>
    <div id="item">Item</div><button id="open" type="button">Actions</button>
    <div id="right-menu" role="menu" hidden><button type="button" role="menuitem">Edit</button></div>
    <div id="button-menu" role="menu" hidden><button type="button" role="menuitem">Edit</button></div>
    <script>
      document.getElementById('item').addEventListener('contextmenu', event => { event.preventDefault(); document.getElementById('right-menu').hidden = false; });
      document.getElementById('open').addEventListener('click', () => { document.getElementById('button-menu').hidden = false; });
    </script></body></html>`);
  await page.locator('#item').click({ button: 'right' });
  await expect(page.locator('#right-menu')).toBeVisible();
  await page.locator('#right-menu').evaluate(element => { (element as HTMLElement).hidden = true; });
  await page.locator('#open').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#button-menu')).toBeVisible();
  expect(await page.locator('#right-menu button').textContent()).toBe(await page.locator('#button-menu button').textContent());
  expect(await page.locator('#right-menu button').evaluate((node, other) => node === other, await page.locator('#button-menu button').elementHandle())).toBe(false);
});

test('mask calibration distinguishes painted pixels from geometry and keyboard focus', async ({ page }, info) => {
  // Inline styles define the experimental masks precisely; no production styling is introduced.
  await page.setContent(`<!doctype html><html lang="en"><title>Mask calibration</title><body>
    <div id="scope" style="display:flow-root;width:220px;height:100px;background:white;mask-image:linear-gradient(black, transparent)">
      <button id="control" type="button" style="display:block;width:180px;height:30px;background:black;color:white">Action</button>
    </div></body></html>`);
  const scope = page.locator('#scope');
  const control = page.locator('#control');
  const before = await control.boundingBox();
  const mask = await scope.evaluate(element => getComputedStyle(element).maskImage);
  const clear = await control.screenshot({ animations: 'disabled' });
  await scope.screenshot({ path: info.outputPath('before.png'), animations: 'disabled' });
  await control.evaluate(element => { element.style.marginTop = '70px'; });
  const after = await control.boundingBox();
  const hidden = await control.screenshot({ animations: 'disabled' });
  await scope.screenshot({ path: info.outputPath('after.png'), animations: 'disabled' });
  expect(before?.width).toBeCloseTo(after!.width, 3);
  expect(before?.height).toBeCloseTo(after!.height, 3);
  expect(mask).toBe(await scope.evaluate(element => getComputedStyle(element).maskImage));
  expect(clear.equals(hidden)).toBe(false);
  await control.focus();
  await expect(control).toBeFocused();
});

test('scroll fade calibration retains keyboard access to offscreen controls', async ({ page }) => {
  // The mask models a scroll affordance; the fixture does not require the storefront to use one.
  await page.setContent(`<!doctype html><html lang="en"><title>Scroll fade calibration</title><body>
    <div id="scroller" style="width:180px;overflow-x:auto;mask-image:linear-gradient(to right,black 80%,transparent)">
      <div style="width:600px"><button type="button">First</button><button id="last" type="button" style="margin-left:350px">Last</button></div>
    </div></body></html>`);
  const scroller = page.locator('#scroller');
  expect(await scroller.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await page.locator('#last').focus();
  await expect(page.locator('#last')).toBeFocused();
  expect(await scroller.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
});
