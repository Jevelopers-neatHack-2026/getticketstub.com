import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

const { defaultDesign, designStub } = await loadServerModule("src/customer/pages/organizer.ts");
const { withGuestName } = await loadServerModule("src/customer/studio/types.ts");
const { validateBatchOwnAssets } = await loadServerModule("src/customer/studio/assets/assets.ts");
const { checkBatchTypography } = await loadServerModule("src/customer/studio/stub/fonts.ts");

const lowAsset = {
  id: "asset-low",
  version: 1,
  assetHash: "low-resolution-hash",
  name: "low-resolution.png",
  mime: "image/png",
  width: 120,
  height: 120,
  bytes: 500,
  hasTransparency: true,
  src: "/fixture/low-resolution.png",
  origin: "user_provided",
  usagePermission: {
    granted: true,
    ownerDeclaredRights: true,
    scope: "organizer_event",
    recordedAt: "2026-12-01T00:00:00.000Z",
    generativeRefAllowed: false,
  },
  lowPrintRes: true,
  status: "active",
  createdAt: "2026-12-01T00:00:00.000Z",
};

const placement = (assetId, assetHash = "missing-record-hash") => ({
  assetId,
  assetVersion: 1,
  assetHash,
  role: "overlay",
  xPct: 50,
  yPct: 50,
  scalePct: 30,
  crop: { mode: "contain", x: 50, y: 50, zoom: 100 },
});

function personalized(design, id, overrides = {}) {
  const stub = designStub({ ...defaultDesign(), ...design }, { id, name: "Alex" });
  return withGuestName({ ...stub, ...overrides }, "Alex");
}

test("joined organizer batch validators attribute findings and reindex after row edits", () => {
  const healthy = personalized({}, "healthy");
  const missingAsset = personalized({ assetOverlay: placement("asset-missing") }, "missing-asset");
  const lowResolution = personalized({
    ownAssets: [lowAsset],
    assetOverlay: placement(lowAsset.id, lowAsset.assetHash),
  }, "low-resolution");
  const typographyError = personalized({}, "typography-error", {
    event: { ...designStub(defaultDesign()).event, title: "東京" },
  });
  const batch = [healthy, missingAsset, lowResolution, typographyError];
  const original = structuredClone(batch);

  const assets = validateBatchOwnAssets(batch);
  const typography = checkBatchTypography(batch);
  assert.equal(assets.ok, false);
  assert.deepEqual(assets.blocked.map(({ rowIndex, guestName, code, assetId }) => ({ rowIndex, guestName, code, assetId })), [
    { rowIndex: 1, guestName: "Alex", code: "asset_missing", assetId: "asset-missing" },
  ]);
  assert.deepEqual(assets.warnings.map(({ rowIndex, guestName, code, assetId }) => ({ rowIndex, guestName, code, assetId })), [
    { rowIndex: 2, guestName: "Alex", code: "low_print_resolution", assetId: "asset-low" },
  ]);
  assert.equal(typography.ok, false);
  assert.deepEqual(typography.findings.map(({ rowIndex, guestName, field, code }) => ({ rowIndex, guestName, field, code })), [
    { rowIndex: 3, guestName: "Alex", field: "title", code: "unsupported_glyph" },
  ]);
  assert.equal(checkBatchTypography([healthy, missingAsset, lowResolution]).ok, true);
  assert.equal(validateBatchOwnAssets([healthy, lowResolution]).ok, true);
  assert.deepEqual(batch, original);

  const withoutMissingAsset = [healthy, lowResolution, typographyError];
  const afterRemovalAssets = validateBatchOwnAssets(withoutMissingAsset);
  const afterRemovalTypography = checkBatchTypography(withoutMissingAsset);
  assert.deepEqual(afterRemovalAssets.blocked, []);
  assert.deepEqual(afterRemovalAssets.warnings.map(({ rowIndex, assetId }) => [rowIndex, assetId]), [[1, "asset-low"]]);
  assert.deepEqual(afterRemovalTypography.findings.map(({ rowIndex, field }) => [rowIndex, field]), [[2, "title"]]);
  assert.deepEqual(healthy, original[0]);
  assert.deepEqual(lowResolution, original[2]);

  const fixedTypography = {
    ...typographyError,
    event: { ...typographyError.event, title: "Concert" },
  };
  const fixedBatch = [healthy, lowResolution, fixedTypography];
  assert.equal(validateBatchOwnAssets(fixedBatch).ok, true);
  assert.deepEqual(validateBatchOwnAssets(fixedBatch).warnings.map(({ rowIndex, assetId }) => [rowIndex, assetId]), [[1, "asset-low"]]);
  assert.equal(checkBatchTypography(fixedBatch).ok, true);
  assert.deepEqual(healthy, original[0]);
  assert.deepEqual(lowResolution, original[2]);
});
