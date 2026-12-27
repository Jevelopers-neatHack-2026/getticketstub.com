import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { loadServerModule } from "./lib/load-server.mjs";

const { applyOwnAsset, replaceOwnAsset, validateOwnAssetsForOutput, validateBatchOwnAssets } =
  await loadServerModule("src/customer/studio/assets/assets.ts");

const asset = {
  id: "logo", version: 1, assetHash: "hash-one", name: "Logo", mime: "image/png",
  width: 800, height: 800, bytes: 100, hasTransparency: true, src: "image-one",
  origin: "user_provided", status: "active", lowPrintRes: false, createdAt: "2026-01-01",
  usagePermission: { granted: true, ownerDeclaredRights: true, scope: "personal_stub", recordedAt: "2026-01-01", generativeRefAllowed: false },
};
const base = () => ({
  versions: [{ id: "original", edition: "researched", art: { kind: "procedural", seed: 1, provenance: "simulated" }, createdAt: "2026-01-01" }],
  currentVersionId: "original", personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [] },
});
const artwork = () => applyOwnAsset(base(), asset, "artwork");
const replace = (stub) => replaceOwnAsset(stub, asset.id, { ...asset, assetHash: "hash-two", src: "image-two" });

test("replacement leaves history immutable and blocks reselecting superseded artwork", () => {
  const first = artwork();
  const snapshot = structuredClone(first.versions);
  const updated = replace(first);
  assert.deepEqual(first.versions, snapshot);
  assert.deepEqual(updated.versions.slice(0, snapshot.length), snapshot);
  assert.equal(validateOwnAssetsForOutput(updated).ok, true);
  const selectedOld = { ...updated, currentVersionId: first.currentVersionId };
  const before = structuredClone(selectedOld);
  const result = validateOwnAssetsForOutput(selectedOld);
  assert.equal(result.ok, false);
  assert.match(result.blocked[0].suggestion, /reselect|select|replace/i);
  assert.deepEqual(selectedOld, before);
});

test("placement hash and version are checked independently of matching artwork", () => {
  const current = artwork();
  for (const patch of [{ assetHash: "wrong" }, { assetVersion: 2 }]) {
    const stub = { ...current, personal: { ...current.personal, assetOverlay: { ...current.personal.assetOverlay, ...patch } } };
    const result = validateOwnAssetsForOutput(stub);
    assert.equal(result.ok, false);
    assert.equal(result.blocked[0].assetId, asset.id);
  }
  const noOverlay = { ...current, personal: { ...current.personal, assetOverlay: undefined } };
  const oldArt = structuredClone(noOverlay);
  oldArt.versions.at(-1).art.assetVersion = 2;
  assert.equal(validateOwnAssetsForOutput(oldArt).ok, false);
  delete oldArt.versions.at(-1).art.assetVersion;
  assert.equal(validateOwnAssetsForOutput(oldArt).blocked[0].code, "asset_stale");
});

test("matching references emit one resolution warning and existing blockers take precedence", () => {
  const current = artwork();
  const low = { ...current, ownAssets: [{ ...asset, lowPrintRes: true }] };
  const result = validateOwnAssetsForOutput(low);
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].code, "low_print_resolution");
  for (const [records, code] of [
    [[], "asset_missing"],
    [[{ ...asset, status: "removed" }], "asset_removed"],
    [[{ ...asset, status: "revoked" }], "asset_revoked"],
    [[{ ...asset, usagePermission: { ...asset.usagePermission, granted: false } }], "asset_unpermitted"],
    [[{ ...asset, usagePermission: { ...asset.usagePermission, ownerDeclaredRights: false } }], "asset_unpermitted"],
  ]) {
    const stale = { ...current, ownAssets: records, personal: { ...current.personal, assetOverlay: { ...current.personal.assetOverlay, assetHash: "wrong" } } };
    const res = validateOwnAssetsForOutput(stale);
    assert.equal(res.ok, false);
    assert.ok(res.blocked.every((issue) => issue.code === code));
    assert.equal(res.warnings.length, 0);
  }
});

test("batch attributes stale references and warnings to the correct guests", () => {
  const current = artwork();
  const updated = replace(current);
  const stale = { ...updated, currentVersionId: current.currentVersionId, personal: { ...updated.personal, guestName: "Ada" } };
  const low = { ...current, ownAssets: [{ ...asset, lowPrintRes: true }], personal: { ...current.personal, guestName: "Bea" } };
  const res = validateBatchOwnAssets([updated, stale, low]);
  assert.equal(res.ok, false);
  assert.deepEqual(res.blocked.map(({ rowIndex, guestName, assetId }) => [rowIndex, guestName, assetId]), [[1, "Ada", "logo"]]);
  assert.deepEqual(res.warnings.map(({ rowIndex, guestName }) => [rowIndex, guestName]), [[2, "Bea"]]);
});


test("unversioned historical artwork stays blocked after replacement with or without a current placement", () => {
  const first = artwork();
  const updated = replace(first);
  const selected = { ...updated, currentVersionId: first.currentVersionId };
  selected.versions = structuredClone(selected.versions);
  delete selected.versions.find((v) => v.id === first.currentVersionId).art.assetVersion;
  for (const overlay of [undefined, updated.personal.assetOverlay]) {
    const result = validateOwnAssetsForOutput({ ...selected, personal: { ...selected.personal, assetOverlay: overlay } });
    assert.equal(result.ok, false);
    assert.equal(result.blocked[0].code, "asset_stale");
  }
});

test("PNG export passes stale asset feedback to the shared download message", async () => {
  const source = readFileSync(new URL("../src/customer/studio/download/exportStub.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  const modules = {
    "react/jsx-runtime": {}, "react-dom": {}, "react-dom/client": {}, "modern-screenshot": {},
    "../types": {}, "../stub/StubView": {}, "../stub/editions": {}, "../stub/sizes": {}, "./artSource": {},
    "../assets/assets": { validateOwnAssetsForOutput },
    "../facts/fitProof": { checkFactFit: async () => [], checkTypographyFit: async () => ({ approvalBlocked: false }) },
  };
  vm.runInNewContext(compiled, { exports, require: (name) => { assert.ok(name in modules, name); return modules[name]; } });
  const messages = await import("../src/customer/feedback-messages/messages.ts");
  const progressSource = readFileSync(new URL("../src/customer/feedback-messages/progress.tsx", import.meta.url), "utf8");
  const progressCode = ts.transpileModule(progressSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const progress = {};
  const jsx = (type, props) => ({ type, props });
  const progressModules = { "react/jsx-runtime": { jsx, jsxs: jsx }, react: {}, "@/customer/a11y/announce": { useAnnounce() {} }, "@/customer/desk/Desk": {}, "./messages": messages, "./feedback.module.css": { default: {} } };
  vm.runInNewContext(progressCode, { exports: progress, require: (name) => progressModules[name] });
  const current = artwork();
  const stale = { ...current, personal: { ...current.personal, assetOverlay: { ...current.personal.assetOverlay, assetHash: "wrong" } } };
  for (const side of ["front", "back"]) {
    await assert.rejects(exports.renderStubPng(stale, side), (error) => {
      assert.equal(messages.codeOf(error), "asset_stale");
      assert.match(messages.messageForError(error).message, /reselect.*artwork.*replace.*placement/i);
      assert.deepEqual(messages.messageForError(error).action, { label: "Open your wall", href: "/wall" });
      const note = progress.FeedbackNote({ code: messages.codeOf(error) });
      assert.equal(note.props.children[2].type, "a");
      assert.equal(note.props.children[2].props.href, "/wall");
      return true;
    });
  }
});
