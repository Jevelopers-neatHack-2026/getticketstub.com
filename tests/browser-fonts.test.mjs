import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

const { readBrowserFontStates } = await loadServerModule("src/customer/studio/facts/browser-fonts.ts");
const { inspectStubTypography } = await loadServerModule("src/customer/studio/stub/fonts.ts");

function makeStub(primary = "fraunces", fallbackFamilyId = "playfair-display") {
  return {
    id: "font-proof",
    createdAt: "2026-10-12T00:00:00.000Z",
    event: { type: "concert", title: "Midnight Orchestra", subtitle: "Autumn Tour", venue: "Harbour Hall", city: "Glasgow", dateISO: "2026-10-12", facts: [] },
    versions: [{ id: "v1", edition: "researched", art: { kind: "procedural", seed: 1, provenance: "simulated" }, createdAt: "2026-10-12T00:00:00.000Z" }],
    currentVersionId: "v1",
    personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [], friends: [], typography: { catalogVersion: "2026-10-12.1", fields: { title: { familyId: primary, fallbackFamilyId } } } },
    material: "print", finish: "foil", torn: false, wallAngle: 0, photos: [],
  };
}

const face = (family, status) => ({ family, status });

test("browser font states distinguish loaded, loading, failed, and absent primary faces", () => {
  const stub = makeStub();
  assert.equal(readBrowserFontStates(stub, [face("Fraunces", "loaded")]).fraunces, "ready");
  assert.equal(readBrowserFontStates(stub, [face("Fraunces", "loading")]).fraunces, "loading");
  assert.equal(readBrowserFontStates(stub, [face("Fraunces", "error")]).fraunces, "missing");
  assert.equal(readBrowserFontStates(stub, []).fraunces, "missing");
});

test("multiple subsets aggregate to loaded when any face for the family is loaded", () => {
  const states = readBrowserFontStates(makeStub(), [face("Fraunces", "error"), face("Fraunces", "loaded")]);
  assert.equal(states.fraunces, "ready");
});

test("a generated system fallback face does not count as the selected primary family", () => {
  const states = readBrowserFontStates(makeStub(), [face("__Fraunces_Fallback_4f2c1a", "loaded")]);
  assert.equal(states.fraunces, "missing");
});

test("failed primary records a ready approved fallback through the real inspector", () => {
  const stub = makeStub("fraunces", "playfair-display");
  const states = readBrowserFontStates(stub, [face("Fraunces", "error"), face("Playfair Display", "loaded")]);
  const report = inspectStubTypography(stub, { fontStates: states });
  assert.deepEqual(report.recordedFallbacks, [{ field: "title", primaryId: "fraunces", fallbackId: "playfair-display", fallbackName: "Playfair Display" }]);
  assert.equal(report.findings.some((finding) => finding.field === "title" && finding.code.startsWith("font_")), false);
});

test("failed primary and failed approved fallback block through the real inspector", () => {
  const stub = makeStub("fraunces", "playfair-display");
  const states = readBrowserFontStates(stub, [face("Fraunces", "error"), face("Playfair Display", "error")]);
  const report = inspectStubTypography(stub, { fontStates: states });
  assert.equal(report.recordedFallbacks.length, 0);
  assert.ok(report.findings.some((finding) => finding.field === "title" && finding.code === "font_missing"));
});
