import { TYPOGRAPHY_FIELDS, type Stub } from "../types";
import {
  resolveFieldTypography,
  type CuratedFont,
  type FieldFontStates,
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

/** Probe the face and unicode subsets used by each field, excluding next/font's system substitute. */
export async function loadFieldFonts(stub: Stub, root: HTMLElement): Promise<FieldFontStates> {
  const states: FieldFontStates = {};
  // The preview front inherits a delayed visibility switch during a flip.
  // Its text still needs a font even while the whole face is hidden.
  const rootHidden = getComputedStyle(root).visibility === "hidden";
  await Promise.all(TYPOGRAPHY_FIELDS.map(async (field) => {
    const { font, fallbackFont } = resolveFieldTypography(stub, field);
    if (!font) return;
    const elements = Array.from(root.querySelectorAll<HTMLElement>(`[data-typo-field="${field}"]`));
    const runs: { element: HTMLElement; text: string }[] = [];
    function collect(element: HTMLElement) {
      if (element.dataset?.independentFont !== undefined) return;
      const style = getComputedStyle(element);
      if (style.display === "none") return;
      for (const node of Array.from(element.childNodes)) {
        if (node.nodeType === 3 && node.textContent?.trim() && (rootHidden || style.visibility !== "hidden") && style.visibility !== "collapse") {
          // Stub styles use uppercase or none, including overrides on child runs.
          const text = style.textTransform === "uppercase" ? node.textContent.toUpperCase() : node.textContent;
          runs.push({ element, text });
        } else if (node.nodeType === 1) {
          collect(node as HTMLElement);
        }
      }
    }
    for (const element of elements) {
      let ancestor = element.parentElement;
      while (ancestor && ancestor !== root && getComputedStyle(ancestor).display !== "none") {
        ancestor = ancestor.parentElement;
      }
      if (ancestor === root || !ancestor) collect(element);
    }
    if (!runs.length) return;

    async function load(candidate: CuratedFont): Promise<FontLoadState> {
      const results = await Promise.all(runs.map(async ({ element, text }) => {
        const style = getComputedStyle(element);
        // The first family is the self-hosted face. Loading the entire variable
        // could succeed on a generated local system fallback alone.
        const family = style.getPropertyValue(candidate.cssVar).split(",")[0].trim();
        if (!family || /[_ ]fallback(?:[_ ]|$)/i.test(normalizeFamily(family))) return false;
        const descriptor = `${style.fontStyle} ${style.fontWeight} 16px ${family}`;
        try {
          const faces = await document.fonts.load(descriptor, text);
          return faces.length > 0 && faces.every((face) => face.status === "loaded");
        } catch {
          return false;
        }
      }));
      return results.every(Boolean) ? "ready" : "missing";
    }

    const primary = await load(font);
    const result = { [font.id]: primary };
    if (primary !== "ready" && fallbackFont && fallbackFont.id !== font.id) {
      result[fallbackFont.id] = await load(fallbackFont);
    }
    states[field] = result;
  }));
  return states;
}
