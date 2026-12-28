import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launchBrowser } from '../scripts/lib/cdp.mjs';
import { sameEditorSurface, factsSheetOpen, factsActionInRegion, inspectOpenFacts, factsDismissed, factsFocusReturned, continueAfterFacts } from '../scripts/lib/orientation-facts.mjs';

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ width: 1024, height: 480, mobile: true });
  await test('orientation detects a remounted editor even when its style and window survive', async () => {
    const result = await page.eval(`(() => {
      document.body.innerHTML = '<div class="desk-surface"><div data-deck><figure data-edition="classic"></figure></div></div>';
      window.__orientationJourney = {};
      const surface = document.querySelector('[data-deck]').closest('.desk-surface');
      const same = () => (${sameEditorSurface.toString()})(document, surface);
      const original = same();
      surface.replaceWith(surface.cloneNode(true));
      const replaced = same();
      const edition = document.querySelector('[data-deck] figure').dataset.edition;
      const samePage = !!window.__orientationJourney;
      document.body.append(surface);
      const oldStillConnected = same();
      document.querySelector('[data-deck]').remove();
      const currentIsOriginal = same();
      surface.querySelector('[data-deck]').remove();
      return { original, replaced, edition, samePage, oldStillConnected, currentIsOriginal, noDeck: same() };
    })()`);
    assert.deepEqual(result, { original: true, replaced: false, edition: 'classic', samePage: true, oldStillConnected: false, currentIsOriginal: true, noDeck: false });
  });
  await test('inspector controls fit their column at each desktop width', async () => {
    const css = readFileSync(new URL('../src/customer/studio/editor/Editor.module.css', import.meta.url), 'utf8');
    await page.eval(`(() => {
      document.head.innerHTML = '<style>*{box-sizing:border-box} body{margin:0}</style>';
      const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
      document.body.innerHTML = '<div class="desk"><div style="min-width:985px"></div><div class="deskGrid"><aside class="rail"></aside><main class="deskCentre"></main><aside class="inspector"><div class="inspBody"><div class="inspectorScroll"><button style="width:100%">Facts</button></div></div></aside></div></div>';
    })()`);
    for (const [deskWidth, expectedWidth] of [[956, 320], [959, 320], [960, 340], [1279, 340], [1280, 380]]) {
      const { desk, grid, inspector, button } = await page.eval(`(() => {
        const desk = document.querySelector('.desk');
        desk.style.width = '${deskWidth}px';
        const bounds = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { desk: bounds('.desk'), grid: bounds('.deskGrid'), inspector: bounds('.inspector'), button: bounds('button') };
      })()`);
      const label = `${deskWidth}px desk`;
      assert.equal(grid.right, desk.right, `${label}: grid right edge`);
      assert.equal(inspector.width, expectedWidth, `${label}: inspector width`);
      assert.equal(inspector.right, desk.right, `${label}: inspector right edge`);
      assert.ok(button.left >= inspector.left && button.right <= inspector.right,
        `${label}: button [${button.left}, ${button.right}] outside inspector [${inspector.left}, ${inspector.right}]`);
    }
  });
  await test('Facts sheet requires its accessible name and a fact action', async () => {
    const result = await page.eval(`(() => {
      document.body.innerHTML = '<section role="dialog" aria-labelledby="title"><h2 id="title">Versions</h2><button aria-label="Version one">Version</button></section>';
      const dialog = document.querySelector('section'), button = dialog.querySelector('button'); button.focus();
      const open = ${factsSheetOpen.toString()}, action = ${factsActionInRegion.toString()};
      const wrong = [open(document), action(document, dialog, button)];
      document.querySelector('#title').textContent = 'Facts';
      const other = [open(document), action(document, dialog, button)];
      button.setAttribute('aria-label', 'Fix Date');
      return {wrong, other, fact: action(document, dialog, button)};
    })()`);
    assert.deepEqual(result, { wrong: [false, false], other: [true, false], fact: true });
  });
  await test('only an enabled fact action inside the saved panel counts', async () => {
    await page.eval(`
      document.body.innerHTML = '<section role="region" aria-label="Facts"><button aria-label="Help">Help</button></section><button aria-label="Fix Date">Fix</button>';
      window.__factsRegion = document.querySelector('section');
      window.__factsRegion.firstElementChild.focus();
    `);
    const action = () => page.eval(`(${factsActionInRegion.toString()})(document, window.__factsRegion, document.activeElement)`);
    assert.equal(await action(), false);
    await page.key('Tab');
    assert.equal(await action(), false);
    await page.eval(`
      window.__factsRegion.append(document.activeElement);
      window.__factsRegion.lastElementChild.focus();
      document.activeElement.setAttribute('aria-disabled', 'true');
    `);
    assert.equal(await action(), false);
    await page.eval("document.activeElement.removeAttribute('aria-disabled')");
    assert.equal(await action(), true);
  });
  for (const [layout, width, height, attrs] of [
    ['sheet', 480, 1024, 'role="dialog" aria-labelledby="title"'],
    ['panel', 1024, 480, 'role="region" aria-label="Facts"'],
  ]) {
    await test(`Facts ${layout} rejects a clipped or transparent Fix even before a visible action`, async () => {
      await page.resize(width, height, 1, true);
      await page.eval(`
        document.head.innerHTML = '<meta name="viewport" content="width=device-width, initial-scale=1">';
        document.body.innerHTML = '<section ${attrs}><h2 id="title">Facts</h2><button>Start</button><div style="overflow:clip"><button aria-label="Fix Date">Fix</button></div><button aria-label="Add Venue">Add</button></section>';
        window.__factsRegion = document.querySelector('section');
      `);
      for (const [clipHeight, opacity, expected] of [[0, 1, false], [30, 0, false], [10, 1, true]]) {
        await page.eval(`
          document.querySelector('div').style.height = '${clipHeight}px';
          document.querySelector('div').style.opacity = ${opacity};
          document.querySelector('button').focus();
        `);
        const { control } = await inspectOpenFacts(page);
        assert.equal(await page.eval('document.activeElement.textContent'), 'Fix');
        assert.equal(control, expected, `${clipHeight}px high, opacity ${opacity}`);
      }
    });
  }
  await test('open Facts sheet reports a control crossing the screen edge alongside a visible Fix', async () => {
    await page.resize(480, 1024, 1, true);
    await page.eval(`
      document.head.innerHTML = '<meta name="viewport" content="width=device-width, initial-scale=1">';
      document.body.innerHTML = '<section style="position:fixed;inset:0" role="dialog" aria-labelledby="title"><h2 id="title">Facts</h2><button>Close</button><button aria-label="Fix Date">Fix</button><button style="position:fixed;left:470px;width:60px">Add</button></section>';
      window.__factsRegion = document.querySelector('section');
      document.querySelector('button').focus();
    `);
    const { control, cutOff } = await inspectOpenFacts(page);
    assert.equal(control, true);
    assert.deepEqual(cutOff, ['button. 470..530 Add']);
    await page.eval(`
      document.querySelector('button:last-child').style.left = '420px';
      document.querySelector('button').focus();
      window.__factsRegion.animate([{ transform: 'translateY(100vh)' }, { transform: 'none' }], { duration: 420, easing: 'step-end' });
      0;
    `);
    assert.deepEqual(await inspectOpenFacts(page), { control: true, cutOff: [] });
  });
  await test('continuation skips transparent trays and buttons', async () => {
    await page.eval(`
      document.body.innerHTML = '<aside aria-label="Inspector"><button>Facts</button><section inert></section><div><button>Versions</button></div><button>Print</button></aside>';
      window.__factsRegion = document.querySelector('section');
    `);
    for (const [tray, button, expected] of [[0, 1, 'Print'], [1, 0, 'Print'], [1, 1, 'Versions']]) {
      await page.eval(`
        document.querySelector('div').style.opacity = ${tray};
        document.querySelector('div button').style.opacity = ${button};
        document.querySelector('button').focus();
      `);
      assert.equal(await continueAfterFacts(page), true);
      assert.equal(await page.eval('document.activeElement.textContent'), expected);
    }
  });
  await test('continuation requires a positive intersection through clipping ancestors', async () => {
    await page.eval(`
      document.head.innerHTML = '<style>body { margin: 0 }</style>';
      document.body.innerHTML = '<aside aria-label="Inspector"><button>Facts</button><section inert></section><div style="height:0;overflow:clip"><button>Versions</button></div></aside>';
      window.__factsRegion = document.querySelector('section');
      document.querySelector('button').focus();
    `);
    assert.equal(await continueAfterFacts(page), false);
    await page.eval(`
      document.querySelector('div').style.height = '5px';
      document.querySelector('button').focus();
    `);
    assert.equal(await continueAfterFacts(page), true);
    assert.equal(await page.eval('document.activeElement.textContent'), 'Versions');
    await page.eval(`
      document.querySelector('div').style.height = '0';
      document.querySelector('aside').insertAdjacentHTML('beforeend', '<button>Print</button>');
      document.querySelector('button').focus();
    `);
    assert.equal(await continueAfterFacts(page), true);
    assert.equal(await page.eval('document.activeElement.textContent'), 'Print');
  });
  await test('Facts panel dismissal requires its controlled region to be inert or hidden', async () => {
    const result = await page.eval(`(() => {
      document.body.innerHTML = '<button aria-controls="facts" aria-expanded="false">Facts</button><div id="facts"><button>Fix</button></div><button aria-expanded="false">Versions</button>';
      const [trigger, , other] = document.querySelectorAll('button'), region = document.querySelector('#facts');
      const dismissed = ${factsDismissed.toString()}, returned = ${factsFocusReturned.toString()};
      const interactive = dismissed(document, trigger, region, true);
      region.inert = true;
      const inert = dismissed(document, trigger, region, true);
      const wrongTrigger = dismissed(document, other, region, true);
      other.focus(); const wrongFocus = returned(document, trigger);
      trigger.focus(); const rightFocus = returned(document, trigger);
      region.inert = false; region.hidden = true;
      return {interactive, inert, wrongTrigger, wrongFocus, rightFocus, hidden: dismissed(document, trigger, region, true)};
    })()`);
    assert.deepEqual(result, { interactive: false, inert: true, wrongTrigger: false, wrongFocus: false, rightFocus: true, hidden: true });
  });
  await test('CSS hiding must also prevent descendants from receiving focus', async () => {
    const states = await page.eval(`(() => {
      document.body.innerHTML = '<button aria-controls="facts" aria-expanded="false">Facts</button><div id="facts" hidden style="display:block"><button>Fix</button></div>';
      const region = document.getElementById('facts');
      const dismissed = () => (${factsDismissed.toString()})(document, document.querySelector('button'), region, true);
      const overriddenHidden = dismissed();
      region.style.visibility = 'hidden';
      const invisible = dismissed();
      region.firstElementChild.style.visibility = 'visible';
      return [overriddenHidden, invisible, dismissed()];
    })()`);
    assert.deepEqual(states, [false, true, false]);
  });
  await test('aria-hidden alone leaves Fix reachable after collapsing Facts', async () => {
    const dismissed = await page.eval(`(() => {
      document.body.innerHTML = '<aside aria-label="Inspector"><button aria-controls="facts" aria-expanded="false">Facts</button><div id="facts" aria-hidden="true" style="height:0;overflow:hidden"><button>Fix</button></div><button>Versions</button></aside>';
      const trigger = document.querySelector('button');
      trigger.focus();
      window.__factsRegion = document.getElementById('facts');
      return (${factsDismissed.toString()})(document, trigger, window.__factsRegion, true);
    })()`);
    assert.equal(dismissed, false);
    assert.equal(await continueAfterFacts(page), false);
    assert.equal(await page.eval('document.activeElement.textContent'), 'Fix');
  });
  await test('continuation stops at a leaked Tab stop even before a visible editor button', async () => {
    await page.eval(`
      document.body.innerHTML = '<aside aria-label="Inspector"><button>Facts</button><div id="facts" aria-hidden="true"><input></div><button>Versions</button></aside>';
      window.__factsRegion = document.getElementById('facts');
      document.querySelector('button').focus();
    `);
    assert.equal(await continueAfterFacts(page), false);
    assert.equal(await page.eval('document.activeElement.tagName'), 'INPUT');
    await page.eval('document.querySelector("button").focus(); window.__factsRegion.inert = true');
    assert.equal(await continueAfterFacts(page), true);
    assert.equal(await page.eval('document.activeElement.textContent'), 'Versions');
  });
  await test('Versions before a leaked phone sheet cannot prove Facts dismissal', async () => {
    await page.eval(`
      document.body.innerHTML = '<aside aria-label="Print your stub"><button>Facts</button><button>Versions</button></aside><section role="dialog" aria-hidden="true"><button aria-label="Fix Date">Fix</button></section>';
      window.__factsRegion = document.querySelector('section');
      document.querySelector('button').focus();
    `);
    const dismissed = `(${factsDismissed.toString()})(document, document.querySelector('button'), window.__factsRegion, false)`;
    const leaked = await page.eval(dismissed);
    assert.equal(await continueAfterFacts(page), true);
    assert.equal(await page.eval('document.activeElement.textContent'), 'Versions');
    await page.key('Tab');
    assert.equal(await page.eval('document.activeElement.textContent'), 'Fix');
    assert.equal(leaked, false);
    await page.eval('window.__factsRegion.inert = true');
    assert.equal(await page.eval(dismissed), true);
    await page.eval('window.__factsRegion.inert = false; window.__factsRegion.hidden = true');
    assert.equal(await page.eval(dismissed), true);
    await page.eval('window.__factsRegion.hidden = false; window.__factsRegion.remove()');
    assert.equal(await page.eval(dismissed), true);
  });
} finally {
  await browser.close();
}
