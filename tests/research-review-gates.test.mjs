import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const fx = await import("../src/customer/studio/facts/corrections.ts");
const { NEATHACK, PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");

test("requiredBlockers gates unresolved date/venue/title while allowing optional unknown facts", () => {
  const hack = newStub(structuredClone(NEATHACK), "nh-gate");
  assert.deepEqual(fx.requiredBlockers(hack).map((q) => q.factId), ["venue"]);
  assert.match(fx.blockerMessage(fx.requiredBlockers(hack)) ?? "", /Confirm the venue in Facts/);

  const resolvedHack = fx.applyCorrection(hack, { factId: "venue", value: "Online" });
  assert.deepEqual(fx.requiredBlockers(resolvedHack), []);
  assert.equal(fx.blockerMessage(fx.requiredBlockers(resolvedHack)), null);
  // Optional pending facts remain unknown without blocking remix/print.
  assert.ok(resolvedHack.event.facts.some((f) => f.id === "teams" && f.provenance === "pending"));

  const missingAll = {
    ...hack,
    event: {
      ...hack.event,
      title: "   ",
      dateISO: undefined,
      venue: undefined,
      facts: [
        { id: "date", label: "Date", value: "pending", source: "page", confidence: 0.4, alternatives: ["2026-10-10", "2026-10-11"], provenance: "pending" },
        { id: "venue", label: "Venue", value: "pending", source: "page", confidence: 0.4, provenance: "pending" },
      ],
    },
  };
  assert.deepEqual(fx.requiredBlockers(missingAll).map((q) => q.factId), ["date", "venue", "title"]);
  assert.match(fx.blockerMessage(fx.requiredBlockers(missingAll)) ?? "", /date, venue and title/);

  // Undoing a resolved required blocker re-engages the gate.
  const undone = fx.undoCorrection(resolvedHack, "venue");
  assert.deepEqual(fx.requiredBlockers(undone).map((q) => q.factId), ["venue"]);

  // PALE_HOURS retains a valid dateISO and venue alongside its date alternatives question.
  const pale = newStub(structuredClone(PALE_HOURS), "pale-gate");
  assert.deepEqual(fx.requiredBlockers(pale), []);
  assert.deepEqual(fx.openQuestions(pale).map((q) => q.factId), ["date"]);
});

test("verify:product --suite research-review --mode fixture aliases review and passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "gt05-research-review-"));
  try {
    const res = spawnSync(
      process.execPath,
      ["scripts/verify-product.mjs", "--suite", "research-review", "--mode", "fixture", "--evidence-dir", dir],
      { cwd: process.cwd(), encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /review \(fixture\):/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
