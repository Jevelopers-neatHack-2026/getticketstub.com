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
    if (specifier === "@/customer/account/sync") return stub("export const isOnServer = () => true;");
    if (specifier === "@/customer/account/useAccount") return stub("export const getAccountState = () => ({status:'in'});");
    if (specifier === "@/customer/flows/events") return stub("export const flow = (...a) => globalThis.downloadTest.flow(...a); export const errorCode = () => 'failed';");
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
function mount() {
  const renders = [], deliveries = [], events = [], sounds = [];
  globalThis.downloadTest = {
    render(_stub, side) { const d = deferred(); renders.push({ ...d, side }); return d.promise; },
    deliver(blob, filename) { const d = deferred(); deliveries.push({ ...d, blob, filename }); return d.promise; },
    flow: (...args) => events.push(args), report: (...args) => events.push(args), play: (...args) => sounds.push(args),
  };
  const out = {};
  function Probe() { out.tree = DownloadStub({ stub: { id: "stub" }, context: "editor" }); return null; }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container); roots.push(root);
  const row = () => out.tree.props.children[0].props.children;
  const progress = () => out.tree.props.children[2].props;
  return { renders, deliveries, events, sounds, root, row, progress, render: () => act(() => root.render(createElement(Probe))), click: (index) => act(() => { row()[index].props.onClick(); }), retry: () => act(() => { progress().onRetry(); }), unmount: () => act(() => root.unmount()) };
}
const settle = (fn) => act(async () => { fn(); await Promise.resolve(); });
beforeEach((t) => t.mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(async (t) => { for (const root of roots.splice(0)) await act(() => root.unmount()); t.mock.timers.reset(); });
const unknown = (t) => act(() => t.mock.timers.tick(20_000));

test("front retry wins over a late first render", async (t) => {
  const m = mount(); await m.render(); await m.click(0); await unknown(t); await m.retry();
  await settle(() => m.renders[1].resolve("new"));
  assert.equal(m.deliveries[0].filename, "ticket-front.png"); assert.equal(m.deliveries[0].blob, "new");
  await settle(() => m.deliveries[0].resolve("download"));
  assert.equal(m.progress().state.phase, "done"); assert.equal(m.progress().labels.done, "Saved to your downloads");
  await settle(() => m.renders[0].resolve("old"));
  assert.equal(m.deliveries.length, 1); assert.equal(m.progress().labels.done, "Saved to your downloads"); assert.equal(m.sounds.length, 1);
});

test("switching to the back invalidates the pending front render", async (t) => {
  const m = mount(); await m.render(); await m.click(0); await unknown(t); await m.click(1);
  await settle(() => m.renders[0].resolve("front")); assert.equal(m.deliveries.length, 0);
  await settle(() => m.renders[1].resolve("back")); assert.equal(m.deliveries[0].filename, "ticket-back.png");
  await settle(() => m.deliveries[0].resolve("tab")); assert.match(m.progress().labels.done, /Opened in a new tab/); assert.equal(m.deliveries.length, 1);
});

test("an open delivery blocks retries until cancellation and then allows a fresh attempt", async (t) => {
  const m = mount(); await m.render(); await m.click(0); const retry = m.progress().onRetry;
  await settle(() => m.renders[0].resolve("front")); await unknown(t);
  assert.equal(m.progress().onRetry, undefined); assert.equal(m.row()[0].props.disabled, true); assert.equal(m.row()[1].props.disabled, true);
  await act(() => retry()); await m.click(1); assert.equal(m.renders.length, 1); assert.equal(m.deliveries.length, 1);
  await settle(() => m.deliveries[0].resolve("cancelled")); assert.equal(m.progress().state.phase, "idle"); assert.equal(m.sounds.length, 0);
  await m.click(1); await settle(() => m.renders[1].resolve("back")); assert.equal(m.deliveries[1].filename, "ticket-back.png");
  await settle(() => m.deliveries[1].resolve("share")); assert.equal(m.progress().labels.done, "Saved"); assert.equal(m.sounds.length, 1);
});

test("unmount prevents late rendering and completion side effects", async () => {
  const m = mount(); await m.render(); await m.click(0); await m.unmount(); await settle(() => m.renders[0].resolve("late"));
  assert.equal(m.deliveries.length, 0); assert.equal(m.events.length, 0); assert.equal(m.sounds.length, 0);
  const n = mount(); await n.render(); await n.click(0); await settle(() => n.renders[0].resolve("front")); await n.unmount();
  await settle(() => n.deliveries[0].resolve("download")); assert.equal(n.events.length, 0); assert.equal(n.sounds.length, 0);
});

test("late completion without retry still delivers and reports success", async (t) => {
  const m = mount(); await m.render(); await m.click(0); await unknown(t); await settle(() => m.renders[0].resolve("late"));
  assert.equal(m.deliveries[0].filename, "ticket-front.png"); await settle(() => m.deliveries[0].resolve("download"));
  assert.equal(m.progress().state.phase, "done"); assert.equal(m.progress().labels.done, "Saved to your downloads"); assert.equal(m.sounds.length, 1);
});

test("stale render failure has no reporting or effect on the new attempt", async (t) => {
  const m = mount(); await m.render(); await m.click(0); await unknown(t); await m.click(1);
  await settle(() => m.renders[0].reject(new Error("old failure")));
  assert.equal(m.events.length, 0); assert.equal(m.progress().state.phase, "sending");
  await settle(() => m.renders[1].resolve("back")); await settle(() => m.deliveries[0].resolve("download"));
  assert.equal(m.deliveries[0].filename, "ticket-back.png"); assert.equal(m.progress().labels.done, "Saved to your downloads");
});

test("delivery failure releases the lock and permits recovery", async () => {
  const m = mount(); await m.render(); await m.click(0); await settle(() => m.renders[0].resolve("front"));
  await settle(() => m.deliveries[0].reject(new Error("delivery failed")));
  assert.equal(m.progress().state.phase, "failed"); assert.equal(m.row()[0].props.disabled, false); assert.equal(m.sounds.length, 0);
  await m.retry(); await settle(() => m.renders[1].resolve("retry")); await settle(() => m.deliveries[1].resolve("download"));
  assert.equal(m.deliveries[1].filename, "ticket-front.png"); assert.equal(m.progress().labels.done, "Saved to your downloads");
});
