import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runAllProductSuites } from "../scripts/lib/product-suite-all.mjs";

const source = { gitSha: "a".repeat(40), gitDirty: false, node: process.version };
const guard = (name) => ({ name, ok: true });
const script = (name, extra = {}) => ({ name, command: `node ${name}`, ok: true, exitCode: 0, passed: 2, failed: 0, skipped: 0, ...extra });

async function run(t, middleSteps, counts) {
  const root = mkdtempSync(join(tmpdir(), "step-count-control-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const report = await runAllProductSuites({
    root, dispatcher: "dispatcher.mjs", evidenceDir: join(root, "evidence"),
    suites: ["first", "middle", "last"], getSource: () => source, log() {},
    runChild: async ({ suite, directory }) => {
      calls.push(suite);
      const steps = suite === "middle" ? middleSteps : [guard("fixture mode refuses outbound network"), guard("product"), guard("no outbound network attempted")];
      const receipt = { suite, mode: "fixture", ...source, exitCode: 0, blockedNetwork: [], steps, counts: suite === "middle" ? counts : { passed: 3, failed: 0, skipped: 0 } };
      writeFileSync(join(directory, `${suite}-2026-10-13T00-00-00-000Z.json`), JSON.stringify(receipt));
      return { exitCode: 0, signal: null };
    },
  });
  return { report, calls, stored: JSON.parse(readFileSync(report.file)) };
}

const guards = () => [guard("fixture mode refuses outbound network"), guard("no outbound network attempted")];
const stepsWith = (step) => [guards()[0], script("good"), step, guards()[1]];

for (const [label, step, passed] of [
  ["empty script beside a passing script", script("empty", { passed: 0 }), 4],
  ["script missing all counters", { name: "empty", command: "node empty", ok: true, exitCode: 0 }, 5],
  ["script with partial counters", { name: "partial", command: "node partial", ok: true, exitCode: 0, passed: 1 }, 5],
  ["script without exit status", { name: "missing-exit", command: "node missing-exit", ok: true, passed: 1, failed: 0, skipped: 0 }, 5],
  ["script with null exit status", script("null-exit", { exitCode: null }), 6],
  ...["passed", "failed", "skipped"].map((key) => [`script with null ${key}`, script("null", { [key]: null }), key === "passed" ? 5 : 6]),
  ["simple step with a partial counter", { name: "partial", ok: true, failed: 0 }, 5],
  ["simple step with null counter", { name: "null", ok: true, passed: null }, 5],
]) {
  test(`rejects ${label} and retains later leaves`, async (t) => {
    const { report, calls, stored } = await run(t, stepsWith(step), { passed, failed: 0, skipped: 0 });
    assert.equal(report.exitCode, 1);
    assert.equal(report.passed, false);
    assert.deepEqual(calls, ["first", "middle", "last"]);
    assert.equal(stored.results[1].suite, "middle");
    assert.ok(stored.results[1].faults.length > 0);
    assert.deepEqual(stored.results[2].faults, []);
  });
}

for (const [label, patch] of [["null", { passed: null }], ["negative", { failed: -1 }], ["partial", { skipped: 0 }], ["zero passes", { passed: 0, failed: 0, skipped: 0 }]]) {
  test(`rejects guard with ${label} counts`, async (t) => {
    const [first, last] = guards();
    Object.assign(first, patch);
    const { report } = await run(t, [first, script("good"), last], { passed: label === "zero passes" ? 3 : 4, failed: 0, skipped: 0 });
    assert.equal(report.exitCode, 1);
    assert.ok(report.results[1].faults.length > 0);
    assert.deepEqual(report.results[2].faults, []);
  });
}

test("accepts coherent command results and implicit boolean checks", async (t) => {
  const { report } = await run(t, [guards()[0], script("good"), guard("simple product"), guards()[1]], { passed: 5, failed: 0, skipped: 0 });
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.results[1].faults, []);
});
