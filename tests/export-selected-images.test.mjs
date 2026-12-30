import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({ resolve(specifier, context, next) {
  if (specifier === "react-dom") return { url: `data:text/javascript,${encodeURIComponent("export const flushSync = fn => fn();")}`, shortCircuit: true };
  if (specifier === "react-dom/client") return { url: `data:text/javascript,${encodeURIComponent("export const createRoot = host => ({ render: element => { globalThis.exportImageTest.drawn = element.props.stub; host.firstElementChild = { getBoundingClientRect: () => ({ width: 360, height: 540 }) }; }, unmount() {} });")}`, shortCircuit: true };
  if (specifier === "modern-screenshot") return { url: `data:text/javascript,${encodeURIComponent("export const domToBlob = async () => new Blob([new Uint8Array(1001)]);")}`, shortCircuit: true };
  if (specifier.endsWith("/StubView")) return { url: `data:text/javascript,${encodeURIComponent("export const StubView = () => null;")}`, shortCircuit: true };
  if (specifier.endsWith("/fitProof")) return { url: `data:text/javascript,${encodeURIComponent("export const checkFactFit = async () => []; export const checkTypographyFit = async () => ({ approvalBlocked: false, recordedFallbacks: [] });")}`, shortCircuit: true };
  if (specifier.endsWith("/assets/assets")) return { url: `data:text/javascript,${encodeURIComponent("export const validateOwnAssetsForOutput = () => ({ ok: true });")}`, shortCircuit: true };
  if (specifier.startsWith(".") && context.parentURL) {
    const base = new URL(specifier, context.parentURL);
    for (const ext of [".ts", ".tsx"]) {
      const candidate = new URL(`${base.href}${ext}`);
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
    }
  }
  return next(specifier, context);
}, load(url, context, next) {
  if (url.endsWith(".tsx") || url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { fileName: fileURLToPath(url), compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
  return next(url, context);
} });

const { renderStubPng } = await import("../src/customer/studio/download/exportStub.tsx");
const image = (src) => ({ kind: "image", src, seed: 1, provenance: "customer" });
const asset = (id, src, status = "active") => ({ id, version: 1, assetHash: id, name: id, mime: "image/png", width: 100, height: 100, bytes: 10, hasTransparency: false, src, origin: "user_provided", usagePermission: { granted: true, ownerDeclaredRights: true, scope: "personal_stub", recordedAt: "2026-01-01", generativeRefAllowed: false }, lowPrintRes: false, status, createdAt: "2026-01-01" });
function makeStub({ art = image("https://images.test/art.png"), overlayId = "used", assets = [asset("used", "https://images.test/used.png"), asset("old", "https://images.test/old.png")] } = {}) {
  return { id: "s", createdAt: "2026-01-01", event: { type: "generic", title: "Test", facts: [] }, versions: [{ id: "v1", edition: "researched", art }], currentVersionId: "v1", personal: { titleFont: 0, titleColor: "#000", foilTitle: false, hiddenFields: [], friends: [], assetOverlay: { assetId: overlayId, xPct: 50, yPct: 50, scalePct: 100, cropMode: "contain", cropZoomPct: 100 } }, material: "digital", finish: "matte", torn: false, wallAngle: 0, photos: [], ownAssets: assets };
}
function browser(fetchImpl) {
  const requests = [];
  globalThis.exportImageTest = { drawn: null };
  globalThis.location = { href: "https://studio.test/studio", origin: "https://studio.test" };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Chrome" } });
  globalThis.requestAnimationFrame = (fn) => fn();
  globalThis.document = { body: { appendChild() {} }, fonts: { ready: Promise.resolve() }, createElement: () => ({ setAttribute() {}, style: {}, remove() {}, querySelectorAll: () => [] }) };
  globalThis.fetch = async (url, options) => { requests.push([url, options]); return fetchImpl(url, options); };
  globalThis.FileReader = class { readAsDataURL(blob) { this.result = `data:${blob.type};base64,${blob.size}`; this.onload(); } };
  return requests;
}
const ok = async () => ({ ok: true, status: 200, blob: async () => new Blob(["img"], { type: "image/png" }) });

test("ignores an unreachable unplaced active image and preserves the source record", async () => {
  const stub = makeStub(); const before = structuredClone(stub);
  const requests = browser(async (url) => { if (url.endsWith("old.png")) return { ok: false, status: 404 }; return ok(); });
  await renderStubPng(stub);
  assert.deepEqual(requests.map(([url]) => url), ["https://images.test/art.png", "https://images.test/used.png"]);
  assert.deepEqual(stub, before);
  assert.equal(exportImageTest.drawn.ownAssets.find((a) => a.id === "used").src, "data:image/png;base64,3");
  assert.equal(exportImageTest.drawn.versions[0].art.src, "data:image/png;base64,3");
});

test("required image failure remains a typed not_found error", async () => {
  const stub = makeStub(); const before = structuredClone(stub);
  const requests = browser(async (url) => url.endsWith("used.png") ? { ok: false, status: 404 } : ok());
  await assert.rejects(renderStubPng(stub), { code: "not_found" });
  assert.equal(exportImageTest.drawn, null);
  assert.deepEqual(requests.map(([url]) => url), ["https://images.test/art.png", "https://images.test/used.png"]);
  assert.deepEqual(stub, before);
});

test("shares one read when artwork and placement use the same source", async () => {
  const stub = makeStub({ art: image("https://images.test/shared.png"), assets: [asset("used", "https://images.test/shared.png")] }); const before = structuredClone(stub);
  const requests = browser(ok);
  await renderStubPng(stub);
  assert.deepEqual(requests.map(([url]) => url), ["https://images.test/shared.png"]);
  assert.equal(exportImageTest.drawn.versions[0].art.src, "data:image/png;base64,3");
  assert.equal(exportImageTest.drawn.ownAssets[0].src, "data:image/png;base64,3");
  assert.equal(stub.versions[0].art.src, "https://images.test/shared.png");
  assert.equal(stub.ownAssets[0].src, "https://images.test/shared.png");
  assert.deepEqual(stub, before);
});

test("reads two distinct required images once each", async () => {
  const stub = makeStub(); const before = structuredClone(stub); const requests = browser(ok);
  await renderStubPng(stub);
  assert.deepEqual(requests.map(([url]) => url), ["https://images.test/art.png", "https://images.test/used.png"]);
  assert.equal(exportImageTest.drawn.versions[0].art.src, "data:image/png;base64,3");
  assert.equal(exportImageTest.drawn.ownAssets[0].src, "data:image/png;base64,3");
  assert.deepEqual(stub, before);
});

test("inline artwork and placement need no fetch", async () => {
  const stub = makeStub({ art: image("data:image/png;base64,art"), assets: [asset("used", "data:image/png;base64,asset")] }); const before = structuredClone(stub);
  const requests = browser(ok);
  await renderStubPng(stub);
  assert.equal(requests.length, 0);
  assert.deepEqual(stub, before);
});
