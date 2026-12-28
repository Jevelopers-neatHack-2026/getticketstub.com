import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';

const browser = process.env.CHROME_BIN || ['chromium', 'chromium-browser', 'google-chrome'].find(name =>
  spawnSync('which', [name], { stdio: 'ignore' }).status === 0);

async function removeBrowserDir(dir, remove = rmSync) {
  // Chromium helpers can still write to Default after the browser exits.
  for (let retries = 0; ; retries++) {
    try {
      remove(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error.code !== 'ENOTEMPTY' || retries >= 5) throw error;
      await delay(100 * (retries + 1));
    }
  }
}

test('browser cleanup retries late profile writes and surfaces persistent failures', async () => {
  const busy = Object.assign(new Error('profile still in use'), { code: 'ENOTEMPTY' });
  let attempts = 0;
  await removeBrowserDir('fixture', () => {
    if (++attempts < 3) throw busy;
  });
  assert.equal(attempts, 3);

  attempts = 0;
  await assert.rejects(removeBrowserDir('fixture', () => {
    attempts++;
    throw busy;
  }), error => error === busy);
  assert.equal(attempts, 6);
});

test('painted pinch and interrupted spring reset without a transform transition', { skip: !browser && 'Set CHROME_BIN to a Chromium executable' }, async () => {
  const source = readFileSync(new URL('../src/customer/studio/editor/usePinchLook.ts', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const dir = mkdtempSync(join(tmpdir(), 'pinch-browser-'));
  try {
    const page = `<!doctype html><style>
      :root { --desk-spring: cubic-bezier(.2, .7, .3, 1); }
      [data-deck] { width:100px; height:100px; transform:scale(1); transition:transform 320ms ease; }
    </style><div id="area"><div data-deck></div></div><pre id="result">pending</pre><script>
      const effects = [], refs = []; let index = 0;
      const react = { useRef(value) { return refs[index++] ?? (refs[index - 1] = {current:value}); }, useEffect(fn) { effects.push(fn); } };
      const exports = {}; const require = () => react;
      ${code}
      const area = document.querySelector('#area'), deck = document.querySelector('[data-deck]');
      const active = exports.usePinchLook({ enabled:true, areaRef:{current:area}, onStart() {} }).active;
      effects.forEach(fn => fn());
      const pointer = (type, id, x) => area.dispatchEvent(new PointerEvent(type, { bubbles:true, pointerType:'touch', pointerId:id, clientX:x }));
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const scale = () => new DOMMatrix(getComputedStyle(deck).transform).a;
      const transitions = () => deck.getAnimations().filter(a => a.transitionProperty === 'transform' && a.playState === 'running').length;
      async function run() {
        const results = [];
        for (const returning of [false, true]) {
          pointer('pointerdown', 1, 0); pointer('pointerdown', 2, 100); pointer('pointermove', 2, 200);
          await frame();
          const painted = scale();
          let during = null, runningBefore = null;
          if (returning) {
            pointer('pointerup', 1, 0);
            await new Promise(resolve => setTimeout(resolve, 250));
            during = scale(); runningBefore = transitions();
            window.dispatchEvent(new Event('blur'));
          } else pointer('pointercancel', 1, 0);
          results.push({ painted, during, runningBefore, after:scale(), runningAfter:transitions(), active:active.current });
          await frame();
        }
        document.querySelector('#result').textContent = JSON.stringify(results);
      }
      run().catch(e => document.querySelector('#result').textContent = 'ERROR: ' + e.stack);
    </script>`;
    const file = join(dir, 'test.html'); writeFileSync(file, page);
    const profile = join(dir, 'profile');
    const proc = spawn(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', `--user-data-dir=${profile}`, `file://${file}`], { stdio: 'ignore' });
    let socket;
    try {
      let port;
      for (let i = 0; i < 100 && !port; i++) {
        try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await delay(100); }
      }
      assert.ok(port, 'Chromium did not start');
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
      let id = 0;
      const evaluate = expression => new Promise((resolve, reject) => {
        const request = ++id;
        const listener = event => {
          const message = JSON.parse(event.data);
          if (message.id !== request) return;
          socket.removeEventListener('message', listener);
          if (message.error) reject(new Error(message.error.message)); else resolve(message.result.result.value);
        };
        socket.addEventListener('message', listener);
        socket.send(JSON.stringify({ id:request, method:'Runtime.evaluate', params:{ expression, returnByValue:true } }));
      });
      let output = 'pending';
      for (let i = 0; i < 100 && output === 'pending'; i++) {
        output = await evaluate("document.querySelector('#result')?.textContent || 'pending'");
        if (output === 'pending') await delay(100);
      }
      assert.notEqual(output, 'pending', 'Browser test did not finish');
      const results = JSON.parse(output);
      assert.equal(results.length, 2);
      for (const result of results) {
        assert.ok(result.painted > 1.99, JSON.stringify(result));
        assert.equal(result.after, 1, JSON.stringify(result));
        assert.equal(result.runningAfter, 0, JSON.stringify(result));
        assert.equal(result.active, false);
      }
      assert.ok(results[1].during > 1 && results[1].during < 2, JSON.stringify(results[1]));
      assert.equal(results[1].runningBefore, 1);
    } finally {
      socket?.close();
      if (proc.exitCode === null && proc.signalCode === null) {
        await new Promise(resolve => {
          const timeout = setTimeout(() => proc.kill('SIGKILL'), 5000);
          proc.once('exit', () => {
            clearTimeout(timeout);
            resolve();
          });
          proc.kill('SIGTERM');
        });
      }
    }
  } finally { await removeBrowserDir(dir); }
});
