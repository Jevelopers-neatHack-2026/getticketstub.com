// Shared by the start section and /new: what a typed value means, and how a researched event becomes
// a stub on the wall without ever making a second copy of the same night.
import { DEMO_EVENTS, demoStubId, newStub, type DemoKey } from "@/customer/studio/fixtures";
import { getStub, loadWall, upsertStub } from "@/customer/studio/store";
import type { EventData, Stub } from "@/customer/studio/types";
import {
  BATCH_LINK_LIMIT,
  URL_REFUSAL_REASONS,
  normalizeIntakeUrlKey,
  parseIntakeUrlClient,
  type IntakeRejection,
} from "./intake-url-parse";

export { BATCH_LINK_LIMIT, URL_REFUSAL_REASONS };

export type PrintInput = { url?: string; query?: string; event?: EventData };

export const DEMO_TAGS: { key: DemoKey; label: string }[] = [
  { key: "neathack", label: "neatHack 2026" },
  { key: "pale", label: "The Pale Hours" },
  { key: "harbour", label: "Harbour FC" },
];

export function isDemoKey(key: string | null | undefined): key is DemoKey {
  return !!key && Object.prototype.hasOwnProperty.call(DEMO_EVENTS, key);
}

export function looksLikeLink(text: string): boolean {
  return /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(text);
}

/** A pasted link researches the page; anything else searches for the show. */
export function inputFromText(text: string): PrintInput {
  const v = text.trim();
  if (looksLikeLink(v)) return { url: /^https?:\/\//i.test(v) ? v : `https://${v}` };
  return { query: v };
}

export function inputFromDemo(key: DemoKey): PrintInput {
  return { event: structuredClone(DEMO_EVENTS[key]) };
}

const norm = (s?: string) => (s ?? "").trim().toLowerCase();
const sameNight = (a: EventData, b: EventData) => norm(a.title) === norm(b.title) && norm(a.dateISO) === norm(b.dateISO) && norm(a.venue) === norm(b.venue);

/** The stub already on the wall for this event, if any. Read-only. */
export function existingStub(event?: EventData, id?: string): Stub | undefined {
  if (id) {
    const byId = getStub(id);
    if (byId) return byId;
  }
  return event ? loadWall().find((s) => sameNight(s.event, event)) : undefined;
}

/** What keeping a finished stub did: the id to open, whether it was a new stub, and whether it reached storage. */
export interface Kept {
  id: string;
  created: boolean;
  /** False when storage refused the write: the stub was not saved on this device. */
  stored: boolean;
}

/** Put the finished stub on the wall (or reopen the one that is there). */
export function keepStubResult(event: EventData, id: string): Kept {
  const found = existingStub(event, id);
  if (found) return { id: found.id, created: false, stored: true };
  return { id, created: true, stored: upsertStub(newStub(event, id)) };
}

/** Put the finished stub on the wall (or reopen the one that is there). Returns the id to open. */
export function keepStub(event: EventData, id: string): string {
  return keepStubResult(event, id).id;
}

/** Where a print's input came from, in the analytics catalog's words. */
export function inputSource(input: PrintInput, picked = false): "link" | "query" | "demo" | "picked" | "manual" {
  if (input.event?.facts.some((f) => f.provenance === "customer")) return "manual";
  if (input.event) return picked ? "picked" : "demo";
  return input.url ? "link" : "query";
}

export { demoStubId };

// ---------- Multi-link batch intake & shared batch state model ----------

export type BatchRowStatus = "valid" | "invalid" | "queued" | "researching" | "done" | "reopened" | "failed";

export interface BatchRow {
  id: string;
  lineNumber: number;
  originalText: string;
  normalizedUrl?: string;
  dedupeKey?: string;
  status: BatchRowStatus;
  rejection?: IntakeRejection;
  errorMessage?: string;
  errorCode?: string;
  stubId?: string;
  stubTitle?: string;
  existingOnWall?: boolean;
  /** Set while inline editing matches another row in the batch before collapsing on commit. */
  duplicateOfLine?: number;
}

export interface BatchSummary {
  rows: BatchRow[];
  lineCount: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  existingCount: number;
  overLimit: boolean;
  limit: number;
}

export interface PasteLine {
  lineNumber: number;
  text: string;
}

/**
 * Splits pasted text on newlines (\n and \r\n), trims each line, and ignores blank lines.
 * Space- or comma-separated tokens on a single line are intentionally NOT split so URLs with
 * commas in paths/queries stay intact and invalid phrases with spaces remain one row with their line number.
 */
export function splitPasteLines(text: string): PasteLine[] {
  const rawLines = text.split(/\r?\n/);
  const lines: PasteLine[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (trimmed) lines.push({ lineNumber: i + 1, text: trimmed });
  }
  return lines;
}

/** True when pasted or submitted text contains 2 or more non-empty lines and must enter batch mode. */
export function isMultiLinePaste(text: string): boolean {
  return splitPasteLines(text).length >= 2;
}

/** Finds an existing wall stub whose sourceUrl normalizes to the same canonical link. Read-only. */
export function existingStubForUrl(urlOrKey: string, wall: Stub[] = loadWall()): Stub | undefined {
  const target = parseIntakeUrlClient(urlOrKey);
  const targetKey = target.ok ? normalizeIntakeUrlKey(target.url) : urlOrKey;
  return wall.find((stub) => {
    const sourceUrl = stub.event.sourceUrl;
    if (!sourceUrl) return false;
    const parsed = parseIntakeUrlClient(sourceUrl);
    return parsed.ok ? normalizeIntakeUrlKey(parsed.url) === targetKey : sourceUrl === targetKey;
  });
}

function summarizeBatchRows(rows: BatchRow[], lineCount: number, duplicateCount: number): BatchSummary {
  let validCount = 0;
  let invalidCount = 0;
  let existingCount = 0;
  for (const row of rows) {
    if (row.status === "invalid") invalidCount++;
    else if (row.status === "valid") {
      if (!row.duplicateOfLine) {
        validCount++;
        if (row.existingOnWall) existingCount++;
      }
    }
  }
  return {
    rows,
    lineCount,
    validCount,
    invalidCount,
    duplicateCount,
    existingCount,
    overLimit: rows.length > BATCH_LINK_LIMIT,
    limit: BATCH_LINK_LIMIT,
  };
}

/** Recalculate all derived counts after changing row statuses. */
export function withBatchRows(summary: BatchSummary, rows: BatchRow[]): BatchSummary {
  return summarizeBatchRows(rows, summary.lineCount, summary.duplicateCount);
}

/**
 * Parses a multi-line paste into validated, deduplicated rows without silently truncating.
 * Duplicates within the paste collapse to the first occurrence.
 */
export function parseBatchPaste(
  text: string,
  findExisting: (dedupeKey: string) => Stub | undefined = (key) => existingStubForUrl(key),
): BatchSummary {
  const lines = splitPasteLines(text);
  const seen = new Set<string>();
  const rows: BatchRow[] = [];
  let duplicateCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const { lineNumber, text: originalText } = lines[i];
    const check = parseIntakeUrlClient(originalText);
    const id = `batch-${lineNumber}-${i}`;
    if (!check.ok) {
      rows.push({
        id,
        lineNumber,
        originalText,
        status: "invalid",
        rejection: check.reason,
        errorMessage: URL_REFUSAL_REASONS[check.reason],
      });
      continue;
    }
    const dedupeKey = normalizeIntakeUrlKey(check.url);
    if (seen.has(dedupeKey)) {
      duplicateCount++;
      continue;
    }
    seen.add(dedupeKey);
    const existing = findExisting(dedupeKey);
    rows.push({
      id,
      lineNumber,
      originalText,
      normalizedUrl: check.url.href,
      dedupeKey,
      status: "valid",
      existingOnWall: !!existing,
      stubId: existing?.id,
      stubTitle: existing?.event.title,
    });
  }

  return summarizeBatchRows(rows, lines.length, duplicateCount);
}

/** Updates one row's text inline while keeping valid rows in place; collapses duplicates when committed. */
export function updateBatchRowText(
  summary: BatchSummary,
  rowId: string,
  nextText: string,
  opts: { commitDuplicates?: boolean; findExisting?: (dedupeKey: string) => Stub | undefined } = {},
): BatchSummary {
  const findExisting = opts.findExisting ?? ((key: string) => existingStubForUrl(key));
  const updated = summary.rows.map((row): BatchRow => {
    if (row.id !== rowId) return row;
    const trimmed = nextText.trim();
    const check = parseIntakeUrlClient(trimmed);
    if (!check.ok) {
      return {
        ...row,
        originalText: nextText,
        normalizedUrl: undefined,
        dedupeKey: undefined,
        status: "invalid",
        rejection: check.reason,
        errorMessage: URL_REFUSAL_REASONS[check.reason],
        existingOnWall: false,
        stubId: undefined,
        stubTitle: undefined,
        duplicateOfLine: undefined,
      };
    }
    const dedupeKey = normalizeIntakeUrlKey(check.url);
    const conflict = summary.rows.find((other) => other.id !== rowId && other.dedupeKey === dedupeKey);
    const existing = findExisting(dedupeKey);
    return {
      ...row,
      originalText: nextText,
      normalizedUrl: check.url.href,
      dedupeKey,
      status: "valid",
      rejection: undefined,
      errorMessage: undefined,
      existingOnWall: !!existing,
      stubId: existing?.id,
      stubTitle: existing?.event.title,
      duplicateOfLine: conflict?.lineNumber,
    };
  });

  if (!opts.commitDuplicates) {
    return summarizeBatchRows(updated, summary.lineCount, summary.duplicateCount);
  }

  // Keep rows with outcomes or retry targets over pending edits, regardless of line order.
  const preferred = new Map<string, BatchRow>();
  const hasOutcome = (row: BatchRow) => row.status !== "valid" && row.status !== "invalid";
  for (const row of updated) {
    if (row.status === "invalid" || !row.dedupeKey) continue;
    const previous = preferred.get(row.dedupeKey);
    if (!previous || (!hasOutcome(previous) && hasOutcome(row))) preferred.set(row.dedupeKey, row);
  }
  let addedDupes = 0;
  const collapsed = updated.flatMap((row) => {
    if (row.status !== "invalid" && row.dedupeKey && preferred.get(row.dedupeKey) !== row) {
      addedDupes++;
      return [];
    }
    return [{ ...row, duplicateOfLine: undefined }];
  });
  return summarizeBatchRows(collapsed, summary.lineCount, summary.duplicateCount + addedDupes);
}

/** Removes one row and clears duplicate references to it. */
export function removeBatchRow(summary: BatchSummary, rowId: string): BatchSummary {
  const removed = summary.rows.find((row) => row.id === rowId);
  const nextRows = summary.rows.filter((row) => row.id !== rowId).map((row) =>
    removed && row.duplicateOfLine === removed.lineNumber ? { ...row, duplicateOfLine: undefined } : row,
  );
  return summarizeBatchRows(nextRows, summary.lineCount, summary.duplicateCount);
}
