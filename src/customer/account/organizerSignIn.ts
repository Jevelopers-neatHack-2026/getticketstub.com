"use client";
import { useEffect, useState } from "react";
import type { ColumnMap, GuestList, OrganizerDesign } from "@/customer/pages/organizer";
import type { PrintSize } from "@/customer/pages/commerce";
import { MATERIALS, type Finish, type Material } from "@/customer/studio/types";
import { storageFailure } from "@/customer/flows/events";
import type { Account } from "./api";
import { closeSignIn, openSignIn, useSignInRequest, type SignInRequest } from "./signin";
import { refreshAccount } from "./useAccount";

/** Signing in leaves the page, so the work in progress waits in the browser for the trip. It is used once. */
const LEGACY_KEY = "ticketstub.organizer.draft.v1";
const DRAFT_KEY = "ticketstub.organizer.draft.v2.";
const DRAFT_PARAM = "publishDraft";
const TAB_DRAFT = "ticketstub.organizer.tabDraft";
const DRAFT_MAX_AGE = 30 * 60_000;
const MAX_DRAFTS = 8;
// Only this tab's requests may be superseded or cancelled, even for the same set.
const activeKeys = new Map<string, string>();
function tabDraftKey(): string | null {
  try { return sessionStorage.getItem(TAB_DRAFT); } catch { return null; }
}

function clearTabDraft() {
  try { sessionStorage.removeItem(TAB_DRAFT); } catch { /* Storage may be unavailable. */ }
}

export interface Draft {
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
    if (!Number.isFinite(draft.at) || age < 0 || age >= DRAFT_MAX_AGE) return null;
    // The preview reads these fields immediately, even before the organizer edits anything.
    if (!draft.design?.locks || !Array.isArray(draft.design.allowed) || !Array.isArray(draft.list?.headers)) return null;
    if (!MATERIALS.some(m => m.id === draft.material)) return null;
    return canResumePublish(draft) ? draft : null;
  } catch {
    return null;
  }
}

function pruneDrafts(): number {
  const keys = new Set<string>();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key === LEGACY_KEY || key?.startsWith(DRAFT_KEY)) keys.add(key);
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
  let key = activeKeys.get(setId);
  const tabKey = tabDraftKey();
  if (!key && tabKey && readDraft(tabKey)?.design.setId === setId) key = tabKey;
  if (!key) return;
  if (tabKey === key) clearTabDraft();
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
    if (tabDraftKey() === key) clearTabDraft();
    if (draft && activeKeys.get(draft.design.setId) === key) activeKeys.delete(draft.design.setId);
    return draft;
  } catch {
    return null;
  }
}

// Old links have no request ID. Offer recovery on plain visits and recheck expiry
// and ownership of the storage slot when the organizer chooses to restore.
export function recoverableDraft(): { key: string; at: number } | null {
  try {
    if (new URL(window.location.href).searchParams.has(DRAFT_PARAM)) return null;
    const key = tabDraftKey();
    const tabDraft = key?.startsWith(DRAFT_KEY) ? readDraft(key) : null;
    if (key && tabDraft) return { key, at: tabDraft.at };
    const legacy = readDraft(LEGACY_KEY);
    return legacy ? { key: LEGACY_KEY, at: legacy.at } : null;
  } catch {
    return null;
  }
}

export function takeRecoverableDraft(ref: { key: string; at: number }): Draft | null {
  try {
    if (ref.key !== LEGACY_KEY && tabDraftKey() !== ref.key) return null;
    const draft = readDraft(ref.key);
    if (draft && draft.at !== ref.at) return null;
    localStorage.removeItem(ref.key);
    if (ref.key !== LEGACY_KEY) clearTabDraft();
    if (draft && activeKeys.get(draft.design.setId) === ref.key) activeKeys.delete(draft.design.setId);
    return draft;
  } catch {
    return null;
  }
}

// AccountRoot owns the retry button. Only the mounted organizer knows the latest edits.
let currentDraft: { draft: CurrentDraft; onRetry: () => void } | undefined;

export function useOrganizerSignIn(draft: CurrentDraft, retryable: boolean, onRetry: () => void) {
  const request = useSignInRequest();
  useEffect(() => {
    if (request?.sent && !request.unsavedPublish) {
      clearTabDraft();
    }
  }, [request]);
  useEffect(() => {
    if (!retryable) return;
    currentDraft = { draft, onRetry };
    return () => { if (currentDraft?.draft === draft) currentDraft = undefined; };
  }, [draft, retryable, onRetry]);
  return () => signInToPublish(draft);
}

// Keep the sent address through sheet dismissal. Even after confirmation a later
// account switch must not enable publication to a different account.
export function useUnsavedPublishReturn(active: boolean, account: Account | null) {
  const request = useSignInRequest();
  const sent = request?.unsavedPublish ? request.sent : undefined;
  const [waiting, setWaiting] = useState<{ sent: NonNullable<SignInRequest["sent"]>; previous: Account | null } | null>(null);
  let target = waiting;
  if (!active) target = null;
  else if (sent && sent !== waiting?.sent) target = { sent, previous: account };
  if (target !== waiting) setWaiting(target);

  // A failed publish can leave a stale account cached until the server answers again.
  const confirmed = !!target && !!account && account !== target.previous
    && account.email.trim().toLowerCase() === target.sent.email.trim().toLowerCase();
  useEffect(() => {
    if (!target || (request && !sent)) return;
    if (confirmed && sent) closeSignIn();
    const checkAccount = () => { if (!document.hidden) void refreshAccount(); };
    window.addEventListener("focus", checkAccount);
    document.addEventListener("visibilitychange", checkAccount);
    return () => {
      window.removeEventListener("focus", checkAccount);
      document.removeEventListener("visibilitychange", checkAccount);
    };
  }, [target, request, sent, confirmed]);
  return !target || confirmed;
}

export function signInToPublish(draft = currentDraft?.draft) {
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
        try { sessionStorage.setItem(TAB_DRAFT, key); } catch { /* The link still carries the draft. */ }
        returnTo += `?${DRAFT_PARAM}=${id}`;
      } else {
        saveFailed = true;
      }
    } catch (e) {
      saveFailed = true;
      storageFailure("prefs", "write", e);
    }
  }
  // Only a new link carrying its own draft can publish automatically after a retry.
  if (currentDraft && currentDraft.draft === draft) currentDraft.onRetry();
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
