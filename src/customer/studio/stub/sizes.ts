// Researched stub size presets, canonical inch/mm conversions, and bounded custom-dimension validation (issue #91).
// Pure data and functions (no React, no storage). Physical print eligibility stays "unknown"/"preview" until
// print-production#6/#11 and fulfillment-connectors#8/#9 supply confirmed supplier templates and SKUs.
import type { Stub, StubOrientation, StubPerforation, StubSizePresetId, StubSizeSpec } from "../types";

export const MM_PER_INCH = 25.4;
export const DIGITAL_EXPORT_DPI = 300;
export type SizeUnit = "in" | "mm";

export interface StubSizePreset {
  id: StubSizePresetId;
  name: string;
  widthIn: number;
  heightIn: number;
  orientation: StubOrientation;
  templateId: string;
  templateRevision: string;
  exportSupported: true;
  physicalStatus: "unknown" | "preview" | "unsupported";
  source: string;
  reviewed: string;
}

/** Reviewed preset roster from issue #91 size research (2026-10-12). */
export const STUB_SIZE_PRESETS: readonly StubSizePreset[] = [
  {
    id: "classic_5_5x2",
    name: "Classic",
    widthIn: 5.5,
    heightIn: 2,
    orientation: "landscape",
    templateId: "tpl-classic-5.5x2",
    templateRevision: "2026-10-12.1",
    exportSupported: true,
    physicalStatus: "unknown",
    source: "UPrinting & Elite Flyers catalog overlap",
    reviewed: "2026-10-12",
  },
  {
    id: "expanded_5_5x2_75",
    name: "Expanded",
    widthIn: 5.5,
    heightIn: 2.75,
    orientation: "landscape",
    templateId: "tpl-expanded-5.5x2.75",
    templateRevision: "2026-10-12.1",
    exportSupported: true,
    physicalStatus: "unknown",
    source: "UPrinting & Elite Flyers catalog overlap",
    reviewed: "2026-10-12",
  },
  {
    id: "long_8_5x2_75",
    name: "Long",
    widthIn: 8.5,
    heightIn: 2.75,
    orientation: "landscape",
    templateId: "tpl-long-8.5x2.75",
    templateRevision: "2026-10-12.1",
    exportSupported: true,
    physicalStatus: "unknown",
    source: "UPrinting & Elite Flyers catalog overlap",
    reviewed: "2026-10-12",
  },
  {
    id: "stamp_2x3",
    name: "Stamp",
    widthIn: 2,
    heightIn: 3,
    orientation: "portrait",
    templateId: "tpl-stamp-2x3",
    templateRevision: "2026-10-12.1",
    exportSupported: true,
    physicalStatus: "unknown",
    source: "TicketStub portrait format",
    reviewed: "2026-10-12",
  },
] as const;

export const CUSTOM_SIZE_POLICY = {
  minWidthIn: 2.0,
  maxWidthIn: 11.0,
  minHeightIn: 2.0,
  maxHeightIn: 8.5,
  minAspectRatio: 0.25,
  maxAspectRatio: 4.25,
  stepIn: 0.05,
  stepMm: 0.5,
  maxExportDimensionPx: 4096,
  maxExportAreaPx: 12_000_000,
  exportDpi: DIGITAL_EXPORT_DPI,
  templateId: "tpl-custom-digital",
  templateRevision: "2026-10-12.1",
} as const;

/** Exact 25.4 mm/in conversion rounded cleanly for display without mutating canonical inch values. */
export function inchesToMm(inches: number): number {
  return Math.round(inches * MM_PER_INCH * 100) / 100;
}

/** Converts millimeters to canonical inches (exact to 0.0001 in so 139.7 mm -> 5.5 in). */
export function mmToInches(mm: number): number {
  return Math.round((mm / MM_PER_INCH) * 10000) / 10000;
}

export function formatDimValue(inches: number, unit: SizeUnit): string {
  const val = unit === "in" ? Math.round(inches * 100) / 100 : inchesToMm(inches);
  return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(2)));
}

export function formatDimensionsBothUnits(widthIn: number, heightIn: number): string {
  return `${formatDimValue(widthIn, "in")} × ${formatDimValue(heightIn, "in")} in (${formatDimValue(widthIn, "mm")} × ${formatDimValue(heightIn, "mm")} mm)`;
}

export function aspectRatioLabel(widthIn: number, heightIn: number): string {
  if (!Number.isFinite(widthIn) || !Number.isFinite(heightIn) || widthIn <= 0 || heightIn <= 0) return "—";
  const ratio = widthIn / heightIn;
  if (ratio >= 1) return `${Number(ratio.toFixed(2))}:1`;
  return `1:${Number((1 / ratio).toFixed(2))}`;
}

export function exportPixelSize(widthIn: number, heightIn: number, dpi = DIGITAL_EXPORT_DPI): { widthPx: number; heightPx: number; dpi: number } {
  return {
    widthPx: Math.round(widthIn * dpi),
    heightPx: Math.round(heightIn * dpi),
    dpi,
  };
}

export function presetById(id: StubSizePresetId): StubSizePreset | undefined {
  return STUB_SIZE_PRESETS.find((p) => p.id === id);
}

/** Builds a StubSizeSpec from a reviewed preset while preserving explicit orientation (never silently flipping). */
export function presetSizeSpec(
  presetId: StubSizePresetId,
  orientation?: StubOrientation,
  perforation: StubPerforation = "none",
): StubSizeSpec {
  const preset = presetById(presetId) ?? STUB_SIZE_PRESETS[0];
  const targetOrientation = orientation ?? preset.orientation;
  const swap = targetOrientation !== preset.orientation;
  return {
    kind: "preset",
    presetId: preset.id,
    widthIn: swap ? preset.heightIn : preset.widthIn,
    heightIn: swap ? preset.widthIn : preset.heightIn,
    orientation: targetOrientation,
    templateId: preset.templateId,
    templateRevision: preset.templateRevision,
    perforation,
  };
}

export type CustomSizeValidation =
  | { ok: true; spec: StubSizeSpec }
  | { ok: false; message: string; suggestedPresetId: StubSizePresetId };

function nearestPresetFor(widthIn: number, heightIn: number, orientation: StubOrientation): StubSizePresetId {
  if (orientation === "portrait") return "stamp_2x3";
  if (widthIn >= 7.0) return "long_8_5x2_75";
  if (heightIn >= 2.4) return "expanded_5_5x2_75";
  return "classic_5_5x2";
}

/**
 * Validates custom physical/digital dimensions against CUSTOM_SIZE_POLICY.
 * Explicit orientation is preserved: e.g. 2 × 5.5 portrait is never silently rotated to 5.5 × 2 landscape.
 */
export function validateCustomSize(input: {
  width: number;
  height: number;
  unit: SizeUnit;
  displayUnit?: SizeUnit;
  orientation: StubOrientation;
  perforation?: StubPerforation;
}): CustomSizeValidation {
  const { width, height, unit, displayUnit = unit, orientation, perforation = "none" } = input;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {
      ok: false,
      message: "Enter positive numbers for both width and height.",
      suggestedPresetId: orientation === "portrait" ? "stamp_2x3" : "classic_5_5x2",
    };
  }
  const widthIn = unit === "in" ? Math.round(width * 10000) / 10000 : mmToInches(width);
  const heightIn = unit === "in" ? Math.round(height * 10000) / 10000 : mmToInches(height);
  const suggestedPresetId = nearestPresetFor(widthIn, heightIn, orientation);

  if (orientation === "landscape" && widthIn < heightIn) {
    return {
      ok: false,
      message: "In landscape orientation, width must be at least as wide as height. Switch to portrait or swap the numbers.",
      suggestedPresetId,
    };
  }
  if (orientation === "portrait" && heightIn < widthIn) {
    return {
      ok: false,
      message: "In portrait orientation, height must be at least as tall as width. Switch to landscape or swap the numbers.",
      suggestedPresetId,
    };
  }

  const minW = CUSTOM_SIZE_POLICY.minWidthIn;
  const maxW = CUSTOM_SIZE_POLICY.maxWidthIn;
  const minH = CUSTOM_SIZE_POLICY.minHeightIn;
  const maxH = CUSTOM_SIZE_POLICY.maxHeightIn;
  if (widthIn < minW || widthIn > maxW || heightIn < minH || heightIn > maxH) {
    return {
      ok: false,
      message:
        displayUnit === "in"
          ? `Supported custom sizes are ${minW}–${maxW} in wide by ${minH}–${maxH} in tall.`
          : `Supported custom sizes are ${inchesToMm(minW)}–${inchesToMm(maxW)} mm wide by ${inchesToMm(minH)}–${inchesToMm(maxH)} mm tall.`,
      suggestedPresetId,
    };
  }

  const aspect = widthIn / heightIn;
  if (aspect < CUSTOM_SIZE_POLICY.minAspectRatio || aspect > CUSTOM_SIZE_POLICY.maxAspectRatio) {
    return {
      ok: false,
      message: `Aspect ratio ${aspectRatioLabel(widthIn, heightIn)} is outside supported digital bounds (${CUSTOM_SIZE_POLICY.minAspectRatio}:1 to ${CUSTOM_SIZE_POLICY.maxAspectRatio}:1).`,
      suggestedPresetId,
    };
  }

  const px = exportPixelSize(widthIn, heightIn);
  if (px.widthPx > CUSTOM_SIZE_POLICY.maxExportDimensionPx || px.heightPx > CUSTOM_SIZE_POLICY.maxExportDimensionPx || px.widthPx * px.heightPx > CUSTOM_SIZE_POLICY.maxExportAreaPx) {
    return {
      ok: false,
      message: `Export size (${px.widthPx} × ${px.heightPx} px) exceeds the digital renderer limit.`,
      suggestedPresetId,
    };
  }

  return {
    ok: true,
    spec: {
      kind: "custom",
      widthIn,
      heightIn,
      orientation,
      templateId: CUSTOM_SIZE_POLICY.templateId,
      templateRevision: CUSTOM_SIZE_POLICY.templateRevision,
      perforation,
    },
  };
}

/** Validates an untrusted StubSizeSpec (e.g. from storage or sync). */
export function isValidStubSizeSpec(v: unknown): v is StubSizeSpec {
  return normalizeStubSizeSpec(v) !== null;
}

/** Validates untrusted size data and returns only its canonical, policy-backed fields. */
export function normalizeStubSizeSpec(v: unknown): StubSizeSpec | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const s = v as Record<string, unknown>;
  if (s.kind !== "preset" && s.kind !== "custom") return null;
  if (typeof s.widthIn !== "number" || typeof s.heightIn !== "number") return null;
  if (s.orientation !== "landscape" && s.orientation !== "portrait") return null;
  if (s.perforation !== undefined && s.perforation !== "none" && s.perforation !== "stub-right" && s.perforation !== "stub-bottom") return null;

  const perforation = (s.perforation ?? "none") as StubPerforation;
  if (s.kind === "preset") {
    if (typeof s.presetId !== "string") return null;
    const preset = STUB_SIZE_PRESETS.find((candidate) => candidate.id === s.presetId);
    if (!preset) return null;
    const rotated = s.orientation !== preset.orientation;
    const expectedWidth = rotated ? preset.heightIn : preset.widthIn;
    const expectedHeight = rotated ? preset.widthIn : preset.heightIn;
    if (
      s.widthIn !== expectedWidth ||
      s.heightIn !== expectedHeight ||
      s.templateId !== preset.templateId ||
      s.templateRevision !== preset.templateRevision
    ) return null;
    return {
      kind: "preset",
      presetId: preset.id,
      widthIn: expectedWidth,
      heightIn: expectedHeight,
      orientation: s.orientation,
      templateId: preset.templateId,
      templateRevision: preset.templateRevision,
      perforation,
    };
  }

  if (s.presetId !== undefined || s.templateId !== CUSTOM_SIZE_POLICY.templateId || s.templateRevision !== CUSTOM_SIZE_POLICY.templateRevision) return null;
  const check = validateCustomSize({ width: s.widthIn, height: s.heightIn, unit: "in", orientation: s.orientation, perforation });
  return check.ok ? check.spec : null;
}

export function stubSizeLabel(spec: StubSizeSpec): string {
  const name = spec.kind === "preset" && spec.presetId ? (presetById(spec.presetId)?.name ?? "Preset") : "Custom";
  return `${name} · ${formatDimensionsBothUnits(spec.widthIn, spec.heightIn)}`;
}

/** Compare two StubSizeSpec records by canonical geometry, orientation, perforation, and template revision. */
export function sameStubSize(a?: StubSizeSpec, b?: StubSizeSpec): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.presetId === b.presetId &&
    a.widthIn === b.widthIn &&
    a.heightIn === b.heightIn &&
    a.orientation === b.orientation &&
    a.templateId === b.templateId &&
    a.templateRevision === b.templateRevision &&
    (a.perforation ?? "none") === (b.perforation ?? "none")
  );
}

/** Reads the stub's explicit size if set, or reports legacy/unselected state without fabricating physical SKU support. */
export function inspectStubSize(stub: Pick<Stub, "personal">) {
  const spec = stub.personal.stubSize;
  if (!spec) {
    return {
      spec: undefined,
      legacy: true,
      label: "Edition default (legacy geometry)",
      physicalStatus: "unknown" as const,
      exportSupported: true,
    };
  }
  return {
    spec,
    legacy: false,
    label: stubSizeLabel(spec),
    physicalStatus: "unknown" as const,
    exportSupported: true,
    pixels: exportPixelSize(spec.widthIn, spec.heightIn),
  };
}
