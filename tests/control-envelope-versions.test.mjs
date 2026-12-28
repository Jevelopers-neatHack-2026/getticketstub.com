import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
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

const { validateControlSchema, validateDesignControlEnvelope, validateDesignControlSchema } =
  await import("../src/customer/studio/creative/controls.ts");
const fixture = (name) => JSON.parse(readFileSync(new URL(`../src/customer/studio/creative/fixtures/${name}`, import.meta.url), "utf8"));
const pair = () => ({
  envelope: fixture("design-control-schema.json"),
  schema: fixture("controls-producer-valid.json").schema,
});
const options = { requireRealHash: true };

function rejected(result, code) {
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
  assert.equal(result.schema, undefined);
  assert.equal("schema" in result, false);
}

test("fixture versions bind by key, independent of key order", async () => {
  const { envelope, schema } = pair();
  assert.equal(validateDesignControlEnvelope(envelope, options).ok, true);
  assert.equal(validateControlSchema(schema).ok, true);
  const bound = await validateDesignControlSchema(envelope, schema, options);
  assert.equal(bound.ok, true);
  assert.deepEqual(bound.schema, schema);

  const { brief, design, composition } = envelope.expected_versions;
  const reordered = { ...envelope, expected_versions: { composition, design, brief } };
  const result = await validateDesignControlSchema(reordered, schema, options);
  assert.equal(result.ok, true);
  assert.deepEqual(result.schema, schema);
});

test("each independently changed outer expected version is stale", async () => {
  const { envelope, schema } = pair();
  for (const key of ["brief", "design", "composition"]) {
    const changed = { ...envelope, expected_versions: { ...envelope.expected_versions, [key]: `${key}_v2` } };
    assert.equal(validateDesignControlEnvelope(changed, options).ok, true, key);
    rejected(await validateDesignControlSchema(changed, schema, options), "stale_version");
  }
});

test("missing or extra expected version fields fail validation on either side", async () => {
  const { envelope, schema } = pair();
  for (const side of ["envelope", "schema"]) {
    for (const key of ["brief", "design", "composition", "extra"]) {
      const original = side === "envelope" ? envelope : schema;
      const versions = { ...original.expected_versions };
      if (key === "extra") versions.extra = "extra_v1";
      else delete versions[key];
      const changed = { ...original, expected_versions: versions };
      const result = side === "envelope"
        ? await validateDesignControlSchema(changed, schema, options)
        : await validateDesignControlSchema(envelope, changed, options);
      rejected(result, "validation");
    }
  }
});

test("individually supported but inconsistent control schema versions are rejected", async () => {
  const { envelope, schema } = pair();
  const changed = { ...envelope, control_schema_version: "1.0" };
  assert.equal(validateDesignControlEnvelope(changed, options).ok, true);
  assert.equal(validateControlSchema(schema).ok, true);
  rejected(await validateDesignControlSchema(changed, schema, options), "unsupported_version");
});

test("envelope and inner project scopes must agree without an expected scope", async () => {
  const { envelope, schema } = pair();
  for (const field of ["tenant_id", "project_id"]) {
    const changed = { ...envelope, [field]: `other_${field}` };
    assert.equal(validateDesignControlEnvelope(changed, options).ok, true);
    assert.equal(validateControlSchema(schema).ok, true);
    rejected(await validateDesignControlSchema(changed, schema, options), "validation");
  }
});
