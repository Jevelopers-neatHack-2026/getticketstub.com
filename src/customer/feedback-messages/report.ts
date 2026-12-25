"use client";
// Tells the server about client-observable product transitions (version selection, fact correction, research review,
// art apply/regenerate, approval invalidation, artifact download). Fire and forget: it never throws and never blocks
// the editor. Only ids, codes, counts, flags and timings are sent; the server hashes ids and drops anything outside
// the event taxonomy (src/server/events.ts).

export type ClientEventType =
  | "version_selected"
  | "fact_corrected"
  | "research_reviewed"
  | "art_regenerated"
  | "art_applied"
  | "approval_invalidated"
  | "artifact_downloaded";

export interface ClientEventFields {
  version?: string;
  fact?: string;
  approval?: string;
  versions?: number;
  facts?: number;
  kept?: number;
  corrected?: number;
  via?: "sheet" | "agent" | "photo" | "retry" | "manual" | "auto" | "fallback";
  fallback?: boolean;
  purpose?: "print.compose" | "artifact.download";
  stale?: boolean;
  expired?: boolean;
  side?: "front" | "back" | "story";
  context?: "editor" | "lamp" | "memory";
  method?: "download" | "share" | "tab" | "failed";
  code?: string;
  durationMs?: number;
}

export function reportEvent(
  type: ClientEventType,
  fields: ClientEventFields,
  stubId?: string,
  opts?: { idempotencyKey?: string },
): void {
  try {
    void fetch("/api/events", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type,
        project: stubId,
        fields,
        ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* reporting is best effort */
  }
}
