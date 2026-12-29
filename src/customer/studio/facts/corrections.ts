// Pure logic for reviewing researched facts (GT-05): grouping, targeted questions, and the correction history.
// A correction never rewrites the research. It adds an entry to stub.corrections (oldest first) that keeps the original
// value, the new value, who, when and why. Undo is another entry. The fact itself is updated only so the stub renders the new value.
import { CorrectionHistory, orderStoredUndos } from "./correction-history";
import { factKey, resolveFact, uniqueFacts } from "./identity";
import type { Correction, Fact, ReviewAsset, Stub } from "../types";

/** Anything that carries a correction history. Facts on the printing receipt have none yet. */
export type History = Pick<Stub, "corrections"> & Partial<Pick<Stub, "event">>;

export type FactGroup = "source" | "corrected" | "unsure" | "missing";

/** Facts a stub can't print well without. The title is event.title, the rest are facts. */
export const REQUIRED_FACTS = ["date", "venue"] as const;

export const SURE = 0.8;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMPTY_VALUES = new Set(["", "pending", "not known yet"]);

function monthDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
}

/** True only for a real calendar date written YYYY-MM-DD (leap years honoured). Checked on the fields, with no timezone involved. */
export function isIsoDate(v: string): boolean {
  if (!ISO_DATE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= days[m - 1];
}

export function entries(stub: History, factId?: string): Correction[] {
  const all = orderStoredUndos(stub.corrections ?? [], stub.event?.facts ?? [], true);
  if (!factId) return all;
  const facts = stub.event?.facts;
  const target = facts ? resolveFact(facts, factId) : undefined;
  return all.filter(c => !c.unresolvedIdentity && (facts
    ? !!target && (c.clientEntityKey ? c.clientEntityKey === target.clientEntityKey && c.factId === target.id : facts.filter(f => f.id === c.factId).length === 1 && target.id === c.factId)
    : !c.clientEntityKey && c.factId === factId));
}

function activeCorrectionHistory(stub: History, factId: string) {
  const entriesForFact = entries(stub, factId);
  const history = new CorrectionHistory(stub.event?.facts ?? []);
  const sourceId = entriesForFact[0]?.factId;
  for (const c of entries(stub)) {
    if (!factId || c.factId === sourceId) history.accept(c);
  }
  return { history, active: latestActive(entriesForFact, c => history.isOutstanding(c)) };
}

/** The entry that currently decides a fact: corrections and confirmations not yet undone, latest first. Undefined when there is none. */
export function activeCorrection(stub: History, factId: string): Correction | undefined {
  return activeCorrectionHistory(stub, factId).active;
}

function latestActive(history: Correction[], outstanding: (c: Correction) => boolean): Correction | undefined {
  const active = history.filter(c => c.kind !== "undo" && outstanding(c));
  // Keep merge order for independent answers, but never prefer an ancestor
  // over its replacement, even if a peer undid an intermediate edit.
  const byId = new Map(history.map(c => [c.id, c]));
  const replaced = new Set<string>();
  for (const edit of active) {
    let previous = edit.previousEditId;
    while (previous && !replaced.has(previous)) {
      replaced.add(previous);
      previous = byId.get(previous)?.previousEditId;
    }
  }
  return active.findLast(c => !replaced.has(c.id));
}

function sameAnswer(a: Correction["corrected"], b: Correction["corrected"]): boolean {
  return a.value === b.value && a.label === b.label;
}

/** Legacy logs lack predecessor IDs. Only collapse a chain when each undo
 * restores its own input and every intermediate snapshot has one producer. */
function restoredLegacyOrigin(history: Correction[], roots: Correction[]): Correction | undefined {
  const undos = history.filter(c => c.kind === "undo");
  if (roots.some(edit => edit.researchStart !== undefined ||
    !undos.some(u => u.undoes === edit.id) ||
    undos.some(u => u.undoes === edit.id &&
      (!sameAnswer(u.original, edit.corrected) || !sameAnswer(u.corrected, edit.original))))) return undefined;

  const next = new Map<Correction, Correction>();
  let first: Correction | undefined;
  for (const edit of roots) {
    const parents = roots.filter(parent => parent !== edit && matchesResearch(edit.original,
      { ...parent.original, ...parent.corrected, confidence: 1 }));
    if (!parents.length) {
      if (first) return undefined;
      first = edit;
    } else {
      if (parents.length !== 1 || next.has(parents[0])) return undefined;
      next.set(parents[0], edit);
    }
  }
  // Reject disconnected cycles even if there is a unique starting snapshot.
  let current = first;
  for (let i = 0; i < roots.length; i++) {
    if (!current) return undefined;
    current = next.get(current);
  }
  return first;
}

/** Device clocks can reorder edits and undos. Only the first edit on each
 * branch snapshots research. Legacy edits without a marker are possible
 * starting points too, so require agreement before attributing evidence. */
export function researchOrigin(history: Correction[]): Correction | undefined {
  const edits = history.filter(c => c.kind !== "undo");
  const ids = new Set(edits.map(c => c.id));
  if (history.some(c => c.kind === "undo" && (!c.undoes || !ids.has(c.undoes)))) return undefined;
  const roots = edits.filter(c => c.researchStart !== false);
  const first = roots[0];
  if (!first) return undefined;
  const original = first.original;
  return roots.every(c => c.createdFact === first.createdFact &&
    matchesResearch(c.original, original))
    ? first : restoredLegacyOrigin(history, roots);
}

export function originalOf(stub: History, fact: Fact): Correction["original"] | undefined {
  const history = entries(stub, factKey(fact));
  if (history.length) return researchOrigin(history)?.original;
  return { value: fact.value, label: fact.label, source: fact.source, provenance: fact.provenance, confidence: fact.confidence, kept: fact.kept };
}

/** A winning peer may still display an undone answer or its confidence. */
export function matchesResearch(f: Correction["original"], original: Correction["original"] | undefined): boolean {
  return !!original && f.value === original.value && f.label === original.label &&
    Object.is(f.confidence, original.confidence) && f.source === original.source && f.provenance === original.provenance;
}

function isMissingValue(f: Fact): boolean {
  return f.provenance === "pending" || EMPTY_VALUES.has(f.value.trim().toLowerCase());
}

/** More than one distinct known answer and no confident pick: the sources disagree, or the guess is a guess. */
export function isConflicting(f: Fact): boolean {
  return new Set(f.alternatives ?? []).size > 1 && !(f.confidence >= SURE);
}

/** Unknown confidence (not a number) is unsure. It is never read as zero or as verified. */
function isUnsure(f: Fact): boolean {
  return !(typeof f.confidence === "number" && f.confidence >= SURE) || isConflicting(f);
}

function hasDisplayedCorrection(stub: History, f: Fact): boolean {
  const correction = activeCorrection(stub, factKey(f));
  return !!correction && sameAnswer(correction.corrected, f);
}

export function factGroup(stub: History, f: Fact): FactGroup {
  if (hasDisplayedCorrection(stub, f)) return "corrected";
  if (!matchesResearch(f, originalOf(stub, f))) return "unsure";
  if (isMissingValue(f)) return "missing";
  if (isUnsure(f)) return "unsure";
  return "source";
}

export interface GroupedFacts {
  source: Fact[];
  corrected: Fact[];
  unsure: Fact[];
  missing: Fact[];
}

export function groupFacts(facts: Fact[], stub: History = {}): GroupedFacts {
  const out: GroupedFacts = { source: [], corrected: [], unsure: [], missing: [] };
  for (const f of facts) out[factGroup(stub, f)].push(f);
  return out;
}

/** True when the fact appears on the printed stub: kept facts, and the date and venue the stub always prints. */
export function isPrinted(f: Pick<Fact, "id" | "kept">): boolean {
  return !!f.kept || f.id === "date" || f.id === "venue";
}

/** A short question about one fact the person needs to settle (GT-05.2). */
export interface Question {
  factId: string; // source ID, not a local targeting token
  clientEntityKey?: string;
  label: string; // what is being asked about: "date", "venue", "title"
  text: string;
  alternatives: string[]; // known alternatives, de-duplicated, the current value first when it is one
  input: "date" | "text";
  required: boolean;
  performanceConflict?: boolean;
}

const WORD: Record<string, string> = { date: "date", venue: "venue", title: "title" };

function questionFor(f: Fact | undefined, id: string, event: Stub["event"]): Question {
  const word = WORD[id] ?? (f?.label ?? "this");
  const known = [...new Set((f?.alternatives ?? []).filter((a) => a && !EMPTY_VALUES.has(a.trim().toLowerCase())))];
  const missing = !f || isMissingValue(f);
  const current = f && !missing ? f.value : id === "date" ? event.dateISO : id === "venue" ? event.venue : undefined;
  const alternatives = current && !known.includes(current) && !missing ? [current, ...known] : known;
  const text = missing
    ? id === "date"
      ? "What date was it?"
      : id === "venue"
        ? "Where was it?"
        : `What is the ${word}?`
    : id === "date"
      ? "Which date was it?"
      : id === "venue"
        ? "Which venue was it?"
        : `Which ${word} is right?`;
  return { factId: id, ...(f?.clientEntityKey ? { clientEntityKey: f.clientEntityKey } : {}), label: word, text, alternatives, input: id === "date" ? "date" : "text", required: (REQUIRED_FACTS as readonly string[]).includes(id) || id === "title" };
}

/** Only compare listed answers. A typed correction outside the source remains possible. */
function performanceConflict(stub: Stub) {
  const event = stub.event;
  const { dateISO, venue } = event;
  const cards = resolveFact(event.facts, "date")?.performances;
  if (!cards || !dateISO || !venue) return;
  const dates = new Set<string>();
  const venues = new Set<string>();
  let listedDate = false;
  let unknownVenue = false;
  for (const card of cards) {
    if (card.dateISO === dateISO) {
      if (card.venue === venue) return;
      listedDate = true;
      if (!card.venue) unknownVenue = true;
      if (card.venue) venues.add(card.venue);
    }
    if (card.venue === venue) dates.add(card.dateISO);
  }
  if (listedDate && dates.size) {
    // A venue answer made after an explicit date choice confirms an otherwise
    // unknown pairing. An older answer cannot confirm a new or restored date.
    const venueFact = resolveFact(event.facts, "venue");
    const dateFact = resolveFact(event.facts, "date");
    const answer = venueFact && activeCorrection(stub, factKey(venueFact));
    const dateAnswer = dateFact && activeCorrection(stub, factKey(dateFact));
    const history = stub.corrections ?? [];
    const lastDateEntry = dateFact ? entries(stub, factKey(dateFact)).at(-1) : undefined;
    if (unknownVenue && dateAnswer?.corrected.value === dateISO && answer?.corrected.value === venue && lastDateEntry && history.indexOf(answer) > history.indexOf(lastDateEntry)) return;
    return { date: [...dates].sort(), venue: [...venues] };
  }
}

/** Missing required facts and uncertain facts ask until answered. Incompatible performance
 * answers reopen together, including after undo, until either field resolves the mismatch. */
export function openQuestions(stub: Stub): Question[] {
  const ev = stub.event;
  const out: Question[] = [];
  const conflict = performanceConflict(stub);
  for (const id of REQUIRED_FACTS) {
    const matches = ev.facts.filter(f => f.id === id);
    const have = id === "date" ? ev.dateISO : ev.venue;
    if (!matches.length && !have) out.push(questionFor(undefined, id, ev));
    for (const f of matches) {
      if (conflict) {
        out.push({
          ...questionFor(f, id, ev),
          performanceConflict: true,
          text: id === "date"
            ? `The source doesn't list ${ev.venue} on ${ev.dateISO}. Change the date?`
            : `Or change the venue for ${ev.dateISO}?`,
          alternatives: conflict[id],
        });
      } else if (["missing", "unsure"].includes(factGroup(stub, f))) out.push(questionFor(f, id, ev));
    }
  }
  const titles = ev.facts.filter(f => f.id === "title");
  const titleQuestions = titles.filter(f => ["missing", "unsure"].includes(factGroup(stub, f)));
  if (!ev.title.trim() && !titleQuestions.length) out.push(questionFor(undefined, "title", ev));
  for (const f of titleQuestions) out.push(questionFor(f, "title", ev));
  for (const f of ev.facts) {
    if (f.id === "title" || (REQUIRED_FACTS as readonly string[]).includes(f.id)) continue;
    if (factGroup(stub, f) === "unsure") out.push(questionFor(f, f.id, ev));
  }
  return out;
}

export type CorrectionInput = { factId: string; value: string; reason?: string; now?: Date; id?: string };

function entryId(stub: Stub, now: Date): string {
  return `c${(stub.corrections?.length ?? 0) + 1}-${now.getTime().toString(36)}`;
}

/** Fold a value into the fields the stub prints from, so the stub shows what the person said. */
function withValue(stub: Stub, f: Fact, value: string, label: string, confidence: number, kept: boolean | undefined): Stub {
  const ev = stub.event;
  const next: Fact = { ...f, value, label, confidence, kept };
  const target = resolveFact(ev.facts, factKey(f)) ?? resolveFact(ev.facts, f.id);
  const facts = target ? ev.facts.map(x => x === target ? next : x) : [...ev.facts, next];
  const event = { ...ev, facts };
  if (f.id === "date") {
    if (isIsoDate(value)) event.dateISO = value;
    else delete event.dateISO;
  }
  if (f.id === "venue") event.venue = value;
  if (f.id === "title") event.title = value;
  return { ...stub, event };
}

function labelFor(factId: string, value: string): string {
  return factId === "date" && isIsoDate(value) ? monthDay(value) : value;
}

/**
 * Record the person's answer for a fact. A different value is a correction; the same value is a confirmation. Either way the
 * research result is kept in the entry. Returns the stub unchanged for an empty value or an impossible ISO date.
 */
export function applyCorrection(stub: Stub, input: CorrectionInput): Stub {
  const value = input.value.trim();
  if (!value) return stub;
  // A date answer shaped like YYYY-MM-DD but not on the calendar (2026-02-31) is refused: no fact, event or history change.

  const now = input.now ?? new Date();
  const existing = resolveFact(stub.event.facts, input.factId);
  if (!existing && (!["title", "date", "venue"].includes(input.factId) || stub.event.facts.some(f => f.id === input.factId))) return stub;
  const sourceId = existing?.id ?? input.factId;
  if (sourceId === "date" && ISO_DATE.test(value) && !isIsoDate(value)) return stub;
  // Older drafts can carry a printed date or venue without a fact row. Preserve that
  // current value for undo without inventing a source or marking it verified.
  const originalValue = input.factId === "date" ? (stub.event.dateISO ?? "") : input.factId === "venue" ? (stub.event.venue ?? "") : "";
  const base: Fact = uniqueFacts([existing ??
    (input.factId === "title"
      ? { id: "title", label: stub.event.title, value: stub.event.title, source: "your ticket", confidence: 0, provenance: "pending" }
      : { id: input.factId, label: originalValue ? labelFor(input.factId, originalValue) : input.factId, value: originalValue, source: originalValue ? "current stub" : "not found", confidence: 0, provenance: "pending" })])[0];
  const confirming = value === base.value && !isMissingValue(base);
  const label = sourceId === "weather" && confirming ? base.label : labelFor(sourceId, value);
  const history = existing ? entries(stub, factKey(existing)) : [];
  const previous = existing ? activeCorrection(stub, factKey(existing)) : undefined;
  const entry: Correction = {
    id: input.id ?? entryId(stub, now),
    factId: base.id,
    clientEntityKey: base.clientEntityKey,
    kind: confirming ? "confirm" : "correct",
    researchStart: history.length === 0,
    ...(previous ? { previousEditId: previous.id } : {}),
    ...(!existing ? { createdFact: true as const } : {}),
    original: { value: base.value, label: base.label, source: base.source, provenance: base.provenance, confidence: base.confidence, kept: base.kept },
    corrected: { value, label },
    by: "you",
    at: now.toISOString(),
    ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
  };
  return { ...withValue(stub, base, value, label, 1, true), corrections: [...(stub.corrections ?? []), entry] };
}

/** Undo the entry currently deciding a fact by adding a new entry that restores the value before it. Nothing is rewritten. */
export function undoCorrection(stub: Stub, factId: string, now = new Date()): Stub {
  const { history: replay, active } = activeCorrectionHistory(stub, factId);
  const f = resolveFact(stub.event.facts, factId);
  if (!active || !f) return stub;
  // A peer sort may have separated this entry from the answer it replaced.
  const history = entries(stub, factId);
  const still = latestActive(history.filter(c => c !== active), c => replay.isOutstanding(c));
  // Restore this edit's print preference separately from shared evidence.
  // An independent peer answer was itself marked kept when applied.
  const byId = new Map(history.filter(c => c.kind !== "undo").map(c => [c.id, c]));
  const cancelled = new Set(history.filter(c => c.kind === "undo").map(c => c.undoes));
  let snapshot = active;
  const visited = new Set([active.id]);
  while (snapshot.previousEditId && cancelled.has(snapshot.previousEditId) && !visited.has(snapshot.previousEditId)) {
    const previous = byId.get(snapshot.previousEditId);
    if (!previous) break;
    visited.add(previous.id);
    snapshot = previous;
  }
  const kept = still && still.id !== snapshot.previousEditId ? true : snapshot.original.kept;
  const back = still ? { ...still.corrected, confidence: 1 }
    : researchOrigin(history)?.original ?? active.original;
  const entry: Correction = {
    id: entryId(stub, now),
    factId: f.id,
    clientEntityKey: f.clientEntityKey,
    kind: "undo",
    original: { ...active.original, value: active.corrected.value, label: active.corrected.label },
    corrected: { value: back.value, label: back.label },
    by: "you",
    at: now.toISOString(),
    undoes: active.id,
  };
  if (replay.targetFor(entry) !== active) return stub;
  const restored = { ...stub, corrections: [...(stub.corrections ?? []), entry] };
  return withValue(restored, f, back.value, back.label, back.confidence, kept);
}

/** Whether recording this answer would change what is printed on the stub (shown as "This changes the printed stub"). */
export function changesPrintedStub(stub: Stub, factId: string, value: string): boolean {
  const f = resolveFact(stub.event.facts, factId);
  const v = value.trim();
  if (factId === "title") return !!v && v !== stub.event.title;
  if (!f) return !!v && (REQUIRED_FACTS as readonly string[]).includes(factId);
  return isPrinted(f) && !!v && v !== f.value;
}

/** All review assets; anything without an explicit recognized status reads as unknown. */
export function reviewAssets(stub: Stub): ReviewAsset[] {
  return (stub.event.assets ?? []).map((a) => (a.status === "allowed" ? a : { ...a, status: a.status === "blocked" ? ("blocked" as const) : ("unknown" as const) }));
}

export const ASSET_WORDS: Record<ReviewAsset["status"], string> = {
  allowed: "Allowed",
  blocked: "Blocked",
  unknown: "Not confirmed",
};

export function assetExplanation(a: ReviewAsset): string {
  if (a.reason) return a.reason;
  if (a.status === "allowed") return "A source says this image is allowed to be used.";
  return a.status === "blocked"
    ? "The page says we can't reuse this image, so it stays off your stub."
    : "We can't confirm we have the right to use this image, so it stays off your stub.";
}

/** Derived only: immutable legacy history is never rewritten to invent its target. */
export function unresolvedHistory(stub: Stub, factId?: string): boolean {
  const facts = stub.event.facts;
  const history = new CorrectionHistory(facts);
  const appliedTargets = new Set<Correction>();
  const deferredTargets: Correction[] = [];
  for (const c of entries(stub)) {
    const fact = resolveFact(facts, c.clientEntityKey || c.factId);
    const inScope = factId === undefined || c.factId === factId;
    if (inScope && (!fact || fact.id !== c.factId)) return true;
    const target = history.targetFor(c);
    const accepted = history.accept(c);
    if (inScope && c.unresolvedIdentity) {
      // Audit-only entries do not retain a verified target occurrence. A
      // matching ID may belong to a discarded correction from another peer.
      if (!c.deferredUndo || !target) return true;
      deferredTargets.push(target);
    } else if (accepted && c.kind === "undo" && target) {
      appliedTargets.add(target);
    }
  }
  // A linked peer undo is redundant only if that same occurrence was undone.
  // Device clocks can place the deferred undo before the effective one.
  return deferredTargets.some(target => !appliedTargets.has(target));
}

export const questionKey = (q: Question): string => q.clientEntityKey ?? q.factId;

function isUnresolvedBlocker(stub: Stub, q: Question): boolean {
  if (!q.required) return false;
  if (q.performanceConflict) return true;
  if (q.factId === "title") {
    if (!stub.event.title.trim()) return true;
    return stub.event.facts.some((f) => f.id === "title" && !hasDisplayedCorrection(stub, f) && isMissingValue(f));
  }
  if (q.factId === "date") {
    if (!stub.event.dateISO || !isIsoDate(stub.event.dateISO)) return true;
    return stub.event.facts.some((f) => f.id === "date" && !hasDisplayedCorrection(stub, f) && isMissingValue(f));
  }
  if (q.factId === "venue") {
    if (!stub.event.venue?.trim()) return true;
    return stub.event.facts.some((f) => f.id === "venue" && !hasDisplayedCorrection(stub, f) && isMissingValue(f));
  }
  return false;
}

/** Required blockers (missing/unresolved title, date, or venue) that must be settled before creative remix or print. */
export function requiredBlockers(stub: Stub): Question[] {
  return openQuestions(stub).filter((q) => isUnresolvedBlocker(stub, q));
}

export function blockerMessage(blockers: readonly Question[]): string | null {
  if (!blockers.length) return null;
  const labels = [...new Set(blockers.map((b) => b.label))];
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  return `Confirm the ${list} in Facts before remixing art or printing. Optional unknown facts can stay as-is.`;
}
