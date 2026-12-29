import { activeCorrection, entries, matchesResearch, researchOrigin } from "./corrections";
import { factKey } from "./identity";
import { includedExtraFacts } from "./inclusion";
import { EDITION_META } from "../stub/editions";
import { currentVersion, type Correction, type Fact, type Stub, type StubOrientation } from "../types";

export type BackOccupiedBy = "setlist" | "score" | "cast" | "programme";
export type FactPlacement = "front" | "back" | "both" | "none";
export type FactExclusionReason =
  | "front_overflow"
  | "back_overflow"
  | "back_capacity"
  | "back_occupied"
  | "weather_credit_overflow"
  | "open_meteo_credit";

export interface BackFactExclusion {
  id: string;
  label: string;
  reason: "back_capacity" | "back_occupied" | "open_meteo_credit";
  occupiedBy?: BackOccupiedBy;
}

export interface BackFactPlan {
  orientation: StubOrientation;
  capacity: number;
  occupiedBy: BackOccupiedBy | null;
  credited: boolean;
  /** Facts rendered on the back face in source order. */
  listed: Fact[];
  /** Requested extra facts excluded from the back face, with explicit reasons. */
  excluded: BackFactExclusion[];
}

export interface ContentClip {
  field: "title" | "subtitle" | "meta" | "note" | "back_item" | "weather_credit";
  text: string;
}

export interface FactFit {
  id: string;
  label: string;
  state: "visible" | "excluded" | "blocked";
  visibleOn: FactPlacement;
  reasons: FactExclusionReason[];
  detail?: string;
}

export interface StubLayoutFit {
  facts: FactFit[];
  backPlan: BackFactPlan;
  clipped: ContentClip[];
}

export interface FactFitSummary {
  blockedOrExcluded: FactFit[];
  movedToBack: FactFit[];
  backExcludedOnly: BackFactExclusion[];
  clipped: ContentClip[];
  blockingMessage: string | null;
  advisoryMessages: string[];
}

function displaysResearchWeather(stub: Stub, f: Fact): boolean {
  const history = entries(stub, factKey(f));
  if (!history.length) return true;
  const original = researchOrigin(history)?.original;
  const active = activeCorrection(stub, factKey(f));
  const output = (edit: Correction): Correction["original"] => ({ ...edit.original, ...edit.corrected, confidence: 1 });
  const displayedEdit = active && matchesResearch(f, output(active)) ? active : undefined;
  // A peer's answer can be active while this copy still displays the research.
  // If the answer itself matches the display, check its lineage for retyping.
  if (matchesResearch(f, original) && !displayedEdit) return true;
  if (original) {
    // Merge order cannot tell us which answer the winning event displays.
    // A confirmation may even survive on a peer that missed its undo.
    if (f.confidence !== 1 || f.source !== original.source || f.provenance !== original.provenance) return false;
    const edits = history.filter(c => c.kind !== "undo");
    const byId = new Map(edits.map(c => [c.id, c]));
    // When the active answer itself matches, follow its lineage so that
    // retyping a previously confirmed observation cannot borrow its credit.
    const candidates = displayedEdit ? [displayedEdit] : edits.filter(edit => matchesResearch(output(edit), f));
    const trace = (edit: Correction, snapshot: Correction["original"], seen: Set<string>): boolean => {
      if (seen.has(edit.id) || edit.kind !== "confirm" || edit.original.value !== snapshot.value ||
        !matchesResearch(output(edit), snapshot)) return false;
      const visited = new Set(seen).add(edit.id);
      // The active answer at edit time may belong to a losing peer. Only
      // follow it when it produced the input this confirmation actually saw.
      const previous = edit.previousEditId ? byId.get(edit.previousEditId) : undefined;
      if (previous && matchesResearch(output(previous), edit.original)) return trace(previous, edit.original, visited);
      if (matchesResearch(edit.original, original)) return true;
      if (edit.previousEditId && !previous) return false;
      // Device clocks cannot order producers. A confirmation that leaves the
      // snapshot unchanged adds no evidence about where it came from.
      const producers = edits.filter(c => c.id !== edit.id && matchesResearch(output(c), edit.original) &&
        (c.kind !== "confirm" || !matchesResearch(c.original, edit.original)));
      return producers.length > 0 && producers.every(c => trace(c, edit.original, visited));
    };
    // With no matching active answer, a retained snapshot may have more than
    // one producer. They must all lead back to the live observation.
    return candidates.length > 0 && candidates.every(candidate => trace(candidate, f, new Set()));
  }

  let observation: Correction["original"] = f;
  // Confirmation rewrites the label and confidence. Trace consecutive confirmations
  // back to the displayed observation, stopping at any customer replacement.
  if (active) {
    const byId = new Map(history.map(c => [c.id, c]));
    let edit: Correction | undefined = active;
    while (edit) {
      if (edit.kind !== "confirm" || edit.original.value !== f.value) return false;
      observation = edit.original;
      if (!edit.previousEditId) break;
      byId.delete(edit.id);
      edit = byId.get(edit.previousEditId);
      if (!edit) return false;
    }
  }
  // Legacy confirmations can disagree on label and confidence without ever
  // replacing the observation. Undoing a confirmation preserves it too.
  const replacements = history.filter(c => c.kind === "correct");
  if (!replacements.length) {
    const confirmations = new Set(history.filter(c => c.kind === "confirm").map(c => c.id));
    return history.some(c => c.kind === "confirm" && c.researchStart === undefined) &&
      history.every(c => (c.kind === "confirm" || (c.undoes && confirmations.has(c.undoes))) &&
        c.original.value === f.value && c.corrected.value === f.value &&
        c.original.source === f.source && c.original.provenance === "live");
  }

  // Legacy edits also snapshot intermediate answers. A correction always
  // sets confidence to 1 and supplies its own label, even when the person
  // types the original value again. Only exclude those full snapshots.
  const roots = history.filter(c => {
    if (c.kind === "undo") return false;
    if (c.researchStart !== undefined) return c.researchStart;
    return c.original.confidence !== 1 || !replacements.some(({ corrected }) =>
      corrected.value === c.original.value && corrected.label === c.original.label);
  });
  if (!roots.every(c => c.original.value === f.value && c.original.source === f.source &&
    c.original.provenance === "live")) return false;

  // Undo can restore the observation itself or an earlier confirmation of it.
  // Match the undo to the snapshot it restored before tracing the confirmation.
  const undos = history.filter(c => c.kind === "undo");
  const restored = (edit: Correction) => undos.some(u => u.undoes === edit.id &&
    u.corrected.value === edit.original.value && u.corrected.label === edit.original.label);
  if (roots.some(c => c.researchStart === undefined && restored(c) && matchesResearch(observation, c.original))) return true;

  // A retyped value can look like the confirmed snapshot. Require a live
  // confirmation at the origin and no outstanding replacement.
  const confirmsDisplay = (c: Correction) => c.kind === "confirm" &&
    c.corrected.value === f.value && c.corrected.label === f.label;
  return !!active && confirmsDisplay(active) &&
    roots.some(c => c.researchStart === undefined && confirmsDisplay(c)) &&
    replacements.every(c => undos.some(u => u.undoes === c.id)) &&
    replacements.some(c => restored(c) && matchesResearch(f, c.original));
}

// Open-Meteo weather is CC BY 4.0: wherever it shows, on screen or in print, its credit sits next to it (#48).
// "live" matters: demo and pending weather also name Open-Meteo as their source. A value the person typed over the
// research is theirs, not Open-Meteo's. Public projections carry no correction history, so there it stays credited.
export const isFromOpenMeteo = (stub: Stub) => (f: Fact): boolean =>
  f.id === "weather" &&
  f.provenance === "live" &&
  f.source.startsWith("Open-Meteo") &&
  displaysResearchWeather(stub, f);

export function backListOccupiedBy(stub: Pick<Stub, "event">): BackOccupiedBy | null {
  const e = stub.event;
  if (e.type === "concert" && e.setlist?.length) return "setlist";
  if (e.type === "game" && e.score) return "score";
  if (e.type === "show" && e.cast?.length) return "cast";
  if (e.programme?.length) return "programme";
  return null;
}

export function planBackFacts(stub: Stub): BackFactPlan {
  const edition = currentVersion(stub)?.edition ?? "researched";
  const orientation = stub.personal.stubSize?.orientation ?? EDITION_META[edition].orientation;
  const capacity = orientation === "landscape" ? 7 : 9;
  const requested = includedExtraFacts(stub);
  const occupiedBy = backListOccupiedBy(stub);

  if (occupiedBy) {
    return {
      orientation,
      capacity,
      occupiedBy,
      credited: false,
      listed: [],
      excluded: requested.map((f) => ({
        id: factKey(f),
        label: f.label,
        reason: "back_occupied",
        occupiedBy,
      })),
    };
  }

  const om = isFromOpenMeteo(stub);
  const credited = requested.slice(0, capacity - 1).some(om);
  const lastIsOm = Boolean(requested[capacity - 1] && om(requested[capacity - 1]));
  const limit = credited || lastIsOm ? capacity - 1 : capacity;
  const listed = requested.slice(0, limit);
  const excluded: BackFactExclusion[] = requested.slice(limit).map((f, idx) => {
    const originalIndex = limit + idx;
    const isCreditSlot = originalIndex === capacity - 1 && (credited || lastIsOm);
    return {
      id: factKey(f),
      label: f.label,
      reason: isCreditSlot ? "open_meteo_credit" : "back_capacity",
    };
  });

  return { orientation, capacity, occupiedBy: null, credited, listed, excluded };
}

function isElementVisibleInAncestors(el: HTMLElement, root: HTMLElement): boolean {
  const range = document.createRange();
  range.selectNodeContents(el);
  const rects = Array.from(range.getClientRects());
  if (!rects.length || rects.some((r) => !r.width || !r.height)) return false;
  for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const bound = parent.getBoundingClientRect();
    const clipX = parent === root || parent.hasAttribute("data-safe-area") || /hidden|clip|scroll|auto/.test(style.overflowX);
    const clipY = parent === root || parent.hasAttribute("data-safe-area") || /hidden|clip|scroll|auto/.test(style.overflowY);
    if (rects.some((r) => (clipX && (r.left < bound.left - 1 || r.right > bound.right + 1)) || (clipY && (r.top < bound.top - 1 || r.bottom > bound.bottom + 1)))) {
      return false;
    }
    if (parent === root) break;
  }
  return true;
}

/** Check actual laid-out text against every clipping ancestor and safe area. DOM presence alone is insufficient. */
export function measureFactFit(
  root: HTMLElement,
  requested: Fact[],
  opts: { stub: Stub; face?: "front" | "back"; backPlan?: BackFactPlan },
): FactFit[] {
  const copies = Array.from(root.querySelectorAll<HTMLElement>("[data-fact-id]"));
  const face = opts?.face ?? "front";
  const excludedById = new Map((opts?.backPlan?.excluded ?? []).map((e) => [e.id, e]));
  const creditClipped = measureContentClipping(root).some((clip) => clip.field === "weather_credit");

  return requested.map((fact) => {
    const id = factKey(fact);
    const exclusion = face === "back" ? excludedById.get(id) : undefined;
    if (exclusion) {
      return { id, label: fact.label, state: "excluded", visibleOn: "none", reasons: [exclusion.reason] };
    }
    const visible = copies.some((el) => el.dataset.factId === id && isElementVisibleInAncestors(el, root));
    if (isFromOpenMeteo(opts.stub)(fact) && creditClipped && copies.some((el) => el.dataset.factId === id)) {
      return { id, label: fact.label, state: "blocked", visibleOn: "none", reasons: ["weather_credit_overflow"] };
    }
    if (visible) {
      return { id, label: fact.label, state: "visible", visibleOn: face, reasons: [] };
    }
    if (face === "back") {
      return { id, label: fact.label, state: "blocked", visibleOn: "none", reasons: ["back_overflow"] };
    }
    return { id, label: fact.label, state: "blocked", visibleOn: "none", reasons: ["front_overflow"] };
  });
}

function isHiddenInAncestors(el: HTMLElement, root: HTMLElement): boolean {
  for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
    const ps = getComputedStyle(parent);
    if (ps.display === "none" || ps.visibility === "hidden") return true;
    if (parent === root) break;
  }
  return false;
}

/** Detect line-clamp, ellipsis, or safe-area clipping on guarded stub content elements. */
export function measureContentClipping(root: HTMLElement): ContentClip[] {
  const guarded = Array.from(root.querySelectorAll<HTMLElement>("[data-clip-guard]"));
  const clips: ContentClip[] = [];
  for (const el of guarded) {
    const field = el.dataset.clipGuard as ContentClip["field"] | undefined;
    if (!field || !el.getClientRects().length || isHiddenInAncestors(el, root)) continue;
    const style = getComputedStyle(el);
    const boxClipped = style.display !== "inline" && (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2);
    const range = document.createRange();
    range.selectNodeContents(el);
    const fragments = Array.from(range.getClientRects());
    const rects = style.display === "inline" && fragments.length ? fragments : [el.getBoundingClientRect(), ...fragments];
    let areaOverflow = false;
    for (let parent: HTMLElement | null = el.parentElement; parent; parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent);
      const clipX = parent === root || parent.hasAttribute("data-safe-area") || /hidden|clip|scroll|auto/.test(parentStyle.overflowX);
      const clipY = parent === root || parent.hasAttribute("data-safe-area") || /hidden|clip|scroll|auto/.test(parentStyle.overflowY);
      if (clipX || clipY) {
        const bound = parent.getBoundingClientRect();
        if (rects.some((rect) => (clipX && (rect.left < bound.left - 1 || rect.right > bound.right + 1)) || (clipY && (rect.top < bound.top - 1 || rect.bottom > bound.bottom + 1)))) {
          areaOverflow = true;
          break;
        }
      }
      if (parent === root) break;
    }
    if (boxClipped || areaOverflow) {
      clips.push({ field, text: (el.textContent ?? "").trim().slice(0, 60) });
    }
  }
  const progEl = root.querySelector<HTMLElement>("[data-programme-overflow]");
  if (progEl && progEl.getClientRects().length && !isHiddenInAncestors(progEl, root)) {
    clips.push({ field: "back_item", text: `${progEl.dataset.programmeOverflow} programme item(s) omitted` });
  }
  return clips;
}

function formatExclusionReason(reason: FactExclusionReason, backPlan: BackFactPlan): string {
  switch (reason) {
    case "front_overflow":
      return "overflows the front";
    case "back_overflow":
      return "overflows the back";
    case "back_capacity":
      return `exceeds ${backPlan.capacity}-row back capacity`;
    case "back_occupied":
      return `back occupied by ${backPlan.occupiedBy ?? "event content"}`;
    case "open_meteo_credit":
      return "Open-Meteo credit takes the last back row";
    case "weather_credit_overflow":
      return "weather credit is clipped";
  }
}

export function combineStubFactFit(
  requested: Fact[],
  frontFit: FactFit[],
  backFit: FactFit[],
  backPlan: BackFactPlan,
): FactFit[] {
  const excludedById = new Map(backPlan.excluded.map((e) => [e.id, e]));
  return requested.map((fact, i) => {
    const id = factKey(fact);
    const onFront = frontFit[i]?.state === "visible";
    const onBack = backFit[i]?.state === "visible";
    const visibleOn: FactPlacement = onFront && onBack ? "both" : onFront ? "front" : onBack ? "back" : "none";
    const reasons: FactExclusionReason[] = [];
    const creditClipped = frontFit[i]?.reasons.includes("weather_credit_overflow") || backFit[i]?.reasons.includes("weather_credit_overflow");
    if (creditClipped) reasons.push("weather_credit_overflow");
    if (!onFront && !frontFit[i]?.reasons.includes("weather_credit_overflow")) reasons.push("front_overflow");
    if (!onBack) {
      const ex = excludedById.get(id);
      if (!backFit[i]?.reasons.includes("weather_credit_overflow")) reasons.push(ex ? ex.reason : "back_overflow");
    }
    const state: FactFit["state"] =
      creditClipped ? "blocked" : visibleOn !== "none" ? "visible" : excludedById.has(id) ? "excluded" : "blocked";
    const detail =
      reasons.length > 0 ? reasons.map((r) => formatExclusionReason(r, backPlan)).join(" and ") : undefined;
    return { id, label: fact.label, state, visibleOn, reasons, ...(detail ? { detail } : {}) };
  });
}

const CLIP_FIELD_LABELS: Record<ContentClip["field"], string> = {
  title: "title",
  subtitle: "subtitle",
  meta: "venue/date line",
  note: "personal note",
  back_item: "back list item",
  weather_credit: "weather credit",
};

export function summarizeFactFitWarnings(
  fit: FactFit[],
  backPlan: BackFactPlan,
  clipped: ContentClip[] = [],
): FactFitSummary {
  const blockedOrExcluded = fit.filter((f) => f.state !== "visible");
  const movedToBack = fit.filter((f) => f.state === "visible" && f.visibleOn === "back");
  const frontVisibleIds = new Set(fit.filter((f) => f.state === "visible" && (f.visibleOn === "front" || f.visibleOn === "both")).map((f) => f.id));
  const backExcludedOnly = backPlan.excluded.filter((e) => frontVisibleIds.has(e.id));

  const blockingMessage = blockedOrExcluded.length
    ? `These facts do not fit completely: ${blockedOrExcluded
        .map((f) => (f.detail ? `${f.label} (${f.detail})` : f.label))
        .join("; ")}. Remove some facts, choose another style or size, or free the back before approval or export.`
    : null;

  const advisoryMessages: string[] = [];
  if (movedToBack.length) {
    advisoryMessages.push(`Shown on the back (front full): ${movedToBack.map((f) => f.label).join("; ")}.`);
  }
  if (backExcludedOnly.length) {
    const first = backExcludedOnly[0];
    const reasonText =
      first.reason === "back_occupied"
        ? `back is occupied by ${first.occupiedBy ?? "event content"}`
        : first.reason === "open_meteo_credit"
          ? "Open-Meteo credit reserves a back row"
          : `back ${backPlan.capacity}-row limit reached`;
    advisoryMessages.push(
      `Excluded from the back (${reasonText}): ${backExcludedOnly.map((e) => e.label).join("; ")} (visible on front).`,
    );
  }
  if (clipped.length) {
    const fields = [...new Set(clipped.map((c) => CLIP_FIELD_LABELS[c.field]))];
    advisoryMessages.push(`Text clipped on the stub preview (${fields.join(", ")}). Shorten the text or adjust typography/style.`);
  }

  return { blockedOrExcluded, movedToBack, backExcludedOnly, clipped, blockingMessage, advisoryMessages };
}
