import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");

const version = (id, seed, createdAt, parentId) => ({
  id,
  parentId,
  edition: "researched",
  art: { kind: "procedural", seed, provenance: "simulated" },
  createdAt,
});
const correction = (id, value, at) => ({
  id,
  factId: "venue",
  kind: "correct",
  original: { value: "Old", label: "Old", source: "ticket", provenance: "live", confidence: 0.5 },
  corrected: { value, label: value },
  by: "you",
  at,
});
const at = (minute) => `2026-10-12T00:${minute}:00.000Z`;

function relatedStubs() {
  const mine = {
    id: "shared-stub",
    updatedAt: 100,
    material: "card",
    currentVersionId: "mine-later",
    versions: [version("shared", 1, at("00")), version("mine-later", 3, at("02"), "shared")],
    corrections: [correction("duplicate", "Mine", at("03")), correction("mine-only", "Mine only", at("05"))],
    photos: ["data:image/png;base64,bG9jYWw="],
  };
  const peer = {
    id: mine.id,
    updatedAt: 100,
    material: "framed",
    currentVersionId: "peer-later",
    versions: [version("shared", 2, at("00")), version("peer-later", 4, at("04"), "shared")],
    corrections: [correction("peer-only", "Peer only", at("01")), correction("duplicate", "Peer", at("03"))],
  };
  return { mine, peer };
}

for (const preferMineOnTie of [true, false]) {
  test(`conflicting histories honor ${preferMineOnTie ? "mine" : "peer"} on a tie and remain stable`, () => {
    const { mine, peer } = relatedStubs();
    const before = structuredClone({ mine, peer });
    const options = { mineIncarnation: 1, peerIncarnation: 1, preferMineOnTie, keepMinePhotos: true };
    const winner = preferMineOnTie ? mine : peer;
    const loser = preferMineOnTie ? peer : mine;
    const merged = mergePeerStub(mine, peer, options);

    assert.equal(merged.material, winner.material);
    assert.equal(merged.currentVersionId, winner.currentVersionId);
    assert.deepEqual(merged.versions, [winner.versions[0], winner.versions[1], loser.versions[1]]);
    assert.deepEqual(merged.corrections, [peer.corrections[0], winner.corrections.find((c) => c.id === "duplicate"), mine.corrections[1]]);
    assert.deepEqual(merged.photos, mine.photos);
    const mergedBefore = structuredClone(merged);
    assert.deepEqual(mergePeerStub(merged, loser, { ...options, preferMineOnTie: true }), mergedBefore);
    assert.deepEqual(merged, mergedBefore);
    assert.deepEqual({ mine, peer }, before);
  });
}

test("disjoint histories return the peer replacement without local photos or corrections", () => {
  const { mine, peer } = relatedStubs();
  peer.updatedAt = 200;
  peer.versions = [version("replacement", 5, at("04"))];
  peer.currentVersionId = "replacement";
  peer.corrections = [correction("new-only", "New", at("04"))];
  const before = structuredClone({ mine, peer });
  const options = { keepMinePhotos: true };
  const result = mergePeerStub(mine, peer, options);
  assert.deepEqual(result, peer);
  assert.equal(result.photos, undefined);
  assert.deepEqual(mergePeerStub(mine, result, options), peer);
  assert.deepEqual({ mine, peer }, before);
});

for (const newerIsMine of [true, false]) {
  test(`unequal incarnations select the ${newerIsMine ? "local" : "peer"} replacement without old history`, () => {
    const { mine: old, peer: replacement } = relatedStubs();
    replacement.updatedAt = 1;
    replacement.versions = [version("replacement", 5, at("04"))];
    replacement.currentVersionId = "replacement";
    replacement.corrections = [correction("new-only", "New", at("04"))];
    const mine = newerIsMine ? replacement : old;
    const peer = newerIsMine ? old : replacement;
    const before = structuredClone({ mine, peer });
    const options = { mineIncarnation: newerIsMine ? 2 : 1, peerIncarnation: newerIsMine ? 1 : 2, keepMinePhotos: true };
    const result = mergePeerStub(mine, peer, options);
    assert.deepEqual(result, replacement);
    assert.equal(result.photos, undefined);
    assert.deepEqual(mergePeerStub(newerIsMine ? result : mine, newerIsMine ? peer : result, options), result);
    assert.deepEqual({ mine, peer }, before);
  });
}
