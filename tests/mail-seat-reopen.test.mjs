import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { buildMailReviewBatch, setAllMailSelection, toggleMailCandidate, updateMailCandidate, markBatchQueued } = await import("../src/customer/start/mail-intake.ts");
const { newStub } = await import("../src/customer/studio/fixtures.ts");

const url = "https://example.com/show";
const candidate = (id, seat, extra = {}) => ({
  id, sourceRef: `synthetic:${id}`, sourceType: "link", providerMessageLabel: "Order",
  title: "Example Show", dateISO: "2026-09-20", venue: "Example Hall", seat,
  eventUrl: url, confidence: 1, needsReview: false, ...extra,
});
const stub = (id, seat, extra = {}) => newStub({
  type: "concert", title: "Example Show", dateISO: "2026-09-20", venue: "Example Hall",
  sourceUrl: url, seat, facts: [], ...extra,
}, id);

for (const reverse of [false, true]) {
  test(`seat matches and appended page state with wall ${reverse ? "reversed" : "forward"}`, () => {
    const wall = [stub("saved-a", " Row 1   Seat A "), stub("saved-b", "Row 1 Seat B")];
    if (reverse) wall.reverse();
    let batch = buildMailReviewBatch([candidate("a", "row 1 seat a")], wall);
    assert.equal(batch.existingCount, 1);
    batch = toggleMailCandidate(batch, "a");
    batch = buildMailReviewBatch([
      candidate("a", "row 1 seat a"), candidate("b", "ROW 1 SEAT B"),
      candidate("b-copy", " row 1  seat b "), candidate("c", "Row 1 Seat C"),
    ], wall, batch);
    assert.deepEqual(batch.rows.map((r) => r.id), ["a", "b", "c"]);
    assert.deepEqual(batch.rows.map((r) => r.existingStubId), ["saved-a", "saved-b", undefined]);
    assert.deepEqual(batch.rows.map((r) => r.selected), [false, true, true]);
    assert.equal(batch.existingCount, 2);
    assert.equal(batch.duplicateCount, 1);
    batch = setAllMailSelection(batch, true);
    assert.deepEqual(batch.rows.map((r) => r.selected), [true, true, true]);
  });
}

test("same-night fallback respects seats and prefers an exact seat over URL legacy", () => {
  const wall = [stub("legacy", undefined), stub("wrong", "B", { sourceUrl: undefined }), stub("right", " A ", { sourceUrl: undefined })];
  assert.equal(buildMailReviewBatch([candidate("a", "a")], wall).rows[0].existingStubId, "right");
  assert.equal(buildMailReviewBatch([candidate("c", "C")], [wall[1]]).rows[0].existingStubId, undefined);
});

test("legacy seatless matches only when the matching wall entry is unambiguous", () => {
  const legacy = stub("legacy", undefined);
  const a = stub("a", "A");
  const b = stub("b", "B");
  assert.equal(buildMailReviewBatch([candidate("explicit", "A")], [legacy]).rows[0].existingStubId, "legacy");
  assert.equal(buildMailReviewBatch([candidate("unknown", undefined)], [a]).rows[0].existingStubId, "a");
  assert.equal(buildMailReviewBatch([candidate("unknown", undefined)], [a, b]).rows[0].existingStubId, undefined);
  assert.equal(buildMailReviewBatch([candidate("explicit", "C")], [legacy, a]).rows[0].existingStubId, undefined);
});

test("editing a seat removes the stale match before the row is queued", () => {
  let batch = buildMailReviewBatch([candidate("a", "A")], [stub("saved-a", "A")]);
  assert.equal(batch.rows[0].existingStubId, "saved-a");
  batch = updateMailCandidate(batch, "a", { seat: "B" });
  assert.equal(batch.existingCount, 0);
  assert.equal(batch.rows[0].existingStubId, undefined);
  assert.equal(batch.rows[0].existingStubTitle, undefined);
  assert.equal(batch.rows[0].selected, true);
  batch = markBatchQueued(batch, ["a"]);
  assert.equal(batch.rows[0].status, "queued");
  assert.equal(batch.rows[0].existingStubId, undefined);
});
