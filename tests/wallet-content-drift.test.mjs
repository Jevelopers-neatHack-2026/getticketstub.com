import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadServerModule } from "./lib/load-server.mjs";

const wallet = await loadServerModule("src/server/wallet.ts");
const { buildKeepsakePassModel, passBindingHash } = await loadServerModule("src/server/wallet-pass.ts");

const req = new Request("http://localhost:3000/api/wallet");
const stub = {
  id: "stub1", currentVersionId: "v1", material: "digital", finish: "matte",
  versions: [{ id: "v1", edition: "classic", art: { kind: "procedural", seed: 1, provenance: "simulated" } }],
  event: { type: "concert", title: "Concert", venue: "Old Hall" },
  personal: { titleColor: "#123456", foilTitle: false, hiddenFields: [] },
};
const poster = { kind: "image", src: "https://example.com/poster.png" };
const ctx = { actor: { kind: "account", id: "owner" }, tenant: { id: "owner" }, role: "owner" };
const row = (shareToken = null, source = stub) => ({
  id: "pass1", tenant: "owner", stubId: stub.id, provider: "apple", passTypeId: "type", serialNumber: "serial",
  revisionId: "v1", bindingHash: passBindingHash(buildKeepsakePassModel(source, {
    memoryUrl: shareToken ? `http://localhost:3000/s/${shareToken}` : undefined,
  }), "apple"), approvalId: "private-approval", shareToken, status: "active", reissueCount: 0,
  createdAt: 1, updatedAt: 1, revokedAt: null,
});

test("overview and handoff detect same-version content drift without exposing or writing bindings", async () => {
  const saved = globalThis.__ticketstubStorageV9;
  const savedOrigin = process.env.APP_URL;
  delete process.env.APP_URL;
  let current = stub;
  let passes = [];
  let writes = 0;
  const storage = {
    getAccount: async () => null,
    getWallStub: async () => current,
    getShare: async (token) => token === "opaqueToken123" ? stub : null,
    listWalletPasses: async () => passes,
    listApprovals: async () => [],
    getWalletHandoff: async () => ({ status: "active", tenant: "owner", stub: current, provider: "any", expiresAt: Date.now() + 10000, passes }),
    upsertShare: async () => { writes++; throw new Error("unexpected share creation"); },
  };
  globalThis.__ticketstubStorageV9 = { storage, status: { state: "available" } };
  try {
    for (const token of [null, "opaqueToken123"]) {
      const issued = row(token);
      const fallbackColor = { ...stub, personal: { ...stub.personal, titleColor: "#17140F" } };
      passes = [issued];
      for (const [description, next, override, expected] of [
        ["unchanged", stub, {}, false],
        ["color changed", { ...stub, personal: { ...stub.personal, titleColor: "#FF8800" } }, {}, true],
        ...["venue", "city", "seat", "subtitle", "dateISO"].map((field) => [`invalid ${field}`, { ...stub, event: { ...stub.event, [field]: 42 } }, {}, true]),
        ...[["city", "city"], ["seat", "seat"], ["subtitle", "subtitle"], ["dateISO", "date"]].map(([field, id]) => {
          const hidden = { ...stub, personal: { ...stub.personal, hiddenFields: [id] } };
          return [`hidden invalid ${field}`, { ...hidden, event: { ...hidden.event, [field]: 42 } }, row(token, hidden), false];
        }),
        ["invalid seat hidden by its fact key", {
          ...stub,
          event: { ...stub.event, seat: 42, facts: [{ id: "seat", value: "Row A", clientEntityKey: "ticket-seat" }] },
          personal: { ...stub.personal, hiddenFields: ["ticket-seat"] },
        }, {}, false],
        ["null subtitle with matching fact", {
          ...stub, event: { ...stub.event, subtitle: null, facts: [{ id: "subtitle", label: "Subtitle", value: "Old Hall" }] },
        }, {}, false],
        ...[["venue", "venue"], ["city", "city"], ["seat", "seat"], ["dateISO", "date"]].map(([field, id]) => [
          `null ${field} with matching fact`,
          { ...stub, event: { ...stub.event, [field]: null, facts: [{ id, label: id, value: "Old Hall" }] } },
          // Only the venue was printed on the issued pass.
          {}, field === "venue",
        ]),
        ["invalid guest name", { ...stub, personal: { ...stub.personal, guestName: 42 } }, {}, true],
        ...[
          ["object hidden fields", {}],
          ["non-string hidden field", ["venue", 42]],
        ].map(([description, hiddenFields]) => [description, { ...stub, personal: { ...stub.personal, hiddenFields } }, {}, true]),
        ["null hidden fields use the empty default", { ...stub, personal: { ...stub.personal, hiddenFields: null } }, {}, false],
        ...[
          ["null version before current", [null, ...stub.versions]],
          ["primitive version", [42, ...stub.versions]],
          ["invalid version edition", [{ ...stub.versions[0], edition: 42 }]],
          ["invalid version artwork", [{ ...stub.versions[0], art: { kind: "image", src: 42 } }]],
          ["non-array versions", {}],
        ].map(([description, versions]) => [description, { ...stub, versions }, {}, description !== "invalid version artwork"]),
        ["invalid ID on a non-selected version", { ...stub, versions: [{ id: 42 }, ...stub.versions] }, {}, false],
        ["null version after current", { ...stub, versions: [...stub.versions, null] }, {}, false],
        ["invalid first ID when the selected version is missing", {
          ...stub, currentVersionId: "missing", versions: [{ ...stub.versions[0], id: 42 }],
        }, { revisionId: "missing" }, true],
        ["invalid historical edition", {
          ...stub, versions: [{ id: "old", edition: 42 }, ...stub.versions],
        }, {}, false],
        ["fallback ignores later malformed artwork", {
          ...stub, currentVersionId: "missing", versions: [...stub.versions, { id: "other", art: 42 }],
        }, { revisionId: "missing" }, false],
        ["fallback validates first artwork", {
          ...stub, currentVersionId: "missing", versions: [{ ...stub.versions[0], art: 42 }],
        }, { revisionId: "missing" }, false],
        ["cleared artwork URL", {
          ...stub, versions: [{ ...stub.versions[0], art: { ...stub.versions[0].art, kind: "image", src: null } }],
        }, {}, false],
        ["null guest name", { ...stub, personal: { ...stub.personal, guestName: null } }, {}, false],
        ["invalid title color", { ...stub, personal: { ...stub.personal, titleColor: 42 } }, row(token, fallbackColor), false],
        ["invalid title color differs from issued color", { ...stub, personal: { ...stub.personal, titleColor: 42 } }, {}, true],
        ["fallback title color", { ...stub, personal: { ...stub.personal, titleColor: null } }, row(token, fallbackColor), false],
        ["null edition", { ...stub, versions: [{ ...stub.versions[0], edition: null }] }, {}, false],
        ["null facts", { ...stub, event: { ...stub.event, facts: null } }, {}, false],
        ...[{}, { value: null }].map((value) => [
          `cleared fact value ${JSON.stringify(value)}`,
          { ...stub, event: { ...stub.event, facts: [{ id: "venue", kept: false, ...value }] } }, {}, false,
        ]),
        ["null fact key", {
          ...stub, event: { ...stub.event, facts: [{ id: "venue", value: "Old Hall", clientEntityKey: null }] },
        }, {}, false],
        ["null title color", { ...stub, personal: { ...stub.personal, titleColor: null } }, {}, true],
        ...[
          ["numeric venue fact when choosing among duplicates", [
            { id: "venue", value: 42, clientEntityKey: "other-venue" }, { id: "venue", value: "Old Hall" },
          ]],
          ["null fact entry", [null]],
          ["non-array facts", {}],
          ["primitive fact", [42]],
          ["invalid fact key", [{ id: "venue", value: "Old Hall", clientEntityKey: 42 }]],
        ].map(([description, facts]) => [description, { ...stub, event: { ...stub.event, facts } }, {}, true]),
        ["fact ID outside the wallet fields", {
          ...stub, event: { ...stub.event, facts: [{ id: 42, value: 120 }] },
        }, {}, false],
        ["unneeded numeric value on the only venue fact", {
          ...stub, event: { ...stub.event, facts: [{ id: "venue", value: 42 }] },
        }, {}, false],
        ["unchanged venue fact", { ...stub, event: { ...stub.event, facts: [{ id: "venue", value: "Old Hall" }] } }, {}, false],
        ...[
          ["procedural art", stub.versions[0].art, [], false],
          ["procedural art with an unused source", { ...stub.versions[0].art, src: 42 }, [], false],
          ["hidden image", poster, ["art"], false],
          ["hidden malformed artwork", 42, ["art"], false],
          ["hidden image with an invalid source", { ...poster, src: 42 }, ["art"], false],
          ["cleared image", { ...poster, src: null }, [], false],
          ["private image", { ...poster, src: "/api/files/poster.png" }, [], false],
          ["HTTP image", { ...poster, src: "http://example.com/poster.png" }, [], false],
          ["visible HTTPS image", poster, [], true],
        ].flatMap(([description, art, hiddenFields]) => [42, [null]].map((assets) => [
          `${description} with assets ${JSON.stringify(assets)}`,
          {
            ...stub,
            versions: [{ ...stub.versions[0], art }],
            personal: { ...stub.personal, hiddenFields },
            event: { ...stub.event, assets },
          },
          {}, false,
        ])),
        ["venue changed", { ...stub, event: { ...stub.event, venue: "New Hall" } }, {}, true],
        ["different version", stub, { revisionId: "v0" }, true],
        ["revoked", { ...stub, event: { ...stub.event, venue: "New Hall" } }, { status: "revoked" }, false],
      ]) {
        current = next;
        passes = [{ ...issued, ...override }];
        const overview = await wallet.getWalletOverview(ctx, stub.id, req);
        assert.equal(overview.passes[0].needsReissue, expected, `${description}, QR=${!!token}`);
        assert.equal(overview.passes[0].hasMemoryQr, !!token);
        const json = JSON.stringify(overview);
        assert.ok(!json.includes(issued.bindingHash) && !json.includes("private-approval") && (!token || !json.includes(token)));
        if (override.status !== "revoked") {
          const handoff = await wallet.resolvePhoneHandoff("handoffToken123", req);
          assert.equal(handoff.passes[0].needsReissue, expected, `handoff ${description}, QR=${!!token}`);
          const serialized = JSON.stringify(handoff);
          assert.ok(!serialized.includes(issued.bindingHash) && !serialized.includes("private-approval") && (!token || !serialized.includes(token)));
        } else {
          await assert.rejects(() => wallet.resolvePhoneHandoff("handoffToken123", req), (e) => e.status === 404);
        }
      }
    }
    current = stub;
    const model = buildKeepsakePassModel(stub);
    const legacyHash = createHash("sha256").update(JSON.stringify({
      stubId: model.stubId, revisionId: model.revisionId, title: model.title,
      subtitle: model.subtitle ?? null, dateDisplay: model.dateDisplay, venueDisplay: model.venueDisplay,
      seatDisplay: model.seatDisplay ?? null, guestName: model.guestName ?? null, edition: model.edition,
      finish: model.finish, publicArtworkUrl: model.publicArtworkUrl ?? null, memoryUrl: model.memoryUrl ?? null,
    })).digest("hex");
    for (const [provider, expected] of [["apple", true], ["google", false]]) {
      passes = [{ ...row(), provider, bindingHash: legacyHash }];
      assert.equal((await wallet.getWalletOverview(ctx, stub.id, req)).passes[0].needsReissue, expected, `legacy ${provider} overview`);
      assert.equal((await wallet.resolvePhoneHandoff("handoffToken123", req)).passes[0].needsReissue, expected, `legacy ${provider} handoff`);
    }
    current = { ...stub, personal: { ...stub.personal, titleColor: 42 } };
    passes = [{ ...row(), provider: "google", bindingHash: legacyHash }];
    assert.equal((await wallet.getWalletOverview(ctx, stub.id, req)).passes[0].needsReissue, false, "Google does not use the Apple label color");
    assert.equal((await wallet.resolvePhoneHandoff("handoffToken123", req)).passes[0].needsReissue, false);
    current = stub;
    passes = [row("opaqueToken123")];
    const differentOrigin = new Request("http://localhost:3001/api/wallet");
    assert.equal((await wallet.getWalletOverview(ctx, stub.id, differentOrigin)).passes[0].needsReissue, true);
    assert.equal((await wallet.resolvePhoneHandoff("handoffToken123", differentOrigin)).passes[0].needsReissue, true);
    const publicRequest = new Request("https://example.com/api/wallet");
    for (const origin of [undefined, "https://user:password@example.com"]) {
      if (origin === undefined) delete process.env.APP_URL; else process.env.APP_URL = origin;
      for (const provider of ["apple", "google"]) {
        for (const [description, next] of [
          ["same-version venue edit", { ...stub, event: { ...stub.event, venue: "New Hall" } }],
          ["unchanged", stub],
        ]) {
          current = next;
          const issuedModel = buildKeepsakePassModel(stub, { memoryUrl: "http://localhost:3000/s/opaqueToken123" });
          passes = [{ ...row("opaqueToken123"), provider, bindingHash: passBindingHash(issuedModel, provider) },
            { ...row(), id: "second", revisionId: "v0" }];
          for (const request of [publicRequest, undefined]) {
            const label = `${description}, ${provider}, origin=${origin}, request=${!!request}`;
            assert.deepEqual((await wallet.getWalletOverview(ctx, stub.id, request)).passes.map((p) => p.needsReissue), [true, true], `overview ${label}`);
            assert.deepEqual((await wallet.resolvePhoneHandoff("handoffToken123", request)).passes.map((p) => p.needsReissue), [true, true], `handoff ${label}`);
          }
        }
      }
    }
    current = stub;
    const denied = await wallet.getWalletOverview({ ...ctx, role: "none" }, stub.id, req);
    assert.deepEqual(denied.passes, []);
    assert.equal(writes, 0);
  } finally {
    globalThis.__ticketstubStorageV9 = saved;
    if (savedOrigin === undefined) delete process.env.APP_URL; else process.env.APP_URL = savedOrigin;
  }
});

test("cleared event fields match omitted fields even with matching facts", () => {
  const event = {
    type: "concert", title: "Concert",
    facts: ["venue", "city", "date", "seat"].map((id) => ({ id, value: "Previous value" })),
  };
  const cleared = { ...event, venue: null, city: null, dateISO: null, seat: null };
  assert.deepEqual(buildKeepsakePassModel({ ...stub, event: cleared }), buildKeepsakePassModel({ ...stub, event }));
});

test("bindings use the effective Apple color while preserving Google hashes", () => {
  const model = buildKeepsakePassModel(stub);
  const changed = buildKeepsakePassModel({ ...stub, personal: { ...stub.personal, titleColor: "#FF8800" } });
  assert.notEqual(passBindingHash(model, "apple"), passBindingHash(changed, "apple"));
  assert.equal(passBindingHash(model, "google"), passBindingHash(changed, "google"));
  const fallback = buildKeepsakePassModel({ ...stub, personal: { ...stub.personal, titleColor: "invalid" } });
  const explicit = buildKeepsakePassModel({ ...stub, personal: { ...stub.personal, titleColor: "#17140F" } });
  assert.equal(passBindingHash(fallback, "apple"), passBindingHash(explicit, "apple"));
});


test("provider bindings track only emitted content and preserve older bindings", async () => {
  const base = { ...stub, versions: [{ ...stub.versions[0], art: poster }],
    event: { ...stub.event, assets: [{ id: "poster", label: "Poster", sourceUrl: poster.src, status: "allowed" }] } };
  const model = buildKeepsakePassModel(base);
  const changed = buildKeepsakePassModel({ ...base, finish: "glossy", versions: [{ ...base.versions[0], edition: "gold" }] });
  assert.equal(passBindingHash(model, "google"), passBindingHash(changed, "google"));
  assert.notEqual(passBindingHash(model, "apple"), passBindingHash(changed, "apple"));
  const noPoster = buildKeepsakePassModel({ ...base, event: { ...base.event, assets: [] } });
  assert.equal(passBindingHash(model, "apple"), passBindingHash(noPoster, "apple"));
  assert.notEqual(passBindingHash(model, "google"), passBindingHash(noPoster, "google"));
  const longTitle = "A".repeat(84);
  const title1 = buildKeepsakePassModel({ ...base, event: { ...base.event, title: longTitle + " first" } });
  const title2 = buildKeepsakePassModel({ ...base, event: { ...base.event, title: longTitle + " second" } });
  assert.equal(passBindingHash(title1, "google"), passBindingHash(title2, "google"));
  assert.notEqual(passBindingHash(title1, "apple"), passBindingHash(title2, "apple"));
  const { legacyPassBindingHash } = await loadServerModule("src/server/wallet-pass.ts");
  const saved = globalThis.__ticketstubStorageV9;
  let current = base;
  let passes = [];
  globalThis.__ticketstubStorageV9 = { status: { state: "available" }, storage: {
    getAccount: async () => null, getWallStub: async () => current, listApprovals: async () => [],
    listWalletPasses: async () => passes, getShare: async () => base,
    getWalletHandoff: async () => ({ status: "active", tenant: "owner", stub: current, provider: "any", expiresAt: Date.now() + 10000, passes }),
  } };
  try {
    for (const provider of ["apple", "google"]) {
      passes = [{ ...row(null, base), provider, bindingHash: legacyPassBindingHash(model, provider) }];
      assert.equal((await wallet.getWalletOverview(ctx, stub.id, req)).passes[0].needsReissue, false);
      assert.equal((await wallet.resolvePhoneHandoff("handoffToken123", req)).passes[0].needsReissue, false);
      current = { ...base, event: { ...base.event, venue: "New Hall" } };
      assert.equal((await wallet.getWalletOverview(ctx, stub.id, req)).passes[0].needsReissue, true);
      current = base;
    }
    passes = [{ ...row(null, base), provider: "apple", bindingHash: passBindingHash(model, "apple") },
      { ...row(null, base), id: "google", provider: "google", bindingHash: passBindingHash(model, "google") }];
    current = { ...base, finish: "glossy", event: { ...base.event, assets: [] } };
    assert.deepEqual((await wallet.getWalletOverview(ctx, stub.id, req)).passes.map((p) => p.needsReissue), [true, true]);
    current = { ...base, event: { ...base.event, assets: [] } };
    assert.deepEqual((await wallet.resolvePhoneHandoff("handoffToken123", req)).passes.map((p) => p.needsReissue), [false, true]);
    current = { ...base, finish: "glossy" };
    assert.deepEqual((await wallet.getWalletOverview(ctx, stub.id, req)).passes.map((p) => p.needsReissue), [true, false]);
  } finally { globalThis.__ticketstubStorageV9 = saved; }
});
