import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import "./analytics-hooks.mjs";

const dom = new JSDOM('<div id="root"></div>', { url: "https://example.com/s/test" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
  HTMLElement: dom.window.HTMLElement, SVGElement: dom.window.SVGElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const mocks = new Map([
  ["@/customer/account/api", 'export const api = { sharedStub: async () => ({ stub: { id: "a", event: {}, versions: [], personal: { friends: [] }, photos: [] } }) }'],
  ["@/customer/account/share", "export const sharePath = () => null"],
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

test("bad deletion records leave local photos and owner controls available while photo edits wait for recovery", async t => {
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["local.jpg"];
  assert.ok(store.upsertStub(stub));
  const deleted = "ticketstub.wall.deleted.v1";
  localStorage.setItem(deleted, "{}");
  assert.equal(store.readWallSyncSnapshot().status, "unknown");
  assert.equal(store.readStoredStub("a").status, "present");

  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); dom.window.close(); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const retry = () => Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Try again");
  const remove = () => document.querySelector('[aria-label="Remove photo 1"]');
  const picker = () => document.querySelector('input[type="file"]');
  assert.ok(document.querySelector('img[src="local.jpg"]'));
  assert.match(document.body.textContent, /Download stub/);
  assert.match(document.body.textContent, /Stop sharing/);
  assert.match(document.body.textContent, /can't edit photos/i);
  assert.equal(remove(), null);
  assert.equal(picker(), null);
  await act(() => retry().click());
  assert.equal(picker(), null);
  assert.equal(localStorage.getItem(deleted), "{}");

  localStorage.setItem(deleted, "[]");
  await act(() => retry().click());
  assert.ok(picker());
  localStorage.setItem(deleted, "{}");
  await act(() => remove().click());
  assert.deepEqual(store.getStub("a").photos, ["local.jpg"]);
  assert.equal(remove(), null);
  assert.equal(picker(), null);

  localStorage.setItem(deleted, "[]");
  await act(() => retry().click());
  await act(() => remove().click());
  assert.deepEqual(store.getStub("a").photos, []);

  // Older saved rows may omit the photo list entirely.
  delete stub.photos;
  localStorage.setItem(store.WALL_STORAGE_KEY, JSON.stringify([stub]));
  await act(async () => root.render(createElement(MemoryPage, { key: "older", token: "test", gift: false })));
  assert.ok(picker());
  assert.equal(remove(), null);
});
