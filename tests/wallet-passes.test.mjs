import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { createHash, createVerify, generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { loadServerModule } from "./lib/load-server.mjs";

const walletPass = await loadServerModule("src/server/wallet-pass.ts");
const signingKeys = await loadServerModule("src/server/signing-keys.ts");
const sqliteMod = await loadServerModule("src/server/sqlite.ts");
const approvalMod = await loadServerModule("src/server/approval.ts");
const walletSvc = await loadServerModule("src/server/wallet.ts");
const { readStub } = await loadServerModule("src/server/validate.ts");
const cryptoMod = await loadServerModule("src/server/crypto.ts");
const { sanitizePath } = await loadServerModule("src/customer/analytics/routes.ts");

function parseZipEntries(zipBuf) {
  // Find EOCD
  let eocd = -1;
  for (let i = zipBuf.length - 22; i >= 0; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.notEqual(eocd, -1, "EOCD signature must exist");
  const totalEntries = zipBuf.readUInt16LE(eocd + 10);
  let cdOffset = zipBuf.readUInt32LE(eocd + 16);
  const files = new Map();

  for (let i = 0; i < totalEntries; i++) {
    assert.equal(zipBuf.readUInt32LE(cdOffset), 0x02014b50);
    const method = zipBuf.readUInt16LE(cdOffset + 10);
    const compSize = zipBuf.readUInt32LE(cdOffset + 20);
    const uncompSize = zipBuf.readUInt32LE(cdOffset + 24);
    const nameLen = zipBuf.readUInt16LE(cdOffset + 28);
    const extraLen = zipBuf.readUInt16LE(cdOffset + 30);
    const commentLen = zipBuf.readUInt16LE(cdOffset + 32);
    const localOffset = zipBuf.readUInt32LE(cdOffset + 42);
    const name = zipBuf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
    cdOffset += 46 + nameLen + extraLen + commentLen;

    assert.equal(zipBuf.readUInt32LE(localOffset), 0x04034b50);
    const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = zipBuf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    assert.equal(data.length, uncompSize);
    files.set(name, data);
  }
  return files;
}

function makeTestAppleCertChain(dir) {
  // Generate CA (acting as WWDR) and leaf pass signing cert + key
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", join(dir, "ca.key"), "-out", join(dir, "ca.pem"),
    "-days", "1", "-subj", "/CN=Test WWDR CA",
  ], { stdio: "pipe" });
  execFileSync("openssl", [
    "req", "-newkey", "rsa:2048", "-nodes",
    "-keyout", join(dir, "pass.key"), "-out", join(dir, "pass.csr"),
    "-subj", "/CN=pass.com.getticketstub.test/OU=TEAM123456",
  ], { stdio: "pipe" });
  execFileSync("openssl", [
    "x509", "-req", "-in", join(dir, "pass.csr"),
    "-CA", join(dir, "ca.pem"), "-CAkey", join(dir, "ca.key"), "-CAcreateserial",
    "-out", join(dir, "pass.pem"), "-days", "1",
  ], { stdio: "pipe" });

  return {
    passTypeId: "pass.com.getticketstub.test",
    teamId: "TEAM123456",
    passCertPem: readFileSync(join(dir, "pass.pem"), "utf8"),
    passKeyPem: readFileSync(join(dir, "pass.key"), "utf8"),
    wwdrCertPem: readFileSync(join(dir, "ca.pem"), "utf8"),
  };
}

function sampleStub(overrides = {}) {
  return {
    id: "stub_test_128",
    createdAt: "2026-10-10T10:00:00.000Z",
    updatedAt: 1791626400000,
    currentVersionId: "v1",
    versions: [
      {
        id: "v1",
        edition: "letterpress",
        createdAt: "2026-10-10T10:00:00.000Z",
        art: { kind: "procedural", seed: 42, provenance: "simulated" },
      },
    ],
    event: {
      type: "concert",
      title: "The Pale Hours — Final Tour Night at Brixton Academy with Special Guests & Extended Encore",
      subtitle: "UK Autumn Run",
      venue: "O2 Academy Brixton",
      city: "London",
      dateISO: "2021-09-14",
      seat: "Stalls Row G · 18",
      facts: [],
      assets: [],
    },
    personal: {
      titleFont: 0,
      titleColor: "#1B3A4B",
      foilTitle: false,
      hiddenFields: [],
      friends: [],
      guestName: "Alex Rivera",
    },
    material: "digital",
    finish: "matte",
    torn: true,
    wallAngle: 1,
    photos: [],
    ...overrides,
  };
}

async function withEnv(vars, fn) {
  const keys = Object.keys(vars);
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) {
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

describe("wallet-pass pure builders (#128)", () => {
  test("maps historical dates as display content without expiry, labels missing facts, and isolates private art", () => {
    const privateStub = sampleStub({
      versions: [
        {
          id: "v1",
          edition: "classic",
          createdAt: "2026-10-10T10:00:00.000Z",
          art: { kind: "image", src: "/api/files/" + "a".repeat(64) + ".png", seed: 1, provenance: "live" },
        },
      ],
      event: {
        type: "concert",
        title: "Missing Venue Show",
        dateISO: "2019-05-03",
        facts: [],
        assets: [{ id: "a1", label: "Private", sourceUrl: "/api/files/" + "a".repeat(64) + ".png", status: "unknown" }],
      },
    });
    const model = walletPass.buildKeepsakePassModel(privateStub);
    assert.equal(model.venueDisplay, "Venue not listed");
    assert.equal(model.dateDisplay, "3 May 2019");
    assert.equal(model.publicArtworkUrl, undefined, "private /api/files art never leaks to public pass payload");
    assert.equal(model.memoryUrl, undefined, "memory QR is omitted unless explicitly opted in");
    assert.equal(model.disclaimer, "Commemorative keepsake — not valid for admission.");

    const clearedStub = sampleStub({
      versions: [
        {
          id: "v1",
          edition: "classic",
          createdAt: "2026-10-10T10:00:00.000Z",
          art: { kind: "image", src: "https://cdn.example.com/art.png", seed: 1, provenance: "live" },
        },
      ],
      event: {
        type: "concert",
        title: "Cleared Art Show",
        dateISO: "2020-02-02",
        facts: [],
        assets: [{ id: "a1", label: "Poster", sourceUrl: "https://cdn.example.com/art.png", status: "allowed" }],
      },
    });
    const clearedModel = walletPass.buildKeepsakePassModel(clearedStub, { memoryUrl: "https://getticketstub.com/s/opaqueTok" });
    assert.equal(clearedModel.publicArtworkUrl, "https://cdn.example.com/art.png");
    assert.equal(clearedModel.memoryUrl, "https://getticketstub.com/s/opaqueTok");
  });

  test("builds a valid Apple .pkpass archive with SHA-1 manifest and OpenSSL-verified detached PKCS#7 signature", () => {
    const dir = mkdtempSync(join(tmpdir(), "pkpass-test-"));
    try {
      const creds = makeTestAppleCertChain(dir);
      const model = walletPass.buildKeepsakePassModel(sampleStub(), { memoryUrl: "https://getticketstub.com/s/memTok123" });
      const pkpass = walletPass.buildApplePkpass(model, creds, { serialNumber: "ts_serial_001" });

      const entries = parseZipEntries(pkpass);
      for (const reqFile of ["pass.json", "manifest.json", "signature", "icon.png", "icon@2x.png", "logo.png"]) {
        assert.ok(entries.has(reqFile), `missing ${reqFile}`);
      }

      const passJson = JSON.parse(entries.get("pass.json").toString("utf8"));
      assert.equal(passJson.formatVersion, 1);
      assert.equal(passJson.passTypeIdentifier, creds.passTypeId);
      assert.equal(passJson.teamIdentifier, creds.teamId);
      assert.equal(passJson.serialNumber, "ts_serial_001");
      assert.equal(passJson.expirationDate, undefined, "historical dates must not set expirationDate");
      assert.equal(passJson.voided, undefined);
      assert.equal(passJson.barcodes[0].message, "https://getticketstub.com/s/memTok123");
      assert.equal(passJson.barcodes[0].format, "PKBarcodeFormatQR");
      assert.ok(passJson.generic.backFields.some((f) => f.value === walletPass.KEEPSAKE_DISCLAIMER));
      assert.ok(passJson.generic.backFields.some((f) => f.key === "full_title" && f.value.includes("Extended Encore")));

      const manifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
      for (const [name, digest] of Object.entries(manifest)) {
        const actual = createHash("sha1").update(entries.get(name)).digest("hex");
        assert.equal(actual, digest, `SHA-1 mismatch for ${name}`);
      }

      writeFileSync(join(dir, "manifest.json"), entries.get("manifest.json"));
      writeFileSync(join(dir, "signature"), entries.get("signature"));
      execFileSync("openssl", [
        "cms", "-verify", "-binary", "-inform", "DER",
        "-in", join(dir, "signature"),
        "-content", join(dir, "manifest.json"),
        "-CAfile", join(dir, "ca.pem"),
        "-purpose", "any",
        "-out", join(dir, "verified.out"),
      ], { stdio: "pipe" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("builds a verifiable RS256 Google Wallet JWT save URL with GenericClass + GenericObject", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const model = walletPass.buildKeepsakePassModel(sampleStub());
    const built = walletPass.buildGoogleWalletSaveUrl(
      model,
      {
        issuerId: "3388000000012345",
        serviceAccountEmail: "wallet@ticketstub.iam.gserviceaccount.com",
        privateKeyPem: privateKey,
        classSuffix: "keepsake_v1",
      },
      { objectSuffix: "obj_123", origin: "https://getticketstub.com", nowMs: 1791626400000 },
    );

    assert.ok(built.saveUrl.startsWith("https://pay.google.com/gp/v/save/"));
    const parts = built.jwt.split(".");
    assert.equal(parts.length, 3);
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${parts[0]}.${parts[1]}`);
    assert.equal(verifier.verify(publicKey, parts[2], "base64url"), true);

    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    assert.equal(claims.iss, "wallet@ticketstub.iam.gserviceaccount.com");
    assert.equal(claims.aud, "google");
    assert.equal(claims.typ, "savetowallet");
    assert.deepEqual(claims.origins, ["https://getticketstub.com"]);
    const obj = claims.payload.genericObjects[0];
    assert.equal(obj.id, "3388000000012345.obj_123");
    assert.equal(obj.classId, "3388000000012345.keepsake_v1");
    assert.equal(obj.state, "ACTIVE");
    assert.equal(obj.barcode, undefined);
    assert.equal(obj.heroImage, undefined);
    assert.ok(obj.textModulesData.some((m) => m.body === walletPass.KEEPSAKE_DISCLAIMER));
  });
});

describe("wallet credential gates (#128)", () => {
  test("fails closed when unconfigured and restricts Google demo mode to invited testers", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    await withEnv({
      APPLE_PASS_TYPE_ID: undefined,
      APPLE_TEAM_ID: undefined,
      APPLE_PASS_CERT_PEM: undefined,
      APPLE_PASS_KEY_PEM: undefined,
      APPLE_WWDR_CERT_PEM: undefined,
      GOOGLE_WALLET_ISSUER_ID: undefined,
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: undefined,
      GOOGLE_WALLET_PRIVATE_KEY: undefined,
      TICKETSTUB_WALLET_PUBLIC: undefined,
    }, async () => {
      assert.equal(signingKeys.appleWalletStatus().capability, "unconfigured");
      assert.equal(signingKeys.googleWalletStatus("a@example.com").capability, "unconfigured");
      assert.throws(() => signingKeys.requireAppleWalletConfig(), (e) => e.status === 503 && e.code === "wallet_unconfigured");
      assert.throws(() => signingKeys.requireGoogleWalletConfig("a@example.com"), (e) => e.status === 503 && e.code === "wallet_unconfigured");
    });

    await withEnv({
      TICKETSTUB_RUNTIME_MODE: "live",
      TICKETSTUB_WALLET_PUBLIC: "0",
      GOOGLE_WALLET_MODE: "demo",
      GOOGLE_WALLET_DEMO_EMAILS: "tester@example.com",
      GOOGLE_WALLET_ISSUER_ID: "3388000000012345",
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: "wallet@ticketstub.iam.gserviceaccount.com",
      GOOGLE_WALLET_PRIVATE_KEY: privateKey,
    }, async () => {
      assert.equal(signingKeys.googleWalletStatus("tester@example.com").capability, "demo");
      assert.equal(signingKeys.googleWalletStatus("other@example.com").capability, "demo_restricted");
      assert.equal(signingKeys.requireGoogleWalletConfig("TESTER@example.com").mode, "demo");
      assert.throws(
        () => signingKeys.requireGoogleWalletConfig("other@example.com"),
        (e) => e.status === 403 && e.code === "wallet_demo_restricted" && !e.message.includes("PRIVATE KEY"),
      );
    });
  });
});

describe("wallet persistence, approval binding, reissue, revocation & phone handoff (#128)", () => {
  test("enforces ownership & approval, reuses serial/objectId on repeats, reissues after approved edits, and resolves opaque handoffs", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "wallet-db-"));
    const dbFile = join(dir, "test.sqlite");
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    try {
      await withEnv({
        TICKETSTUB_DB: dbFile,
        TICKETSTUB_FILES: join(dir, "files"),
        TICKETSTUB_RUNTIME_MODE: "live",
        TICKETSTUB_WALLET_PUBLIC: "0",
        APPROVAL_SIGNING_KEYS: JSON.stringify({
          v: 1,
          keys: [{
            kid: "k1",
            state: "active",
            activatedAt: "2026-01-01T00:00:00Z",
            key: Buffer.from("0123456789abcdefABCDEFGHIJKLMNOP").toString("base64url"),
          }],
        }),
        GOOGLE_WALLET_MODE: "demo",
        GOOGLE_WALLET_DEMO_EMAILS: "owner@example.com",
        GOOGLE_WALLET_ISSUER_ID: "3388000000012345",
        GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: "wallet@ticketstub.iam.gserviceaccount.com",
        GOOGLE_WALLET_PRIVATE_KEY: privateKey,
        APP_URL: "https://getticketstub.com",
      }, async () => {
        const db = sqliteMod.openDatabase(dbFile);
        const storage = new sqliteMod.SqliteStorage(db);
        const indexMod = await loadServerModule("src/server/index.ts");
        const ctxMod = await loadServerModule("src/server/context.ts");

        // Point storage singleton to our isolated temp DB for walletSvc / approvalMod
        const slot = globalThis.__ticketstubStorageV9;
        globalThis.__ticketstubStorageV9 = { storage, status: { state: "available" } };
        try {
          const owner = await storage.findOrCreateAccount("owner@example.com", 1000);
          const other = await storage.findOrCreateAccount("other@example.com", 1000);
          const stub = sampleStub();
          await storage.syncWall(owner.id, [stub], [], 1000);

          const ownerCtx = {
            schema: ctxMod.CONTEXT_SCHEMA,
            actor: { kind: "account", id: owner.id },
            tenant: { id: owner.id },
            project: { id: stub.id, kind: "stub" },
            role: "owner",
            capabilities: ctxMod.capabilitiesFor("account", "owner", { kind: "stub" }, false),
            membershipRevision: 1,
            revoked: false,
            environment: "preview",
            mode: "live",
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          };
          const otherCtx = {
            ...ownerCtx,
            actor: { kind: "account", id: other.id },
            tenant: { id: other.id },
            role: "none",
            capabilities: ctxMod.capabilitiesFor("account", "none", { kind: "stub" }, false),
          };
          const anonCtx = {
            ...ownerCtx,
            actor: { kind: "anonymous" },
            tenant: { id: "anonymous" },
            role: "none",
            capabilities: ctxMod.capabilitiesFor("anonymous", "none", { kind: "stub" }, false),
          };

          const req = new Request("https://getticketstub.com/api/wallet", { method: "POST" });

          // Unauthenticated & non-owner blocked
          await assert.rejects(
            () => walletSvc.issueWalletPass(anonCtx, req, { stubId: stub.id, provider: "google" }),
            (e) => e.status === 401 && e.code === "unauthorized",
          );
          await assert.rejects(
            () => walletSvc.issueWalletPass(otherCtx, req, { stubId: stub.id, provider: "google" }),
            (e) => e.status === 404 && e.code === "not_found",
          );

          // Unapproved stub blocked
          await assert.rejects(
            () => walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" }),
            (e) => e.status === 409 && e.code === "approval_required",
          );

          // Approve v1 then issue Google pass
          const { view: apr1 } = await approvalMod.issueApproval(ownerCtx, stub.id, "print.compose", "v1", "file");
          const first = await walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" });
          assert.equal(first.kind, "google");
          assert.equal(first.action, "created");
          assert.equal(first.pass.reissueCount, 0);

          // Repeat request reuses exact objectId without duplicate rows
          const second = await walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" });
          assert.equal(second.action, "reused");
          assert.equal(second.objectId, first.objectId);
          assert.equal(second.pass.serialNumber, first.pass.serialNumber);

          // A persisted Google pass issued before versioned bindings stays current on retry.
          const legacyHash = walletPass.legacyPassBindingHash(walletPass.buildKeepsakePassModel(stub), "google");
          db.prepare("UPDATE wallet_passes SET binding_hash = ? WHERE id = ?").run(legacyHash, first.pass.id);
          assert.equal((await walletSvc.getWalletOverview(ownerCtx, stub.id, req)).passes[0].needsReissue, false);
          const legacyRetry = await walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" });
          assert.equal(legacyRetry.action, "reused");
          assert.equal(legacyRetry.pass.reissueCount, 0);
          assert.equal(legacyRetry.pass.needsReissue, false);
          assert.ok((await storage.listWalletPasses(owner.id, stub.id))[0].bindingHash.startsWith("v2:"));
          assert.equal((await walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" })).action, "reused");

          // The storage transaction must reject a legacy match if any binding gate changed.
          const stored = (await storage.listWalletPasses(owner.id, stub.id))[0];
          for (const [name, change] of Object.entries({
            content: { legacyBindingHash: "different" },
            approval: { approvalId: "new-approval" },
            providerConfig: { passTypeId: "new-class" },
            revision: { revisionId: "v2" },
            qrChoice: { shareToken: "new-share" },
            revoked: {},
            apple: { provider: "apple" },
          })) {
            const original = { ...stored, id: `legacy-${name}`, stubId: `legacy-${name}`, bindingHash: legacyHash,
              provider: name === "apple" ? "apple" : "google" };
            await storage.upsertWalletPass(original, 2000);
            if (name === "revoked") await storage.revokeWalletPass(owner.id, original.stubId, "google", 2001);
            const result = await storage.upsertWalletPass({ ...original, bindingHash: stored.bindingHash,
              legacyBindingHash: legacyHash, ...change }, 2002);
            assert.equal(result.action, "reissued", name);
            assert.equal(result.row.reissueCount, 1, name);
          }

          // Edit stub to v2 -> old approval no longer matches currentVersionId -> fails closed until re-approved
          const artworkUrl = "https://cdn.example.com/art.png";
          const stubV2 = sampleStub({
            event: { ...stub.event, assets: [{ id: "a1", label: "Poster", sourceUrl: artworkUrl, status: "allowed" }] },
            updatedAt: stub.updatedAt + 1000,
            currentVersionId: "v2",
            versions: [
              ...stub.versions,
              { id: "v2", edition: "risograph", createdAt: "2026-10-11T10:00:00.000Z", art: { kind: "image", src: artworkUrl, seed: 99, provenance: "live" } },
            ],
          });
          await storage.syncWall(owner.id, [stubV2], [], stub.updatedAt + 1000);
          await assert.rejects(
            () => walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" }),
            (e) => e.status === 409 && e.code === "approval_required",
          );

          // Approve v2 -> reissues with SAME objectId/serialNumber and bumped reissueCount
          await approvalMod.issueApproval(ownerCtx, stub.id, "print.compose", "v2", "file");
          const third = await walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" });
          assert.equal(third.action, "reissued");
          assert.equal(third.objectId, first.objectId);
          assert.equal(third.pass.reissueCount, 1);
          assert.equal(third.pass.revisionId, "v2");
          assert.notEqual(apr1.approval.id, "");

          // Opaque phone handoff while Google pass is active
          const googleHandoff = await walletSvc.createPhoneHandoff(ownerCtx, stub.id, "google");
          const anyHandoff = await walletSvc.createPhoneHandoff(ownerCtx, stub.id, "any");
          const appleHandoff = await walletSvc.createPhoneHandoff(ownerCtx, stub.id, "apple");
          assert.ok(googleHandoff.path.startsWith("/wallet/h/"));
          assert.ok(!googleHandoff.path.includes(stub.id), "handoff URL must be opaque and not contain stubId");
          assert.equal(sanitizePath(googleHandoff.path).template, "/wallet/h/:token");

          const resolved = await walletSvc.resolvePhoneHandoff(googleHandoff.token);
          assert.equal(resolved.stub.id, stub.id);
          assert.equal(resolved.provider, "google");

          // Revocation invalidates active target/'any' handoffs, blocks future handoffs for revoked provider,
          // and keeps other non-revoked provider handoffs working.
          assert.equal(await walletSvc.revokeWalletPass(ownerCtx, stub.id, "google"), "revoked");
          assert.equal(await walletSvc.revokeWalletPass(ownerCtx, stub.id, "google"), "already");
          const overview = await walletSvc.getWalletOverview(ownerCtx, stub.id);
          assert.equal(overview.passes[0].status, "revoked");

          await assert.rejects(
            () => walletSvc.resolvePhoneHandoff(googleHandoff.token),
            (e) => e.status === 404 && e.code === "not_found",
          );
          await assert.rejects(
            () => walletSvc.resolvePhoneHandoff(anyHandoff.token),
            (e) => e.status === 404 && e.code === "not_found",
          );
          await assert.rejects(
            () => walletSvc.createPhoneHandoff(ownerCtx, stub.id, "google"),
            (e) => e.status === 409 && e.code === "wallet_revoked",
          );
          await assert.rejects(
            () => walletSvc.createPhoneHandoff(ownerCtx, stub.id, "any"),
            (e) => e.status === 409 && e.code === "wallet_revoked",
          );
          assert.equal((await walletSvc.resolvePhoneHandoff(appleHandoff.token)).provider, "apple");

          // Even an unrevoked handoff row in DB fails closed in resolvePhoneHandoff when the target pass is revoked.
          db.prepare("INSERT INTO wallet_handoffs (token_hash, tenant, stub_id, provider, kind, created_at, expires_at, revoked_at) VALUES (?, ?, ?, 'google', 'phone', 1, ?, NULL)")
            .run(cryptoMod.hashToken("strayGoogleTok123"), owner.id, stub.id, Date.now() + 60_000);
          await assert.rejects(
            () => walletSvc.resolvePhoneHandoff("strayGoogleTok123"),
            (e) => e.status === 404 && e.code === "not_found",
          );

          // Reissuing Google pass after revocation restores active handoffs for Google
          const fourth = await walletSvc.issueWalletPass(ownerCtx, req, { stubId: stub.id, provider: "google" });
          assert.equal(fourth.pass.status, "active");
          const reissuedHandoff = await walletSvc.createPhoneHandoff(ownerCtx, stub.id, "google");
          assert.equal((await walletSvc.resolvePhoneHandoff(reissuedHandoff.token)).provider, "google");

          // Stopping and restarting sharing leaves the issued QR pointing at the deleted share.
          const qrInput = { stubId: stub.id, provider: "google", includeMemoryQr: true };
          await walletSvc.issueWalletPass(ownerCtx, req, qrInput);
          const [issued] = await storage.listWalletPasses(owner.id, stub.id);
          assert.ok(issued.shareToken);
          const replacement = "replacementToken";
          const changes = () => db.prepare("SELECT total_changes() AS n").get().n;
          async function checkQrReads(expected) {
            const before = changes();
            const overview = await walletSvc.getWalletOverview(ownerCtx, stub.id, req);
            const handoff = await walletSvc.resolvePhoneHandoff(reissuedHandoff.token, req);
            assert.equal(changes(), before);
            for (const result of [overview, handoff]) {
              assert.equal(result.passes[0].hasMemoryQr, true);
              assert.equal(result.passes[0].needsReissue, expected);
              const json = JSON.stringify(result);
              assert.ok(!json.includes(issued.shareToken) && !json.includes(replacement));
            }
          }
          await checkQrReads(false);
          const legacyQrModel = walletPass.buildKeepsakePassModel(stubV2, { memoryUrl: `https://getticketstub.com/s/${issued.shareToken}` });
          db.prepare("UPDATE wallet_passes SET binding_hash = ? WHERE id = ?")
            .run(walletPass.legacyPassBindingHash(legacyQrModel, "google"), issued.id);
          await checkQrReads(false);
          const legacyQrRetry = await walletSvc.issueWalletPass(ownerCtx, req, qrInput);
          assert.equal(legacyQrRetry.action, "reused");
          assert.equal(legacyQrRetry.pass.reissueCount, issued.reissueCount);
          await checkQrReads(false);
          assert.equal(await storage.revokeShare(owner.id, stub.id), true);
          await checkQrReads(true);
          assert.equal(await storage.upsertShare(owner.id, stubV2, replacement, Date.now()), replacement);
          await checkQrReads(true);
          assert.equal((await walletSvc.issueWalletPass(ownerCtx, req, qrInput)).action, "reissued");
          await checkQrReads(false);

          // Changing printed content changes the binding once, even on the same version.
          async function checkContentEdit(edited) {
            await storage.syncWall(owner.id, [edited], [], edited.updatedAt);
            await checkQrReads(true);
            await approvalMod.issueApproval(ownerCtx, stub.id, "print.compose", "v2", "file");
            const reissue = await walletSvc.issueWalletPass(ownerCtx, req, qrInput);
            assert.equal(reissue.action, "reissued");
            assert.equal(reissue.pass.needsReissue, false);
            await checkQrReads(false);
            const retry = await walletSvc.issueWalletPass(ownerCtx, req, qrInput);
            assert.equal(retry.action, "reused");
            assert.equal(retry.pass.needsReissue, false);
            await checkQrReads(false);
          }
          const unnamed = {
            ...stubV2,
            updatedAt: stubV2.updatedAt + 1000,
            personal: { ...stubV2.personal, guestName: null },
          };
          await checkContentEdit(unnamed);
          let edited = unnamed;
          for (const field of ["subtitle", "seat", "city", "venue", "dateISO"]) {
            edited = {
              ...edited,
              updatedAt: edited.updatedAt + 1000,
              event: { ...edited.event, [field]: null },
            };
            await checkContentEdit(edited);
          }

          edited = {
            ...edited,
            updatedAt: edited.updatedAt + 1000,
            versions: edited.versions.map((version) => version.id === edited.currentVersionId
              ? { ...version, art: { ...version.art, src: null } }
              : version),
          };
          await checkContentEdit(edited);

          // Force a real reissue even when the cleared field does not affect Google.
          let updatedAt = edited.updatedAt;
          for (const [field, patch] of Object.entries({
            titleColor: { personal: { ...edited.personal, titleColor: null } },
            edition: { versions: edited.versions.map((version) => version.id === edited.currentVersionId
              ? { ...version, edition: null } : version) },
            facts: { event: { ...edited.event, facts: null } },
            clientEntityKey: { event: { ...edited.event, facts: [
              { id: "venue", label: "Venue", value: "Old Hall", clientEntityKey: null },
            ] } },
          })) {
            updatedAt += 1000;
            await checkContentEdit({
              ...edited,
              ...patch,
              updatedAt,
              event: { ...(patch.event ?? edited.event), title: `Cleared ${field}` },
            });
          }

          for (const [label, value] of [["omitted", {}], ["null", { value: null }]]) {
            updatedAt += 1000;
            await checkContentEdit({
              ...edited,
              updatedAt,
              event: {
                ...edited.event,
                title: `Cleared fact value ${label}`,
                venue: "Valid venue",
                facts: [{ id: "venue", label: "Venue", kept: false, ...value }],
              },
            });
          }

          // Only the selected design contributes artwork to the issued pass.
          await checkContentEdit({
            ...stubV2,
            updatedAt: updatedAt + 1000,
            event: { ...stubV2.event, title: "Updated poster" },
            versions: stubV2.versions.map((version) => version.id === "v1"
              ? { ...version, art: { ...version.art, src: 42 } }
              : version),
          });

          // Replacing the poster with procedural art removes the URL and skips asset lookup.
          await checkContentEdit({
            ...stubV2,
            updatedAt: updatedAt + 2000,
            event: { ...stubV2.event, title: "Updated poster", assets: [null] },
            versions: stubV2.versions.map((version) => version.id === "v2"
              ? { ...version, art: stub.versions[0].art }
              : version),
          });

          updatedAt += 2000;
          for (const [title, patch, eventPatch] of [
            ["Malformed asset after the allowed poster", {}, { assets: [...stubV2.event.assets, null] }],
            ["Numeric attendance fact", {}, { facts: [{ id: "attendance", label: "Attendance", value: 120, kept: false }] }],
            ["Hidden numeric seat", { personal: { ...stubV2.personal, hiddenFields: ["seat"] } }, { seat: 42 }],
            ["Unused design with numeric ID", { versions: [{ ...stubV2.versions[0], id: 42 }, stubV2.versions[1]] }, {}],
          ]) {
            updatedAt += 1000;
            await t.test(title, async () => {
              const edited = readStub({
                ...stubV2,
                ...patch,
                updatedAt,
                event: { ...stubV2.event, ...eventPatch, title },
              }, Date.now());
              await checkContentEdit(edited);
            });
          }

          // Expired & malformed handoff tokens fail cleanly
          db.prepare("UPDATE wallet_handoffs SET expires_at = ?").run(Date.now() - 1000);
          await assert.rejects(
            () => walletSvc.resolvePhoneHandoff(appleHandoff.token),
            (e) => e.status === 410 && e.code === "expired",
          );
          await assert.rejects(
            () => walletSvc.resolvePhoneHandoff("bad!"),
            (e) => e.status === 404 && e.code === "not_found",
          );
          void indexMod;
        } finally {
          globalThis.__ticketstubStorageV9 = slot;
          db.close();
        }
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
