import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, describe, test } from "node:test";
import "./analytics-hooks.mjs";

// Version history must survive the browser store (GT-02.3, GT-06A): older versions keep their inline art across
// saves, reloads and restores; a full store releases the oldest unselected pictures and says so, never swapping art;
// legacy walls that already lost pictures read as unavailable; a sync does not give a lost picture back to the account;
// and pruned inline art can be hydrated safely from authorized /api/files or /api/creative server refs (and never from
// unauthorized, revoked, missing, tampered, or cross-project refs).

class FakeStorage {
  limit = Infinity; // total characters the store holds
  mode = "ok"; // "ok" | "blocked"
  writes = 0;
  #m = new Map();
  getItem(k) {
    return this.#m.has(k) ? this.#m.get(k) : null;
  }
  setItem(k, v) {
    this.writes++;
    if (this.mode === "blocked") throw Object.assign(new Error("blocked"), { name: "SecurityError" });
    const next = [...this.#m].filter(([key]) => key !== k).reduce((n, [, val]) => n + val.length, 0) + String(v).length;
    if (next > this.limit) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    this.#m.set(k, String(v));
  }
  removeItem(k) {
    this.#m.delete(k);
  }
}
const localStorage = new FakeStorage();
Object.assign(new EventTarget(), {});
globalThis.window = Object.assign(new EventTarget(), { localStorage, location: { origin: "https://x.example", hostname: "x.example", pathname: "/", search: "" } });
globalThis.localStorage = localStorage;

const store = await import("../src/customer/studio/store.ts");
const retention = await import("../src/customer/studio/versions/retention.ts");
const versions = await import("../src/customer/studio/versions/versions.ts");
const sync = await import("../src/customer/account/sync.ts");

const img = (tag, size = 2000) => `data:image/png;base64,${tag}${"A".repeat(size)}`;
const REAL_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHhgCAh6X4CYAAAAASUVORK5CYII=",
  "base64",
);
const REAL_PNG_SHA = createHash("sha256").update(REAL_PNG_BYTES).digest("hex");
const REAL_PNG_REF = `/api/files/${REAL_PNG_SHA}.png`;
const REAL_PNG_DATA = `data:image/png;base64,${REAL_PNG_BYTES.toString("base64")}`;

const version = (id, n, art = {}) => ({
  id,
  ...(n ? { parentId: `v${n - 1}` } : {}),
  edition: "researched",
  art: { kind: "image", src: img(id), seed: n, provenance: "live", ...art },
  createdAt: new Date(Date.UTC(2026, 9, 1, 0, n)).toISOString(),
});
const stub = (id, count, current = `v${count - 1}`) => ({
  id,
  createdAt: "2026-10-01T00:00:00.000Z",
  event: { type: "concert", title: "T", facts: [] },
  versions: Array.from({ length: count }, (_, n) => version(`v${n}`, n)),
  currentVersionId: current,
  personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [], friends: [] },
  material: "card",
  finish: "matte",
  torn: false,
  wallAngle: 0,
  photos: [],
});
const art = (s, id) => s.versions.find((v) => v.id === id).art;

beforeEach(() => {
  localStorage.limit = Infinity;
  localStorage.mode = "ok";
  localStorage.removeItem("ticketstub.wall.v1");
  localStorage.removeItem("ticketstub.wall.deleted.v1");
  retention.forgetArtifactRefs();
});

describe("version art across save, reload and restore", () => {
  test("older versions keep their inline art after the selection moves, a reload and a restore", () => {
    assert.equal(store.upsertStub(stub("a", 4)), true);
    // select an older version (restore), save, reload, select the newest again: every picture is still there
    let s = store.getStub("a");
    s = versions.restoreVersion(s, "v1");
    store.upsertStub(s);
    s = versions.restoreVersion(store.getStub("a"), "v3");
    store.upsertStub(s);
    const back = store.getStub("a");
    for (const id of ["v0", "v1", "v2", "v3"]) {
      assert.equal(art(back, id).src, img(id), `${id} keeps its picture`);
      assert.equal(art(back, id).kind, "image");
      assert.ok(!retention.artUnavailable(art(back, id)));
    }
  });

  test("the version hash does not change when the selection moves", () => {
    store.upsertStub(stub("a", 3));
    const before = versions.versionHash(store.getStub("a").versions[0]);
    store.upsertStub(versions.restoreVersion(store.getStub("a"), "v0"));
    store.upsertStub(versions.restoreVersion(store.getStub("a"), "v2"));
    assert.equal(versions.versionHash(store.getStub("a").versions[0]), before);
  });
});

describe("a full store", () => {
  test("releases only as many of the oldest unselected pictures as it must, and marks them unavailable", () => {
    const s = stub("a", 5); // v4 selected; v0..v3 can go
    const full = JSON.stringify([s]).length;
    localStorage.limit = full - 3900; // two pictures (about 2000 characters each) must go, one is not enough
    assert.equal(store.writeWall([s]), true);
    const back = store.getStub("a");
    assert.ok(retention.artUnavailable(art(back, "v0")));
    assert.ok(retention.artUnavailable(art(back, "v1")));
    assert.equal(art(back, "v0").seed, 0, "its identity stays");
    assert.equal(art(back, "v2").src, img("v2"), "newer unselected art stays");
    assert.equal(art(back, "v3").src, img("v3"));
    assert.equal(art(back, "v4").src, img("v4"), "the selected picture is never released");
    assert.match(versions.artLabel(art(back, "v0")).text, /not kept on this device/);
    assert.equal(store.writeWallDetailed([s]).released, 2);
  });

  test("never releases the selected version: if it alone doesn't fit, nothing is stored and the old wall stays", () => {
    const small = stub("a", 1);
    store.writeWall([small]);
    const before = localStorage.getItem("ticketstub.wall.v1");
    localStorage.limit = before.length + 10;
    const big = stub("a", 3);
    big.versions[2].art.src = img("v2", 50_000);
    assert.equal(store.writeWall([big]), false);
    assert.equal(localStorage.getItem("ticketstub.wall.v1"), before);
  });

  test("storage that is blocked fails once, without retrying every picture", () => {
    localStorage.mode = "blocked";
    const before = localStorage.writes;
    assert.equal(store.writeWall([stub("a", 6)]), false);
    assert.equal(localStorage.writes - before, 1);
  });

  test("the number of write attempts stays logarithmic in the pictures held", () => {
    const stubs = Array.from({ length: 10 }, (_, i) => stub(`s${i}`, 8));
    localStorage.limit = JSON.stringify(stubs).length / 2;
    const before = localStorage.writes;
    store.writeWall(stubs);
    assert.ok(localStorage.writes - before <= 12, `took ${localStorage.writes - before} writes`);
  });

  test("a later save does not bring a released picture back as other art, and reload shows it unavailable", () => {
    const s = stub("a", 3);
    localStorage.limit = JSON.stringify([s]).length - 2500;
    store.upsertStub(s);
    const first = store.getStub("a");
    assert.ok(retention.artUnavailable(art(first, "v0")));
    store.upsertStub(versions.restoreVersion(first, "v0")); // restoring it keeps it unavailable, never invents art
    const again = store.getStub("a");
    assert.equal(again.currentVersionId, "v0");
    assert.ok(retention.artUnavailable(art(again, "v0")));
    assert.equal(art(again, "v0").src, undefined);
  });
});

describe("legacy walls and sync", () => {
  test("a wall written by the old silent drop reads as unavailable art, not as different art", () => {
    const legacy = stub("a", 2, "v1");
    legacy.versions[0].art = { kind: "procedural", seed: 0, provenance: "live" }; // what the old slim() left behind
    assert.equal(retention.artUnavailable(legacy.versions[0].art), true);
    assert.equal(retention.artUnavailable(legacy.versions[1].art), false);
    assert.equal(retention.artUnavailable({ kind: "procedural", seed: 1, provenance: "simulated" }), false);
    localStorage.setItem("ticketstub.wall.v1", JSON.stringify([legacy]));
    assert.equal(store.getStub("a").versions[0].art.kind, "procedural"); // loaded untouched: nothing migrated away
  });

  test("a released picture is filled back from a copy that still has it, and only by version id", () => {
    const full = stub("a", 3);
    const lost = retention.releaseOldest([full], 1)[0];
    const fixed = retention.retainArt(lost, full);
    assert.equal(fixed.versions[0].art.src, img("v0"));
    assert.equal(retention.retainArt(lost, { ...full, versions: [{ ...full.versions[0], id: "other" }] }), lost);
    assert.equal(retention.retainArt(full, lost), full, "a copy with its picture never takes the unavailable one");
  });

  test("an account sync does not give away a picture the account still has", () => {
    const full = stub("a", 3);
    full.updatedAt = 1;
    const remote = JSON.parse(JSON.stringify(full));
    remote.versions[0].art.src = "/api/files/" + "a".repeat(64) + ".png";
    const mine = { ...retention.releaseOldest([full], 1)[0], updatedAt: 2 };
    const merged = sync.foldWall([mine], [remote], [], 0);
    assert.equal(merged[0].versions[0].art.src, remote.versions[0].art.src);
    assert.ok(!retention.artUnavailable(merged[0].versions[0].art));
  });

  test("a photo version that lost its picture is labelled unavailable, never as 'Your photo'", () => {
    const released = { kind: "procedural", seed: 3, vibe: "photo", provenance: "sandbox", unavailable: true };
    const legacy = { kind: "procedural", seed: 3, vibe: "photo", provenance: "sandbox" };
    for (const a of [released, legacy]) {
      assert.equal(retention.artUnavailable(a), true);
      assert.deepEqual(versions.artLabel(a), { text: "Your photo, image not kept on this device (sample shown)", sample: true });
    }
    assert.deepEqual(versions.artLabel({ kind: "image", src: "/api/files/x.png", seed: 3, vibe: "photo", provenance: "sandbox" }), { text: "Your photo", sample: false });
  });

  test("retainArt never takes art from a different stub", () => {
    const a = stub("a", 3);
    const lost = retention.releaseOldest([a], 1)[0];
    const other = { ...stub("b", 3) };
    assert.equal(retention.retainArt(lost, other), lost);
  });
});

describe("authorized server artifact ref validation and hydration", () => {
  test("strictly validates /api/files and /api/creative artifact refs and rejects traversal or untrusted URLs", () => {
    assert.deepEqual(retention.parseServerFileRef(REAL_PNG_REF), {
      url: REAL_PNG_REF,
      name: `${REAL_PNG_SHA}.png`,
      sha256: REAL_PNG_SHA,
      ext: "png",
      mime: "image/png",
    });
    for (const bad of [
      undefined,
      null,
      "",
      "https://evil.example/a.png",
      "//evil.example/a.png",
      "/api/files/../../package.json",
      `/api/files/${REAL_PNG_SHA}.svg`,
      `/api/files/${REAL_PNG_SHA.toUpperCase()}.png`,
      `${REAL_PNG_REF}?token=leak`,
      `${REAL_PNG_REF}#frag`,
      "data:image/png;base64,AAAA",
    ]) {
      assert.equal(retention.parseServerFileRef(bad), null, `refuses ${String(bad)}`);
    }

    assert.equal(
      retention.creativeArtifactToFileRef({ artifact_id: "art-1", content_hash: `sha256:${REAL_PNG_SHA}`, media_type: "image/png" }),
      REAL_PNG_REF,
    );
    assert.equal(
      retention.creativeArtifactToFileRef({ artifact_id: "art-1", content_hash: "PENDING_artifact_hash", media_type: "image/png" }),
      null,
    );
    assert.equal(
      retention.creativeArtifactToFileRef({ artifact_id: "art-1", content_hash: `sha256:${REAL_PNG_SHA}`, media_type: "image/svg+xml" }),
      null,
    );
  });

  test("releaseOldest remembers a content-addressed /api/files candidate in memory without bloating storage", () => {
    const base = stub("real-png", 2);
    base.versions[0].art.src = REAL_PNG_DATA;
    const pruned = retention.releaseOldest([base], 1)[0];
    assert.equal(art(pruned, "v0").src, undefined);
    assert.equal(retention.artUnavailable(art(pruned, "v0")), true);
    assert.equal(retention.knownArtifactRef("real-png", "v0"), REAL_PNG_REF);
    assert.equal(Object.hasOwn(art(pruned, "v0"), "artifactRef"), false);
  });

  test("hydrates pruned inline art from authorized server wall (/api/files) and applies to view without mutating selection", async () => {
    const base = stub("srv-1", 2);
    const pruned = retention.releaseOldest([{ ...base, versions: [{ ...base.versions[0], art: { ...base.versions[0].art, src: REAL_PNG_DATA } }, base.versions[1]] }], 1)[0];
    // Simulate a fresh tab after reload (in-memory cache cleared): must fetch via wallLookup + /api/files
    retention.forgetArtifactRefs();

    const fetched = [];
    const fakeFetch = async (url, init) => {
      fetched.push({ url, credentials: init?.credentials });
      if (url === "/api/wall/sync") {
        const remote = JSON.parse(JSON.stringify(base));
        remote.versions[0].art.src = REAL_PNG_REF;
        return new Response(JSON.stringify({ stubs: [remote], deleted: [], now: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === REAL_PNG_REF) {
        return new Response(REAL_PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("not found", { status: 404 });
    };

    const resolutions = await retention.resolveStubVersionArtifacts(pruned, { signedIn: true, fetchImpl: fakeFetch });
    assert.equal(resolutions.v0.status, "resolved");
    assert.equal(resolutions.v0.serverRef, REAL_PNG_REF);
    assert.equal(resolutions.v0.src, REAL_PNG_DATA);
    assert.ok(fetched.some((f) => f.url === "/api/wall/sync" && f.credentials === "same-origin"));
    assert.ok(fetched.some((f) => f.url === REAL_PNG_REF && f.credentials === "same-origin"));

    const hydrated = retention.applyResolvedArtifacts(pruned, resolutions);
    assert.equal(hydrated.currentVersionId, pruned.currentVersionId, "never moves selection");
    assert.equal(art(hydrated, "v0").kind, "image");
    assert.equal(art(hydrated, "v0").src, REAL_PNG_DATA);
    assert.equal(retention.artUnavailable(art(hydrated, "v0")), false);
    assert.deepEqual(versions.artLabel(art(pruned, "v0"), resolutions.v0), { text: "Generated art (restored from server)", sample: false });
  });

  test("hydrates pruned art from /api/creative list artifact metadata when scoped to the same project", async () => {
    const base = stub("creative-1", 2);
    const pruned = retention.releaseOldest([base], 1)[0];
    retention.forgetArtifactRefs();

    const fakeFetch = async (url, init) => {
      if (url === "/api/wall/sync") {
        return new Response(JSON.stringify({ stubs: [], deleted: [], now: 1 }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/creative") {
        const body = JSON.parse(init.body);
        assert.equal(body.projectId, "creative-1");
        assert.equal(body.operation, "list");
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  project_id: "other-project",
                  design_version_id: "v0",
                  artifact: { artifact_id: "wrong", content_hash: `sha256:${"b".repeat(64)}`, media_type: "image/png" },
                },
                {
                  project_id: "creative-1",
                  design_version_id: "v0",
                  artifact: { artifact_id: "art-v0", content_hash: `sha256:${REAL_PNG_SHA}`, media_type: "image/png" },
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === REAL_PNG_REF) {
        return new Response(REAL_PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("not found", { status: 404 });
    };

    const resolutions = await retention.resolveStubVersionArtifacts(pruned, {
      signedIn: true,
      useCreativeApi: true,
      fetchImpl: fakeFetch,
    });
    assert.equal(resolutions.v0.status, "resolved");
    assert.equal(resolutions.v0.src, REAL_PNG_DATA);
  });

  test("wall recovery requires matching artwork provenance and upload identity", async () => {
    const local = stub("identity", 1);
    local.versions[0].art = { kind: "procedural", seed: 0, provenance: "live", assetId: "A", assetVersion: 1, unavailable: true };
    const remoteArt = { ...local.versions[0].art, kind: "image", src: REAL_PNG_DATA, unavailable: false };
    const resolve = async (art) => retention.resolveStubVersionArtifacts(local, {
      wallLookup: async () => ({ status: 200, stubs: [{ ...local, versions: [{ ...local.versions[0], art }] }] }),
    });

    for (const change of [{ provenance: "sandbox" }, { assetId: "B" }, { assetVersion: 2 }, { assetId: undefined }, { assetVersion: undefined }]) {
      const result = await resolve({ ...remoteArt, ...change });
      assert.equal(result.v0.status, "unavailable", `rejects ${JSON.stringify(change)}`);
      assert.equal(result.v0.src, undefined);
      assert.equal(retention.applyResolvedArtifacts(local, result).versions[0].art.src, undefined);
    }
    const matching = await resolve(remoteArt);
    assert.equal(matching.v0.status, "resolved");
    assert.equal(matching.v0.src, REAL_PNG_DATA);
    assert.equal(retention.applyResolvedArtifacts(local, matching).versions[0].art.src, REAL_PNG_DATA);

    const legacy = stub("legacy-identity", 1);
    legacy.versions[0].art.src = REAL_PNG_DATA;
    const released = { ...legacy, versions: [retention.releaseArt(legacy.versions[0])] };
    const legacyResult = await retention.resolveStubVersionArtifacts(released, {
      wallLookup: async () => ({ status: 200, stubs: [legacy] }),
    });
    assert.equal(legacyResult.v0.status, "resolved", "matching absent upload metadata remains compatible");
  });

  test("refuses 403 forbidden, 404 missing/revoked, hash mismatch, wrong MIME, and cross-project leakage", async () => {
    const s = stub("sec-1", 4);
    s.versions[0].art = { kind: "procedural", seed: 0, provenance: "live", unavailable: true };
    s.versions[1].art = { kind: "image", src: REAL_PNG_REF, seed: 1, provenance: "live" };
    s.versions[2].art = { kind: "image", src: `/api/files/${"c".repeat(64)}.png`, seed: 2, provenance: "live" };
    s.versions[3].art = { kind: "image", src: "/api/files/../../etc/passwd", seed: 3, provenance: "live" };

    let sawBadUrl = false;
    const fakeFetch = async (url) => {
      if (url.includes("..")) sawBadUrl = true;
      if (url === "/api/wall/sync") {
        // Cross-project stub and mismatched version identity must both be ignored!
        const wrongProject = { ...stub("other-proj", 1), versions: [{ ...s.versions[0], art: { kind: "image", src: REAL_PNG_REF, seed: 0, provenance: "live" } }] };
        const tamperedVersion = { ...stub("sec-1", 1), versions: [{ ...s.versions[0], art: { kind: "image", src: REAL_PNG_REF, seed: 999, provenance: "live" } }] };
        return new Response(JSON.stringify({ stubs: [wrongProject, tamperedVersion], deleted: [], now: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === REAL_PNG_REF) {
        return new Response("forbidden", { status: 403 });
      }
      if (url === `/api/files/${"c".repeat(64)}.png`) {
        return new Response("gone", { status: 404 });
      }
      return new Response("unexpected", { status: 500 });
    };

    const res = await retention.resolveStubVersionArtifacts(s, { signedIn: true, fetchImpl: fakeFetch });
    assert.equal(sawBadUrl, false, "malformed ref never triggers fetch");
    assert.equal(res.v0.status, "unavailable", "cross-project and mismatched-seed remote copies are ignored");
    assert.equal(res.v1.status, "forbidden");
    assert.equal(res.v1.src, undefined);
    assert.equal(res.v2.status, "missing");
    assert.equal(res.v2.src, undefined);
    assert.equal(res.v3.status, "invalid");
    assert.equal(res.v3.src, undefined);

    assert.equal(versions.artLabel(s.versions[1].art, res.v1).text, "Generated art, access refused (sample shown)");
    assert.equal(versions.artLabel(s.versions[1].art, res.v1).sample, true);
    assert.equal(versions.artLabel(s.versions[2].art, res.v2).text, "Generated art, revoked or missing on server (sample shown)");
    assert.ok(versions.versionStatusBadges(s, s.versions[1], null, res.v1).some((b) => b.kind === "forbidden"));
    assert.ok(versions.versionStatusBadges(s, s.versions[2], null, res.v2).some((b) => b.kind === "missing"));

    const view = retention.applyResolvedArtifacts(s, res);
    assert.equal(art(view, "v1").src, undefined);
    assert.equal(retention.artUnavailable(art(view, "v1")), true);
    assert.equal(art(view, "v2").src, undefined);
    assert.equal(retention.artUnavailable(art(view, "v2")), true);

    // Hash mismatch / wrong MIME check
    const corrupted = await retention.fetchAuthorizedArtifactFile(REAL_PNG_REF, "sec-1", "v1", async () => {
      const otherBytes = Buffer.concat([REAL_PNG_BYTES.subarray(0, REAL_PNG_BYTES.length - 1), Buffer.from([0x00])]);
      return new Response(otherBytes, { status: 200, headers: { "content-type": "image/png" } });
    });
    assert.equal(corrupted.status, "invalid");
    assert.equal(corrupted.src, undefined);

    const htmlSpoof = await retention.fetchAuthorizedArtifactFile(REAL_PNG_REF, "sec-1", "v1", async () =>
      new Response("<script>alert(1)</script>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    assert.equal(htmlSpoof.status, "invalid");
  });

  test("signed-out resolution makes zero network requests for unavailable local art", async () => {
    const s = retention.releaseOldest([stub("signed-out", 2)], 1)[0];
    let calls = 0;
    const res = await retention.resolveStubVersionArtifacts(s, {
      signedIn: false,
      fetchImpl: async () => {
        calls++;
        throw new Error("should not fetch");
      },
    });
    assert.equal(calls, 0);
    assert.equal(res.v0.status, "unavailable");
    assert.equal(res.v1.status, "inline");
  });
});

describe("GT-06A pagination, fact revisions, and cross-tab selection conflict", () => {
  test("cross-tab selection retains date corrections and recognizes matching artwork", () => {
    const local = stub("merge-history", 1, "v0");
    const peer = stub("merge-history", 2, "v1");
    peer.currentVersionId = "v1";
    peer.versions[1].art = { ...peer.versions[0].art };
    peer.versions[1].edition = "classic";
    peer.corrections = [{ id: "date-fix", factId: "date", at: "2026-10-01T00:00:00Z" }];
    const conflict = versions.detectCrossTabSelectionConflict(local, JSON.stringify([peer]));
    for (const merged of [versions.keepCrossTabSelection(local, conflict), versions.adoptCrossTabSelection(local, conflict)]) {
      assert.deepEqual(merged.corrections.map((c) => c.id), ["date-fix"]);
      assert.deepEqual(merged.auditOnlyDateIds, ["date-fix"]);
      assert.equal(versions.howMade(merged, merged.versions[1]).kind, "edition");
    }
  });

  test("paginates long version histories and locates the selected version page", () => {
    const s = stub("pag", 15, "v2");
    const list = versions.listVersions(s);
    const p1 = versions.paginateVersions(list, 1, 10);
    assert.equal(p1.totalItems, 15);
    assert.equal(p1.totalPages, 2);
    assert.equal(p1.items.length, 10);
    assert.equal(p1.hasPrev, false);
    assert.equal(p1.hasNext, true);
    assert.equal(versions.findVersionPage(list, "v2", 10), 2);
    const p2 = versions.paginateVersions(list, 2, 10);
    assert.equal(p2.items.length, 5);
    assert.equal(p2.startIndex, 11);
    assert.equal(p2.endIndex, 15);
  });

  test("detects cross-tab selection conflicts without silently switching or leaking across projects", () => {
    const s = stub("tab-1", 3, "v1");
    const peerStub = { ...stub("tab-1", 3, "v2"), updatedAt: Date.now() };
    peerStub.versions.push(version("v3", 3));
    peerStub.currentVersionId = "v3";
    assert.equal(versions.detectCrossTabSelectionConflict(s, JSON.stringify([stub("other", 2, "v0")])), null);
    const conflict = versions.detectCrossTabSelectionConflict(s, JSON.stringify([peerStub]));
    assert.ok(conflict);
    assert.equal(conflict.remoteVersionId, "v3");

    const kept = versions.keepCrossTabSelection(s, conflict);
    assert.equal(kept.currentVersionId, "v1");
    assert.ok(kept.versions.some((v) => v.id === "v3"), "preserves immutable versions from the peer tab");

    const adopted = versions.adoptCrossTabSelection(s, conflict);
    assert.equal(adopted.currentVersionId, "v3");
    assert.equal(versions.adoptCrossTabSelection(stub("other", 2, "v1"), conflict).currentVersionId, "v1", "refuses cross-project conflict");
  });
});
