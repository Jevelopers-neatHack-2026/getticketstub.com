import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.endsWith(".css")) return { url: "data:text/javascript,export default {}", shortCircuit: true };
    const candidates = specifier.startsWith("@/")
      ? [new URL(`../src/${specifier.slice(2)}`, import.meta.url)]
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? [new URL(specifier, context.parentURL)]
        : [];
    for (const base of candidates) {
      for (const ext of ["", ".ts", ".tsx", ".mjs", "/index.ts"]) {
        const u = new URL(`${base.href}${ext}`);
        if (existsSync(fileURLToPath(u))) return { url: u.href, shortCircuit: true };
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
  applyControlDraftToStub, buildControlApplySubmission, buildDefaultControlDraft,
  localStudioControlSchema, validateControl, validateControlDraft, validateControlSchema,
} = await import("../src/customer/studio/creative/controls.ts");
const { PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");
const { currentVersion } = await import("../src/customer/studio/types.ts");

function setup(version) {
  const stub = newStub(structuredClone(PALE_HOURS), "shape-test");
  const schema = localStudioControlSchema({ tenantId: "tenant", projectId: "project" }, "brief", {
    brief: "b1", design: currentVersion(stub).id, composition: "c1",
  }, stub);
  schema.schema_version = version;
  const draft = buildDefaultControlDraft(schema);
  draft.selections.note = "A changed note";
  return { stub, schema, draft };
}

for (const version of ["creative-controls/1.0", "creative-controls/1.1"]) {
  test(`${version}: malformed non-select options reject at every boundary without mutation`, async () => {
    const malformed = [ null, {}, "bad", [null], ["bad"], [{ value: "x", label: null }], [{ value: "x", label: "<script>" }], [{ value: {}, label: "Bad" }], [{ value: "x", label: "X", "": true }], [{ value: "x", label: "X", "": true, unexpected: true }] ];
    for (const id of ["art_seed", "foil_title", "note"]) {
      for (const options of malformed) {
        const { stub, schema, draft } = setup(version);
        const before = structuredClone(stub);
        schema.controls.find((c) => c.id === id).options = options;
        assert.equal(validateControl(schema.controls, id, draft.selections[id]).ok, false, `${id}: ${JSON.stringify(options)}`);
        for (const result of [validateControlSchema(schema), validateControlDraft(schema, draft),
          await buildControlApplySubmission(schema, draft, { actionId: "action" }),
          applyControlDraftToStub(stub, schema, draft)]) {
          assert.equal(result.ok, false, `${id}: ${JSON.stringify(options)}`);
          assert.equal(result.code, "validation");
          assert.equal("submission" in result, false);
        }
        assert.deepEqual(stub, before);
      }
    }
  });

  test(`${version}: non-select options cannot create follow-up dependencies`, () => {
    for (const id of ["art_seed", "foil_title", "note"]) {
      const { schema } = setup(version);
      schema.controls.find((c) => c.id === id).options = [{ value: "trigger", label: "Trigger" }];
      assert.equal(validateControlSchema(schema).ok, true);
      schema.follow_up_questions = [{ id: "q", label: "Question", field: "answer", route: "composition.update",
        when: { control_id: id, value: "trigger" }, required: true, locked: false,
        options: [{ value: "yes", label: "Yes" }], default_value: "yes" }];
      assert.equal(validateControlSchema(schema).ok, false);
    }
  });

  test(`${version}: integer selects and empty fact options remain valid`, async () => {
    const { schema, draft } = setup(version);
    const facts = schema.controls.find((c) => c.id === "kept_facts");
    facts.options = [];
    facts.default_value = [];
    draft.selections.kept_facts = [];
    schema.controls.find((c) => c.id === "note").options = [];
    draft.selections.title_font = 1;
    assert.equal(validateControlSchema(schema).ok, true);
    assert.equal(validateControlDraft(schema, draft).ok, true);
    assert.equal((await buildControlApplySubmission(schema, draft, { actionId: "action" })).ok, true);
  });
}

test("producer fixture and select follow-up remain supported", () => {
  const fixture = JSON.parse(readFileSync(new URL("../src/customer/studio/creative/fixtures/controls-producer-valid.json", import.meta.url), "utf8"));
  assert.equal(validateControlSchema(fixture.schema).ok, true);
});
