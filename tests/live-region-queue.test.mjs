import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Run the actual watcher with a controlled observer, DOM tree and clock.
function setup() {
  let observer, cleanup, now = 0, nextId = 0;
  const timers = new Map();
  class Element {
    constructor(attrs = {}, text = "") { this.attrs = attrs; this.textContent = text; this.parentElement = null; this.children = []; this.nodeType = 1; }
    append(child) { child.parentElement = this; this.children.push(child); return child; }
    remove() { this.parentElement.children = this.parentElement.children.filter((child) => child !== this); this.parentElement = null; }
    get isConnected() { return this === body || !!this.parentElement?.isConnected; }
    getAttribute(name) { return this.attrs[name] ?? null; }
    matches(selector) {
      if (selector === "[data-announce]") return "data-announce" in this.attrs;
      return (selector.includes("[aria-hidden='true']") && this.attrs["aria-hidden"] === "true") ||
        (selector.includes("[inert]") && "inert" in this.attrs) ||
        (selector.includes("[hidden]") && "hidden" in this.attrs) ||
        (selector.includes("[data-live-region]") && "data-live-region" in this.attrs);
    }
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
    contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
    querySelectorAll(selector) { return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  }
  const body = new Element();
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.connected = true; }
    observe() {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      observer = this;
    }
    disconnect() { this.connected = false; }
    deliver(records) { if (this.connected) this.callback(records); }
  }
  let snapshot;
  const react = {
    useEffect(fn) { cleanup = fn(); },
    useRef() { return { current: null }; },
    useSyncExternalStore(subscribe, get) { snapshot ??= get; subscribe(() => {}); return get(); },
  };
  const source = readFileSync(new URL("../src/customer/a11y/announce.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports, Element, MutationObserver, document: { body },
    require(name) { if (name === "react") return react; if (name === "react/jsx-runtime") return { jsx: () => null }; return { default: {} }; },
    setTimeout(fn, delay) { const id = ++nextId; timers.set(id, { at: now + delay, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  exports.LiveRegion();
  return {
    body, cleanup, observer,
    tick(ms) { const end = now + ms; for (;;) { const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; timers.delete(due[0]); now = due[1].at; due[1].fn(); } now = end; },
    text() { return snapshot().text; },
    add(parent, attrs, text) { const el = parent.append(new Element(attrs, text)); observer.deliver([{ type: "childList", target: parent, addedNodes: [el] }]); return el; },
    change(el, text) { el.textContent = text; observer.deliver([{ type: "characterData", target: { parentElement: el } }]); },
  };
}

test("drops removed and blanked messages and reads the final replacement", () => {
  const h = setup();
  const removed = h.add(h.body, { "data-announce": "" }, "removed");
  removed.remove();
  const blanked = h.add(h.body, { "data-announce": "" }, "blanked");
  blanked.textContent = "  "; // Flush must re-read even before another observer delivery.
  const replaced = h.add(h.body, { "data-announce": "" }, "old");
  replaced.textContent = " final   words ";
  h.tick(180);
  assert.equal(h.text(), "final words");
});

test("drops queued messages whose parent becomes hidden or inert", () => {
  for (const attrs of [{ "aria-hidden": "true" }, { inert: "" }, { "data-live-region": "" }]) {
    const h = setup();
    const parent = h.add(h.body, {}, "");
    h.add(parent, { "data-announce": "" }, "unavailable");
    Object.assign(parent.attrs, attrs);
    h.tick(180);
    assert.equal(h.text(), "");
  }
});

test("does not announce messages hidden on themselves or an ancestor", () => {
  for (const target of ["parent", "message"]) {
    const h = setup();
    const parent = h.add(h.body, {}, "");
    const message = h.add(parent, { "data-announce": "" }, "queued error");
    (target === "parent" ? parent : message).attrs.hidden = "";
    message.textContent = "updated while hidden";
    h.tick(180);
    assert.equal(h.text(), "");
    h.add(parent, { "data-announce": "", hidden: "" }, "added while hidden");
    h.tick(180);
    assert.equal(h.text(), "");
  }
});

test("preserves ordered additions to logs, ordinary messages and change-only behavior", () => {
  const h = setup();
  const log = h.add(h.body, { "data-announce": "added" }, "old log");
  const change = h.add(h.body, { "data-announce": "change" }, "initial");
  h.tick(180);
  assert.equal(h.text(), "old log");
  h.change(change, "changed");
  const first = h.add(log, {}, "first");
  h.add(log, {}, "second");
  h.add(h.body, { "data-announce": "" }, "ordinary");
  first.textContent = "edited later";
  h.tick(180);
  assert.equal(h.text(), "changed first second ordinary");
});

test("cleanup cancels pending work and disconnects the observer", () => {
  const h = setup();
  h.add(h.body, { "data-announce": "" }, "pending");
  h.cleanup();
  h.add(h.body, { "data-announce": "" }, "after cleanup");
  h.tick(10000);
  assert.equal(h.text(), "");
  assert.equal(h.observer.connected, false);
});

test("replacement announces only the new message and cleared queues say nothing", () => {
  const h = setup();
  const old = h.add(h.body, { "data-announce": "" }, "old error");
  old.remove();
  h.add(h.body, { "data-announce": "" }, "new error");
  h.tick(180);
  assert.equal(h.text(), "new error");
  const later = setup();
  const cleared = later.add(later.body, { "data-announce": "" }, "error");
  later.change(cleared, "  ");
  later.tick(180);
  assert.equal(later.text(), "");
});

test("ineligible logs and messages whose marker is removed are dropped", () => {
  const h = setup();
  const log = h.add(h.body, { "data-announce": "added" }, "log entry");
  const message = h.add(h.body, { "data-announce": "" }, "message");
  log.remove();
  delete message.attrs["data-announce"];
  h.tick(180);
  assert.equal(h.text(), "");
});
