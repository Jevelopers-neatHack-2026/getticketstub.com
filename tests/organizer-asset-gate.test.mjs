import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { loadServerModule } from "./lib/load-server.mjs";

const organizer = await loadServerModule("src/customer/pages/organizer.ts");
const types = await loadServerModule("src/customer/studio/types.ts");
const assets = await loadServerModule("src/customer/studio/assets/assets.ts");
const commerce = await loadServerModule("src/customer/pages/commerce.ts");
const stickers = await loadServerModule("src/customer/pages/ticket-stickers.ts");

// Exercise the component's actual handlers and resume effect with a small hook harness.
// Stop before rendering: this test observes the output calls and navigation decisions.
const source = readFileSync(new URL("../src/app/organizer/OrganizerClient.tsx", import.meta.url), "utf8")
  .replace("  const stepNav = (", "  globalThis.handlers = { startRun, publishClaims, go, canPlaceBulk, batchAssetCheck }; return null;\n  const stepNav = (");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;

function setup(stale, resumed = false) {
  const record = {
    id: "logo", version: 2, assetHash: "current", name: "Logo", mime: "image/png", width: 800, height: 800,
    bytes: 100, hasTransparency: true, src: "image", origin: "user_provided", status: "active", lowPrintRes: false,
    createdAt: "2026-01-01", usagePermission: { granted: true, ownerDeclaredRights: true, scope: "personal_stub", recordedAt: "2026-01-01", generativeRefAllowed: false },
  };
  const seeded = assets.applyOwnAsset(organizer.designStub(organizer.defaultDesign()), record, "artwork");
  const design = { ...organizer.defaultDesign(), ownAssets: [record], assetOverlay: { ...seeded.personal.assetOverlay, ...(stale ? { assetVersion: 1, assetHash: "old" } : {}) } };
  const initial = { 0: 3, 1: design, 2: { headers: ["name"], rows: [["Guest"]] }, 4: { name: 0, seat: -1, extra: -1 }, 7: "claim", 18: resumed };
  let index = 0;
  const changes = [];
  const effects = [];
  const calls = { order: 0, publish: 0 };
  const react = {
    useState(value) { const i = index++; return [Object.hasOwn(initial, i) ? initial[i] : typeof value === "function" ? value() : value, (v) => changes.push([i, v])]; },
    useMemo(fn) { return fn(); }, useRef(value) { return { current: value }; }, useEffect(fn) { effects.push(fn); }, useId() { return "id"; },
  };
  const modules = {
    react, "react/jsx-runtime": {},
    "@/customer/pages/organizer": organizer, "@/customer/studio/types": types,
    "@/customer/studio/assets/assets": assets, "@/customer/pages/commerce": commerce,
    "@/customer/pages/ticket-stickers": stickers,
    "@/customer/studio/stub/fonts": { checkBatchTypography: () => ({ ok: true }) },
    "@/customer/account/useAccount": { useAccount: () => ({ status: "in", account: {}, savingOff: false }) },
    "@/customer/pages/useMounted": { useMounted: () => false },
    "@/customer/feedback-messages/progress": { useProgress: () => ({ busy: false, run: (fn) => fn(), reset() {} }) },
    "@/customer/account/api": { api: { publishEvent: async () => { calls.publish++; return { claims: [] }; } } },
    "@/customer/account/orders": { placeOrder: async () => { calls.order++; }, goToCheckout: () => false },
    "@/customer/flows/events": { flow() {}, storageFailure() {} },
    "@/customer/studio/feedback": { play() {}, haptic() {} },
    "@/customer/pages/capabilities": { statusMark: () => null },
  };
  const context = { exports: {}, require: (name) => modules[name] ?? {}, btoa, unescape, encodeURIComponent, localStorage: { getItem: () => null, removeItem() {} } };
  vm.runInNewContext(compiled, context);
  context.exports.default();
  return { ...context.handlers, calls, changes, effects };
}

test("stale guest assets block manual orders and publishing and return to guest review", async () => {
  const h = setup(true);
  assert.equal(h.batchAssetCheck.ok, false);
  assert.equal(h.canPlaceBulk, false);
  h.startRun();
  await h.publishClaims();
  h.go(3);
  assert.deepEqual(h.calls, { order: 0, publish: 0 });
  assert.equal(h.changes.filter(([i, value]) => i === 0 && value === 2).length, 3);
});

test("automatic sign-in resume checks stale assets before publishing; current assets still publish", async () => {
  const stale = setup(true, true);
  stale.effects.at(-1)();
  assert.equal(stale.calls.publish, 0);
  assert.ok(stale.changes.some(([i, value]) => i === 0 && value === 2));
  const current = setup(false);
  assert.equal(current.batchAssetCheck.ok, true);
  assert.equal(current.canPlaceBulk, true);
  current.startRun();
  assert.equal(current.calls.order, 1);
  await current.publishClaims();
  assert.equal(current.calls.publish, 1);
});
