import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

const { defaultDesign, designStub, encodeDesign, decodeDesign } = await loadServerModule("src/customer/pages/organizer.ts");
const token = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const asset = {
  id: "asset-1", version: 1, assetHash: "abc", name: "art.png", mime: "image/png", width: 800, height: 600,
  bytes: 100, hasTransparency: true, src: "/art.png", origin: "user_provided",
  usagePermission: { granted: true, ownerDeclaredRights: true, scope: "organizer_event", recordedAt: "2026-01-01", generativeRefAllowed: false },
  lowPrintRes: false, status: "active", createdAt: "2026-01-01",
};
const overlay = { assetId: asset.id, assetVersion: 1, assetHash: asset.assetHash, role: "artwork", xPct: 50, yPct: 50, scalePct: 100, crop: { mode: "contain", x: 50, y: 50, zoom: 100 } };

test("round trips legacy, Unicode, typography and artwork designs into usable stubs", () => {
  const base = defaultDesign();
  for (const design of [base, { ...base, organizer: "Zoë 李", title: "Música 🎟️" }, {
    ...base, locks: { logo: true, title: false, typographyFields: ["title"] },
    typography: { catalogVersion: "2026-10-12.1", fields: { title: { familyId: "oswald", sizePt: 16 } }, defaults: { subtitle: { familyId: "fraunces" } }, lockedFields: ["subtitle"] },
    ownAssets: [asset], assetOverlay: overlay,
  }, ...["classic", "letterpress", "risograph", "minimal", "researched"].map((edition) => ({ ...base, edition, allowed: [edition, edition] }))]) {
    const decoded = decodeDesign(encodeDesign(design));
    assert.deepEqual(decoded, design);
    const stub = designStub(decoded, { name: "Tomás", seat: "A1" });
    assert.equal(stub.setId, design.setId);
    assert.equal(stub.versions[0].edition, design.edition);
    assert.equal(stub.personal.friends[0].name, "Tomás");
    if (design.assetOverlay) assert.equal(stub.versions[0].art.assetId, asset.id);
  }
});

test("rejects malformed or incomplete designs", () => {
  assert.equal(decodeDesign(), null);
  assert.equal(decodeDesign("%%%"), null);
  assert.equal(decodeDesign(Buffer.from("{").toString("base64url")), null);
  const base = defaultDesign();
  for (const changes of [null, [], { v: 2 }, { setId: null }, { organizer: 4 }, { title: null }, { edition: "unknown" }, { allowed: [] }, { allowed: ["classic", "unknown"] }, { allowed: ["classic", "minimal", "researched"] }, { locks: undefined }, { locks: [] }, { locks: { logo: true } }, { locks: { logo: 1, title: true } }]) {
    assert.equal(decodeDesign(token(changes === null || Array.isArray(changes) ? changes : { ...base, ...changes })), null, JSON.stringify(changes));
  }
});

test("rejects invalid nested typography and artwork collections", () => {
  const base = defaultDesign();
  const typo = { catalogVersion: "1", fields: {} };
  for (const changes of [
    { locks: { ...base.locks, typographyFields: "title" } }, { locks: { ...base.locks, typographyFields: ["unknown"] } },
    { typography: [] }, { typography: { ...typo, fields: [] } }, { typography: { ...typo, fields: { title: null } } },
    { typography: { ...typo, fields: { title: { sizePt: "12" } } } }, { typography: { ...typo, fields: { unknown: {} } } },
    { typography: { ...typo, defaults: [] } }, { typography: { ...typo, lockedFields: ["bad"] } },
    { ownAssets: {} }, { ownAssets: [null] }, { ownAssets: [{ ...asset, usagePermission: [] }] }, { ownAssets: [{ ...asset, mime: "image/svg+xml" }] },
    { assetOverlay: [] }, { assetOverlay: { ...overlay, crop: null } }, { assetOverlay: { ...overlay, crop: { ...overlay.crop, mode: "bad" } } },
  ]) assert.equal(decodeDesign(token({ ...base, ...changes })), null, JSON.stringify(changes));
});
