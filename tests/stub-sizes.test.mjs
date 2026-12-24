import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const sizes = await import("../src/customer/studio/stub/sizes.ts");
const capabilities = await import("../src/customer/pages/capabilities.ts");
const commerce = await import("../src/customer/pages/commerce.ts");
const ops = await import("../src/customer/studio/editor/ops.ts");
const versions = await import("../src/customer/studio/versions/versions.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const approvalToken = await import("../src/server/approval-token.ts");

test("reviewed preset roster covers 5.5x2, 5.5x2.75, 8.5x2.75 and 2x3 with unknown physical status", () => {
  const ids = sizes.STUB_SIZE_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ["classic_5_5x2", "expanded_5_5x2_75", "long_8_5x2_75", "stamp_2x3"]);
  for (const p of sizes.STUB_SIZE_PRESETS) {
    assert.equal(p.exportSupported, true);
    assert.equal(p.physicalStatus, "unknown");
    assert.match(p.templateId, /^tpl-/);
    assert.match(p.reviewed, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.equal(sizes.inchesToMm(5.5), 139.7);
  assert.equal(sizes.inchesToMm(2.75), 69.85);
  assert.equal(sizes.inchesToMm(8.5), 215.9);
  assert.equal(capabilities.sizeCapabilityStatus(sizes.presetSizeSpec("classic_5_5x2")).digitalExport, "supported");
  assert.equal(capabilities.sizeCapabilityStatus(sizes.presetSizeSpec("classic_5_5x2")).physicalStatus, "unknown");
});

test("canonical conversions avoid rounding drift across repeated unit round trips", () => {
  for (const inches of [2, 2.75, 5.5, 8.5]) {
    let val = inches;
    for (let i = 0; i < 10; i++) {
      val = sizes.mmToInches(sizes.inchesToMm(val));
    }
    assert.equal(val, inches);
  }
});

test("orientation is explicit and custom bounds reject invalid or out-of-range dimensions with alternatives", () => {
  const portraitClassic = sizes.presetSizeSpec("classic_5_5x2", "portrait");
  assert.equal(portraitClassic.orientation, "portrait");
  assert.equal(portraitClassic.widthIn, 2);
  assert.equal(portraitClassic.heightIn, 5.5);

  const customPortrait = sizes.validateCustomSize({ width: 2.5, height: 6, unit: "in", orientation: "portrait" });
  assert.equal(customPortrait.ok, true);
  if (customPortrait.ok) {
    assert.equal(customPortrait.spec.orientation, "portrait");
    assert.equal(customPortrait.spec.widthIn, 2.5);
    assert.equal(customPortrait.spec.heightIn, 6);
  }

  // Landscape with width < height is rejected rather than silently flipped.
  const flipped = sizes.validateCustomSize({ width: 2, height: 5.5, unit: "in", orientation: "landscape" });
  assert.equal(flipped.ok, false);

  // Just outside min/max bounds and non-finite inputs.
  for (const bad of [
    { width: 1.9, height: 2, unit: "in", orientation: "portrait" },
    { width: 12, height: 3, unit: "in", orientation: "landscape" },
    { width: 10, height: 2, unit: "in", orientation: "landscape" }, // aspect 5:1 > 4.25:1
    { width: Number.NaN, height: 3, unit: "in", orientation: "portrait" },
    { width: -4, height: 2, unit: "in", orientation: "portrait" },
  ]) {
    const res = sizes.validateCustomSize(bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    if (!res.ok) assert.ok(res.suggestedPresetId);
  }
});

test("legacy stubs keep existing geometry and compositionHash; changing stubSize invalidates approvals", () => {
  const legacy = newStub(PALE_HOURS, "size-legacy");
  assert.equal(sizes.inspectStubSize(legacy).legacy, true);
  assert.equal(legacy.personal.stubSize, undefined);

  const art = { hash: approvalToken.artRefHash(legacy.versions[0].art), source: "ref" };
  const bindLegacy = approvalToken.bindStub(legacy, "classic", art);
  assert.ok(bindLegacy);

  const withClassic = ops.setStubSize(legacy, sizes.presetSizeSpec("classic_5_5x2"));
  const bindClassic = approvalToken.bindStub(withClassic, "classic", art);
  assert.ok(bindClassic);
  assert.notEqual(bindClassic.compositionHash, bindLegacy.compositionHash);

  const withExpanded = ops.setStubSize(withClassic, sizes.presetSizeSpec("expanded_5_5x2_75"));
  const bindExpanded = approvalToken.bindStub(withExpanded, "classic", art);
  assert.notEqual(bindExpanded.compositionHash, bindClassic.compositionHash);

  const withPerf = ops.setStubSize(withExpanded, sizes.presetSizeSpec("expanded_5_5x2_75", "landscape", "stub-right"));
  const bindPerf = approvalToken.bindStub(withPerf, "classic", art);
  assert.notEqual(bindPerf.compositionHash, bindExpanded.compositionHash);

  // Version comparison names size changes without altering DesignVersion art identity.
  const v1 = legacy.versions[0];
  const withTwoVersions = {
    ...withClassic,
    versions: [{ ...v1, context: versions.contextOf(legacy) }, { ...v1, id: "v2", parentId: v1.id, edition: "letterpress" }],
    currentVersionId: "v2",
  };
  const compared = versions.compareVersions(withTwoVersions, v1.id, "v2");
  assert.ok(compared.some((c) => c.field === "personalization" && c.text.includes("Classic")));
});

test("physical orders for custom or preset sizes remain blocked in live mode while digital stays orderable", () => {
  const stub = ops.setStubSize(newStub(PALE_HOURS, "size-gate"), sizes.presetSizeSpec("long_8_5x2_75"));
  const prev = process.env.TICKETSTUB_RUNTIME_MODE;
  try {
    process.env.TICKETSTUB_RUNTIME_MODE = "live";
    assert.equal(commerce.sizeOrderGate(stub, "digital", "matte", "file").ok, true);
    const livePhysical = commerce.sizeOrderGate(stub, "print", "matte", "classic");
    assert.equal(livePhysical.ok, false);
    if (!livePhysical.ok) assert.equal(livePhysical.reason, "preview-in-live");

    process.env.TICKETSTUB_RUNTIME_MODE = "demo";
    assert.deepEqual(commerce.sizeOrderGate(stub, "print", "matte", "classic"), { ok: true, sandbox: true });
  } finally {
    if (prev === undefined) delete process.env.TICKETSTUB_RUNTIME_MODE;
    else process.env.TICKETSTUB_RUNTIME_MODE = prev;
  }
});
