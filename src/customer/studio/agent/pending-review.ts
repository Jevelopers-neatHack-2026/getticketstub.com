import type { AskField, PendingQuestion } from "./protocol";
import type { Stub } from "../types";

type ReviewScope = Pick<Stub, "id" | "createdAt" | "currentVersionId">;
const storageKey = (id: string) => `ticketstub.agent-review.v1.${id}`;
const prompts: Record<AskField, string> = {
  date: "Which date was it? Give a day, month and year.",
  venue: "Where was it?",
  title: "What should the title say?",
  subtitle: "What should the subtitle say?",
  note: "What should the note say?",
};

// Like the control draft, this is local to the project's browser session. Recover only the
// offline review field, not the transcript, answers, option values, proposals or action status.
export function readPendingReview(scope: ReviewScope): PendingQuestion | undefined {
  try {
    const raw = window.sessionStorage.getItem(storageKey(scope.id));
    if (!raw) return;
    const record = JSON.parse(raw);
    if (record?.createdAt !== scope.createdAt || record.versionId !== scope.currentVersionId) return;
    if (typeof record.field !== "string" || !Object.hasOwn(prompts, record.field)) return;
    const field = record.field as AskField;
    return { field, question: prompts[field] };
  } catch {
    // Storage is optional and its contents are not trusted.
  }
}

export function writePendingReview(scope: ReviewScope, field?: AskField): void {
  try {
    const key = storageKey(scope.id);
    if (field && Object.hasOwn(prompts, field)) {
      window.sessionStorage.setItem(key, JSON.stringify({ createdAt: scope.createdAt, versionId: scope.currentVersionId, field }));
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Continue with in-memory chat when storage is unavailable.
  }
}
