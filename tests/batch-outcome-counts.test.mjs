import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText };
    return next(url, context);
  },
});
const make = await import("../src/customer/start/make.ts");
const batchPaste = await import("../src/customer/start/batch-paste.ts");
const { failureCopy } = await import("../src/customer/studio/research/client.ts");

function panel(initialSummary, findExisting = () => undefined) {
  const state = [], calls = [], attempts = new Map();
  let cursor = 0, tree;
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial; return [state[i], (value) => { state[i] = typeof value === "function" ? value(state[i]) : value; }]; },
    useRef(initial) { const i = cursor++; return state[i] ??= { current: initial }; },
    useId() { cursor++; return "test"; },
    useEffect() { cursor++; },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const source = readFileSync(new URL("../src/customer/start/BatchIntake.tsx", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  const mockMake = { ...make, existingStubForUrl: findExisting, keepStubResult: (event) => ({ id: `stub-${event.title}`, created: true, stored: true }) };
  const modules = {
    "react": hooks, "react/jsx-runtime": { jsx, jsxs: jsx }, "next/navigation": { useRouter: () => ({ push() {} }) },
    "@/customer/desk/Desk": { PaperButton: "button", Stamp: "button", TearLink: "button" },
    "@/customer/flows/events": { count: (n) => n, errorCode: () => "failed", flow() {} },
    "@/customer/studio/research/client": { failureCopy, researchEvent: async ({ url }) => { calls.push(url); const n = (attempts.get(url) ?? 0) + 1; attempts.set(url, n); if (url.endsWith('/fail') && n === 1) throw new Error('private diagnostic'); return { title: url }; } },
    "./make": mockMake, "./batch-paste": batchPaste, "./StudioStart.module.css": { default: {} },
  };
  vm.runInNewContext(code, { exports, require: (name) => { if (!(name in modules)) throw Error(name); return modules[name]; }, Math });
  const render = () => { cursor = 0; tree = exports.BatchIntake({ entry: "home", titleId: "title", initialSummary, onExitBatch() {} }); return tree; };
  const nodes = () => { const result = []; const walk = (node) => { if (!node || typeof node !== "object") return; if (Array.isArray(node)) return node.forEach(walk); result.push(node); walk(node.props?.children); }; walk(tree); return result; };
  const text = (node) => { const children = node?.props?.children; return Array.isArray(children) ? children.map((x) => typeof x === 'object' ? text(x) : x ?? '').join('') : typeof children === 'object' ? text(children) : String(children ?? ''); };
  const button = (label) => nodes().find((n) => n.type === "button" && (n.props['aria-label'] === label || text(n) === label));
  const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); render(); };
  render();
  return { render, nodes, text, button, calls, flush };
}

test("batch harness renders the intake with clipboard ownership enabled", () => {
  const p = panel(null);
  assert.ok(p.button("Paste"));
  assert.ok(p.button("Check links"));
});

test("mixed outcomes, retry and correction keep Add and progress in sync", async () => {
  const p = panel(make.parseBatchPaste("bad input\nhttps://example.com/ok\nhttps://example.com/fail\nalso invalid", () => undefined));
  assert.ok(p.button("Add 2 links"));
  const add = p.button("Add 2 links");
  add.props.onClick(); add.props.onClick(); p.render();
  assert.ok(p.button("Adding links…").props.disabled);
  await p.flush();
  assert.equal(p.button("Add 2 links"), undefined);
  assert.ok(p.button("Retry line 3"));
  assert.ok(p.nodes().some((n) => p.text(n) === "We couldn't read that link."));
  assert.ok(!p.nodes().some((n) => p.text(n).includes("private diagnostic")));
  assert.ok(p.nodes().some((n) => p.text(n) === "Finished: 1 added, 0 reopened, 1 failed"));
  p.button("Retry line 3").props.onClick(); await p.flush();
  assert.ok(p.nodes().some((n) => p.text(n) === "Finished: 2 added, 0 reopened, 0 failed"));
  let input = p.nodes().find((n) => n.type === "input" && n.props.value === "bad input");
  input.props.onChange({ target: { value: "https://example.com/ok" } }); p.render();
  p.button("Apply line 1").props.onClick(); p.render();
  assert.ok(p.button("Open stub for line 2"));
  assert.ok(p.nodes().some((n) => n.props?.["data-announce"] && p.text(n) === "Line 1 removed as a duplicate of line 2. 0 links ready."));
  input = p.nodes().find((n) => n.type === "input" && n.props.value === "also invalid");
  input.props.onChange({ target: { value: "https://example.com/new" } }); p.render();
  p.button("Apply line 4").props.onClick(); p.render();
  p.button("Add 1 link").props.onClick(); await p.flush();
  assert.ok(p.nodes().some((n) => p.text(n) === "Finished: 3 added, 0 reopened, 0 failed"));
  assert.equal(p.nodes().some((n) => n.type === "button" && /^Add (?:\d|links)/.test(p.text(n)) && !n.props.disabled), false);
  assert.deepEqual(p.calls, ["https://example.com/ok", "https://example.com/fail", "https://example.com/fail", "https://example.com/new"]);
});

test("editing an earlier invalid line to a failed row preserves its retry target", () => {
  let s = make.parseBatchPaste("bad input\nhttps://example.com/fail", () => undefined);
  const failed = { ...s.rows[1], status: "failed", errorMessage: "try again" };
  s = { ...s, rows: [s.rows[0], failed] };
  s = make.updateBatchRowText(s, s.rows[0].id, "https://example.com/fail", { commitDuplicates: true, findExisting: () => undefined });
  assert.equal(s.rows.length, 1);
  assert.deepEqual(s.rows[0], { ...failed, duplicateOfLine: undefined });
});


test("starting with an uncommitted duplicate runs the retained pending row once", async () => {
  const p = panel(make.parseBatchPaste("bad input\nhttps://example.com/ok", () => undefined));
  const input = p.nodes().find((n) => n.type === "input" && n.props.value === "bad input");
  input.props.onChange({ target: { value: "https://example.com/ok" } }); p.render();
  p.button("Add 1 link").props.onClick(); await p.flush();
  assert.deepEqual(p.calls, ["https://example.com/ok"]);
  assert.ok(p.button("Open stub for line 1"));
  assert.ok(p.nodes().some((n) => p.text(n) === "Finished: 1 added, 0 reopened, 0 failed"));
});

test("synchronous wall reopening announces the uncommitted duplicate and outcome", async () => {
  const url = "https://example.com/ok";
  const p = panel(make.parseBatchPaste(`bad input\n${url}`, () => undefined), () => ({ id: "wall-stub", event: { title: "Existing stub" } }));
  const input = p.nodes().find((n) => n.type === "input" && n.props.value === "bad input");
  input.props.onChange({ target: { value: url } }); p.render();
  p.button("Add 1 link").props.onClick(); await p.flush();
  assert.deepEqual(p.calls, []);
  assert.ok(p.button("Open stub for line 1"));
  assert.ok(p.nodes().some((n) => n.props?.["data-announce"] && p.text(n) === "Line 2 removed as a duplicate of line 1. Batch complete: 1 reopened."));
});

test("removing the row matched by a draft restores its ready and wall counts", () => {
  const url = "https://example.com/ok";
  const wall = { id: "wall-stub", event: { title: "Existing stub" } };
  let summary = make.parseBatchPaste(`bad input\n${url}`, () => wall);
  summary = make.updateBatchRowText(summary, summary.rows[0].id, url, { findExisting: () => wall });
  assert.equal(summary.rows[0].duplicateOfLine, 2);
  summary = make.removeBatchRow(summary, summary.rows[1].id);
  assert.equal(summary.rows[0].duplicateOfLine, undefined);
  assert.equal(summary.validCount, 1);
  assert.equal(summary.existingCount, 1);
});

test("blur before Add retains duplicate line numbers through synchronous reopening", async () => {
  const url = "https://example.com/ok";
  const p = panel(make.parseBatchPaste(`bad input\n${url}`, () => undefined), () => ({ id: "wall-stub", event: { title: "Existing stub" } }));
  let input = p.nodes().find((n) => n.type === "input" && n.props.value === "bad input");
  input.props.onChange({ target: { value: url } }); p.render();
  input = p.nodes().find((n) => n.type === "input" && n.props.value === url);
  input.props.onBlur(); p.render();
  p.button("Add 1 link").props.onClick(); await p.flush();
  assert.deepEqual(p.calls, []);
  assert.ok(p.nodes().some((n) => n.props?.["data-announce"] && p.text(n) === "Line 2 removed as a duplicate of line 1. Batch complete: 1 reopened."));
});
