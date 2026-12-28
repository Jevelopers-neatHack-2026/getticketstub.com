import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import "./analytics-hooks.mjs";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (spec === "next/server") return next("next/server.js", ctx);
    return next(spec, ctx);
  },
});

const { connectMailbox, disconnectMailbox, scanMailbox } = await import("../src/server/mail-intake.ts");

test("scan progress is cumulative across pages and counts messages, not candidates", () => {
  const account = `fixture-${randomUUID()}`;
  connectMailbox(account);
  try {
    const single = scanMailbox(account, { range: "all", pageSize: 10 });
    const candidates = [];
    const progress = [];
    let cursor;
    do {
      const page = scanMailbox(account, { range: "all", pageSize: 1, cursor });
      candidates.push(...page.candidates);
      progress.push([page.scannedMessages, page.excludedUnrelated]);
      assert.equal(page.totalMatchedMessages, 9);
      cursor = page.nextCursor ?? undefined;
      if (!cursor) {
        assert.equal(page.partial, false);
        assert.equal(page.completenessNote, single.completenessNote);
        assert.deepEqual([page.scannedMessages, page.excludedUnrelated], [single.scannedMessages, single.excludedUnrelated]);
      }
    } while (cursor);
    assert.deepEqual(progress, [[1, 0], [2, 0], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1], [9, 1], [11, 2]]);
    for (let i = 1; i < progress.length; i++) {
      assert.ok(progress[i][0] >= progress[i - 1][0]);
      assert.ok(progress[i][1] >= progress[i - 1][1]);
    }
    assert.deepEqual(candidates, single.candidates);
    assert.equal(single.scannedMessages, 11);
    assert.equal(single.excludedUnrelated, 2);
    assert.match(single.completenessNote, /all 9 matching messages.*2 unrelated messages skipped/);
    assert.equal(candidates.length, 10);
  } finally {
    disconnectMailbox(account);
  }
});

test("scan limit stops at the actual boundary and ranges start independently", () => {
  const account = `fixture-${randomUUID()}`;
  connectMailbox(account, { scenario: "partial" });
  try {
    const first = scanMailbox(account, { range: "all", pageSize: 4 });
    assert.deepEqual([first.scannedMessages, first.excludedUnrelated, first.totalMatchedMessages], [2, 0, 9]);
    assert.equal(first.scanLimitReached, true);
    assert.equal(first.nextCursor, null);
    assert.match(first.completenessNote, /after 2 of 9 matching messages/);
    const later = scanMailbox(account, { range: "all", cursor: "1", pageSize: 4 });
    assert.deepEqual([later.scannedMessages, later.excludedUnrelated], [4, 1]);
    assert.equal(later.scanLimitReached, true);
    assert.equal(later.nextCursor, null);
    assert.match(later.completenessNote, /after 3 of 9 matching messages/);

    connectMailbox(account);
    const allFirst = scanMailbox(account, { range: "all", pageSize: 1 });
    const shortFirst = scanMailbox(account, { range: "30d", pageSize: 1 });
    assert.deepEqual([allFirst.scannedMessages, allFirst.excludedUnrelated], [1, 0]);
    assert.deepEqual([shortFirst.scannedMessages, shortFirst.excludedUnrelated, shortFirst.totalMatchedMessages], [1, 0, 4]);
    const shortFull = scanMailbox(account, { range: "30d", pageSize: 10 });
    assert.deepEqual([shortFull.scannedMessages, shortFull.excludedUnrelated, shortFull.totalMatchedMessages], [5, 1, 4]);
    assert.match(shortFull.completenessNote, /all 4 matching messages.*1 unrelated messages skipped/);
  } finally {
    disconnectMailbox(account);
  }
});
