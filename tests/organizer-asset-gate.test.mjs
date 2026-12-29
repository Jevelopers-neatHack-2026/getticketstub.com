import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import * as react from "react";
import { createRoot } from "react-dom/client";
import ts from "typescript";
import { loadServerModule } from "./lib/load-server.mjs";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const { act } = react;
const roster = await loadServerModule("src/customer/pages/roster-preview.ts");
const runs = await loadServerModule("src/customer/pages/organizer-run.ts");
const organizer = await loadServerModule("src/customer/pages/organizer.ts");
const types = await loadServerModule("src/customer/studio/types.ts");
const assets = await loadServerModule("src/customer/studio/assets/assets.ts");
const commerce = await loadServerModule("src/customer/pages/commerce.ts");
const stickers = await loadServerModule("src/customer/pages/ticket-stickers.ts");

// Exercise the component's actual handlers and resume effect with a small hook harness.
// Stop before rendering: this test observes the output calls and navigation decisions.
const source = readFileSync(new URL("../src/app/organizer/OrganizerClient.tsx", import.meta.url), "utf8")
  .replace("  const stepNav = (", "  globalThis.handlers = { startRun, retryOrder, playback, publishClaims, signInToPublish, shareLocalLink, go, step, patch, canNext, canPlaceBulk, canPublishGuests, batchAssetCheck }; return null;\n  const stepNav = (");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;

async function setup(t, { stale = false, autoPublish = false, excluded = false } = {}) {
  const record = {
    id: "logo", version: 2, assetHash: "current", name: "Logo", mime: "image/png", width: 800, height: 800,
    bytes: 100, hasTransparency: true, src: "image", origin: "user_provided", status: "active", lowPrintRes: false,
    createdAt: "2026-01-01", usagePermission: { granted: true, ownerDeclaredRights: true, scope: "personal_stub", recordedAt: "2026-01-01", generativeRefAllowed: false },
  };
  const seeded = assets.applyOwnAsset(organizer.designStub(organizer.defaultDesign()), record, "artwork");
  const design = { ...organizer.defaultDesign(), ownAssets: [record], assetOverlay: { ...seeded.personal.assetOverlay, ...(stale ? { assetVersion: 1, assetHash: "old" } : {}) } };
  const list = organizer.parseCsv("name,seat,quantity\nFirst,A1,2\nGuest,A2,3");
  const mapping = organizer.initialRosterMapping(list.headers, list.rows);
  mapping.participants[0].included = false;
  Object.assign(mapping.participants[1], { seat: "B4", included: !excluded });
  let draft = {
    at: Date.now(), design, list, ...mapping, fileName: "guests.csv",
    material: "print", finish: "foil", sizePick: null, publish: "claim", expectedEmail: "guest@example.test", manualOnly: !autoPublish,
  };
  const calls = { orders: [], retries: 0, publications: [], local: 0, signIns: 0 };
  const modules = {
    react, "react/jsx-runtime": {},
    "@/customer/pages/roster-preview": roster, "@/customer/pages/organizer-run": runs,
    "./useClaimPublication": { useClaimPublication: () => ({ publishGuests: (_, send) => send(), invalidateClaims() {}, publishLocal() { calls.local++; } }) },
    "@/customer/pages/organizer": organizer, "@/customer/studio/types": types,
    "@/customer/studio/assets/assets": assets, "@/customer/pages/commerce": commerce,
    "@/customer/pages/ticket-stickers": stickers,
    "@/customer/studio/stub/fonts": { checkBatchTypography: () => ({ ok: true }) },
    "@/customer/account/useAccount": { useAccount: () => ({ status: "in", account: { id: "guest", email: "guest@example.test" }, savingOff: false }) },
    "@/customer/pages/useMounted": { useMounted: () => false },
    "@/customer/feedback-messages/progress": { useProgress: () => ({ busy: false, run: (fn) => fn(), reset() {} }) },
    "@/customer/account/signin": { useSignInRequest: () => null },
    "@/customer/account/organizerSignIn": {
      takeDraft() { const value = draft; draft = null; return value; },
      recoverableDraft: () => null,
      matchesPublishEmail: (account, email) => account?.email === email,
      useUnsavedPublishReturn: () => true,
      useOrganizerSignIn: () => () => { calls.signIns++; return {}; },
      updatePublishDraft: () => "updated",
      discardPublishDraft: () => true,
      disarmPublishDraft: () => null,
      finishPublishDraft() {},
    },
    "@/customer/account/api": { api: { publishEvent: async (_, __, guests) => { calls.publications.push(guests); return { claims: [] }; } } },
    "@/customer/account/orders": {
      placeOrder: async (order) => { calls.orders.push(order); return { order: { id: "local" }, code: "offline" }; },
      resendOrder: async () => { calls.retries++; return { order: { id: "server" } }; },
      goToCheckout: () => false,
    },
    "@/customer/flows/events": { errorCode: () => "unavailable", flow() {}, storageFailure() {} },
    "@/customer/studio/feedback": { play() {}, haptic() {} },
    "@/customer/pages/capabilities": { statusMark: () => null },
  };
  const context = { exports: {}, require: (name) => modules[name] ?? {}, btoa, unescape, encodeURIComponent };
  vm.runInNewContext(compiled, context);
  const root = createRoot({
    nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV",
    ownerDocument: { nodeType: 9, addEventListener() {} }, addEventListener() {},
  });
  t.after(() => act(() => root.unmount()));
  await act(() => root.render(react.createElement(context.exports.default)));
  return { get page() { return context.handlers; }, calls, design };
}

test("stale guest assets block manual orders and publishing and return to guest review", async (t) => {
  const h = await setup(t, { stale: true });
  assert.equal(h.page.batchAssetCheck.ok, false);
  assert.equal(h.page.step, 2);
  assert.equal(h.page.canNext, false);
  assert.equal(h.page.canPlaceBulk, false);
  assert.equal(h.page.canPublishGuests, false);
  for (const action of [() => h.page.startRun(), () => h.page.publishClaims(), () => h.page.signInToPublish(), () => h.page.shareLocalLink(), () => h.page.go(3)]) {
    await act(() => h.page.go(1));
    await act(async () => action());
    assert.equal(h.page.step, 2);
  }
  assert.deepEqual(h.calls, { orders: [], retries: 0, publications: [], local: 0, signIns: 0 });
});

test("automatic sign-in resume checks assets and publishes only included, edited rows", async (t) => {
  const stale = await setup(t, { stale: true, autoPublish: true });
  assert.equal(stale.page.step, 2);
  assert.equal(stale.calls.publications.length, 0);
  const current = await setup(t, { autoPublish: true });
  assert.equal(current.page.step, 3);
  assert.equal(current.page.batchAssetCheck.ok, true);
  assert.deepEqual(structuredClone(current.calls.publications), [[{ name: "Guest", seat: "B4" }]]);
});

test("all-excluded rosters can reach Check for editing but cannot publish or order", async (t) => {
  const h = await setup(t, { excluded: true });
  await act(() => h.page.go(1));
  assert.equal(h.page.canNext, true);
  await act(() => h.page.go(2));
  assert.equal(h.page.canNext, false);
  assert.equal(h.page.canPlaceBulk, false);
  assert.equal(h.page.canPublishGuests, false);
  await act(() => h.page.go(3));
  assert.equal(h.page.step, 2);
});

test("current assets allow the edited order and refresh replay on retry", async (t) => {
  const h = await setup(t);
  assert.equal(h.page.canPlaceBulk, true);
  await act(async () => h.page.startRun());
  assert.equal(h.calls.orders.length, 1);
  const [order] = h.calls.orders;
  assert.deepEqual([...order.stubIds], [`${h.design.setId}-row_2`]);
  assert.equal(order.bulk.totalTickets, 3);
  assert.equal(h.page.playback.orderId, "local");
  await act(async () => h.page.retryOrder());
  assert.equal(h.page.playback.orderId, "server");
  assert.equal(h.page.playback.problem, undefined);
});

test("stale assets prevent retrying a local order", async (t) => {
  const h = await setup(t);
  await act(async () => h.page.startRun());
  assert.equal(h.page.playback.orderId, "local");
  await act(() => h.page.patch({ assetOverlay: { ...h.design.assetOverlay, assetHash: "old" } }));
  await act(async () => h.page.retryOrder());
  assert.equal(h.calls.retries, 0);
  assert.equal(h.page.step, 2);
});
