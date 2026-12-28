import type { Correction, Fact } from "../types";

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

/** Combine immutable histories, retaining entries that cannot apply as audit records. */
export function mergeCorrections(primary: Correction[] | undefined, secondary: Correction[] | undefined, facts: Fact[]): Correction[] | undefined {
  if (!primary?.length && !secondary?.length) return primary;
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
  let changed = extra.length > 0 || !primary?.length;
  const result = history.map((c) => {
    if (acceptCorrection(outstanding, c, facts)) return c;
    changed = true;
    return { ...c, unresolvedIdentity: true as const };
  });
  return changed ? result : primary;
}

/** Upgrade persisted concurrent undos only; unrelated invalid histories remain subject to validation. */
export function repairConcurrentUndos(history: Correction[] | undefined, facts: Fact[]): Correction[] | undefined {
  if (!Array.isArray(history) || !history.length || history.some((c) => !c || typeof c !== "object")) return history;
  const outstanding: Correction[] = [];
  const consumed: Correction[] = [];
  let changed = false;
  const result = history.map((c) => {
    const before = [...outstanding];
    if (acceptCorrection(outstanding, c, facts)) {
      if (c.kind === "undo" && !c.unresolvedIdentity) {
        const target = before.find((entry) => !outstanding.includes(entry));
        if (target) consumed.push(target);
      }
      return c;
    }
    if (c.kind === "undo" && consumed.some((target) => acceptCorrection([target], c, facts))) {
      changed = true;
      return { ...c, unresolvedIdentity: true as const };
    }
    return c;
  });
  return changed ? result : history;
}
