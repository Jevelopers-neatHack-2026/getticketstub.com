import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launchBrowser } from '../scripts/lib/cdp.mjs';
import { factsSheetOpen, factsActionInSheet, factsPanelDismissed, factsFocusReturned, continueAfterFacts } from '../scripts/lib/orientation-facts.mjs';

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ width: 1024, height: 480, mobile: true });
  await test('inspector controls fit their column at each desktop width', async () => {
    const css = readFileSync(new URL('../src/customer/studio/editor/Editor.module.css', import.meta.url), 'utf8');
    const result = await page.eval(`(() => {
      document.head.innerHTML = '<style>*{box-sizing:border-box} body{margin:0}</style>';
      const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
      document.body.innerHTML = '<div class="desk" style="width:956px"><div style="min-width:985px"></div><div class="deskGrid"><div></div><div></div><aside class="inspector"><div class="inspBody"><div class="inspectorScroll"><button style="width:100%">Facts</button></div></div></aside></div></div>';
      return [320, 340, 380].map(width => {
        const grid = document.querySelector('.deskGrid'); grid.style.setProperty('--insp-w', width + 'px');
        const inspector = document.querySelector('.inspector').getBoundingClientRect();
        const button = document.querySelector('button').getBoundingClientRect();
        return {width, left: button.left - inspector.left, right: button.right - inspector.right, gridRight: grid.getBoundingClientRect().right - document.querySelector('.desk').getBoundingClientRect().right};
      });
    })()`);
    for (const { width, left, right, gridRight } of result) assert.ok(left >= -1 && right <= 1 && gridRight <= 1, `${width}px inspector: left ${left}, right ${right}, grid ${gridRight}`);
  });
  await test('Facts sheet requires its accessible name and a fact action', async () => {
    const result = await page.eval(`(() => {
      document.body.innerHTML = '<section role="dialog" aria-labelledby="title"><h2 id="title">Versions</h2><button aria-label="Version one">Version</button></section>';
      const dialog = document.querySelector('section'), button = dialog.querySelector('button'); button.focus();
      const open = ${factsSheetOpen.toString()}, action = ${factsActionInSheet.toString()};
      const wrong = [open(document), action(document, button)];
      document.querySelector('#title').textContent = 'Facts';
      const other = [open(document), action(document, button)];
      button.setAttribute('aria-label', 'Fix Date');
      return {wrong, other, fact: action(document, button)};
    })()`);
    assert.deepEqual(result, { wrong: [false, false], other: [true, false], fact: true });
  });
  await test('Facts panel dismissal requires its controlled region to be inert or hidden', async () => {
    const result = await page.eval(`(() => {
      document.body.innerHTML = '<button aria-controls="facts" aria-expanded="false">Facts</button><div id="facts"><button>Fix</button></div><button aria-expanded="false">Versions</button>';
      const [trigger, , other] = document.querySelectorAll('button'), region = document.querySelector('#facts');
      const dismissed = ${factsPanelDismissed.toString()}, returned = ${factsFocusReturned.toString()};
      const interactive = dismissed(document, trigger, region);
      region.inert = true;
      const inert = dismissed(document, trigger, region);
      const wrongTrigger = dismissed(document, other, region);
      other.focus(); const wrongFocus = returned(document, trigger);
      trigger.focus(); const rightFocus = returned(document, trigger);
      region.inert = false; region.hidden = true;
      return {interactive, inert, wrongTrigger, wrongFocus, rightFocus, hidden: dismissed(document, trigger, region)};
    })()`);
    assert.deepEqual(result, { interactive: false, inert: true, wrongTrigger: false, wrongFocus: false, rightFocus: true, hidden: true });
  });
  await test('CSS hiding must also prevent descendants from receiving focus', async () => {
    const states = await page.eval(`(() => {
      document.body.innerHTML = '<button aria-controls="facts" aria-expanded="false">Facts</button><div id="facts" hidden style="display:block"><button>Fix</button></div>';
      const region = document.getElementById('facts');
      const dismissed = () => (${factsPanelDismissed.toString()})(document, document.querySelector('button'), region);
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
      return (${factsPanelDismissed.toString()})(document, trigger, window.__factsRegion);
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
} finally {
  await browser.close();
}
