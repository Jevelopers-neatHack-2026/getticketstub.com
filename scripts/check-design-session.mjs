// Structural and behavioral check of GT-04 declarative DesignControlSchema validation,
// fail-closed schema bounds, draft/apply route separation, and AgentChat/Editor integration.
// Run: node scripts/check-design-session.mjs
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

process.removeAllListeners("warning");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src");

registerHooks({
  resolve(specifier, context, next) {
    let spec = specifier;
    if (spec.startsWith("@/")) spec = pathToFileURL(join(src, spec.slice(2))).href;
    try {
      return next(spec, context);
    } catch (err) {
      if (!/^(\.|file:)/.test(spec)) throw err;
      for (const ext of [".ts", "/index.ts"]) {
        try { return next(spec + ext, context); } catch { /* try next */ }
      }
      throw err;
    }
  },
});

const controls = await import(pathToFileURL(join(src, "customer/studio/creative/controls.ts")).href);
const fixtures = await import(pathToFileURL(join(src, "customer/studio/fixtures.ts")).href);
const types = await import(pathToFileURL(join(src, "customer/studio/types.ts")).href);

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` — ${detail}`}`);
}

const stub = fixtures.newStub(structuredClone(fixtures.PALE_HOURS), "ds-check");
const cur = types.currentVersion(stub);
const scope = { tenantId: "ticketstub-studio", projectId: stub.id };
const schema = controls.studioControlSchema(scope, `brief-${stub.id}`, { brief: "b1", design: cur.id, composition: "c1" }, stub);
const hash = await controls.controlSchemaHash(schema);
const envelope = controls.toDesignControlSchema(
  schema,
  {
    event_id: "ev-ds-1",
    correlation_id: "corr-ds-1",
    producer: "ticketstub-studio",
    occurred_at: "2026-10-10T12:00:00.000Z",
    ingested_at: "2026-10-10T12:00:00.000Z",
    environment: "test",
    billing_mode: "simulated",
    source_refs: ["source:event-page"],
  },
  hash,
);

const bound = await controls.validateDesignControlSchema(envelope, schema, {
  requireRealHash: true,
  expectedScope: scope,
  requireStudioAllowlist: true,
});
check("DesignControlSchema binds and verifies canonical sha256 hash", bound.ok, JSON.stringify(bound));

check(
  "unsupported schema version fails closed",
  controls.validateControlSchema({ ...schema, schema_version: "creative-controls/9.9" }).code === "unsupported_version",
);
check(
  "privileged approval/purchase escalation fails closed",
  controls.validateControlSchema({ ...schema, approval: true }).ok === false &&
    controls.validateControlSchema({ ...schema, purchase: true }).ok === false,
);
check(
  "unknown/script control kind fails closed",
  controls.validateControlSchema({
    ...schema,
    controls: [
      ...schema.controls,
      { id: "evil", label: "Evil", kind: "script", value_type: "string", field: "x", route: "composition.update", default_value: "", locked: false },
    ],
  }).code === "unknown_control",
);
check(
  "markup injection in control label fails closed",
  controls.validateControlSchema({
    ...schema,
    controls: schema.controls.map((c) => (c.id === "note" ? { ...c, label: "<img src=x onerror=alert(1)>" } : c)),
  }).ok === false,
);
check(
  "inverted range bounds fail closed",
  controls.validateControlSchema({
    ...schema,
    controls: schema.controls.map((c) => (c.id === "art_seed" ? { ...c, min: 99, max: 1, default_value: 50 } : c)),
  }).code === "validation",
);
check(
  "hash mismatch on DesignControlSchema fails closed",
  (await controls.validateDesignControlSchema({ ...envelope, control_schema_hash: `sha256:${"0".repeat(64)}` }, schema, { requireRealHash: true })).code === "stale_schema",
);

const draft = controls.buildDefaultControlDraft(schema);
check("unchanged draft is rejected with no_changes", controls.validateControlDraft(schema, draft).code === "no_changes");

const compDraft = { ...draft, selections: { ...draft.selections, finish: "holo", foil_title: false } };
const compApplied = controls.applyControlDraftToStub(stub, schema, compDraft);
check(
  "composition draft updates stub without adding DesignVersion",
  compApplied.ok && compApplied.stub.versions.length === stub.versions.length && compApplied.stub.finish === "holo" && compApplied.stub.personal.foilTitle === false,
);

const lockedSchema = {
  ...schema,
  controls: schema.controls.map((c) => (c.id === "finish" ? { ...c, locked: true } : c)),
};
check(
  "locked control mutation is rejected via draft and agent action binding",
  controls.applyControlDraftToStub(stub, lockedSchema, compDraft).code === "locked" &&
    controls.validateAgentActionAgainstControls(stub, { type: "set_finish", finish: "holo" }, lockedSchema).code === "locked",
);

const agentChatSrc = readFileSync(join(src, "customer/studio/agent/AgentChat.tsx"), "utf8");
const editorSrc = readFileSync(join(src, "customer/studio/editor/Editor.tsx"), "utf8");
const panelSrc = readFileSync(join(src, "customer/studio/creative/DesignControlsPanel.tsx"), "utf8");

check("AgentChat binds actions via validateAgentActionAgainstControls and mounts DesignControlsPanel", /validateAgentActionAgainstControls/.test(agentChatSrc) && /DesignControlsPanel/.test(agentChatSrc));
check("Editor wires DesignControlsPanel sheet and control validation", /DesignControlsPanel/.test(editorSrc) && /validateAgentActionAgainstControls/.test(editorSrc));
check("DesignControlsPanel renders fail-closed error state and uses no dangerouslySetInnerHTML", /design-controls-error/.test(panelSrc) && !/dangerouslySetInnerHTML/.test(panelSrc));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
