import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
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
        if (statSync(fileURLToPath(u), { throwIfNoEntry: false })?.isFile()) return { url: u.href, shortCircuit: true };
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

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const {
  ALLOWLISTED_CONTROL_KINDS,
  ALLOWLISTED_CONTROL_ROUTES,
  NOTE_MAX_LENGTH,
  SEED_MAX,
  activeFollowUpQuestions,
  applyControlDraftToStub,
  buildControlApplySubmission,
  buildDefaultControlDraft,
  controlSchemaHash,
  localStudioControlSchema,
  localStudioControls,
  studioControlSchema,
  studioControls,
  toDesignControlSchema,
  validateAgentActionAgainstControls,
  validateControl,
  validateControlDraft,
  validateControlSchema,
  validateDesignControlEnvelope,
  validateDesignControlSchema,
} = await import("../src/customer/studio/creative/controls.ts");
const { DesignControlsPanel, submitDesignControlsApply } = await import("../src/customer/studio/creative/DesignControlsPanel.tsx");
const { PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");
const { currentVersion } = await import("../src/customer/studio/types.ts");
const { CURATED_FONT_CATALOG_VERSION } = await import("../src/customer/studio/stub/fonts.ts");

const fx = (name) => JSON.parse(readFileSync(join(process.cwd(), "src/customer/studio/creative/fixtures", name), "utf8"));

const makeStub = (overrides = {}) => {
  const s = newStub(structuredClone(PALE_HOURS), "dc-test");
  return { ...s, ...overrides };
};

const scope = { tenantId: "tenant-1", projectId: "project-1" };
const makeEnvelope = (schema, hash, overrides = {}) => ({
  ...toDesignControlSchema(
    schema,
    {
      event_id: "event-dc-1",
      correlation_id: "corr-dc-1",
      producer: "ticketstub-studio",
      occurred_at: "2026-10-10T12:00:00.000Z",
      ingested_at: "2026-10-10T12:00:00.000Z",
      environment: "test",
      billing_mode: "simulated",
      source_refs: ["source:event-page"],
    },
    hash,
  ),
  ...overrides,
});

const stubController = (phase, code) => ({
  subscribe: () => () => {},
  version: () => 0,
  get: () => null,
  cancel: () => {},
  apply: () => null,
  discard: () => {},
  canRetry: () => false,
  retry: () => null,
  start: async () => ({
    started: true,
    op: {
      runId: "gen-test-1",
      stubId: "dc-test",
      sourceVersionId: "v-1",
      sourceRevision: 1,
      via: "sheet",
      phase,
      ...(code ? { code } : {}),
      startedAt: 1,
      endedAt: 2,
      message: `Mock ${phase} outcome.`,
    },
  }),
});

test("studioControlSchema + DesignControlSchema validate deterministically with real sha256 hash", async () => {
  const stub = makeStub();
  const cur = currentVersion(stub);
  const schema = studioControlSchema(scope, "brief-dc-test", { brief: "b1", design: cur.id, composition: "c1" }, stub);
  const hash = await controlSchemaHash(schema);
  const env = makeEnvelope(schema, hash);

  const innerRes = validateControlSchema(schema, { requireStudioAllowlist: true });
  assert.equal(innerRes.ok, true);
  assert.equal(innerRes.schema.approval, false);
  assert.equal(innerRes.schema.purchase, false);
  assert.equal(innerRes.schema.submit_intent, "apply");
  for (const c of innerRes.schema.controls) {
    assert.ok(ALLOWLISTED_CONTROL_KINDS.includes(c.kind));
    assert.ok(ALLOWLISTED_CONTROL_ROUTES.includes(c.route));
  }

  const bound = await validateDesignControlSchema(env, schema, {
    requireRealHash: true,
    expectedScope: scope,
    requireStudioAllowlist: true,
  });
  assert.equal(bound.ok, true);

  // Fixture compatibility with creative-engine's controls-producer-valid.json (has follow_up_questions)
  const ctlFx = fx("controls-producer-valid.json");
  const envFx = fx("design-control-schema.json");
  const fxBound = await validateDesignControlSchema(envFx, ctlFx.schema, { requireRealHash: true });
  assert.equal(fxBound.ok, true);
});

test("unsupported schema versions, privileged authority flags, and unknown/privileged controls fail closed", async () => {
  const stub = makeStub();
  const cur = currentVersion(stub);
  const valid = studioControlSchema(scope, "brief-dc-test", { brief: "b1", design: cur.id, composition: "c1" }, stub);

  // Unsupported versions
  for (const ver of ["creative-controls/2.0", "creative-controls/0.9", "1.1", "", null, 11]) {
    const res = validateControlSchema({ ...valid, schema_version: ver });
    assert.equal(res.ok, false);
    assert.equal(res.code, "unsupported_version");
  }

  // Approval/purchase authority escalation rejected
  assert.equal(validateControlSchema({ ...valid, approval: true }).ok, false);
  assert.equal(validateControlSchema({ ...valid, purchase: true }).ok, false);
  assert.equal(validateControlSchema({ ...valid, submit_intent: "purchase" }).code, "invalid_intent");
  assert.equal(validateControlSchema({ ...valid, extra_admin_flag: true }).code, "validation");

  // Disallowed control kinds (script/html/iframe/payment)
  for (const badKind of ["script", "html", "iframe", "eval", "payment", "approve"]) {
    const tampered = {
      ...valid,
      controls: [...valid.controls, { id: "bad", label: "Bad", kind: badKind, value_type: "string", field: "x", route: "composition.update", default_value: "", locked: false }],
    };
    const res = validateControlSchema(tampered);
    assert.equal(res.ok, false);
    assert.equal(res.code, "unknown_control");
  }

  // Unknown control ID / mismatched studio field when requireStudioAllowlist is true
  const unknownCtrl = {
    ...valid,
    controls: [...valid.controls, { id: "price_override", label: "Price", kind: "range", value_type: "integer", field: "price_minor", route: "composition.update", min: 0, max: 100, default_value: 0, locked: false }],
  };
  assert.equal(validateControlSchema(unknownCtrl, { requireStudioAllowlist: true }).code, "unknown_control");

  // Disallowed route
  const badRoute = {
    ...valid,
    controls: valid.controls.map((c) => (c.id === "note" ? { ...c, route: "order.authorize" } : c)),
  };
  assert.equal(validateControlSchema(badRoute).ok, false);
});

test("malformed markup, script injection, prototype pollution, getters, and invalid ranges are rejected", async () => {
  const stub = makeStub();
  const cur = currentVersion(stub);
  const valid = studioControlSchema(scope, "brief-dc-test", { brief: "b1", design: cur.id, composition: "c1" }, stub);

  // Script/HTML markup in labels, options, defaults
  const xssLabel = {
    ...valid,
    controls: valid.controls.map((c) => (c.id === "note" ? { ...c, label: "<script>alert(1)</script>" } : c)),
  };
  assert.equal(validateControlSchema(xssLabel).ok, false);

  const xssUri = {
    ...valid,
    controls: valid.controls.map((c) => (c.id === "note" ? { ...c, default_value: "javascript:alert(1)" } : c)),
  };
  assert.equal(validateControlSchema(xssUri).ok, false);

  // Invalid ranges: min > max, non-integer bounds, default outside range
  const invertedRange = {
    ...valid,
    controls: valid.controls.map((c) => (c.id === "art_seed" ? { ...c, min: 100, max: 10, default_value: 50 } : c)),
  };
  assert.equal(validateControlSchema(invertedRange).code, "validation");

  const missingBounds = {
    ...valid,
    controls: valid.controls.map((c) => (c.id === "art_seed" ? { ...c, min: undefined, max: undefined } : c)),
  };
  assert.equal(validateControlSchema(missingBounds).code, "validation");

  const outOfRangeDefault = {
    ...valid,
    controls: valid.controls.map((c) => (c.id === "art_seed" ? { ...c, default_value: SEED_MAX + 1 } : c)),
  };
  assert.equal(validateControlSchema(outOfRangeDefault).code, "invalid_value");

  // Getter trap & prototype pollution
  const getterTrap = { ...valid };
  Object.defineProperty(getterTrap, "controls", {
    enumerable: true,
    get() {
      throw new Error("should not invoke getter");
    },
  });
  assert.equal(validateControlSchema(getterTrap).code, "validation");

  const protoPayload = JSON.parse('{"schema_version":"creative-controls/1.1","__proto__":{"polluted":true}}');
  assert.equal(validateControlSchema(protoPayload).code, "validation");

  // Envelope hash mismatch / scope mismatch / unsupported envelope version
  const hash = await controlSchemaHash(valid);
  const badHashEnv = makeEnvelope(valid, `sha256:${"f".repeat(64)}`);
  assert.equal((await validateDesignControlSchema(badHashEnv, valid, { requireRealHash: true })).code, "stale_schema");

  const badVerEnv = makeEnvelope(valid, hash, { schema_version: "2.0" });
  assert.equal((await validateDesignControlSchema(badVerEnv, valid)).code, "unsupported_version");

  const badScopeEnv = makeEnvelope(valid, hash);
  assert.equal((await validateDesignControlSchema(badScopeEnv, valid, { expectedScope: { tenantId: "other", projectId: "project-1" } })).code, "validation");
  assert.equal(validateDesignControlEnvelope(makeEnvelope(valid, "PENDING_hash"), { requireRealHash: true }).code, "validation");
});

test("validateControl rejects out-of-range, non-integer, markup, unknown, and locked controls", () => {
  const stub = makeStub();
  const controls = studioControls(stub);
  assert.equal(validateControl(controls, "art_seed", 42).ok, true);
  assert.equal(validateControl(controls, "art_seed", -1).code, "invalid_value");
  assert.equal(validateControl(controls, "art_seed", SEED_MAX + 1).code, "invalid_value");
  assert.equal(validateControl(controls, "art_seed", 1.5).code, "invalid_value");
  assert.equal(validateControl(controls, "art_seed", Number.NaN).code, "invalid_value");
  assert.equal(validateControl(controls, "note", "<b>hi</b>").code, "invalid_value");
  assert.equal(validateControl(controls, "note", "a\u0000b").code, "invalid_value");
  assert.equal(validateControl(controls, "note", "x".repeat(NOTE_MAX_LENGTH + 1)).code, "invalid_value");
  assert.equal(validateControl(controls, "nonexistent", "x").code, "unknown_control");
  assert.equal(validateControl(controls, "toString", "x").code, "unknown_control");

  // Locked typography field refuses mutation
  const lockedStub = makeStub({
    personal: {
      ...stub.personal,
      typography: {
        catalogVersion: CURATED_FONT_CATALOG_VERSION,
        fields: { title: { familyId: "oswald", fontVersion: CURATED_FONT_CATALOG_VERSION, sizePt: 16 } },
        lockedFields: ["title"],
      },
    },
  });
  const lockedControls = studioControls(lockedStub);
  assert.equal(validateControl(lockedControls, "title_font", 1).code, "locked");
  assert.equal(validateControl(lockedControls, "title_font_family", "fraunces").code, "locked");
  assert.equal(validateControl(lockedControls, "title_size_pt", 18).code, "locked");
  assert.equal(validateControl(lockedControls, "subtitle_size_pt", 9).ok, true);
});

test("draft validation separates composition vs artwork routes, handles follow-up dependencies, and enforces locks", async () => {
  const ctlFx = fx("controls-producer-valid.json");
  const draft = buildDefaultControlDraft(ctlFx.schema);
  assert.deepEqual(activeFollowUpQuestions(ctlFx.schema, draft), []);

  // No changes -> rejected with no_changes
  assert.equal(validateControlDraft(ctlFx.schema, draft).code, "no_changes");

  // Activate conditional follow-up question when c02 becomes "stacked"
  const stackedDraft = {
    selections: { ...draft.selections, c02: "stacked" },
    answers: { q01: "name" },
  };
  assert.equal(activeFollowUpQuestions(ctlFx.schema, stackedDraft).length, 1);
  const res = validateControlDraft(ctlFx.schema, stackedDraft);
  assert.equal(res.ok, true);
  assert.equal(res.compositionChanges.length, 2);
  assert.equal(res.artworkChanges.length, 0);

  // Missing required follow-up answer when c02 is stacked
  assert.equal(validateControlDraft(ctlFx.schema, { selections: { ...draft.selections, c02: "stacked" }, answers: {} }).code, "follow_up_required");

  // Mutating locked logo control c03 fails
  assert.equal(validateControlDraft(ctlFx.schema, { selections: { ...draft.selections, c03: "bottom" }, answers: {} }).code, "locked");

  // Artwork route separation
  const artDraft = { selections: { ...draft.selections, c04: "vibrant" }, answers: {} };
  const artRes = validateControlDraft(ctlFx.schema, artDraft);
  assert.equal(artRes.ok, true);
  assert.equal(artRes.compositionChanges.length, 0);
  assert.equal(artRes.artworkChanges.length, 1);

  const built = await buildControlApplySubmission(ctlFx.schema, artDraft, { actionId: "act-1" });
  assert.equal(built.ok, true);
  assert.equal(built.submission.approval, false);
  assert.equal(built.submission.purchase, false);
  assert.equal(built.submission.control_schema_hash, ctlFx.control_reference.control_schema_hash);
});

test("applyControlDraftToStub applies valid composition & artwork changes deterministically and rejects stale/locked payloads", () => {
  const stub = makeStub({
    personal: {
      titleFont: 0,
      titleColor: "",
      foilTitle: true,
      hiddenFields: [],
      friends: [],
      typography: {
        catalogVersion: CURATED_FONT_CATALOG_VERSION,
        fields: { title: { familyId: "oswald", fontVersion: CURATED_FONT_CATALOG_VERSION, sizePt: 16 } },
        lockedFields: ["title"],
      },
    },
  });
  const cur = currentVersion(stub);
  const schema = studioControlSchema(scope, "brief-1", { brief: "b1", design: cur.id, composition: "c1" }, stub);
  const baseDraft = buildDefaultControlDraft(schema);

  // Composition-only update: does NOT create a new artwork version when edition unchanged
  const compDraft = {
    ...baseDraft,
    selections: {
      ...baseDraft.selections,
      title_colour: "#E4572E",
      foil_title: false,
      finish: "holo",
      note: "Row G, the encore.",
      subtitle_size_pt: 9,
    },
  };
  const compApplied = applyControlDraftToStub(stub, schema, compDraft);
  assert.equal(compApplied.ok, true);
  assert.equal(compApplied.needsArtworkDispatch, false);
  assert.equal(compApplied.stub.versions.length, stub.versions.length);
  assert.equal(compApplied.stub.personal.titleColor, "#E4572E");
  assert.equal(compApplied.stub.personal.foilTitle, false);
  assert.equal(compApplied.stub.finish, "holo");
  assert.equal(compApplied.stub.personal.note, "Row G, the encore.");

  // Locked control mutation rejected cleanly
  const lockedDraft = { ...baseDraft, selections: { ...baseDraft.selections, title_size_pt: 20 } };
  assert.equal(applyControlDraftToStub(stub, schema, lockedDraft).code, "locked");

  // Stale design version rejected cleanly
  const staleSchema = studioControlSchema(scope, "brief-1", { brief: "b1", design: "old-version-id", composition: "c1" }, stub);
  assert.equal(applyControlDraftToStub(stub, staleSchema, compDraft).code, "stale_version");

  // Artwork control change signals artwork dispatch (and creates new DesignVersion when allowArtworkUpdates is true)
  const artDraft = { ...baseDraft, selections: { ...baseDraft.selections, art_vibe: "Neon", art_seed: 777 } };
  const deferred = applyControlDraftToStub(stub, schema, artDraft);
  assert.equal(deferred.ok, true);
  assert.equal(deferred.needsArtworkDispatch, true);
  assert.equal(deferred.stub.versions.length, stub.versions.length);

  const immediate = applyControlDraftToStub(stub, schema, artDraft, { allowArtworkUpdates: true });
  assert.equal(immediate.ok, true);
  assert.equal(immediate.stub.versions.length, stub.versions.length + 1);
  assert.equal(currentVersion(immediate.stub).art.vibe, "Neon");
  assert.equal(currentVersion(immediate.stub).art.seed, 777);

  // Agent action binding checks
  assert.equal(validateAgentActionAgainstControls(stub, { type: "set_style", edition: "letterpress" }).ok, true);
  assert.equal(validateAgentActionAgainstControls(stub, { type: "set_style", edition: "gothic" }).code, "invalid_value");
  assert.equal(validateAgentActionAgainstControls(stub, { type: "set_text", field: "note", value: "<script>" }).code, "invalid_value");
});

test("localStudioControls and DesignControlsPanel handle duplicate, empty, ce_ fact IDs, and markup labels without throwing", () => {
  const base = makeStub();
  base.event.facts = [
    { id: "note", clientEntityKey: "ce_dup_1", label: "<script>alert(1)</script> First " + "x".repeat(130), value: "one", source: "page", confidence: 0.9, provenance: "simulated", kept: true },
    { id: "note", clientEntityKey: "ce_dup_2", label: "Second note", value: "two", source: "page", confidence: 0.9, provenance: "simulated", kept: false },
    { id: "", clientEntityKey: "ce_empty_1", label: "Empty ID fact", value: "three", source: "page", confidence: 0.9, provenance: "simulated", kept: false },
    { id: "ce_spoofed", clientEntityKey: "ce_spoof_real", label: "CE prefix source", value: "four", source: "page", confidence: 0.9, provenance: "simulated", kept: false },
  ];
  base.personal.hiddenFields = ["ce_unmapped_stale"];

  // Foreign DTO studioControls MUST still throw FactIdentityMappingError
  assert.throws(() => studioControls(base), (e) => e.code === "fact_identity_mapping_required");

  // Local studio schema & DesignControlsPanel render safely without throwing
  const cur = currentVersion(base);
  const localSchema = localStudioControlSchema(scope, "brief-local", { brief: "b1", design: cur.id, composition: "c1" }, base);
  assert.equal(validateControlSchema(localSchema, { requireStudioAllowlist: true }).ok, true);
  assert.equal(localStudioControls(base).find((c) => c.id === "kept_facts").options.length, 4);

  const validHtml = renderToStaticMarkup(
    React.createElement(DesignControlsPanel, {
      stub: base,
      onChange: () => {},
      generation: stubController("applied"),
    }),
  );
  assert.match(validHtml, /data-testid="design-controls-panel"/);
  assert.ok(!validHtml.includes("<script>alert(1)</script>"));

  // Tampered schema fails closed in DesignControlsPanel without crashing
  const failHtml = renderToStaticMarkup(
    React.createElement(DesignControlsPanel, {
      stub: base,
      onChange: () => {},
      generation: stubController("applied"),
      schemaOverride: { ...localSchema, schema_version: "creative-controls/9.9" },
    }),
  );
  assert.match(failHtml, /data-testid="design-controls-error"/);
  assert.ok(!failHtml.includes("data-testid=\"design-controls-panel\""));

  // Getter-trapped or cyclic envelopeOverride fails closed without throwing in render
  const getterTrap = {};
  Object.defineProperty(getterTrap, "contract", {
    enumerable: true,
    get() {
      throw new Error("GETTER_INVOKED");
    },
  });
  const trapHtml = renderToStaticMarkup(
    React.createElement(DesignControlsPanel, {
      stub: base,
      onChange: () => {},
      generation: stubController("applied"),
      envelopeOverride: getterTrap,
    }),
  );
  assert.match(trapHtml, /data-testid="design-controls-error"/);
  assert.ok(!trapHtml.includes("data-testid=\"design-controls-panel\""));

  const cyclicEnvelope = { contract: "DesignControlSchema" };
  cyclicEnvelope.self = cyclicEnvelope;
  const cyclicHtml = renderToStaticMarkup(
    React.createElement(DesignControlsPanel, {
      stub: base,
      onChange: () => {},
      generation: stubController("applied"),
      envelopeOverride: cyclicEnvelope,
    }),
  );
  assert.match(cyclicHtml, /data-testid="design-controls-error"/);
  assert.ok(!cyclicHtml.includes("data-testid=\"design-controls-panel\""));
});

test("submitDesignControlsApply keeps error/ready outcomes open instead of reporting premature success", async () => {
  const stub = makeStub();
  const cur = currentVersion(stub);
  const localSchema = localStudioControlSchema(scope, "brief-apply", { brief: "b1", design: cur.id, composition: "c1" }, stub);
  const validSchema = validateControlSchema(localSchema, { requireStudioAllowlist: true }).schema;
  const baseDraft = buildDefaultControlDraft(validSchema);
  const artDraft = {
    ...baseDraft,
    selections: { ...baseDraft.selections, finish: "holo", art_vibe: "Neon" },
  };

  for (const [phase, code] of [["failed", "provider_unavailable"], ["canceled", "canceled"], ["interrupted", "interrupted"]]) {
    let committed = null;
    const res = await submitDesignControlsApply({
      stub,
      validSchema,
      activeDraft: artDraft,
      usingOverride: false,
      generation: stubController(phase, code),
      onChange: (next) => { committed = next; },
    });
    assert.equal(res.kind, "error", phase);
    assert.ok(committed && committed.finish === "holo", "composition edit still committed");
    assert.match(res.error, new RegExp(code));
  }

  let readyCommitted = null;
  const readyRes = await submitDesignControlsApply({
    stub,
    validSchema,
    activeDraft: artDraft,
    usingOverride: false,
    generation: stubController("ready"),
    onChange: (next) => { readyCommitted = next; },
  });
  assert.equal(readyRes.kind, "ready");
  assert.ok(readyCommitted && readyCommitted.finish === "holo");

  const appliedRes = await submitDesignControlsApply({
    stub,
    validSchema,
    activeDraft: artDraft,
    usingOverride: false,
    generation: stubController("applied"),
    onChange: () => {},
  });
  assert.equal(appliedRes.kind, "applied");
  assert.match(appliedRes.summary, /Artwork updated as a new version/);
});

test("Ask and Design controls use the editor's failed and successful artwork lookups", async () => {
  const { applyToStub } = await import("../src/customer/studio/agent/apply.ts");
  const { resolveStubVersionArtifacts } = await import("../src/customer/studio/versions/retention.ts");
  const stub = makeStub();
  const cur = currentVersion(stub);
  cur.edition = "classic";
  cur.art = { kind: "image", seed: 7, src: `/api/files/${"c".repeat(64)}.png` };
  stub.versions = [cur, { ...cur, id: "older", edition: "minimal" }];
  const schema = localStudioControlSchema(scope, "brief-apply", { brief: "b1", design: cur.id, composition: "c1" }, stub);
  const validSchema = validateControlSchema(schema, { requireStudioAllowlist: true }).schema;
  const activeDraft = buildDefaultControlDraft(validSchema);
  activeDraft.selections.edition = "minimal";
  const missing = await resolveStubVersionArtifacts(stub, { fetchImpl: async () => new Response(null, { status: 404 }) });
  assert.equal(missing.older.status, "missing");
  const verified = Object.fromEntries(Object.entries(missing).map(([id, ref]) =>
    [id, { ...ref, status: "resolved", src: "data:image/png;base64,AAAA" }]));
  for (const resolutions of [missing, verified]) {
    const ask = applyToStub(stub, { type: "set_style", edition: "minimal" }, { resolutions });
    assert.equal(ask.ok, true);
    let design;
    const outcome = await submitDesignControlsApply({
      stub, resolutions, validSchema, activeDraft, usingOverride: false, onChange(next) { design = next; },
    });
    assert.equal(outcome.kind, "applied");
    for (const next of [ask.stub, design]) {
      assert.equal(currentVersion(next).edition, "minimal");
      assert.equal(next.currentVersionId === "older", resolutions === verified);
    }
  }
});

test("regenerating after an upload produces reusable procedural art across style changes", async () => {
  const { setEdition, addArtVersion } = await import("../src/customer/studio/editor/ops.ts");
  const { artLabel } = await import("../src/customer/studio/versions/versions.ts");
  const stub = makeStub();
  const cur = currentVersion(stub);
  cur.edition = "classic";
  cur.art = { kind: "image", src: "data:image/png;base64,AAAA", seed: 7, vibe: "own-asset", provenance: "customer", assetId: "upload", assetVersion: 1 };
  const schema = localStudioControlSchema(scope, "brief-apply", { brief: "b1", design: cur.id, composition: "c1" }, stub);
  const validSchema = validateControlSchema(schema, { requireStudioAllowlist: true }).schema;
  const activeDraft = buildDefaultControlDraft(validSchema);
  activeDraft.selections.art_seed = 777;
  let fallback;
  await submitDesignControlsApply({
    stub, validSchema, activeDraft, usingOverride: false, onChange() {},
    generation: {
      async start({ vibe }) {
        fallback = addArtVersion(stub, { kind: "procedural", seed: 777, vibe, provenance: "simulated" });
        return { started: true, op: { phase: "applied" } };
      },
    },
  });
  const local = applyControlDraftToStub(stub, validSchema, activeDraft, { allowArtworkUpdates: true });
  for (const regenerated of [fallback, local.stub]) {
    const styled = setEdition(regenerated, "minimal");
    const restored = setEdition(styled, "classic");
    assert.equal(restored.currentVersionId, regenerated.currentVersionId);
    assert.equal(restored.versions.length, styled.versions.length);
    assert.equal(artLabel(currentVersion(restored).art).text, "Procedural art (sample)");
  }
});

function customVibeSchema(stub) {
  const schema = localStudioControlSchema(scope, "brief-apply", { brief: "b1", design: stub.currentVersionId, composition: "c1" }, stub);
  const options = schema.controls.find((c) => c.id === "art_vibe").options;
  options.push({ value: "own-asset", label: "Custom" }, { value: "photo", label: "Photographic" });
  return schema;
}

test("Apply sends custom vibe text without marking a local procedural remix as an upload", async () => {
  const stub = makeStub();
  const schema = customVibeSchema(stub);
  const validSchema = validateControlSchema(schema, { requireStudioAllowlist: true }).schema;
  for (const marker of ["own-asset", "photo"]) {
    const activeDraft = buildDefaultControlDraft(validSchema);
    activeDraft.selections.art_vibe = marker;
    const local = applyControlDraftToStub(stub, validSchema, activeDraft, { allowArtworkUpdates: true });
    assert.equal(local.ok, true);
    assert.equal(currentVersion(local.stub).art.vibe, undefined);
    const outcome = await submitDesignControlsApply({
      stub, validSchema, activeDraft, usingOverride: true, onChange() {},
      generation: {
        async start({ vibe }) {
          assert.equal(vibe, marker);
          return { started: true, op: { phase: "applied" } };
        },
      },
    });
    assert.equal(outcome.kind, "applied");
  }
});

test("Regenerate sends selected custom vibe text and filters inherited photo markers", async (t) => {
  const { JSDOM } = await import("jsdom");
  const { createRoot } = await import("react-dom/client");
  const stub = makeStub();
  currentVersion(stub).art = { kind: "image", src: "data:image/png;base64,AAAA", seed: 7, vibe: "photo", provenance: "live" };
  const schemaOverride = customVibeSchema(stub);
  const { window } = new JSDOM('<div id="root"></div>', { url: "https://example.com" });
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const container = window.document.getElementById("root");
  const root = createRoot(container);
  t.after(async () => {
    await React.act(async () => root.unmount());
    window.close();
    for (const key of Object.keys(globals)) {
      if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
      else delete globalThis[key];
    }
  });

  const vibes = [];
  const controller = stubController("applied");
  const generation = { ...controller, start(req) { vibes.push(req.vibe); return controller.start(); } };
  await React.act(async () => root.render(React.createElement(DesignControlsPanel, {
    stub, schemaOverride, generation, resolutions: {}, onChange() {},
  })));
  const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "Regenerate art");
  const select = container.querySelector('[data-control-id="art_vibe"] select');
  await React.act(async () => button.click());
  for (const marker of ["photo", "own-asset"]) {
    await React.act(async () => {
      select.value = marker;
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await React.act(async () => button.click());
  }
  assert.deepEqual(vibes, [undefined, "photo", "own-asset"]);
});
