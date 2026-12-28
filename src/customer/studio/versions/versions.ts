// Pure logic for the version history (GT-06A): how a version was made, comparing two in words, candidate status
// badges, artifact-resolution labels, fact-revision summaries, pagination math, cross-tab selection conflict
// detection/resolution, and restoring one.
// A DesignVersion is art plus edition. Restoring only changes which version is selected: it overwrites nothing and
// generates nothing, and the next edit branches from the restored version because new versions take the selected one as parent.
import type { ArtLayer, Correction, DesignVersion, Stub, VersionContext } from "../types";
import { artUnavailable, retainArt, type ResolvedArtifactRef } from "./retention";
import { sameStubSize, stubSizeLabel } from "../stub/sizes";

/** A short, stable id for a version: a hash of what makes it what it is. Inline image data is hashed by its length and ends. */
export function versionHash(v: DesignVersion): string {
  const src = v.art.src ?? "";
  const art = src.startsWith("data:") ? `data:${src.length}:${src.slice(-24)}` : src;
  const text = [v.id, v.parentId ?? "", v.edition, v.art.kind, art, v.art.seed, v.art.vibe ?? ""].join("|");
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

/** What the stub's settings were, to keep on a version when it is made. */
export function contextOf(stub: Stub): VersionContext {
  const p = stub.personal;
  return {
    material: stub.material,
    finish: stub.finish,
    keptFacts: stub.event.facts.filter((f) => f.kept).map((f) => f.label),
    personal: {
      titleFont: p.titleFont,
      titleColor: p.titleColor,
      foilTitle: p.foilTitle,
      hiddenFields: [...p.hiddenFields],
      ...(p.note ? { note: p.note } : {}),
      ...(p.stubSize ? { stubSize: p.stubSize } : {}),
      ...(p.typography ? { typography: p.typography } : {}),
      ...(p.assetOverlay ? { assetOverlay: p.assetOverlay } : {}),
    },
  };
}

function isUpload(a: ArtLayer): boolean {
  return a.vibe === "own-asset" || a.provenance === "customer";
}

/** Old demo remixes inherited the upload marker. Interpret it only for display and
 * comparison, keeping saved versions and their hashes intact. Follow style copies
 * back to the seed change, stopping on incomplete or cyclic history. */
export function historyArt(stub: Stub, version: DesignVersion): ArtLayer {
  let child = version;
  const seen = new Set<string>();
  while (child.parentId && !seen.has(child.id)) {
    const a = child.art;
    if (a.vibe !== "own-asset" || a.kind !== "procedural" || a.provenance !== "simulated" ||
        a.src !== undefined || a.assetId !== undefined || a.assetVersion !== undefined ||
        a.unavailable || !Number.isFinite(a.seed)) break;
    seen.add(child.id);
    const parent = stub.versions.find((v) => v.id === child.parentId);
    if (!parent) break;
    const prior = parent.art;
    if (prior.provenance === "customer" || (prior.kind === "image" && isUpload(prior))) {
      if (Number.isFinite(prior.seed) && prior.seed !== a.seed) return { ...version.art, vibe: undefined };
      break;
    }
    child = parent;
  }
  return version.art;
}

export function artNotComparable(a: ArtLayer): boolean {
  // Share links replace inline uploads with procedural placeholders, retaining the upload metadata.
  return artUnavailable(a) || (!a.src && (a.kind === "image" || isUpload(a)));
}

export function sameArt(a: ArtLayer, b: ArtLayer): boolean {
  // Released or missing pictures have no evidence of matching image content.
  if (artNotComparable(a) || artNotComparable(b)) return false;
  return a.kind === b.kind && a.src === b.src && a.seed === b.seed && a.vibe === b.vibe &&
    a.provenance === b.provenance && a.assetId === b.assetId && a.assetVersion === b.assetVersion;
}

/** What the art is, in plain words. Sample and procedural art never reads as the real thing. */
export function artLabel(
  a: ArtLayer,
  resolution?: Pick<ResolvedArtifactRef, "status" | "reason">,
): { text: string; sample: boolean } {
  if (resolution?.status === "forbidden") {
    return a.vibe === "photo"
      ? { text: "Your photo, access refused (sample shown)", sample: true }
      : { text: "Generated art, access refused (sample shown)", sample: true };
  }
  if (resolution?.status === "missing") {
    return a.vibe === "photo"
      ? { text: "Your photo, revoked or missing on server (sample shown)", sample: true }
      : { text: "Generated art, revoked or missing on server (sample shown)", sample: true };
  }
  if (resolution?.status === "invalid" || resolution?.status === "error") {
    return a.vibe === "photo"
      ? { text: "Your photo, couldn't verify server image (sample shown)", sample: true }
      : { text: "Generated art, couldn't verify server image (sample shown)", sample: true };
  }
  if (resolution?.status === "resolved") {
    if (isUpload(a)) return { text: "Your uploaded artwork (preserved)", sample: false };
    if (a.vibe === "photo") {
      return { text: artUnavailable(a) ? "Your photo (restored from server)" : "Your photo", sample: false };
    }
    if (a.provenance === "live") {
      return { text: artUnavailable(a) ? "Generated art (restored from server)" : "Generated art", sample: false };
    }
    return { text: artUnavailable(a) ? "Saved artwork (restored from server)" : "Saved artwork", sample: false };
  }
  if (isUpload(a) && artNotComparable(a)) {
    return { text: "Your uploaded artwork, image not kept on this device (sample shown)", sample: true };
  }
  if (artUnavailable(a)) {
    return a.vibe === "photo"
      ? { text: "Your photo, image not kept on this device (sample shown)", sample: true }
      : { text: "Generated art, image not kept on this device (sample shown)", sample: true };
  }
  if (isUpload(a)) return { text: "Your uploaded artwork (preserved)", sample: false };
  if (a.vibe === "photo") return { text: "Your photo", sample: false };
  if (a.kind === "procedural") return { text: "Procedural art (sample)", sample: true };
  if (a.provenance === "live") return { text: "Generated art", sample: false };
  return { text: "Sample art (not generated)", sample: true };
}

export type MadeKind = "first" | "edition" | "photo" | "remix" | "procedural" | "unknown";

/** How a version came to be, from its parent: the first one, a new edition on the same art, or a remix. */
export function howMade(stub: Stub, v: DesignVersion): { kind: MadeKind; text: string } {
  const parent = v.parentId ? stub.versions.find((x) => x.id === v.parentId) : undefined;
  if (!v.parentId || !parent) return { kind: "first", text: v.parentId ? "From an earlier version no longer kept" : "First version" };
  const before = historyArt(stub, parent);
  const art = historyArt(stub, v);
  if (artNotComparable(before) || artNotComparable(art)) {
    return { kind: "unknown", text: parent.edition !== v.edition
      ? `New style: ${v.edition}. Artwork cannot be compared.`
      : "Artwork cannot be compared with the earlier version." };
  }
  if (sameArt(before, art) && parent.edition !== v.edition) return { kind: "edition", text: `New style: ${v.edition}` };
  if (art.vibe === "photo") return { kind: "photo", text: "Remix from your photo" };
  if (art.vibe) return { kind: "remix", text: `Remix, ${art.vibe} vibe` };
  if (art.kind === "procedural") return { kind: "procedural", text: "Procedural remix" };
  return { kind: "remix", text: "Remix" };
}

/** Newest first, so the list reads as a history. Ties keep the order they were made in. */
export function listVersions(stub: Stub): DesignVersion[] {
  return stub.versions
    .map((v, i) => ({ v, i }))
    .filter(({ v }) => !v.id.startsWith("preview-"))
    .sort((a, b) => b.v.createdAt.localeCompare(a.v.createdAt) || b.i - a.i)
    .map(({ v }) => v);
}

/** Select a prior version. Nothing is overwritten and nothing is generated. An unknown id leaves the stub as it was. */
export function restoreVersion(stub: Stub, id: string): Stub {
  if (stub.currentVersionId === id || !stub.versions.some((v) => v.id === id)) return stub;
  return { ...stub, currentVersionId: id };
}

export interface VersionChange {
  field: "art" | "edition" | "finish" | "material" | "facts" | "personalization";
  text: string;
}

const list = (items: string[]) => (items.length ? items.join(", ") : "none");

/** Match each occurrence once; unmatched labels retain their order on each side. */
function compareKeptFacts(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  const unmatched = (items: readonly string[], matches: readonly string[]): string[] => {
    const counts = new Map<string, number>();
    for (const label of matches) counts.set(label, (counts.get(label) ?? 0) + 1);
    return items.filter((label) => {
      const remaining = counts.get(label) ?? 0;
      if (!remaining) return true;
      counts.set(label, remaining - 1);
      return false;
    });
  };
  return { added: unmatched(after, before), removed: unmatched(before, after) };
}

function personalLines(a: VersionContext["personal"], b: VersionContext["personal"]): string[] {
  const out: string[] = [];
  if (a.titleFont !== b.titleFont) out.push(`title font ${a.titleFont + 1} to ${b.titleFont + 1}`);
  if (a.titleColor !== b.titleColor) out.push(`title colour ${a.titleColor || "from the art"} to ${b.titleColor || "from the art"}`);
  if (a.foilTitle !== b.foilTitle) out.push(b.foilTitle ? "foil title on" : "foil title off");
  if ((a.note ?? "") !== (b.note ?? "")) out.push(b.note ? `back note "${b.note}"` : "back note removed");
  const hideAdded = b.hiddenFields.filter((h) => !a.hiddenFields.includes(h));
  const hideShown = a.hiddenFields.filter((h) => !b.hiddenFields.includes(h));
  if (hideAdded.length) out.push(`hidden: ${hideAdded.join(", ")}`);
  if (hideShown.length) out.push(`shown again: ${hideShown.join(", ")}`);
  if (!sameStubSize(a.stubSize, b.stubSize)) {
    out.push(`size ${a.stubSize ? stubSizeLabel(a.stubSize) : "edition default"} to ${b.stubSize ? stubSizeLabel(b.stubSize) : "edition default"}`);
  }
  if (JSON.stringify(a.typography ?? null) !== JSON.stringify(b.typography ?? null)) {
    out.push("per-field typography updated");
  }
  if (JSON.stringify(a.assetOverlay ?? null) !== JSON.stringify(b.assetOverlay ?? null)) {
    out.push("uploaded asset placement updated");
  }
  return out;
}

/**
 * What differs between two versions, in words. Art and edition come from the versions. Material, finish, kept facts and
 * personalization come from the settings kept when each version was made; the selected version uses the stub as it is now.
 * When a version has no kept settings (an older one), the comparison says so rather than guessing.
 */
export function compareVersions(stub: Stub, aId: string, bId: string): VersionChange[] {
  const a = stub.versions.find((v) => v.id === aId);
  const b = stub.versions.find((v) => v.id === bId);
  if (!a || !b) return [];
  const out: VersionChange[] = [];
  const before = historyArt(stub, a);
  const after = historyArt(stub, b);
  const la = artLabel(before);
  const lb = artLabel(after);
  if (artNotComparable(before) || artNotComparable(after)) out.push({ field: "art", text: "Art: cannot be compared because an image is unavailable." });
  else if (!sameArt(before, after)) out.push({ field: "art", text: `Art: ${la.text}${before.vibe ? `, ${before.vibe}` : ""} became ${lb.text}${after.vibe ? `, ${after.vibe}` : ""}.` });
  else out.push({ field: "art", text: "Art: the same." });
  if (a.edition !== b.edition) out.push({ field: "edition", text: `Style: ${a.edition} became ${b.edition}.` });
  const ca = a.id === stub.currentVersionId ? contextOf(stub) : a.context;
  const cb = b.id === stub.currentVersionId ? contextOf(stub) : b.context;
  if (!ca || !cb) {
    out.push({ field: "material", text: "Material, finish, kept facts and personalization: not recorded for the older version, so they can't be compared." });
    return out;
  }
  if (ca.material !== cb.material) out.push({ field: "material", text: `Material: ${ca.material} became ${cb.material}.` });
  if (ca.finish !== cb.finish) out.push({ field: "finish", text: `Finish: ${ca.finish} became ${cb.finish}.` });
  const { added, removed: dropped } = compareKeptFacts(ca.keptFacts, cb.keptFacts);
  if (added.length || dropped.length) {
    out.push({ field: "facts", text: `Kept facts: ${added.length ? `added ${list(added)}` : ""}${added.length && dropped.length ? "; " : ""}${dropped.length ? `removed ${list(dropped)}` : ""}.` });
  }
  const p = personalLines(ca.personal, cb.personal);
  if (p.length) out.push({ field: "personalization", text: `Personalization: ${p.join("; ")}.` });
  if (out.length === 1 && out[0].text.endsWith("the same.")) out.push({ field: "personalization", text: "Nothing else differs." });
  return out;
}

/** Plain-language line for the approval hook: exactly which version a print or checkout would use. */
export function selectedSummary(
  stub: Stub,
  resolutions?: Readonly<Record<string, ResolvedArtifactRef>>,
  viewStub: Stub = stub,
): { hash: string; text: string } {
  const v = stub.versions.find((x) => x.id === stub.currentVersionId) ?? stub.versions[0];
  const art = historyArt(viewStub, viewStub.versions.find((x) => x.id === v.id) ?? v);
  return { hash: versionHash(v), text: `${v.edition} style, ${artLabel(art, resolutions?.[v.id]).text.toLowerCase()}, ${stub.material}, ${stub.finish}` };
}

/* ---------------- GT-06A.1: Version status badges ---------------- */

export type VersionBadgeKind = "selected" | "approved" | "stale" | "unavailable" | "forbidden" | "missing";

export interface VersionStatusBadge {
  kind: VersionBadgeKind;
  label: string;
  description: string;
}

export interface ApprovalBadgeInput {
  versionId: string;
  purpose: "print.compose" | "artifact.download";
  status: "active" | "revoked" | "expired" | "stale";
  /** True when the live stub locally drifted from an active approval before sync. */
  outOfDate?: boolean;
}

/** Distinct, truthful status badges for one saved design version (selected, approved, stale, unavailable/refused/missing). */
export function versionStatusBadges(
  stub: Stub,
  v: DesignVersion,
  approvals?: readonly ApprovalBadgeInput[] | null,
  resolution?: Pick<ResolvedArtifactRef, "status" | "reason">,
): VersionStatusBadge[] {
  const badges: VersionStatusBadge[] = [];
  const isSelected = v.id === stub.currentVersionId;
  if (isSelected) {
    badges.push({
      kind: "selected",
      label: "Selected",
      description: "Currently selected for print and checkout.",
    });
  }
  const printApprovals = (approvals ?? []).filter((a) => a.purpose === "print.compose" && a.versionId === v.id);
  const hasActiveCurrent = printApprovals.some((a) => a.status === "active" && !a.outOfDate && isSelected);
  const hasStale = printApprovals.some(
    (a) => a.status === "stale" || (a.status === "active" && (a.outOfDate === true || !isSelected)),
  );
  if (hasActiveCurrent) {
    badges.push({
      kind: "approved",
      label: "Approved",
      description: "Approved for print for this exact version, facts, and settings.",
    });
  } else if (hasStale) {
    badges.push({
      kind: "stale",
      label: "Stale approval",
      description: "A prior print approval for this version was superseded by newer changes and must be re-approved.",
    });
  }

  if (resolution?.status === "forbidden") {
    badges.push({
      kind: "forbidden",
      label: "Access refused",
      description: resolution.reason ?? "You do not have permission to view this saved artwork.",
    });
  } else if (resolution?.status === "missing") {
    badges.push({
      kind: "missing",
      label: "Missing on server",
      description: resolution.reason ?? "This saved artwork was revoked or is no longer on the server.",
    });
  } else if (resolution?.status === "invalid" || resolution?.status === "error") {
    badges.push({
      kind: "unavailable",
      label: "Art unavailable",
      description: resolution.reason ?? "The server artwork could not be verified; a sample preview is shown.",
    });
  } else if (resolution?.status !== "resolved" && artUnavailable(v.art)) {
    badges.push({
      kind: "unavailable",
      label: "Art unavailable",
      description: "Original artwork is not kept on this device; a sample preview is shown and cannot be approved as exact output.",
    });
  }
  return badges;
}

/* ---------------- GT-06A.4: Fact-package revision summary ---------------- */

export interface FactRevisionSnapshot {
  revision: number;
  correctionCount: number;
  latestEntryId: string | null;
  keptFacts: string[];
  hasContext: boolean;
}

export interface FactRevisionDiff {
  fromRevision: number;
  toRevision: number;
  totalChanges: number;
  addedKeptFacts: string[];
  removedKeptFacts: string[];
  entriesDelta: number;
  summary: string;
}

function correctionsAtVersion(stub: Stub, v: DesignVersion): Correction[] {
  const all = stub.corrections ?? [];
  if (v.id === stub.currentVersionId) return all;
  return all.filter((c) => c.at <= v.createdAt);
}

/** Computes the fact-package revision count and kept-fact summary for a given version. */
export function factRevisionForVersion(stub: Stub, v: DesignVersion): FactRevisionSnapshot {
  const entries = correctionsAtVersion(stub, v);
  const ctx = v.id === stub.currentVersionId ? contextOf(stub) : v.context;
  const keptFacts = ctx ? [...ctx.keptFacts] : stub.event.facts.filter((f) => f.kept).map((f) => f.label);
  return {
    revision: entries.length,
    correctionCount: entries.filter((c) => c.kind === "correct").length,
    latestEntryId: entries.length ? entries[entries.length - 1].id : null,
    keptFacts,
    hasContext: !!ctx,
  };
}

/** Summarizes fact-revision and kept-fact differences between two versions in plain words. */
export function compareFactRevisions(stub: Stub, aId: string, bId: string): FactRevisionDiff | null {
  const a = stub.versions.find((v) => v.id === aId);
  const b = stub.versions.find((v) => v.id === bId);
  if (!a || !b) return null;
  const fa = factRevisionForVersion(stub, a);
  const fb = factRevisionForVersion(stub, b);
  const { added: addedKeptFacts, removed: removedKeptFacts } = fa.hasContext && fb.hasContext
    ? compareKeptFacts(fa.keptFacts, fb.keptFacts)
    : { added: [], removed: [] };
  const entriesDelta = fb.revision - fa.revision;
  const totalChanges = Math.abs(entriesDelta) + addedKeptFacts.length + removedKeptFacts.length;

  const parts: string[] = [];
  if (!fa.hasContext || !fb.hasContext) {
    parts.push("Kept facts were not recorded for an older version.");
  } else {
    if (addedKeptFacts.length) parts.push(`added ${list(addedKeptFacts)}`);
    if (removedKeptFacts.length) parts.push(`removed ${list(removedKeptFacts)}`);
  }
  if (entriesDelta !== 0) {
    parts.push(
      entriesDelta > 0
        ? `${entriesDelta} new fact ${entriesDelta === 1 ? "correction" : "corrections"} recorded`
        : `${Math.abs(entriesDelta)} fewer fact ${Math.abs(entriesDelta) === 1 ? "correction" : "corrections"} at the newer point`,
    );
  }
  const summary = parts.length ? parts.join("; ") + "." : "Fact package and kept facts are unchanged.";
  return {
    fromRevision: fa.revision,
    toRevision: fb.revision,
    totalChanges,
    addedKeptFacts,
    removedKeptFacts,
    entriesDelta,
    summary,
  };
}

/* ---------------- GT-06A.5: Bounded history pagination ---------------- */

export const DEFAULT_VERSION_PAGE_SIZE = 10;

export interface PaginatedVersions {
  items: DesignVersion[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  hasPrev: boolean;
  hasNext: boolean;
}

/** Deterministic bounded page slice over a newest-first version list. */
export function paginateVersions(
  versions: readonly DesignVersion[],
  page = 1,
  pageSize = DEFAULT_VERSION_PAGE_SIZE,
): PaginatedVersions {
  const safeSize = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : DEFAULT_VERSION_PAGE_SIZE;
  const totalItems = versions.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const safePage = Number.isFinite(page) ? Math.min(totalPages, Math.max(1, Math.floor(page))) : 1;
  const offset = (safePage - 1) * safeSize;
  const items = versions.slice(offset, offset + safeSize);
  return {
    items,
    page: safePage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : offset + 1,
    endIndex: offset + items.length,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}

/** Returns the 1-based page containing `versionId` (defaults to 1 if absent). */
export function findVersionPage(
  versions: readonly DesignVersion[],
  versionId: string,
  pageSize = DEFAULT_VERSION_PAGE_SIZE,
): number {
  const safeSize = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : DEFAULT_VERSION_PAGE_SIZE;
  const idx = versions.findIndex((v) => v.id === versionId);
  return idx >= 0 ? Math.floor(idx / safeSize) + 1 : 1;
}

/* ---------------- GT-06A.5: Cross-tab selection-conflict detection & resolution ---------------- */

export interface CrossTabSelectionConflict {
  stubId: string;
  localVersionId: string;
  localHash: string;
  remoteVersionId: string;
  remoteHash: string | null;
  remoteStub: Stub;
  remoteVersionAvailable: boolean;
  detectedAt: number;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isReadableVersion(value: unknown): value is DesignVersion {
  return (
    isObjectRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.edition === "string" &&
    isObjectRecord(value.art) &&
    typeof value.art.kind === "string" &&
    typeof value.createdAt === "string"
  );
}

/**
 * Inspects a raw `ticketstub.wall.v1` storage payload from another tab and reports when that tab changed the
 * selected version for `localStub.id`. Ignores unrelated projects, malformed payloads, and identical selections.
 * Never mutates `localStub`.
 */
export function detectCrossTabSelectionConflict(
  localStub: Stub,
  rawWallValue: string | null,
  now = Date.now(),
): CrossTabSelectionConflict | null {
  if (!rawWallValue) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawWallValue);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const peer = parsed.find((item) => isObjectRecord(item) && item.id === localStub.id);
  if (!isObjectRecord(peer)) return null;
  if (typeof peer.currentVersionId !== "string" || peer.currentVersionId.length === 0) return null;
  if (!Array.isArray(peer.versions) || peer.versions.length === 0) return null;
  if (peer.currentVersionId === localStub.currentVersionId) return null;

  const localVer = localStub.versions.find((v) => v.id === localStub.currentVersionId) ?? localStub.versions[0];
  const remoteVer = peer.versions.find((v) => isReadableVersion(v) && v.id === peer.currentVersionId) as DesignVersion | undefined;

  return {
    stubId: localStub.id,
    localVersionId: localStub.currentVersionId,
    localHash: versionHash(localVer),
    remoteVersionId: peer.currentVersionId,
    remoteHash: remoteVer ? versionHash(remoteVer) : null,
    remoteStub: peer as unknown as Stub,
    remoteVersionAvailable: !!remoteVer,
    detectedAt: now,
  };
}

function mergeImmutableHistory(primary: Stub, secondary: Stub): Stub {
  const seenVersionIds = new Set(primary.versions.map((v) => v.id));
  const extraVersions = (secondary.versions ?? []).filter((v) => isReadableVersion(v) && !seenVersionIds.has(v.id));
  const withVersions = extraVersions.length > 0 ? { ...primary, versions: [...primary.versions, ...extraVersions] } : primary;
  const withRetainedArt = retainArt(withVersions, secondary);

  const secondaryCorrections = secondary.corrections ?? [];
  if (secondaryCorrections.length === 0) return withRetainedArt;
  const primaryCorrections = withRetainedArt.corrections ?? [];
  const seenCorrectionIds = new Set(primaryCorrections.map((c) => c.id));
  const extraCorrections = secondaryCorrections.filter((c) => !seenCorrectionIds.has(c.id));
  if (extraCorrections.length === 0) return withRetainedArt;
  const mergedCorrections = [...primaryCorrections, ...extraCorrections].sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : 0,
  );
  return { ...withRetainedArt, corrections: mergedCorrections };
}

/**
 * Explicitly switches to the other tab's selected version after the user confirms, preserving every immutable
 * version and correction from both tabs without overwriting history. Refuses cross-project or unavailable targets.
 */
export function adoptCrossTabSelection(localStub: Stub, conflict: CrossTabSelectionConflict): Stub {
  if (conflict.stubId !== localStub.id || conflict.remoteStub.id !== localStub.id) return localStub;
  if (!conflict.remoteVersionAvailable) return localStub;
  const merged = mergeImmutableHistory(localStub, conflict.remoteStub);
  if (!merged.versions.some((v) => v.id === conflict.remoteVersionId)) return localStub;
  if (merged.currentVersionId === conflict.remoteVersionId && merged === localStub) return localStub;
  return { ...merged, currentVersionId: conflict.remoteVersionId };
}

/**
 * Explicitly keeps this tab's selected version while still preserving any new immutable versions or corrections
 * created in the other tab.
 */
export function keepCrossTabSelection(localStub: Stub, conflict: CrossTabSelectionConflict): Stub {
  if (conflict.stubId !== localStub.id || conflict.remoteStub.id !== localStub.id) return localStub;
  const merged = mergeImmutableHistory(localStub, conflict.remoteStub);
  return merged.currentVersionId === localStub.currentVersionId ? merged : { ...merged, currentVersionId: localStub.currentVersionId };
}
