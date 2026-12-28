import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { launchBrowser } from "../scripts/lib/cdp.mjs";

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close(() => resolve(port));
  });
});

test("denied storage leaves landing navigation and notice operable", { timeout: 120000, skip: process.env.WALL_RECOVERY_BROWSER !== "1" && "set WALL_RECOVERY_BROWSER=1 and CHROME_PATH to run the browser test" }, async () => {
  const port = await freePort();
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, TICKETSTUB_RUNTIME_MODE: "demo", TICKETSTUB_ANALYTICS_DISABLED: "1", TICKETSTUB_OPS_TELEMETRY: "off" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", chunk => { log += chunk; });
  server.stderr.on("data", chunk => { log += chunk; });
  let browser;
  try {
    let ready = false;
    for (let i = 0; i < 300 && !ready; i++) {
      try { await fetch(`http://127.0.0.1:${port}/robots.txt`); ready = true; } catch { await pause(100); }
      if (server.exitCode !== null) break;
    }
    assert.ok(ready, `local server started: ${log}`);
    browser = await launchBrowser();
    for (const width of [375, 1280]) {
      const page = await browser.newPage({ width, height: 900 });
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });` });
      await page.goto(`http://127.0.0.1:${port}/?motion=off`);
      assert.ok(await page.waitFor(`document.querySelector('.lp')?.classList.contains('ready') && document.querySelector('[aria-label="Recover interrupted wall save"]') && document.querySelector('#loader')?.hidden`, 30000));
      const target = await page.eval(`(() => { const el = document.querySelector('.motion-toggle'); const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { x:r.x + r.width / 2, y:r.y + r.height / 2, uncovered: el.contains(hit) }; })()`);
      assert.ok(target.uncovered, `motion toggle uncovered at ${width}px`);
      await page.click(target.x, target.y);
      assert.ok(await page.waitFor(`document.querySelector('.lp').dataset.motion !== 'off'`), "pointer activates motion toggle");
      await page.eval(`document.querySelector('.lp .logo').focus()`);
      let focused = false;
      for (let i = 0; i < 25 && !focused; i++) {
        await page.key("Tab");
        focused = await page.eval(`document.activeElement?.matches('.motion-toggle')`);
      }
      assert.ok(focused, "Tab reaches motion toggle");
      await page.key("Enter");
      assert.ok(await page.waitFor(`document.querySelector('.lp').dataset.motion === 'off'`), "keyboard activates motion toggle");
      assert.ok(await page.eval(`(() => { const el = document.querySelector('[aria-label="Recover interrupted wall save"]'); const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && getComputedStyle(el).position !== 'fixed'; })()`), "notice remains visible in flow");
      const controls = await page.eval(`Array.from(document.querySelectorAll('[aria-label="Recover interrupted wall save"] button'), el => el.textContent.trim())`);
      assert.deepEqual(controls, ["Check again", "Dismiss"]);
      await page.eval(`Array.from(document.querySelectorAll('[aria-label="Recover interrupted wall save"] button')).find(el => el.textContent.trim() === 'Check again').click()`);
      assert.ok(await page.eval(`!!document.querySelector('[aria-label="Recover interrupted wall save"]')`));
      await page.eval(`Array.from(document.querySelectorAll('[aria-label="Recover interrupted wall save"] button')).find(el => el.textContent.trim() === 'Dismiss').click()`);
      assert.ok(await page.waitFor(`!document.querySelector('[aria-label="Recover interrupted wall save"]')`));
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});
