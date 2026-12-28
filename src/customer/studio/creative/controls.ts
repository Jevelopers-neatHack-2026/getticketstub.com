import { factKey, requireSourceIdentity, resolveFact, sourceHiddenFields } from "../facts/identity";
// The studio's allowlisted controls, declared in creative-engine's creative-controls/1.1 shape.
// Ids, ranges and enums mirror the real editor (ops.ts, editions.ts, RemixSheet.tsx, Memories.tsx).
// Upstream's producer only knows four fixed selects today (name_size, layout, logo_position, style), so every
// control below needs their producer allowlist extended before MODE=live. CONTROL_UPSTREAM says which kind of gap.
import { EDITIONS, TYPOGRAPHY_FIELDS, currentVersion } from "../types";
import type { Edition, Finish, Stub, TypographyField } from "../types";
import { CURATED_FONTS, FIELD_LABELS, isTypographyFieldLocked, resolveFieldTypography, typographyBoundsFor } from "../stub/fonts";
import { TITLE_SWATCHES, addArtVersion, setEdition, setFieldFontFamily, setFieldFontSize, setFinish, setFont, setHidden, setTitleColour, toggleFoil } from "../editor/ops";
import { isCoreFact, isFactEligible } from "../facts/inclusion";
import { requiredBlockers } from "../facts/corrections";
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
export const SUPPORTED_DESIGN_CONTROL_CONTRACT_VERSION = "1.0" as const;
export const ALLOWLISTED_CONTROL_KINDS: readonly ControlKind[] = ["select", "multi_select", "toggle", "text", "range"];
export const ALLOWLISTED_CONTROL_ROUTES: readonly ControlRoute[] = ["composition.update", "artwork.edit"];
export const ALLOWLISTED_VALUE_TYPES: Record<ControlKind, readonly ControlValueType[]> = {
  select: ["string", "integer"],
  multi_select: ["string[]"],
  toggle: ["boolean"],
  text: ["string"],
  range: ["integer"],
};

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

export const STUDIO_CONTROL_ALLOWLIST: Readonly<Record<string, { kind: ControlKind; value_type: ControlValueType; field: string; route: ControlRoute }>> = {
  edition: { kind: "select", value_type: "string", field: "edition", route: "composition.update" },
  title_font: { kind: "select", value_type: "integer", field: "title_font", route: "composition.update" },
  title_font_family: { kind: "select", value_type: "string", field: "title_font_family", route: "composition.update" },
  title_size_pt: { kind: "range", value_type: "integer", field: "title_size_pt", route: "composition.update" },
  subtitle_font_family: { kind: "select", value_type: "string", field: "subtitle_font_family", route: "composition.update" },
  subtitle_size_pt: { kind: "range", value_type: "integer", field: "subtitle_size_pt", route: "composition.update" },
  meta_font_family: { kind: "select", value_type: "string", field: "meta_font_family", route: "composition.update" },
  meta_size_pt: { kind: "range", value_type: "integer", field: "meta_size_pt", route: "composition.update" },
  facts_font_family: { kind: "select", value_type: "string", field: "facts_font_family", route: "composition.update" },
  facts_size_pt: { kind: "range", value_type: "integer", field: "facts_size_pt", route: "composition.update" },
  title_colour: { kind: "select", value_type: "string", field: "title_colour", route: "composition.update" },
  foil_title: { kind: "toggle", value_type: "boolean", field: "foil_title", route: "composition.update" },
  finish: { kind: "select", value_type: "string", field: "finish", route: "composition.update" },
  kept_facts: { kind: "multi_select", value_type: "string[]", field: "kept_fact_ids", route: "composition.update" },
  hidden_facts: { kind: "multi_select", value_type: "string[]", field: "hidden_fields", route: "composition.update" },
  note: { kind: "text", value_type: "string", field: "note", route: "composition.update" },
  art_vibe: { kind: "select", value_type: "string", field: "vibe", route: "artwork.edit" },
  art_seed: { kind: "range", value_type: "integer", field: "seed", route: "artwork.edit" },
};

function sanitizeControlLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .replace(CONTROL_CHAR, " ")
    .replace(/[<>]/g, "")
    .replace(/(?:javascript|vbscript):|data:text\/html|\bon[a-z]+\s*=/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 100 ? `${cleaned.slice(0, 99).trimEnd()}…` : cleaned;
}

function buildControlList(stub: Stub | undefined, opts: { localKeys: boolean }): Control[] {
  if (stub && !opts.localKeys) requireSourceIdentity(stub);
  const cur = stub ? currentVersion(stub) : undefined;
  const facts = stub?.event.facts ?? [];
  let factOptions: { value: string; label: string }[];
  let keptDefaults: string[];
  let hiddenOptions: { value: string; label: string }[];
  let hiddenDefaults: string[];

  if (opts.localKeys) {
    const keyCounts = new Map<string, number>();
    for (const f of facts) {
      const k = factKey(f);
      keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    }
    const localFacts = facts.filter((f) => {
      const k = factKey(f);
      return k.trim().length > 0 && isSafeControlText(k, 120) && keyCounts.get(k) === 1;
    });
    factOptions = localFacts.map((f) => ({ value: factKey(f), label: sanitizeControlLabel(f.label, "Fact") }));
    keptDefaults = localFacts.filter((f) => f.kept).map((f) => factKey(f));
    hiddenOptions = [
      { value: "subtitle", label: "Subtitle" },
      { value: "facts", label: "Fact line" },
      ...(stub?.personal.hiddenFields.includes("title") ? [{ value: "title", label: "Title" }] : []),
      ...(stub?.personal.hiddenFields.includes("art") ? [{ value: "art", label: "Art" }] : []),
      ...factOptions,
    ];
    const allowedHidden = new Set(hiddenOptions.map((o) => o.value));
    hiddenDefaults = [...new Set((stub?.personal.hiddenFields ?? []).filter((h) => allowedHidden.has(h)))];
  } else {
    factOptions = facts.map((f) => ({ value: f.id, label: f.label }));
    keptDefaults = facts.filter((f) => f.kept).map((f) => f.id);
    hiddenOptions = [{ value: "subtitle", label: "Subtitle" }, { value: "facts", label: "Fact line" }, ...factOptions];
    hiddenDefaults = stub ? sourceHiddenFields(stub) : [];
  }

  const p = stub?.personal;
  const safeNoteDefault =
    typeof p?.note === "string" && isSafeControlText(p.note, NOTE_MAX_LENGTH)
      ? p.note
      : typeof p?.note === "string"
        ? sanitizeControlLabel(p.note, "").slice(0, NOTE_MAX_LENGTH)
        : "";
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
      options: TITLE_SWATCHES.map((s) => ({ value: s.value, label: s.label })), default_value: p?.titleColor ?? "", locked: false },
    { id: "foil_title", label: "Foil title", kind: "toggle", value_type: "boolean", field: "foil_title", route: "composition.update",
      default_value: p?.foilTitle ?? true, locked: false },
    { id: "finish", label: "Finish", kind: "select", value_type: "string", field: "finish", route: "composition.update",
      options: FINISHES.map((f) => ({ value: f, label: cap(f) })), default_value: stub?.finish ?? "foil", locked: false },
    { id: "kept_facts", label: "Facts kept on the stub", kind: "multi_select", value_type: "string[]", field: "kept_fact_ids",
      route: "composition.update", options: factOptions,
      default_value: keptDefaults, locked: false },
    { id: "hidden_facts", label: "Hidden from the stub", kind: "multi_select", value_type: "string[]", field: "hidden_fields",
      route: "composition.update", options: hiddenOptions,
      default_value: hiddenDefaults, locked: false },
    { id: "note", label: "Note on the back", kind: "text", value_type: "string", field: "note", route: "composition.update",
      max_length: NOTE_MAX_LENGTH, default_value: opts.localKeys ? safeNoteDefault : (p?.note ?? ""), locked: false },
    { id: "art_vibe", label: "Art vibe", kind: "select", value_type: "string", field: "vibe", route: "artwork.edit",
      options: [{ value: "", label: "None" }, ...ART_VIBES.map((v) => ({ value: v, label: v }))],
      default_value: cur?.art.vibe && (ART_VIBES as readonly string[]).includes(cur.art.vibe) ? cur.art.vibe : "", locked: false },
    { id: "art_seed", label: "Art seed", kind: "range", value_type: "integer", field: "seed", route: "artwork.edit",
      min: 0, max: SEED_MAX, default_value: cur?.art.seed ?? 0, locked: false },
  ];
}

/** Control definitions for creative-engine DTOs. Throws FactIdentityMappingError if source fact IDs are ambiguous. */
export function studioControls(stub?: Stub): Control[] {
  return buildControlList(stub, { localKeys: false });
}

/** Non-throwing local studio control definitions keyed by local factKey(f) with sanitized labels. */
export function localStudioControls(stub?: Stub): Control[] {
  return buildControlList(stub, { localKeys: true });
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

/** Non-throwing local studio ControlSchema for in-app Editor and AgentChat rendering. */
export function localStudioControlSchema(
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
    controls: localStudioControls(stub),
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

export async function canonicalSha256Hex(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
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

export type SchemaRejectionCode =
  | RejectionCode
  | "unsupported_version"
  | "stale_version"
  | "stale_schema"
  | "unknown_question"
  | "follow_up_required"
  | "invalid_intent";

export interface FollowUpQuestion {
  id: string;
  label: string;
  field: string;
  route: ControlRoute;
  when: { control_id: string; value: string };
  required: boolean;
  locked: boolean;
  options: { value: string; label: string }[];
  default_value: string;
}

export interface ValidatedControlSchema {
  schema_version: "creative-controls/1.0" | "creative-controls/1.1";
  contract_status: "local-consumer-proposal";
  tenant_id: string;
  project_id: string;
  brief_id: string;
  expected_versions: { brief: string; design: string; composition: string };
  controls: Control[];
  follow_up_questions: FollowUpQuestion[];
  submit_intent: "apply";
  approval: false;
  purchase: false;
}

export interface ControlDraft {
  selections: Record<string, ControlValue>;
  answers: Record<string, string>;
}

export interface ControlChange {
  controlId: string;
  field: string;
  route: ControlRoute;
  value: ControlValue;
  previousValue: ControlValue;
  asset_id?: string;
}

export type DraftValidationResult =
  | {
      ok: true;
      changes: ControlChange[];
      compositionChanges: ControlChange[];
      artworkChanges: ControlChange[];
      activeQuestions: FollowUpQuestion[];
      dirtiesApproval: true;
    }
  | {
      ok: false;
      code: SchemaRejectionCode;
      message: string;
      fieldErrors: Record<string, string>;
    };

const CONTROL_CHAR = /[\u0000-\u001f\u007f]/;
const MARKUP_OR_SCRIPT = /[<>]|(?:javascript|vbscript):|data:text\/html|\bon[a-z]+\s*=/i;
const CREDENTIAL_ID = /^(?:sk-|rk-|pk-|gh[pousr]_|AKIA[0-9A-Z]{16})/i;
const SAFE_ID_RE = /^[a-zA-Z0-9_-][a-zA-Z0-9_:.+-]{0,199}$/;
const SHA256_RE = /^sha256:[a-f0-9]{64}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Bounded plain-data copy rejecting getters, custom prototypes, symbols, and prototype pollution keys. */
export function snapshotPlainControlJson(input: unknown): unknown {
  const seen = new Set<unknown>();
  let nodes = 0;
  let bytes = 0;
  function copy(value: unknown, depth: number): unknown {
    if (++nodes > 8192 || depth > 24) throw new TypeError("Control payload exceeds depth or size limit.");
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "string") {
      bytes += value.length;
      if (bytes > 65536) throw new TypeError("Control payload exceeds byte limit.");
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new TypeError("Control payload contains non-finite number.");
      return value;
    }
    if (typeof value !== "object" || seen.has(value)) throw new TypeError("Control payload contains invalid or cyclic object.");
    seen.add(value);
    try {
      const isArr = Array.isArray(value);
      const proto = Object.getPrototypeOf(value);
      if (isArr ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
        throw new TypeError("Control payload contains unsupported prototype.");
      }
      const rawKeys = Reflect.ownKeys(value);
      const keys = rawKeys.filter((k): k is string => typeof k === "string");
      if (keys.length !== rawKeys.length) throw new TypeError("Control payload contains symbol keys.");
      const descriptors = Object.getOwnPropertyDescriptors(value);
      const result: Record<string, unknown> | unknown[] = isArr ? [] : {};
      const len = isArr ? Number(descriptors.length?.value) : 0;
      if (isArr && (!Number.isSafeInteger(len) || len > 8192 || keys.length !== len + 1)) {
        throw new TypeError("Control payload contains malformed array.");
      }
      for (const k of keys) {
        if (isArr && k === "length") continue;
        if (!isArr && FORBIDDEN_KEYS.has(k)) throw new TypeError(`Control payload contains forbidden key "${k}".`);
        const d = descriptors[k];
        if (!d || !d.enumerable || !Object.hasOwn(d, "value") || (isArr && (!/^(0|[1-9][0-9]*)$/.test(k) || Number(k) >= len))) {
          throw new TypeError("Control payload contains non-data or accessor property.");
        }
        Object.defineProperty(result, k, { value: copy(d.value, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      return result;
    } finally {
      seen.delete(value);
    }
  }
  return copy(input, 0);
}

export function isSafeControlText(value: unknown, maxLength = 400): value is string {
  if (typeof value !== "string" || value.length > maxLength) return false;
  if (CONTROL_CHAR.test(value) || MARKUP_OR_SCRIPT.test(value)) return false;
  return true;
}

export function isSafeControlId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID_RE.test(value) && !CREDENTIAL_ID.test(value);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return Object.keys(obj).find((k) => !allowed.includes(k));
}

function validateControlDefinition(c: Control): ControlCheck {
  if (!isPlainRecord(c)) return fail("validation", "Control entry must be an object.");
  if (!isSafeControlId(c.id)) return fail("validation", "Control id is invalid.");
  if (!isSafeControlText(c.label, 120) || !c.label.trim()) return fail("validation", `Control "${c.id}" has an invalid label.`);
  if (!(ALLOWLISTED_CONTROL_KINDS as readonly string[]).includes(c.kind)) {
    return fail("unknown_control", `Control "${c.id}" uses disallowed kind "${String(c.kind)}".`);
  }
  if (!ALLOWLISTED_VALUE_TYPES[c.kind].includes(c.value_type)) {
    return fail("validation", `Control "${c.id}" pairs kind "${c.kind}" with incompatible value_type "${String(c.value_type)}".`);
  }
  if (!(ALLOWLISTED_CONTROL_ROUTES as readonly string[]).includes(c.route)) {
    return fail("validation", `Control "${c.id}" uses disallowed route "${String(c.route)}".`);
  }
  if (!isSafeControlId(c.field)) return fail("validation", `Control "${c.id}" has an invalid field name.`);
  if (typeof c.locked !== "boolean") return fail("validation", `Control "${c.id}" must declare boolean locked.`);
  if (c.kind === "range") {
    if (typeof c.min !== "number" || !Number.isInteger(c.min) || typeof c.max !== "number" || !Number.isInteger(c.max) || c.min > c.max) {
      return fail("validation", `Range control "${c.id}" has invalid bounds.`);
    }
  }
  const isSelect = c.kind === "select" || c.kind === "multi_select";
  if (isSelect || c.options !== undefined) {
    if (!Array.isArray(c.options) || (c.kind === "select" && c.options.length === 0)) {
      return fail("validation", `Select control "${c.id}" must define options.`);
    }
    const seen = new Set<string | number>();
    for (const o of c.options) {
      if (!isPlainRecord(o)) return fail("validation", `Control "${c.id}" has a malformed option.`);
      const extra = hasOnlyKeys(o, ["value", "label"]);
      if (extra !== undefined) return fail("validation", `Control "${c.id}" option has unknown field "${extra}".`);
      if (!isSafeControlText(o.label, 120) || !o.label.trim()) return fail("validation", `Control "${c.id}" has an unsafe option label.`);
      if (isSelect && c.value_type === "integer") {
        if (typeof o.value !== "number" || !Number.isInteger(o.value)) return fail("validation", `Control "${c.id}" option value must be an integer.`);
      } else if (!(isSafeControlText(o.value, 120) || (!isSelect && typeof o.value === "number" && Number.isInteger(o.value)))) {
        return fail("validation", `Control "${c.id}" option value is unsafe.`);
      }
      if (seen.has(o.value as string | number)) return fail("validation", `Control "${c.id}" repeats option value "${String(o.value)}".`);
      seen.add(o.value as string | number);
    }
  }
  if (c.max_length !== undefined) {
    if (typeof c.max_length !== "number" || !Number.isInteger(c.max_length) || c.max_length < 1 || c.max_length > 1000) {
      return fail("validation", `Control "${c.id}" has invalid max_length.`);
    }
  }
  if (c.asset_id !== undefined && !isSafeControlId(c.asset_id)) {
    return fail("validation", `Control "${c.id}" has invalid asset_id.`);
  }
  return { ok: true };
}

function validateValueAgainstControl(c: Control, value: unknown): ControlCheck {
  const optionValues = c.kind === "select" || c.kind === "multi_select" ? (c.options ?? []).map((o) => o.value) : [];
  switch (c.value_type) {
    case "boolean":
      return typeof value === "boolean" ? { ok: true } : fail("invalid_value", `"${c.label}" is on or off.`);
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) return fail("invalid_value", `"${c.label}" is a whole number.`);
      if (c.kind === "select") return optionValues.includes(value) ? { ok: true } : fail("invalid_value", `"${c.label}" has no option ${value}.`);
      if (c.min === undefined || c.max === undefined || !Number.isInteger(c.min) || !Number.isInteger(c.max) || c.min > c.max) {
        return fail("validation", `"${c.label}" has invalid range bounds.`);
      }
      if (value < c.min || value > c.max) return fail("invalid_value", `"${c.label}" is outside ${c.min}..${c.max}.`);
      return { ok: true };
    }
    case "string[]": {
      if (!Array.isArray(value) || value.some((v) => !isSafeControlText(v, 200))) return fail("invalid_value", `"${c.label}" is a list of safe text items.`);
      if (new Set(value).size !== value.length) return fail("invalid_value", `"${c.label}" repeats an item.`);
      const bad = value.find((v) => !optionValues.includes(v));
      return bad === undefined ? { ok: true } : fail("invalid_value", `"${c.label}" has no option "${bad}".`);
    }
    case "string": {
      const maxLen = c.max_length ?? 400;
      if (typeof value !== "string") return fail("invalid_value", `"${c.label}" is text.`);
      if (value.length > maxLen) return fail("invalid_value", `"${c.label}" is over ${maxLen} characters.`);
      if (!isSafeControlText(value, maxLen)) {
        return fail("invalid_value", `"${c.label}" contains disallowed characters or markup.`);
      }
      if (c.kind === "select") return optionValues.includes(value) ? { ok: true } : fail("invalid_value", `"${c.label}" has no option "${value}".`);
      return { ok: true };
    }
  }
}

/** Check one value against a control. Codes are upstream's RejectionCode names. */
export function validateControl(controls: Control[], controlId: string, value: unknown): ControlCheck {
  if (!Array.isArray(controls) || !isSafeControlId(controlId)) return fail("unknown_control", `No control "${String(controlId)}".`);
  const c = controls.find((x) => x.id === controlId);
  if (!c) return fail("unknown_control", `No control "${controlId}".`);
  const defCheck = validateControlDefinition(c);
  if (!defCheck.ok) return defCheck;
  if (c.locked) return fail("locked", `"${c.label}" is locked.`);
  return validateValueAgainstControl(c, value);
}

export function controlDefault(controls: Control[], controlId: string): ControlValue | undefined {
  return controls.find((x) => x.id === controlId)?.default_value;
}

export function validateControlSchema(
  raw: unknown,
  opts: { requireStudioAllowlist?: boolean } = {},
): { ok: true; schema: ValidatedControlSchema } | { ok: false; code: SchemaRejectionCode; message: string } {
  let snap: unknown;
  try {
    snap = snapshotPlainControlJson(raw);
  } catch (e) {
    return { ok: false, code: "validation", message: e instanceof Error ? e.message : "Malformed control schema payload." };
  }
  if (!isPlainRecord(snap)) return { ok: false, code: "validation", message: "Control schema must be a plain object." };
  const extraTop = hasOnlyKeys(snap, [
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
  ]);
  if (extraTop) return { ok: false, code: "validation", message: `Unknown schema field "${extraTop}".` };
  if (!(SUPPORTED_CONTROL_SCHEMA_VERSIONS as readonly string[]).includes(String(snap.schema_version))) {
    return { ok: false, code: "unsupported_version", message: `Unsupported control schema version "${String(snap.schema_version)}".` };
  }
  if (snap.contract_status !== "local-consumer-proposal") {
    return { ok: false, code: "validation", message: "Unsupported control contract_status." };
  }
  if (!isSafeControlId(snap.tenant_id) || !isSafeControlId(snap.project_id) || !isSafeControlId(snap.brief_id)) {
    return { ok: false, code: "validation", message: "Invalid tenant_id, project_id, or brief_id in control schema." };
  }
  if (!isPlainRecord(snap.expected_versions) || Object.keys(snap.expected_versions).sort().join(",") !== "brief,composition,design") {
    return { ok: false, code: "validation", message: "expected_versions must declare brief, design, and composition." };
  }
  for (const key of ["brief", "design", "composition"] as const) {
    if (!isSafeControlId(snap.expected_versions[key])) {
      return { ok: false, code: "validation", message: `Invalid expected_versions.${key}.` };
    }
  }
  if (snap.submit_intent !== "apply") {
    return { ok: false, code: "invalid_intent", message: `Disallowed submit_intent "${String(snap.submit_intent)}".` };
  }
  if (snap.approval !== false || snap.purchase !== false) {
    return { ok: false, code: "validation", message: "Control schema cannot grant approval or purchase authority." };
  }
  if (!Array.isArray(snap.controls) || snap.controls.length > 32) {
    return { ok: false, code: "validation", message: "controls must be an array of at most 32 controls." };
  }
  const seenIds = new Set<string>();
  const controlsById = new Map<string, Control>();
  for (const item of snap.controls) {
    if (!isPlainRecord(item)) return { ok: false, code: "validation", message: "Each control must be an object." };
    const extraCtrl = hasOnlyKeys(item, [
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
    ]);
    if (extraCtrl) return { ok: false, code: "validation", message: `Control has disallowed field "${extraCtrl}".` };
    const ctrl = item as unknown as Control;
    const defCheck = validateControlDefinition(ctrl);
    if (!defCheck.ok) return defCheck;
    if (seenIds.has(ctrl.id)) return { ok: false, code: "validation", message: `Duplicate control id "${ctrl.id}".` };
    if (opts.requireStudioAllowlist) {
      const allowed = STUDIO_CONTROL_ALLOWLIST[ctrl.id];
      if (!allowed) return { ok: false, code: "unknown_control", message: `Control "${ctrl.id}" is not allowlisted in this studio.` };
      if (allowed.kind !== ctrl.kind || allowed.value_type !== ctrl.value_type || allowed.field !== ctrl.field || allowed.route !== ctrl.route) {
        return { ok: false, code: "validation", message: `Control "${ctrl.id}" does not match studio allowlist definition.` };
      }
    }
    const defaultCheck = validateValueAgainstControl(ctrl, ctrl.default_value);
    if (!defaultCheck.ok) return defaultCheck;
    seenIds.add(ctrl.id);
    controlsById.set(ctrl.id, ctrl);
  }
  if (!Array.isArray(snap.follow_up_questions) || snap.follow_up_questions.length > 8) {
    return { ok: false, code: "validation", message: "follow_up_questions must be an array of at most 8 items." };
  }
  const seenQuestions = new Set<string>();
  for (const rawQ of snap.follow_up_questions) {
    if (!isPlainRecord(rawQ)) return { ok: false, code: "validation", message: "Follow-up question must be an object." };
    const extraQ = hasOnlyKeys(rawQ, ["id", "label", "field", "route", "when", "required", "locked", "options", "default_value"]);
    if (extraQ) return { ok: false, code: "validation", message: `Follow-up question has unknown field "${extraQ}".` };
    if (!isSafeControlId(rawQ.id) || seenQuestions.has(rawQ.id)) {
      return { ok: false, code: "unknown_question", message: "Follow-up question id is missing or duplicated." };
    }
    if (!isSafeControlText(rawQ.label, 120) || !rawQ.label.trim() || !isSafeControlId(rawQ.field)) {
      return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" has unsafe label or field.` };
    }
    if (!(ALLOWLISTED_CONTROL_ROUTES as readonly string[]).includes(String(rawQ.route))) {
      return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" uses disallowed route.` };
    }
    if (typeof rawQ.required !== "boolean" || typeof rawQ.locked !== "boolean") {
      return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" must declare boolean required and locked.` };
    }
    if (!isPlainRecord(rawQ.when) || hasOnlyKeys(rawQ.when, ["control_id", "value"]) || !isSafeControlId(rawQ.when.control_id) || !isSafeControlText(rawQ.when.value, 120)) {
      return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" has invalid dependency condition.` };
    }
    const dep = controlsById.get(rawQ.when.control_id);
    const whenVal = (rawQ.when as { value: string }).value;
    if (!dep || (dep.kind !== "select" && dep.kind !== "multi_select") || !(dep.options ?? []).some((o) => String(o.value) === whenVal)) {
      return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" depends on unknown control or option.` };
    }
    if (!Array.isArray(rawQ.options) || rawQ.options.length === 0) {
      return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" must declare options.` };
    }
    const qOpts = new Set<string>();
    for (const o of rawQ.options as ControlOption[]) {
      if (!isPlainRecord(o) || hasOnlyKeys(o, ["value", "label"]) || !isSafeControlText(o.value, 120) || !isSafeControlText(o.label, 120) || !o.label.trim() || qOpts.has(o.value)) {
        return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" has invalid options.` };
      }
      qOpts.add(o.value);
    }
    if (!isSafeControlText(rawQ.default_value, 120) || !qOpts.has(rawQ.default_value)) {
      return { ok: false, code: "validation", message: `Follow-up question "${rawQ.id}" default_value is not an option.` };
    }
    seenQuestions.add(rawQ.id);
  }
  return { ok: true, schema: snap as unknown as ValidatedControlSchema };
}

export function validateDesignControlEnvelope(
  raw: unknown,
  opts: { requireRealHash?: boolean; expectedScope?: ControlScope } = {},
): { ok: true; envelope: DesignControlSchema } | { ok: false; code: SchemaRejectionCode; message: string } {
  let snap: unknown;
  try {
    snap = snapshotPlainControlJson(raw);
  } catch (e) {
    return { ok: false, code: "validation", message: e instanceof Error ? e.message : "Malformed DesignControlSchema envelope." };
  }
  if (!isPlainRecord(snap)) return { ok: false, code: "validation", message: "DesignControlSchema must be a plain object." };
  const extra = hasOnlyKeys(snap, [
    "contract",
    "schema_version",
    "event_id",
    "tenant_id",
    "project_id",
    "correlation_id",
    "producer",
    "occurred_at",
    "ingested_at",
    "environment",
    "billing_mode",
    "source_refs",
    "control_contract",
    "control_schema_version",
    "expected_versions",
    "control_schema_hash",
  ]);
  if (extra) return { ok: false, code: "validation", message: `Unknown DesignControlSchema field "${extra}".` };
  if (snap.contract !== "DesignControlSchema") {
    return { ok: false, code: "validation", message: `Unexpected contract "${String(snap.contract)}".` };
  }
  if (snap.schema_version !== SUPPORTED_DESIGN_CONTROL_CONTRACT_VERSION) {
    return { ok: false, code: "unsupported_version", message: `Unsupported DesignControlSchema version "${String(snap.schema_version)}".` };
  }
  if (snap.control_contract !== "creative-controls") {
    return { ok: false, code: "validation", message: `Unsupported control_contract "${String(snap.control_contract)}".` };
  }
  if (snap.control_schema_version !== "1.0" && snap.control_schema_version !== "1.1") {
    return { ok: false, code: "unsupported_version", message: `Unsupported control_schema_version "${String(snap.control_schema_version)}".` };
  }
  for (const idField of ["event_id", "tenant_id", "project_id", "correlation_id"] as const) {
    if (!isSafeControlId(snap[idField])) {
      return { ok: false, code: "validation", message: `Invalid ${idField} in DesignControlSchema.` };
    }
  }
  if (!isSafeControlText(snap.producer, 120) || !(snap.producer as string).trim()) {
    return { ok: false, code: "validation", message: "Invalid producer in DesignControlSchema." };
  }
  for (const dateField of ["occurred_at", "ingested_at"] as const) {
    if (!isSafeControlText(snap[dateField], 64) || Number.isNaN(Date.parse(snap[dateField] as string))) {
      return { ok: false, code: "validation", message: `Invalid timestamp ${dateField} in DesignControlSchema.` };
    }
  }
  if (!["development", "test", "production"].includes(String(snap.environment))) {
    return { ok: false, code: "validation", message: "Invalid environment in DesignControlSchema." };
  }
  if (!["live", "sandbox", "simulated"].includes(String(snap.billing_mode))) {
    return { ok: false, code: "validation", message: "Invalid billing_mode in DesignControlSchema." };
  }
  if (!Array.isArray(snap.source_refs) || snap.source_refs.length > 64 || snap.source_refs.some((r) => !isSafeControlText(r, 200) || !(r as string).trim())) {
    return { ok: false, code: "validation", message: "Invalid source_refs in DesignControlSchema." };
  }
  if (!isPlainRecord(snap.expected_versions) || Object.keys(snap.expected_versions).sort().join(",") !== "brief,composition,design") {
    return { ok: false, code: "validation", message: "Invalid expected_versions in DesignControlSchema." };
  }
  for (const k of ["brief", "design", "composition"] as const) {
    if (!isSafeControlId(snap.expected_versions[k])) {
      return { ok: false, code: "validation", message: `Invalid expected_versions.${k} in DesignControlSchema.` };
    }
  }
  const hash = snap.control_schema_hash;
  const isRealHash = typeof hash === "string" && SHA256_RE.test(hash);
  const isPendingHash = typeof hash === "string" && hash.startsWith("PENDING_") && isSafeControlId(hash);
  if (opts.requireRealHash ? !isRealHash : !isRealHash && !isPendingHash) {
    return { ok: false, code: "validation", message: "Invalid control_schema_hash in DesignControlSchema." };
  }
  if (opts.expectedScope && (snap.tenant_id !== opts.expectedScope.tenantId || snap.project_id !== opts.expectedScope.projectId)) {
    return { ok: false, code: "validation", message: "DesignControlSchema scope does not match active tenant/project." };
  }
  return { ok: true, envelope: snap as unknown as DesignControlSchema };
}

export async function validateDesignControlSchema(
  envelope: unknown,
  innerSchema?: unknown,
  opts: { requireRealHash?: boolean; expectedScope?: ControlScope; requireStudioAllowlist?: boolean } = {},
): Promise<{ ok: true; envelope: DesignControlSchema; schema?: ValidatedControlSchema } | { ok: false; code: SchemaRejectionCode; message: string }> {
  const envCheck = validateDesignControlEnvelope(envelope, opts);
  if (!envCheck.ok) return envCheck;
  if (innerSchema === undefined) return envCheck;
  const innerCheck = validateControlSchema(innerSchema, { requireStudioAllowlist: opts.requireStudioAllowlist });
  if (!innerCheck.ok) return innerCheck;
  const env = envCheck.envelope;
  const inner = innerCheck.schema;
  if (env.control_schema_version !== inner.schema_version.split("/")[1]) {
    return { ok: false, code: "unsupported_version", message: "DesignControlSchema control_schema_version does not match inner schema_version." };
  }
  if (env.tenant_id !== inner.tenant_id || env.project_id !== inner.project_id) {
    return { ok: false, code: "validation", message: "DesignControlSchema tenant/project does not match inner control schema." };
  }
  if (canonicalJson(env.expected_versions) !== canonicalJson(inner.expected_versions)) {
    return { ok: false, code: "stale_version", message: "DesignControlSchema expected_versions does not match inner control schema." };
  }
  if (!env.control_schema_hash.startsWith("PENDING_")) {
    const computed = await controlSchemaHash(inner);
    if (env.control_schema_hash !== computed) {
      return { ok: false, code: "stale_schema", message: "DesignControlSchema control_schema_hash does not match canonical inner schema." };
    }
  }
  return { ok: true, envelope: env, schema: inner };
}

export function buildDefaultControlDraft(schema: ValidatedControlSchema | ControlSchema): ControlDraft {
  const selections: Record<string, ControlValue> = {};
  for (const c of schema.controls) {
    selections[c.id] = Array.isArray(c.default_value) ? [...c.default_value] : c.default_value;
  }
  const draft: ControlDraft = { selections, answers: {} };
  for (const q of activeFollowUpQuestions(schema, draft)) {
    draft.answers[q.id] = q.default_value;
  }
  return draft;
}

export function activeFollowUpQuestions(schema: ValidatedControlSchema | ControlSchema, draft: ControlDraft): FollowUpQuestion[] {
  const qs = (schema.follow_up_questions ?? []) as FollowUpQuestion[];
  return qs.filter((q) => draft.selections[q.when.control_id] === q.when.value);
}

export function validateControlDraft(schemaRaw: unknown, draftRaw: unknown): DraftValidationResult {
  const schemaCheck = validateControlSchema(schemaRaw);
  if (!schemaCheck.ok) {
    return { ok: false, code: schemaCheck.code, message: schemaCheck.message, fieldErrors: {} };
  }
  const schema = schemaCheck.schema;
  let draftSnap: unknown;
  try {
    draftSnap = snapshotPlainControlJson(draftRaw);
  } catch (e) {
    return { ok: false, code: "validation", message: e instanceof Error ? e.message : "Malformed control draft.", fieldErrors: {} };
  }
  if (!isPlainRecord(draftSnap) || hasOnlyKeys(draftSnap, ["selections", "answers"]) || !isPlainRecord(draftSnap.selections) || !isPlainRecord(draftSnap.answers)) {
    return { ok: false, code: "validation", message: "Draft must contain selections and answers objects.", fieldErrors: {} };
  }
  const selections = draftSnap.selections as Record<string, ControlValue>;
  const answers = draftSnap.answers as Record<string, string>;
  const knownIds = new Set(schema.controls.map((c) => c.id));
  const unknownSel = Object.keys(selections).find((id) => !knownIds.has(id));
  if (unknownSel) {
    return { ok: false, code: "unknown_control", message: `Unknown control "${unknownSel}".`, fieldErrors: { [unknownSel]: `Unknown control "${unknownSel}".` } };
  }
  const fieldErrors: Record<string, string> = {};
  let firstCode: SchemaRejectionCode | null = null;
  let firstMessage = "";
  const changes: ControlChange[] = [];

  for (const c of schema.controls) {
    if (!Object.hasOwn(selections, c.id)) {
      const msg = `Missing selection for "${c.label}".`;
      fieldErrors[c.id] = msg;
      if (!firstCode) { firstCode = "validation"; firstMessage = msg; }
      continue;
    }
    const val = selections[c.id];
    const sameAsDefault = canonicalJson(val) === canonicalJson(c.default_value);
    if (c.locked) {
      if (!sameAsDefault) {
        const msg = `"${c.label}" is locked.`;
        fieldErrors[c.id] = msg;
        if (!firstCode) { firstCode = "locked"; firstMessage = msg; }
      }
      continue;
    }
    const check = validateValueAgainstControl(c, val);
    if (!check.ok) {
      fieldErrors[c.id] = check.message;
      if (!firstCode) { firstCode = check.code; firstMessage = check.message; }
      continue;
    }
    if (!sameAsDefault) {
      changes.push({
        controlId: c.id,
        field: c.field,
        route: c.route,
        value: val,
        previousValue: c.default_value,
        ...(c.asset_id ? { asset_id: c.asset_id } : {}),
      });
    }
  }

  const draftTyped: ControlDraft = { selections, answers };
  const active = activeFollowUpQuestions(schema, draftTyped);
  const activeIds = new Set(active.map((q) => q.id));
  const extraAnswer = Object.keys(answers).find((id) => !activeIds.has(id));
  if (extraAnswer) {
    const msg = `Unexpected follow-up answer "${extraAnswer}".`;
    fieldErrors[extraAnswer] = msg;
    if (!firstCode) { firstCode = "unknown_question"; firstMessage = msg; }
  }
  for (const q of active) {
    const ans = answers[q.id];
    if (typeof ans !== "string" || !q.options.some((o) => o.value === ans)) {
      const msg = `Answer required for "${q.label}".`;
      fieldErrors[q.id] = msg;
      if (!firstCode) { firstCode = "follow_up_required"; firstMessage = msg; }
      continue;
    }
    if (q.locked && ans !== q.default_value) {
      const msg = `"${q.label}" is locked.`;
      fieldErrors[q.id] = msg;
      if (!firstCode) { firstCode = "locked"; firstMessage = msg; }
      continue;
    }
    if (ans !== q.default_value) {
      changes.push({ controlId: q.id, field: q.field, route: q.route, value: ans, previousValue: q.default_value });
    }
  }

  if (firstCode) {
    return { ok: false, code: firstCode, message: firstMessage, fieldErrors };
  }
  if (changes.length === 0) {
    return { ok: false, code: "no_changes", message: "No design control changes to apply.", fieldErrors: {} };
  }
  return {
    ok: true,
    changes,
    compositionChanges: changes.filter((ch) => ch.route === "composition.update"),
    artworkChanges: changes.filter((ch) => ch.route === "artwork.edit"),
    activeQuestions: active,
    dirtiesApproval: true,
  };
}

export interface ControlApplySubmission {
  action_version: "creative-apply/1.1";
  schema_version: "creative-controls/1.0" | "creative-controls/1.1";
  action_id: string;
  tenant_id: string;
  project_id: string;
  brief_id: string;
  expected_versions: { brief: string; design: string; composition: string };
  control_schema_hash: Sha256;
  intent: "apply";
  approval: false;
  purchase: false;
  draft: ControlDraft;
  draft_hash: string;
  compositionChanges: ControlChange[];
  artworkChanges: ControlChange[];
}

export async function buildControlApplySubmission(
  schemaRaw: unknown,
  draftRaw: unknown,
  opts: { actionId: string; requireStudioAllowlist?: boolean },
): Promise<
  | { ok: true; submission: ControlApplySubmission }
  | { ok: false; code: SchemaRejectionCode; message: string; fieldErrors: Record<string, string> }
> {
  if (!isSafeControlId(opts.actionId)) {
    return { ok: false, code: "validation", message: "Invalid action_id for control submission.", fieldErrors: {} };
  }
  const schemaCheck = validateControlSchema(schemaRaw, { requireStudioAllowlist: opts.requireStudioAllowlist });
  if (!schemaCheck.ok) {
    return { ok: false, code: schemaCheck.code, message: schemaCheck.message, fieldErrors: {} };
  }
  const draftCheck = validateControlDraft(schemaCheck.schema, draftRaw);
  if (!draftCheck.ok) return draftCheck;
  const schema = schemaCheck.schema;
  const draft = snapshotPlainControlJson(draftRaw) as ControlDraft;
  const [schemaHash, draftHash] = await Promise.all([controlSchemaHash(schema), canonicalSha256Hex(draft)]);
  return {
    ok: true,
    submission: {
      action_version: "creative-apply/1.1",
      schema_version: schema.schema_version,
      action_id: opts.actionId,
      tenant_id: schema.tenant_id,
      project_id: schema.project_id,
      brief_id: schema.brief_id,
      expected_versions: { ...schema.expected_versions },
      control_schema_hash: schemaHash,
      intent: "apply",
      approval: false,
      purchase: false,
      draft,
      draft_hash: draftHash,
      compositionChanges: draftCheck.compositionChanges,
      artworkChanges: draftCheck.artworkChanges,
    },
  };
}

export type ApplyControlDraftResult =
  | {
      ok: true;
      stub: Stub;
      compositionChanges: ControlChange[];
      artworkChanges: ControlChange[];
      needsArtworkDispatch: boolean;
    }
  | {
      ok: false;
      code: SchemaRejectionCode;
      message: string;
      fieldErrors: Record<string, string>;
    };

/** Apply validated studio control draft changes to a stub. Fails closed on schema, version, lock, or range errors. */
export function applyControlDraftToStub(
  stub: Stub,
  schemaRaw: unknown,
  draftRaw: unknown,
  opts: { allowArtworkUpdates?: boolean } = {},
): ApplyControlDraftResult {
  const schemaCheck = validateControlSchema(schemaRaw, { requireStudioAllowlist: true });
  if (!schemaCheck.ok) {
    return { ok: false, code: schemaCheck.code, message: schemaCheck.message, fieldErrors: {} };
  }
  const schema = schemaCheck.schema;
  const cur = currentVersion(stub);
  if (schema.expected_versions.design !== cur.id) {
    return {
      ok: false,
      code: "stale_version",
      message: "The stub version changed since these controls were opened. Reload controls before applying.",
      fieldErrors: {},
    };
  }
  const draftCheck = validateControlDraft(schema, draftRaw);
  if (!draftCheck.ok) return draftCheck;

  let next = stub;
  for (const ch of draftCheck.compositionChanges) {
    switch (ch.controlId) {
      case "edition":
        next = setEdition(next, ch.value as Edition);
        break;
      case "title_font":
        if (isTypographyFieldLocked(next, "title")) {
          return { ok: false, code: "locked", message: '"Title font" is locked.', fieldErrors: { title_font: '"Title font" is locked.' } };
        }
        next = setFont(next, ch.value as 0 | 1 | 2 | 3);
        break;
      case "title_font_family":
      case "subtitle_font_family":
      case "meta_font_family":
      case "facts_font_family": {
        const field = ch.controlId.replace("_font_family", "") as TypographyField;
        if (isTypographyFieldLocked(next, field)) {
          return { ok: false, code: "locked", message: `"${FIELD_LABELS[field]} font family" is locked.`, fieldErrors: { [ch.controlId]: "Locked." } };
        }
        const updated = setFieldFontFamily(next, field, ch.value as string);
        if (updated === next) {
          return { ok: false, code: "invalid_value", message: `Font "${String(ch.value)}" is not cleared.`, fieldErrors: { [ch.controlId]: "Unknown font." } };
        }
        next = updated;
        break;
      }
      case "title_size_pt":
      case "subtitle_size_pt":
      case "meta_size_pt":
      case "facts_size_pt": {
        const field = ch.controlId.replace("_size_pt", "") as TypographyField;
        if (isTypographyFieldLocked(next, field)) {
          return { ok: false, code: "locked", message: `"${FIELD_LABELS[field]} size" is locked.`, fieldErrors: { [ch.controlId]: "Locked." } };
        }
        const updated = setFieldFontSize(next, field, ch.value as number);
        if (updated === next && resolveFieldTypography(next, field).sizePt !== ch.value) {
          return { ok: false, code: "invalid_value", message: `Size ${String(ch.value)} pt is outside allowed bounds.`, fieldErrors: { [ch.controlId]: "Out of bounds." } };
        }
        next = updated;
        break;
      }
      case "title_colour":
        next = setTitleColour(next, ch.value as string);
        break;
      case "foil_title":
        if (next.personal.foilTitle !== Boolean(ch.value)) next = toggleFoil(next);
        break;
      case "finish":
        next = setFinish(next, ch.value as Finish);
        break;
      case "kept_facts": {
        const wanted = new Set(ch.value as string[]);
        const idCounts = new Map<string, number>();
        for (const f of next.event.facts) idCounts.set(f.id, (idCounts.get(f.id) ?? 0) + 1);
        const facts = next.event.facts.map((f) => {
          const key = factKey(f);
          const kept = wanted.has(key) || (idCounts.get(f.id) === 1 && wanted.has(f.id));
          if (!!f.kept === kept || isCoreFact(f) || !isFactEligible(next, f) || resolveFact(next.event.facts, key) !== f) return f;
          return { ...f, kept };
        });
        next = { ...next, event: { ...next.event, facts } };
        break;
      }
      case "hidden_facts": {
        const wanted = new Set(ch.value as string[]);
        const idCounts = new Map<string, number>();
        for (const f of next.event.facts) idCounts.set(f.id, (idCounts.get(f.id) ?? 0) + 1);
        next = setHidden(next, "subtitle", wanted.has("subtitle"));
        next = setHidden(next, "facts", wanted.has("facts"));
        for (const f of next.event.facts) {
          const key = factKey(f);
          const hiddenNow = next.personal.hiddenFields.includes(key) || next.personal.hiddenFields.includes(f.id);
          const wantHidden = wanted.has(key) || (idCounts.get(f.id) === 1 && wanted.has(f.id));
          if (hiddenNow !== wantHidden) {
            next = setHidden(next, key, wantHidden);
          }
        }
        break;
      }
      case "note": {
        const text = (ch.value as string).trim();
        next = { ...next, personal: { ...next.personal, note: text || undefined } };
        break;
      }
      default:
        return { ok: false, code: "unknown_control", message: `Control "${ch.controlId}" has no binding.`, fieldErrors: { [ch.controlId]: "Unknown control." } };
    }
  }

  if (draftCheck.artworkChanges.length > 0 && opts.allowArtworkUpdates) {
    if (requiredBlockers(next).length > 0) {
      return {
        ok: false,
        code: "unavailable",
        message: "Resolve required event facts before regenerating artwork.",
        fieldErrors: {},
      };
    }
    const baseArt = currentVersion(next).art;
    const vibeChange = draftCheck.artworkChanges.find((c) => c.controlId === "art_vibe");
    const seedChange = draftCheck.artworkChanges.find((c) => c.controlId === "art_seed");
    const vibe = vibeChange ? ((vibeChange.value as string) || undefined) : baseArt.vibe;
    const seed = seedChange ? (seedChange.value as number) : baseArt.seed;
    next = addArtVersion(next, {
      kind: "procedural",
      seed,
      ...(vibe ? { vibe } : {}),
      provenance: "simulated",
    });
  }

  return {
    ok: true,
    stub: next,
    compositionChanges: draftCheck.compositionChanges,
    artworkChanges: draftCheck.artworkChanges,
    needsArtworkDispatch: draftCheck.artworkChanges.length > 0 && !opts.allowArtworkUpdates,
  };
}

/** Validate an agent action against the declarative controls schema before applying it to a stub (non-throwing). */
export function validateAgentActionAgainstControls(
  stub: Stub,
  action: { type: string; field?: string; value?: unknown; edition?: unknown; finish?: unknown; material?: unknown },
  schemaOverride?: unknown,
): ControlCheck {
  let controls: Control[];
  const useLocalKeys = schemaOverride === undefined;
  if (schemaOverride !== undefined) {
    const checked = validateControlSchema(schemaOverride, { requireStudioAllowlist: true });
    if (!checked.ok) return fail(checked.code as RejectionCode, checked.message);
    controls = checked.schema.controls;
  } else {
    controls = localStudioControls(stub);
  }
  switch (action.type) {
    case "set_style":
      return validateControl(controls, "edition", action.edition);
    case "set_finish":
      return validateControl(controls, "finish", action.finish);
    case "set_text":
      if (action.field === "note") return validateControl(controls, "note", action.value);
      return { ok: true };
    case "set_fact":
      if (action.field === "keep" || action.field === "unkeep") {
        if (typeof action.value !== "string" || action.value.startsWith("ce_")) {
          return { ok: true };
        }
        const sourceMatches = stub.event.facts.filter((f) => f.id === action.value);
        const target = sourceMatches.length === 1 ? sourceMatches[0] : undefined;
        if (!target || !resolveFact(stub.event.facts, factKey(target))) {
          // Let applyToStub report not_found when the fact does not resolve uniquely on the stub.
          return { ok: true };
        }
        const targetToken = useLocalKeys ? factKey(target) : target.id;
        const keptCtrl = controls.find((c) => c.id === "kept_facts");
        const allowedTokens = new Set((keptCtrl?.options ?? []).map((o) => String(o.value)));
        if (!allowedTokens.has(targetToken)) {
          return { ok: true };
        }
        const currentKept = Array.isArray(keptCtrl?.default_value) ? (keptCtrl.default_value as string[]) : [];
        const nextKept =
          action.field === "keep"
            ? (currentKept.includes(targetToken) ? currentKept : [...currentKept, targetToken])
            : currentKept.filter((id) => id !== targetToken);
        return validateControl(controls, "kept_facts", nextKept);
      }
      return { ok: true };
    default:
      return { ok: true };
  }
}
