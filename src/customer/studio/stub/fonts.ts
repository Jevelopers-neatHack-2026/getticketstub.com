// Curated typography catalog, point-size bounds, organizer lock validation, and readiness/batch checks (issue #92).
// Pure data & functions (no React, no storage, no DOM requirement except optional font check).
// Commercial print PDF/press shaping parity remains gated on print-production#8; only SIL OFL 1.1 fonts self-hosted
// via next/font/google appear in CURATED_FONTS.
import { includedExtraFacts } from "../facts/inclusion";
import {
  TYPOGRAPHY_FIELDS,
  currentVersion,
  type Edition,
  type FieldTypography,
  type Stub,
  type TypographyField,
  type TypographySettings,
} from "../types";

export const CURATED_FONT_CATALOG_VERSION = "2026-10-12.1";

export type FontCategory = "serif" | "sans" | "display" | "monospace";
export type FontScript = "latin" | "latin-ext";

export interface CuratedFont {
  id: string;
  name: string;
  category: FontCategory;
  /** True for the original baseline webfonts (Fraunces, Inter Tight). */
  baseline: boolean;
  status: "cleared";
  provenance: "next/font/google";
  license: "SIL OFL 1.1";
  permittedUse: readonly ["web-preview", "digital-export"];
  note: string;
  fileVersion: string;
  /** Auditable mapping from catalog ID to the self-hosted next/font/google CSS variable & loader. */
  fileRef: string;
  cssVar: string;
  cssStack: string;
  weights: readonly number[];
  styles: readonly ("normal" | "italic")[];
  scripts: readonly FontScript[];
  fallbackId: string;
  sampleText: string;
  keywords: readonly string[];
}

export const CURATED_FONTS: readonly CuratedFont[] = [
  {
    id: "fraunces",
    name: "Fraunces",
    category: "display",
    baseline: true,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "Baseline variable display serif (print press parity pending print-production#8).",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:Fraunces",
    cssVar: "--font-display",
    cssStack: 'var(--font-display), "Fraunces", Georgia, serif',
    weights: [400, 500, 600, 700, 800],
    styles: ["normal", "italic"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "playfair-display",
    sampleText: "Admit One · Sat 20:00",
    keywords: ["serif", "display", "editorial", "warm", "variable"],
  },
  {
    id: "inter-tight",
    name: "Inter Tight",
    category: "sans",
    baseline: true,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "Baseline condensed neo-grotesque UI sans (print press parity pending print-production#8).",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:Inter_Tight",
    cssVar: "--font-ui",
    cssStack: 'var(--font-ui), "Inter Tight", "Segoe UI", system-ui, sans-serif',
    weights: [400, 500, 600, 700, 800],
    styles: ["normal", "italic"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "space-grotesk",
    sampleText: "Row A · Seat 12 · Main Floor",
    keywords: ["sans", "clean", "ui", "modern", "legible"],
  },
  {
    id: "playfair-display",
    name: "Playfair Display",
    category: "serif",
    baseline: false,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "High-contrast transitional serif for concert and theatre bills.",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:Playfair_Display",
    cssVar: "--font-serif-editorial",
    cssStack: 'var(--font-serif-editorial), "Playfair Display", Georgia, serif',
    weights: [400, 500, 600, 700, 800, 900],
    styles: ["normal", "italic"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "fraunces",
    sampleText: "Symphony Hall · Opening Night",
    keywords: ["serif", "theatre", "classic", "high-contrast", "italic"],
  },
  {
    id: "libre-baskerville",
    name: "Libre Baskerville",
    category: "serif",
    baseline: false,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "Book-weight letterpress serif tuned for crisp small-text legibility.",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:Libre_Baskerville",
    cssVar: "--font-serif-book",
    cssStack: 'var(--font-serif-book), "Libre Baskerville", Georgia, serif',
    weights: [400, 700],
    styles: ["normal", "italic"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "fraunces",
    sampleText: "Letterpress Cotton · Section B",
    keywords: ["serif", "book", "letterpress", "baskerville", "traditional"],
  },
  {
    id: "space-grotesk",
    name: "Space Grotesk",
    category: "sans",
    baseline: false,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "Geometric tech-festival sans serif with distinct tabular details.",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:Space_Grotesk",
    cssVar: "--font-sans-grotesk",
    cssStack: 'var(--font-sans-grotesk), "Space Grotesk", system-ui, sans-serif',
    weights: [300, 400, 500, 600, 700],
    styles: ["normal"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "inter-tight",
    sampleText: "NEATHACK 2026 · STAGE ONE",
    keywords: ["sans", "geometric", "tech", "modern", "grotesk"],
  },
  {
    id: "oswald",
    name: "Oswald",
    category: "display",
    baseline: false,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "Condensed gothic headline face suited to bold posters and narrow stubs.",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:Oswald",
    cssVar: "--font-display-condensed",
    cssStack: 'var(--font-display-condensed), "Oswald", "Arial Narrow", sans-serif',
    weights: [200, 300, 400, 500, 600, 700],
    styles: ["normal"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "inter-tight",
    sampleText: "HEADLINER TOUR · ARENA",
    keywords: ["display", "condensed", "poster", "tall", "risograph"],
  },
  {
    id: "bebas-neue",
    name: "Bebas Neue",
    category: "display",
    baseline: false,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "All-caps display face for stark festival and sports marquee titles.",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:Bebas_Neue",
    cssVar: "--font-display-poster",
    cssStack: 'var(--font-display-poster), "Bebas Neue", Impact, sans-serif',
    weights: [400],
    styles: ["normal"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "oswald",
    sampleText: "DERBY FINAL · GATE 4",
    keywords: ["display", "caps", "marquee", "sports", "poster"],
  },
  {
    id: "jetbrains-mono",
    name: "JetBrains Mono",
    category: "monospace",
    baseline: false,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "Crisp monospace with slashed zero and clear tabular seat alignment.",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:JetBrains_Mono",
    cssVar: "--font-mono-tech",
    cssStack: 'var(--font-mono-tech), "JetBrains Mono", ui-monospace, monospace',
    weights: [400, 500, 600, 700, 800],
    styles: ["normal", "italic"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "ibm-plex-mono",
    sampleText: "SEC 104 · ROW C · SEAT 08",
    keywords: ["mono", "monospace", "tabular", "code", "thermal", "ticket"],
  },
  {
    id: "ibm-plex-mono",
    name: "IBM Plex Mono",
    category: "monospace",
    baseline: false,
    status: "cleared",
    provenance: "next/font/google",
    license: "SIL OFL 1.1",
    permittedUse: ["web-preview", "digital-export"],
    note: "Box-office mechanical monospace for dates, receipts, and seat codes.",
    fileVersion: CURATED_FONT_CATALOG_VERSION,
    fileRef: "next/font/google:IBM_Plex_Mono",
    cssVar: "--font-mono-thermal",
    cssStack: 'var(--font-mono-thermal), "IBM Plex Mono", ui-monospace, monospace',
    weights: [400, 600],
    styles: ["normal", "italic"],
    scripts: ["latin", "latin-ext"],
    fallbackId: "jetbrains-mono",
    sampleText: "BOX OFFICE · 19:30 DOORS",
    keywords: ["mono", "monospace", "box-office", "classic", "receipt"],
  },
] as const;

export const CURATED_FONT_BY_ID: ReadonlyMap<string, CuratedFont> = new Map(
  CURATED_FONTS.map((f) => [f.id, f]),
);

/** Legacy system stacks kept solely for rendering un-migrated historical stubs. Never offered in CURATED_FONTS. */
export const LEGACY_SYSTEM_FONT_STATUS = {
  status: "legacy-system-fallback",
  reason: "Host system font stack retained for legacy compatibility; excluded from curated selectable catalog.",
} as const;

export const FIELD_LABELS: Record<TypographyField, string> = {
  title: "Title",
  subtitle: "Subtitle",
  meta: "Venue & date",
  facts: "Fact line",
};

export const EDITION_DEFAULT_DIMENSIONS_IN: Record<Edition, { widthIn: number; heightIn: number }> = {
  researched: { widthIn: 2, heightIn: 3 },
  risograph: { widthIn: 2, heightIn: 3 },
  minimal: { widthIn: 2, heightIn: 3 },
  letterpress: { widthIn: 5.5, heightIn: 2.9 },
  classic: { widthIn: 5.5, heightIn: 2.3 },
};

export const EDITION_DEFAULT_FONTS: Record<Edition, Record<TypographyField, string>> = {
  researched: { title: "fraunces", subtitle: "fraunces", meta: "inter-tight", facts: "inter-tight" },
  letterpress: { title: "libre-baskerville", subtitle: "libre-baskerville", meta: "libre-baskerville", facts: "libre-baskerville" },
  risograph: { title: "oswald", subtitle: "inter-tight", meta: "inter-tight", facts: "inter-tight" },
  minimal: { title: "inter-tight", subtitle: "inter-tight", meta: "jetbrains-mono", facts: "inter-tight" },
  classic: { title: "ibm-plex-mono", subtitle: "ibm-plex-mono", meta: "ibm-plex-mono", facts: "ibm-plex-mono" },
};

export interface TypographyBounds {
  minPt: number;
  maxPt: number;
  stepPt: number;
  defaultPt: number;
}

export function curatedFontById(id: string | undefined): CuratedFont | undefined {
  return id ? CURATED_FONT_BY_ID.get(id) : undefined;
}

export function searchCuratedFonts(query = "", category?: FontCategory | "all"): CuratedFont[] {
  const q = query.trim().toLowerCase();
  return CURATED_FONTS.filter((f) => {
    if (category && category !== "all" && f.category !== category) return false;
    if (!q) return true;
    return (
      f.name.toLowerCase().includes(q) ||
      f.id.includes(q) ||
      f.category.includes(q) ||
      f.keywords.some((k) => k.includes(q))
    );
  });
}

export function stubDimensionsIn(stub: Pick<Stub, "versions" | "currentVersionId" | "personal">): { widthIn: number; heightIn: number } {
  const spec = stub.personal.stubSize;
  if (spec && Number.isFinite(spec.widthIn) && Number.isFinite(spec.heightIn) && spec.widthIn > 0 && spec.heightIn > 0) {
    return { widthIn: spec.widthIn, heightIn: spec.heightIn };
  }
  const edition = currentVersion(stub as Stub)?.edition ?? "researched";
  return EDITION_DEFAULT_DIMENSIONS_IN[edition] ?? EDITION_DEFAULT_DIMENSIONS_IN.researched;
}

/** Deterministic pt bounds per field and stub dimension (1 pt = 1/72 in). Shared by UI and server validation. */
export function typographyBoundsFor(
  stub: Pick<Stub, "versions" | "currentVersionId" | "personal">,
  field: TypographyField,
): TypographyBounds {
  const { widthIn } = stubDimensionsIn(stub);
  const compact = widthIn < 3.6;
  switch (field) {
    case "title":
      return { minPt: 8, maxPt: compact ? 24 : 36, stepPt: 1, defaultPt: compact ? 14 : 18 };
    case "subtitle":
      return { minPt: 6, maxPt: compact ? 14 : 18, stepPt: 1, defaultPt: compact ? 7 : 9 };
    case "meta":
      return { minPt: 5, maxPt: compact ? 11 : 14, stepPt: 1, defaultPt: compact ? 5 : 7 };
    case "facts":
      return { minPt: 5, maxPt: compact ? 12 : 14, stepPt: 1, defaultPt: compact ? 5 : 7 };
  }
}

/** Converts canonical pt size to zoom-invariant CSS container-width percentage (1 pt = 1/72 in). */
export function ptToCqwCss(sizePt: number, widthIn: number): string {
  const safeWidth = widthIn > 0 ? widthIn : 2;
  const cqw = (sizePt / (safeWidth * 72)) * 100;
  return `${Number(cqw.toFixed(4))}cqw`;
}

export function defaultFieldTypography(stub: Pick<Stub, "versions" | "currentVersionId" | "personal">, field: TypographyField): Required<Pick<FieldTypography, "familyId" | "fontVersion" | "sizePt">> {
  const edition = currentVersion(stub as Stub)?.edition ?? "researched";
  const familyId = EDITION_DEFAULT_FONTS[edition]?.[field] ?? "fraunces";
  const font = curatedFontById(familyId) ?? CURATED_FONTS[0];
  const bounds = typographyBoundsFor(stub, field);
  return {
    familyId: font.id,
    fontVersion: font.fileVersion,
    sizePt: bounds.defaultPt,
  };
}

export interface ResolvedFieldTypography {
  field: TypographyField;
  familyId: string | undefined;
  font: CuratedFont | undefined;
  fontVersion: string | undefined;
  cssStack: string | undefined;
  sizePt: number | undefined;
  sizeCqw: string | undefined;
  fallbackFont: CuratedFont | undefined;
  source: "override" | "default" | "legacy";
  locked: boolean;
}

export function isTypographyFieldLocked(stub: Pick<Stub, "personal">, field: TypographyField): boolean {
  return stub.personal.typography?.lockedFields?.includes(field) === true;
}

function effectiveFieldTypography(typography: TypographySettings | undefined, field: TypographyField): FieldTypography {
  const override = typography?.fields?.[field];
  const def = typography?.defaults?.[field];
  return {
    familyId: override?.familyId ?? def?.familyId,
    sizePt: override?.sizePt ?? def?.sizePt,
    fallbackFamilyId: override?.fallbackFamilyId ?? def?.fallbackFamilyId,
  };
}

export function resolveFieldTypography(stub: Stub, field: TypographyField): ResolvedFieldTypography {
  const typo = stub.personal.typography;
  const locked = isTypographyFieldLocked(stub, field);
  const override = typo?.fields?.[field];
  const def = typo?.defaults?.[field];
  const { widthIn } = stubDimensionsIn(stub);

  const { familyId, sizePt, fallbackFamilyId } = effectiveFieldTypography(typo, field);
  const font = curatedFontById(familyId);
  const fallbackFont = curatedFontById(fallbackFamilyId);
  const source: ResolvedFieldTypography["source"] =
    override?.familyId !== undefined || override?.sizePt !== undefined
      ? "override"
      : def?.familyId !== undefined || def?.sizePt !== undefined
        ? "default"
        : "legacy";

  return {
    field,
    familyId: font?.id,
    font,
    fontVersion: override?.fontVersion ?? def?.fontVersion ?? font?.fileVersion,
    cssStack: font?.cssStack,
    sizePt,
    sizeCqw: sizePt !== undefined ? ptToCqwCss(sizePt, widthIn) : undefined,
    fallbackFont,
    source,
    locked,
  };
}

export type TypographyValidationResult = { ok: true; typography: TypographySettings } | { ok: false; message: string };

function sanitizeFieldEntry(
  raw: unknown,
  field: TypographyField,
  bounds: TypographyBounds,
  label: string,
  clampSizes: boolean,
): { ok: true; entry: FieldTypography } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: `${label} typography for ${field} must be an object.` };
  }
  const obj = raw as Record<string, unknown>;
  const out: FieldTypography = {};
  if (obj.familyId !== undefined) {
    if (typeof obj.familyId !== "string") return { ok: false, message: `Font family for ${field} must be a string.` };
    const font = curatedFontById(obj.familyId);
    if (!font) return { ok: false, message: `Font "${obj.familyId}" is not in the cleared curated catalog.` };
    out.familyId = font.id;
    out.fontVersion = typeof obj.fontVersion === "string" && obj.fontVersion.trim() ? obj.fontVersion.trim().slice(0, 40) : font.fileVersion;
  } else if (obj.fontVersion !== undefined) {
    if (typeof obj.fontVersion !== "string") return { ok: false, message: `Font version for ${field} must be a string.` };
    out.fontVersion = obj.fontVersion.trim().slice(0, 40);
  }
  if (obj.sizePt !== undefined) {
    if (typeof obj.sizePt !== "number" || !Number.isInteger(obj.sizePt)) {
      return { ok: false, message: `Font size for ${FIELD_LABELS[field]} must be a whole point number.` };
    }
    if (!clampSizes && (obj.sizePt < bounds.minPt || obj.sizePt > bounds.maxPt)) {
      return {
        ok: false,
        message: `${FIELD_LABELS[field]} size (${obj.sizePt} pt) must stay between ${bounds.minPt} and ${bounds.maxPt} pt.`,
      };
    }
    out.sizePt = clampSizes ? Math.min(bounds.maxPt, Math.max(bounds.minPt, obj.sizePt)) : obj.sizePt;
  }
  if (obj.fallbackFamilyId !== undefined) {
    if (typeof obj.fallbackFamilyId !== "string") return { ok: false, message: `Fallback font for ${field} must be a string.` };
    const fb = curatedFontById(obj.fallbackFamilyId);
    if (!fb) return { ok: false, message: `Fallback font "${obj.fallbackFamilyId}" is not in the cleared curated catalog.` };
    out.fallbackFamilyId = fb.id;
  }
  return { ok: true, entry: out };
}

/** Validates a stub's typography payload against the cleared catalog and dimension-aware pt bounds. */
export function validateTypographySettings(
  raw: unknown,
  stub: Pick<Stub, "versions" | "currentVersionId" | "personal">,
  options: { clampSizes?: boolean } = {},
): TypographyValidationResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Typography settings must be an object." };
  }
  const obj = raw as Record<string, unknown>;
  const catalogVersion = typeof obj.catalogVersion === "string" && obj.catalogVersion.trim()
    ? obj.catalogVersion.trim().slice(0, 40)
    : CURATED_FONT_CATALOG_VERSION;

  const cleanGroup = (group: unknown, name: string): { ok: true; map: Partial<Record<TypographyField, FieldTypography>> } | { ok: false; message: string } => {
    if (group === undefined) return { ok: true, map: {} };
    if (!group || typeof group !== "object" || Array.isArray(group)) {
      return { ok: false, message: `Typography ${name} must be an object.` };
    }
    const g = group as Record<string, unknown>;
    const map: Partial<Record<TypographyField, FieldTypography>> = {};
    for (const key of Object.keys(g)) {
      if (!(TYPOGRAPHY_FIELDS as readonly string[]).includes(key)) {
        return { ok: false, message: `Unknown typography field "${key}".` };
      }
      const field = key as TypographyField;
      if (g[field] === undefined) continue;
      const checked = sanitizeFieldEntry(g[field], field, typographyBoundsFor(stub, field), name, options.clampSizes === true);
      if (!checked.ok) return checked;
      if (Object.keys(checked.entry).length > 0) map[field] = checked.entry;
    }
    return { ok: true, map };
  };

  const fieldsRes = cleanGroup(obj.fields ?? {}, "fields");
  if (!fieldsRes.ok) return fieldsRes;
  const defaultsRes = cleanGroup(obj.defaults, "defaults");
  if (!defaultsRes.ok) return defaultsRes;

  let lockedFields: TypographyField[] | undefined;
  if (obj.lockedFields !== undefined) {
    if (!Array.isArray(obj.lockedFields)) {
      return { ok: false, message: "Typography lockedFields must be a list." };
    }
    const unique = new Set<TypographyField>();
    for (const item of obj.lockedFields) {
      if (typeof item !== "string") return { ok: false, message: "Locked typography fields must be strings." };
      if (!(TYPOGRAPHY_FIELDS as readonly string[]).includes(item)) {
        return { ok: false, message: `Unknown locked typography field "${item}".` };
      }
      unique.add(item as TypographyField);
    }
    if (unique.size > 0) lockedFields = [...unique];
  }

  return {
    ok: true,
    typography: {
      catalogVersion,
      fields: fieldsRes.map,
      ...(Object.keys(defaultsRes.map).length > 0 ? { defaults: defaultsRes.map } : {}),
      ...(lockedFields ? { lockedFields } : {}),
    },
  };
}

function sameFieldValue(a: FieldTypography | undefined, b: FieldTypography | undefined): boolean {
  return (
    (a?.familyId ?? undefined) === (b?.familyId ?? undefined) &&
    (a?.sizePt ?? undefined) === (b?.sizePt ?? undefined) &&
    (a?.fallbackFamilyId ?? undefined) === (b?.fallbackFamilyId ?? undefined)
  );
}

/** Enforces organizer typography locks on both client and server edits. */
export function enforceTypographyLocks(
  prev: Pick<Stub, "personal">,
  next: Pick<Stub, "personal">,
): { ok: true } | { ok: false; field: TypographyField; message: string } {
  const locked = prev.personal.typography?.lockedFields ?? [];
  if (!locked.length) return { ok: true };

  const prevTypo = prev.personal.typography;
  const nextTypo = next.personal.typography;
  const nextLocked = nextTypo?.lockedFields ?? [];
  for (const field of locked) {
    if (!nextLocked.includes(field)) {
      return { ok: false, field, message: `${FIELD_LABELS[field]} typography lock cannot be removed.` };
    }
    const prevEffective = effectiveFieldTypography(prevTypo, field);
    const nextEffective = effectiveFieldTypography(nextTypo, field);
    if (!sameFieldValue(prevEffective, nextEffective)) {
      return { ok: false, field, message: `${FIELD_LABELS[field]} typography is locked by the organizer.` };
    }
    if (field === "title" && prev.personal.titleFont !== next.personal.titleFont) {
      return { ok: false, field, message: "Title typography is locked by the organizer." };
    }
  }
  return { ok: true };
}

export interface TextScriptReport {
  hasRtl: boolean;
  hasUnsupportedNonLatin: boolean;
  hasCombiningMarks: boolean;
  longestWordChars: number;
  sampleUnsupported: string | null;
}

const RTL_CHAR = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const COMBINING_MARK = /[\u0300-\u036f]/;
// Latin Basic + Latin-1 Supplement + Latin Extended-A/B + common typographic punctuation/currency/symbols
const NON_LATIN_CHAR = /[^\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F\u20A0-\u20CF\u2100-\u214F\u0300-\u036F]/;

export function detectTextScripts(text: string): TextScriptReport {
  const hasRtl = RTL_CHAR.test(text);
  const nonLatinMatch = text.match(NON_LATIN_CHAR);
  const hasUnsupportedNonLatin = nonLatinMatch !== null;
  const hasCombiningMarks = COMBINING_MARK.test(text);
  let longestWordChars = 0;
  for (const w of text.trim().split(/\s+/)) {
    if (w.length > longestWordChars) longestWordChars = w.length;
  }
  return {
    hasRtl,
    hasUnsupportedNonLatin,
    hasCombiningMarks,
    longestWordChars,
    sampleUnsupported: nonLatinMatch ? nonLatinMatch[0] : null,
  };
}

export type TypographyFindingCode =
  | "font_missing"
  | "font_loading"
  | "unsupported_glyph"
  | "rtl_direction"
  | "overflow"
  | "readability";

export interface TypographyFinding {
  field: TypographyField;
  code: TypographyFindingCode;
  severity: "error" | "warn";
  message: string;
  suggestion: string;
  fallbackUsed?: string;
}

export interface StubTypographyInspection {
  findings: TypographyFinding[];
  approvalBlocked: boolean;
  recordedFallbacks: { field: TypographyField; primaryId: string; fallbackId: string; fallbackName: string }[];
}

export function fieldTextFor(stub: Stub, field: TypographyField): string {
  const e = stub.event;
  switch (field) {
    case "title":
      return [e.title, stub.personal.guestName].filter(Boolean).join(" · ");
    case "subtitle":
      return stub.personal.hiddenFields.includes("subtitle") ? "" : (e.subtitle ?? "");
    case "meta":
      return [e.venue, e.city, e.dateISO, e.seat].filter(Boolean).join(" · ");
    case "facts":
      return includedExtraFacts(stub).map((f) => f.label).join(" · ");
  }
}

export type FontLoadState = "ready" | "loading" | "missing";
export type FieldFontStates = Partial<Record<TypographyField, Partial<Record<string, FontLoadState>>>>;

/**
 * Inspects active typography across every text field on a stub for:
 * - missing/loading fonts (blocking approval unless an explicitly approved cleared fallback is recorded & ready)
 * - unsupported glyph/script coverage (non-Latin / RTL detection without silent fallback)
 * - dimension-aware readability & capacity estimates (for single stubs and batch validation)
 */
export function inspectStubTypography(
  stub: Stub,
  opts: {
    fontStates?: Partial<Record<string, FontLoadState>>;
    fieldFontStates?: FieldFontStates;
    layoutFindings?: TypographyFinding[];
  } = {},
): StubTypographyInspection {
  const findings: TypographyFinding[] = [];
  const recordedFallbacks: StubTypographyInspection["recordedFallbacks"] = [];
  const dims = stubDimensionsIn(stub);

  for (const field of TYPOGRAPHY_FIELDS) {
    const text = fieldTextFor(stub, field).trim();
    if (!text) continue;
    const resolved = resolveFieldTypography(stub, field);
    const activeFont = resolved.font;
    const bounds = typographyBoundsFor(stub, field);

    // 1. Font availability check (only when an explicit/default curated font is bound or probe provided)
    const states = opts.fieldFontStates?.[field] ?? opts.fontStates;
    if (activeFont && states) {
      const state = states[activeFont.id] ?? "ready";
      if (state !== "ready") {
        const fb = resolved.fallbackFont;
        const fbState = fb ? (states[fb.id] ?? "ready") : "missing";
        if (fb && fbState === "ready") {
          recordedFallbacks.push({ field, primaryId: activeFont.id, fallbackId: fb.id, fallbackName: fb.name });
        } else {
          findings.push({
            field,
            code: state === "loading" ? "font_loading" : "font_missing",
            severity: "error",
            message: `${FIELD_LABELS[field]} font "${activeFont.name}" is ${state}.`,
            suggestion: fb
              ? `Wait for "${activeFont.name}" or "${fb.name}" to load before approving or exporting.`
              : `Approve fallback font "${curatedFontById(activeFont.fallbackId)?.name ?? "Inter Tight"}" or wait for "${activeFont.name}" to load.`,
          });
        }
      }
    }

    // 2. Glyph / RTL coverage check
    const scriptReport = detectTextScripts(text);
    if (scriptReport.hasUnsupportedNonLatin) {
      findings.push({
        field,
        code: scriptReport.hasRtl ? "rtl_direction" : "unsupported_glyph",
        severity: "error",
        message: scriptReport.hasRtl
          ? `${FIELD_LABELS[field]} includes right-to-left text outside curated Latin font coverage.`
          : `${FIELD_LABELS[field]} contains glyphs outside curated Latin font coverage.`,
        suggestion: "Edit the text to Latin script or wait for multi-script font support before approving or exporting.",
      });
    }

    // 3. Dimension & point-size readability / fit check (estimates line wrapping vs stub physical height/width)
    const sizePt = resolved.sizePt ?? bounds.defaultPt;
    if (sizePt < bounds.minPt || sizePt > bounds.maxPt) {
      findings.push({
        field,
        code: "readability",
        severity: "error",
        message: `${FIELD_LABELS[field]} size (${sizePt} pt) is outside ${bounds.minPt}–${bounds.maxPt} pt.`,
        suggestion: `Set ${FIELD_LABELS[field].toLowerCase()} size between ${bounds.minPt} and ${bounds.maxPt} pt.`,
      });
    }

    // Conservative capacity check: characters that fit cleanly at sizePt across stub width without clipping
    const approxCharWidthPt = sizePt * 0.56;
    const usableWidthPt = dims.widthIn * 72 * 0.82;
    const charsPerLine = Math.max(4, Math.floor(usableWidthPt / approxCharWidthPt));
    const maxLines = field === "title" ? 3 : 2;
    if (scriptReport.longestWordChars > charsPerLine) {
      findings.push({
        field,
        code: "overflow",
        severity: "error",
        message: `${FIELD_LABELS[field]} has a ${scriptReport.longestWordChars}-character word that exceeds line width at ${sizePt} pt.`,
        suggestion: `Reduce ${FIELD_LABELS[field].toLowerCase()} size below ${sizePt} pt or shorten the word.`,
      });
    } else if (text.length > charsPerLine * maxLines) {
      findings.push({
        field,
        code: "overflow",
        severity: "error",
        message: `${FIELD_LABELS[field]} (${text.length} chars) overflows at ${sizePt} pt on ${dims.widthIn} × ${dims.heightIn} in.`,
        suggestion: `Lower ${FIELD_LABELS[field].toLowerCase()} size below ${sizePt} pt, shorten text, or choose a wider stub size.`,
      });
    }
  }

  for (const lf of opts.layoutFindings ?? []) {
    if (!findings.some((f) => f.field === lf.field && f.code === lf.code)) {
      findings.push(lf);
    }
  }

  return {
    findings,
    approvalBlocked: findings.some((f) => f.severity === "error"),
    recordedFallbacks,
  };
}

export interface BatchTypographyFinding extends TypographyFinding {
  rowIndex: number;
  guestName: string;
}

/** Validates typography/overflow/glyph findings across every personalized stub in an organizer batch. */
export function checkBatchTypography(
  stubs: Stub[],
  opts: { fontStates?: Partial<Record<string, FontLoadState>> } = {},
): { ok: boolean; findings: BatchTypographyFinding[] } {
  const findings: BatchTypographyFinding[] = [];
  stubs.forEach((stub, rowIndex) => {
    const guestName = stub.personal.guestName || `Guest ${rowIndex + 1}`;
    const report = inspectStubTypography(stub, opts);
    for (const f of report.findings) {
      findings.push({ ...f, rowIndex, guestName });
    }
  });
  return { ok: findings.every((f) => f.severity !== "error"), findings };
}
