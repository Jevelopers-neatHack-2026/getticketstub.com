import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import ts from "typescript";

registerHooks({
  resolve(spec, context, next) {
    if (spec.startsWith("@/")) spec = pathToFileURL(resolve("src", spec.slice(2))).href;
    if ((spec.startsWith(".") || spec.startsWith("file:")) && context.parentURL) {
      const url = new URL(spec, context.parentURL);
      for (const suffix of ["", ".ts", ".tsx", "/index.ts"]) {
        const candidate = new URL(url.href + suffix);
        if (existsSync(fileURLToPath(candidate)) && !fileURLToPath(candidate).endsWith("/")) {
          try { if (readFileSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true }; } catch { /* directory */ }
        }
      }
    }
    return next(spec, context);
  },
  load(url, context, next) {
    if (/\.tsx?$/.test(url)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});
const { memoryPath, encodeWall } = await import("../src/customer/pages/share.ts");
const raw = (token) => JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
function fixture() {
  return {
    id: "s1", createdAt: "2026-01-01", event: { type: "concert", title: "音楽 🎵", venue: "Hall", facts: [
      { id: "same", clientEntityKey: "ce_first", label: "One", value: "一", source: "public", confidence: 1, provenance: "live", secret: "PRIVATE_FACT" },
      { id: "same", clientEntityKey: "ce_second", label: "Two", value: "二", source: "public", confidence: 1, provenance: "live" },
    ], setlist: [{ title: "Song", secret: "PRIVATE_SONG" }], score: { home: "A", away: "B", homeScore: 1, awayScore: 0, moments: [{ minute: "5", text: "Goal", secret: "PRIVATE_MOMENT" }], secret: "PRIVATE_SCORE" }, assets: [{ reason: "PRIVATE_ASSET" }], providerMetadata: { secret: "PRIVATE_PROVIDER" } },
    versions: [{ id: "old", edition: "classic", art: { kind: "image", src: "/brand/old.png", seed: 1, provenance: "live" }, createdAt: "old", context: { personal: { note: "PRIVATE_CONTEXT" } } }, { id: "chosen", parentId: "old", edition: "minimal", art: { kind: "image", src: "data:image/png;base64,PRIVATE_ART", seed: 22, provenance: "customer", providerMetadata: { secret: "PRIVATE_ART_META" } }, createdAt: "now", context: { personal: { note: "PRIVATE_VERSION" } } }],
    currentVersionId: "chosen", personal: { titleFont: 1, titleColor: "#abcdef", foilTitle: true, hiddenFields: ["venue"], guestName: "Zoë", friends: [{ name: "PRIVATE_FRIEND" }], note: "PRIVATE_NOTE", secret: "PRIVATE_PERSONAL" },
    material: "card", finish: "foil", torn: true, wallAngle: 3, photos: ["PRIVATE_PHOTO"], ownAssets: [{ id: "PRIVATE_UPLOAD" }], setId: "PRIVATE_CLAIM", corrections: [{ reason: "PRIVATE_REASON" }], unknown: { deep: "PRIVATE_UNKNOWN" },
  };
}
function verify(s) {
  assert.doesNotMatch(JSON.stringify(s), /PRIVATE_/);
  assert.equal(s.event.title, "音楽 🎵");
  assert.deepEqual(s.event.facts.map(f => [f.id, f.clientEntityKey, f.value]), [["same", "ce_first", "一"], ["same", "ce_second", "二"]]);
  assert.equal(s.versions.length, 1);
  assert.equal(s.versions[0].id, "chosen");
  assert.equal(s.versions[0].edition, "minimal");
  assert.equal(s.versions[0].art.kind, "procedural");
  assert.equal(s.versions[0].art.seed, 22);
  assert.equal(s.personal.guestName, "Zoë");
}
test("memory and wall encode only public fields without mutating the draft", () => {
  const s = fixture(), before = structuredClone(s);
  verify(raw(memoryPath(s).slice(3)));
  verify(raw(encodeWall([s])));
  assert.deepEqual(s, before);
});
test("wall is capped and a missing selection uses the first design", () => {
  const s = fixture(); s.currentVersionId = "missing";
  const tokens = encodeWall(Array(8).fill(s)).split(".");
  assert.equal(tokens.length, 6);
  const result = raw(tokens[0]);
  assert.equal(result.versions[0].id, "old");
  assert.equal(result.currentVersionId, "old");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
});
test("selected public overlay is projected deeply and unused assets stay out", () => {
  const s = fixture();
  s.versions[1].art.src = "/brand/design.png";
  s.personal.assetOverlay = { assetId: "selected", assetVersion: 1, assetHash: "hash", role: "overlay", xPct: 50, yPct: 50, scalePct: 100, crop: { mode: "cover", x: 50, y: 50, zoom: 100, secret: "PRIVATE_CROP" }, secret: "PRIVATE_OVERLAY" };
  s.ownAssets = [{ id: "selected", version: 1, assetHash: "hash", name: "art", mime: "image/png", width: 10, height: 10, bytes: 10, src: "/brand/overlay.png", status: "active", usagePermission: { granted: true, ownerDeclaredRights: true, scope: "personal_stub", recordedAt: "now", generativeRefAllowed: true, secret: "PRIVATE_PERMISSION" }, secret: "PRIVATE_SELECTED" }, { id: "PRIVATE_UNUSED", status: "active", src: "/brand/unused.png" }];
  s.personal.typography = { catalogVersion: "v1", fields: {}, secret: "PRIVATE_TYPOGRAPHY" };
  const before = structuredClone(s);
  globalThis.window = {};
  try {
    const result = raw(memoryPath(s).slice(3));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
    assert.equal(result.versions[0].art.src, "/brand/design.png");
    assert.equal(result.personal.assetOverlay.crop.mode, "cover");
    assert.equal(result.ownAssets.length, 1);
    assert.equal(result.ownAssets[0].src, "/brand/overlay.png");
    assert.equal(result.ownAssets[0].usagePermission.generativeRefAllowed, false);
    assert.deepEqual(result.personal.typography.fields, {});
  } finally { delete globalThis.window; }
  assert.deepEqual(s, before);
});
