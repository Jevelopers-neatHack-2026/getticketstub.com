import type { HandoffSelection } from "./handoff-state";

type Revocation = { selection: HandoffSelection; pending: boolean; note: string | null };
type Action =
  | { type: "start" | "clear"; selection: HandoffSelection }
  | { type: "finish"; selection: HandoffSelection; note: string };

export const initialRevocations: Revocation[] = [];

function matches(a: HandoffSelection, b: HandoffSelection): boolean {
  return a.stubId === b.stubId && a.provider === b.provider;
}

export function revocationReducer(state: Revocation[], action: Action): Revocation[] {
  const others = state.filter((item) => !matches(item.selection, action.selection));
  if (action.type === "clear") {
    const current = state.find((item) => matches(item.selection, action.selection));
    return current?.pending ? [...others, { ...current, note: null }] : others;
  }
  return [...others, {
    selection: action.selection,
    pending: action.type === "start",
    note: action.type === "finish" ? action.note : null,
  }];
}

export function visibleRevocation(state: Revocation[], selection: HandoffSelection): { pending: boolean; note: string | null } {
  const item = state.find((entry) => matches(entry.selection, selection));
  return { pending: item?.pending ?? false, note: item?.note ?? null };
}
