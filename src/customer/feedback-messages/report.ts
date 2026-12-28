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

// Keep these browser fields aligned with EVENT_SPEC and the raw reference handling in /api/events.
type FieldKind = "ref" | "code" | "count" | "flag" | readonly string[];
const CLIENT_FIELDS: Record<ClientEventType, Record<string, FieldKind>> = {
  version_selected: { version: "ref", versions: "count" },
  fact_corrected: { fact: "ref", versions: "count" },
  research_reviewed: { facts: "count", kept: "count", corrected: "count", durationMs: "count" },
  art_regenerated: { via: ["sheet", "agent", "photo", "retry"], fallback: "flag", versions: "count", durationMs: "count" },
  art_applied: { version: "ref", via: ["manual", "auto", "photo", "fallback"], versions: "count", durationMs: "count" },
  approval_invalidated: { purpose: ["print.compose", "artifact.download"], approval: "ref", stale: "flag", expired: "flag" },
  artifact_downloaded: { side: ["front", "back", "story"], context: ["editor", "lamp", "memory"], method: ["download", "share", "tab", "failed"], code: "code", durationMs: "count" },
};

function projectFields(type: ClientEventType, raw: ClientEventFields): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!Object.hasOwn(CLIENT_FIELDS, type) || typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [key, kind] of Object.entries(CLIENT_FIELDS[type])) {
    if (!Object.hasOwn(raw, key)) continue;
    const value: unknown = (raw as Record<string, unknown>)[key];
    if (typeof kind !== "string") {
      if (typeof value === "string" && kind.includes(value)) out[key] = value;
    } else if (kind === "ref") {
      // The route accepts raw IDs in this form and hashes them before recording.
      if (typeof value === "string" && /^[\w.:-]{1,128}$/.test(value)) out[key] = value;
    } else if (kind === "code") {
      if (typeof value === "string" && /^[a-z][a-z0-9_]{0,47}$/.test(value) && !/[A-Za-z0-9_-]{24,}/.test(value)) out[key] = value;
    } else if (kind === "count") {
      if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1_000_000_000) out[key] = value;
    } else if (kind === "flag" && typeof value === "boolean") {
      out[key] = value;
    }
  }
  return out;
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
        fields: projectFields(type, fields),
        ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* reporting is best effort */
  }
}
