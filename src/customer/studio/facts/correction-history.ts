import type { Correction, Fact, Stub } from "../types";

/** Undo restores the snapshot score to the fact, including unknown scores. */
export function readableConfidence(value: unknown): boolean {
  return value == null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1);
}

/** Legacy references require a uniquely identifiable fact. */
function undoMatch(target: Correction, undo: Correction, facts: Fact[]): "match" | "lost" | "ambiguous" | "invalid" {
  if (target.id !== undo.undoes || target.factId !== undo.factId) return "invalid";
  const targetKey = target.clientEntityKey || undefined;
  const undoKey = undo.clientEntityKey || undefined;
  if (targetKey === undoKey) {
    if (targetKey !== undefined) return "match";
    return facts.filter(fact => fact.id === undo.factId).length === 1 ? "match" : "invalid";
  }
  if (targetKey !== undefined && undoKey !== undefined) return "invalid";
  const key = targetKey ?? undoKey;
  if (!key) return "invalid";
  const keyedFacts = facts.filter((fact) => fact.clientEntityKey === key);
  if (!keyedFacts.length) return "lost";
  if (keyedFacts.length !== 1 || keyedFacts[0].id !== undo.factId) return "invalid";
  const matches = facts.filter((fact) => fact.id === undo.factId);
  if (matches.length === 1 && matches[0].clientEntityKey === key) return "match";
  return matches.length > 1 ? "ambiguous" : "invalid";
}

/** Only a unique outstanding match can be consumed. Null distinguishes duplicates from no match. */
function uniqueUndoTarget(outstanding: Correction[], matches: (c: Correction) => boolean): Correction | null | undefined {
  let match: Correction | undefined;
  for (const target of outstanding) {
    if (!matches(target)) continue;
    if (match) return null;
    match = target;
  }
  return match;
}

/** Replay in history order, retaining validated undos while their identity is unavailable. */
export class CorrectionHistory {
  private readonly outstanding: Correction[] = [];
  private readonly targets: Correction[] = [];
  private readonly pairedTargets = new Set<Correction>();
  private readonly facts: Fact[];

  constructor(facts: Fact[]) {
    this.facts = facts;
  }

  private compatibleTargets(c: Correction): Correction[] {
    return this.targets.filter(target => undoMatch(target, c, this.facts) !== "invalid");
  }

  isOutstanding(c: Correction): boolean {
    return this.outstanding.includes(c);
  }

  targetFor(c: Correction): Correction | null | undefined {
    if (c.kind !== "undo" || !c.undoes || (c.unresolvedIdentity && !c.deferredUndo)) return undefined;
    const matches = (target: Correction) => undoMatch(target, c, this.facts) === "match";
    const match = uniqueUndoTarget(this.outstanding, matches);
    // A deferred undo can leave an exact match outstanding while reserving it.
    if (match === null) {
      return uniqueUndoTarget(this.outstanding, target => !this.pairedTargets.has(target) && matches(target)) ?? null;
    }
    if (match !== undefined) return match;

    const compatible = this.compatibleTargets(c);
    // A deferred link reserves its occurrence without applying the undo. A
    // later use of the ID can be paired in order within the same row.
    if (compatible.length < 2) return compatible[0];
    if (!c.clientEntityKey && compatible.some(target => target.clientEntityKey !== compatible[0].clientEntityKey)) return null;
    return uniqueUndoTarget(compatible, target => !this.pairedTargets.has(target));
  }

  private advance(c: Correction, allowAmbiguous: boolean, expected?: "apply" | "defer"): "apply" | "defer" | "invalid" | "audit" {
    if (c.unresolvedIdentity && !c.deferredUndo) return "audit";
    if (c.kind !== "undo") {
      if (expected === "defer") return "invalid";
      this.targets.push(c);
      this.outstanding.push(c);
      return "apply";
    }
    const target = this.targetFor(c);
    if (!target) return "invalid";
    const match = undoMatch(target, c, this.facts);
    if (match === "invalid" || (match === "ambiguous" && !allowAmbiguous)) return "invalid";
    const index = this.outstanding.indexOf(target);
    const disposition = match === "match" && index >= 0 ? "apply" : "defer";
    if (expected && disposition !== expected) return "invalid";
    this.pairedTargets.add(target);
    if (disposition === "apply") this.outstanding.splice(index, 1);
    return disposition;
  }

  /** Incoming histories must already be in replay order with the correct markers. */
  accept(c: Correction): boolean {
    return this.advance(c, c.deferredUndo === true, c.deferredUndo ? "defer" : "apply") !== "invalid";
  }

  /** Only stored recovery or a verified peer link can upgrade an unmarked ambiguous undo. */
  reconcile(c: Correction, allowAmbiguous: boolean): Correction | undefined {
    switch (this.advance(c, allowAmbiguous || c.deferredUndo === true)) {
      case "apply": return replayCandidate(c);
      case "defer": return deferUndo(c);
      case "audit": return c;
      case "invalid": return undefined;
    }
  }

  recover(c: Correction): Correction {
    // A keyless pair cannot retain a verified identity when its source ID
    // is missing or duplicated. Never reactivate it after the facts change.
    if (c.kind === "undo" && c.undoes && !c.clientEntityKey &&
      this.facts.filter(fact => fact.id === c.factId).length !== 1 &&
      this.targets.some(target => !target.clientEntityKey && target.id === c.undoes && target.factId === c.factId)) {
      return { ...replayCandidate(c), unresolvedIdentity: true };
    }
    const entry = this.reconcile(c, true);
    if (entry) return entry;
    if (!c.undoes) return c;

    // An old merge could record another undo after every occurrence on its
    // row had already been undone. Preserve the audit entry and its snapshots.
    const compatible = this.compatibleTargets(c);
    if (compatible.length && compatible.every(target => !this.isOutstanding(target) && undoMatch(target, c, this.facts) === "match")) {
      return { ...replayCandidate(c), unresolvedIdentity: true };
    }
    return c;
  }
}

function deferUndo(c: Correction): Correction {
  return c.deferredUndo && c.unresolvedIdentity ? c : { ...c, unresolvedIdentity: true, deferredUndo: true };
}

/** Only reconciliation can set aside a replayable undo. Original audit entries stay inert. */
function replayCandidate(c: Correction): Correction {
  if (c.kind !== "undo" || c.deferredUndo !== true || c.unresolvedIdentity !== true) return c;
  const candidate = { ...c };
  delete candidate.unresolvedIdentity;
  delete candidate.deferredUndo;
  return candidate;
}

/** Compare the JSON representation, independent of object key order at every depth. */
function sameCorrection(a: Correction, b: Correction): boolean {
  const canonical = (value: Correction) => JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  });
  return canonical(a) === canonical(b);
}

/** Combine immutable histories, retaining entries that cannot apply as audit records. */
export function mergeCorrections(winner: Stub, loser: Stub): Correction[] | undefined {
  const facts = winner.event?.facts ?? [];
  const primary = repairStoredUndos(winner.corrections, facts);
  if (!loser.corrections?.length) return primary;

  const peerFacts = loser.event?.facts ?? [];
  const peer = repairStoredUndos(loser.corrections, peerFacts) ?? [];
  const retained = new Map<string, Correction[]>();
  for (const c of primary ?? []) {
    const occurrences = retained.get(c.id) ?? [];
    occurrences.push(c);
    retained.set(c.id, occurrences);
  }
  const extra = peer.filter(c => !retained.has(c.id));
  if (!extra.length) return primary;

  // Pair equal occurrences in source order. A discarded ID collision has no
  // retained counterpart, so its undo must never consume a different target.
  const shared = new Map<Correction, Correction>();
  for (const c of peer) {
    const occurrences = retained.get(c.id);
    if (!occurrences) continue;
    const index = occurrences.findIndex(candidate => sameCorrection(candidate, c));
    if (index >= 0) shared.set(c, occurrences.splice(index, 1)[0]);
  }

  // Resolve each undo before interleaving. Both histories can contain the
  // second undo of an occurrence that has already been consumed on replay.
  const targets = new Map<Correction, Correction>();
  const times = new Map<Correction, string>();
  const recordSource = (entries: Correction[], sourceFacts: Fact[], links?: Map<Correction, Correction>) => {
    const source = new CorrectionHistory(sourceFacts);
    let previous = "";
    for (const c of entries) {
      const target = source.targetFor(c);
      const valid = source.accept(c);
      const counterpart = links?.get(c);
      // A shared entry also carries the winner's clock into the peer's suffix.
      const time = counterpart ? times.get(counterpart) ?? c.at : c.at;
      if (time > previous) previous = time;
      if (counterpart) continue;
      if (valid && target) targets.set(c, links?.get(target) ?? target);
      times.set(c, previous);
    }
  };
  recordSource(primary ?? [], facts);
  recordSource(peer, peerFacts, shared);
  const history = [...(primary ?? []), ...extra];
  history.sort((a, b) => {
    const left = times.get(a) ?? a.at, right = times.get(b) ?? b.at;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const replay = new CorrectionHistory(facts);
  return history.map((c) => {
    const sourceTarget = targets.get(c);
    const winningTarget = sourceTarget && replay.targetFor(c);
    // A discarded peer target must never consume a different retained correction.
    if (sourceTarget && winningTarget && sourceTarget !== winningTarget) {
      return { ...replayCandidate(c), unresolvedIdentity: true };
    }
    const entry = replay.reconcile(c, !!winningTarget);
    if (entry) return entry;
    // Keep a verified link with no retained counterpart audit-only. Leave
    // references that were already invalid for server validation.
    if (sourceTarget) return { ...replayCandidate(c), unresolvedIdentity: true };
    return c;
  });
}

/** Older peer merges sorted by device time, sometimes placing undos before their targets. */
export function orderStoredUndos(history: Correction[], facts: Fact[], ignoreClock = false): Correction[] {
  const targets = history.filter(c => !c.unresolvedIdentity && (c.kind === "correct" || c.kind === "confirm"));

  const ordered: Correction[] = [];
  const deferred = new Map<Correction, Correction[]>();
  for (const c of history) {
    const canOrder = (target: Correction) => undoMatch(target, c, facts) !== "invalid" ||
      (!target.clientEntityKey && !c.clientEntityKey && target.id === c.undoes && target.factId === c.factId);
    const target = c.kind === "undo" && (!c.unresolvedIdentity || c.deferredUndo) && c.undoes
      ? uniqueUndoTarget(targets, canOrder)
      : undefined;
    if (target && (ignoreClock || c.at <= target.at) && !ordered.includes(target)) {
      const pending = deferred.get(target) ?? [];
      pending.push(c);
      deferred.set(target, pending);
      continue;
    }
    ordered.push(c, ...(deferred.get(c) ?? []));
  }
  return ordered;
}

export function repairStoredUndos(history: Correction[] | undefined, facts: Fact[]): Correction[] | undefined {
  if (!Array.isArray(history) || !history.length || history.some((c) => !c || typeof c !== "object")) return history;
  const normalized = history.map((c) => {
    if (c.clientEntityKey !== "") return c;
    const copy = { ...c };
    delete copy.clientEntityKey;
    return copy;
  });
  const ordered = orderStoredUndos(normalized, facts);
  const replay = new CorrectionHistory(facts);
  const result = ordered.map((c): Correction => {
    const recovered = replay.recover(c);
    if (recovered !== c || c.kind !== "undo" || !c.undoes || c.unresolvedIdentity || c.deferredUndo) return recovered;
    // Old merges deduplicated corrections by ID, potentially discarding this
    // undo's target while keeping an unrelated fact's correction with that ID.
    // Do not attach the undo to that correction, or hide same-fact bad links.
    const targets = ordered.filter(target => target.id === c.undoes && (target.kind === "correct" || target.kind === "confirm"));
    if (targets.length && targets.every(target => target.factId !== c.factId)) {
      return { ...c, unresolvedIdentity: true };
    }
    return c;
  });
  return result.every((c, i) => c === history[i]) ? history : result;
}
