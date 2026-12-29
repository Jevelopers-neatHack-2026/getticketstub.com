import type { Correction, Stub } from "../types";

export const correctionReplayFields = ["dateCorrectionIds", "auditOnlyDateIds", "peerOnlyNonDateIds", "performanceCorrectionIds"] as const;

export function readCorrectionIds(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(id => typeof id === "string" && id.length > 0) ? value : undefined;
}

export function readPreviousDate(value: unknown): string | null | undefined {
  // Old snapshots can contain invalid date text that still needs review after Undo.
  return typeof value === "string" || value === null ? value : undefined;
}

function readAnswerLink(value: unknown): string | null | undefined {
  if (value === undefined || (typeof value === "string" && value.length > 0)) return value;
  return null;
}

const dateSnapshotFields = ["previousDateISO", "previousDateAnswerId", "previousDateClearedBy"] as const;

export function readDateSnapshot(entry: Correction): Pick<Correction, (typeof dateSnapshotFields)[number]> {
  return {
    previousDateISO: readPreviousDate(entry.previousDateISO),
    previousDateAnswerId: readAnswerLink(entry.previousDateAnswerId),
    previousDateClearedBy: readAnswerLink(entry.previousDateClearedBy),
  };
}

export function readableDateSnapshot(entry: Correction, snapshot = readDateSnapshot(entry)): boolean {
  return dateSnapshotFields.every(field => entry[field] === snapshot[field]);
}

/** Older saves bypassed these checks. Send a valid copy without editing the local audit. */
export function withReadableCorrectionMetadata(stub: Stub): Stub {
  const clean = { ...stub };
  for (const field of correctionReplayFields) {
    if (!readCorrectionIds(clean[field])) delete clean[field];
  }
  if (Array.isArray(stub.corrections)) {
    clean.corrections = stub.corrections.map(entry => {
      if (!entry) return entry;
      const snapshot = readDateSnapshot(entry);
      return readableDateSnapshot(entry, snapshot) ? entry : { ...entry, ...snapshot };
    });
  }
  return clean;
}
