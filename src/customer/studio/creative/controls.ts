import { requireSourceIdentity, sourceHiddenFields } from "../facts/identity";
// The studio's allowlisted controls, declared in creative-engine's creative-controls/1.1 shape.
// Ids, ranges and enums mirror the real editor (ops.ts, editions.ts, RemixSheet.tsx, Memories.tsx).
// Upstream's producer only knows four fixed selects today (name_size, layout, logo_position, style), so every
// control below needs their producer allowlist extended before MODE=live. CONTROL_UPSTREAM says which kind of gap.
import { EDITIONS, TYPOGRAPHY_FIELDS, currentVersion } from "../types";
import type { Finish, Stub, TypographyField } from "../types";
import { CURATED_FONTS, FIELD_LABELS, isTypographyFieldLocked, resolveFieldTypography, typographyBoundsFor } from "../stub/fonts";
import { TITLE_SWATCHES } from "../editor/ops";
import { pending } from "./contracts";
import type {
  Control,
  ControlKind,
  ControlOption,
  ControlRoute,
  ControlSchema,
  ControlValue,
  ControlValueType,
  DesignControlSchema,
  HashOrPending,
  RejectionCode,
  Sha256,
} from "./contracts";

const FINISHES: Finish[] = ["matte", "foil", "holo"];
/** Mirrors VIBES in editor/RemixSheet.tsx (a .tsx file, so it can't be imported from a node check). /api/art itself accepts any text up to 120 chars. */
export const ART_VIBES = ["Neon", "Risograph", "70s", "Minimal"] as const;
export const NOTE_MAX_LENGTH = 140; // Memories.tsx maxLength
export const SEED_MAX = 2_147_483_647; // /api/art freshSeed()
export const FONT_SLOTS = [0, 1, 2, 3] as const; // personal.titleFont

export const SUPPORTED_CONTROL_SCHEMA_VERSIONS = ["creative-controls/1.0", "creative-controls/1.1"] as const;
export type SupportedControlSchemaVersion = (typeof SUPPORTED_CONTROL_SCHEMA_VERSIONS)[number];
export const ALLOWED_CONTROL_KINDS: readonly ControlKind[] = ["select", "multi_select", "toggle", "text", "range"];
export const ALLOWED_CONTROL_ROUTES: readonly ControlRoute[] = ["composition.update", "artwork.edit"];
export const ALLOWED_CONTROL_VALUE_TYPES: readonly ControlValueType[] = ["string", "integer", "boolean", "string[]"];

export interface ControlFollowUpQuestion {
  id: string;
  label: string;
  field: string;
  route: ControlRoute;
  when: { control_id: string; value: string | number | boolean };
  required: boolean;
  locked: boolean;
  options: ControlOption[];
  default_value: string | number;
}

export interface ValidatedControlSchema extends Omit<ControlSchema, "schema_version" | "follow_up_questions"> {
  schema_version: SupportedControlSchemaVersion;
  follow_up_questions: ControlFollowUpQuestion[];
}

export type ControlSchemaRejectionCode =
  | "malformed_schema"
  | "unsupported_version"
  | "unknown_kind"
  | "unknown_route"
  | "privileged_control"
  | "unsafe_content"
  | "invalid_control"
  | "invalid_range"
  | "invalid_options"
  | "invalid_default";

export type ParsedControlSchema =
  | { ok: true; schema: ValidatedControlSchema }
  | { ok: false; code: ControlSchemaRejectionCode; reason: string; field?: string };

export type ControlDraft = Record<string, ControlValue>;
export type ValidatedControlChanges =
  | { ok: true; changes: Array<{ control: Control; value: ControlValue }> }
  | { ok: false; code: RejectionCode; controlId?: string; message: string };

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** gap kinds: native = upstream already has this kind and field shape; proposed-field = known kind, new field; proposed-kind = new control kind. */
export const CONTROL_UPSTREAM = {
  edition: "proposed-field",
  title_font: "proposed-field",
  title_colour: "proposed-field",
  foil_title: "proposed-kind",
  finish: "proposed-field",
  kept_facts: "proposed-kind",
  hidden_facts: "proposed-kind",
  note: "proposed-kind",
  art_vibe: "proposed-field",
  art_seed: "proposed-kind",
  title_font_family: "proposed-field",
  subtitle_font_family: "proposed-field",
  meta_font_family: "proposed-field",
  facts_font_family: "proposed-field",
  title_size_pt: "proposed-kind",
  subtitle_size_pt: "proposed-kind",
  meta_size_pt: "proposed-kind",
  facts_size_pt: "proposed-kind",
} as const;

/** Control definitions. Fact lists are dynamic, so pass the stub (or omit it for the static shape). */
export function studioControls(stub?: Stub): Control[] {
  if (stub) requireSourceIdentity(stub);
  const cur = stub ? currentVersion(stub) : undefined;
  const factOptions = (stub?.event.facts ?? []).map((f) => ({ value: f.id, label: f.label }));
  const hiddenOptions = [{ value: "subtitle", label: "Subtitle" }, ...factOptions];
  const factIds = new Set(factOptions.map((o) => o.value));
  const hiddenIds = new Set(hiddenOptions.map((o) => o.value));
  const p = stub?.personal;
  const titleColor = p?.titleColor && TITLE_SWATCHES.some((s) => s.value === p.titleColor) ? p.titleColor : "";
  const artVibe = cur?.art.vibe && (ART_VIBES as readonly string[]).includes(cur.art.vibe) ? cur.art.vibe : "";
  const artSeed = cur?.art.seed !== undefined && Number.isFinite(cur.art.seed)
    ? Math.max(0, Math.min(SEED_MAX, Math.trunc(cur.art.seed)))
    : 0;
  const typoControls: Control[] = TYPOGRAPHY_FIELDS.flatMap((field: TypographyField): Control[] => {
    const locked = stub ? isTypographyFieldLocked(stub, field) : false;
    const bounds = stub
      ? typographyBoundsFor(stub, field)
      : typographyBoundsFor({ versions: [{ id: "v", edition: "researched", art: { kind: "procedural", seed: 0, provenance: "simulated" }, createdAt: "" }], currentVersionId: "v", personal: { titleFont: 0, titleColor: "", foilTitle: true, hiddenFields: [], friends: [] } }, field);
    const resolved = stub ? resolveFieldTypography(stub, field) : undefined;
    return [
      {
        id: `${field}_font_family`,
        label: `${FIELD_LABELS[field]} font family`,
        kind: "select",
        value_type: "string",
        field: `${field}_font_family`,
        route: "composition.update",
        options: CURATED_FONTS.map((f) => ({ value: f.id, label: f.name })),
        default_value: resolved?.familyId ?? CURATED_FONTS[0].id,
        locked,
      },
      {
        id: `${field}_size_pt`,
        label: `${FIELD_LABELS[field]} size (pt)`,
        kind: "range",
        value_type: "integer",
        field: `${field}_size_pt`,
        route: "composition.update",
        min: bounds.minPt,
        max: bounds.maxPt,
        default_value: resolved?.sizePt ?? bounds.defaultPt,
        locked,
      },
    ];
  });
  return [
    { id: "edition", label: "Edition", kind: "select", value_type: "string", field: "edition", route: "composition.update",
      options: EDITIONS.map((e) => ({ value: e, label: cap(e) })), default_value: cur?.edition ?? "researched", locked: false },
    { id: "title_font", label: "Title font", kind: "select", value_type: "integer", field: "title_font", route: "composition.update",
      options: FONT_SLOTS.map((i) => ({ value: i, label: `Font ${i + 1}` })), default_value: p?.titleFont ?? 0, locked: stub ? isTypographyFieldLocked(stub, "title") : false },
    ...typoControls,
    { id: "title_colour", label: "Title colour", kind: "select", value_type: "string", field: "title_colour", route: "composition.update",
      options: TITLE_SWATCHES.map((s) => ({ value: s.value, label: s.label })), default_value: titleColor, locked: false },
    { id: "foil_title", label: "Foil title", kind: "toggle", value_type: "boolean", field: "foil_title", route: "composition.update",
      default_value: p?.foilTitle ?? true, locked: false },
    { id: "finish", label: "Finish", kind: "select", value_type: "string", field: "finish", route: "composition.update",
      options: FINISHES.map((f) => ({ value: f, label: cap(f) })), default_value: stub?.finish ?? "foil", locked: false },
    { id: "kept_facts", label: "Facts kept on the stub", kind: "multi_select", value_type: "string[]", field: "kept_fact_ids",
      route: "composition.update", options: factOptions,
      default_value: [...new Set((stub?.event.facts ?? []).filter((f) => f.kept && factIds.has(f.id)).map((f) => f.id))], locked: false },
    { id: "hidden_facts", label: "Hidden from the stub", kind: "multi_select", value_type: "string[]", field: "hidden_fields",
      route: "composition.update", options: hiddenOptions,
      default_value: stub ? [...new Set(sourceHiddenFields(stub).filter((id) => hiddenIds.has(id)))] : [], locked: false },
    { id: "note", label: "Note on the back", kind: "text", value_type: "string", field: "note", route: "composition.update",
      max_length: NOTE_MAX_LENGTH, default_value: (p?.note ?? "").slice(0, NOTE_MAX_LENGTH), locked: false },
    { id: "art_vibe", label: "Art vibe", kind: "select", value_type: "string", field: "vibe", route: "artwork.edit",
      options: [{ value: "", label: "None" }, ...ART_VIBES.map((v) => ({ value: v, label: v }))], default_value: artVibe, locked: false },
    { id: "art_seed", label: "Art seed", kind: "range", value_type: "integer", field: "seed", route: "artwork.edit",
      min: 0, max: SEED_MAX, default_value: artSeed, locked: false },
  ];
}

export interface ControlScope {
  tenantId: string;
  projectId: string;
}

export function studioControlSchema(
  scope: ControlScope,
  briefId: string,
  versions: { brief: string; design: string; composition: string },
  stub?: Stub,
): ControlSchema {
  return {
    schema_version: "creative-controls/1.1",
    contract_status: "local-consumer-proposal",
    tenant_id: scope.tenantId,
    project_id: scope.projectId,
    brief_id: briefId,
    expected_versions: versions,
    controls: studioControls(stub),
    follow_up_questions: [],
    submit_intent: "apply",
    approval: false,
    purchase: false,
  };
}

/** Same canonical form as creative-engine src/controls/schema.mjs canonical(): sorted keys, JSON scalars. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** control_schema_hash is real: sha256 of the canonical inner schema, via WebCrypto (browser and Node). */
export async function controlSchemaHash(schema: unknown): Promise<Sha256> {
  const bytes = new TextEncoder().encode(canonicalJson(schema));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}

/** The outer DesignControlSchema wrapper. Envelope fields come from the caller; the hash is computed or PENDING_. */
export function toDesignControlSchema(
  schema: ControlSchema,
  envelope: Pick<DesignControlSchema, "event_id" | "correlation_id" | "producer" | "occurred_at" | "ingested_at" | "environment" | "billing_mode" | "source_refs">,
  hash?: Sha256,
): DesignControlSchema {
  const h: HashOrPending = hash ?? pending("control_schema_hash");
  return {
    contract: "DesignControlSchema",
    schema_version: "1.0",
    ...envelope,
    tenant_id: schema.tenant_id,
    project_id: schema.project_id,
    control_contract: "creative-controls",
    control_schema_version: "1.1",
    expected_versions: schema.expected_versions,
    control_schema_hash: h,
  };
}

export type ControlCheck = { ok: true } | { ok: false; code: RejectionCode; message: string };

const fail = (code: RejectionCode, message: string): ControlCheck => ({ ok: false, code, message });

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const HTML_ANGLE_ENTITY_RE = /&#x?0*(?:3c|3e|60|62);?|&(?:lt|gt);/i;
const DANGEROUS_URI_RE = /\b(?:javascript|vbscript|data|file)\s*:/i;
const INLINE_HANDLER_RE = /\bon(?:abort|blur|change|click|dblclick|error|focus|input|keydown|keypress|keyup|load|mousedown|mouseenter|mouseleave|mousemove|mouseout|mouseover|mouseup|pointerdown|pointerenter|pointerup|reset|resize|scroll|select|submit|toggle|touchstart|unload)\s*=/i;
const SCRIPT_CALL_RE = /\b(?:eval|expression)\s*\(/i;
const SAFE_SCOPE_ID_RE = /^[A-Za-z0-9_-][A-Za-z0-9_:.+-]{0,199}$/;
const SAFE_FIELD_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

const SCHEMA_KEYS = [
  "schema_version",
  "contract_status",
  "tenant_id",
  "project_id",
  "brief_id",
  "expected_versions",
  "controls",
  "follow_up_questions",
  "submit_intent",
  "approval",
  "purchase",
] as const;

const CONTROL_KEYS = [
  "id",
  "label",
  "kind",
  "value_type",
  "field",
  "route",
  "options",
  "min",
  "max",
  "max_length",
  "default_value",
  "locked",
  "asset_id",
] as const;

const FOLLOW_UP_KEYS = [
  "id",
  "label",
  "field",
  "route",
  "when",
  "required",
  "locked",
  "options",
  "default_value",
] as const;

const PRIVILEGED_KEY_RE = /^(?:approv|purchas|checkout|charg|bill|pay|order|fulfill|publish|admin|role|permission|token|secret|webhook|callback|redirect|endpoint|url|href|script|html|code|eval|exec|command|side[_-]?effect|auto[_-]?apply|bypass|privileg|spend|budget|wallet|print[_-]?order|submit[_-]?order|on(?:abort|blur|change|click|dblclick|error|focus|input|keydown|keypress|keyup|load|mousedown|mouseenter|mouseleave|mousemove|mouseout|mouseover|mouseup|pointerdown|pointerenter|pointerup|reset|resize|scroll|select|submit|toggle|touchstart|unload))/i;
const PRIVILEGED_ROUTE_RE = /(?:approv|purchas|checkout|charg|bill|pay|order|fulfill|publish|admin|auth|exec|script|system|wallet|print)/i;
const PRIVILEGED_FIELD_RE = /^(?:approv|purchas|checkout|charg|bill|pay|order|fulfill|publish|admin|role|permission|token|secret|script|html|exec|eval|redirect|webhook|auto[_-]?apply|bypass|privileg)/i;
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const MAX_CONTROLS = 64;
const MAX_OPTIONS = 128;
const MAX_FOLLOW_UPS = 16;
const MAX_LABEL_LENGTH = 120;
const MAX_TEXT_LENGTH = 2000;
const RANGE_MIN_LIMIT = -1_000_000_000;
const RANGE_MAX_LIMIT = SEED_MAX;

/** True when a string contains control characters, HTML/markup, encoded tag entities, dangerous URI schemes, or inline script handlers. */
export function hasUnsafeControlText(value: string): boolean {
  return (
    CONTROL_CHAR_RE.test(value) ||
    /[<>]/.test(value) ||
    HTML_ANGLE_ENTITY_RE.test(value) ||
    DANGEROUS_URI_RE.test(value) ||
    INLINE_HANDLER_RE.test(value) ||
    SCRIPT_CALL_RE.test(value)
  );
}

type ControlSchemaRejection = Extract<ParsedControlSchema, { ok: false }>;

function rejectSchema(code: ControlSchemaRejectionCode, reason: string, field?: string): ControlSchemaRejection {
  return { ok: false, code, reason, ...(field ? { field } : {}) };
}

/** Bounded plain-JSON snapshot: refuses getters, prototype pollution keys, circular structures, and oversized inputs. */
function snapshotPlainJson(input: unknown): { ok: true; value: unknown } | { ok: false; reason: string } {
  const seen = new Set<object>();
  let nodes = 0;
  let bytes = 0;

  function copy(value: unknown, depth: number): unknown {
    if (++nodes > 4096 || depth > 16) throw new TypeError("Control schema exceeds size or nesting bounds.");
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "string") {
      bytes += value.length;
      if (bytes > 65536) throw new TypeError("Control schema exceeds byte limit.");
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new TypeError("Control schema contains a non-finite number.");
      return value;
    }
    if (typeof value !== "object" || seen.has(value)) {
      throw new TypeError("Control schema must be plain acyclic JSON data.");
    }
    seen.add(value);
    try {
      const array = Array.isArray(value);
      const proto = Object.getPrototypeOf(value);
      if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
        throw new TypeError("Control schema must use plain objects and arrays.");
      }
      const keys = Reflect.ownKeys(value);
      const descriptors = Object.getOwnPropertyDescriptors(value);
      if (keys.some((k) => typeof k !== "string")) {
        throw new TypeError("Control schema cannot contain symbol keys.");
      }
      if (array) {
        const length = descriptors.length?.value;
        if (typeof length !== "number" || !Number.isSafeInteger(length) || length > 1024 || keys.length !== length + 1) {
          throw new TypeError("Control schema contains a sparse or malformed array.");
        }
        const out: unknown[] = [];
        for (const k of keys) {
          if (k === "length") continue;
          const key = k as string;
          const desc = descriptors[key];
          if (!desc || !desc.enumerable || !Object.prototype.hasOwnProperty.call(desc, "value") || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length) {
            throw new TypeError("Control schema contains an invalid array entry.");
          }
          out.push(copy(desc.value, depth + 1));
        }
        return out;
      }
      const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const k of keys) {
        const key = k as string;
        if (PROTOTYPE_KEYS.has(key)) throw new TypeError(`Disallowed key "${key}".`);
        const desc = descriptors[key];
        if (!desc || !desc.enumerable || !Object.prototype.hasOwnProperty.call(desc, "value")) {
          throw new TypeError(`Key "${key}" must be an enumerable own data property.`);
        }
        out[key] = copy(desc.value, depth + 1);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }

  try {
    return { ok: true, value: copy(input, 0) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : "Malformed control schema." };
  }
}

const isPlainRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  prefix: string,
): ControlSchemaRejection | null {
  for (const key of Object.keys(obj)) {
    if (allowed.includes(key)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (PRIVILEGED_KEY_RE.test(key)) {
      return rejectSchema("privileged_control", `Disallowed non-design or privileged field "${key}".`, path);
    }
    return rejectSchema("malformed_schema", `Unknown field "${key}".`, path);
  }
  return null;
}

function validateSafeLabel(v: unknown, field: string, maxLen = MAX_LABEL_LENGTH): { ok: true; value: string } | ControlSchemaRejection {
  if (typeof v !== "string") return rejectSchema("invalid_control", `${field} must be a string.`, field);
  if (hasUnsafeControlText(v)) return rejectSchema("unsafe_content", `${field} contains disallowed markup or script content.`, field);
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > maxLen) return rejectSchema("invalid_control", `${field} must be 1..${maxLen} characters.`, field);
  return { ok: true, value: trimmed };
}

function validateSafeId(v: unknown, field: string): { ok: true; value: string } | ControlSchemaRejection {
  if (typeof v !== "string") return rejectSchema("malformed_schema", `${field} must be a string.`, field);
  if (hasUnsafeControlText(v)) return rejectSchema("unsafe_content", `${field} contains disallowed markup or script content.`, field);
  if (!SAFE_SCOPE_ID_RE.test(v)) return rejectSchema("malformed_schema", `${field} is not a valid identifier.`, field);
  return { ok: true, value: v };
}

function validateOptionList(
  rawOptions: unknown,
  valueType: "string" | "integer",
  field: string,
  allowEmpty: boolean,
): { ok: true; options: ControlOption[] } | ControlSchemaRejection {
  if (!Array.isArray(rawOptions) || rawOptions.length > MAX_OPTIONS || (!allowEmpty && rawOptions.length === 0)) {
    return rejectSchema("invalid_options", `${field} must be a ${allowEmpty ? "" : "non-empty "}list of at most ${MAX_OPTIONS} options.`, field);
  }
  const seen = new Set<string | number>();
  const options: ControlOption[] = [];
  for (let i = 0; i < rawOptions.length; i++) {
    const rawOpt = rawOptions[i];
    const optPath = `${field}[${i}]`;
    if (!isPlainRecord(rawOpt)) return rejectSchema("invalid_options", `${optPath} must be an object.`, optPath);
    const keyErr = checkAllowedKeys(rawOpt, ["value", "label"], optPath);
    if (keyErr) return keyErr;

    const lbl = validateSafeLabel(rawOpt.label, `${optPath}.label`);
    if (!lbl.ok) return lbl;

    if (valueType === "integer") {
      if (typeof rawOpt.value !== "number" || !Number.isSafeInteger(rawOpt.value)) {
        return rejectSchema("invalid_options", `${optPath}.value must be a whole number.`, `${optPath}.value`);
      }
      if (seen.has(rawOpt.value)) return rejectSchema("invalid_options", `${optPath}.value duplicates another option.`, `${optPath}.value`);
      seen.add(rawOpt.value);
      options.push({ value: rawOpt.value, label: lbl.value });
    } else {
      if (typeof rawOpt.value !== "string") {
        return rejectSchema("invalid_options", `${optPath}.value must be a string.`, `${optPath}.value`);
      }
      if (hasUnsafeControlText(rawOpt.value)) {
        return rejectSchema("unsafe_content", `${optPath}.value contains disallowed markup or script content.`, `${optPath}.value`);
      }
      if (rawOpt.value.length > MAX_LABEL_LENGTH) {
        return rejectSchema("invalid_options", `${optPath}.value exceeds ${MAX_LABEL_LENGTH} characters.`, `${optPath}.value`);
      }
      if (seen.has(rawOpt.value)) return rejectSchema("invalid_options", `${optPath}.value duplicates another option.`, `${optPath}.value`);
      seen.add(rawOpt.value);
      options.push({ value: rawOpt.value, label: lbl.value });
    }
  }
  return { ok: true, options };
}

/**
 * Strict runtime validator for creative-controls schemas (GT-04.1).
 * Rejects malformed shapes, unknown schema versions, unknown control kinds/routes,
 * privileged flags (`approval: true`, `purchase: true`, non-`apply` submit_intent,
 * or any non-design side-effect fields), HTML/script injection in labels/options/values,
 * invalid ranges, and mismatched defaults. Returns a fresh validated clone on success.
 */
export function parseControlSchema(raw: unknown): ParsedControlSchema {
  const snap = snapshotPlainJson(raw);
  if (!snap.ok) return rejectSchema("malformed_schema", snap.reason);
  if (!isPlainRecord(snap.value)) return rejectSchema("malformed_schema", "Control schema must be an object.");
  const obj = snap.value;

  // Reject privileged / non-design side-effect keys and truthy authority flags immediately.
  for (const key of Object.keys(obj)) {
    if (!(SCHEMA_KEYS as readonly string[]).includes(key) && PRIVILEGED_KEY_RE.test(key)) {
      return rejectSchema("privileged_control", `Disallowed non-design or privileged field "${key}".`, key);
    }
  }
  if (obj.approval !== undefined && obj.approval !== false) {
    return rejectSchema("privileged_control", "Control schemas cannot carry approval authority (approval must be false).", "approval");
  }
  if (obj.purchase !== undefined && obj.purchase !== false) {
    return rejectSchema("privileged_control", "Control schemas cannot carry purchase authority (purchase must be false).", "purchase");
  }
  if (obj.submit_intent !== undefined && obj.submit_intent !== "apply") {
    return rejectSchema("privileged_control", 'Control schemas only permit submit_intent "apply".', "submit_intent");
  }

  if (obj.schema_version === undefined) {
    return rejectSchema("malformed_schema", "schema_version is required.", "schema_version");
  }
  if (typeof obj.schema_version !== "string" || !(SUPPORTED_CONTROL_SCHEMA_VERSIONS as readonly string[]).includes(obj.schema_version)) {
    return rejectSchema("unsupported_version", `Unsupported control schema version "${String(obj.schema_version).slice(0, 40)}".`, "schema_version");
  }
  if (obj.approval !== false) {
    return rejectSchema("privileged_control", "Control schema must explicitly set approval: false.", "approval");
  }
  if (obj.purchase !== false) {
    return rejectSchema("privileged_control", "Control schema must explicitly set purchase: false.", "purchase");
  }
  if (obj.submit_intent !== "apply") {
    return rejectSchema("privileged_control", 'Control schema must explicitly set submit_intent: "apply".', "submit_intent");
  }

  const topKeyErr = checkAllowedKeys(obj, SCHEMA_KEYS, "");
  if (topKeyErr) return topKeyErr;

  if (obj.contract_status !== "local-consumer-proposal") {
    return rejectSchema("malformed_schema", "Unsupported contract_status.", "contract_status");
  }

  const tenant = validateSafeId(obj.tenant_id, "tenant_id");
  if (!tenant.ok) return tenant;
  const project = validateSafeId(obj.project_id, "project_id");
  if (!project.ok) return project;
  const brief = validateSafeId(obj.brief_id, "brief_id");
  if (!brief.ok) return brief;

  if (!isPlainRecord(obj.expected_versions)) {
    return rejectSchema("malformed_schema", "expected_versions must be an object.", "expected_versions");
  }
  const evKeyErr = checkAllowedKeys(obj.expected_versions, ["brief", "design", "composition"], "expected_versions");
  if (evKeyErr) return evKeyErr;
  const evBrief = validateSafeId(obj.expected_versions.brief, "expected_versions.brief");
  if (!evBrief.ok) return evBrief;
  const evDesign = validateSafeId(obj.expected_versions.design, "expected_versions.design");
  if (!evDesign.ok) return evDesign;
  const evComposition = validateSafeId(obj.expected_versions.composition, "expected_versions.composition");
  if (!evComposition.ok) return evComposition;

  if (!Array.isArray(obj.controls) || obj.controls.length > MAX_CONTROLS) {
    return rejectSchema("malformed_schema", `controls must be a list of at most ${MAX_CONTROLS} controls.`, "controls");
  }

  const seenControlIds = new Set<string>();
  const validatedControls: Control[] = [];

  for (let i = 0; i < obj.controls.length; i++) {
    const c = obj.controls[i];
    const path = `controls[${i}]`;
    if (!isPlainRecord(c)) return rejectSchema("invalid_control", `${path} must be an object.`, path);
    const keyErr = checkAllowedKeys(c, CONTROL_KEYS, path);
    if (keyErr) return keyErr;

    if (typeof c.id !== "string") return rejectSchema("invalid_control", `${path}.id must be a string.`, `${path}.id`);
    if (hasUnsafeControlText(c.id)) return rejectSchema("unsafe_content", `${path}.id contains disallowed markup or script content.`, `${path}.id`);
    if (PRIVILEGED_FIELD_RE.test(c.id)) return rejectSchema("privileged_control", `Control id "${c.id}" is not an allowed design control.`, `${path}.id`);
    if (!SAFE_FIELD_ID_RE.test(c.id)) return rejectSchema("invalid_control", `${path}.id is not a valid control id.`, `${path}.id`);
    if (seenControlIds.has(c.id)) return rejectSchema("invalid_control", `Duplicate control id "${c.id}".`, `${path}.id`);
    seenControlIds.add(c.id);

    const label = validateSafeLabel(c.label, `${path}.label`);
    if (!label.ok) return label;

    if (typeof c.kind !== "string" || !(ALLOWED_CONTROL_KINDS as readonly string[]).includes(c.kind)) {
      return rejectSchema("unknown_kind", `Unsupported control kind "${String(c.kind).slice(0, 40)}".`, `${path}.kind`);
    }
    const kind = c.kind as ControlKind;

    if (typeof c.route !== "string") return rejectSchema("unknown_route", `${path}.route must be a string.`, `${path}.route`);
    if (!(ALLOWED_CONTROL_ROUTES as readonly string[]).includes(c.route)) {
      if (PRIVILEGED_ROUTE_RE.test(c.route)) {
        return rejectSchema("privileged_control", `Disallowed non-design route "${c.route.slice(0, 40)}".`, `${path}.route`);
      }
      return rejectSchema("unknown_route", `Unsupported control route "${c.route.slice(0, 40)}".`, `${path}.route`);
    }
    const route = c.route as ControlRoute;

    if (typeof c.field !== "string") return rejectSchema("invalid_control", `${path}.field must be a string.`, `${path}.field`);
    if (hasUnsafeControlText(c.field)) return rejectSchema("unsafe_content", `${path}.field contains disallowed markup or script content.`, `${path}.field`);
    if (PRIVILEGED_FIELD_RE.test(c.field)) return rejectSchema("privileged_control", `Control field "${c.field}" is not an allowed design field.`, `${path}.field`);
    if (!SAFE_FIELD_ID_RE.test(c.field)) return rejectSchema("invalid_control", `${path}.field is not a valid field name.`, `${path}.field`);

    if (typeof c.value_type !== "string" || !(ALLOWED_CONTROL_VALUE_TYPES as readonly string[]).includes(c.value_type)) {
      return rejectSchema("invalid_control", `${path}.value_type is not supported.`, `${path}.value_type`);
    }
    const valueType = c.value_type as ControlValueType;

    if (typeof c.locked !== "boolean") {
      return rejectSchema("invalid_control", `${path}.locked must be a boolean.`, `${path}.locked`);
    }

    let assetId: string | undefined;
    if (c.asset_id !== undefined) {
      const checkedAsset = validateSafeId(c.asset_id, `${path}.asset_id`);
      if (!checkedAsset.ok) return checkedAsset;
      assetId = checkedAsset.value;
    }

    const base: Control = {
      id: c.id,
      label: label.value,
      kind,
      value_type: valueType,
      field: c.field,
      route,
      default_value: "",
      locked: c.locked,
      ...(assetId ? { asset_id: assetId } : {}),
    };

    switch (kind) {
      case "select": {
        if (valueType !== "string" && valueType !== "integer") {
          return rejectSchema("invalid_control", `${path}: select requires string or integer value_type.`, `${path}.value_type`);
        }
        if (c.min !== undefined || c.max !== undefined || c.max_length !== undefined) {
          return rejectSchema("invalid_control", `${path}: select cannot declare range or max_length bounds.`, path);
        }
        const opts = validateOptionList(c.options, valueType, `${path}.options`, false);
        if (!opts.ok) return opts;
        if (valueType === "string") {
          if (typeof c.default_value !== "string") return rejectSchema("invalid_default", `${path}.default_value must be a string.`, `${path}.default_value`);
          if (hasUnsafeControlText(c.default_value)) return rejectSchema("unsafe_content", `${path}.default_value contains disallowed content.`, `${path}.default_value`);
        } else if (typeof c.default_value !== "number" || !Number.isSafeInteger(c.default_value)) {
          return rejectSchema("invalid_default", `${path}.default_value must be a whole number.`, `${path}.default_value`);
        }
        if (!opts.options.some((o) => o.value === c.default_value)) {
          return rejectSchema("invalid_default", `${path}.default_value must match one of the declared options.`, `${path}.default_value`);
        }
        base.options = opts.options;
        base.default_value = c.default_value;
        break;
      }
      case "multi_select": {
        if (valueType !== "string[]") {
          return rejectSchema("invalid_control", `${path}: multi_select requires string[] value_type.`, `${path}.value_type`);
        }
        if (c.min !== undefined || c.max !== undefined || c.max_length !== undefined) {
          return rejectSchema("invalid_control", `${path}: multi_select cannot declare range or max_length bounds.`, path);
        }
        const opts = validateOptionList(c.options, "string", `${path}.options`, true);
        if (!opts.ok) return opts;
        if (!Array.isArray(c.default_value)) {
          return rejectSchema("invalid_default", `${path}.default_value must be a string array.`, `${path}.default_value`);
        }
        const allowedSet = new Set(opts.options.map((o) => o.value));
        const seenDefaults = new Set<string>();
        const defaults: string[] = [];
        for (const item of c.default_value) {
          if (typeof item !== "string") return rejectSchema("invalid_default", `${path}.default_value entries must be strings.`, `${path}.default_value`);
          if (hasUnsafeControlText(item)) return rejectSchema("unsafe_content", `${path}.default_value contains disallowed content.`, `${path}.default_value`);
          if (seenDefaults.has(item)) return rejectSchema("invalid_default", `${path}.default_value repeats an option.`, `${path}.default_value`);
          if (!allowedSet.has(item)) return rejectSchema("invalid_default", `${path}.default_value references an undeclared option.`, `${path}.default_value`);
          seenDefaults.add(item);
          defaults.push(item);
        }
        base.options = opts.options;
        base.default_value = defaults;
        break;
      }
      case "toggle": {
        if (valueType !== "boolean") {
          return rejectSchema("invalid_control", `${path}: toggle requires boolean value_type.`, `${path}.value_type`);
        }
        if (c.options !== undefined || c.min !== undefined || c.max !== undefined || c.max_length !== undefined) {
          return rejectSchema("invalid_control", `${path}: toggle cannot declare options or numeric bounds.`, path);
        }
        if (typeof c.default_value !== "boolean") {
          return rejectSchema("invalid_default", `${path}.default_value must be a boolean.`, `${path}.default_value`);
        }
        base.default_value = c.default_value;
        break;
      }
      case "text": {
        if (valueType !== "string") {
          return rejectSchema("invalid_control", `${path}: text requires string value_type.`, `${path}.value_type`);
        }
        if (c.options !== undefined || c.min !== undefined || c.max !== undefined) {
          return rejectSchema("invalid_control", `${path}: text cannot declare options or min/max.`, path);
        }
        let maxLength: number | undefined;
        if (c.max_length !== undefined) {
          if (typeof c.max_length !== "number" || !Number.isSafeInteger(c.max_length) || c.max_length < 1 || c.max_length > MAX_TEXT_LENGTH) {
            return rejectSchema("invalid_range", `${path}.max_length must be an integer between 1 and ${MAX_TEXT_LENGTH}.`, `${path}.max_length`);
          }
          maxLength = c.max_length;
        }
        if (typeof c.default_value !== "string") {
          return rejectSchema("invalid_default", `${path}.default_value must be a string.`, `${path}.default_value`);
        }
        if (hasUnsafeControlText(c.default_value)) {
          return rejectSchema("unsafe_content", `${path}.default_value contains disallowed markup or script content.`, `${path}.default_value`);
        }
        if (c.default_value.length > (maxLength ?? MAX_TEXT_LENGTH)) {
          return rejectSchema("invalid_default", `${path}.default_value exceeds max_length.`, `${path}.default_value`);
        }
        if (maxLength !== undefined) base.max_length = maxLength;
        base.default_value = c.default_value;
        break;
      }
      case "range": {
        if (valueType !== "integer") {
          return rejectSchema("invalid_control", `${path}: range requires integer value_type.`, `${path}.value_type`);
        }
        if (c.options !== undefined || c.max_length !== undefined) {
          return rejectSchema("invalid_control", `${path}: range cannot declare options or max_length.`, path);
        }
        if (typeof c.min !== "number" || !Number.isSafeInteger(c.min) || typeof c.max !== "number" || !Number.isSafeInteger(c.max)) {
          return rejectSchema("invalid_range", `${path}: range requires integer min and max bounds.`, path);
        }
        if (c.min > c.max || c.min < RANGE_MIN_LIMIT || c.max > RANGE_MAX_LIMIT) {
          return rejectSchema("invalid_range", `${path}: invalid range ${c.min}..${c.max}.`, path);
        }
        if (typeof c.default_value !== "number" || !Number.isSafeInteger(c.default_value) || c.default_value < c.min || c.default_value > c.max) {
          return rejectSchema("invalid_default", `${path}.default_value must be an integer within ${c.min}..${c.max}.`, `${path}.default_value`);
        }
        base.min = c.min;
        base.max = c.max;
        base.default_value = c.default_value;
        break;
      }
    }

    validatedControls.push(base);
  }

  if (!Array.isArray(obj.follow_up_questions) || obj.follow_up_questions.length > MAX_FOLLOW_UPS) {
    return rejectSchema("malformed_schema", `follow_up_questions must be a list of at most ${MAX_FOLLOW_UPS} items.`, "follow_up_questions");
  }

  const controlById = new Map(validatedControls.map((c) => [c.id, c]));
  const seenQuestionIds = new Set<string>();
  const validatedFollowUps: ControlFollowUpQuestion[] = [];

  for (let i = 0; i < obj.follow_up_questions.length; i++) {
    const q = obj.follow_up_questions[i];
    const path = `follow_up_questions[${i}]`;
    if (!isPlainRecord(q)) return rejectSchema("invalid_control", `${path} must be an object.`, path);
    const keyErr = checkAllowedKeys(q, FOLLOW_UP_KEYS, path);
    if (keyErr) return keyErr;

    if (typeof q.id !== "string" || hasUnsafeControlText(q.id) || !SAFE_FIELD_ID_RE.test(q.id) || seenQuestionIds.has(q.id)) {
      return rejectSchema(typeof q.id === "string" && hasUnsafeControlText(q.id) ? "unsafe_content" : "invalid_control", `${path}.id is invalid or duplicated.`, `${path}.id`);
    }
    seenQuestionIds.add(q.id);

    const qLabel = validateSafeLabel(q.label, `${path}.label`);
    if (!qLabel.ok) return qLabel;

    if (typeof q.field !== "string" || hasUnsafeControlText(q.field) || !SAFE_FIELD_ID_RE.test(q.field)) {
      return rejectSchema(typeof q.field === "string" && hasUnsafeControlText(q.field) ? "unsafe_content" : "invalid_control", `${path}.field is invalid.`, `${path}.field`);
    }
    if (PRIVILEGED_FIELD_RE.test(q.field)) {
      return rejectSchema("privileged_control", `Follow-up field "${q.field}" is not an allowed design field.`, `${path}.field`);
    }

    if (typeof q.route !== "string" || !(ALLOWED_CONTROL_ROUTES as readonly string[]).includes(q.route)) {
      return rejectSchema(typeof q.route === "string" && PRIVILEGED_ROUTE_RE.test(q.route) ? "privileged_control" : "unknown_route", `${path}.route is not allowed.`, `${path}.route`);
    }
    if (typeof q.required !== "boolean" || typeof q.locked !== "boolean") {
      return rejectSchema("invalid_control", `${path}.required and locked must be booleans.`, path);
    }

    if (!isPlainRecord(q.when)) return rejectSchema("invalid_control", `${path}.when must be an object.`, `${path}.when`);
    const whenObj = q.when;
    const whenKeyErr = checkAllowedKeys(whenObj, ["control_id", "value"], `${path}.when`);
    if (whenKeyErr) return whenKeyErr;
    const parent = typeof whenObj.control_id === "string" ? controlById.get(whenObj.control_id) : undefined;
    if (!parent) return rejectSchema("invalid_control", `${path}.when.control_id must reference a declared control.`, `${path}.when.control_id`);
    const whenVal = whenObj.value;
    if (typeof whenVal === "string" && hasUnsafeControlText(whenVal)) {
      return rejectSchema("unsafe_content", `${path}.when.value contains disallowed content.`, `${path}.when.value`);
    }
    if (
      (typeof whenVal !== "string" && typeof whenVal !== "number" && typeof whenVal !== "boolean") ||
      (parent.options && !parent.options.some((o) => o.value === whenVal))
    ) {
      return rejectSchema("invalid_control", `${path}.when.value is not valid for control "${parent.id}".`, `${path}.when.value`);
    }

    const qOpts = validateOptionList(q.options, "string", `${path}.options`, false);
    if (!qOpts.ok) return qOpts;
    if (typeof q.default_value !== "string" || !qOpts.options.some((o) => o.value === q.default_value)) {
      return rejectSchema("invalid_default", `${path}.default_value must match a follow-up option.`, `${path}.default_value`);
    }

    validatedFollowUps.push({
      id: q.id,
      label: qLabel.value,
      field: q.field,
      route: q.route as ControlRoute,
      when: { control_id: parent.id, value: whenVal },
      required: q.required,
      locked: q.locked,
      options: qOpts.options,
      default_value: q.default_value,
    });
  }

  return {
    ok: true,
    schema: {
      schema_version: obj.schema_version as SupportedControlSchemaVersion,
      contract_status: "local-consumer-proposal",
      tenant_id: tenant.value,
      project_id: project.value,
      brief_id: brief.value,
      expected_versions: {
        brief: evBrief.value,
        design: evDesign.value,
        composition: evComposition.value,
      },
      controls: validatedControls,
      follow_up_questions: validatedFollowUps,
      submit_intent: "apply",
      approval: false,
      purchase: false,
    },
  };
}

/** Calm, user-safe fallback copy when a control schema is rejected. Never reflects untrusted payload text. */
export function controlSchemaRejectionCopy(code: ControlSchemaRejectionCode): string {
  switch (code) {
    case "unsupported_version":
      return "These design controls use an unsupported schema version, so they were blocked. Direct studio controls and chat still work.";
    case "privileged_control":
      return "These design controls requested a disallowed approval, purchase, or non-design action, so they were blocked. Direct studio controls and chat still work.";
    case "unsafe_content":
      return "These design controls contained unsafe markup or script content, so they were blocked. Direct studio controls and chat still work.";
    case "unknown_kind":
    case "unknown_route":
      return "These design controls included an unsupported control type or route, so they were blocked. Direct studio controls and chat still work.";
    default:
      return "These design controls were malformed and could not be loaded safely. Direct studio controls and chat still work.";
  }
}

/** Build an initial local draft map from a validated schema's defaults. */
export function defaultControlDraft(schema: ValidatedControlSchema): ControlDraft {
  const draft: ControlDraft = {};
  for (const c of schema.controls) {
    draft[c.id] = Array.isArray(c.default_value) ? [...c.default_value] : c.default_value;
  }
  return draft;
}

function sameControlValue(a: ControlValue, b: ControlValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return a === b;
}

/** Validate a local draft against a validated control schema and return only the changed, valid controls. */
export function validateControlDraft(schema: ValidatedControlSchema, draft: Record<string, unknown>): ValidatedControlChanges {
  const knownIds = new Set(schema.controls.map((c) => c.id));
  for (const id of Object.keys(draft)) {
    if (!knownIds.has(id)) {
      return { ok: false, code: "unknown_control", controlId: id, message: `No control "${id}".` };
    }
  }
  const changes: Array<{ control: Control; value: ControlValue }> = [];
  for (const c of schema.controls) {
    if (!Object.prototype.hasOwnProperty.call(draft, c.id)) continue;
    const val = draft[c.id];
    if (sameControlValue(val as ControlValue, c.default_value)) continue;
    const checked = validateControl(schema.controls, c.id, val);
    if (!checked.ok) {
      return { ok: false, code: checked.code, controlId: c.id, message: checked.message };
    }
    changes.push({ control: c, value: Array.isArray(val) ? [...val] : (val as ControlValue) });
  }
  if (!changes.length) {
    return { ok: false, code: "no_changes", message: "Change a control before applying." };
  }
  return { ok: true, changes };
}

/** Check one value against a control. Codes are upstream's RejectionCode names. */
export function validateControl(controls: Control[], controlId: string, value: unknown): ControlCheck {
  const c = controls.find((x) => x.id === controlId);
  if (!c) return fail("unknown_control", `No control "${controlId}".`);
  if (c.locked) return fail("locked", `"${c.label}" is locked.`);
  const optionValues = (c.options ?? []).map((o) => o.value);
  switch (c.value_type) {
    case "boolean":
      return typeof value === "boolean" ? { ok: true } : fail("invalid_value", `"${c.label}" is on or off.`);
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) return fail("invalid_value", `"${c.label}" is a whole number.`);
      if (c.kind === "select") return optionValues.includes(value) ? { ok: true } : fail("invalid_value", `"${c.label}" has no option ${value}.`);
      if ((c.min !== undefined && value < c.min) || (c.max !== undefined && value > c.max)) return fail("invalid_value", `"${c.label}" is outside ${c.min}..${c.max}.`);
      return { ok: true };
    }
    case "string[]": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) return fail("invalid_value", `"${c.label}" is a list.`);
      if (new Set(value).size !== value.length) return fail("invalid_value", `"${c.label}" repeats an item.`);
      const bad = value.find((v) => !optionValues.includes(v));
      return bad === undefined ? { ok: true } : fail("invalid_value", `"${c.label}" has no option "${bad}".`);
    }
    case "string": {
      if (typeof value !== "string") return fail("invalid_value", `"${c.label}" is text.`);
      if (c.kind === "select") return optionValues.includes(value) ? { ok: true } : fail("invalid_value", `"${c.label}" has no option "${value}".`);
      if (hasUnsafeControlText(value)) return fail("invalid_value", `"${c.label}" cannot include HTML or control characters.`);
      if (c.max_length !== undefined && value.length > c.max_length) return fail("invalid_value", `"${c.label}" is over ${c.max_length} characters.`);
      return { ok: true };
    }
  }
}

export function controlDefault(controls: Control[], controlId: string): ControlValue | undefined {
  return controls.find((x) => x.id === controlId)?.default_value;
}
