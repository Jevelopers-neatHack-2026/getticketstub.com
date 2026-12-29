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

test("rendered mixed-weight text requires every primary and fallback face", async () => {
  const { JSDOM } = await import("jsdom");
  const { loadFieldFonts } = await loadServerModule("src/customer/studio/facts/browser-fonts.ts");
  const stub = makeStub();
  stub.personal.typography.fields = { meta: { familyId: "libre-baskerville", fallbackFamilyId: "fraunces" } };
  const dom = new JSDOM('<figure><dl data-typo-field="meta"><div><dt>Venue</dt><dd>Harbour Hall</dd></div><div><dt>Date</dt><dd>October 12</dd></div></dl></figure>');
  const figure = dom.window.document.querySelector("figure");
  const requests = [];
  let fallbackFails = false;
  globalThis.getComputedStyle = (element) => ({
    display: "block", visibility: "visible", fontStyle: "normal",
    fontWeight: element.tagName === "DD" ? "700" : "400",
    getPropertyValue: (key) => key === "--font-serif-book" ? "Primary" : "Fallback",
  });
  globalThis.document = { fonts: { async load(descriptor, text) {
    requests.push([descriptor, text]);
    if (descriptor.includes("700") && (descriptor.endsWith("Primary") || fallbackFails)) throw new Error("failed");
    return [{ status: "loaded" }];
  } } };
  try {
    const states = await loadFieldFonts(stub, figure);
    assert.deepEqual(states.meta, { "libre-baskerville": "missing", fraunces: "ready" });
    assert.ok(requests.some(([descriptor, text]) => descriptor === "normal 700 16px Primary" && text === "Harbour Hall"));
    assert.equal(inspectStubTypography(stub, { fieldFontStates: states }).recordedFallbacks[0].field, "meta");
    fallbackFails = true;
    const failed = await loadFieldFonts(stub, figure);
    assert.ok(inspectStubTypography(stub, { fieldFontStates: failed }).findings.some((f) => f.field === "meta" && f.code === "font_missing"));
  } finally {
    delete globalThis.document;
    delete globalThis.getComputedStyle;
    dom.window.close();
  }
});

test("absent and CSS-hidden field text does not trigger font loads", async () => {
  const { JSDOM } = await import("jsdom");
  const { loadFieldFonts } = await loadServerModule("src/customer/studio/facts/browser-fonts.ts");
  const stub = makeStub();
  stub.personal.hiddenFields = ["venue", "date", "city"];
  stub.personal.typography.fields = { meta: { familyId: "libre-baskerville", fallbackFamilyId: "fraunces" } };
  const dom = new JSDOM('<figure><span>Other content</span></figure>');
  const figure = dom.window.document.querySelector("figure");
  let requests = 0;
  globalThis.document = { fonts: { async load() { requests++; throw new Error("failed"); } } };
  globalThis.getComputedStyle = (element) => ({ display: element.hidden ? "none" : "block", visibility: "visible", fontStyle: "normal", fontWeight: "400", getPropertyValue: () => "Unavailable" });
  try {
    assert.deepEqual(await loadFieldFonts(stub, figure), {});
    figure.insertAdjacentHTML("beforeend", '<div data-typo-field="meta"><span hidden>Harbour Hall</span></div>');
    const states = await loadFieldFonts(stub, figure);
    assert.deepEqual(states, {});
    figure.insertAdjacentHTML("beforeend", '<section hidden><div data-typo-field="meta">October 12</div></section>');
    assert.deepEqual(await loadFieldFonts(stub, figure), {});
    assert.equal(requests, 0);
    assert.equal(inspectStubTypography(stub, { fieldFontStates: states }).findings.some((f) => f.code === "font_missing"), false);
  } finally {
    delete globalThis.document;
    delete globalThis.getComputedStyle;
    dom.window.close();
  }
});
