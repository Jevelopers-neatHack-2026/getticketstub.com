import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import ts from "typescript";
import { createBatchPasteOwnership } from "../src/customer/start/batch-paste.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url));
        if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`${specifier}${ext}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts") || url.endsWith(".tsx")) {
      return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText };
    }
    return nextLoad(url, context);
  },
});

const make = await import("../src/customer/start/make.ts");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Render the actual BatchIntake function with deterministic React hook slots. All
// events below go through the component's rendered handlers.
function harness() {
  const source = readFileSync(new URL("../src/customer/start/BatchIntake.tsx", import.meta.url), "utf8");
  const component = source.slice(source.indexOf("const cx ="));
  const js = ts.transpileModule(component.replace("export function BatchIntake", "function BatchIntake"), {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const slots = [];
  const effects = [];
  const cleanups = [];
  let cursor = 0;
  let focused = 0;
  const React = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) };
  const useState = (initial) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
  };
  const useRef = (initial) => {
    const index = cursor++;
    return slots[index] ??= { current: initial };
  };
  const useId = () => `id-${cursor++}`;
  const useEffect = (effect, deps = []) => {
    const index = cursor++;
    const previous = slots[index];
    if (!previous || deps.some((dep, i) => dep !== previous.deps[i])) {
      effects.push(() => {
        previous?.cleanup?.();
        const cleanup = effect();
        slots[index] = { deps, cleanup };
        if (cleanup) cleanups[index] = cleanup;
      });
    }
  };
  const BatchIntake = new Function(
    "React", "useEffect", "useId", "useRef", "useState", "useRouter", "PaperButton", "Stamp", "TearLink",
    "count", "errorCode", "flow", "failureCopy", "researchEvent", "BATCH_LINK_LIMIT", "existingStubForUrl",
    "isMultiLinePaste", "keepStubResult", "parseBatchPaste", "removeBatchRow", "updateBatchRowText", "withBatchRows", "s", "createBatchPasteOwnership",
    `${js}; return BatchIntake;`,
  )(
    React, useEffect, useId, useRef, useState, () => ({ push() {} }), "button", "button", "button",
    (n) => n, () => "unknown", () => {}, () => "Unable to read link", async () => ({}), make.BATCH_LINK_LIMIT,
    make.existingStubForUrl, make.isMultiLinePaste, make.keepStubResult, make.parseBatchPaste, make.removeBatchRow,
    make.updateBatchRowText, make.withBatchRows, {}, createBatchPasteOwnership,
  );
  const walk = (node, predicate) => {
    if (!node || typeof node !== "object") return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = walk(child, predicate);
      if (found) return found;
    }
    return undefined;
  };
  const render = (extra = {}) => {
    cursor = 0;
    const tree = BatchIntake({ entry: "home", titleId: "title", initialSummary: null, onExitBatch() { focused += 100; }, ...extra });
    const textarea = walk(tree, (node) => node.type === "textarea");
    if (textarea) textarea.props.ref.current = { focus() { focused++; } };
    effects.splice(0).forEach((run) => run());
    return tree;
  };
  return {
    render,
    walk,
    get focused() { return focused; },
    button(tree, label) { return walk(tree, (node) => node.type === "button" && node.children?.join("") === label); },
    textarea(tree) { return walk(tree, (node) => node.type === "textarea"); },
    announcement(tree) { return walk(tree, (node) => node.props?.["data-announce"] !== undefined)?.children?.join(""); },
    unmount() { cleanups.forEach((cleanup) => cleanup?.()); },
  };
}

test("out-of-order reads let only the newest Paste request update the real component", async () => {
  const first = deferred(), second = deferred();
  let reads = 0;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { readText: () => (++reads === 1 ? first.promise : second.promise) } } });
  const h = harness();
  let tree = h.render();
  const initialFocus = h.focused;
  const older = h.button(tree, "Paste").props.onClick();
  const newer = h.button(tree, "Paste").props.onClick();
  second.resolve("https://example.com/new"); await newer;
  tree = h.render();
  assert.match(h.announcement(tree), /1 ready/);
  first.resolve("https://example.com/old"); await older;
  tree = h.render();
  assert.match(h.announcement(tree), /1 ready/);
  assert.ok(JSON.stringify(tree).includes("https://example.com/new"));
  assert.ok(!JSON.stringify(tree).includes("https://example.com/old"));
  assert.equal(h.focused, initialFocus);
});

test("manual entry before a delayed denial keeps the entered text and does not announce or focus", async () => {
  const pending = deferred();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { readText: () => pending.promise } } });
  const h = harness();
  let tree = h.render();
  const initialFocus = h.focused;
  const request = h.button(tree, "Paste").props.onClick();
  h.textarea(tree).props.onChange({ target: { value: "https://example.com/typed" } });
  pending.reject(new Error("denied")); await request;
  tree = h.render();
  assert.equal(h.textarea(tree).props.value, "https://example.com/typed");
  assert.doesNotMatch(h.announcement(tree), /won't let us read/);
  assert.equal(h.focused, initialFocus);
});

test("successful direct paste while a read waits owns the summary", async () => {
  const pending = deferred();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { readText: () => pending.promise } } });
  const h = harness();
  let tree = h.render();
  const initialFocus = h.focused;
  const request = h.button(tree, "Paste").props.onClick();
  h.textarea(tree).props.onPaste({ clipboardData: { getData: () => "https://example.com/direct\nhttps://example.com/second" }, preventDefault() {} });
  tree = h.render();
  assert.match(h.announcement(tree), /2 ready/);
  pending.resolve("https://example.com/stale"); await request;
  assert.match(h.announcement(h.render()), /2 ready/);
  assert.equal(h.focused, initialFocus);
});

test("Check links invalidates the delayed Paste result", async () => {
  const pending = deferred();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { readText: () => pending.promise } } });
  const h = harness();
  let tree = h.render();
  const request = h.button(tree, "Paste").props.onClick();
  h.textarea(tree).props.onChange({ target: { value: "https://example.com/manual" } });
  tree = h.render();
  h.button(tree, "Check links").props.onClick();
  tree = h.render();
  assert.match(h.announcement(tree), /1 ready/);
  pending.resolve("https://example.com/stale"); await request;
  assert.match(h.announcement(h.render()), /1 ready/);
  assert.ok(JSON.stringify(h.render()).includes("https://example.com/manual"));
});

test("Paste new list clears raw text and Back invalidates pending reads", async () => {
  const pending = deferred();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { readText: () => pending.promise } } });
  const h = harness();
  let tree = h.render();
  const initialFocus = h.focused;
  const request = h.button(tree, "Paste").props.onClick();
  h.button(tree, "Back to single link").props.onClick();
  pending.resolve("https://example.com/late"); await request;
  assert.equal(h.focused, initialFocus + 100);

  const pendingExit = deferred();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { readText: () => pendingExit.promise } } });
  const leaving = harness();
  tree = leaving.render();
  const beforeUnmountFocus = leaving.focused;
  const exitingRequest = leaving.button(tree, "Paste").props.onClick();
  leaving.unmount();
  pendingExit.reject(new Error("denied")); await exitingRequest;
  assert.equal(leaving.focused, beforeUnmountFocus);

  const h2 = harness();
  tree = h2.render({ initialSummary: make.parseBatchPaste("https://example.com/old") });
  h2.button(tree, "Paste new list").props.onClick();
  tree = h2.render();
  assert.equal(h2.textarea(tree).props.value, "");
});
