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

type CurrentDraft = Omit<Draft, "at">;

// Only a guest-link request can start sign-in. Older retries also stored ordinary forms.
function canResumePublish({ publish, list, map }: CurrentDraft): boolean {
  if (publish !== "claim" || !Array.isArray(list?.rows) || !Number.isInteger(map?.name) || map.name < 0) return false;
  return list.rows.every(Array.isArray) && list.rows.some(row => {
    const name = row[map.name];
    return typeof name === "string" && name.trim().length > 0;
  });
}

// Another tab may have saved a different organizer's work since we restored ours.
export function discardPublishDraft(setId: string) {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw && JSON.parse(raw)?.design?.setId === setId) localStorage.removeItem(DRAFT_KEY);
  } catch (e) {
    storageFailure("prefs", "write", e);
  }
}

export function takeDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    localStorage.removeItem(DRAFT_KEY);
    const d = raw ? (JSON.parse(raw) as Draft) : null;
    return d && Date.now() - d.at < DRAFT_MAX_AGE && d.design && canResumePublish(d) ? d : null;
  } catch {
    return null;
  }
}

// AccountRoot owns the retry button. Only the mounted organizer knows the latest edits.
let currentDraft: CurrentDraft | undefined;

export function useOrganizerSignIn(draft: CurrentDraft, pendingPublish: boolean) {
  useEffect(() => {
    if (!pendingPublish) return;
    currentDraft = draft;
    return () => { if (currentDraft === draft) currentDraft = undefined; };
  }, [draft, pendingPublish]);
  return () => signInToPublish(draft);
}

export function signInToPublish(draft = currentDraft) {
  if (draft && canResumePublish(draft)) {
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
