// Pure logic for reviewing researched facts (GT-05): grouping, targeted questions, and the correction history.
// A correction never rewrites the research. It adds an entry to stub.corrections (oldest first) that keeps the original
// value, the new value, who, when and why. Undo is another entry. The fact itself is updated only so the stub renders the new value.
import { factKey, resolveFact, uniqueFacts } from "./identity";
import { readCorrectionIds, readDateSnapshot, readPreviousDate } from "./correction-metadata";
import type { Correction, Fact, ReviewAsset, Stub } from "../types";

/** Anything that carries a correction history. Facts on the printing receipt have none yet. */
export type History = Pick<Stub, "corrections" | "dateCorrectionIds" | "auditOnlyDateIds" | "peerOnlyNonDateIds" | "performanceCorrectionIds"> & Partial<Pick<Stub, "event">>;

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
  const all = stub.corrections ?? [];
  if (!factId) return all;
  const facts = stub.event?.facts;
  const target = facts ? resolveFact(facts, factId) : undefined;
  return all.filter(c => !c.unresolvedIdentity && (facts
    ? !!target && (c.clientEntityKey ? c.clientEntityKey === target.clientEntityKey && c.factId === target.id : facts.filter(f => f.id === c.factId).length === 1 && target.id === c.factId)
    : !c.clientEntityKey && c.factId === factId));
}

/** The event comes from the winner. Save its edit order before sorting the combined audit by device time. */
export function mergeCorrectionHistory(winner: Stub, peer: Stub): Stub {
  if (!peer.corrections?.length) return winner;
  const own = winner.corrections ?? [];
  const seen = new Set(own.map(c => c.id));
  const extra = peer.corrections.filter(c => !seen.has(c.id));
  if (!extra.length) return winner;

  // A single history already has replay order. A clock rollback can timestamp an undo before its answer.
  const corrections = own.length
    ? [...own, ...extra].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0)
    : extra;
  const merged = { ...winner, corrections };
  if (corrections.some(c => c.factId === "date" || c.factId === "venue")) {
    merged.performanceCorrectionIds = performanceHistory(winner).map(c => c.id);
  }
  const peerNonDateIds = extra.filter(c => c.factId !== "date").map(c => c.id);
  if (peerNonDateIds.length) {
    merged.peerOnlyNonDateIds = [...(readCorrectionIds(winner.peerOnlyNonDateIds) ?? []), ...peerNonDateIds];
  }
  if (!corrections.some(c => c.factId === "date")) return merged;
  const dateCorrectionIds = dateReplayIds(winner);
  const replay = new Set(dateCorrectionIds);
  const auditOnlyDateIds = corrections.filter(c => c.factId === "date" && !replay.has(c.id)).map(c => c.id);
  return { ...merged, dateCorrectionIds, auditOnlyDateIds };
}

/** Older editors append to the audit without updating either list. Replay
 * those additions in append order before a new edit or merge can reorder them. */
function dateReplayIds(stub: History): string[] {
  const saved = readCorrectionIds(stub.dateCorrectionIds);
  const peerIds = readCorrectionIds(stub.auditOnlyDateIds);
  const audit = stub.corrections ?? [];
  if (!saved) {
    const excluded = new Set(peerIds);
    return audit.filter(c => c.factId === "date" && !excluded.has(c.id)).map(c => c.id);
  }
  // Without the peer list we cannot distinguish older peer entries from later edits.
  if (!peerIds) return saved;
  const known = new Set([...saved, ...peerIds]);
  const appended = audit.filter(c => c.factId === "date" && !known.has(c.id));
  return [...saved, ...appended.map(c => c.id)];
}

/** Rebuild the winning date and venue history, including edits appended since the last merge. */
function performanceHistory(stub: History): Correction[] {
  const dateIds = new Set(dateReplayIds(stub));
  const peerIds = new Set(readCorrectionIds(stub.peerOnlyNonDateIds));
  const eligible = entries(stub).filter(c => c.factId === "date" ? dateIds.has(c.id) : c.factId === "venue" && !peerIds.has(c.id));
  const saved = readCorrectionIds(stub.performanceCorrectionIds);
  if (!saved) return eligible;

  const byId = new Map(eligible.map(c => [c.id, c]));
  const known = new Set(saved);
  return [...saved.flatMap(id => byId.get(id) ?? []), ...eligible.filter(c => !known.has(c.id))];
}

function matchesAnswer(state: Correction["original"], answer: Correction): boolean {
  return state.value === answer.corrected.value && state.label === answer.corrected.label && state.confidence === 1 && state.kept === true;
}

function unchangedLegacyAnswer(c: Correction): boolean {
  return c.kind !== "undo" && readPreviousDate(c.previousDateISO) === undefined && matchesAnswer(c.original, c);
}

/** A legacy merge can leave peer answers in the audit, even after a later
 * merge saves its order. Trace standing answers back from each winning row.
 * Undone pairs stay in order so that out-of-order undos can pass on snapshots. */
function appliedDates(facts: Fact[], history: Correction[]): Correction[] {
  const rows = new Map<Fact, Correction["original"]>();
  const undone = new Set<string>();
  const applied: Correction[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const c = history[i];
    if (c.factId !== "date" || c.unresolvedIdentity) continue;
    const row = resolveFact(facts, c.clientEntityKey ?? c.factId);
    if (row?.id !== "date") continue;
    if (c.kind === "undo") {
      if (c.undoes) undone.add(c.undoes);
    } else if (!undone.has(c.id)) {
      if (!matchesAnswer(rows.get(row) ?? row, c)) continue;
      rows.set(row, c.original);
    }
    applied.push(c);
  }
  return applied.reverse();
}

/** Older editors encoded the append position in entryId. Two edits at the
 * same position came from different branches. Custom IDs give no such hint. */
function legacyPosition(entry: Correction): string | undefined {
  const match = /^c([1-9]\d*)-([a-z0-9]+)$/.exec(entry.id);
  return match && match[2] === Date.parse(entry.at).toString(36) ? match[1] : undefined;
}

function precedesLegacyAnswer(previous: Correction, next: Correction, fork: number): boolean {
  const previousPosition = legacyPosition(previous);
  const nextPosition = legacyPosition(next);
  return previousPosition !== undefined && nextPosition !== undefined &&
    Number(previousPosition) < Number(nextPosition) && Number(nextPosition) < fork;
}

/** A fork in a legacy audit may start with a venue edit. Entries already
 * identified as losing peer history cannot establish such a fork. */
function firstForkPosition(stub: History): number {
  const seen = new Set<string>();
  const peerDates = new Set(readCorrectionIds(stub.auditOnlyDateIds));
  const peerNonDates = new Set(readCorrectionIds(stub.peerOnlyNonDateIds));
  let first = Infinity;
  for (const entry of entries(stub)) {
    if ((entry.factId === "date" ? peerDates : peerNonDates).has(entry.id)) continue;
    const position = legacyPosition(entry);
    if (!position) continue;
    if (seen.has(position)) first = Math.min(first, Number(position));
    seen.add(position);
  }
  return first;
}

/** In an old combined audit, another row may explain the same date. Keep
 * the unchanged confirmation audit-only if their positions conflict or are
 * unknown. An undo of the competing edit must not revive that confirmation. */
function ambiguousConfirmation(answer: Correction, competing: Correction[], fork: number): boolean {
  const position = legacyPosition(answer);
  return competing.some(other => {
    if (other.corrected.value !== answer.corrected.value) return false;
    const otherPosition = legacyPosition(other);
    return !position || !otherPosition || position === otherPosition || Math.max(Number(position), Number(otherPosition)) >= fork;
  });
}

/** Peer-only entries remain visible in entries(). Date and venue answers use the winning event's history. */
function eventEntries(stub: History, factId?: string): Correction[] {
  const history = entries(stub, factId);
  if (factId && history[0]?.factId === "venue") {
    const target = new Set(history);
    return performanceHistory(stub).filter(c => target.has(c));
  }
  if (factId && history[0]?.factId !== "date") return history;
  let replay = entries(stub);
  if (readCorrectionIds(stub.dateCorrectionIds) || readCorrectionIds(stub.auditOnlyDateIds)) {
    const byId = new Map(replay.map(c => [c.id, c]));
    replay = dateReplayIds(stub).flatMap(id => byId.get(id) ?? []);
  }
  const applied = stub.event ? appliedDates(stub.event.facts, replay) : replay;
  if (!factId) return applied;

  const target = new Set(history);
  const own = applied.filter(c => target.has(c));
  if (!stub.event || !own.some(unchangedLegacyAnswer)) return own;
  const competing = applied.filter(c => !target.has(c) && c.kind !== "undo" &&
    readPreviousDate(c.previousDateISO) === undefined && !matchesAnswer(c.original, c));
  const fork = firstForkPosition(stub);
  return own.filter(c => !unchangedLegacyAnswer(c) || !ambiguousConfirmation(c, competing, fork));
}

function appendEntry(stub: Stub, entry: Correction): Stub {
  const corrections = [...(stub.corrections ?? []), entry];
  if (entry.factId === "date" && readCorrectionIds(stub.dateCorrectionIds)) {
    return { ...stub, corrections, dateCorrectionIds: [...dateReplayIds(stub), entry.id] };
  }
  return { ...stub, corrections };
}

/** The entry that currently decides a fact: corrections and confirmations not yet undone, latest first. Undefined when there is none. */
export function activeCorrection(stub: History, factId: string): Correction | undefined {
  return latestActive(eventEntries(stub, factId));
}

function latestActive(history: Correction[]): Correction | undefined {
  // A peer's clock can put an undo before the entry it cancels.
  const undone = new Set(history.filter(c => c.kind === "undo").map(c => c.undoes));
  const active = history.filter(c => c.kind !== "undo" && !undone.has(c.id));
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
  return !!correction && !entries(stub, factKey(f)).some(c => c.kind === "undo" && c.undoes === correction.id) && sameAnswer(correction.corrected, f);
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
  const choices = current && !known.includes(current) && !missing ? [current, ...known] : known;
  const alternatives = id === "date" ? choices.filter((choice) => !ISO_DATE.test(choice.trim()) || isIsoDate(choice.trim())) : choices;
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
  const dateFact = resolveFact(event.facts, "date");
  const cards = dateFact?.performances;
  if (!cards || !dateISO || !isIsoDate(dateISO) || !venue) return;
  const dates = new Set<string>();
  const venues = new Set<string>();
  let listedDate = false;
  let unknownVenue = false;
  for (const card of cards) {
    if (!isIsoDate(card.dateISO)) continue;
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
    if (unknownVenue && dateFact && venueFact) {
      const dateKey = factKey(dateFact);
      const dateAnswer = activeCorrection(stub, dateKey);
      const answer = activeCorrection(stub, factKey(venueFact));
      if (dateAnswer?.corrected.value === dateISO && answer?.corrected.value === venue) {
        const dateEntries = new Set(eventEntries(stub, dateKey));
        const history = performanceHistory(stub);
        const lastDate = history.findLastIndex(c => dateEntries.has(c));
        if (lastDate >= 0 && history.indexOf(answer) > lastDate) return;
      }
    }
    return { date: [...dates].sort(), venue: [...venues] };
  }
}

/** Missing calendar dates and incompatible performance answers stay open even after a correction.
 * Other missing required facts and uncertain facts ask until answered. */
export function openQuestions(stub: Stub): Question[] {
  const ev = stub.event;
  const out: Question[] = [];
  const conflict = performanceConflict(stub);
  for (const id of REQUIRED_FACTS) {
    const matches = ev.facts.filter(f => f.id === id);
    const have = id === "date" ? ev.dateISO : ev.venue;
    const needsDate = id === "date" && (!ev.dateISO || !isIsoDate(ev.dateISO));
    if (!matches.length && (!have || needsDate)) out.push(questionFor(undefined, id, ev));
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
      } else if (needsDate || ["missing", "unsure"].includes(factGroup(stub, f))) out.push(questionFor(f, id, ev));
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
    ...(base.id === "date" ? dateSnapshot(stub) : {}),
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
  return appendEntry(withValue(stub, base, value, label, 1, true), entry);
}

function calendarDate(value: string): string | null {
  return isIsoDate(value) ? value : null;
}

function dateSnapshot(stub: Stub) {
  if (stub.event.dateISO != null) {
    const prior = dateStack(stub).at(-1)?.answer;
    return { previousDateISO: stub.event.dateISO, previousDateAnswerId: prior?.corrected.value === stub.event.dateISO ? prior.id : null };
  }
  const cleared = dateStack(stub).findLast(({ answer }) => !isIsoDate(answer.corrected.value));
  return { previousDateISO: null, previousDateClearedBy: cleared?.answer.id ?? null };
}

/** Date rows share one printed date. If an older answer is undone first, the
 * next answer inherits its snapshot so a later undo cannot revive it. */
function dateStack(stub: Stub) {
  const stack: {
    answer: Correction;
    before: string | null;
    previousAnswerId?: string | null;
    clearedBy?: string | null;
    fromRow: boolean;
  }[] = [];
  const history = eventEntries(stub);
  const fork = firstForkPosition(stub);
  for (const c of history) {
    // An unchanged legacy row only supports the date when its position shows
    // that it followed another answer, and no competing peer is ambiguous.
    if (unchangedLegacyAnswer(c)) {
      const position = legacyPosition(c);
      const competing = history.filter(other => other.kind !== "undo" && other !== c && other.corrected.value === c.corrected.value && !unchangedLegacyAnswer(other));
      if (!position || ambiguousConfirmation(c, competing, fork) || !competing.some(other => {
        const previous = legacyPosition(other);
        return previous !== undefined && Number(previous) < Number(position);
      })) continue;
    }
    if (c.kind !== "undo") {
      const snapshot = readDateSnapshot(c);
      const legacy = snapshot.previousDateISO === undefined;
      const prior = stack.at(-1)?.answer;
      // Legacy rows kept only their own original text. A reliably ordered
      // preceding answer records what was printed across all date rows.
      const inferred = legacy && prior && precedesLegacyAnswer(prior, c, fork) ? prior : undefined;
      const before = snapshot.previousDateISO === undefined ? calendarDate(inferred?.corrected.value ?? c.original.value) : snapshot.previousDateISO;
      stack.push({
        answer: c, before,
        previousAnswerId: legacy ? (before !== null ? inferred?.id : undefined) : snapshot.previousDateAnswerId,
        clearedBy: legacy ? (before === null ? inferred?.id : undefined) : snapshot.previousDateClearedBy,
        fromRow: legacy && !inferred,
      });
    } else {
      const i = stack.findIndex(item => item.answer.id === c.undoes);
      if (i < 0) continue;
      const [removed] = stack.splice(i, 1);
      // An unrelated peer edit and undo can sit between linked answers in the audit.
      const next = stack.slice(i).find(item => item.clearedBy === removed.answer.id || item.previousAnswerId === removed.answer.id) ?? stack[i];
      if (!next) continue;
      // A matching date alone does not establish inheritance: older entries
      // need sequential positions, and new snapshots record the prior answer.
      const sequential = precedesLegacyAnswer(removed.answer, next.answer, fork);
      const linked = next.previousAnswerId === removed.answer.id ||
        (next.previousAnswerId === undefined && sequential);
      if (next.before !== calendarDate(removed.answer.corrected.value)) continue;
      if (next.fromRow ? !(unchangedLegacyAnswer(next.answer) && sequential) : next.before !== null && !linked) continue;
      // Missing dates compare equal even on unrelated branches. For older
      // snapshots without a link, keep the conservative legacy fallback.
      if (next.before === null) {
        const fallback = !removed.fromRow && (fork === Infinity || sequential);
        if (next.clearedBy === undefined ? !fallback : next.clearedBy !== removed.answer.id) continue;
      }
      next.previousAnswerId = removed.previousAnswerId;
      next.clearedBy = removed.clearedBy;
      next.before = removed.before;
      next.fromRow = removed.fromRow;
    }
  }
  return stack;
}

function dateBeforeAnswer(stub: Stub, active: Correction): string | null {
  const stack = dateStack(stub);
  const activeIndex = stack.findIndex(item => item.answer === active);
  if (activeIndex < 0) return stub.event.dateISO ?? null;

  const current = stub.event.dateISO ?? null;
  const appliedLater = stack.slice(activeIndex + 1).some(({ answer }) => calendarDate(answer.corrected.value) === current);
  return appliedLater ? current : stack[activeIndex].before;
}

/** Undo the entry currently deciding a fact by adding a new entry that restores the value before it. Nothing is rewritten. */
export function undoCorrection(stub: Stub, factId: string, now = new Date()): Stub {
  const active = activeCorrection(stub, factId);
  const f = resolveFact(stub.event.facts, factId);
  if (!active || !f) return stub;
  // A peer sort may have separated this entry from the answer it replaced.
  const history = eventEntries(stub, factId);
  const still = latestActive(history.filter(c => c !== active));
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
  const restored = appendEntry(stub, entry);
  if (f.id === "date") {
    const result = withValue(restored, f, back.value, back.label, back.confidence, kept);
    const date = dateBeforeAnswer(stub, active);
    if (date === null) delete result.event.dateISO;
    else result.event.dateISO = date;
    return result;
  }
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
  return !!stub.corrections?.some(c => {
    if (factId !== undefined && c.factId !== factId) return false;
    const target = resolveFact(stub.event.facts, c.clientEntityKey ?? c.factId);
    return c.unresolvedIdentity || !target || target.id !== c.factId;
  });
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
    // An applied answer on any row settles the shared printed date.
    if (stub.event.facts.some(f => f.id === "date" && hasDisplayedCorrection(stub, f) && f.value === stub.event.dateISO)) return false;
    return stub.event.facts.some(f => f.id === "date" && !hasDisplayedCorrection(stub, f) && isMissingValue(f));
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
