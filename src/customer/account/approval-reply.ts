import { parseSummary, sameComposition, type Composition } from "../studio/approval/printed";
import type { ApprovalInfo } from "./api";

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const timestamp = (value: unknown): value is string => string(value) && Number.isFinite(Date.parse(value));
const validServerTime = (value: unknown): value is number =>
  typeof value === "number" && value > 0 && Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime());
const MAX_CLOCK_SKEW_MS = 60_000;
const statuses = ["active", "revoked", "expired", "stale"];
const purposes = ["print.compose", "artifact.download"];
const compositionFields = ["edition", "material", "finish", "size"];
const driftFields = ["version", "art", "design", "facts", "composition"];

/** Validate what review reads, and recover unreadable old summaries as the server does. */
function readRow(value: unknown, stubId: string, now: number): ApprovalInfo | null {
  if (!object(value) || !object(value.approval)) return null;
  const a = value.approval;
  const binding = a.binding;
  if (!object(binding) || !object(binding.composition)) return null;
  const composition = binding.composition;
  if (typeof a.id !== "string" || !/^apr_[A-Za-z0-9_-]{1,60}(?![\s\S])/.test(a.id) || !string(a.purpose) || !purposes.includes(a.purpose) ||
      !timestamp(a.issuedAt) || !timestamp(a.expiresAt) || !object(a.project) ||
      a.project.kind !== "stub" || a.project.id !== stubId ||
      !string(binding.versionId) || !compositionFields.every((key) => string(composition[key])) ||
      typeof value.status !== "string" || !statuses.includes(value.status) ||
      !(value.revokedAt === null || timestamp(value.revokedAt)) ||
      !(value.drift === null || (object(value.drift) && driftFields.every((key) => typeof (value.drift as Record<string, unknown>)[key] === "boolean"))) ||
      !("summary" in value)) return null;
  const drift = value.drift;
  const issuedAt = Date.parse(a.issuedAt);
  if (value.status === "active" && (value.revokedAt !== null ||
      issuedAt > now + MAX_CLOCK_SKEW_MS || Date.parse(a.expiresAt) <= Math.max(now, issuedAt) ||
      (object(drift) && driftFields.some((key) => drift[key] === true)))) return null;
  const summary = value.summary === null ? null : parseSummary(JSON.stringify(value.summary));
  return { ...value, summary } as unknown as ApprovalInfo;
}

export function readApprovalHistory(value: unknown, stubId: string): ApprovalInfo[] | null {
  if (!object(value) || !Array.isArray(value.approvals)) return null;
  const { serverTimeMs } = value;
  if (!validServerTime(serverTimeMs)) return null;
  const rows = value.approvals.map((item) => readRow(item, stubId, serverTimeMs));
  return rows.every((item) => item !== null) ? rows as ApprovalInfo[] : null;
}

export function readApprovalResult(value: unknown, stubId: string, versionId: string, expectedComposition: Composition): (ApprovalInfo & { created: boolean }) | null {
  if (!object(value) || typeof value.created !== "boolean" || !validServerTime(value.serverTimeMs)) return null;
  const row = readRow(value, stubId, value.serverTimeMs);
  if (!row || row.status !== "active" || row.approval.purpose !== "print.compose" ||
      row.approval.binding.versionId !== versionId ||
      !sameComposition(row.approval.binding.composition, expectedComposition)) return null;
  return { ...row, created: value.created };
}
