"use client";
// Who asked for the sign-in sheet and why. Screens call openSignIn(); AccountRoot renders the one sheet.
import { useSyncExternalStore } from "react";
import type { LinkReason } from "./api";
import type { UnsavedPublishSubmission } from "./organizerSignIn";
import { flow } from "@/customer/flows/events";

export interface SignInRequest {
  reason: LinkReason;
  /** Unique to each opening, including replacements with the same destination. */
  instance?: number;
  /** Where the emailed link lands. Defaults to the wall. Must be a relative path. */
  returnTo?: string;
  email?: string;
  /** Replace the sheet's title and lede when the default copy for `reason` doesn't fit the place. */
  title?: string;
  lede?: string;
  /** Set when the sheet stands in front of a step that can go on without an account: shows "Continue as guest", which closes the sheet and runs this. */
  onGuest?: () => void;
  /** Only the original organizer tab has this draft and can publish it after sign-in. */
  unsavedPublish?: boolean;
  /** Bind the open organizer tab to the requested address before sending the link. */
  onPublishEmail?: (email: string, submission: UnsavedPublishSubmission | null) => void;
  /** Set once the link is sent: the sheet then shows where it went. */
  sent?: { email: string; devLink?: string; priorSession?: string | null };
}

let current: SignInRequest | null = null;
let nextInstance = 0;
const listeners = new Set<() => void>();

export function openSignIn(req: SignInRequest) {
  // a choice to start signing in, never a sign-in: that is only known when the emailed link comes back
  if (!current) flow("signin_choice", { choice: "sign_in", reason: req.reason });
  current = { ...req, instance: ++nextInstance };
  listeners.forEach((l) => l());
}
/** Change the open request in place (the sheet stays open). */
export function updateSignIn(patch: Partial<SignInRequest>, expectedInstance?: number): boolean {
  if (!current || (expectedInstance !== undefined && current.instance !== expectedInstance)) return false;
  current = { ...current, ...patch };
  listeners.forEach((l) => l());
  return true;
}
export function closeSignIn() {
  current = null;
  listeners.forEach((l) => l());
}
export const getSignInRequest = () => current;

// Paying after signing in: the link lands back on the pay step (?resume=pay), or another tab of this browser notices the session.
const RESUME_PARAM = "resume";
export function isPaySignIn(request: SignInRequest): boolean {
  if (request.onGuest) return true;
  if (request.reason !== "checkout" || !request.returnTo) return false;
  return new URL(request.returnTo, window.location.href).searchParams.get(RESUME_PARAM) === "pay";
}

let resumed = false;
const resumeListeners = new Set<() => void>();

/** The page the person was paying on, marked so it can say "tap Pay to finish" when the link brings them back. Relative, same origin. */
export function payReturnTo(): string {
  const u = new URL(window.location.href);
  u.searchParams.set(RESUME_PARAM, "pay");
  return `${u.pathname}${u.search}`;
}
/** This tab learned (not from the address) that the person signed in while paying. */
export function markPayResumed() {
  if (resumed) return;
  resumed = true;
  resumeListeners.forEach((l) => l());
}
export function usePayResumed(): boolean {
  return useSyncExternalStore(
    (cb) => {
      resumeListeners.add(cb);
      return () => resumeListeners.delete(cb);
    },
    () => resumed || new URLSearchParams(window.location.search).get(RESUME_PARAM) === "pay",
    () => false,
  );
}

export function useSignInRequest(): SignInRequest | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => null,
  );
}

const DISMISS_KEY = "ticketstub.savePrompt.dismissed";
/** "Not now" on the first-pin prompt lasts for the session. */
export function savePromptDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}
export function dismissSavePrompt(): void {
  flow("signin_choice", { choice: "skip", reason: "save" });
  try {
    sessionStorage.setItem(DISMISS_KEY, "1");
  } catch {
    /* storage unavailable: it asks again next time */
  }
}
