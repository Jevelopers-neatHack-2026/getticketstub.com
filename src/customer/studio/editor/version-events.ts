import type { Stub } from "../types";
import { currentVersion } from "../types";
import { historyArt, sameArt } from "../versions/versions";
import type { reportEvent } from "@/customer/feedback-messages/report";

/** Report the selected version or newly applied artwork for a synced project. */
export function reportVersionChange(prev: Stub, next: Stub, visitId: string, revision: number, report: typeof reportEvent, intent?: "selection"): void {
  if (next.currentVersionId === prev.currentVersionId) return;
  const before = currentVersion(prev);
  const after = currentVersion(next);
  const carriedStyle = before.edition !== after.edition && before.art === after.art;
  if (intent !== "selection" && next.versions.length > prev.versions.length && !carriedStyle && !sameArt(historyArt(prev, before), historyArt(next, after))) {
    const via = after.art.vibe === "photo" ? "photo" : "manual";
    report("art_applied", { version: next.currentVersionId, via, versions: next.versions.length }, next.id, {
      idempotencyKey: `aa:${next.id}:${next.currentVersionId}`,
    });
  } else {
    report("version_selected", { version: next.currentVersionId, versions: next.versions.length }, next.id, {
      idempotencyKey: `vs:${next.id}:${next.currentVersionId}:${visitId}:${revision}`,
    });
  }
}
