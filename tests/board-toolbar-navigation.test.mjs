import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { launchBrowser } from "../scripts/lib/cdp.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const transpile = path => ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;

// Mount the real React component and camera in Chromium, with only sound and CSS imports stubbed.
test("Board view roves through available buttons without moving the camera", async () => {
  const sources = {
    react: read("../node_modules/react/cjs/react.development.js"),
    "react/jsx-runtime": read("../node_modules/react/cjs/react-jsx-runtime.development.js"),
    scheduler: read("../node_modules/scheduler/cjs/scheduler.development.js"),
    "react-dom": read("../node_modules/react-dom/cjs/react-dom.development.js"),
    "react-dom/client": read("../node_modules/react-dom/cjs/react-dom-client.development.js"),
    "@/customer/a11y/announce": transpile("../src/customer/a11y/announce.tsx"),
    "./useBoardCamera": transpile("../src/app/wall/useBoardCamera.ts"),
    canvas: transpile("../src/app/wall/Canvas.tsx"),
  };
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ reducedMotion: true });
    await page.eval(`(() => {
      window.process = { env: { NODE_ENV: 'development' } };
      Object.defineProperty(document, 'fullscreenEnabled', { value: false });
      document.body.innerHTML = '<button id="before">Before</button><div id="root"></div><button id="after">After</button>';
      const sources = ${JSON.stringify(sources)}, cache = {};
      const stubs = {
        '@/customer/studio/feedback': { play() {}, useMuted: () => [false, () => {}] },
        '@/customer/desk/icons': { SoundIcon: () => null },
        './chrome': { chrome: { cork: 'cork' } },
        './a11y.module.css': { __esModule: true, default: {} },
        './canvas.module.css': { __esModule: true, default: { stage:'stage', area:'area', world:'world' } },
      };
      function require(name) { if (stubs[name]) return stubs[name]; if (cache[name]) return cache[name].exports;
        if (!sources[name]) throw Error('Unknown module: ' + name);
        const module = cache[name] = { exports: {} }; new Function('require','module','exports', sources[name])(require,module,module.exports); return module.exports;
      }
      const React = require('react'), { createRoot } = require('react-dom/client'), { flushSync } = require('react-dom');
      flushSync(() => createRoot(document.getElementById('root')).render(React.createElement(require('canvas').Canvas, { label:'Board', layoutKey:'', children:null })));
      document.querySelector('.area').style.cssText = 'width:600px;height:400px';
    })()`);
    await page.eval("new Promise(r => setTimeout(r, 850))");
    const state = () => page.eval(`(() => { const t=document.querySelector('[role=toolbar]'); return { focus:document.activeElement.getAttribute('aria-label') || document.activeElement.textContent, tabs:[...t.querySelectorAll('button')].map(b=>b.tabIndex), transform:document.querySelector('.world').style.transform, pct:document.querySelector('[data-cam-pct]').textContent }; })()`);
    await page.eval("document.querySelector('[aria-label=\"Zoom out\"]').focus()");
    assert.deepEqual((await state()).tabs, [0, -1, -1, -1]);
    const start = await state();
    await page.key("ArrowRight"); assert.equal((await state()).focus, "Zoom in");
    await page.key("ArrowDown"); assert.equal((await state()).focus, "Fit");
    await page.key("End"); assert.equal((await state()).focus, "Fullscreen");
    await page.key("ArrowRight"); assert.equal((await state()).focus, "Zoom out");
    await page.key("ArrowUp"); assert.equal((await state()).focus, "Fullscreen");
    await page.key("Home"); assert.equal((await state()).focus, "Zoom out");
    assert.equal((await state()).transform, start.transform); assert.equal((await state()).pct, start.pct);
    await page.key("ArrowRight"); await page.key("Tab"); assert.equal((await state()).focus, "After");
    await page.key("Tab", { shift:true }); assert.equal((await state()).focus, "Zoom in");
    await page.key("Enter"); assert.notEqual((await state()).pct, start.pct);
    await page.eval("document.querySelector('.area').focus()");
    const beforePan = (await state()).transform;
    await page.key("ArrowRight");
    await page.eval("new Promise(r => setTimeout(r, 100))");
    assert.notEqual((await state()).transform, beforePan);
    await page.key("f");
    assert.equal(await page.eval("document.querySelector('.stage').dataset.fs"), "css");
    await page.eval("document.querySelector('[aria-label=\"Exit fullscreen\"]').focus()");
    assert.equal((await state()).focus, "Exit fullscreen");
    assert.deepEqual((await state()).tabs, [-1, -1, -1, -1, 0]);
    const fullscreenStart = await state();
    await page.key("ArrowLeft"); assert.match((await state()).focus, /^Sound/);
    await page.key("Home"); await page.key("End"); await page.key("ArrowLeft");
    assert.equal((await state()).transform, fullscreenStart.transform);
    assert.equal((await state()).pct, fullscreenStart.pct);
    await page.key("Escape");
    assert.equal((await state()).focus, "Fullscreen");
    assert.deepEqual((await state()).tabs, [-1, -1, -1, 0]);
    await page.key("Tab"); await page.key("Tab", { shift:true }); assert.equal((await state()).focus, "Fullscreen");
    await page.close();
  } finally { await browser.close(); }
});
