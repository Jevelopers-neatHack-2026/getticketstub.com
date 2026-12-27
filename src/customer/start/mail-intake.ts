// Shared client batch, deduplication, and review state machine for mock-adapter mailbox intake (#60).
// Reuses #141's URL canonicalization and wall-stub deduplication helpers from ./make and ./intake-url-parse.
import { isIsoDate } from "@/customer/studio/facts/corrections";
import type { Edition, EventData, Fact, Material, Stub } from "@/customer/studio/types";
import { newStub } from "@/customer/studio/fixtures";
import { upsertStub } from "@/customer/studio/store";
import { normalizeIntakeUrlKey, parseIntakeUrlClient } from "./intake-url-parse";
import { BATCH_LINK_LIMIT, existingStubForUrl } from "./make";

export type MailRange = "30d" | "90d" | "1y" | "all";
export type MailSourceType = "link" | "pdf" | "image" | "text";

export type MailCandidateStatus =
  | "ready"
  | "needs_review"
  | "unsupported"
  | "queued"
  | "processing"
  | "completed"
  | "reopened"
  | "failed"
  | "cancelled";

export interface RawMailCandidate {
  id: string;
  sourceRef: string;
  sourceType: MailSourceType;
  providerMessageLabel: string;
  title: string;
  dateISO?: string;
  venue?: string;
  city?: string;
  seat?: string;
  eventUrl?: string;
  attachmentName?: string;
  confidence: number;
  needsReview: boolean;
  uncertaintyReason?: string;
  unsupported?: boolean;
  unsupportedReason?: string;
}

export interface MailCandidate extends RawMailCandidate {
  dedupeKey: string;
  status: MailCandidateStatus;
  selected: boolean;
  existingStubId?: string;
  existingStubTitle?: string;
  stubId?: string;
  errorMessage?: string;
  errorCode?: string;
  editedByUser?: boolean;
}

export interface MailReviewBatch {
  rows: MailCandidate[];
  duplicateCount: number;
  existingCount: number;
  limit: number;
  overLimit: boolean;
}

export interface MailBatchPreferences {
  edition: Edition;
  material: Material;
}

const norm = (s?: string) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

export function candidateDedupeKey(c: Pick<RawMailCandidate, "eventUrl" | "title" | "dateISO" | "venue" | "seat" | "unsupported" | "id">): string {
  if (c.unsupported) return `unsupported:${c.id}`;
  if (c.eventUrl) {
    const parsed = parseIntakeUrlClient(c.eventUrl);
    if (parsed.ok) {
      return `url:${normalizeIntakeUrlKey(parsed.url)}|${norm(c.seat)}`;
    }
  }
  return `evt:${norm(c.title)}|${c.dateISO ?? ""}|${norm(c.venue)}|${norm(c.seat)}`;
}

export function candidateToEventData(c: Pick<RawMailCandidate, "title" | "dateISO" | "venue" | "city" | "seat" | "eventUrl" | "confidence"> & { editedByUser?: boolean }): EventData {
  const provenance = c.editedByUser ? "customer" : "simulated";
  const source = c.editedByUser ? "your ticket" : "mailbox scan (demo)";
  const confidence = c.editedByUser ? 1 : c.confidence;
  const facts: Fact[] = [];
  if (c.dateISO && isIsoDate(c.dateISO)) {
    facts.push({ id: "date", label: "Date", value: c.dateISO, source, confidence, provenance, kept: true });
  }
  if (c.venue?.trim()) {
    facts.push({ id: "venue", label: "Venue", value: c.venue.trim(), source, confidence, provenance, kept: true });
  }
  if (c.seat?.trim()) {
    facts.push({ id: "seat", label: "Seat", value: c.seat.trim(), source, confidence, provenance, kept: true });
  }
  return {
    type: "concert",
    title: c.title.trim() || "Untitled event",
    ...(c.venue?.trim() ? { venue: c.venue.trim() } : {}),
    ...(c.city?.trim() ? { city: c.city.trim() } : {}),
    ...(c.dateISO && isIsoDate(c.dateISO) ? { dateISO: c.dateISO } : {}),
    ...(c.seat?.trim() ? { seat: c.seat.trim() } : {}),
    ...(c.eventUrl ? { sourceUrl: c.eventUrl } : {}),
    facts,
  };
}

function summarize(rows: MailCandidate[], duplicateCount: number): MailReviewBatch {
  const existingCount = rows.filter((r) => !!r.existingStubId).length;
  const selectableOrActive = rows.filter((r) => r.status !== "unsupported").length;
  return {
    rows,
    duplicateCount,
    existingCount,
    limit: BATCH_LINK_LIMIT,
    overLimit: selectableOrActive > BATCH_LINK_LIMIT,
  };
}

function findWallMatch(c: RawMailCandidate, wall: Stub[]): Stub | undefined {
  if (c.unsupported) return undefined;
  const candidateEvent = candidateToEventData(c);
  const matches = wall.filter((stub) => {
    const byUrl = c.eventUrl && existingStubForUrl(c.eventUrl, [stub]);
    const byNight = candidateEvent.title && candidateEvent.dateISO && candidateEvent.venue &&
      norm(stub.event.title) === norm(candidateEvent.title) &&
      stub.event.dateISO === candidateEvent.dateISO && norm(stub.event.venue) === norm(candidateEvent.venue);
    return byUrl || byNight;
  });
  const seat = norm(c.seat);
  if (seat) {
    const exact = matches.find((stub) => norm(stub.event.seat) === seat);
    if (exact) return exact;
  }
  // A seatless match is safe only when there is one possible event match.
  if (matches.length === 1 && (!seat || !norm(matches[0].event.seat))) return matches[0];
  return undefined;
}

/**
 * Builds or appends a deduplicated review batch from scanned mailbox candidates.
 * Multiple distinct tickets in one email stay separate; repeated confirmations collapse;
 * previously imported stubs on the user's wall are marked to reopen rather than duplicate.
 */
export function buildMailReviewBatch(
  incoming: RawMailCandidate[],
  existingWall: Stub[],
  previous?: MailReviewBatch | null,
): MailReviewBatch {
  const rows: MailCandidate[] = previous ? [...previous.rows] : [];
  let duplicateCount = previous ? previous.duplicateCount : 0;
  const seen = new Set(rows.map((r) => r.dedupeKey));
  const seenIds = new Set(rows.map((r) => r.id));

  for (const raw of incoming) {
    if (seenIds.has(raw.id)) continue;
    seenIds.add(raw.id);

    const dedupeKey = candidateDedupeKey(raw);
    if (!raw.unsupported && seen.has(dedupeKey)) {
      duplicateCount++;
      continue;
    }
    seen.add(dedupeKey);

    const match = findWallMatch(raw, existingWall);
    const status: MailCandidateStatus = raw.unsupported
      ? "unsupported"
      : raw.needsReview || !raw.title.trim() || !raw.dateISO || !isIsoDate(raw.dateISO) || !raw.venue?.trim()
        ? "needs_review"
        : "ready";

    rows.push({
      ...raw,
      dedupeKey,
      status,
      selected: status === "ready",
      ...(match ? { existingStubId: match.id, existingStubTitle: match.event.title } : {}),
    });
  }

  return summarize(rows, duplicateCount);
}

export function toggleMailCandidate(batch: MailReviewBatch, id: string): MailReviewBatch {
  return summarize(
    batch.rows.map((row) =>
      row.id === id && row.status === "ready" ? { ...row, selected: !row.selected } : row,
    ),
    batch.duplicateCount,
  );
}

export function setAllMailSelection(batch: MailReviewBatch, selected: boolean): MailReviewBatch {
  return summarize(
    batch.rows.map((row) => (row.status === "ready" ? { ...row, selected } : row)),
    batch.duplicateCount,
  );
}

export function updateMailCandidate(
  batch: MailReviewBatch,
  id: string,
  patch: { title?: string; dateISO?: string; venue?: string; seat?: string },
): MailReviewBatch {
  const rows = batch.rows.map((row): MailCandidate => {
    if (row.id !== id || row.unsupported) return row;
    const title = (patch.title ?? row.title).trim();
    const dateISO = (patch.dateISO ?? row.dateISO ?? "").trim() || undefined;
    const venue = (patch.venue ?? row.venue ?? "").trim() || undefined;
    const seat = (patch.seat ?? row.seat ?? "").trim() || undefined;

    let uncertaintyReason: string | undefined;
    if (!title) uncertaintyReason = "Enter the event title to include this ticket.";
    else if (!dateISO || !isIsoDate(dateISO)) uncertaintyReason = "Enter a valid calendar date (YYYY-MM-DD).";
    else if (!venue) uncertaintyReason = "Enter the venue name to include this ticket.";

    const valid = !uncertaintyReason;
    const nextStatus: MailCandidateStatus = valid ? "ready" : "needs_review";
    const updated: MailCandidate = {
      ...row,
      title,
      dateISO,
      venue,
      seat,
      editedByUser: true,
      needsReview: !valid,
      uncertaintyReason,
      status: nextStatus,
      selected: valid ? true : false,
      ...((norm(title) !== norm(row.title) || dateISO !== row.dateISO || norm(venue) !== norm(row.venue) || norm(seat) !== norm(row.seat))
        ? { existingStubId: undefined, existingStubTitle: undefined }
        : {}),
    };
    return { ...updated, dedupeKey: candidateDedupeKey(updated) };
  });
  return summarize(rows, batch.duplicateCount);
}

export function markBatchQueued(batch: MailReviewBatch, targetIds: string[]): MailReviewBatch {
  const set = new Set(targetIds);
  return summarize(
    batch.rows.map((row) =>
      set.has(row.id) ? { ...row, status: "queued", errorMessage: undefined, errorCode: undefined } : row,
    ),
    batch.duplicateCount,
  );
}

export function patchBatchRow(batch: MailReviewBatch, id: string, patch: Partial<MailCandidate>): MailReviewBatch {
  return summarize(
    batch.rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    batch.duplicateCount,
  );
}

export function cancelQueuedRows(batch: MailReviewBatch): MailReviewBatch {
  return summarize(
    batch.rows.map((row) => (row.status === "queued" ? { ...row, status: "cancelled" } : row)),
    batch.duplicateCount,
  );
}

export function retryableRowIds(batch: MailReviewBatch): string[] {
  return batch.rows.filter((r) => r.status === "failed" || r.status === "cancelled").map((r) => r.id);
}

/**
 * Resolves the EventData for one mail candidate.
 * User-corrected rows skip remote research so manual edits are never overwritten;
 * unedited link rows merge researched metadata while preserving extracted seat details.
 */
export async function resolveMailCandidateEvent(
  row: Pick<MailCandidate, "title" | "dateISO" | "venue" | "city" | "seat" | "eventUrl" | "sourceType" | "confidence" | "editedByUser">,
  researchFn: (input: { url: string }) => Promise<EventData>,
): Promise<EventData> {
  const fallback = candidateToEventData(row);
  if (row.editedByUser || !row.eventUrl || row.sourceType !== "link") {
    return fallback;
  }
  try {
    const researched = await researchFn({ url: row.eventUrl });
    const seat = researched.seat?.trim() ? researched.seat : row.seat?.trim();
    if (!seat) return researched;
    const hasSeatFact = researched.facts.some((f) => f.id === "seat");
    const facts = hasSeatFact
      ? researched.facts
      : [
          ...researched.facts,
          { id: "seat", label: "Seat", value: seat, source: "mailbox scan (demo)", confidence: row.confidence, provenance: "simulated" as const, kept: true },
        ];
    return { ...researched, seat, facts };
  } catch {
    return fallback;
  }
}

/** Persist one batch stub with the user's shared batch design preferences without duplicating existing wall stubs. */
export function saveMailCandidateStub(
  event: EventData,
  id: string,
  prefs: MailBatchPreferences,
  existingWallMatch?: Stub,
): { id: string; created: boolean; stored: boolean } {
  if (existingWallMatch) {
    return { id: existingWallMatch.id, created: false, stored: true };
  }
  const base = newStub(event, id);
  const styled: Stub = {
    ...base,
    material: prefs.material,
    versions: base.versions.map((v, i) => (i === 0 ? { ...v, edition: prefs.edition } : v)),
  };
  return { id, created: true, stored: upsertStub(styled) };
}
