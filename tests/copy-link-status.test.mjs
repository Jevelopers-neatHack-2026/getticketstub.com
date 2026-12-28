import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ts from "typescript";
import "./analytics-hooks.mjs";

const events = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/customer/studio/store") return { url: "test:store", shortCircuit: true };
    if (specifier === "@/customer/flows/events") return { url: "test:events", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test:store") return { format: "module", shortCircuit: true, source: "export const encodeStub = () => \"\"; export const decodeStub = () => null;" };
    if (url === "test:events") return { format: "module", shortCircuit: true, source: "export const flow = (...args) => globalThis.__copyEvents.push(args);" };
    return nextLoad(url, context);
  },
});
globalThis.__copyEvents = events;
const { copyText, copyLink } = await import("../src/customer/pages/share.ts");

function browser({ native, command = () => true } = {}) {
  class FakeElement {
    isConnected = true;
    focus() { doc.activeElement = this; }
  }
  globalThis.HTMLElement = FakeElement;
  const opener = new FakeElement();
  const other = new FakeElement();
  const nodes = [];
  const doc = {
    activeElement: opener,
    body: { appendChild(node) { nodes.push(node); } },
    createElement() {
      return { style: {}, setAttribute() {}, select() { doc.activeElement = this; }, remove() { nodes.splice(nodes.indexOf(this), 1); if (doc.activeElement === this) doc.activeElement = null; } };
    },
    execCommand: command,
  };
  globalThis.document = doc;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: native ? { clipboard: { writeText: native } } : {} });
  return { doc, nodes, opener, other };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// Execute the real component with a small deterministic hook renderer. This isolates the
// timing and visible output without a browser or a dependency on a DOM test framework.
function fieldHarness(copy) {
  const source = readFileSync(new URL("../src/customer/pages/ui.tsx", import.meta.url), "utf8");
  const component = source.slice(source.indexOf("export function CopyField("), source.indexOf("\nfunction hash("));
  const js = ts.transpileModule(component.replace("export function CopyField", "function CopyField"), { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } }).outputText;
  let slots = [];
  let lastKey;
  let cursor = 0;
  const useState = (initial) => {
    const i = cursor++;
    const instance = slots;
    if (!(i in instance)) instance[i] = initial;
    return [instance[i], (v) => { instance[i] = typeof v === "function" ? v(instance[i]) : v; }];
  };
  const useRef = (initial) => { const i = cursor++; return slots[i] ??= { current: initial }; };
  const React = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) };
  const componentFn = new Function("React", "useState", "useRef", "useId", "absoluteUrl", "copyLink", "PaperButton", "Stamped", "s", `${js}; return CopyField;`)(React, useState, useRef, () => "id", (p) => `https://example.test${p}`, copy, "button", "stamp", {});
  const render = (path) => {
    const outer = componentFn({ path, context: "wall", content: "wall" });
    if (outer.props.key !== lastKey) { slots = []; lastKey = outer.props.key; }
    cursor = 0;
    return outer.type(outer.props);
  };
  const walk = (node, type) => node && typeof node === "object" && (node.type === type ? node : node.children?.map((child) => walk(child, type)).find(Boolean));
  return { render, walk };
}

function status(tree) { return tree.children[1].children[0]; }

test("changed URL clears feedback and ignores a delayed result, including when returning to the old URL", async () => {
  const pending = deferred();
  const h = fieldHarness(() => pending.promise);
  let tree = h.render("/old");
  const request = h.walk(tree, "button").props.onClick();
  tree = h.render("/new");
  assert.equal(status(tree), "");
  pending.resolve(true);
  await request;
  assert.equal(status(h.render("/new")), "");
  assert.equal(status(h.render("/old")), "");
  const input = h.walk(h.render("/old"), "input");
  assert.equal(input.props.readOnly, true);
  let selected = false;
  input.props.onFocus({ currentTarget: { select() { selected = true; } } });
  assert.equal(selected, true);
});

test("only the newest rapid attempt controls feedback and a changed URL clears success", async () => {
  const first = deferred(), second = deferred();
  let calls = 0;
  const h = fieldHarness(() => (++calls === 1 ? first.promise : second.promise));
  const a = h.walk(h.render("/old"), "button").props.onClick();
  const b = h.walk(h.render("/old"), "button").props.onClick();
  second.resolve(true); await b;
  assert.equal(status(h.render("/old")).type, "stamp");
  first.resolve(false); await a;
  assert.equal(status(h.render("/old")).type, "stamp");
  assert.equal(status(h.render("/new")), "");
});

test("native failure falls back, restores focus and telemetry omits the URL", async () => {
  const b = browser({ native: async () => { throw Error("denied"); } });
  events.length = 0;
  const url = "https://example.test/private-token";
  assert.equal(await copyLink(url, "wall", "wall"), true);
  assert.deepEqual(b.nodes, []);
  assert.equal(b.doc.activeElement, b.opener);
  assert.deepEqual(events, [["share", { method: "copy", content_type: "wall", context: "wall", result: "success" }]]);
  assert.ok(!JSON.stringify(events).includes(url));
});

test("fallback exceptions clean up and restore focus, without overriding a later focus change", async () => {
  let b = browser({ command: () => { throw Error("failed"); } });
  assert.equal(await copyText("private"), false);
  assert.deepEqual(b.nodes, []);
  assert.equal(b.doc.activeElement, b.opener);
  b = browser({ command: () => { b.other.focus(); throw Error("failed"); } });
  assert.equal(await copyText("private"), false);
  assert.deepEqual(b.nodes, []);
  assert.equal(b.doc.activeElement, b.other);
});

test("failed copy offers manual selection and reports failure without the link", async () => {
  const b = browser({ command: () => false });
  const h = fieldHarness(copyLink);
  events.length = 0;
  const tree = h.render("/private-token");
  await h.walk(tree, "button").props.onClick();
  assert.equal(status(h.render("/private-token")), "Couldn't copy. Select the link and copy it.");
  assert.equal(b.doc.activeElement, b.opener);
  assert.equal(events[0][1].result, "failure");
  assert.ok(!JSON.stringify(events).includes("private-token"));
});
