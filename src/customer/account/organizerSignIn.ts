"use client";
import { useEffect } from "react";
import type { ColumnMap, GuestList, OrganizerDesign } from "@/customer/pages/organizer";
import type { PrintSize } from "@/customer/pages/commerce";
import type { Finish, Material } from "@/customer/studio/types";
import { storageFailure } from "@/customer/flows/events";
import { openSignIn } from "./signin";

/** Signing in leaves the page, so the work in progress waits in the browser for the trip. It is used once. */
const DRAFT_KEY = "ticketstub.organizer.draft.v2.";
const DRAFT_PARAM = "publishDraft";
const DRAFT_MAX_AGE = 30 * 60_000;
let activeDraftId: string | null = null;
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
    if (!activeDraftId) return;
    const key = DRAFT_KEY + activeDraftId;
    const raw = localStorage.getItem(key);
    if (raw && JSON.parse(raw)?.design?.setId === setId) localStorage.removeItem(key);
    activeDraftId = null;
  } catch (e) {
    storageFailure("prefs", "write", e);
  }
}

export function takeDraft(): Draft | null {
  try {
    const url = new URL(window.location.href);
    const id = url.searchParams.get(DRAFT_PARAM);
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return null;
    url.searchParams.delete(DRAFT_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    const key = DRAFT_KEY + id;
    const raw = localStorage.getItem(key);
    localStorage.removeItem(key);
    activeDraftId = id;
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
  let returnTo = "/organizer";
  if (draft && canResumePublish(draft)) {
    try {
      const id = crypto.randomUUID();
      localStorage.setItem(DRAFT_KEY + id, JSON.stringify({ ...draft, at: Date.now() }));
      activeDraftId = id;
      returnTo += `?${DRAFT_PARAM}=${id}`;
    } catch (e) {
      storageFailure("prefs", "write", e);
    }
  }
  openSignIn({
    reason: "claim",
    returnTo,
    title: "Sign in to publish",
    lede: "Guest links live in your account, so you can find them again. We'll email you a link.",
  });
}
