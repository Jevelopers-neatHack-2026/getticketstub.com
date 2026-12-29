import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, test } from "node:test";
import "./analytics-hooks.mjs";

// Exercise the real hooks with controlled browser font promises and a tiny hook host.
const mock = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react/jsx-runtime") return { url: mock("export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = Symbol.for(\"fragment\");"), shortCircuit: true };
    if (specifier === "react") return { url: mock("export const useState = (...a) => globalThis.proofHooks.useState(...a); export const useEffect = (...a) => globalThis.proofHooks.useEffect(...a); export const useCallback = f => f; export const useMemo = f => f(); export const useId = () => 'test';"), shortCircuit: true };
    if (specifier === "react-dom/client") return { url: mock("export const createRoot = () => ({ render() {}, unmount() {} });"), shortCircuit: true };
    if (specifier === "react-dom") return { url: mock("export const flushSync = f => f(); export const createPortal = element => element;"), shortCircuit: true };
    const approvalMocks = {
      "@/customer/account/api": "export const api = { approvals: () => Promise.resolve([]), approve: () => { globalThis.approvalCalls++; return Promise.resolve(); } }; export class ApiError extends Error {}",
      "@/customer/feedback-messages/messages": "export const messageFor = () => ({message: 'error'});",
      "@/customer/feedback-messages/report": "export const reportEvent = () => {};",
      "@/customer/desk/Desk": "export const PaperButton = 'button', PaperSheet = 'sheet', SourceMark = 'mark', Stamp = 'stamp';",
      "@/customer/pages/capabilities": "export const SIZE_COPY = {}; export const TIER_SIZES = {};",
      "../assets/assets": "export const validateOwnAssetsForOutput = () => ({ok:true, blocked:[], warnings:[]});",
      "./printed": "export const changesSince = () => ({first:true}); export const compositionParts = () => []; export const ownAssetSummary = () => null; export const printedLines = () => []; export const printedRowKeys = () => []; export const valueWords = () => '';",
      "./ApproveSheet.module.css": "export default {};",
    };
    if (context.parentURL?.includes('/approval/ApproveSheet.tsx') && approvalMocks[specifier]) return { url: mock(approvalMocks[specifier]), shortCircuit: true };
    const panelMocks = {
      "@/customer/desk/Desk": "export const PaperButton = 'paper-button', PunchTabs = 'tabs', TearLink = 'tear-link';",
      "@/customer/studio/feedback": "export const play = () => {};",
      "./TypographyPanel.module.css": "export default {};",
    };
    if (context.parentURL?.includes('/editor/TypographyPanel.tsx') && panelMocks[specifier]) return { url: mock(panelMocks[specifier]), shortCircuit: true };
    if (specifier.endsWith("/stub/StubView")) return { url: mock("export const StubView = () => null;"), shortCircuit: true };
    return next(specifier, context);
  },
});
const { useStubLayoutProof, useTypographyProof } = await import("../src/customer/studio/facts/fitProof.tsx");
const { newStub } = await import("../src/customer/studio/fixtures.ts");

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness(hook) {
  const states = [], effects = [];
  let cursor = 0;
  globalThis.proofHooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = initial;
      return [states[i], (next) => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!effects[i] || deps.some((d, n) => d !== effects[i].deps[n])) {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: fn() };
      }
    },
  };
  return (...args) => { cursor = 0; return hook(...args); };
}

const originalGetComputedStyle = globalThis.getComputedStyle;
afterEach(() => {
  if (originalGetComputedStyle === undefined) delete globalThis.getComputedStyle;
  else globalThis.getComputedStyle = originalGetComputedStyle;
});

function browser(promise) {
  globalThis.getComputedStyle = () => ({ visibility: "visible" });
  const fonts = { ready: promise, *[Symbol.iterator]() {} };
  const figure = { querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({}) };
  globalThis.document = {
    fonts,
    createElement: () => ({ style: {}, setAttribute() {}, remove() {}, children: [], getBoundingClientRect() {}, firstElementChild: figure }),
    body: { appendChild() {} },
  };
  return fonts;
}
const stub = () => newStub({ type: "generic", title: "Proof", venue: "Hall", dateISO: "2026-10-10", facts: [] }, "proof");
const settle = () => new Promise((resolve) => setImmediate(resolve));

for (const [name, hook] of [["layout", useStubLayoutProof], ["typography", useTypographyProof]]) {
  test(`${name}: proof waits for fonts even without custom typography`, async () => {
    const pending = deferred();
    browser(pending.promise);
    const render = harness(hook);
    const current = stub();
    render(current);
    await settle();
    assert.equal(render(current).status, "checking");
    pending.resolve();
    await settle();
    assert.equal(render(current).status, "ready");
  });
  test(`${name}: rejection, retry, edit during retry and late previous result`, async () => {
    const first = deferred();
    const fonts = browser(first.promise);
    const render = harness(hook);
    const original = stub();
    assert.equal(render(original).status, "checking");
    first.reject(new Error("measurement failed"));
    await settle();
    let state = render(original);
    assert.equal(state.status, "failed");
    const retry = deferred();
    fonts.ready = retry.promise;
    state.retry();
    assert.equal(render(original).status, "checking");
    const next = deferred();
    fonts.ready = next.promise;
    const edited = { ...original, updatedAt: "edited" };
    assert.equal(render(edited).status, "checking");
    retry.resolve();
    await settle();
    assert.equal(render(edited).status, "checking");
    next.resolve();
    await settle();
    state = render(edited);
    assert.equal(state.status, "ready");
    if (name === "layout") assert.deepEqual(state.result.facts, []);
  });
  test(`${name}: retry can recover for the same stub`, async () => {
    const first = deferred();
    const fonts = browser(first.promise);
    const render = harness(hook);
    const current = stub();
    render(current);
    first.reject(new Error("offline"));
    await settle();
    const retry = deferred();
    fonts.ready = retry.promise;
    render(current).retry();
    assert.equal(render(current).status, "checking");
    retry.resolve();
    await settle();
    assert.equal(render(current).status, "ready");
  });
}


test("approval stays disabled and makes no request through rejection and retry", async () => {
  const { ApproveSheet } = await import("../src/customer/studio/approval/ApproveSheet.tsx");
  const pending = deferred();
  const fonts = browser(pending.promise);
  globalThis.approvalCalls = 0;
  const current = stub();
  const shell = ApproveSheet({ stub: current, open: true, onClose() {}, onApproved() {} });
  const review = shell.props.children;
  const render = harness(review.type);
  const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...[].concat(node.props?.children ?? []).flat(Infinity).flatMap(nodes)];
  const stamp = (tree) => nodes(tree).find((n) => n.type === "stamp");
  let tree = render(review.props);
  assert.equal(stamp(tree).props.disabled, true);
  stamp(tree).props.onClick();
  assert.equal(globalThis.approvalCalls, 0);
  pending.reject(new Error("measurement unavailable"));
  await settle();
  tree = render(review.props);
  assert.equal(stamp(tree).props.disabled, true);
  const buttons = nodes(tree).filter((n) => n.type === "button");
  assert.ok(buttons.some((n) => n.props.children === "Retry layout check"));
  assert.ok(buttons.some((n) => n.props.children === "Retry typography check"));
  stamp(tree).props.onClick();
  assert.equal(globalThis.approvalCalls, 0);
  const recovery = deferred();
  fonts.ready = recovery.promise;
  for (const button of buttons.filter((n) => String(n.props.children).startsWith("Retry"))) button.props.onClick();
  tree = render(review.props);
  assert.equal(stamp(tree).props.disabled, true);
  recovery.resolve();
  await settle();
  tree = render(review.props);
  assert.equal(stamp(tree).props.disabled, false);
  assert.deepEqual(nodes(tree).find((n) => n.type.name === "StubView").props.recordedFallbacks, []);
  await stamp(tree).props.onClick();
  assert.equal(globalThis.approvalCalls, 1);
});

test("failure notices give retries without inventing overflow", async () => {
  const { FactFitNotice, TypographyFitNotice } = await import("../src/customer/studio/facts/fitProof.tsx");
  const current = newStub({ type: "generic", title: "Proof", venue: "Hall", dateISO: "2026-10-10", facts: [
    { id: "extra", label: "Selected fact", value: "Selected fact", source: "fixture", confidence: 1, provenance: "simulated", kept: true },
  ] }, "proof-fact");
  for (const [notice, label] of [[FactFitNotice, "Retry layout check"], [TypographyFitNotice, "Retry typography check"]]) {
    const pending = deferred();
    browser(pending.promise);
    const render = harness(notice);
    render({ stub: current });
    pending.reject(new Error("failure"));
    await settle();
    const tree = render({ stub: current });
    const text = JSON.stringify(tree);
    assert.match(text, /Could not check/);
    assert.ok(text.includes(label));
    assert.doesNotMatch(text, /overflow|Selected fact/);
  }
});


test("typography panel exposes failure and retry, then restores findings", async () => {
  const { TypographyPanel } = await import("../src/customer/studio/editor/TypographyPanel.tsx");
  const pending = deferred();
  const fonts = browser(pending.promise);
  const current = newStub({ type: "generic", title: "東京", venue: "Hall", dateISO: "2026-10-10", facts: [] }, "panel");
  const props = { stub: current, onChange() {} };
  const render = harness(TypographyPanel);
  const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...[].concat(node.props?.children ?? []).flat(Infinity).flatMap(nodes)];
  render(props);
  pending.reject(new Error("unavailable"));
  await settle();
  let tree = render(props);
  assert.match(JSON.stringify(tree), /Could not check typography locally/);
  assert.doesNotMatch(JSON.stringify(tree), /contains glyphs outside/);
  const retry = nodes(tree).find((n) => n.type === "button" && n.props.children === "Retry typography check");
  assert.ok(retry);
  assert.doesNotMatch(JSON.stringify(render({ ...props, hideProof: true })), /Could not check typography locally|Retry typography check/);
  const recovery = deferred();
  fonts.ready = recovery.promise;
  retry.props.onClick();
  assert.doesNotMatch(JSON.stringify(render(props)), /Could not check typography locally|contains glyphs outside/);
  recovery.resolve();
  await settle();
  tree = render(props);
  assert.match(JSON.stringify(tree), /Title contains glyphs outside curated Latin font coverage/);
  assert.doesNotMatch(JSON.stringify(tree), /Retry typography check/);
  assert.doesNotMatch(JSON.stringify(render({ ...props, hideProof: true })), /contains glyphs outside/);
});
