// Run against an offline fixture server: node scripts/check-start-error-focus.mjs <base-url>
import assert from "node:assert/strict";
import { launchBrowser } from "./lib/cdp.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:3000";
const browser = await launchBrowser();
try {
  for (const width of [390, 1280]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const page = await browser.newPage({ width, height: 844 });
      await page.goto(`${base}/make`);
      assert.ok(await page.waitFor(`!!document.querySelector('input[inputmode="url"]')`));
      await page.eval(`document.querySelector('input[inputmode="url"]').focus()`);
      await page.type("not-a-valid-url");
      await page.eval(`[...document.querySelectorAll('button')].find(b => b.offsetParent !== null && /Make my stub/.test(b.textContent)).click()`);
      assert.ok(await page.waitFor(`(() => { const input = document.querySelector('input[inputmode="url"]'); return input?.getAttribute('aria-invalid') === 'true' && document.activeElement === input && input.value === 'not-a-valid-url' && !!document.getElementById(input.getAttribute('aria-describedby'))?.textContent.trim(); })()`), `offline negative ${width} attempt ${attempt + 1}`);
      console.log(`ok ${width} offline negative ${attempt + 1}`);
      await page.close();
    }
    for (const move of [false, true]) {
      const page = await browser.newPage({ width, height: 844 });
      await page.goto(`${base}/make`);
      assert.ok(await page.waitFor(`!!document.querySelector('input[inputmode="url"]')`));
      await page.eval(`(() => {
        const fetch0 = window.fetch.bind(window);
        window.fetch = (url, init) => String(url).includes('/api/research') ? new Promise(resolve => {
          window.failResearch = () => resolve(new Response(JSON.stringify({error:{code:'not_found',message:'We could not find that event.'}}), {status:404,headers:{'content-type':'application/json'}}));
        }) : fetch0(url, init);
        window.focusTrace = [];
        document.addEventListener('focusin', e => window.focusTrace.push(e.target.tagName + ':' + (e.target.getAttribute('inputmode') || e.target.textContent.trim().slice(0,30))));
        document.querySelector('input[inputmode="url"]').focus();
      })()`);
      await page.type("not-a-valid-url");
      await page.eval(`[...document.querySelectorAll('button')].find(b => b.offsetParent !== null && /Make my stub/.test(b.textContent)).click()`);
      assert.ok(await page.waitFor(`!!window.failResearch && !!document.querySelector('[data-receipt]')`), 'research entered printing');
      if (move) await page.eval(`document.querySelector('a[href="#content"]').focus()`);
      // Freeze animation frames across the error and commit. A correct handoff does not depend on a frame racing React.
      await page.eval(`(() => { window.realRaf = window.requestAnimationFrame; window.frames = []; window.requestAnimationFrame = fn => (window.frames.push(fn), window.frames.length); window.failResearch(); })()`);
      assert.ok(await page.waitFor(`document.querySelector('input[inputmode="url"]')?.getAttribute('aria-invalid') === 'true'`), 'error committed');
      const result = await page.eval(`(() => { const input = document.querySelector('input[inputmode="url"]'); return { value:input.value, message:document.getElementById(input.getAttribute('aria-describedby'))?.textContent.trim(), focus:document.activeElement === input, other:document.activeElement === document.querySelector('a[href="#content"]'), trace:window.focusTrace }; })()`);
      assert.equal(result.value, 'not-a-valid-url');
      assert.ok(result.message);
      assert.equal(move ? result.other : result.focus, true, JSON.stringify(result));
      await page.eval(`(() => { document.querySelector('a[href="#content"]').focus(); window.requestAnimationFrame = window.realRaf; for (const fn of window.frames) fn(performance.now()); })()`);
      assert.equal(await page.eval(`document.activeElement === document.querySelector('a[href="#content"]')`), true, 'no delayed focus theft');
      console.log(`ok ${width} ${move ? 'later focus retained' : 'invalid focus restored'} ${JSON.stringify(result.trace)}`);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
