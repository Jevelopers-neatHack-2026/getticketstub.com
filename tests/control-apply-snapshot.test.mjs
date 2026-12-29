import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    const candidates = specifier.startsWith("@/")
      ? [new URL(`../src/${specifier.slice(2)}`, import.meta.url)]
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? [new URL(specifier, context.parentURL)]
        : [];
    for (const base of candidates) {
      for (const ext of ["", ".ts", ".tsx", ".mjs", "/index.ts"]) {
        const url = new URL(`${base.href}${ext}`);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  buildControlApplySubmission,
  buildDefaultControlDraft,
  canonicalSha256Hex,
  controlSchemaHash,
  studioControlSchema,
  validateControlSchema,
} = await import("../src/customer/studio/creative/controls.ts");
const { PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");
const { currentVersion } = await import("../src/customer/studio/types.ts");

function reverseObjectKeys(value) {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseObjectKeys(item)]));
  }
  return value;
}

test("Apply snapshots mixed changes and commitments before asynchronous hashing", async () => {
  const stub = newStub(structuredClone(PALE_HOURS), "snapshot-test");
  const schema = studioControlSchema(
    { tenantId: "tenant-1", projectId: "project-1" },
    "brief-1",
    { brief: "b1", design: currentVersion(stub).id, composition: "c1" },
    stub,
  );
  assert.equal(validateControlSchema(schema, { requireStudioAllowlist: true }).ok, true);
  const draft = buildDefaultControlDraft(schema);
  assert.ok(draft.selections.kept_facts.length > 0);
  draft.selections.kept_facts = draft.selections.kept_facts.slice(1);
  draft.selections.art_seed = (draft.selections.art_seed + 1) % 1000;
  const expectedSchema = structuredClone(schema);
  const expectedDraft = structuredClone(draft);
  const options = { actionId: "apply-1", requireStudioAllowlist: true };

  const pending = buildControlApplySubmission(schema, draft, options);
  draft.selections.kept_facts.push("mutated-after-call");
  draft.selections.art_seed = -1;
  draft.answers.extra = "mutated";
  schema.expected_versions.brief = "changed-brief";
  schema.expected_versions.design = "changed-design";
  schema.expected_versions.composition = "changed-composition";
  const built = await pending;
  assert.equal(built.ok, true);
  const submission = built.submission;
  assert.deepEqual(submission.draft, expectedDraft);
  assert.deepEqual(submission.expected_versions, expectedSchema.expected_versions);
  assert.equal(submission.tenant_id, expectedSchema.tenant_id);
  assert.equal(submission.project_id, expectedSchema.project_id);
  assert.equal(submission.brief_id, expectedSchema.brief_id);
  assert.equal(submission.schema_version, expectedSchema.schema_version);
  assert.equal(submission.action_version, "creative-apply/1.1");
  assert.equal(submission.action_id, "apply-1");
  assert.equal(submission.intent, "apply");
  assert.equal(submission.approval, false);
  assert.equal(submission.purchase, false);
  const kept = expectedSchema.controls.find((control) => control.id === "kept_facts");
  const seed = expectedSchema.controls.find((control) => control.id === "art_seed");
  assert.deepEqual(submission.compositionChanges, [{
    controlId: "kept_facts", field: "kept_fact_ids", route: "composition.update",
    value: expectedDraft.selections.kept_facts, previousValue: kept.default_value,
  }]);
  assert.deepEqual(submission.artworkChanges, [{
    controlId: "art_seed", field: "seed", route: "artwork.edit",
    value: expectedDraft.selections.art_seed, previousValue: seed.default_value,
  }]);
  assert.equal(submission.control_schema_hash, await controlSchemaHash(expectedSchema));
  assert.equal(submission.draft_hash, await canonicalSha256Hex(expectedDraft));

  const reordered = await buildControlApplySubmission(reverseObjectKeys(expectedSchema), reverseObjectKeys(expectedDraft), options);
  assert.equal(reordered.ok, true);
  assert.deepEqual(reordered.submission, submission);
});

test("Apply rejects an invalid draft with a field error and no submission", async () => {
  const stub = newStub(structuredClone(PALE_HOURS), "snapshot-invalid");
  const schema = studioControlSchema(
    { tenantId: "tenant-1", projectId: "project-1" }, "brief-1",
    { brief: "b1", design: currentVersion(stub).id, composition: "c1" }, stub,
  );
  const draft = buildDefaultControlDraft(schema);
  draft.selections.art_seed = -1;
  const result = await buildControlApplySubmission(schema, draft, { actionId: "apply-2", requireStudioAllowlist: true });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_value");
  assert.ok(result.fieldErrors.art_seed);
  assert.equal(Object.hasOwn(result, "submission"), false);
});
