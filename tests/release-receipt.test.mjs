import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/verify-release.mjs", import.meta.url));
const receipt = {
  schema: "ticketstub.release-verification/1", passed: true, code: "release_evidence_consistent", acceptance: "not_recorded",
  app: { revision: "a".repeat(40), tree: "b".repeat(40) },
  evaluator: { revision: "c".repeat(40), tree: "d".repeat(40) },
  manifestSha256: "e".repeat(64), historySha256: "f".repeat(64),
  requiredCases: 42, retainedRuns: 2, requiredPassedSamples: 84, evidenceItems: 0,
  modes: ["mock-only"], limits: ["Constructed mock evidence is not acceptance."],
};

function invoke(output, status = 0) {
  const dir = mkdtempSync(join(tmpdir(), "release-receipt-"));
  try {
    const executable = join(dir, "validator");
    writeFileSync(executable, `#!/bin/sh\nprintf '%s' '${output.replaceAll("'", "'\\''")}'\nexit ${status}\n`);
    chmodSync(executable, 0o700);
    return spawnSync(process.execPath, [cli, "--manifest", "unused", "--evidence-dir", "unused", "--workspace", "unused", "--python", executable], { encoding: "utf8" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function rejected(output, status = 0, code = "release_validator_protocol_invalid") {
  const result = invoke(output, status);
  assert.equal(result.status, 2);
  assert.deepEqual(JSON.parse(result.stdout), { schema: receipt.schema, passed: false, code, acceptance: "not_recorded" });
  assert.equal(result.stderr, "");
}

test("complete mock success is preserved without unexpected fields", () => {
  const input = structuredClone(receipt);
  input.unexpected = "CANARY_UNEXPECTED";
  input.app.extra = "CANARY_UNEXPECTED";
  const result = invoke(JSON.stringify(input));
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), receipt);
  assert.doesNotMatch(result.stdout, /CANARY_UNEXPECTED/);
});

test("every success field and checkout identity is required", () => {
  for (const key of Object.keys(receipt)) {
    const value = structuredClone(receipt);
    delete value[key];
    rejected(JSON.stringify(value));
  }
  for (const key of ["app", "evaluator"]) for (const field of ["revision", "tree"]) {
    const value = structuredClone(receipt);
    delete value[key][field];
    rejected(JSON.stringify(value));
  }
});

test("invalid identities, digests, counts, modes and limitations are refused", () => {
  const changes = [
    ["app", null], ["evaluator", []], ["app", { revision: "a".repeat(40), tree: "A".repeat(40) }],
    ["manifestSha256", "a".repeat(63)], ["historySha256", 3],
    ["requiredCases", 0], ["retainedRuns", -1], ["requiredPassedSamples", 83],
    ["requiredPassedSamples", 84.5], ["evidenceItems", -1], ["evidenceItems", "0"],
    ["requiredCases", Number.MAX_SAFE_INTEGER + 1], ["modes", "mock-only"], ["modes", []],
    ["modes", [null]], ["limits", []], ["limits", [""]], ["acceptance", "recorded"],
  ];
  for (const [key, invalid] of changes) rejected(JSON.stringify({ ...receipt, [key]: invalid }));
  rejected(JSON.stringify({ ...receipt, requiredCases: Number.MAX_SAFE_INTEGER, retainedRuns: 2, requiredPassedSamples: Number.MAX_SAFE_INTEGER }));
});

test("malformed JSON and contradictory process status fail without echo", () => {
  rejected('{"CANARY_UNEXPECTED":');
  rejected(JSON.stringify(receipt), 1, "release_validator_nonzero");
  rejected(JSON.stringify({ schema: receipt.schema, passed: false, code: "release_bad", acceptance: "not_recorded" }));
  rejected(JSON.stringify({ schema: receipt.schema, passed: false, code: "release_bad", acceptance: "not_recorded", extra: "CANARY_UNEXPECTED" }), 1, "release_bad");
});
