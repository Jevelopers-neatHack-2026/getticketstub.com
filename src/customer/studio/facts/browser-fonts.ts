import { TYPOGRAPHY_FIELDS, type Stub } from "../types";
import {
  resolveFieldTypography,
  type CuratedFont,
  type FontLoadState,
} from "../stub/fonts";

type BrowserFontFace = { family: string; status: string };
type BrowserFontFaceSet = Iterable<BrowserFontFace>;

function normalizeFamily(value: string): string {
  return value.replace(/[\"']/g, "").trim().toLowerCase().replace(/[_\s]+/g, " ");
}

function familyAliases(font: CuratedFont): Set<string> {
  const aliases = new Set([
    normalizeFamily(font.name),
    normalizeFamily(font.fileRef.split(":").at(-1) ?? ""),
    normalizeFamily(font.cssVar.replace(/^--font-/, "")),
  ]);
  return aliases;
}

function faceMatches(font: CuratedFont, family: string): boolean {
  const normalized = normalizeFamily(family);
  if (!normalized) return false;
  const rawFamily = family.replace(/[\"']/g, "").trim().toLowerCase().replace(/\s+/g, "_");
  for (const alias of familyAliases(font)) {
    if (normalized === alias) return true;
    // next/font emits a hashed family name. Its separate *_Fallback_* face is
    // a system substitute and must never count as the selected primary face.
    const generatedToken = alias.replace(/\s+/g, "_");
    if (
      rawFamily.startsWith(`__${generatedToken}_`) &&
      !rawFamily.startsWith(`__${generatedToken}_fallback_`)
    ) return true;
  }
  return false;
}

function stateFor(font: CuratedFont, faces: BrowserFontFace[]): FontLoadState {
  const matches = faces.filter((face) => faceMatches(font, face.family));
  if (matches.some((face) => face.status === "loaded")) return "ready";
  if (matches.some((face) => face.status === "loading")) return "loading";
  return "missing";
}

/** Reads browser FontFaceSet statuses for each active curated primary and approved fallback family. */
export function readBrowserFontStates(
  stub: Stub,
  fontFaceSet?: BrowserFontFaceSet,
): Partial<Record<string, FontLoadState>> {
  let faces: BrowserFontFace[];
  if (fontFaceSet) {
    faces = Array.from(fontFaceSet);
  } else {
    if (typeof document === "undefined" || !("fonts" in document)) return {};
    faces = Array.from(document.fonts);
  }

  const states: Partial<Record<string, FontLoadState>> = {};
  for (const field of TYPOGRAPHY_FIELDS) {
    const resolved = resolveFieldTypography(stub, field);
    if (!resolved.font) continue;
    states[resolved.font.id] = stateFor(resolved.font, faces);
    if (resolved.fallbackFont) states[resolved.fallbackFont.id] = stateFor(resolved.fallbackFont, faces);
  }
  return states;
}
