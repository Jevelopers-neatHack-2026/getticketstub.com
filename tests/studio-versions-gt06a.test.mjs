import assert from "node:assert/strict";
import { describe, test } from "node:test";
import "./analytics-hooks.mjs";

// GT-06A (#14) unit tests: candidate status badges (pending, failed, unavailable, stale, approved, selected),
// fact-revision comparison counts & summaries, bounded history pagination math, and non-silent cross-tab
// selection-conflict detection & resolution without cross-project leakage or network access.

globalThis.fetch = () => {
  throw new Error("studio-versions-gt06a.test.mjs must not invoke fetch()");
};

const ver = await import("../src/customer/studio/versions/versions.ts");

function makeVersion(id, createdAt, overrides = {}) {
  return {
    id,
    edition: "researched",
    art: { kind: "image", src: `data:image/png;base64,${id}-AAA`, seed: 1, provenance: "live" },
    createdAt,
    context: {
      material: "print",
      finish: "foil",
      keptFacts: ["Night 2 of 3", "Weather: Clear"],
      personal: { titleFont: 0, titleColor: "", foilTitle: true, hiddenFields: [] },
    },
    ...overrides,
  };
}

function makeStub(overrides = {}) {
  const v0 = makeVersion("v0", "2026-10-01T10:00:00.000Z");
  const v1 = makeVersion("v1", "2026-10-01T10:10:00.000Z", {
    parentId: "v0",
    edition: "letterpress",
    art: { kind: "image", src: "data:image/png;base64,v1-BBB", seed: 2, vibe: "Neon", provenance: "live" },
    context: {
      material: "card",
      finish: "matte",
      keptFacts: ["Night 2 of 3", "Opener: Velvet Coast"],
      personal: { titleFont: 1, titleColor: "#17140F", foilTitle: false, hiddenFields: [], note: "Best encore" },
    },
  });
  return {
    id: "stub-gt06a",
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: 1000,
    event: {
      type: "concert",
      title: "The Pale Hours",
      venue: "Harbour Hall",
      dateISO: "2024-10-12",
      facts: [
        { id: "run", label: "Night 2 of 3", value: "Night 2 of 3", source: "tour", confidence: 0.95, provenance: "live", kept: true },
        { id: "opener", label: "Opener: Velvet Coast", value: "Velvet Coast", source: "bill", confidence: 0.9, provenance: "live", kept: true },
        { id: "weather", label: "Weather: Clear", value: "Clear", source: "Open-Meteo", confidence: 0.9, provenance: "live", kept: false },
      ],
    },
    versions: [v0, v1],
    currentVersionId: "v1",
    personal: { titleFont: 1, titleColor: "#17140F", foilTitle: false, hiddenFields: [], note: "Best encore", friends: [] },
    material: "card",
    finish: "matte",
    torn: false,
    wallAngle: 0,
    photos: [],
    corrections: [],
    ...overrides,
  };
}

describe("GT-06A.1 candidate & version status badges", () => {
  test("surfaces selected, approved, stale, and unavailable badges accurately", () => {
    const unavailableV = makeVersion("v-unavail", "2026-10-01T09:50:00.000Z", {
      art: { kind: "procedural", seed: 9, provenance: "live", unavailable: true },
    });
    const stub = makeStub({ versions: [unavailableV, ...makeStub().versions] });
    const [vUnavail, v0, v1] = stub.versions;

    // Selected + active approval on v1, stale server approval on v0, unavailable art on vUnavail
    const approvals = [
      { versionId: "v1", purpose: "print.compose", status: "active", outOfDate: false },
      { versionId: "v0", purpose: "print.compose", status: "stale" },
      { versionId: "v-unavail", purpose: "artifact.download", status: "active" }, // download purpose does not badge print approval
    ];
    assert.deepEqual(
      ver.versionStatusBadges(stub, v1, approvals).map((b) => b.kind),
      ["selected", "approved"],
    );
    assert.deepEqual(
      ver.versionStatusBadges(stub, v0, approvals).map((b) => b.kind),
      ["stale"],
    );
    assert.deepEqual(
      ver.versionStatusBadges(stub, vUnavail, approvals).map((b) => b.kind),
      ["unavailable"],
    );

    // Local drift (outOfDate: true) turns an active approval immediately into stale
    const driftedApprovals = [{ versionId: "v1", purpose: "print.compose", status: "active", outOfDate: true }];
    assert.deepEqual(
      ver.versionStatusBadges(stub, v1, driftedApprovals).map((b) => b.kind),
      ["selected", "stale"],
    );

    // Selecting another version immediately marks a prior active approval on v1 as stale (superseded)
    const restored = ver.restoreVersion(stub, "v0");
    assert.deepEqual(
      ver.versionStatusBadges(restored, v1, [{ versionId: "v1", purpose: "print.compose", status: "active", outOfDate: false }]).map((b) => b.kind),
      ["stale"],
    );
    assert.deepEqual(
      ver.versionStatusBadges(restored, v0, [{ versionId: "v1", purpose: "print.compose", status: "active", outOfDate: false }]).map((b) => b.kind),
      ["selected"],
    );

    // A fresh active approval on v1 supersedes an older stale record for v1 (reads approved, not stale)
    const reapproved = [
      { versionId: "v1", purpose: "print.compose", status: "active", outOfDate: false },
      { versionId: "v1", purpose: "print.compose", status: "stale" },
    ];
    assert.deepEqual(
      ver.versionStatusBadges(stub, v1, reapproved).map((b) => b.kind),
      ["selected", "approved"],
    );

    // Revoked and expired approvals never read as approved or stale
    const revokedExpired = [
      { versionId: "v1", purpose: "print.compose", status: "revoked" },
      { versionId: "v1", purpose: "print.compose", status: "expired" },
    ];
    assert.deepEqual(
      ver.versionStatusBadges(stub, v1, revokedExpired).map((b) => b.kind),
      ["selected"],
    );

    // Legacy dropped photo/live art without explicit unavailable flag still gets unavailable badge
    const legacyPhoto = makeVersion("v-photo", "2026-10-01T09:55:00.000Z", {
      art: { kind: "procedural", seed: 4, vibe: "photo", provenance: "sandbox" },
    });
    assert.deepEqual(
      ver.versionStatusBadges(stub, legacyPhoto, []).map((b) => b.kind),
      ["unavailable"],
    );

    // Selected version with unavailable placeholder art must NEVER show Approved badge even if server holds an active approval
    const selectedUnavail = ver.restoreVersion(stub, "v-unavail");
    assert.deepEqual(
      ver.versionStatusBadges(selectedUnavail, vUnavail, [
        { versionId: "v-unavail", purpose: "print.compose", status: "active", outOfDate: false },
      ]).map((b) => b.kind),
      ["selected", "unavailable"],
    );
  });

  test("previewStubForVersion clears current stubSize, typography, and assetOverlay on older versions that lacked them", () => {
    const stub = makeStub({
      personal: {
        titleFont: 2,
        titleColor: "#E4572E",
        foilTitle: false,
        hiddenFields: ["subtitle"],
        note: "Current note",
        friends: [],
        stubSize: {
          kind: "preset",
          presetId: "long_8_5x2_75",
          widthIn: 8.5,
          heightIn: 2.75,
          orientation: "landscape",
          templateId: "tpl-long",
          templateRevision: "1",
        },
        typography: {
          catalogVersion: "1",
          fields: { title: { familyId: "fraunces", sizePt: 26 } },
        },
        assetOverlay: {
          assetId: "asset-1",
          assetVersion: 1,
          assetHash: "a".repeat(64),
          role: "overlay",
          xPct: 50,
          yPct: 50,
          scalePct: 40,
          crop: { mode: "contain", x: 50, y: 50, zoom: 100 },
        },
      },
    });
    const historical = ver.previewStubForVersion(stub, stub.versions[0]);
    assert.equal(historical.currentVersionId, "v0");
    assert.equal(historical.material, "print");
    assert.equal(historical.finish, "foil");
    assert.equal(historical.personal.note, undefined);
    assert.equal(historical.personal.stubSize, undefined);
    assert.equal(historical.personal.typography, undefined);
    assert.equal(historical.personal.assetOverlay, undefined);

    // Current version retains live personalization intact
    const currentPreview = ver.previewStubForVersion(stub, stub.versions[1]);
    assert.equal(currentPreview.personal.stubSize?.presetId, "long_8_5x2_75");
    assert.equal(currentPreview.personal.typography?.catalogVersion, "1");
    assert.equal(currentPreview.personal.assetOverlay?.assetId, "asset-1");
  });

  test("derives pending, pending review, failed, and interrupted generation candidate entries", () => {
    const stub = makeStub();
    const v1Hash = ver.versionHash(stub.versions[1]);

    const pending = ver.generationCandidateStatus(stub, {
      runId: "gen-1",
      sourceVersionId: "v1",
      phase: "pending",
      via: "sheet",
      vibe: "Risograph",
      startedAt: Date.parse("2026-10-01T10:15:00.000Z"),
      message: "Generating new art. Your current art stays in place until the result is ready.",
    });
    assert.ok(pending);
    assert.equal(pending.status, "pending");
    assert.equal(pending.badge.kind, "pending");
    assert.equal(pending.badge.label, "Pending");
    assert.equal(pending.parentHash, v1Hash);
    assert.equal(pending.context, "Remix, Risograph vibe");

    const ready = ver.generationCandidateStatus(stub, {
      runId: "gen-2",
      sourceVersionId: "v1",
      phase: "ready",
      via: "photo",
      startedAt: Date.parse("2026-10-01T10:16:00.000Z"),
      message: "New art ready, not applied.",
    });
    assert.ok(ready);
    assert.equal(ready.status, "pending");
    assert.equal(ready.badge.kind, "pending");
    assert.equal(ready.badge.label, "Pending review");
    assert.equal(ready.context, "Adding your photo");

    const failed = ver.generationCandidateStatus(stub, {
      runId: "gen-3",
      sourceVersionId: "v1",
      phase: "failed",
      via: "sheet",
      code: "provider_unavailable",
      startedAt: Date.parse("2026-10-01T10:17:00.000Z"),
      endedAt: Date.parse("2026-10-01T10:17:05.000Z"),
      message: "Art service unavailable. Your current art and edits are unchanged.",
    });
    assert.ok(failed);
    assert.equal(failed.status, "failed");
    assert.equal(failed.badge.kind, "failed");
    assert.equal(failed.badge.label, "Failed");
    assert.equal(failed.at, "2026-10-01T10:17:05.000Z");

    const interrupted = ver.generationCandidateStatus(stub, {
      runId: "gen-4",
      sourceVersionId: "missing-parent",
      phase: "interrupted",
      startedAt: Date.parse("2026-10-01T10:18:00.000Z"),
      message: "Interrupted on reload.",
    });
    assert.ok(interrupted);
    assert.equal(interrupted.status, "failed");
    assert.equal(interrupted.badge.kind, "failed");
    assert.equal(interrupted.badge.label, "Interrupted");
    assert.equal(interrupted.parentHash, null);

    for (const terminal of ["applied", "canceled", "discarded"]) {
      assert.equal(
        ver.generationCandidateStatus(stub, {
          runId: `gen-${terminal}`,
          sourceVersionId: "v1",
          phase: terminal,
          startedAt: Date.now(),
          message: "Done.",
        }),
        null,
      );
    }
    assert.equal(ver.generationCandidateStatus(stub, null), null);
  });
});

describe("GT-06A.2 / .4 fact-revision count & comparison summary", () => {
  test("counts append-only fact revisions across version timestamps and kept-fact diffs", () => {
    const stub = makeStub({
      corrections: [
        {
          id: "c1",
          factId: "date",
          kind: "correct",
          original: { value: "2024-10-12", label: "Date", source: "ticket", provenance: "simulated", confidence: 0.6 },
          corrected: { value: "2024-10-13", label: "13 Oct 2024" },
          by: "you",
          at: "2026-10-01T10:05:00.000Z",
        },
        {
          id: "c2",
          factId: "venue",
          kind: "confirm",
          original: { value: "Harbour Hall", label: "Venue", source: "page", provenance: "live", confidence: 0.7 },
          corrected: { value: "Harbour Hall", label: "Harbour Hall" },
          by: "you",
          at: "2026-10-01T10:12:00.000Z",
        },
      ],
    });
    const [v0, v1] = stub.versions;
    assert.equal(ver.factRevisionForVersion(stub, v0), 0, "v0 predates both corrections");
    assert.equal(ver.factRevisionForVersion(stub, v1), 2, "selected v1 reflects the live stub (2 corrections)");

    const diff = ver.compareFactRevisions(stub, "v0", "v1");
    assert.ok(diff);
    assert.equal(diff.fromRevision, 0);
    assert.equal(diff.toRevision, 2);
    assert.equal(diff.correctionDelta, 2);
    assert.deepEqual(
      diff.correctionsBetween.map((c) => `${c.factId}:${c.kind}`),
      ["date:correct", "venue:confirm"],
    );
    assert.deepEqual(diff.keptAdded, ["Opener: Velvet Coast"]);
    assert.deepEqual(diff.keptRemoved, ["Weather: Clear"]);
    assert.equal(diff.totalChanges, 4);
    assert.match(diff.summary, /rev 0 → rev 2/);
    assert.match(diff.summary, /2 fact updates/);
    assert.match(diff.summary, /1 kept fact added \(Opener: Velvet Coast\)/);
    assert.match(diff.summary, /1 kept fact removed \(Weather: Clear\)/);

    // Reversed comparison direction (v1 -> v0) still counts the 2 updates between them cleanly
    const revDiff = ver.compareFactRevisions(stub, "v1", "v0");
    assert.ok(revDiff);
    assert.equal(revDiff.fromRevision, 2);
    assert.equal(revDiff.toRevision, 0);
    assert.equal(revDiff.correctionDelta, 2);
    assert.deepEqual(revDiff.keptAdded, ["Weather: Clear"]);
    assert.deepEqual(revDiff.keptRemoved, ["Opener: Velvet Coast"]);
  });

  test("handles missing legacy VersionContext honestly without guessing and reports zero changes cleanly", () => {
    const stub = makeStub();
    const withoutContext = {
      ...stub,
      versions: stub.versions.map((v) => (v.id === "v0" ? { ...v, context: undefined } : v)),
    };
    const missingCtx = ver.compareFactRevisions(withoutContext, "v0", "v1");
    assert.ok(missingCtx);
    assert.equal(missingCtx.keptAdded, null);
    assert.equal(missingCtx.keptRemoved, null);
    assert.equal(missingCtx.totalChanges, 0);
    assert.match(missingCtx.summary, /not recorded for older version/);

    const same = ver.compareFactRevisions(stub, "v1", "v1");
    assert.ok(same);
    assert.equal(same.totalChanges, 0);
    assert.match(same.summary, /no fact changes between these versions/);

    assert.equal(ver.compareFactRevisions(stub, "v0", "does-not-exist"), null);
  });
});

describe("GT-06A.5 history pagination math", () => {
  const items = Array.from({ length: 12 }, (_, i) =>
    makeVersion(`v${i}`, new Date(Date.UTC(2026, 9, 1, 10, i)).toISOString()),
  );

  test("slices pages with accurate counts, indices, and navigation flags", () => {
    const p1 = ver.paginateVersions(items, 1);
    assert.equal(p1.page, 1);
    assert.equal(p1.pageSize, ver.DEFAULT_VERSION_PAGE_SIZE);
    assert.equal(p1.totalItems, 12);
    assert.equal(p1.totalPages, 3);
    assert.equal(p1.startIndex, 1);
    assert.equal(p1.endIndex, 5);
    assert.equal(p1.hasPrev, false);
    assert.equal(p1.hasNext, true);
    assert.deepEqual(p1.items.map((v) => v.id), ["v0", "v1", "v2", "v3", "v4"]);

    const p2 = ver.paginateVersions(items, 2);
    assert.equal(p2.startIndex, 6);
    assert.equal(p2.endIndex, 10);
    assert.equal(p2.hasPrev, true);
    assert.equal(p2.hasNext, true);

    const p3 = ver.paginateVersions(items, 3);
    assert.equal(p3.startIndex, 11);
    assert.equal(p3.endIndex, 12);
    assert.equal(p3.hasPrev, true);
    assert.equal(p3.hasNext, false);
    assert.deepEqual(p3.items.map((v) => v.id), ["v10", "v11"]);
  });

  test("clamps out-of-range / malformed page arguments and handles empty histories", () => {
    assert.equal(ver.paginateVersions(items, -5).page, 1);
    assert.equal(ver.paginateVersions(items, 0).page, 1);
    assert.equal(ver.paginateVersions(items, Number.NaN).page, 1);
    assert.equal(ver.paginateVersions(items, 99).page, 3);
    assert.equal(ver.paginateVersions(items, 2.9).page, 2);
    assert.equal(ver.paginateVersions(items, 1, 0).pageSize, ver.DEFAULT_VERSION_PAGE_SIZE);

    const empty = ver.paginateVersions([], 3);
    assert.equal(empty.totalItems, 0);
    assert.equal(empty.totalPages, 1);
    assert.equal(empty.startIndex, 0);
    assert.equal(empty.endIndex, 0);
    assert.equal(empty.hasPrev, false);
    assert.equal(empty.hasNext, false);
    assert.deepEqual(empty.items, []);

    assert.equal(ver.findVersionPage(items, "v0"), 1);
    assert.equal(ver.findVersionPage(items, "v5"), 2);
    assert.equal(ver.findVersionPage(items, "v11"), 3);
    assert.equal(ver.findVersionPage(items, "unknown"), 1);
  });
});

describe("GT-06A.5 non-silent cross-tab selection conflict detection & resolution", () => {
  test("detects selection change from another tab without mutating local stub and isolates other projects", () => {
    const local = makeStub({ currentVersionId: "v1" });
    const otherTabSameStub = { ...local, currentVersionId: "v0" };
    const projectB = makeStub({ id: "stub-other-project", currentVersionId: "v0" });

    // Unrelated project B changing selection causes zero conflict on local stub
    assert.equal(ver.detectCrossTabSelectionConflict(local, JSON.stringify([local, projectB])), null);

    // Malformed / empty / null / non-array payloads never throw or falsely trigger
    for (const raw of [null, "", "{bad-json", "{}", "[]", JSON.stringify([{ id: local.id, versions: [] }])]) {
      assert.equal(ver.detectCrossTabSelectionConflict(local, raw), null);
    }

    // Real cross-tab selection change on same stub is detected with both hashes intact
    const frozen = JSON.stringify(local);
    const conflict = ver.detectCrossTabSelectionConflict(local, JSON.stringify([otherTabSameStub, projectB]), 12345);
    assert.ok(conflict);
    assert.equal(JSON.stringify(local), frozen, "detecting a conflict never mutates localStub");
    assert.equal(conflict.stubId, local.id);
    assert.equal(conflict.localVersionId, "v1");
    assert.equal(conflict.localHash, ver.versionHash(local.versions[1]));
    assert.equal(conflict.remoteVersionId, "v0");
    assert.equal(conflict.remoteHash, ver.versionHash(local.versions[0]));
    assert.equal(conflict.remoteVersionAvailable, true);
    assert.equal(conflict.detectedAt, 12345);

    // Corrupt remote selection referencing a version not in versions[] is flagged unavailable
    const brokenPeer = { ...local, currentVersionId: "v-missing" };
    const brokenConflict = ver.detectCrossTabSelectionConflict(local, JSON.stringify([brokenPeer]));
    assert.ok(brokenConflict);
    assert.equal(brokenConflict.remoteVersionAvailable, false);
    assert.equal(brokenConflict.remoteHash, null);
    assert.equal(ver.adoptCrossTabSelection(local, brokenConflict), local, "refuses to adopt an unavailable version");
  });

  test("adopt and keep preserve all immutable versions, art bytes, and corrections without cross-project leakage", () => {
    const vLocalOnly = makeVersion("v-local", "2026-10-01T10:20:00.000Z", { parentId: "v1" });
    const vPeerOnly = makeVersion("v-peer", "2026-10-01T10:22:00.000Z", { parentId: "v1" });

    const local = makeStub({
      versions: [
        makeVersion("v0", "2026-10-01T10:00:00.000Z", {
          art: { kind: "procedural", seed: 1, provenance: "live", unavailable: true },
        }),
        makeStub().versions[1],
        vLocalOnly,
      ],
      currentVersionId: "v-local",
      corrections: [
        {
          id: "c-local",
          factId: "date",
          kind: "correct",
          original: { value: "2024-10-12", label: "Date", source: "s", provenance: "live", confidence: 0.6 },
          corrected: { value: "2024-10-13", label: "13 Oct" },
          by: "you",
          at: "2026-10-01T10:15:00.000Z",
        },
      ],
    });

    const peer = makeStub({
      versions: [makeStub().versions[0], makeStub().versions[1], vPeerOnly], // v0 still has its inline art on peer!
      currentVersionId: "v-peer",
      corrections: [
        {
          id: "c-peer",
          factId: "venue",
          kind: "confirm",
          original: { value: "Harbour Hall", label: "Venue", source: "s", provenance: "live", confidence: 0.7 },
          corrected: { value: "Harbour Hall", label: "Harbour Hall" },
          by: "you",
          at: "2026-10-01T10:18:00.000Z",
        },
      ],
    });

    const conflict = ver.detectCrossTabSelectionConflict(local, JSON.stringify([peer]));
    assert.ok(conflict);

    // Explicit Keep: keeps local selection, still retains peer's immutable version, corrections, and v0 art
    const kept = ver.keepCrossTabSelection(local, conflict);
    assert.equal(kept.currentVersionId, "v-local");
    assert.deepEqual(kept.versions.map((v) => v.id), ["v0", "v1", "v-local", "v-peer"]);
    assert.equal(kept.versions[0].art.kind, "image", "recovered v0 art from peer");
    assert.deepEqual(kept.corrections.map((c) => c.id), ["c-local", "c-peer"]);

    // Explicit Adopt: switches to peer's selected version while keeping local's immutable version and corrections
    const adopted = ver.adoptCrossTabSelection(local, conflict);
    assert.equal(adopted.currentVersionId, "v-peer");
    assert.deepEqual(adopted.versions.map((v) => v.id), ["v0", "v1", "v-local", "v-peer"]);
    assert.equal(adopted.versions[0].art.kind, "image", "recovered v0 art from peer");
    assert.deepEqual(adopted.corrections.map((c) => c.id), ["c-local", "c-peer"]);

    // Cross-project guard: conflict from another stub ID is refused by both adopt and keep
    const foreignStub = makeStub({ id: "stub-foreign" });
    assert.equal(ver.adoptCrossTabSelection(foreignStub, conflict), foreignStub);
    assert.equal(ver.keepCrossTabSelection(foreignStub, conflict), foreignStub);
  });

  test("handles malformed untrusted localStorage peer art.src, versions, and corrections without crashing", () => {
    const local = makeStub({ currentVersionId: "v1" });

    // Non-string art.src on remote version is treated as unavailable instead of crashing versionHash()
    const badSrcPeer = {
      ...local,
      currentVersionId: "v-bad-src",
      versions: [
        ...local.versions,
        { id: "v-bad-src", edition: "minimal", art: { kind: "image", src: 12345, seed: 5 }, createdAt: "2026-10-01T10:30:00.000Z" },
      ],
    };
    const badSrcConflict = ver.detectCrossTabSelectionConflict(local, JSON.stringify([badSrcPeer]));
    assert.ok(badSrcConflict);
    assert.equal(badSrcConflict.remoteVersionAvailable, false);
    assert.equal(badSrcConflict.remoteHash, null);
    assert.equal(ver.adoptCrossTabSelection(local, badSrcConflict), local);

    // Non-array corrections, null correction entries, and malformed peer version rows never crash adopt or keep
    const malformedPeer = {
      ...local,
      currentVersionId: "v0",
      versions: [local.versions[0], null, { id: "v-bad", edition: "minimal", art: null, createdAt: "2026-10-01T10:31:00.000Z" }],
      corrections: "not-an-array",
    };
    const conflictNonArray = ver.detectCrossTabSelectionConflict(local, JSON.stringify([malformedPeer]));
    assert.ok(conflictNonArray);
    assert.equal(conflictNonArray.remoteVersionAvailable, true);
    assert.equal(ver.adoptCrossTabSelection(local, conflictNonArray).currentVersionId, "v0");
    assert.equal(ver.keepCrossTabSelection(local, conflictNonArray).currentVersionId, "v1");

    const malformedEntriesPeer = {
      ...local,
      currentVersionId: "v0",
      corrections: [null, { id: 99 }, { id: "c-ok", factId: "date", kind: "confirm", original: { value: "2024-10-12", label: "Date" }, corrected: { value: "2024-10-12", label: "Date" }, at: "2026-10-01T10:32:00.000Z" }],
    };
    const conflictEntries = ver.detectCrossTabSelectionConflict(local, JSON.stringify([malformedEntriesPeer]));
    assert.ok(conflictEntries);
    const adoptedEntries = ver.adoptCrossTabSelection(local, conflictEntries);
    assert.equal(adoptedEntries.currentVersionId, "v0");
    assert.deepEqual(adoptedEntries.corrections.map((c) => c.id), ["c-ok"]);
  });
});
