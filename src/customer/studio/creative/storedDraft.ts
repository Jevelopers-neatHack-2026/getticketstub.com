import type { ControlDraft } from "./controls";

export interface StoredDraftState {
  versionId: string;
  draft: ControlDraft;
  baselineJson?: string;
}

export type StoredDraftReadResult =
  | { kind: "empty" }
  | { kind: "valid"; state: StoredDraftState }
  | { kind: "invalid" }
  | { kind: "unavailable" };

type DraftStorageReader = Pick<Storage, "getItem">;
type DraftStorageWriter = Pick<Storage, "setItem" | "removeItem">;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSelectionValue(value: unknown): boolean {
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isDraft(value: unknown): value is ControlDraft {
  if (!isRecord(value) || !isRecord(value.selections) || !isRecord(value.answers)) return false;
  return Object.keys(value).every((key) => key === "selections" || key === "answers") &&
    Object.values(value.selections).every(isSelectionValue) &&
    Object.values(value.answers).every((answer) => typeof answer === "string");
}

function isStoredDraftState(value: unknown): value is StoredDraftState {
  if (!isRecord(value) || typeof value.versionId !== "string" || value.versionId.length === 0 || !isDraft(value.draft)) {
    return false;
  }
  if (value.baselineJson === undefined) return true;
  if (typeof value.baselineJson !== "string") return false;
  try {
    return isDraft(JSON.parse(value.baselineJson) as unknown);
  } catch {
    return false;
  }
}

/** Read a saved draft without trusting its JSON shape or assuming storage is available. */
export function readStoredDraft(storage: DraftStorageReader | null | undefined, key: string): StoredDraftReadResult {
  if (!storage) return { kind: "unavailable" };
  try {
    const raw = storage.getItem(key);
    if (raw === null) return { kind: "empty" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: "invalid" };
    }
    return isStoredDraftState(parsed)
      ? { kind: "valid", state: parsed }
      : { kind: "invalid" };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Persist or remove a draft and report whether storage accepted the operation. */
export function writeStoredDraft(
  storage: DraftStorageWriter | null | undefined,
  key: string,
  state: StoredDraftState | null,
): boolean {
  if (!storage) return false;
  try {
    if (state === null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
