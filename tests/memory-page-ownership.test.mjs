import assert from "node:assert/strict";
import { after, test } from "node:test";
import { registerHooks } from "node:module";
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
  ["@/customer/pages/storyImage", "export const photoToDataUrl=async file=>globalThis.decodePhoto ? globalThis.decodePhoto(file) : file.name, renderStoryPng=()=>{}, downloadBlob=()=>{}"],
  ["@/customer/account/api", 'export const api = { sharedStub: async () => ({ stub: { id: "a", event: {}, versions: [], personal: { friends: [] }, photos: [] } }) }'],
  ["@/customer/account/share", "export const sharePath = () => null"],
  ["@/customer/pages/ui", 'export const PageShell="main", FriendlyError=()=>null, OnDesk="div", PaperLink="a", StampLink="a", TearAnchor="a", ui={}'],
  ["@/customer/studio/stub/StubView", "export const StubView=()=>null"],
  ["@/customer/studio/download/DownloadStub", 'export const DownloadStub=()=>"Download stub"'],
]);
registerHooks({
  resolve(spec, context, next) {
    const source = spec.endsWith(".css") ? "export default {}" : spec === "server-only" ? "export {}" : mocks.get(spec);
    return source ? { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true } : next(spec, context);
  },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { api } = await import("@/customer/account/api");
const { default: MemoryPage } = await import("../src/app/s/[token]/MemoryPage.tsx");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const store = await import("../src/customer/studio/store.ts");
const { resolveFact } = await import("../src/customer/studio/facts/identity.ts");
const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const { includedExtraFacts } = await import("../src/customer/studio/facts/inclusion.ts");
const { publicStub } = await import("../src/server/project.ts");

for (const view of ["encoded", "owner", "server"]) {
  test(`${view} memories credit the creator for an active pending answer`, async t => {
    localStorage.clear();
    const sourceUrl = "https://example.com/event";
    const original = newStub({ type: "generic", title: "Fixture", facts: ["teams", "winners"].map(id => ({
      id, label: id, value: "Pending", source: "event page", sourceUrl, confidence: 0, provenance: "pending", kept: true,
    })) }, "a");
    const answered = undoCorrection(applyCorrection(applyCorrection(original, { factId: "teams", value: "Red" }),
      { factId: "winners", value: "Blue" }), "winners");
    const projected = publicStub({ ...answered, currentVersionId: "stale" });
    if (view === "server") assert.equal(projected.currentVersionId, answered.currentVersionId);
    const token = view === "encoded" ? store.encodeStub(answered) : "test";
    if (view === "owner") assert.ok(store.upsertStub(answered));
    t.mock.method(api, "sharedStub", async () => {
      if (view === "encoded") throw new Error("No server snapshot");
      return { stub: view === "owner" ? publicStub(original) : projected };
    });
    const displayed = view === "encoded" ? store.decodeStub(token) : view === "owner" ? store.getStub("a") : projected;
    assert.deepEqual(includedExtraFacts(displayed).map(f => f.value), ["Red"]);

    const root = createRoot(document.getElementById("root"));
    t.after(async () => { await act(() => root.unmount()); localStorage.clear(); });
    await act(async () => root.render(createElement(MemoryPage, { token, gift: false })));
    const section = document.querySelector('section[aria-labelledby="facts-h"]');
    assert.ok(section);
    const [red, winners] = section.querySelectorAll("li");
    assert.equal(red.firstElementChild.textContent, "Red");
    assert.equal(red.lastElementChild.textContent, "Customer");
    assert.equal(red.hasAttribute("data-pending"), false);
    assert.equal(red.querySelector("a"), null);
    const mark = red.querySelector('[aria-label="Entered by the creator"]');
    assert.equal(mark?.title, "Entered by the creator");
    assert.ok(winners.hasAttribute("data-pending"));
    assert.equal(winners.querySelector("a")?.getAttribute("href"), sourceUrl);
    assert.ok(winners.querySelector('[aria-label="Not known yet"]'));
    assert.match(section.querySelector("p").textContent, /Entered by the creator.*Not known yet/);
    assert.equal(answered.event.facts[0].sourceUrl, sourceUrl);
    assert.equal(answered.event.facts[0].provenance, "pending");
    if (view === "owner") assert.equal(store.getStub("a").event.facts[0].provenance, "pending");
  });
}

for (const action of ["add", "remove"]) {
  test(`photo ${action} preserves an editor's legacy fact identities`, async t => {
    localStorage.clear();
    const stub = newStub(structuredClone(PALE_HOURS), "a");
    stub.event.facts.forEach(fact => delete fact.clientEntityKey);
    stub.photos = ["old.jpg"];
    localStorage.setItem(store.WALL_STORAGE_KEY, JSON.stringify([stub]));
    const refs = store.getStub("a").event.facts.map(fact => fact.clientEntityKey);
    assert.ok(refs.every(Boolean));
    const snapshot = store.readWallSyncSnapshot();
    assert.equal(snapshot.status, "known");
    assert.deepEqual(snapshot.stubs[0].event.facts.map(fact => fact.clientEntityKey), refs);
    const root = createRoot(document.getElementById("root"));
    t.after(async () => { await act(() => root.unmount()); localStorage.clear(); });
    await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
    if (action === "add") {
      const picker = document.querySelector('input[type="file"]');
      Object.defineProperty(picker, "files", { value: [new dom.window.File([], "new.jpg")] });
      await act(async () => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
    } else {
      await act(() => document.querySelector('[aria-label="Remove photo 1"]').click());
    }
    const saved = JSON.parse(localStorage.getItem(store.WALL_STORAGE_KEY))[0];
    assert.deepEqual(saved.photos, action === "add" ? ["old.jpg", "new.jpg"] : []);
    assert.deepEqual(saved.event.facts.map(fact => fact.clientEntityKey), refs);
    for (const ref of refs) assert.ok(resolveFact(saved.event.facts, ref));
  });
}

test("a snapshot read first shares identities with subsequent wall reads and isolates its copy", () => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.event.facts.forEach(fact => delete fact.clientEntityKey);
  localStorage.setItem(store.WALL_STORAGE_KEY, JSON.stringify([stub]));
  const snapshot = store.readWallSyncSnapshot();
  assert.equal(snapshot.status, "known");
  const key = snapshot.stubs[0].event.facts[0].clientEntityKey;
  assert.ok(key);
  snapshot.stubs[0].event.facts[0].clientEntityKey = "changed";
  assert.equal(store.getStub("a").event.facts[0].clientEntityKey, key);
  localStorage.clear();
});

test("a deleted memory is explained when a pending photo finishes decoding", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); localStorage.clear(); });
  let resolve;
  globalThis.decodePhoto = () => new Promise(r => { resolve = r; });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const picker = document.querySelector('input[type="file"]');
  Object.defineProperty(picker, "files", { value: [new dom.window.File([], "new.jpg")] });
  await act(() => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  localStorage.setItem(store.WALL_STORAGE_KEY, "[]");
  await act(async () => resolve("new.jpg"));
  assert.match(document.body.textContent, /saved memory.*(gone|deleted).*reopen/i);
  assert.doesNotMatch(document.body.textContent, /free up storage/i);
  assert.equal(Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Try again"), false);
  assert.equal(store.getStub("a"), undefined);
});

test("unreadable photos are reported immediately even when the wall is unavailable", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); localStorage.clear(); });
  let resolve;
  globalThis.decodePhoto = () => new Promise(r => { resolve = r; });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const picker = document.querySelector('input[type="file"]');
  Object.defineProperty(picker, "files", { value: [new dom.window.File([], "bad.jpg")] });
  await act(() => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  localStorage.setItem("ticketstub.wall.deleted.v1", "{}");
  await act(async () => resolve(null));
  assert.match(document.body.textContent, /couldn't read those photos/i);
  assert.doesNotMatch(document.body.textContent, /free up storage/i);
  localStorage.setItem("ticketstub.wall.deleted.v1", "[]");
  const retry = Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Try again");
  if (retry) await act(() => retry.click());
  assert.equal(Array.from(document.querySelectorAll("button")).some(b => b.textContent === "Try again"), false);
});

test("bad deletion records leave local photos and owner controls available while photo edits wait for recovery", async t => {
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["local.jpg"];
  assert.ok(store.upsertStub(stub));
  const deleted = "ticketstub.wall.deleted.v1";
  localStorage.setItem(deleted, "{}");
  assert.equal(store.readWallSyncSnapshot().status, "unknown");
  assert.equal(store.readStoredStub("a").status, "present");

  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); });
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

  await act(() => retry().click());
  assert.equal(picker(), null);
  localStorage.setItem(deleted, "[]");
  await act(() => retry().click());
  await act(() => retry().click());
  assert.deepEqual(store.getStub("a").photos, []);

  // Older saved rows may omit the photo list entirely.
  delete stub.photos;
  localStorage.setItem(store.WALL_STORAGE_KEY, JSON.stringify([stub]));
  await act(async () => root.render(createElement(MemoryPage, { key: "older", token: "test", gift: false })));
  assert.ok(picker());
  assert.equal(remove(), null);

  // A readable wall can confirm deletion even if the sync snapshot is still unknown.
  localStorage.setItem(deleted, "{}");
  Object.defineProperty(picker(), "files", { value: [new dom.window.File([], "new.jpg")] });
  await act(async () => picker().dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  localStorage.setItem(store.WALL_STORAGE_KEY, "[]");
  assert.equal(store.readStoredStub("a").status, "absent");
  await act(() => retry().click());
  assert.doesNotMatch(document.body.textContent, /Download stub/);
  assert.match(document.body.textContent, /gone.*reopen/i);
  assert.equal(retry(), undefined);
  assert.equal(picker(), null);
});

test("owners can retry rejected photo additions and removals on a readable wall", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["old.jpg"];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); });
  const render = token => act(async () => root.render(createElement(MemoryPage, { token, gift: false })));
  await render("test");

  const storage = dom.window.Storage.prototype;
  const setItem = storage.setItem;
  let full = true;
  t.mock.method(storage, "setItem", function (key, value) {
    if (full && key === store.WALL_STORAGE_KEY) throw new dom.window.DOMException("Full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  const retry = () => Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Try again");
  const remove = () => document.querySelector('[aria-label="Remove photo 1"]').click();
  const picker = document.querySelector('input[type="file"]');
  Object.defineProperty(picker, "files", { value: [new dom.window.File([], "new.jpg")] });
  await act(async () => { picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  assert.deepEqual(store.getStub("a").photos, ["old.jpg"]);
  assert.equal(document.querySelector('img[src="new.jpg"]'), null);
  assert.ok(retry());
  await act(() => retry().click());
  assert.ok(retry());

  full = false;
  assert.ok(store.upsertStub({ ...stub, photos: ["old.jpg", "peer.jpg"] }));
  await act(() => retry().click());
  assert.deepEqual(store.getStub("a").photos, ["old.jpg", "peer.jpg", "new.jpg"]);
  assert.ok(document.querySelector('img[src="new.jpg"]'));
  assert.equal(retry(), undefined);

  full = true;
  await act(remove);
  assert.ok(document.querySelector('img[src="old.jpg"]'));
  assert.deepEqual(store.getStub("a").photos, ["old.jpg", "peer.jpg", "new.jpg"]);
  assert.ok(retry());
  full = false;
  await act(() => retry().click());
  assert.deepEqual(store.getStub("a").photos, ["peer.jpg", "new.jpg"]);
  assert.equal(document.querySelector('img[src="old.jpg"]'), null);
  assert.equal(retry(), undefined);

  full = true;
  await act(remove);
  assert.ok(retry());
  await render("another-token");
  assert.equal(retry(), undefined);
});


test("a completed peer removal invalidates a duplicate retry and refreshes the selection", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["same.jpg", "same.jpg"];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const storage = dom.window.Storage.prototype, setItem = storage.setItem;
  let full = true;
  t.mock.method(storage, "setItem", function (key, value) {
    if (full && key === store.WALL_STORAGE_KEY) throw new dom.window.DOMException("Full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  const remove = n => document.querySelector(`[aria-label="Remove photo ${n}"]`).click();
  const retries = () => Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Try again");
  await act(() => remove(1));
  await act(() => remove(2));
  assert.equal(retries().length, 2);
  full = false;
  assert.ok(store.upsertStub({ ...stub, photos: ["same.jpg"] }));
  await act(() => retries()[0].click());
  assert.deepEqual(store.getStub("a").photos, ["same.jpg"]);
  assert.equal(document.querySelectorAll('img[src="same.jpg"]').length, 1);
  assert.equal(retries().length, 0);
  assert.match(document.body.textContent, /select the photo again/i);

  // A peer edit can also land before the first click on a stale page.
  assert.ok(store.upsertStub(stub));
  await act(() => remove(1));
  assert.deepEqual(store.getStub("a").photos, stub.photos);
  assert.equal(document.querySelectorAll('img[src="same.jpg"]').length, 2);
  await act(() => remove(1));
  assert.deepEqual(store.getStub("a").photos, ["same.jpg"]);
});

test("successful photo changes retire retries whose positions can now identify another copy", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["same.jpg", "same.jpg", "same.jpg"];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const storage = dom.window.Storage.prototype, setItem = storage.setItem;
  let full = true;
  t.mock.method(storage, "setItem", function (key, value) {
    if (full && key === store.WALL_STORAGE_KEY) throw new dom.window.DOMException("Full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  const remove = n => document.querySelector(`[aria-label="Remove photo ${n}"]`).click();
  const retries = () => Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Try again");
  await act(() => remove(1));
  await act(() => remove(2));
  assert.equal(retries().length, 2);
  full = false;
  await act(() => remove(1));
  assert.deepEqual(store.getStub("a").photos, ["same.jpg", "same.jpg"]);
  assert.equal(retries().length, 0);

  // Retention truncation also shifts positions even when every image is identical.
  assert.ok(store.upsertStub({ ...stub, photos: Array(12).fill("same.jpg") }));
  await act(async () => root.render(createElement(MemoryPage, { key: "full", token: "test", gift: false })));
  full = true;
  await act(() => remove(1));
  assert.equal(retries().length, 1);
  full = false;
  const picker = document.querySelector('input[type="file"]');
  Object.defineProperty(picker, "files", { value: [new dom.window.File([], "same.jpg")] });
  await act(async () => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  assert.equal(store.getStub("a").photos.length, 12);
  assert.equal(retries().length, 0);
});

test("overlapping photo failures keep independent retries after other batches succeed", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = [];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const pending = new Map();
  globalThis.decodePhoto = file => new Promise(resolve => pending.set(file.name, resolve));
  const storage = dom.window.Storage.prototype, setItem = storage.setItem;
  let full = true;
  t.mock.method(storage, "setItem", function (key, value) {
    if (full && key === store.WALL_STORAGE_KEY) throw new dom.window.DOMException("Full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  const picker = document.querySelector('input[type="file"]');
  const select = async name => {
    Object.defineProperty(picker, "files", { configurable: true, value: [new dom.window.File([], name)] });
    await act(async () => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  };
  const buttons = label => Array.from(document.querySelectorAll("button")).filter(b => b.textContent === label);
  await select("large.jpg");
  await select("small.jpg");
  await act(async () => pending.get("large.jpg")("large.jpg"));
  assert.equal(buttons("Try again").length, 1);
  full = false;
  await act(async () => pending.get("small.jpg")("small.jpg"));
  assert.deepEqual(store.getStub("a").photos, ["small.jpg"]);
  assert.equal(buttons("Try again").length, 1);
  full = true;
  await act(() => document.querySelector('[aria-label="Remove photo 1"]').click());
  const [addRetry, removeRetry] = buttons("Try again");
  assert.ok(addRetry && removeRetry);
  await act(() => addRetry.click());
  assert.deepEqual(store.getStub("a").photos, ["small.jpg"]);
  assert.equal(buttons("Try again").length, 2);
  assert.ok(buttons("Try again")[0] === addRetry);
  const addMessage = addRetry.parentElement.textContent;
  const removeMessage = removeRetry.parentElement.textContent;

  full = false;
  await act(() => buttons("Try again")[0].click());
  assert.deepEqual(store.getStub("a").photos, ["small.jpg", "large.jpg"]);
  assert.equal(buttons("Try again").length, 1);
  assert.ok(buttons("Try again")[0] === removeRetry);
  assert.match(addMessage, /couldn't add 1 photo/i);
  assert.match(removeMessage, /couldn't remove photo 1/i);
  await act(() => removeRetry.click());
  assert.deepEqual(store.getStub("a").photos, ["large.jpg"]);
  assert.equal(buttons("Try again").length, 0);

  full = true;
  await select("first.jpg");
  await select("second.jpg");
  await act(async () => pending.get("first.jpg")("first.jpg"));
  await act(async () => pending.get("second.jpg")("second.jpg"));
  assert.equal(buttons("Try again").length, 2);
  await act(() => buttons("Cancel")[0].click());
  assert.equal(buttons("Try again").length, 1);
  full = false;
  await act(() => buttons("Try again")[0].click());
  assert.deepEqual(store.getStub("a").photos, ["large.jpg", "second.jpg"]);
});

test("retrying while both wall reads are unknown keeps the owner's photos and pending save", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["local.jpg"];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { await act(() => root.unmount()); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const retry = () => Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Try again");
  const picker = () => document.querySelector('input[type="file"]');
  Object.defineProperty(picker(), "files", { value: [new dom.window.File([], "new.jpg")] });
  localStorage.setItem(store.WALL_MUTATION_KEY, "pending");
  await act(async () => picker().dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  assert.equal(store.readWallSyncSnapshot().status, "unknown");
  assert.equal(store.readStoredStub("a").status, "unknown");
  await act(() => retry().click());
  assert.ok(document.querySelector('img[src="local.jpg"]'));
  assert.match(document.body.textContent, /Download stub/);
  assert.equal(picker(), null);
  assert.equal(document.querySelector('[aria-label="Remove photo 1"]'), null);
  assert.ok(retry());

  localStorage.removeItem(store.WALL_MUTATION_KEY);
  await act(() => retry().click());
  assert.ok(picker());
  assert.deepEqual(store.getStub("a").photos, ["local.jpg"]);
  await act(() => retry().click());
  assert.deepEqual(store.getStub("a").photos, ["local.jpg", "new.jpg"]);
  assert.equal(retry(), undefined);
});

test("temporary unreadable wall preserves failures before and during the outage", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = [];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const pending = new Map();
  globalThis.decodePhoto = file => new Promise(resolve => pending.set(file.name, resolve));
  const storage = dom.window.Storage.prototype, setItem = storage.setItem;
  let full = true;
  t.mock.method(storage, "setItem", function (key, value) {
    if (full && key === store.WALL_STORAGE_KEY) throw new dom.window.DOMException("Full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  const picker = document.querySelector('input[type="file"]');
  const select = async name => {
    Object.defineProperty(picker, "files", { configurable: true, value: [new dom.window.File([], name)] });
    await act(async () => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  };
  const retries = () => Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Try again");
  await select("a.jpg");
  await select("b.jpg");
  await select("c.jpg");
  await act(async () => pending.get("a.jpg")("a.jpg"));
  assert.equal(retries().length, 1);
  localStorage.setItem(store.WALL_MUTATION_KEY, "pending");
  await act(async () => pending.get("b.jpg")("b.jpg"));
  assert.equal(document.querySelector('input[type="file"]'), null);
  assert.equal(retries().length, 1);
  await act(async () => pending.get("c.jpg")("c.jpg"));
  assert.equal(document.querySelector('input[type="file"]'), null);
  localStorage.removeItem(store.WALL_MUTATION_KEY);
  full = false;
  await act(() => retries()[0].click());
  assert.ok(document.querySelector('input[type="file"]'));
  assert.equal(retries().length, 3);
  for (const retry of retries()) await act(() => retry.click());
  assert.deepEqual(store.getStub("a").photos, ["a.jpg", "b.jpg", "c.jpg"]);
  assert.equal(retries().length, 0);
});

test("photo progress and results do not follow navigation to another token", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["old.jpg"];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); });
  const render = token => act(async () => root.render(createElement(MemoryPage, { token, gift: false })));
  await render("test");
  let resolve;
  globalThis.decodePhoto = () => new Promise(r => { resolve = r; });
  const picker = document.querySelector('input[type="file"]');
  Object.defineProperty(picker, "files", { value: [new dom.window.File([], "late.jpg")] });
  await act(async () => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
  assert.match(document.body.textContent, /Adding photos…/);
  await render("another-token");
  assert.doesNotMatch(document.body.textContent, /Adding photos…/);
  await act(async () => resolve("late.jpg"));
  assert.doesNotMatch(document.body.textContent, /Adding photos…/);
  await act(() => document.querySelector('[aria-label="Remove photo 1"]').click());
  assert.match(document.body.textContent, /Photo removed/);
  await render("third-token");
  assert.doesNotMatch(document.body.textContent, /Photo removed/);
});

test("wall recovery drops a removal invalidated by a peer but keeps a pending addition", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["first.jpg", "second.jpg"];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); localStorage.clear(); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const retries = () => Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Try again");
  let finish;
  globalThis.decodePhoto = () => new Promise(resolve => { finish = resolve; });
  const picker = document.querySelector('input[type="file"]');
  Object.defineProperty(picker, "files", { value: [new dom.window.File([], "new.jpg")] });
  await act(() => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));

  localStorage.setItem("ticketstub.wall.deleted.v1", "{}");
  await act(() => document.querySelector('[aria-label="Remove photo 2"]').click());
  await act(async () => finish("new.jpg"));
  assert.match(document.body.textContent, /can't edit photos/i);
  localStorage.setItem("ticketstub.wall.deleted.v1", "[]");
  assert.ok(store.upsertStub({ ...stub, photos: ["first.jpg"] }));
  await act(() => retries()[0].click());
  assert.equal(document.querySelector('img[src="second.jpg"]'), null);
  assert.doesNotMatch(document.body.textContent, /remove photo 2/i);
  assert.match(document.body.textContent, /select the photo again/i);
  assert.equal(retries().length, 1);
  await act(() => retries()[0].click());
  assert.deepEqual(store.getStub("a").photos, ["first.jpg", "new.jpg"]);
  assert.equal(retries().length, 0);
});

test("recovery discards retries when the saved memory has been replaced", async t => {
  localStorage.clear();
  const stub = newStub(structuredClone(PALE_HOURS), "a");
  stub.photos = ["old.jpg"];
  assert.ok(store.upsertStub(stub));
  const root = createRoot(document.getElementById("root"));
  t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); });
  await act(async () => root.render(createElement(MemoryPage, { token: "test", gift: false })));
  const storage = dom.window.Storage.prototype, setItem = storage.setItem;
  let full = true;
  t.mock.method(storage, "setItem", function (key, value) {
    if (full && key === store.WALL_STORAGE_KEY) throw new dom.window.DOMException("Full", "QuotaExceededError");
    return setItem.call(this, key, value);
  });
  const retries = () => Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Try again");
  await act(() => document.querySelector('[aria-label="Remove photo 1"]').click());
  assert.equal(retries().length, 1);
  localStorage.setItem(store.WALL_MUTATION_KEY, "pending");
  await act(() => retries()[0].click());
  localStorage.removeItem(store.WALL_MUTATION_KEY);
  full = false;
  const meta = store.readWallSyncSnapshot().meta;
  localStorage.setItem(store.WALL_META_KEY, JSON.stringify({ ...meta, incarnations: { ...meta.incarnations, a: (meta.incarnations.a ?? 1) + 1 } }));
  await act(() => retries()[0].click());
  assert.equal(retries().length, 0);
  assert.match(document.body.textContent, /memory changed.*reopen/i);
  assert.equal(document.querySelector('input[type="file"]'), null);
  assert.deepEqual(store.getStub("a").photos, ["old.jpg"]);
});

for (const scenario of ["deleted", "replaced", "deleted during a failed decode"]) {
  test(`all photo edits stop when a memory is ${scenario}`, async t => {
    localStorage.clear();
    const stub = newStub(structuredClone(PALE_HOURS), "a");
    stub.photos = ["old.jpg"];
    assert.ok(store.upsertStub(stub));
    const root = createRoot(document.getElementById("root"));
    t.after(async () => { delete globalThis.decodePhoto; await act(() => root.unmount()); });
    const render = token => act(async () => root.render(createElement(MemoryPage, { token, gift: false })));
    await render("test");
    const storage = dom.window.Storage.prototype, setItem = storage.setItem;
    const quota = t.mock.method(storage, "setItem", function (key, value) {
      if (key === store.WALL_STORAGE_KEY) throw new dom.window.DOMException("Full", "QuotaExceededError");
      return setItem.call(this, key, value);
    });
    const picker = document.querySelector('input[type="file"]');
    const select = async name => {
      Object.defineProperty(picker, "files", { configurable: true, value: [new dom.window.File([], name)] });
      await act(async () => picker.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
    };
    const retries = () => Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Try again");
    await select("first.jpg");
    await select("second.jpg");
    assert.equal(retries().length, 2);
    quota.mock.restore();
    let finish;
    globalThis.decodePhoto = () => new Promise(resolve => { finish = resolve; });
    await select("late.jpg");
    if (scenario === "replaced") {
      const meta = store.readWallSyncSnapshot().meta;
      localStorage.setItem(store.WALL_META_KEY, JSON.stringify({ ...meta, incarnations: { a: (meta.incarnations.a ?? 1) + 1 } }));
      await act(() => document.querySelector('[aria-label="Remove photo 1"]').click());
    } else {
      localStorage.setItem(store.WALL_STORAGE_KEY, "[]");
      if (scenario === "deleted") await act(() => retries()[0].click());
      else await act(async () => finish(null));
    }
    assert.match(document.body.textContent, /reopen/i);
    assert.doesNotMatch(document.body.textContent, /free up storage/i);
    assert.equal(retries().length, 0);
    assert.equal(document.querySelector('input[type="file"], [aria-label="Remove photo 1"]'), null);
    if (scenario !== "replaced") assert.equal(store.getStub("a"), undefined);
    // Restore the original row so a stale decode would pass the identity check.
    localStorage.setItem(store.WALL_STORAGE_KEY, JSON.stringify([stub]));
    if (scenario !== "deleted during a failed decode") await act(async () => finish("late.jpg"));
    assert.deepEqual(store.getStub("a").photos, ["old.jpg"]);
    assert.match(document.body.textContent, /reopen/i);
    await render("another-token");
    assert.doesNotMatch(document.body.textContent, /reopen/i);
    assert.ok(document.querySelector('input[type="file"]'));
  });
}
