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
