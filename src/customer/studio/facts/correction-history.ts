import type { Correction, Fact, Stub } from "../types";

/** Undo restores the snapshot score to the fact, including unknown scores. */
export function readableConfidence(value: unknown): boolean {
  return value == null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1);
}

/** Only a mixed legacy/keyed pair can lose its link when another peer's facts win. */
function undoMatch(target: Correction, undo: Correction, facts: Fact[]): "match" | "lost" | "invalid" {
  if (target.id !== undo.undoes || target.factId !== undo.factId) return "invalid";
  if (target.clientEntityKey === undo.clientEntityKey) return "match";
  if (target.clientEntityKey !== undefined && undo.clientEntityKey !== undefined) return "invalid";
  const key = target.clientEntityKey ?? undo.clientEntityKey;
  if (!key) return "invalid";
  if (!facts.some((fact) => fact.clientEntityKey === key)) return "lost";
  const matches = facts.filter((fact) => fact.id === undo.factId);
  return matches.length === 1 && matches[0].clientEntityKey === key ? "match" : "invalid";
}

/** Replay in history order. Only a missing key or a prior effective undo justifies deferral. */
export class CorrectionHistory {
  private readonly outstanding: Correction[] = [];
  private readonly targets = new Map<string, Correction | null>();
  private readonly facts: Fact[];

  constructor(facts: Fact[]) {
    this.facts = facts;
  }

  private advance(c: Correction): "apply" | "defer" | "invalid" | "audit" {
    if (c.unresolvedIdentity && !c.deferredUndo) return "audit";
    if (c.kind !== "undo") {
      this.targets.set(c.id, this.targets.has(c.id) ? null : c);
      this.outstanding.push(c);
      return "apply";
    }
    const index = this.outstanding.findIndex((target) => undoMatch(target, c, this.facts) === "match");
    if (index >= 0) {
      this.outstanding.splice(index, 1);
      return "apply";
    }
    const target = c.undoes && this.targets.get(c.undoes);
    return target && undoMatch(target, c, this.facts) !== "invalid" ? "defer" : "invalid";
  }

  /** Incoming histories must already be in replay order with the correct markers. */
  accept(c: Correction): boolean {
    const disposition = this.advance(c);
    return disposition === "audit" || disposition === (c.deferredUndo ? "defer" : "apply");
  }

  /** Reclassify peer undos after a key change without reviving audit entries. */
  reconcile(c: Correction): Correction | undefined {
    switch (this.advance(c)) {
      case "apply": return replayCandidate(c);
      case "defer": return deferUndo(c);
      case "audit": return c;
      case "invalid": return undefined;
    }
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

/** Combine immutable histories, retaining entries that cannot apply as audit records. */
export function mergeCorrections(winner: Stub, loser: Stub): Correction[] | undefined {
  const facts = winner.event?.facts ?? [];
  const primary = repairStoredUndos(winner.corrections, facts);
  if (!loser.corrections?.length) return primary;

  // Check the peer's references in their original context, including targets that
  // will be discarded because the winner already has an entry with the same ID.
  const peerFacts = loser.event?.facts ?? [];
  const peer = new CorrectionHistory(peerFacts);
  const validPeerUndos = new Set<Correction>();
  const seen = new Set((primary ?? []).map((c) => c.id));
  const extra: Correction[] = [];
  for (const c of orderStoredUndos(loser.corrections, peerFacts)) {
    const valid = peer.accept(c);
    if (seen.has(c.id)) continue;
    if (valid && c.kind === "undo") validPeerUndos.add(c);
    extra.push(c);
  }
  if (!extra.length) return primary;
  const history = [...(primary ?? []), ...extra];
  if (primary?.length) {
    const times = new Map(history.filter((c) => c.kind !== "undo").map((c) => [c.id, c.at]));
    const sortTime = (c: Correction) => {
      const target = c.kind === "undo" && c.undoes ? times.get(c.undoes) : undefined;
      return target && target > c.at ? target : c.at;
    };
    history.sort((a, b) => {
      const left = sortTime(a), right = sortTime(b);
      return left !== right ? (left < right ? -1 : 1) : Number(a.kind === "undo") - Number(b.kind === "undo");
    });
  }
  const replay = new CorrectionHistory(facts);
  return history.map((c) => {
    const entry = replay.reconcile(c);
    if (entry) return entry;
    // A collision or newly ambiguous legacy ID can break a valid peer link.
    // Leave references that were already invalid for server validation.
    if (validPeerUndos.has(c)) {
      return { ...replayCandidate(c), unresolvedIdentity: true };
    }
    return c;
  });
}

/** Older peer merges sorted by device time, sometimes placing undos before their targets. */
function orderStoredUndos(history: Correction[], facts: Fact[]): Correction[] {
  const targets = new Map<string, Correction | null>();
  for (const c of history) {
    if (!c.unresolvedIdentity && (c.kind === "correct" || c.kind === "confirm")) {
      targets.set(c.id, targets.has(c.id) ? null : c);
    }
  }

  const ordered: Correction[] = [];
  const deferred = new Map<Correction, Correction[]>();
  for (const c of history) {
    const target = c.kind === "undo" && (!c.unresolvedIdentity || c.deferredUndo) && c.undoes ? targets.get(c.undoes) : undefined;
    if (target && c.at <= target.at && !ordered.includes(target) && undoMatch(target, c, facts) !== "invalid") {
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
  const ordered = orderStoredUndos(history, facts);
  const replay = new CorrectionHistory(facts);
  // Preserve invalid stored references for server validation.
  const result = ordered.map((c) => replay.reconcile(c) ?? c);
  return result.every((c, i) => c === history[i]) ? history : result;
}
