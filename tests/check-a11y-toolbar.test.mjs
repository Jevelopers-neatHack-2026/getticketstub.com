import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { reachBoardFullscreen } from "../scripts/lib/a11y-board-toolbar.mjs";

test("the wall journey runs the toolbar keyboard check", () => {
  const source = readFileSync(new URL("../scripts/check-a11y.mjs", import.meta.url), "utf8");
  const wall = source.split("// the wall: move a stub")[1]?.split("// the sign-in sheet")[0];
  assert.match(wall, /check\("wall: Tab to Board view Zoom out, then End focuses Fullscreen", await reachBoardFullscreen\(page, tabTo\)\)/);
});

test("wall check tabs into Board view and requires End to focus its Fullscreen button", async () => {
  const button = (label, board = true) => ({
    getAttribute: name => name === "aria-label" ? label : null,
    closest: selector => board && selector === '[role="toolbar"][aria-label="Board view"]' ? {} : null,
  });
  const zoom = button("Zoom out"), fullscreen = button("Fullscreen");
  const unrelatedZoom = button("Zoom out", false), unrelatedFullscreen = button("Fullscreen", false);
  async function run({ stops = [unrelatedZoom, zoom], endTarget = fullscreen } = {}) {
    let active = null;
    const keys = [];
    const page = {
      async key(key) { keys.push(key); if (key === "End") active = endTarget; },
      async eval(expression) { return vm.runInNewContext(expression, { document: { activeElement: active } }); },
    };
    const tabTo = async expression => {
      for (const e of stops) {
        keys.push("Tab");
        active = e;
        if (vm.runInNewContext(expression, { e })) return true;
      }
      return false;
    };
    return { result: await reachBoardFullscreen(page, tabTo), keys };
  }
  assert.deepEqual(await run(), { result: true, keys: ["Tab", "Tab", "End"] });
  assert.deepEqual(await run({ stops: [unrelatedZoom] }), { result: false, keys: ["Tab"] });
  assert.equal((await run({ endTarget: zoom })).result, false);
  assert.equal((await run({ endTarget: unrelatedFullscreen })).result, false);
});
