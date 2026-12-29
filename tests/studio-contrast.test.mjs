import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";

// jsdom doesn't emulate system palettes. Activate the forced-colors rules
// explicitly and check the authored system colors and geometry.
function fixture(module, html) {
  const css = readFileSync(new URL("../src/customer/" + module + ".module.css", import.meta.url), "utf8");
  const { window } = new JSDOM(`<style>${css}</style>${html}`);
  const sheet = window.document.styleSheets[0];
  for (const rule of [...sheet.cssRules]) {
    if (rule.conditionText === "(forced-colors: active)") {
      for (const child of rule.cssRules) sheet.insertRule(child.cssText, sheet.cssRules.length);
    }
  }
  window.document.querySelector("[tabindex]")?.focus();
  return selector => window.getComputedStyle(window.document.querySelector(selector));
}

test("keyboard focus stays inside the cutting mat edges", () => {
  const style = fixture("studio/editor/Editor", '<div class="area" tabindex="0"></div>');
  assert.match(style(".area").outline, /^2px solid /);
  assert.ok(parseFloat(style(".area").outlineOffset) <= -2, style(".area").outlineOffset);
});

for (const pinned of [false, true]) {
  test(`${pinned ? "Pinned" : "Phone"} note controls clear the tape and body`, () => {
    const style = fixture("studio/agent/AgentNotes", `
      <div class="${pinned ? "pin" : "card"}"><div class="note">
        <header class="head"><span>Agent note · 1 of 3</span>
          <span class="headBtns">${pinned ? '<button class="step">‹</button><button class="step">›</button>' : ""}
            <button class="close">×</button></span>
        </header><p class="body">First line</p>
      </div></div>`);
    const px = value => parseFloat(value) || 0;
    const note = style(".note");
    const buttons = style(".headBtns");
    const above = px(note.paddingTop) + px(buttons.marginTop);
    const below = px(note.gap) + px(style(".head").marginBottom) + px(buttons.marginBottom);
    assert.ok(below >= 0, `gap to body: ${below}px`);
    if (pinned) assert.ok(above >= 8, `tape reaches 8px into the card, controls start at ${above}px`);
  });
}

test("selected tab subtitle uses the selected label foreground", () => {
  const style = fixture("desk/Desk", '<button class="tab" style="--desk-ink-soft: gray" aria-checked="true">Paper<span class="tabSub">$24</span></button>');
  assert.equal(style(".tabSub").color, style(".tab").color);
});

test("stub back preserves white behind the dark QR marks", () => {
  const style = fixture("studio/stub/StubView", '<div class="qr"><svg></svg></div>');
  assert.equal(style(".qr").backgroundColor, "rgb(255, 255, 255)");
  assert.equal(style(".qr").forcedColorAdjust, "none");
});
