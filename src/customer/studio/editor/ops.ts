// Pure stub edits used by the studio editor. Every function returns a new Stub; callers persist with upsertStub.
import { factKey, resolveFact } from "../facts/identity";
import { EDITIONS, TYPOGRAPHY_FIELDS, currentVersion } from "../types";
import type { ArtLayer, DesignVersion, Edition, Finish, Material, Stub, StubSizeSpec, TypographyField, TypographySettings } from "../types";
import { CURATED_FONT_CATALOG_VERSION, curatedFontById, isTypographyFieldLocked, typographyBoundsFor } from "../stub/fonts";
import { applyCorrection } from "../facts/corrections";
import { isCoreFact, isFactIncluded } from "../facts/inclusion";
import { applyResolvedArtifacts, type ArtifactResolutions } from "../versions/retention";
import { artNotComparable, contextOf, historyArt, sameArt } from "../versions/versions";

export type Selectable = "title" | "subtitle" | "facts" | "art";

export function uid(prefix = "v"): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

/** The same stub, viewed at another design version (for thumbnails). */
export function atVersion(stub: Stub, versionId: string): Stub {
  return { ...stub, currentVersionId: versionId };
}

/** The same stub, viewed in another edition with the current art (for the style grid). */
export function previewEdition(stub: Stub, edition: Edition, resolutions: ArtifactResolutions = {}): Stub {
  const cur = currentVersion(stub);
  const existing = findVersion(stub, edition, resolutions);
  if (existing) return atVersion(stub, existing.id);
  const v: DesignVersion = { ...cur, id: `preview-${edition}`, edition };
  return { ...stub, versions: [...stub.versions, v], currentVersionId: v.id };
}

function findVersion(stub: Stub, edition: Edition, resolutions: ArtifactResolutions): DesignVersion | undefined {
  const currentSrc = currentVersion(stub).art.src;
  const view = applyResolvedArtifacts(stub, resolutions);
  const art = historyArt(view, currentVersion(view));
  // Selection renders the saved source. Keep inline art available without another request.
  return stub.versions.find((v, index) =>
    v.edition === edition &&
    (!currentSrc?.startsWith("data:") || v.art.src === currentSrc) &&
    !artNotComparable(historyArt(stub, v)) &&
    sameArt(historyArt(view, view.versions[index]), art),
  );
}

/** Switch edition, keeping the data and the art. Reuses a matching version so history stays short. */
export function setEdition(stub: Stub, edition: Edition, resolutions: ArtifactResolutions = {}): Stub {
  const cur = currentVersion(stub);
  if (cur.edition === edition) return stub;
  const existing = findVersion(stub, edition, resolutions);
  if (existing) return atVersion(stub, existing.id);
  const v: DesignVersion = { id: uid(), parentId: cur.id, edition, art: cur.art, createdAt: new Date().toISOString(), context: contextOf(stub) };
  return { ...stub, versions: [...stub.versions, v], currentVersionId: v.id };
}

export function stepEdition(stub: Stub, dir: 1 | -1, resolutions: ArtifactResolutions = {}): Stub {
  const i = EDITIONS.indexOf(currentVersion(stub).edition);
  const next = EDITIONS[(i + dir + EDITIONS.length) % EDITIONS.length];
  return setEdition(stub, next, resolutions);
}

/** An art change is always a new design version. */
export function addArtVersion(stub: Stub, art: ArtLayer): Stub {
  const cur = currentVersion(stub);
  const v: DesignVersion = { id: uid(), parentId: cur.id, edition: cur.edition, art, createdAt: new Date().toISOString(), context: contextOf(stub) };
  return { ...stub, versions: [...stub.versions, v], currentVersionId: v.id };
}

function looksLikeIsoDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

export function formatDate(iso?: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }): string {
  if (!iso) return "";
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", opts).format(d);
}

/** Display text for an alternative value (dates read as "12 Oct 2024"). */
export function altLabel(value: string): string {
  return looksLikeIsoDate(value) ? formatDate(value) : value;
}

/** Answer a fact: a new value is recorded as your correction and a repeat as your confirmation, with the research result kept in the stub's history. */
export function setFactValue(stub: Stub, factId: string, value: string, reason?: string): Stub {
  return applyCorrection(stub, { factId, value, reason });
}

export function toggleKept(stub: Stub, factId: string): Stub {
  const target = resolveFact(stub.event.facts, factId);
  if (!target) return stub;
  if (isCoreFact(target) || target.provenance === "pending" || !target.value.trim()) return stub;
  const adding = !isFactIncluded(stub, target);
  const facts = stub.event.facts.map((f) => (f === target ? { ...f, kept: adding } : f));
  const hiddenFields = adding ? stub.personal.hiddenFields.filter((id) => id !== factKey(target) && id !== target.id && id !== "facts") : stub.personal.hiddenFields;
  return { ...stub, event: { ...stub.event, facts }, personal: { ...stub.personal, hiddenFields } };
}

/** Resolve queued UI actions against the current project, rather than a rendered snapshot. */
export function toggleProjectFact(current: Stub, projectId: string, factId: string): Stub {
  return current.id === projectId ? toggleKept(current, factId) : current;
}

export function setHidden(stub: Stub, field: string, hidden: boolean): Stub {
  const rest = stub.personal.hiddenFields.filter((h) => h !== field);
  return { ...stub, personal: { ...stub.personal, hiddenFields: hidden ? [...rest, field] : rest } };
}

export function setFont(stub: Stub, index: 0 | 1 | 2 | 3): Stub {
  if (isTypographyFieldLocked(stub, "title")) return stub;
  return { ...stub, personal: { ...stub.personal, titleFont: index } };
}

function ensureTypography(stub: Stub): TypographySettings {
  return (
    stub.personal.typography ?? {
      catalogVersion: CURATED_FONT_CATALOG_VERSION,
      fields: {},
    }
  );
}

/** Set a curated font family on one editable typography field (no-op when locked or unknown). */
export function setFieldFontFamily(stub: Stub, field: TypographyField, familyId: string): Stub {
  if (isTypographyFieldLocked(stub, field)) return stub;
  const font = curatedFontById(familyId);
  if (!font) return stub;
  const base = ensureTypography(stub);
  const current = base.fields[field] ?? {};
  return {
    ...stub,
    personal: {
      ...stub.personal,
      typography: {
        ...base,
        fields: {
          ...base.fields,
          [field]: { ...current, familyId: font.id, fontVersion: font.fileVersion },
        },
      },
    },
  };
}

/** Set a numeric point size (1 pt = 1/72 in) bounded to template/field policy (no-op when locked or out of range). */
export function setFieldFontSize(stub: Stub, field: TypographyField, sizePt: number): Stub {
  if (isTypographyFieldLocked(stub, field)) return stub;
  if (!Number.isFinite(sizePt)) return stub;
  const bounds = typographyBoundsFor(stub, field);
  const rounded = Math.round(sizePt);
  if (rounded < bounds.minPt || rounded > bounds.maxPt) return stub;
  const base = ensureTypography(stub);
  const current = base.fields[field] ?? {};
  return {
    ...stub,
    personal: {
      ...stub.personal,
      typography: {
        ...base,
        fields: {
          ...base.fields,
          [field]: { ...current, sizePt: rounded },
        },
      },
    },
  };
}

/** Record or clear an explicitly approved deterministic fallback font for a field. */
export function approveFieldFallback(stub: Stub, field: TypographyField, fallbackFamilyId: string | undefined): Stub {
  if (isTypographyFieldLocked(stub, field)) return stub;
  if (fallbackFamilyId !== undefined && !curatedFontById(fallbackFamilyId)) return stub;
  const base = ensureTypography(stub);
  const current = base.fields[field] ?? {};
  const nextEntry = { ...current };
  if (fallbackFamilyId) nextEntry.fallbackFamilyId = fallbackFamilyId;
  else delete nextEntry.fallbackFamilyId;
  return {
    ...stub,
    personal: {
      ...stub.personal,
      typography: {
        ...base,
        fields: { ...base.fields, [field]: nextEntry },
      },
    },
  };
}

/** Reset one unlocked field back to design/template defaults. */
export function resetFieldTypography(stub: Stub, field: TypographyField): Stub {
  if (isTypographyFieldLocked(stub, field)) return stub;
  const base = stub.personal.typography;
  if (!base) return stub;
  const nextFields = { ...base.fields };
  delete nextFields[field];
  const hasDefaults = !!base.defaults && Object.keys(base.defaults).length > 0;
  const hasLocks = !!base.lockedFields && base.lockedFields.length > 0;
  const typography =
    Object.keys(nextFields).length === 0 && !hasDefaults && !hasLocks
      ? undefined
      : { ...base, fields: nextFields };
  return {
    ...stub,
    personal: {
      ...stub.personal,
      ...(field === "title" && !typography ? { titleFont: 0 } : {}),
      typography,
    },
  };
}

/** Reset every unlocked typography field back to defaults while preserving organizer locks. */
export function resetAllTypography(stub: Stub): Stub {
  let next = stub;
  for (const field of TYPOGRAPHY_FIELDS) {
    next = resetFieldTypography(next, field);
  }
  return next;
}

export function setTitleColour(stub: Stub, value: string): Stub {
  return { ...stub, personal: { ...stub.personal, titleColor: value } };
}

/** "" means the edition picks the colour from the art. */
export const TITLE_SWATCHES: { value: string; label: string }[] = [
  { value: "", label: "From the art" },
  { value: "#17140F", label: "Ink" },
  { value: "#E4572E", label: "Orange" },
  { value: "#F4ECDD", label: "Cream" },
];

export function swatchLabel(value: string): string {
  return TITLE_SWATCHES.find((s) => s.value === value)?.label ?? "Custom";
}

export function toggleFoil(stub: Stub): Stub {
  return { ...stub, personal: { ...stub.personal, foilTitle: !stub.personal.foilTitle } };
}

/** Set or clear the stub's selected physical/digital size specification without altering DesignVersion art history. */
export function setStubSize(stub: Stub, stubSize: StubSizeSpec | undefined): Stub {
  return { ...stub, personal: { ...stub.personal, stubSize } };
}

/** Holo is a screen effect on every stock now (see capabilities.ts); it is never printed, so no stock rules it out. */
export function holoAllowed(m: Material): boolean {
  void m;
  return true;
}

export function setMaterial(stub: Stub, material: Material): Stub {
  const finish: Finish = stub.finish === "holo" && !holoAllowed(material) ? "foil" : stub.finish;
  return { ...stub, material, finish };
}

export function setFinish(stub: Stub, finish: Finish): Stub {
  if (finish === "holo" && !holoAllowed(stub.material)) return stub;
  return { ...stub, finish };
}

/** Read an image file and shrink it so it fits comfortably in local storage. */
export function readImageFile(file: File, max = 1000): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("We couldn't read that photo. Try another one."));
    reader.onload = () => {
      const src = String(reader.result);
      const img = new Image();
      img.onerror = () => reject(new Error("We couldn't read that photo. Try another one."));
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) return resolve(src);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

/** "var(--font-display), \"Fraunces\", Georgia, serif" -> "Fraunces". */
export function fontName(stack: string | undefined, fallback: string): string {
  if (!stack) return fallback;
  const first = stack
    .split(",")
    .map((s) => s.trim())
    .find((s) => s && !s.startsWith("var("));
  return first ? first.replace(/["']/g, "") : fallback;
}

/** Hide what's selected. The title always stays; "facts" hides every fact on the line. */
export function canHide(sel: Selectable): boolean {
  return sel === "subtitle" || sel === "facts";
}
export function hideSelection(stub: Stub, sel: Selectable): Stub {
  if (sel === "subtitle") return setHidden(stub, "subtitle", true);
  if (sel === "facts") {
    const ids = stub.event.facts.map(factKey);
    const rest = stub.personal.hiddenFields.filter((h) => !ids.includes(h));
    return { ...stub, personal: { ...stub.personal, hiddenFields: [...rest, ...ids] } };
  }
  return stub;
}
export function hiddenLabel(stub: Stub, key: string): string {
  return resolveFact(stub.event.facts, key)?.label ?? key;
}

/** A committed studio change, in the analytics catalog's words. */
export type EditChange = "edition" | "version_select" | "material" | "finish" | "font" | "title_color" | "foil" | "visibility" | "fact_kept" | "fact_correct" | "fact_confirm" | "fact_undo";

/**
 * What one committed edit changed, compared field by field (never the values). Art versions, photos, the note,
 * friends and the tear are left out on purpose: their own outcome events report them (remix_result, photo_add,
 * note_edit, friends_update, tear_complete), so the editor's save does not count them a second time.
 */
export function editChanges(prev: Stub, next: Stub): EditChange[] {
  const out: EditChange[] = [];
  const a = currentVersion(prev);
  const b = currentVersion(next);
  if (prev.currentVersionId !== next.currentVersionId) {
    // a different edition is a style (restoring one from the history included); an existing version is a pick from the history;
    // a brand-new version in the same edition is new art, which its remix result reports
    if (a.edition !== b.edition) out.push("edition");
    else if (prev.versions.some((v) => v.id === next.currentVersionId)) out.push("version_select");
  }
  if (prev.material !== next.material) out.push("material");
  if (prev.finish !== next.finish) out.push("finish");
  if (prev.personal.titleFont !== next.personal.titleFont || JSON.stringify(prev.personal.typography ?? null) !== JSON.stringify(next.personal.typography ?? null)) out.push("font");
  if (prev.personal.titleColor !== next.personal.titleColor) out.push("title_color");
  if (prev.personal.foilTitle !== next.personal.foilTitle) out.push("foil");
  if (prev.personal.hiddenFields.join("|") !== next.personal.hiddenFields.join("|")) out.push("visibility");
  const added = (next.corrections ?? []).slice((prev.corrections ?? []).length);
  for (const c of added) out.push(c.kind === "undo" ? "fact_undo" : c.kind === "confirm" ? "fact_confirm" : "fact_correct");
  if (!added.length) {
    const keptBefore = new Map(prev.event.facts.map((f) => [factKey(f), !!f.kept]));
    if (next.event.facts.some((f) => keptBefore.has(factKey(f)) && keptBefore.get(factKey(f)) !== !!f.kept)) out.push("fact_kept");
  }
  return out;
}
