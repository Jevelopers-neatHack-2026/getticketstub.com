"use client";
import { useEffect } from "react";
import type { ColumnMap, GuestList, OrganizerDesign } from "@/customer/pages/organizer";
import type { PrintSize } from "@/customer/pages/commerce";
import type { Finish, Material } from "@/customer/studio/types";
import { storageFailure } from "@/customer/flows/events";
import { openSignIn } from "./signin";

/** Signing in leaves the page, so the work in progress waits in the browser for the trip. It is used once. */
const DRAFT_KEY = "ticketstub.organizer.draft.v1";
const DRAFT_MAX_AGE = 30 * 60_000;
interface Draft {
  at: number;
  design: OrganizerDesign;
  list: GuestList | null;
  fileName: string;
  map: ColumnMap;
  material: Material;
  finish: Finish;
  sizePick: PrintSize | null;
  publish: "print" | "claim";
}
export function takeDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    localStorage.removeItem(DRAFT_KEY);
    const d = raw ? (JSON.parse(raw) as Draft) : null;
    return d && Date.now() - d.at < DRAFT_MAX_AGE && d.design ? d : null;
  } catch {
    return null;
  }
}

type CurrentDraft = Omit<Draft, "at">;

// AccountRoot owns the retry button. Only the mounted organizer knows the latest edits.
let currentDraft: CurrentDraft | undefined;

export function useOrganizerSignIn(draft: CurrentDraft) {
  useEffect(() => {
    currentDraft = draft;
    return () => { if (currentDraft === draft) currentDraft = undefined; };
  }, [draft]);
  return () => signInToPublish(draft);
}

export function signInToPublish(draft = currentDraft) {
  if (draft) {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, at: Date.now() }));
    } catch (e) {
      storageFailure("prefs", "write", e);
    }
  }
  openSignIn({
    reason: "claim",
    returnTo: "/organizer",
    title: "Sign in to publish",
    lede: "Guest links live in your account, so you can find them again. We'll email you a link.",
  });
}
