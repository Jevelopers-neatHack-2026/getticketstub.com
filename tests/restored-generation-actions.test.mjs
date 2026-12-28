import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import "./analytics-hooks.mjs";
import { loadStatus } from "../src/customer/studio/generation/status-store.ts";

// Exercise the actual component and callbacks with a hook host and fake controller.
// Storage recovery uses the real status loader; no browser or provider is involved.
const source = ts.transpileModule(readFileSync(new URL("../src/customer/studio/generation/GenerationStatus.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const jsx = (type, props) => ({ type, props });
const modules = {
  react: { useRef: (current) => ({ current }), useState: (initial) => [initial, () => {}], useEffect() {}, useLayoutEffect() {} },
  "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
  "@/customer/desk/Desk": { PaperButton: "button" },
  "./useGeneration": { useGenerationOp: (controller, stubId) => controller.get(stubId) },
  "./focus-handoff": { captureFocusHandoff: () => null },
  "./GenerationStatus.module.css": { default: {} },
};
const exports = {};
vm.runInNewContext(source, { exports, require: (name) => modules[name] });
const descendants = (node) => Array.isArray(node) ? node.flatMap(descendants) : !node || typeof node !== "object" ? [] : [node, ...descendants(node.props?.children)];
const text = (node) => typeof node === "string" ? node : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
const base = { runId: "run", stubId: "stub", sourceVersionId: "v0", sourceRevision: 0, via: "sheet", startedAt: 1, endedAt: 2,
  phase: "failed", code: "provider_unavailable", message: "The image service is unavailable. Your current art and edits are unchanged. Try again starts a new request." };
function restored(op) {
  const storage = { getItem: () => JSON.stringify({ stub: op }) };
  return loadStatus("stub", storage);
}
function setup(op, canRetry) {
  const calls = [];
  const controller = { get: () => op, canRetry: () => canRetry, retry: (id) => { calls.push(["retry", id]); return Promise.resolve(); } };
  const tree = exports.GenerationStatus({ controller, stubId: "stub", onOpenRemix: () => calls.push(["remix"]) });
  return { tree, calls, buttons: descendants(tree).filter((node) => node.type === "button") };
}
function verify(op, canRetry, label, expected) {
  const { tree, buttons, calls } = setup(op, canRetry);
  assert.deepEqual(buttons.map(text), [label, "Dismiss"]);
  assert.deepEqual(calls, [], "mount must not generate or open Remix");
  buttons[0].props.onClick({ currentTarget: {} });
  assert.deepEqual(calls, [expected]);
  return text(tree);
}
test("restored failure preserves its reason and offers Remix", () => {
  const message = verify(restored(base), false, "Open Remix", ["remix"]);
  assert.match(message, /The image service is unavailable/);
  assert.match(message, /Open Remix to start a new request/);
  assert.doesNotMatch(message, /Try again/);
});
test("restored unavailable preview opens Remix", () => {
  const message = verify(restored({ ...base, phase: "ready" }), false, "Open Remix", ["remix"]);
  assert.match(message, /preview was ready but was not applied/i);
});
for (const phase of ["failed", "canceled", "interrupted"]) {
  for (const canRetry of [false, true]) test(`${phase} uses retry eligibility for its action (${canRetry})`, () => {
    verify({ ...base, phase }, canRetry, canRetry ? "Try again" : "Open Remix", canRetry ? ["retry", "run"] : ["remix"]);
  });
}
