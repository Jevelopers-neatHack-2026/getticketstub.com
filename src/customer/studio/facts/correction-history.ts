import type { Correction, Fact } from "../types";

/** Undo restores the snapshot score to the fact, including unknown scores. */
export function readableConfidence(value: unknown): boolean {
  return value == null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1);
}

/** Advance the history by one entry. An undo must consume an earlier, still outstanding target. */
export function acceptCorrection(outstanding: Correction[], c: Correction, facts: Fact[]): boolean {
  // Unresolved records are audit-only and cannot add or consume correction authority.
  if (c.unresolvedIdentity) return true;
  if (c.kind !== "undo") {
    outstanding.push(c);
    return true;
  }
  const index = outstanding.findIndex((target) => {
    if (target.id !== c.undoes || target.factId !== c.factId) return false;
    if (target.clientEntityKey === c.clientEntityKey) return true;
    // A legacy source ID and a local key identify the same fact only when
    // the source ID is unambiguous and the key belongs to that fact.
    if (target.clientEntityKey && c.clientEntityKey) return false;
    const matches = facts.filter((fact) => fact.id === c.factId);
    return matches.length === 1 && matches[0].clientEntityKey === (target.clientEntityKey ?? c.clientEntityKey);
  });
  if (index < 0) return false;
  outstanding.splice(index, 1);
  return true;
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
export function mergeCorrections(primary: Correction[] | undefined, secondary: Correction[] | undefined, facts: Fact[]): Correction[] | undefined {
  if (!primary?.length && !secondary?.length) return primary;
  const originalPrimary = primary;
  primary = repairStoredUndos(primary, facts);
  secondary = repairStoredUndos(secondary, facts);
  const seen = new Set((primary ?? []).map((c) => c.id));
  const extra = (secondary ?? []).filter((c) => !seen.has(c.id));
  const history = [...(primary ?? []), ...extra];
  if (primary?.length && extra.length) {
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
  const outstanding: Correction[] = [];
  let changed = primary !== originalPrimary || extra.length > 0 || !primary?.length;
  const result = history.map((c) => {
    const candidate = replayCandidate(c);
    const entry = acceptCorrection(outstanding, candidate, facts) ? candidate : deferUndo(c);
    if (entry !== c) changed = true;
    return entry;
  });
  return changed ? result : primary;
}

/** Older peer merges sorted by device time and copied losing histories across local fact keys. */
export function repairStoredUndos(history: Correction[] | undefined, facts: Fact[]): Correction[] | undefined {
  if (!Array.isArray(history) || !history.length || history.some((c) => !c || typeof c !== "object")) return history;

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
    if (target && target.factId === c.factId) {
      // A mixed legacy/keyed pair may refer to a key that no longer exists on this peer.
      const key = c.clientEntityKey ?? target.clientEntityKey;
      if (key && (!c.clientEntityKey || !target.clientEntityKey) &&
          !facts.some((f) => f.clientEntityKey === key)) {
        ordered.push(deferUndo(c));
        continue;
      }
      if (c.at <= target.at && !ordered.includes(target) && acceptCorrection([target], replayCandidate(c), facts)) {
        const pending = deferred.get(target) ?? [];
        pending.push(c);
        deferred.set(target, pending);
        continue;
      }
    }
    ordered.push(c, ...(deferred.get(c) ?? []));
  }

  // Only a previously applicable target can explain a redundant concurrent undo.
  const outstanding: Correction[] = [];
  const seen: Correction[] = [];
  const result = ordered.map((c) => {
    if (!c.unresolvedIdentity && c.kind !== "undo") seen.push(c);
    const candidate = replayCandidate(c);
    if (acceptCorrection(outstanding, candidate, facts)) return candidate;
    if (candidate !== c) return c;
    if (seen.some((target) => acceptCorrection([target], c, facts))) {
      return deferUndo(c);
    }
    return c;
  });
  return result.every((c, i) => c === history[i]) ? history : result;
}
