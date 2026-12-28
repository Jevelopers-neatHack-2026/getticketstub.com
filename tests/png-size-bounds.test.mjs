import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const mocks = {
  "react-dom": 'export const flushSync = f => f();',
  "react-dom/client": 'export const createRoot = host => ({ render: element => { host.firstElementChild = globalThis.captureNode; globalThis.renderedSide = element.props.still; }, unmount: () => {} });',
  "modern-screenshot": 'export const domToBlob = async (node, options) => { globalThis.captures.push({node, options}); return new Blob([new Uint8Array(1001)]); };',
  "../types": 'export const currentVersion = stub => stub.versions[0];',
  "../stub/StubView": 'export const StubView = () => null;',
  "../stub/editions": 'export const EDITION_META = { researched: { orientation: "landscape" }, portrait: { orientation: "portrait" } };',
  "./artSource": 'export const planArtFetch = () => ({ fetch: false });',
  "../assets/assets": 'export const validateOwnAssetsForOutput = () => ({ ok: true });',
  "../facts/fitProof": 'export const checkFactFit = async () => []; export const checkTypographyFit = async () => ({ approvalBlocked: false });',
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/exportStub.tsx') && mocks[specifier]) {
      return { url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`, shortCircuit: true };
    }
    if (context.parentURL?.endsWith('/exportStub.tsx') && specifier === '../stub/sizes') {
      return { url: new URL('../src/customer/studio/stub/sizes.ts', import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (/\.(ts|tsx)$/.test(url)) return {
      format: 'module', shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});
const { exportDimensionsForStub, renderStubPng } = await import('../src/customer/studio/download/exportStub.tsx');
const { CUSTOM_SIZE_POLICY, validateCustomSize, presetSizeSpec } = await import('../src/customer/studio/stub/sizes.ts');
const stub = spec => ({ personal: { stubSize: spec }, versions: [{ edition: 'researched' }], event: { title: 'Example' } });
const custom = (width, height, orientation) => {
  const result = validateCustomSize({ width, height, orientation, unit: 'in' });
  assert.equal(result.ok, true);
  return result.spec;
};

test('bounded dimensions preserve scale and effective DPI for custom and preset sizes', () => {
  for (const spec of [custom(2.5, 8.5, 'portrait'), custom(11, 2.75, 'landscape'), custom(2.5637, 8.4999, 'portrait'), presetSizeSpec('stamp_2x3'), presetSizeSpec('classic_5_5x2')]) {
    const result = exportDimensionsForStub(stub(spec));
    assert.ok(result.widthPx <= CUSTOM_SIZE_POLICY.maxExportDimensionPx);
    assert.ok(result.heightPx <= CUSTOM_SIZE_POLICY.maxExportDimensionPx);
    assert.ok(result.widthPx * result.heightPx <= CUSTOM_SIZE_POLICY.maxExportAreaPx);
    assert.equal(result.widthPx, Math.round(result.cssWidth * result.scale));
    assert.equal(result.heightPx, Math.round(result.cssWidth * spec.heightIn / spec.widthIn * result.scale));
    assert.equal(result.dpi, Math.round(result.widthPx / spec.widthIn));
  }
  assert.deepEqual(exportDimensionsForStub(stub(presetSizeSpec('stamp_2x3'))), { cssWidth: 360, scale: 3, widthPx: 1080, heightPx: 1620, dpi: 540 });
  const classic = exportDimensionsForStub(stub(presetSizeSpec('classic_5_5x2')));
  assert.equal(classic.widthPx, 1650);
  assert.equal(classic.heightPx, 600);
  assert.deepEqual(exportDimensionsForStub(stub(undefined)), { cssWidth: 560, scale: 3, widthPx: null, heightPx: null, dpi: null });
});

test('rounded area limit is respected even when it is the binding constraint', () => {
  const spec = custom(2.5, 8.5, 'portrait');
  const original = CUSTOM_SIZE_POLICY.maxExportAreaPx;
  try {
    CUSTOM_SIZE_POLICY.maxExportAreaPx = 1_000_000;
    const result = exportDimensionsForStub(stub(spec));
    assert.ok(result.widthPx * result.heightPx <= CUSTOM_SIZE_POLICY.maxExportAreaPx);
    assert.ok(result.widthPx * result.heightPx > 990_000);
  } finally { CUSTOM_SIZE_POLICY.maxExportAreaPx = original; }
});

test('both faces capture at the reported dimensions and legacy scale', async () => {
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Chrome' }, configurable: true });
  globalThis.requestAnimationFrame = callback => callback();
  globalThis.document = { fonts: { ready: Promise.resolve() }, body: { appendChild() {} }, createElement: () => ({ setAttribute() {}, style: {}, querySelectorAll: () => [], remove() {} }) };
  for (const spec of [custom(2.5, 8.5, 'portrait'), custom(11, 2.75, 'landscape'), custom(2.5637, 8.4999, 'portrait'), presetSizeSpec('stamp_2x3'), undefined]) {
    const item = stub(spec);
    const dimensions = exportDimensionsForStub(item);
    const cssHeight = spec ? dimensions.cssWidth * spec.heightIn / spec.widthIn : 200;
    globalThis.captureNode = { getBoundingClientRect: () => ({ width: dimensions.cssWidth, height: cssHeight }) };
    for (const side of ['front', 'back']) {
      globalThis.captures = [];
      await renderStubPng(item, side);
      assert.equal(globalThis.renderedSide, side);
      assert.equal(globalThis.captures.length, 2);
      const actual = globalThis.captures[1];
      assert.equal(actual.node, globalThis.captureNode);
      assert.equal(actual.options.scale, dimensions.scale);
      if (spec) {
        assert.equal(Math.floor(actual.options.width * actual.options.scale), dimensions.widthPx);
        assert.equal(Math.floor(actual.options.height * actual.options.scale), dimensions.heightPx);
      } else assert.equal(actual.options.scale, 3);
    }
  }
});
