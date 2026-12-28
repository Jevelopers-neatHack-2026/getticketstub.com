// Product peer-edit merge policy (GT-02): converges concurrent edits across tabs and devices without
// dropping immutable version history, correction audit entries, or local device photos.
// Different incarnations of the same stub ID (explicit recreate/restore after deletion) never merge history.
import type { Correction, DesignVersion, Stub } from "./types";
import { acceptCorrection } from "./facts/correction-history";
import { reconcileVersions } from "./generation/reconcile";
import { retainArt } from "./versions/retention";

export interface MergePeerStubOptions {
  /** Monotonic incarnation of `mine` (when known). */
  mineIncarnation?: number;
  /** Monotonic incarnation of `peer` (when known). */
  peerIncarnation?: number;
  /** Tie-breaker when `updatedAt` timestamps are equal (defaults to true -> keep `mine`). */
  preferMineOnTie?: boolean;
  /** Preserve `mine.photos` when merging a server copy whose local-only photos were stripped. */
  keepMinePhotos?: boolean;
}

function mergeCorrections(primary: Correction[] | undefined, secondary: Correction[] | undefined, facts: Stub["event"]["facts"]): Correction[] | undefined {
  if (!secondary?.length) return primary;
  if (!primary?.length) return secondary;
  const seen = new Set(primary.map((c) => c.id));
  const extra = secondary.filter((c) => !seen.has(c.id));
  if (extra.length === 0) return primary;
  const history = [...primary, ...extra];
  // A peer clock can lag behind the target's timestamp. Sort those undos just after their target.
  const times = new Map(history.filter((c) => c.kind !== "undo").map((c) => [c.id, c.at]));
  function sortTime(c: Correction) {
    const target = c.kind === "undo" && c.undoes ? times.get(c.undoes) : undefined;
    return target && target > c.at ? target : c.at;
  }
  history.sort((a, b) => {
    const left = sortTime(a);
    const right = sortTime(b);
    if (left !== right) return left < right ? -1 : 1;
    return Number(a.kind === "undo") - Number(b.kind === "undo");
  });

  // Independent devices can both undo the same entry. Keep every ID, but consume the target once.
  const outstanding: Correction[] = [];
  return history.map((c) => acceptCorrection(outstanding, c, facts) ? c : { ...c, unresolvedIdentity: true });
}

function mergeVersions(winner: Stub, loser: Stub): DesignVersion[] | null {
  const rec = reconcileVersions(winner.versions, loser.versions);
  if (rec.status === "replaced") return null;
  if (rec.status === "ok") {
    return rec.peerOnly.length > 0 ? rec.versions : winner.versions;
  }
  // Conflict or unverifiable shared version ID: preserve winner's copy of any shared ID,
  // and still keep genuinely new peer-only immutable versions from loser.
  const winnerIds = new Set(winner.versions.map((v) => v.id));
  const peerOnly = loser.versions.filter((v) => !winnerIds.has(v.id));
  return peerOnly.length > 0 ? [...winner.versions, ...peerOnly] : winner.versions;
}

export function mergePeerStub(mine: Stub, peer: Stub, opts?: MergePeerStubOptions): Stub {
  if (opts?.mineIncarnation !== undefined && opts?.peerIncarnation !== undefined && opts.mineIncarnation !== opts.peerIncarnation) {
    return opts.mineIncarnation > opts.peerIncarnation ? mine : peer;
  }

  const mineAt = mine.updatedAt ?? 0;
  const peerAt = peer.updatedAt ?? 0;
  const preferMine = opts?.preferMineOnTie !== false;
  const mineWins = mineAt > peerAt || (mineAt === peerAt && preferMine);
  const winner = mineWins ? mine : peer;
  const loser = mineWins ? peer : mine;

  const versions = mergeVersions(winner, loser);
  if (versions === null) {
    // Disjoint version histories without incarnation metadata represent distinct projects sharing an ID.
    return winner;
  }

  const withVersions = versions === winner.versions ? winner : { ...winner, versions };
  let merged = retainArt(withVersions, loser);

  const corrections = mergeCorrections(merged.corrections, loser.corrections, merged.event?.facts ?? []);
  if (corrections !== merged.corrections) {
    merged = { ...merged, corrections };
  }

  if (opts?.keepMinePhotos && !mineWins && mine.photos?.length) {
    merged = { ...merged, photos: mine.photos };
  }

  return merged;
}
