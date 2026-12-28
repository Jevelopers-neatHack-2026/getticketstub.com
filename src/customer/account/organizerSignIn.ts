"use client";
import { useEffect, useRef } from "react";
import type { ColumnMap, GuestList, OrganizerDesign } from "@/customer/pages/organizer";
import type { PrintSize } from "@/customer/pages/commerce";
import type { Finish, Material } from "@/customer/studio/types";
import { storageFailure } from "@/customer/flows/events";
import type { Account } from "./api";
import { closeSignIn, openSignIn, useSignInRequest } from "./signin";
import { refreshAccount } from "./useAccount";

/** Signing in leaves the page, so the work in progress waits in the browser for the trip. It is used once. */
const DRAFT_KEY = "ticketstub.organizer.draft.v2.";
const DRAFT_PARAM = "publishDraft";
const DRAFT_MAX_AGE = 30 * 60_000;
const MAX_DRAFTS = 8;
// Only this tab's requests may be superseded or cancelled, even for the same set.
const activeKeys = new Map<string, string>();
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

function readDraft(key: string): Draft | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw) as Draft;
    const age = Date.now() - draft.at;
    return Number.isFinite(draft.at) && age >= 0 && age < DRAFT_MAX_AGE && draft.design && canResumePublish(draft)
      ? draft : null;
  } catch {
    return null;
  }
}

function pruneDrafts(): number {
  localStorage.removeItem("ticketstub.organizer.draft.v1");
  const keys = new Set<string>();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(DRAFT_KEY)) keys.add(key);
  }
  for (const key of keys) {
    if (!readDraft(key)) {
      localStorage.removeItem(key);
      keys.delete(key);
    }
  }
  for (const [setId, key] of activeKeys) {
    if (!keys.has(key)) activeKeys.delete(setId);
  }
  return keys.size;
}

function retireDraft(setId: string) {
  const key = activeKeys.get(setId);
  if (!key) return;
  localStorage.removeItem(key);
  activeKeys.delete(setId);
}

export function discardPublishDraft(setId: string) {
  try {
    retireDraft(setId);
  } catch (e) {
    storageFailure("prefs", "write", e);
  }
}

export function takeDraft(): Draft | null {
  try {
    pruneDrafts();
    const url = new URL(window.location.href);
    const id = url.searchParams.get(DRAFT_PARAM);
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return null;
    url.searchParams.delete(DRAFT_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    const key = DRAFT_KEY + id;
    const draft = readDraft(key);
    localStorage.removeItem(key);
    if (draft && activeKeys.get(draft.design.setId) === key) activeKeys.delete(draft.design.setId);
    return draft;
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

// Only this tab has the unsaved list. Keep watching if the sheet is dismissed to check email.
export function useUnsavedPublishReturn(active: boolean, account: Account | null) {
  const request = useSignInRequest();
  const waiting = useRef<{ previous: Account | null } | null>(null);
  useEffect(() => {
    if (!active || (request && !(request.unsavedPublish && request.sent))) {
      waiting.current = null;
      return;
    }
    if (request) waiting.current ??= { previous: account };
    if (!waiting.current) return;
    // A failed publish can leave a stale account cached until the server answers again.
    if (account && account !== waiting.current.previous) {
      waiting.current = null;
      if (request) closeSignIn();
      return;
    }
    const checkAccount = () => { if (!document.hidden) void refreshAccount(); };
    window.addEventListener("focus", checkAccount);
    document.addEventListener("visibilitychange", checkAccount);
    return () => {
      window.removeEventListener("focus", checkAccount);
      document.removeEventListener("visibilitychange", checkAccount);
    };
  }, [active, request, account]);
}

export function signInToPublish(draft = currentDraft) {
  let returnTo = "/organizer";
  let saveFailed = false;
  if (draft && canResumePublish(draft)) {
    try {
      retireDraft(draft.design.setId);
      if (pruneDrafts() < MAX_DRAFTS) {
        const id = crypto.randomUUID();
        const key = DRAFT_KEY + id;
        localStorage.setItem(key, JSON.stringify({ ...draft, at: Date.now() }));
        activeKeys.set(draft.design.setId, key);
        returnTo += `?${DRAFT_PARAM}=${id}`;
      } else {
        saveFailed = true;
      }
    } catch (e) {
      saveFailed = true;
      storageFailure("prefs", "write", e);
    }
  }
  openSignIn({
    reason: "claim",
    returnTo,
    title: "Sign in to publish",
    unsavedPublish: saveFailed,
    lede: saveFailed
      ? "We couldn't save this draft. Keep this tab open and return here after signing in to publish."
      : "Guest links live in your account, so you can find them again. We'll email you a link.",
  });
}
