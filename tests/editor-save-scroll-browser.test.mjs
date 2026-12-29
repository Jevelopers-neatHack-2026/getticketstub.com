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
