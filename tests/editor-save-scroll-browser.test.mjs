import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const browser = process.env.CHROME_BIN || ["chromium", "chromium-browser", "google-chrome"].find(name => spawnSync("which", [name], { stdio: "ignore" }).status === 0);

const warning = "This design couldn't be saved on this device. Your changes are still here, but may be lost if you leave or reload.";

test("phone editor and tear warning text stays clear of the fixed cart and rail", { skip: !browser && "Set CHROME_BIN to a Chromium executable" }, () => {
  const css = path => readFileSync(new URL(`../src/customer/${path}.module.css`, import.meta.url), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "save-scroll-"));
  try {
    const phoneWidth = 390;
    const html = `<!doctype html><style>
      * { box-sizing:border-box }
      :root { --nav-w:56px; --corner-reserve:calc(96px + env(safe-area-inset-right, 0px)) }
      body { margin:0; font:16px/1.4 sans-serif }
      .phone { height:3000px }
      ${css("nav/NavFrame")}
      ${css("cart/CartButton")}
      ${css("studio/editor/EditSaveNotice")}
      ${css("studio/editor/TearFlow")}
      ${css("studio/editor/Editor").match(/\.phoneSticky\s*\{[^}]*\}/)[0]}
      ${css("studio/editor/Editor").match(/\.topBar\s*\{[^}]*\}/)[0]}
    </style>
    <div class="frame" data-nav="on" data-full="false">
      <nav class="side"></nav><button class="btn">Cart</button>
      <div class="content"><div class="root">
        <main class="phone"><div class="phoneSticky"><p class="notice" role="status"></p><header class="topBar"><a id="breadcrumb" href="#wall">Wall</a></header></div><button id="edit" style="margin-top:1800px">Edit</button></main>
      </div></div>
    </div>
    <script>
      const notice = document.querySelector('[role=status]');
      const edit = document.querySelector('#edit');
      edit.onclick = () => { notice.textContent = ${JSON.stringify(warning)} };
      const cart = document.querySelector('.btn').getBoundingClientRect();
      const rail = document.querySelector('.side').getBoundingClientRect();
      function overlaps(a, b) {
        return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      }
      function measure(element) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = [...range.getClientRects()];
        return {
          scroll: scrollY,
          top: element.getBoundingClientRect().top,
          visible: lines.length > 0 && lines.every(line => line.top >= 0 && line.bottom <= innerHeight &&
            line.left >= 0 && line.right <= innerWidth),
          overlapsCart: lines.some(line => overlaps(line, cart)),
          overlapsRail: lines.some(line => overlaps(line, rail))
        };
      }
      window.scrollTo(0, 1600);
      edit.click();
      function breadcrumb() { const el = document.querySelector("#breadcrumb"), r = el.getBoundingClientRect(); return { top:r.top, bottom:r.bottom, hit:document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2) === el }; }
      const first = { ...measure(notice), breadcrumb: breadcrumb() };
      window.scrollTo(0, 2000);
      const second = { ...measure(notice), breadcrumb: breadcrumb() };
      document.body.insertAdjacentHTML('beforeend', '<div class="stage" role="dialog"><p class="notice"></p><div class="track"></div><div class="area"></div></div>');
      const tear = document.querySelector('.stage .notice');
      tear.textContent = notice.textContent;
      const viewport = { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
      parent.document.querySelector('#result').textContent = JSON.stringify({
        width: innerWidth, first, second, tear: measure(tear),
        cartInView: cart.width > 0 && cart.height > 0 && overlaps(cart, viewport),
        railInView: rail.width > 0 && rail.height > 0 && overlaps(rail, viewport)
      });
    </script>`;
    const file = join(dir, "test.html");
    // Headless Chromium can clamp the outer window size. The frame controls the CSS viewport.
    const srcdoc = html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    writeFileSync(file, `<!doctype html><style>#result{display:none}</style><pre id="result"></pre>
      <iframe title="Phone layout" style="width:${phoneWidth}px;height:700px;border:0" srcdoc="${srcdoc}"></iframe>`);
    const proc = spawnSync(browser, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars", "--window-size=800,800", "--dump-dom", `file://${file}`], { encoding: "utf8", timeout: 30000 });
    assert.equal(proc.status, 0, proc.stderr);
    const match = proc.stdout.match(/<pre id="result">(.*?)<\/pre>/);
    assert.ok(match, proc.stdout);
    const result = JSON.parse(match[1]);
    assert.equal(result.width, phoneWidth);
    assert.ok(result.cartInView, "fixed cart is in view");
    assert.ok(result.railInView, "fixed rail is in view");
    assert.ok(result.first.scroll > 1000, "edit happens well below the top");
    assert.ok(result.second.scroll > result.first.scroll, "page scrolls again after the edit");
    assert.equal(result.first.top, 0);
    assert.equal(result.second.top, 0);
    for (const measured of [result.first, result.second]) {
      assert.ok(measured.breadcrumb.top >= 0 && measured.breadcrumb.bottom <= 700, "breadcrumb remains visible");
      assert.ok(measured.breadcrumb.hit, "breadcrumb remains clickable");
    }
    for (const [stage, measured] of Object.entries({
      "after the failed edit": result.first,
      "after another scroll": result.second,
      "in the tear dialog": result.tear,
    })) {
      assert.ok(measured.visible, `warning text is in view ${stage}`);
      assert.ok(!measured.overlapsCart, `warning text clears the cart ${stage}`);
      assert.ok(!measured.overlapsRail, `warning text clears the rail ${stage}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("desktop editor keeps the warning visible while its inspector scrolls", { skip: !browser && "Set CHROME_BIN to a Chromium executable" }, () => {
  const editor = readFileSync(new URL('../src/customer/studio/editor/Editor.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/customer/studio/editor/Editor.module.css', import.meta.url), 'utf8');
  const notice = readFileSync(new URL('../src/customer/studio/editor/EditSaveNotice.module.css', import.meta.url), 'utf8');
  assert.match(editor, /styles\.root\} \$\{styles\.desktopRoot\} desk-surface`\}>\s*<EditSaveNotice show=\{saveUnavailable\} conflict=\{conflictVisible\} sticky \/>\s*<div className=\{styles\.desk\}>/);
  const dir = mkdtempSync(join(tmpdir(), 'save-desktop-'));
  try {
    const file = join(dir, 'test.html');
    writeFileSync(file, `<!doctype html><style>*{box-sizing:border-box} body{margin:0} #result{display:none} ${css} ${notice}</style>
      <div class="root desktopRoot"><p class="sticky" role="status">${warning}</p><div class="desk"><header class="deskHeader">Editor</header><div class="deskGrid"><aside class="rail"></aside><main class="deskCentre"></main><aside class="inspector"><div class="inspBody"><div class="inspectorScroll"><div style="height:1800px;flex:none"></div><button>Last control</button></div></div></aside></div></div></div>
      <pre id="result"></pre><script>const scroller=document.querySelector('.inspectorScroll'), warning=document.querySelector('[role=status]'), desk=document.querySelector('.desk'); scroller.scrollTop=scroller.scrollHeight; window.scrollTo(0,2000); const w=warning.getBoundingClientRect(), d=desk.getBoundingClientRect(); document.querySelector('#result').textContent=JSON.stringify({top:w.top,bottom:w.bottom,deskTop:d.top,deskBottom:d.bottom,height:innerHeight,scroll:scroller.scrollTop,page:scrollY,control:document.querySelector('button').getBoundingClientRect().bottom});</script>`);
    const proc = spawnSync(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--window-size=1280,700', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 30000 });
    assert.equal(proc.status, 0, proc.stderr);
    const match = proc.stdout.match(/<pre id="result">(.*?)<\/pre>/); assert.ok(match, proc.stdout);
    const result = JSON.parse(match[1]);
    assert.ok(result.scroll > 1000); assert.equal(result.top, 0); assert.equal(result.deskTop, result.bottom);
    assert.equal(result.deskBottom, result.height); assert.equal(result.page, 0); assert.ok(result.control <= result.height);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
