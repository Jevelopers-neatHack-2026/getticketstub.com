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
  expectedEmail?: string;
  /** An unsent retry keeps the previous destination for recovery only. */
  manualOnly?: boolean;
  design: OrganizerDesign;
  list: GuestList | null;
  fileName: string;
  map: ColumnMap;
  material: Material;
  finish: Finish;
  sizePick: PrintSize | null;
  publish: "print" | "claim";
}

type CurrentDraft = Omit<Draft, "at" | "manualOnly">;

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
    if (draft.expectedEmail !== undefined && typeof draft.expectedEmail !== "string") return null;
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
  const tabKey = tabDraftKey();
  if (tabKey?.startsWith(DRAFT_KEY) && !keys.has(tabKey)) clearTabDraft();
  for (const [setId, key] of activeKeys) {
    if (!keys.has(key)) activeKeys.delete(setId);
  }
  return keys.size;
}

export function publishDraftKey(setId: string): string | null {
  try {
    const key = activeKeys.get(setId) ?? tabDraftKey();
    return key && readDraft(key)?.design.setId === setId ? key : null;
  } catch { return null; }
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

export function discardPublishDraft(setId: string, expectedKey?: string | null) {
  try {
    if (expectedKey !== undefined) {
      if (!expectedKey) return;
      if (tabDraftKey() === expectedKey) clearTabDraft();
      localStorage.removeItem(expectedKey);
      if (activeKeys.get(setId) === expectedKey) activeKeys.delete(setId);
    } else retireDraft(setId);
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
type OnPublishRequest = (email?: string) => void;
let currentDraft: { draft: CurrentDraft; onRequest: OnPublishRequest } | undefined;

export function useOrganizerSignIn(draft: CurrentDraft, retryable: boolean, onRequest: OnPublishRequest) {
  useEffect(() => {
    if (!retryable) return;
    currentDraft = { draft, onRequest };
    return () => { if (currentDraft?.draft === draft) currentDraft = undefined; };
  }, [draft, retryable, onRequest]);
  return () => signInToPublish(draft, onRequest);
}

// Keep the sent address through sheet dismissal. Even after confirmation a later
// account switch must not enable publication to a different account.
export function useUnsavedPublishReturn(active: boolean, account: Account | null, expectedEmail?: string) {
  const request = useSignInRequest();
  const sent = request?.unsavedPublish ? request.sent : undefined;
  const [waiting, setWaiting] = useState<{ sent: NonNullable<SignInRequest["sent"]>; previous: Account | null } | null>(null);
  let target = waiting;
  if (!active) target = null;
  else if (sent && sent !== waiting?.sent) target = { sent, previous: account };
  // A later saved retry may target a different email without starting another focus check.
  else if (!sent && expectedEmail && waiting?.sent.email !== expectedEmail) target = null;
  if (target !== waiting) setWaiting(target);

  // A failed publish can leave a stale account cached until the server answers again.
  const confirmed = !!target && !!account && account !== target.previous
    && matchesPublishEmail(account, target.sent.email);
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

export function matchesPublishEmail(account: Account | null, email: string): boolean {
  return !!account && account.email.trim().toLowerCase() === email.trim().toLowerCase();
}

function requestDraftKey(request: SignInRequest): string | null {
  if (request.reason !== "claim" || !request.returnTo) return null;
  const url = new URL(request.returnTo, window.location.href);
  const id = url.searchParams.get(DRAFT_PARAM);
  return url.pathname === "/organizer" && id ? DRAFT_KEY + id : null;
}

const unsaved = {
  returnTo: "/organizer",
  unsavedPublish: true,
  lede: "We couldn't save this draft. Keep this tab open and return here after signing in to publish.",
};

function saveDraft(draft: Draft) {
  const id = crypto.randomUUID();
  const key = DRAFT_KEY + id;
  localStorage.setItem(key, JSON.stringify(draft));
  activeKeys.set(draft.design.setId, key);
  try { sessionStorage.setItem(TAB_DRAFT, key); } catch { /* The link still carries the draft. */ }
  return `/organizer?${DRAFT_PARAM}=${id}`;
}

// Bind before requesting mail. Even a send whose response was lost may have
// issued a link, so never assign an already-bound key to another address.
export function preparePublishLink(request: SignInRequest, email?: string): SignInRequest {
  if (email) request.onPublishEmail?.(email);
  const key = requestDraftKey(request);
  if (!key) return request;
  let binding = false;
  try {
    const draft = readDraft(key);
    if (draft && activeKeys.get(draft.design.setId) === key) {
      if (email && (!draft.expectedEmail || draft.manualOnly)) {
        binding = true;
        localStorage.setItem(key, JSON.stringify({ ...draft, expectedEmail: email, manualOnly: false }));
        return request;
      }
      retireDraft(draft.design.setId);
      return { ...request, returnTo: saveDraft({ ...draft, expectedEmail: email ?? draft.expectedEmail, manualOnly: !email }) };
    }
  } catch (e) {
    // The unbound draft must not survive a failed binding write.
    if (binding) {
      if (tabDraftKey() === key) clearTabDraft();
      try { localStorage.removeItem(key); } catch (cleanupError) { storageFailure("prefs", "write", cleanupError); }
      for (const [setId, activeKey] of activeKeys) if (activeKey === key) activeKeys.delete(setId);
    }
    storageFailure("prefs", "write", e);
  }
  return { ...request, ...unsaved };
}

export function signInToPublish(draft?: CurrentDraft, onRequest?: OnPublishRequest) {
  if (!draft && currentDraft) ({ draft, onRequest } = currentDraft);
  let request: SignInRequest = {
    reason: "claim",
    returnTo: "/organizer",
    title: "Sign in to publish",
    lede: "Guest links live in your account, so you can find them again. We'll email you a link.",
  };
  if (draft && canResumePublish(draft)) {
    // Opening a retry disarms the original tab. Only submitting a new address changes its destination.
    onRequest?.(draft.expectedEmail);
    request.onPublishEmail = onRequest;
    try {
      retireDraft(draft.design.setId);
      if (pruneDrafts() < MAX_DRAFTS) {
        request.returnTo = saveDraft({ ...draft, at: Date.now(), manualOnly: true });
        request.formKey = request.returnTo;
      } else {
        request = { ...request, ...unsaved };
      }
    } catch (e) {
      request = { ...request, ...unsaved };
      storageFailure("prefs", "write", e);
    }
  }
  openSignIn(request);
}
