import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/summarize-ops-telemetry.mjs", import.meta.url));
const record = (name, fields, environment = "production", mode = "live") => JSON.stringify({
  schema: "ticketstub.ops/1", name, at: 1791000000000, environment, mode,
  operationId: "op_abcdefghijklmnopqrstuv", fields,
});
const lines = [
  record("agent_step", { step: "plan", outcome: "ok", source: "live", count: 3, durationMs: 0 }),
  record("agent_step", { step: "plan", outcome: "repaired", source: "rules", count: 0, durationMs: 20 }),
  record("agent_step", { step: "failure", action: "remix_art", outcome: "failed", code: "provider_unavailable" }),
  record("agent_step", { step: "failure", action: "set_fact", outcome: "rejected", code: "private_marker" }),
  record("agent_step", { step: "recovery", action: "remix_art", outcome: "applied", durationMs: 0 }),
  record("agent_step", {}),
  record("source_parse", { parser: "title", facts: 2, date: true }),
  record("agent_step", { step: "plan", count: 8 }, "preview", "live"),
  record("source_parse", { parser: "none", facts: 0 }, "preview", "live"),
  record("agent_step", { step: "recovery" }, "production", "demo"),
];
const run = (...args) => spawnSync(process.execPath, [script, ...args], { input: lines.join("\n"), encoding: "utf8" });

test("agent steps and page parses are separate scoped aggregates", () => {
  const result = run("--format=json", "--strict");
  assert.equal(result.status, 0, result.stderr);
  const s = JSON.parse(result.stdout);
  assert.equal(s.input.accepted, 10);
  assert.equal(s.agentSteps.reduce((n, g) => n + g.events, 0), 8);
  assert.equal(s.sourceParses.reduce((n, g) => n + g.parses, 0), 2);
  const plan = s.agentSteps.find((g) => g.environment === "production" && g.mode === "live" && g.step === "plan");
  assert.deepEqual(plan, { environment: "production", mode: "live", step: "plan", events: 2, outcome: { ok: 1, repaired: 1 }, action: {}, source: { live: 1, rules: 1 }, code: {}, count: { sum: 3, reportedEvents: 2 }, latencyMs: { n: 2, p50: 0, p95: 20, max: 20 } });
  const failure = s.agentSteps.find((g) => g.step === "failure");
  assert.deepEqual(failure.action, { remix_art: 1, set_fact: 1 });
  assert.deepEqual(failure.outcome, { failed: 1, rejected: 1 });
  assert.deepEqual(failure.code, { provider_unavailable: 1, other: 1 });
  assert.deepEqual(failure.count, { sum: null, reportedEvents: 0 });
  assert.deepEqual(failure.latencyMs, { n: 0, p50: null, p95: null, max: null });
  assert.equal(s.agentSteps.find((g) => g.step === null).events, 1);
  assert.deepEqual(s.sourceParses.map((g) => [g.environment, g.parser, g.parses, g.facts]), [["production", "title", 1, 2], ["preview", "none", 1, 0]]);
  const filtered = JSON.parse(run("--format=json", "--environment=production", "--mode=live").stdout);
  assert.equal(filtered.input.accepted, 7);
  assert.equal(filtered.input.filteredOut, 3);
  assert.equal(filtered.agentSteps.reduce((n, g) => n + g.events, 0), 6);
  assert.equal(filtered.sourceParses.length, 1);
});

test("text and JSON expose safe aggregates and never identifiers", () => {
  for (const args of [[], ["--format=json"]]) {
    const result = run(...args);
    assert.equal(result.status, 0);
    for (const privateValue of ["op_abcdefghijklmnopqrstuv", "private_marker"]) assert.ok(!result.stdout.includes(privateValue));
    if (!args.length) {
      assert.match(result.stdout, /Agent steps/);
      assert.match(result.stdout, /\[production\/live\] plan: events=2 .*p50=0ms/);
      assert.match(result.stdout, /count_sum=3 \(2 reporting\)/);
      assert.match(result.stdout, /action: remix_art=1 set_fact=1/);
      assert.match(result.stdout, /codes: provider_unavailable=1 other=1/);
      assert.match(result.stdout, /\[production\/live\] title: parses=1 facts=2/);
    }
  }
});

test("agent overflow remains scoped and retains its source breakdown", () => {
  const many = [];
  for (const environment of ["production", "preview", "development", "test", "unspecified"]) {
    for (const mode of ["live", "demo"]) {
      for (const step of ["plan", "result", "followup", "failure", "recovery", undefined]) {
        many.push(record("agent_step", { step, source: "rules" }, environment, mode));
      }
    }
  }
  const result = spawnSync(process.execPath, [script, "--format=json"], { input: many.join("\n"), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const groups = JSON.parse(result.stdout).agentSteps;
  assert.equal(groups.reduce((n, g) => n + g.events, 0), 60);
  assert.ok(groups.some((g) => g.step === "other"));
  assert.ok(groups.every((g) => g.source.rules === g.events));
  assert.ok(groups.length <= 60);
});
