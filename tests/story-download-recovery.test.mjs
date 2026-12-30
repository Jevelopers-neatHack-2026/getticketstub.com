import assert from "node:assert/strict";
import { after, test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import "./analytics-hooks.mjs";

const dom = new JSDOM('<div id="root"></div>', { url: "https://example.com/s/test" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
  HTMLElement: dom.window.HTMLElement, SVGElement: dom.window.SVGElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
after(() => dom.window.close());

const mocks = new Map([
  ["@/customer/pages/storyImage", "export const photoToDataUrl=async()=>null, renderStoryPng=(...a)=>globalThis.storyTest.render(...a), downloadBlob=(...a)=>globalThis.storyTest.download(...a)"],
  ["@/customer/account/api", "export const api={sharedStub:async()=>({stub:globalThis.storyTest.stub})}"],
  ["@/customer/account/share", "export const sharePath=()=>null"],
  ["@/customer/flows/events", "export const flow=(...args)=>globalThis.storyTest?.outcomes?.push(args), errorCode=()=>\"error\", storageFailure=()=>{}, storageReason=()=>\"unknown\""],
  ["@/customer/desk/Desk", 'export const MarkLegend=()=>null, PaperButton="button", Rule=()=>null, SourceMark=()=>null, Stamp=({children})=>children, Stamped="span", Tool=()=>null, Tools="div", TearLink="button"'],
  ["@/customer/pages/ui", 'export const PageShell="main", FriendlyError=()=>null, OnDesk="div", PaperLink="a", StampLink="a", TearAnchor="a", ui={}'],
  ["@/customer/studio/stub/StubView", "export const StubView=()=>null"],
  ["@/customer/studio/download/DownloadStub", 'export const DownloadStub=()=>"Download stub"'],
  ["./EventContent", "export const Facts=()=>null, EventContent=()=>null"],
]);
registerHooks({
  resolve(spec, context, next) {
    const source = spec.endsWith(".css") ? "export default {}" : mocks.get(spec);
    return source ? { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true } : next(spec, context);
  },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: MemoryPage } = await import("../src/app/s/[token]/MemoryPage.tsx");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const store = await import("../src/customer/studio/store.ts");

async function mount(t, render, download = () => {}) {
  const stub = newStub(structuredClone(PALE_HOURS), "story-download");
  globalThis.storyTest = { render, download, stub, outcomes: [] };
  localStorage.clear();
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); localStorage.clear(); delete globalThis.storyTest; });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  return { root, button: () => Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Story image")), stub };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const exports = () => globalThis.storyTest.outcomes.filter(([event]) => event === "story_export");

test("a null story render releases busy and shows actionable recovery", async t => {
  const m = await mount(t, async () => null);
  const button = m.button();
  await act(async () => button.click());
  assert.equal(button.disabled, false);
  assert.match(document.body.textContent, /couldn't start the story image download.*try again/i);
  assert.equal(exports().length, 1);
  assert.equal(exports()[0][1].result, "failed");
});

test("a rejected render releases busy and records one failed outcome", async t => {
  const m = await mount(t, async () => { throw new Error("canvas failed"); });
  const button = m.button();
  await act(async () => button.click());
  assert.equal(button.disabled, false);
  assert.match(document.body.textContent, /couldn't start the story image download.*try again/i);
  assert.equal(exports().length, 1);
  assert.equal(exports()[0][1].result, "failed");
});

test("a failed render can be retried and each attempt has one outcome", async t => {
  let attempt = 0;
  const outcomes = [];
  const m = await mount(t, async () => ++attempt === 1 ? null : new Blob(["png"], { type: "image/png" }), () => true);
  const button = m.button();
  await act(async () => button.click());
  assert.equal(button.disabled, false);
  await act(async () => button.click());
  assert.equal(button.disabled, false);
  assert.match(document.body.textContent, /if your download does not start.*try again.*screenshot/i);
  assert.doesNotMatch(document.body.textContent, /Story saved/);
  // The app reports one result per try through the flow event sink.
  outcomes.push(...exports());
  assert.equal(attempt, 2);
  assert.deepEqual(outcomes.map(([, fields]) => fields.result), ["failed", "attempted"]);
});

test("the analytics catalog accepts attempted handoffs without claiming generated", async () => {
  const { validateEvent } = await import("../src/customer/analytics/validate.ts");
  const { SCHEMA_VERSION } = await import("../src/customer/analytics/catalog.ts");
  assert.equal(SCHEMA_VERSION, 2);
  assert.equal(validateEvent("story_export", { action: "download", result: "attempted" }).ok, true);
  assert.equal(validateEvent("story_export", { action: "download", result: "generated" }).ok, false);
});

test("a silently blocked download offers recovery and records only an attempted handoff", async t => {
  const m = await mount(t, async () => new Blob(["png"], { type: "image/png" }), () => true);
  const button = m.button();
  await act(async () => button.click());
  assert.equal(button.disabled, false);
  assert.match(document.body.textContent, /if your download does not start.*try again.*screenshot/i);
  assert.doesNotMatch(document.body.textContent, /download is starting|story saved/i);
  assert.deepEqual(exports().map(([, fields]) => fields.result), ["attempted"]);
});

test("a throwing browser handoff is recoverable and does not claim success", async t => {
  const m = await mount(t, async () => new Blob(["png"], { type: "image/png" }), () => { throw new Error("click failed"); });
  const button = m.button();
  await act(async () => button.click());
  assert.equal(button.disabled, false);
  assert.match(document.body.textContent, /couldn't start the story image download/i);
  assert.doesNotMatch(document.body.textContent, /Story saved|download starting/i);
  assert.deepEqual(exports().map(([, fields]) => fields.result), ["failed"]);
});

test("a render finishing after the memory changes cannot start a download", async t => {
  let finish;
  let downloads = 0;
  const m = await mount(t, () => new Promise(resolve => { finish = resolve; }), () => { downloads++; return true; });
  const button = m.button();
  await act(async () => button.click());
  await act(async () => m.root.render(createElement(MemoryPage, { token: "different", gift: false })));
  await act(async () => finish(new Blob(["png"], { type: "image/png" })));
  await flush();
  assert.equal(downloads, 0);
  assert.doesNotMatch(document.body.textContent, /story image download is starting|Story saved/);
  assert.deepEqual(exports(), []);
});

test("a render finishing after unmount cannot hand off or update the page", async t => {
  let finish;
  let downloads = 0;
  const m = await mount(t, () => new Promise(resolve => { finish = resolve; }), () => { downloads++; return true; });
  await act(async () => m.button().click());
  await act(async () => m.root.unmount());
  await act(async () => finish(new Blob(["png"], { type: "image/png" })));
  assert.equal(downloads, 0);
  assert.deepEqual(exports(), []);
});

test("a render rejecting after the memory changes reports no outcome", async t => {
  let reject;
  const m = await mount(t, () => new Promise((_, fail) => { reject = fail; }));
  await act(async () => m.button().click());
  await act(async () => m.root.render(createElement(MemoryPage, { token: "different", gift: false })));
  await act(async () => reject(new Error("render failed")));
  assert.deepEqual(exports(), []);
});

test("the browser journey expects an attempted story handoff", () => {
  const source = readFileSync(new URL("../scripts/check-analytics-journeys.mjs", import.meta.url), "utf8");
  const assertion = source.split("\n").find(line => line.includes('check(T("memory: story export'));
  assert.match(assertion, /handoff attempted/);
  assert.match(assertion, /result: "attempted"/);
});

test("journey documentation separates historical results from the current expectation", () => {
  const doc = readFileSync(new URL("../docs/operations/analytics-journey-validation.md", import.meta.url), "utf8");
  const historical = doc.split("\n").find(line => line.startsWith("| Memory page (owner) |"));
  assert.match(historical, /story_export\(download, generated\)/);
  assert.doesNotMatch(historical, /story_export\(download, attempted\)/);
  assert.match(doc, /Current story export expectation:[\s\S]*?story_export\(download, attempted\)[\s\S]*?unverified until a browser run/);
});

test("downloadBlob removes its temporary anchor and revokes the object URL", async t => {
  const { downloadBlob } = await import("../src/customer/pages/storyImage.ts");
  const created = [];
  const revoked = [];
  const oldCreate = URL.createObjectURL;
  const oldRevoke = URL.revokeObjectURL;
  const oldClick = dom.window.HTMLAnchorElement.prototype.click;
  const oldTimeout = globalThis.setTimeout;
  URL.createObjectURL = () => "blob:story-test";
  URL.revokeObjectURL = value => revoked.push(value);
  dom.window.HTMLAnchorElement.prototype.click = function () { created.push(this); };
  globalThis.setTimeout = callback => { callback(); return 1; };
  t.after(() => {
    URL.createObjectURL = oldCreate;
    URL.revokeObjectURL = oldRevoke;
    dom.window.HTMLAnchorElement.prototype.click = oldClick;
    globalThis.setTimeout = oldTimeout;
  });
  const result = downloadBlob(new Blob(["png"], { type: "image/png" }), "story.png");
  assert.equal(result, true);
  assert.equal(created.length, 1);
  assert.equal(created[0].isConnected, false);
  assert.deepEqual(revoked, ["blob:story-test"]);

  created.length = 0;
  revoked.length = 0;
  dom.window.HTMLAnchorElement.prototype.click = function () {
    created.push(this);
    throw new Error("browser refused handoff");
  };
  const refused = downloadBlob(new Blob(["png"], { type: "image/png" }), "story.png");
  assert.equal(refused, false);
  assert.equal(created.length, 1);
  assert.equal(created[0].isConnected, false);
  assert.deepEqual(revoked, ["blob:story-test"]);
});

test("renderStoryPng completes with a mocked canvas and image loader", async t => {
  const { renderStoryPng } = await import("../src/customer/pages/storyImage.ts");
  const createElement = document.createElement.bind(document);
  const oldImage = globalThis.Image;
  const canvas = {
    width: 0, height: 0,
    getContext: () => context,
    toBlob: callback => callback(new Blob(["png"], { type: "image/png" })),
  };
  const gradient = { addColorStop() {} };
  const context = new Proxy({
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    measureText: () => ({ width: 10 }),
  }, { get(target, key) { return key in target ? target[key] : () => {}; }, set(target, key, value) { target[key] = value; return true; } });
  globalThis.Image = class {
    width = 1; height = 1; crossOrigin = "";
    set src(_value) { queueMicrotask(() => this.onerror?.()); }
  };
  document.createElement = name => name === "canvas" ? canvas : createElement(name);
  t.after(() => { document.createElement = createElement; globalThis.Image = oldImage; });
  const result = await renderStoryPng(newStub(structuredClone(PALE_HOURS), "canvas-test"));
  assert.equal(result?.type, "image/png");
  assert.equal(canvas.width, 1080);
  assert.equal(canvas.height, 1920);
});
