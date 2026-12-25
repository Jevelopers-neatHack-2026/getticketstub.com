import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { loadServerModule } from "./lib/load-server.mjs";

const {
  ASSET_POLICY,
  OWN_ASSET_AUDIENCE,
  applyOwnAsset,
  inspectAssetBytesHeader,
  removeOwnAsset,
  replaceOwnAsset,
  revokeOwnAsset,
  updateOwnAssetPlacement,
  validateBatchOwnAssets,
  validateOwnAssetCandidate,
  validateOwnAssetsForOutput,
} = await loadServerModule("src/customer/studio/assets/assets.ts");
const { bindStub } = await loadServerModule("src/server/approval-token.ts");
const { ownAssetSummary } = await loadServerModule("src/customer/studio/approval/printed.ts");
const { defaultDesign, designStub } = await loadServerModule("src/customer/pages/organizer.ts");

function makePngBytes(width = 800, height = 800, colorType = 6) {
  // Minimal PNG signature + IHDR + minimal IDAT + IEND sufficient for header/magic-byte verification
  const buf = Buffer.alloc(8 + 25 + 12 + 12);
  // Signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR chunk (length 13)
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = colorType; // 6 = RGBA (alpha transparency)
  buf[26] = 0;
  buf[27] = 0;
  buf[28] = 0;
  buf.writeUInt32BE(0, 29); // CRC placeholder
  // empty IDAT chunk
  buf.writeUInt32BE(0, 33);
  buf.write("IDAT", 37, "ascii");
  buf.writeUInt32BE(0, 41);
  // IEND chunk
  buf.writeUInt32BE(0, 45);
  buf.write("IEND", 49, "ascii");
  buf.writeUInt32BE(0, 53);
  return buf;
}

function makeStub() {
  return {
    id: "stub-asset-1",
    createdAt: "2026-10-12T00:00:00.000Z",
    event: {
      type: "concert",
      title: "Midnight Show",
      venue: "Harbour Hall",
      dateISO: "2026-10-12",
      facts: [],
    },
    versions: [
      {
        id: "v-1",
        edition: "researched",
        art: { kind: "procedural", seed: 11, provenance: "simulated" },
        createdAt: "2026-10-12T00:00:00.000Z",
      },
    ],
    currentVersionId: "v-1",
    personal: {
      titleFont: 0,
      titleColor: "",
      foilTitle: true,
      hiddenFields: [],
      friends: [],
    },
    material: "print",
    finish: "foil",
    torn: false,
    wallAngle: 0,
    photos: [],
  };
}

test("supported formats, transparency, dimension limits, unsafe SVG rejection, and print DPI warnings", () => {
  assert.equal(OWN_ASSET_AUDIENCE.organizer, "required");
  assert.equal(OWN_ASSET_AUDIENCE.individual, "enabled");

  const validPng = makePngBytes(900, 900, 6);
  const header = inspectAssetBytesHeader(validPng);
  assert.deepEqual(header, { mime: "image/png", width: 900, height: 900, hasTransparency: true });
  const okRes = validateOwnAssetCandidate({ bytes: validPng, declaredMime: "image/png", targetWidthIn: 2 });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.lowPrintRes, false);

  // Low resolution warning below 150 DPI / 600 px
  const smallPng = makePngBytes(120, 120, 6);
  const lowRes = validateOwnAssetCandidate({ bytes: smallPng, declaredMime: "image/png", targetWidthIn: 2 });
  assert.equal(lowRes.ok, true);
  assert.equal(lowRes.lowPrintRes, true);

  // Tiny (<64px) and oversized (>4096px) rejected
  assert.equal(validateOwnAssetCandidate({ bytes: makePngBytes(32, 32), declaredMime: "image/png" }).code, "bad_dimensions");
  assert.equal(validateOwnAssetCandidate({ bytes: makePngBytes(5000, 1000), declaredMime: "image/png" }).code, "bad_dimensions");

  // SVG / script payload rejected
  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(validateOwnAssetCandidate({ bytes: svgBytes, declaredMime: "image/svg+xml" }).code, "unsupported_format");
  assert.equal(validateOwnAssetCandidate({ bytes: svgBytes, declaredMime: "image/png" }).code, "malformed");

  // Size limit (>6 MB) rejected
  const oversized = Buffer.alloc(ASSET_POLICY.maxBytes + 1);
  assert.equal(validateOwnAssetCandidate({ bytes: oversized, declaredMime: "image/png" }).code, "too_large");
});

test("apply, crop/scale, replace, revoke, batch reuse, and approval invalidation", () => {
  const base = makeStub();
  const assetV1 = {
    id: "ast_logo1",
    version: 1,
    assetHash: "a".repeat(64),
    name: "club-crest.png",
    mime: "image/png",
    width: 900,
    height: 900,
    bytes: 5000,
    hasTransparency: true,
    src: "/api/files/" + "a".repeat(64) + ".png",
    origin: "user_provided",
    usagePermission: {
      granted: true,
      ownerDeclaredRights: true,
      scope: "organizer_event",
      recordedAt: "2026-10-12T00:00:00.000Z",
      generativeRefAllowed: false,
    },
    lowPrintRes: false,
    status: "active",
    createdAt: "2026-10-12T00:00:00.000Z",
  };

  let withOverlay = applyOwnAsset(base, assetV1, "overlay", { xPct: 80, yPct: 20, scalePct: 30, crop: { mode: "contain", x: 50, y: 50, zoom: 120 } });
  withOverlay = updateOwnAssetPlacement(withOverlay, { scalePct: 999 }); // clamped to 200
  assert.equal(withOverlay.personal.assetOverlay.scalePct, 200);
  assert.equal(validateOwnAssetsForOutput(withOverlay).ok, true);
  assert.equal(ownAssetSummary(withOverlay)?.hashPrefix, "aaaaaaaa");

  // Artwork role preserves image without AI generation
  const withArtwork = applyOwnAsset(base, assetV1, "artwork");
  assert.equal(withArtwork.versions[withArtwork.versions.length - 1].art.provenance, "customer");
  assert.equal(withArtwork.versions[withArtwork.versions.length - 1].art.vibe, "own-asset");

  // Approval binding changes on asset replacement & placement changes
  const b1 = bindStub(withOverlay, "classic", { hash: "1".repeat(64), source: "ref" });
  const replaced = replaceOwnAsset(withOverlay, "ast_logo1", {
    ...assetV1,
    assetHash: "b".repeat(64),
    name: "club-crest-v2.png",
    src: "/api/files/" + "b".repeat(64) + ".png",
  });
  assert.equal(replaced.ownAssets[0].version, 2);
  const b2 = bindStub(replaced, "classic", { hash: "1".repeat(64), source: "ref" });
  assert.notEqual(b1.compositionHash, b2.compositionHash);

  // Revoked or removed referenced asset blocks output
  const revoked = revokeOwnAsset(replaced, "ast_logo1");
  const revokedOut = validateOwnAssetsForOutput(revoked);
  assert.equal(revokedOut.ok, false);
  assert.equal(revokedOut.blocked[0].code, "asset_revoked");

  const removedWithRef = removeOwnAsset(replaced, "ast_logo1", { keepPlacementBlocked: true });
  assert.equal(validateOwnAssetsForOutput(removedWithRef).blocked[0].code, "asset_removed");

  // Organizer batch propagation preserves personalized guest names & seats
  const design = {
    ...defaultDesign(),
    organizer: "Harbour Club",
    ownAssets: [assetV1],
    assetOverlay: withOverlay.personal.assetOverlay,
  };
  const guestStubs = [
    designStub(design, { id: "g-1", seat: "Seat A1", name: "Priya" }),
    designStub(design, { id: "g-2", seat: "Seat A2", name: "Tomás" }),
  ];
  assert.equal(guestStubs[0].ownAssets[0].version, 1);
  assert.equal(guestStubs[1].event.seat, "Seat A2");
  assert.equal(validateBatchOwnAssets(guestStubs).ok, true);
});

// Server isolation, upload validation, replacement, revocation, and file download gates
const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "ticketstub-own-assets-"));
for (const name of Object.keys(process.env)) {
  if (/^(?:CONTEXT_|TICKETSTUB_|ADMIN_EMAILS|OPENAI_|ANTHROPIC_|OPENROUTER_|GEMINI_|GOOGLE_AI_|BRAVE_)/.test(name)) {
    delete process.env[name];
  }
}
Object.assign(process.env, {
  NODE_ENV: "test",
  APP_URL: "https://example.test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "own-assets-test-key-at-least-thirty-two-characters",
});

const { getStorage } = await loadServerModule("src/server/index.ts");
const { hashToken } = await loadServerModule("src/server/crypto.ts");
const assetsRoute = await loadServerModule("src/app/api/assets/route.ts");
const assetByIdRoute = await loadServerModule("src/app/api/assets/[id]/route.ts");
const fileByNameRoute = await loadServerModule("src/app/api/files/[name]/route.ts");
const storage = getStorage();

after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) {
    if (!(name in savedEnv)) delete process.env[name];
  }
  Object.assign(process.env, savedEnv);
});

async function makeAccount(label) {
  const email = `${label}-${randomUUID().slice(0, 8)}@example.test`;
  const now = Date.now();
  const acct = await storage.findOrCreateAccount(email, now);
  const cookie = `cookie-${randomUUID()}`;
  await storage.createSession(hashToken(cookie), acct.id, now, now + 3_600_000);
  return { acct, email, cookieHeader: `ts_session=${cookie}` };
}

test("server routes enforce format validation, owner isolation, versioning, and revocation on file downloads", async () => {
  const ownerA = await makeAccount("org-a");
  const ownerB = await makeAccount("org-b");
  const pngBytes = makePngBytes(800, 800, 6);
  const dataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;

  // Anonymous list and organizer upload are rejected (401)
  const anonList = await assetsRoute.GET(new Request("https://example.test/api/assets"));
  assert.equal(anonList.status, 401);
  const anonOrgUpload = await assetsRoute.POST(
    new Request("https://example.test/api/assets", {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ dataUrl, name: "crest.png", scope: "organizer_event", ownerDeclaredRights: true }),
    }),
  );
  assert.equal(anonOrgUpload.status, 401);

  // Guest personal upload mints isolated device cookie cleanly
  const guestUpload = await assetsRoute.POST(
    new Request("https://example.test/api/assets", {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ dataUrl, name: "personal.png", scope: "personal_stub", ownerDeclaredRights: true }),
    }),
  );
  assert.equal(guestUpload.status, 201);
  assert.ok(guestUpload.headers.get("set-cookie")?.includes("ts_device="));

  // Unsafe SVG rejected by server
  const badSvg = await assetsRoute.POST(
    new Request("https://example.test/api/assets", {
      method: "POST",
      headers: { origin: "https://example.test", cookie: ownerA.cookieHeader, "content-type": "application/json" },
      body: JSON.stringify({
        dataUrl: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
        name: "bad.svg",
        scope: "organizer_event",
        ownerDeclaredRights: true,
      }),
    }),
  );
  assert.equal(badSvg.status, 400);

  // Owner A uploads valid PNG asset
  const createRes = await assetsRoute.POST(
    new Request("https://example.test/api/assets", {
      method: "POST",
      headers: { origin: "https://example.test", cookie: ownerA.cookieHeader, "content-type": "application/json" },
      body: JSON.stringify({
        dataUrl,
        name: "crest.png",
        declaredMime: "image/png",
        scope: "organizer_event",
        ownerDeclaredRights: true,
      }),
    }),
  );
  assert.equal(createRes.status, 201);
  const { asset: a1 } = await createRes.json();
  assert.equal(a1.version, 1);
  assert.equal(a1.hasTransparency, true);
  assert.equal(a1.usagePermission.generativeRefAllowed, false);

  const fileName = a1.src.replace("/api/files/", "");

  // Owner A can list & download their own file; Owner B cannot see list, item, delete, or download bytes
  const listA = await (await assetsRoute.GET(new Request("https://example.test/api/assets", { headers: { cookie: ownerA.cookieHeader } }))).json();
  assert.equal(listA.assets.length, 1);

  const listB = await (await assetsRoute.GET(new Request("https://example.test/api/assets", { headers: { cookie: ownerB.cookieHeader } }))).json();
  assert.equal(listB.assets.length, 0);

  const readItemB = await assetByIdRoute.GET(
    new Request(`https://example.test/api/assets/${a1.id}`, { headers: { cookie: ownerB.cookieHeader } }),
    { params: Promise.resolve({ id: a1.id }) },
  );
  assert.equal(readItemB.status, 404);

  const delItemB = await assetByIdRoute.DELETE(
    new Request(`https://example.test/api/assets/${a1.id}`, {
      method: "DELETE",
      headers: { origin: "https://example.test", cookie: ownerB.cookieHeader },
    }),
    { params: Promise.resolve({ id: a1.id }) },
  );
  assert.equal(delItemB.status, 404);

  const fileA = await fileByNameRoute.GET(
    new Request(`https://example.test/api/files/${fileName}`, { headers: { cookie: ownerA.cookieHeader } }),
    { params: Promise.resolve({ name: fileName }) },
  );
  assert.equal(fileA.status, 200);

  const fileB = await fileByNameRoute.GET(
    new Request(`https://example.test/api/files/${fileName}`, { headers: { cookie: ownerB.cookieHeader } }),
    { params: Promise.resolve({ name: fileName }) },
  );
  assert.equal(fileB.status, 404);

  // Replace updates version cleanly to v2
  const pngV2 = makePngBytes(1200, 1200, 6);
  const replaceRes = await assetsRoute.POST(
    new Request("https://example.test/api/assets", {
      method: "POST",
      headers: { origin: "https://example.test", cookie: ownerA.cookieHeader, "content-type": "application/json" },
      body: JSON.stringify({
        dataUrl: `data:image/png;base64,${pngV2.toString("base64")}`,
        name: "crest-v2.png",
        scope: "organizer_event",
        ownerDeclaredRights: true,
        replaceAssetId: a1.id,
      }),
    }),
  );
  assert.equal(replaceRes.status, 200);
  const { asset: a2 } = await replaceRes.json();
  assert.equal(a2.version, 2);

  // Revoke removes active file access even for owner A
  const revokeRes = await assetByIdRoute.DELETE(
    new Request(`https://example.test/api/assets/${a1.id}?mode=revoked`, {
      method: "DELETE",
      headers: { origin: "https://example.test", cookie: ownerA.cookieHeader },
    }),
    { params: Promise.resolve({ id: a1.id }) },
  );
  assert.equal(revokeRes.status, 200);
  const fileV2AfterRevoke = await fileByNameRoute.GET(
    new Request(`https://example.test/api/files/${a2.src.replace("/api/files/", "")}`, { headers: { cookie: ownerA.cookieHeader } }),
    { params: Promise.resolve({ name: a2.src.replace("/api/files/", "") }) },
  );
  assert.equal(fileV2AfterRevoke.status, 404);
});
