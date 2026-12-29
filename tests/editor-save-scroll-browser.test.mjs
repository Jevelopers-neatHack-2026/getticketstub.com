import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const browser = process.env.CHROME_BIN || ["chromium", "chromium-browser", "google-chrome"].find(name => spawnSync("which", [name], { stdio: "ignore" }).status === 0);

test("failed edits after scrolling keep the phone warning in the viewport", { skip: !browser && "Set CHROME_BIN to a Chromium executable" }, () => {
  const css = readFileSync(new URL("../src/customer/studio/editor/EditSaveNotice.module.css", import.meta.url), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "save-scroll-"));
  try {
    const html = `<!doctype html><style>body { margin:0 } .root { min-height:100vh } .phone { height:2400px } ${css}</style>
      <div class="root"><p class="sticky" role="status" aria-live="polite"></p><main class="phone"><button style="margin-top:1800px" onclick="document.querySelector('[role=status]').textContent='Save failed'">Edit</button></main></div>
      <pre id="result">pending</pre><script>
      window.scrollTo(0, 1700); document.querySelector('button').click();
      const notice = document.querySelector('[role=status]');
      const first = notice.getBoundingClientRect();
      window.scrollTo(0, 2000); const second = notice.getBoundingClientRect();
      document.querySelector('#result').textContent = JSON.stringify({scroll:window.scrollY, first:first.top, second:second.top, bottom:second.bottom, height:innerHeight, text:notice.textContent});
      </script>`;
    const file = join(dir, "test.html");
    writeFileSync(file, html);
    const proc = spawnSync(browser, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--window-size=390,700", "--dump-dom", `file://${file}`], { encoding: "utf8", timeout: 30000 });
    assert.equal(proc.status, 0, proc.stderr);
    const match = proc.stdout.match(/<pre id="result">(.*?)<\/pre>/);
    assert.ok(match, proc.stdout);
    const result = JSON.parse(match[1]);
    assert.ok(result.scroll > 1000);
    assert.equal(result.text, "Save failed");
    assert.equal(result.first, 0);
    assert.equal(result.second, 0);
    assert.ok(result.bottom <= result.height);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("desktop editor keeps the warning visible while its inspector scrolls", { skip: !browser && "Set CHROME_BIN to a Chromium executable" }, () => {
  const editor = readFileSync(new URL('../src/customer/studio/editor/Editor.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/customer/studio/editor/Editor.module.css', import.meta.url), 'utf8');
  const notice = readFileSync(new URL('../src/customer/studio/editor/EditSaveNotice.module.css', import.meta.url), 'utf8');
  assert.match(editor, /styles\.root\} \$\{styles\.desktopRoot\} desk-surface`\}>\s*<EditSaveNotice show=\{saveUnavailable\} sticky \/>\s*<div className=\{styles\.desk\}>/);
  const dir = mkdtempSync(join(tmpdir(), 'save-desktop-'));
  try {
    const file = join(dir, 'test.html');
    writeFileSync(file, `<!doctype html><style>*{box-sizing:border-box} body{margin:0} #result{display:none} ${css} ${notice}</style>
      <div class="root desktopRoot"><p class="sticky" role="status">This design couldn't be saved on this device. Your changes are still here, but may be lost if you leave or reload.</p><div class="desk"><header class="deskHeader">Editor</header><div class="deskGrid"><aside class="rail"></aside><main class="deskCentre"></main><aside class="inspector"><div class="inspBody"><div class="inspectorScroll"><div style="height:1800px;flex:none"></div><button>Last control</button></div></div></aside></div></div></div>
      <pre id="result"></pre><script>const scroller=document.querySelector('.inspectorScroll'), warning=document.querySelector('[role=status]'), desk=document.querySelector('.desk'); scroller.scrollTop=scroller.scrollHeight; window.scrollTo(0,2000); const w=warning.getBoundingClientRect(), d=desk.getBoundingClientRect(); document.querySelector('#result').textContent=JSON.stringify({top:w.top,bottom:w.bottom,deskTop:d.top,deskBottom:d.bottom,height:innerHeight,scroll:scroller.scrollTop,page:scrollY,control:document.querySelector('button').getBoundingClientRect().bottom});</script>`);
    const proc = spawnSync(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--window-size=1280,700', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 30000 });
    assert.equal(proc.status, 0, proc.stderr);
    const match = proc.stdout.match(/<pre id="result">(.*?)<\/pre>/); assert.ok(match, proc.stdout);
    const result = JSON.parse(match[1]);
    assert.ok(result.scroll > 1000); assert.equal(result.top, 0); assert.equal(result.deskTop, result.bottom);
    assert.equal(result.deskBottom, result.height); assert.equal(result.page, 0); assert.ok(result.control <= result.height);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
