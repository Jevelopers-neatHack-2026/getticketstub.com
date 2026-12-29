import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { autoMatchBulkColumns, extractRosterParticipants, buildBulkOrderQuote, SANDBOX_SHARED_ADDRESS } =
  await import("../src/customer/pages/bulk-orders.ts");
const headers = ["name", "address", "city", "state", "postal_code", "country"];
const row = ["Alex", "123 Main St", "Austin", "TX", "78701"];
const extract = (h, rows) => extractRosterParticipants(rows, autoMatchBulkColumns(h));
const quote = (participants, deliveryMode = "participant", material = "card", sharedAddress = SANDBOX_SHARED_ADDRESS) =>
  buildBulkOrderQuote({ participants, deliveryMode, material, sharedAddress, finish: "matte" });

test("missing country evidence blocks participant shipping with a row and field error", () => {
  for (const [h, r] of [
    [headers.slice(0, -1), row],
    [headers, row],
    [headers, [...row, ""]],
    [headers, [...row, "   "]],
  ]) {
    const participants = extract(h, [r]);
    assert.equal(participants[0].address.country, "");
    const result = quote(participants);
    assert.equal(result.valid, false);
    assert.deepEqual(result.shipments, []);
    assert.equal(result.rowErrors.length, 1);
    assert.equal(result.rowErrors[0].rowId, "row_1");
    assert.equal(result.rowErrors[0].reason, "missing_fields");
    assert.ok(result.rowErrors[0].fields.includes("country"));
  }
});

test("explicit aliases are preserved and normalized only in valid shipment destinations", () => {
  const participants = extract(headers, [
    [...row, " U.S.A. "],
    ["Blair", "10 High St", "London", "", "EC1R 0DP", "United Kingdom"],
  ]);
  assert.deepEqual(participants.map(p => p.address.country), ["U.S.A.", "United Kingdom"]);
  const before = structuredClone(participants);
  const result = quote(participants);
  assert.equal(result.valid, true);
  assert.deepEqual(result.shipments.map(s => s.destination.country), ["US", "GB"]);
  assert.deepEqual(participants, before);
});

test("unsupported and missing countries remain correctable across exclusions and mode changes", () => {
  const participants = extract(headers, [[...row, "US"], [...row, "Japan"], row]);
  const before = structuredClone(participants);
  const blocked = quote(participants);
  assert.equal(blocked.valid, false);
  assert.deepEqual(blocked.shipments, []);
  assert.deepEqual(blocked.rowErrors.map(e => [e.rowId, e.reason, e.fields]), [
    ["row_2", "unsupported_destination", ["country"]],
    ["row_3", "missing_fields", ["country"]],
  ]);
  const excluded = participants.map((p, i) => ({ ...p, included: i === 0 }));
  const allowed = quote(excluded);
  assert.equal(allowed.valid, true);
  assert.equal(allowed.excludedCount, 2);
  assert.deepEqual(allowed.shipments[0].participantRowIds, ["row_1"]);
  const shared = quote(participants, "shared");
  assert.equal(shared.valid, true);
  assert.deepEqual(shared.shipments[0].participantRowIds, ["row_1", "row_2", "row_3"]);
  const invalidShared = quote(participants, "shared", "card", { ...SANDBOX_SHARED_ADDRESS, country: "" });
  assert.equal(invalidShared.valid, false);
  assert.ok(invalidShared.sharedAddressError.fields.includes("country"));
  assert.deepEqual(invalidShared.shipments, []);
  for (const mode of ["shared", "participant"]) {
    const digital = quote(participants, mode, "digital", { ...SANDBOX_SHARED_ADDRESS, country: "" });
    assert.equal(digital.valid, true);
    assert.equal(digital.shippingMinor, 0);
  }
  assert.deepEqual(quote(participants).rowErrors, blocked.rowErrors);
  assert.deepEqual(participants, before);
});
