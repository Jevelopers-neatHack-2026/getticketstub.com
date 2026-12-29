import assert from "node:assert/strict";
import { test, beforeEach, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const src = new URL("../src/", import.meta.url);
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const tsFile = (url) => [".ts", ".tsx"].map((ext) => new URL(`${url.href}${ext}`)).find((u) => existsSync(fileURLToPath(u)));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".module.css")) return stub("export default {};");
    if (specifier === "@/customer/desk/Desk") return stub("export const PaperButton = () => null; export const TearLink = () => null;");
    if (specifier === "@/customer/a11y/announce") return stub("export const useAnnounce = () => {};");
    if (specifier === "@/customer/feedback-messages/report") return stub("export const reportEvent = (...a) => globalThis.downloadTest.report(...a);");
    if (specifier === "@/customer/account/sync") return stub("export const isOnServer = () => globalThis.downloadTest.acknowledged;");
    if (specifier === "@/customer/account/useAccount") return stub("export const getAccountState = () => ({status: globalThis.downloadTest.status});");
    if (specifier === "@/customer/analytics/track") return stub("export const track = (...a) => globalThis.downloadTest.flow(...a);");
    if (specifier === "../feedback") return stub("export const play = (...a) => globalThis.downloadTest.play(...a);");
    if (specifier === "./exportStub") return stub("export const renderStubPng = (...a) => globalThis.downloadTest.render(...a); export const deliverPng = (...a) => globalThis.downloadTest.deliver(...a); export const stubFileName = (_, side) => `ticket-${side}.png`;");
    if (specifier.startsWith("@/")) {
      const u = tsFile(new URL(specifier.slice(2), src));
      if (u) return { url: u.href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      const u = tsFile(new URL(specifier, context.parentURL));
      if (u) return { url: u.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("file:") && /\.tsx?$/.test(new URL(url).pathname)) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }, fileName: fileURLToPath(url) }).outputText,
    };
    return next(url, context);
  },
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { DownloadStub } = await import("../src/customer/studio/download/DownloadStub.tsx");
const { act, createElement } = React;
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const roots = [];
function mount({ status = "in", acknowledged = true } = {}) {
  const renders = [], deliveries = [], events = [], sounds = [];
  globalThis.downloadTest = {
    status, acknowledged,
    render(_stub, side) { renders.push({ side }); return Promise.resolve(new Blob([side])); },
    deliver(blob, filename) { const d = deferred(); deliveries.push({ ...d, blob, filename }); return d.promise; },
    flow: (...args) => events.push(args), report: (...args) => events.push(args), play: (...args) => sounds.push(args),
  };
  const out = {};
  function Probe() { out.tree = DownloadStub({ stub: { id: "stub" }, context: "editor" }); return null; }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container); roots.push(root);
  const row = () => out.tree.props.children[0].props.children;
  const progress = () => out.tree.props.children[2].props;
  return { renders, deliveries, events, sounds, root, row, progress, render: () => act(() => root.render(createElement(Probe))), click: (index) => act(async () => { row()[index].props.onClick(); await Promise.resolve(); }), retry: () => act(async () => { progress().onRetry(); await Promise.resolve(); }), unmount: () => act(() => root.unmount()) };
}
const settle = (fn) => act(async () => { fn(); await Promise.resolve(); });
beforeEach((t) => t.mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(async (t) => { for (const root of roots.splice(0)) await act(() => root.unmount()); t.mock.timers.reset(); });

test("delivery failure reports bounded fields once and back retry succeeds", async () => {
  const m = mount(); await m.render(); await m.click(1);
  assert.equal(m.deliveries[0].filename, "ticket-back.png");
  await settle(() => m.deliveries[0].reject(new Error("private raw delivery detail")));
  assert.equal(m.progress().state.phase, "failed");
  assert.equal(m.row()[1].props.disabled, false);
  assert.equal(m.sounds.length, 0);
  assert.equal(m.events.length, 2);
  assert.deepEqual(m.events[0], ["stub_download", { side: "back", context: "editor", method: "none", result: "generated", error_code: "unknown" }]);
  assert.equal(m.events[1][0], "artifact_downloaded");
  assert.deepEqual({ ...m.events[1][1], durationMs: 0 }, { side: "back", context: "editor", method: "failed", code: "unknown", durationMs: 0 });
  assert.ok(m.events[1][1].durationMs >= 0);
  assert.equal(m.events[1][2], "stub");
  assert.doesNotMatch(JSON.stringify(m.events), /private raw delivery detail/);
  await m.retry();
  assert.deepEqual(m.renders.map(({ side }) => side), ["back", "back"]);
  assert.equal(m.deliveries[1].filename, "ticket-back.png");
  await settle(() => m.deliveries[1].resolve("download"));
  assert.equal(m.progress().state.phase, "done");
  assert.equal(m.progress().labels.done, "Saved to your downloads");
  assert.deepEqual(m.sounds, [["success"]]);
});

for (const [name, options] of [["guest", { status: "out" }], ["unacknowledged stub", { acknowledged: false }]]) {
  test(`${name} receives flow failure but no artifact report`, async () => {
    const m = mount(options); await m.render(); await m.click(0);
    await settle(() => m.deliveries[0].reject(new Error("private raw delivery detail")));
    assert.deepEqual(m.events, [["stub_download", { side: "front", context: "editor", method: "none", result: "generated", error_code: "unknown" }]]);
    assert.equal(m.sounds.length, 0);
  });
}

test("unmount suppresses late delivery failure reports and sound", async () => {
  const m = mount(); await m.render(); await m.click(0); await m.unmount();
  await settle(() => m.deliveries[0].reject(new Error("private raw delivery detail")));
  assert.deepEqual(m.events, []); assert.deepEqual(m.sounds, []);
});

test("cancelled delivery remains neutral", async () => {
  const m = mount(); await m.render(); await m.click(0);
  await settle(() => m.deliveries[0].resolve("cancelled"));
  assert.equal(m.progress().state.phase, "idle");
  assert.deepEqual(m.events, [["stub_download", { side: "front", context: "editor", method: "cancelled", result: "generated" }]]);
  assert.deepEqual(m.sounds, []);
});


test("render failure reports failed generation without attempting delivery", async () => {
  const m = mount();
  globalThis.downloadTest.render = () => Promise.reject(new Error("private render detail"));
  await m.render(); await m.click(0);
  assert.equal(m.progress().state.phase, "failed");
  assert.equal(m.deliveries.length, 0);
  assert.deepEqual(m.events[0], ["stub_download", { side: "front", context: "editor", method: "none", result: "failed", error_code: "unknown" }]);
  assert.equal(m.events[1][0], "artifact_downloaded");
  assert.deepEqual({ ...m.events[1][1], durationMs: 0 }, { side: "front", context: "editor", method: "failed", code: "unknown", durationMs: 0 });
  assert.equal(m.events[1][2], "stub");
  assert.doesNotMatch(JSON.stringify(m.events), /private render detail/);
});
