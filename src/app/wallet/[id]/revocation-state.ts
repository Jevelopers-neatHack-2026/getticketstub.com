import type { WalletOverviewReply, WalletPassSummary } from "@/customer/account/api";
import type { HandoffSelection } from "./handoff-state";

type Revocation = { selection: HandoffSelection; pending: boolean; revoked: boolean; note: string | null };
type Action =
  | { type: "overview"; stubId: string; passes: WalletPassSummary[] }
  | { type: "confirmed"; selection: HandoffSelection }
  | { type: "start"; selection: HandoffSelection }
  | { type: "clear"; selection: HandoffSelection }
  | { type: "finish"; selection: HandoffSelection; note: string };

export const initialRevocations: Revocation[] = [];

function matches(a: HandoffSelection, b: HandoffSelection): boolean {
  return a.stubId === b.stubId && a.provider === b.provider;
}

export function revocationReducer(state: Revocation[], action: Action): Revocation[] {
  if (action.type === "overview") {
    // Only a published active pass can supersede a confirmed revocation.
    return state.filter(({ selection, revoked }) =>
      !revoked || selection.stubId !== action.stubId ||
      !action.passes.some((pass) => pass.provider === selection.provider && pass.status === "active")
    );
  }
  const others = state.filter((item) => !matches(item.selection, action.selection));
  if (action.type === "start") {
    return [...others, { selection: action.selection, pending: true, revoked: false, note: null }];
  }
  const current = state.find((item) => matches(item.selection, action.selection));
  if (!current) return state;
  if (action.type === "clear") {
    return current.pending || current.revoked ? [...others, { ...current, note: null }] : others;
  }
  if (action.type === "confirmed") return [...others, { ...current, revoked: true }];
  return [...others, { ...current, pending: false, note: action.note }];
}

export function visibleRevocation(state: Revocation[], selection: HandoffSelection): { pending: boolean; revoked: boolean; note: string | null } {
  const item = state.find((entry) => matches(entry.selection, selection));
  return { pending: item?.pending ?? false, revoked: item?.revoked ?? false, note: item?.note ?? null };
}

export function selectedPassState(state: Revocation[], selection: HandoffSelection, overview: WalletOverviewReply | null) {
  const { pending, revoked, note } = visibleRevocation(state, selection);
  const pass = overview?.passes.find((item) => item.provider === selection.provider);
  const status = revoked ? "revoked" : pass?.status;
  return {
    pass, status, pending, note,
    eligible: Boolean(overview?.signedIn && status !== "revoked" && !pending),
  };
}
