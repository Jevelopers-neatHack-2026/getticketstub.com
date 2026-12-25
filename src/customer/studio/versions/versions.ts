// Pure logic for the version history (GT-06A): how a version was made, comparing two in words, candidate status
// badges, fact-revision summaries, pagination math, cross-tab selection conflict detection/resolution, and restoring one.
// A DesignVersion is art plus edition. Restoring only changes which version is selected: it overwrites nothing and
// generates nothing, and the next edit branches from the restored version because new versions take the selected one as parent.
import type { ArtLayer, Correction, DesignVersion, Stub, VersionContext } from "../types";
import { artUnavailable, retainArt } from "./retention";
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

export function sameArt(a: ArtLayer, b: ArtLayer): boolean {
  return a.kind === b.kind && a.src === b.src && a.seed === b.seed && a.vibe === b.vibe;
}

/** What the art is, in plain words. Sample and procedural art never reads as the real thing. */
export function artLabel(a: ArtLayer): { text: string; sample: boolean } {
  if (artUnavailable(a)) {
    return a.vibe === "photo"
      ? { text: "Your photo, image not kept on this device (sample shown)", sample: true }
      : { text: "Generated art, image not kept on this device (sample shown)", sample: true };
  }
  if (a.vibe === "own-asset" || a.provenance === "customer") return { text: "Your uploaded artwork (preserved)", sample: false };
  if (a.vibe === "photo") return { text: "Your photo", sample: false };
  if (a.kind === "procedural") return { text: "Procedural art (sample)", sample: true };
  if (a.provenance === "live") return { text: "Generated art", sample: false };
  return { text: "Sample art (not generated)", sample: true };
}

export type MadeKind = "first" | "edition" | "photo" | "remix" | "procedural";

/** How a version came to be, from its parent: the first one, a new edition on the same art, or a remix. */
export function howMade(stub: Stub, v: DesignVersion): { kind: MadeKind; text: string } {
  const parent = v.parentId ? stub.versions.find((x) => x.id === v.parentId) : undefined;
  if (!v.parentId || !parent) return { kind: "first", text: v.parentId ? "From an earlier version no longer kept" : "First version" };
  if (sameArt(parent.art, v.art) && parent.edition !== v.edition) return { kind: "edition", text: `New style: ${v.edition}` };
  if (v.art.vibe === "photo") return { kind: "photo", text: "Remix from your photo" };
  if (v.art.vibe) return { kind: "remix", text: `Remix, ${v.art.vibe} vibe` };
  if (v.art.kind === "procedural") return { kind: "procedural", text: "Procedural remix" };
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
  const la = artLabel(a.art);
  const lb = artLabel(b.art);
  if (!sameArt(a.art, b.art)) out.push({ field: "art", text: `Art: ${la.text}${a.art.vibe ? `, ${a.art.vibe}` : ""} became ${lb.text}${b.art.vibe ? `, ${b.art.vibe}` : ""}.` });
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
  const added = cb.keptFacts.filter((f) => !ca.keptFacts.includes(f));
  const dropped = ca.keptFacts.filter((f) => !cb.keptFacts.includes(f));
  if (added.length || dropped.length) {
    out.push({ field: "facts", text: `Kept facts: ${added.length ? `added ${list(added)}` : ""}${added.length && dropped.length ? "; " : ""}${dropped.length ? `removed ${list(dropped)}` : ""}.` });
  }
  const p = personalLines(ca.personal, cb.personal);
  if (p.length) out.push({ field: "personalization", text: `Personalization: ${p.join("; ")}.` });
  if (out.length === 1 && out[0].text.endsWith("the same.")) out.push({ field: "personalization", text: "Nothing else differs." });
  return out;
}

/** Plain-language line for the approval hook: exactly which version a print or checkout would use. */
export function selectedSummary(stub: Stub): { hash: string; text: string } {
  const v = stub.versions.find((x) => x.id === stub.currentVersionId) ?? stub.versions[0];
  return { hash: versionHash(v), text: `${v.edition} style, ${artLabel(v.art).text.toLowerCase()}, ${stub.material}, ${stub.finish}` };
}

/* ---------------- GT-06A.1: Candidate & version status badges ---------------- */

export type VersionBadgeKind = "selected" | "approved" | "stale" | "unavailable" | "pending" | "failed";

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

export interface GenerationCandidateInput {
  runId: string;
  sourceVersionId: string;
  phase: "pending" | "ready" | "applied" | "failed" | "canceled" | "discarded" | "interrupted";
  via?: "sheet" | "note" | "agent" | "photo";
  vibe?: string;
  code?: string;
  message: string;
  startedAt: number;
  endedAt?: number;
  fallback?: boolean;
}

export interface CandidateStatusItem {
  runId: string;
  status: "pending" | "failed";
  badge: VersionStatusBadge;
  parentId: string;
  parentHash: string | null;
  context: string;
  detail: string;
  at: string;
}

/** Distinct, truthful status badges for one saved design version (selected, approved, stale, unavailable). */
export function versionStatusBadges(
  stub: Stub,
  v: DesignVersion,
  approvals?: readonly ApprovalBadgeInput[] | null,
): VersionStatusBadge[] {
  const badges: VersionStatusBadge[] = [];
  const isSelected = v.id === stub.currentVersionId;
  const unavailable = artUnavailable(v.art);
  if (isSelected) {
    badges.push({
      kind: "selected",
      label: "Selected",
      description: "Currently selected for print and checkout.",
    });
  }
  const printApprovals = (approvals ?? []).filter((a) => a.purpose === "print.compose" && a.versionId === v.id);
  // Unavailable local placeholder art must never read as an approved exact output (GT-06A.2).
  const hasActiveCurrent = !unavailable && printApprovals.some((a) => a.status === "active" && !a.outOfDate && isSelected);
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
  if (unavailable) {
    badges.push({
      kind: "unavailable",
      label: "Art unavailable",
      description: "Original artwork is not kept on this device; a sample preview is shown and cannot be approved as exact output.",
    });
  }
  return badges;
}

/**
 * Build the preview stub for inspecting a specific version (front or back), reflecting recorded historical material,
 * finish, and personalization fields without letting current-stub custom size/typography/overlay bleed into older versions.
 */
export function previewStubForVersion(stub: Stub, v: DesignVersion): Stub {
  const base: Stub = { ...stub, currentVersionId: v.id };
  if (v.id === stub.currentVersionId || !v.context) return base;
  return {
    ...base,
    material: v.context.material,
    finish: v.context.finish,
    personal: {
      ...base.personal,
      titleFont: v.context.personal.titleFont as 0 | 1 | 2 | 3,
      titleColor: v.context.personal.titleColor,
      foilTitle: v.context.personal.foilTitle,
      hiddenFields: [...v.context.personal.hiddenFields],
      note: v.context.personal.note,
      stubSize: v.context.personal.stubSize,
      typography: v.context.personal.typography,
      assetOverlay: v.context.personal.assetOverlay,
    },
  };
}

/** Derives an explicit pending/failed candidate entry from the editor's active art-generation operation. */
export function generationCandidateStatus(
  stub: Stub,
  op: GenerationCandidateInput | null | undefined,
): CandidateStatusItem | null {
  if (!op) return null;
  if (op.phase !== "pending" && op.phase !== "ready" && op.phase !== "failed" && op.phase !== "interrupted") return null;
  const parent = stub.versions.find((x) => x.id === op.sourceVersionId);
  const parentHash = parent ? versionHash(parent) : null;
  const context =
    op.via === "photo"
      ? "Adding your photo"
      : op.vibe
        ? `Remix, ${op.vibe} vibe`
        : "Generating new art";
  const at = new Date(op.endedAt ?? op.startedAt).toISOString();

  if (op.phase === "pending") {
    return {
      runId: op.runId,
      status: "pending",
      badge: {
        kind: "pending",
        label: "Pending",
        description: "New artwork is generating; your selected version stays active until it finishes.",
      },
      parentId: op.sourceVersionId,
      parentHash,
      context,
      detail: op.message,
      at,
    };
  }
  if (op.phase === "ready") {
    return {
      runId: op.runId,
      status: "pending",
      badge: {
        kind: "pending",
        label: "Pending review",
        description: "Generated artwork is ready to apply as a new version or discard without overwriting your selection.",
      },
      parentId: op.sourceVersionId,
      parentHash,
      context,
      detail: op.message,
      at,
    };
  }
  return {
    runId: op.runId,
    status: "failed",
    badge: {
      kind: "failed",
      label: op.phase === "interrupted" ? "Interrupted" : "Failed",
      description:
        op.phase === "interrupted"
          ? "Art generation was interrupted before completing; no version was added."
          : "Art generation failed; your saved versions were not changed.",
    },
    parentId: op.sourceVersionId,
    parentHash,
    context,
    detail: op.message,
    at,
  };
}

/* ---------------- GT-06A.2 / .4: Fact-revision count & comparison summary ---------------- */

function timestampAtOrBefore(a: string, b: string): boolean {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb)) return ta <= tb;
  return a <= b;
}

function orderedCorrections(stub: Stub): Correction[] {
  const raw = stub.corrections ?? [];
  if (raw.length <= 1) return [...raw];
  return [...raw].sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
  });
}

/**
 * Fact-package revision number for a version: 0 for original researched facts, +1 for each append-only
 * correction/confirmation/undo entry recorded on or before that version (the selected version reflects the stub now).
 */
export function factRevisionForVersion(stub: Stub, v: DesignVersion): number {
  const listAll = orderedCorrections(stub);
  if (listAll.length === 0) return 0;
  if (v.id === stub.currentVersionId) return listAll.length;
  let count = 0;
  for (const c of listAll) {
    if (timestampAtOrBefore(c.at, v.createdAt)) count++;
  }
  return count;
}

export interface FactRevisionComparison {
  fromVersionId: string;
  toVersionId: string;
  fromRevision: number;
  toRevision: number;
  correctionDelta: number;
  correctionsBetween: Array<{ id: string; factId: string; kind: Correction["kind"]; label: string }>;
  keptAdded: string[] | null;
  keptRemoved: string[] | null;
  totalChanges: number;
  summary: string;
}

/** Summarizes fact-package revisions and kept-fact changes between two versions without guessing missing context. */
export function compareFactRevisions(stub: Stub, aId: string, bId: string): FactRevisionComparison | null {
  const a = stub.versions.find((v) => v.id === aId);
  const b = stub.versions.find((v) => v.id === bId);
  if (!a || !b) return null;

  const all = orderedCorrections(stub);
  const fromRevision = factRevisionForVersion(stub, a);
  const toRevision = factRevisionForVersion(stub, b);
  const lo = Math.min(fromRevision, toRevision);
  const hi = Math.max(fromRevision, toRevision);
  const correctionsBetween = all.slice(lo, hi).map((c) => ({
    id: c.id,
    factId: c.factId,
    kind: c.kind,
    label: c.corrected.label || c.original.label || c.factId,
  }));
  const correctionDelta = correctionsBetween.length;

  const ca = a.id === stub.currentVersionId ? contextOf(stub) : a.context;
  const cb = b.id === stub.currentVersionId ? contextOf(stub) : b.context;
  const keptAdded = ca && cb ? cb.keptFacts.filter((f) => !ca.keptFacts.includes(f)) : null;
  const keptRemoved = ca && cb ? ca.keptFacts.filter((f) => !cb.keptFacts.includes(f)) : null;
  const keptDelta = (keptAdded?.length ?? 0) + (keptRemoved?.length ?? 0);
  const totalChanges = correctionDelta + keptDelta;

  const details: string[] = [];
  if (correctionDelta > 0) {
    const items = correctionsBetween.map((c) => `${c.label} ${c.kind === "undo" ? "undone" : c.kind === "confirm" ? "confirmed" : "corrected"}`);
    details.push(`${correctionDelta} fact ${correctionDelta === 1 ? "update" : "updates"} (${items.join(", ")})`);
  }
  if (keptAdded === null || keptRemoved === null) {
    details.push("kept-fact list not recorded for older version");
  } else {
    if (keptAdded.length > 0) details.push(`${keptAdded.length} kept ${keptAdded.length === 1 ? "fact" : "facts"} added (${list(keptAdded)})`);
    if (keptRemoved.length > 0) details.push(`${keptRemoved.length} kept ${keptRemoved.length === 1 ? "fact" : "facts"} removed (${list(keptRemoved)})`);
  }
  const detailText = details.length > 0 ? details.join("; ") : "no fact changes between these versions";
  const summary = `Fact revisions: rev ${fromRevision} → rev ${toRevision} (${detailText}).`;

  return {
    fromVersionId: a.id,
    toVersionId: b.id,
    fromRevision,
    toRevision,
    correctionDelta,
    correctionsBetween,
    keptAdded,
    keptRemoved,
    totalChanges,
    summary,
  };
}

/* ---------------- GT-06A.5: History pagination math ---------------- */

export const DEFAULT_VERSION_PAGE_SIZE = 5;

export interface VersionPage<T = DesignVersion> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  hasPrev: boolean;
  hasNext: boolean;
}

/** Bounded 1-indexed pagination for version histories (clamps out-of-range page numbers safely). */
export function paginateVersions<T>(
  items: readonly T[],
  page: number,
  pageSize = DEFAULT_VERSION_PAGE_SIZE,
): VersionPage<T> {
  const safeSize = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : DEFAULT_VERSION_PAGE_SIZE;
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const safePage = Number.isFinite(page) ? Math.min(totalPages, Math.max(1, Math.trunc(page))) : 1;
  const offset = (safePage - 1) * safeSize;
  const slice = items.slice(offset, offset + safeSize);
  return {
    items: slice,
    page: safePage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : offset + 1,
    endIndex: offset + slice.length,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}

/** Returns the 1-indexed page containing `versionId` within an ordered version list (defaults to 1). */
export function findVersionPage(
  items: readonly DesignVersion[],
  versionId: string,
  pageSize = DEFAULT_VERSION_PAGE_SIZE,
): number {
  const safeSize = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : DEFAULT_VERSION_PAGE_SIZE;
  const index = items.findIndex((v) => v.id === versionId);
  return index >= 0 ? Math.floor(index / safeSize) + 1 : 1;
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
  if (!isObjectRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  if (value.parentId !== undefined && typeof value.parentId !== "string") return false;
  if (typeof value.edition !== "string" || value.edition.length === 0) return false;
  if (typeof value.createdAt !== "string") return false;
  if (!isObjectRecord(value.art)) return false;
  const art = value.art;
  return (
    (art.kind === "image" || art.kind === "procedural") &&
    (art.src === undefined || typeof art.src === "string") &&
    typeof art.seed === "number" &&
    Number.isFinite(art.seed) &&
    (art.vibe === undefined || typeof art.vibe === "string") &&
    (art.unavailable === undefined || typeof art.unavailable === "boolean")
  );
}

function isReadableCorrection(value: unknown): value is Correction {
  if (!isObjectRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.factId === "string" &&
    value.factId.length > 0 &&
    (value.kind === "correct" || value.kind === "confirm" || value.kind === "undo") &&
    typeof value.at === "string" &&
    value.at.length > 0 &&
    isObjectRecord(value.original) &&
    typeof value.original.value === "string" &&
    typeof value.original.label === "string" &&
    isObjectRecord(value.corrected) &&
    typeof value.corrected.value === "string" &&
    typeof value.corrected.label === "string"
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
  const secondaryVersions = Array.isArray(secondary.versions) ? secondary.versions.filter(isReadableVersion) : [];
  const seenVersionIds = new Set(primary.versions.map((v) => v.id));
  const extraVersions = secondaryVersions.filter((v) => !seenVersionIds.has(v.id));
  const withVersions = extraVersions.length > 0 ? { ...primary, versions: [...primary.versions, ...extraVersions] } : primary;
  const sanitizedSecondary: Stub = { ...secondary, versions: secondaryVersions };
  const withRetainedArt = retainArt(withVersions, sanitizedSecondary);

  const secondaryCorrections = Array.isArray(secondary.corrections)
    ? secondary.corrections.filter(isReadableCorrection)
    : [];
  if (secondaryCorrections.length === 0) return withRetainedArt;
  const primaryCorrections = Array.isArray(withRetainedArt.corrections) ? withRetainedArt.corrections : [];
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
