import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";

test("focus module imports when DOM constructors belong to the document window", async () => {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", error => errors.push(error));
  const dom = new JSDOM("<!doctype html><body></body>", { virtualConsole });
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.SVGElement = dom.window.SVGElement;
  try {
    assert.equal(typeof globalThis.MutationObserver, "undefined");
    const { focusables } = await import("../src/customer/a11y/focus.ts");
    assert.deepEqual(focusables(document.body), []);
    document.body.append(document.createElement("div"), document.createTextNode("text"));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
    delete globalThis.document;
    delete globalThis.HTMLElement;
    delete globalThis.SVGElement;
  }
});
