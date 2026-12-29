import type { WalletHandoffReply } from "@/customer/account/api";

export type HandoffSelection = { stubId: string; provider: "apple" | "google" };
type HandoffState = {
  selection: HandoffSelection | null;
  request: number;
  reply: WalletHandoffReply | null;
  error: string | null;
  pending: boolean;
};
type Action =
  | { type: "start"; selection: HandoffSelection; request: number }
  | { type: "success"; request: number; reply: WalletHandoffReply }
  | { type: "failure"; request: number; error: string }
  | { type: "invalidate"; request: number };

export const initialHandoff: HandoffState = { selection: null, request: 0, reply: null, error: null, pending: false };

export function handoffReducer(state: HandoffState, action: Action): HandoffState {
  if (action.type === "invalidate") return { ...initialHandoff, request: action.request };
  if (action.type === "start") return { selection: action.selection, request: action.request, reply: null, error: null, pending: true };
  if (action.request !== state.request || !state.pending) return state;
  if (action.type === "success") return { ...state, reply: action.reply, error: null, pending: false };
  return { ...state, reply: null, error: action.error, pending: false };
}

export function visibleHandoff(state: HandoffState, selection: HandoffSelection, eligible: boolean): HandoffState {
  if (!eligible || state.selection?.stubId !== selection.stubId || state.selection.provider !== selection.provider) return initialHandoff;
  return state;
}
