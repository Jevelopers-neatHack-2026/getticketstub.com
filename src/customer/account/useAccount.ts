"use client";
// The signed-in account, read once from /api/auth/me and shared by every screen that asks.
import { useCallback, useSyncExternalStore } from "react";
import { api, type Account } from "./api";
import { useSavingOff } from "./saving";
import { flow } from "@/customer/flows/events";

/** "loading" until the first answer, so screens never flash a signed-out prompt at a signed-in person. */
export type AccountState = { status: "loading" } | { status: "out" } | { status: "in"; account: Account };

let state: AccountState = { status: "loading" };
let inflight: Promise<boolean> | null = null;
let generation = 0;
let refreshFailures = 0;
let pendingSignOuts = 0;
let started = false;
const listeners = new Set<() => void>();

function set(next: AccountState) {
  state = next;
  listeners.forEach((l) => l());
}

/** Return true only for a current server reply. Network failures keep the cached account. */
export function refreshAccount(): Promise<boolean> {
  if (pendingSignOuts > 0) {
    refreshFailures++;
    return Promise.resolve(false);
  }
  if (inflight) return inflight;
  const readGeneration = generation;
  const request = api
    .me()
    .then((account) => {
      if (inflight === request) set(account ? { status: "in", account } : { status: "out" });
      return true;
    })
    .catch(() => {
      if (inflight === request && state.status === "loading") set({ status: "out" });
      return false;
    })
    .finally(() => {
      if (inflight === request) inflight = null;
    })
    .then((confirmed) => {
      const current = confirmed && generation === readGeneration;
      if (!current) refreshFailures++;
      return current;
    });
  inflight = request;
  return request;
}

export async function signOut(): Promise<void> {
  // Block reads until every sign-out finishes, including when one fails offline.
  pendingSignOuts++;
  generation++;
  inflight = null;
  try {
    await api.signOut();
    flow("sign_out", { result: "done" });
  } catch {
    /* offline: the cookie stays, but this device forgets for now */
    flow("sign_out", { result: "offline" });
  } finally {
    generation++;
    inflight = null;
    try {
      set({ status: "out" });
    } finally {
      pendingSignOuts--;
    }
  }
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (!started) {
    started = true;
    void refreshAccount();
  }
  return () => listeners.delete(cb);
}

const LOADING: AccountState = { status: "loading" };

export function useAccount() {
  const s = useSyncExternalStore(subscribe, () => state, () => LOADING);
  const refresh = useCallback(() => refreshAccount(), []);
  const savingOff = useSavingOff();
  return { status: s.status, savingOff, account: s.status === "in" ? s.account : null, refresh, signOut };
}

export const getAccountState = () => state;
export const pendingAccountRefresh = () => inflight;
export const accountRefreshFailures = () => refreshFailures;
