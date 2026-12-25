"use client";
// Per-project AgentChat session persistence (GT-04.4).
// Stores conversation messages, unsent composer draft, proposed-action item statuses,
// pending follow-up question, last observed results, and local schema-control drafts
// scoped by project/stub ID in browser storage. Every read treats storage as untrusted
// input, strips interrupted in-flight "applying" states, handles quota exhaustion by
// evicting oldest peer sessions or trimming history, and clears cleanly on project
// deletion or account sign-out / account switch.
import type { Provenance } from "../types";
import { ASK_FIELDS, LIMITS, parseAction, type Action, type ActionResult, type AskField, type PendingQuestion, type ResultStatus } from "./protocol";

/** One proposed action in the chat: applied only when the owner taps Apply. */
export interface PlanItem {
  key: string;
  action: Action;
}

export type ChatMessage =
  | { id: string; role: "agent"; kind: "facts" }
  | { id: string; role: "agent"; kind: "text"; text: string; provenance?: Provenance; by: "simulated" | "live"; items?: PlanItem[] }
  | { id: string; role: "user"; text: string };

export type ItemState = { status: "applying" | ResultStatus; code?: string };
export type PersistedItemState = { status: ResultStatus; code?: string };
export type StoredControlValue = string | number | boolean | string[];

export interface ChatSessionState {
  projectId: string;
  messages: ChatMessage[];
  draft: string;
  items: Record<string, PersistedItemState>;
  pending?: PendingQuestion;
  lastResults: ActionResult[];
  controlDraft?: Record<string, StoredControlValue>;
  /** Optional external/untrusted control schema persisted on this session; always validated via parseControlSchema before render. */
  controlSchema?: unknown;
  /** Signed-in account that owns this persisted session, or undefined for guest sessions. */
  accountId?: string;
  updatedAt: number;
}

export const CHAT_SESSION_VERSION = 1 as const;
export const CHAT_SESSION_KEY_PREFIX = "ticketstub.agent.session.v1:";
export const CHAT_SESSION_CLEAR_EVENT = "ticketstub:agent-session-clear";
export const MAX_SESSION_MESSAGES = 80;
export const MAX_DRAFT_LENGTH = 2000;

const MAX_MESSAGE_TEXT = 2000;
const MAX_CONTROL_DRAFT_KEYS = 64;
const PROVENANCES: readonly Provenance[] = ["live", "sandbox", "simulated", "estimated", "pending", "customer"];
const RESULT_STATUSES: readonly ResultStatus[] = ["applied", "failed", "rejected"];
const CODE_RE = /^[a-z][a-z0-9_]{0,47}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

interface StoredEnvelope {
  version: typeof CHAT_SESSION_VERSION;
  projectId: string;
  messages: ChatMessage[];
  draft: string;
  items: Record<string, PersistedItemState>;
  pending?: PendingQuestion;
  lastResults: ActionResult[];
  controlDraft?: Record<string, StoredControlValue>;
  controlSchema?: unknown;
  accountId?: string;
  updatedAt: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isValidProjectId = (id: unknown): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 256;

const defaultStorage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export function chatSessionStorageKey(projectId: string): string {
  return `${CHAT_SESSION_KEY_PREFIX}${encodeURIComponent(projectId)}`;
}

export function createEmptyChatSession(projectId: string, accountId?: string): ChatSessionState {
  return {
    projectId,
    messages: [{ id: "facts", role: "agent", kind: "facts" }],
    draft: "",
    items: {},
    lastResults: [],
    ...(accountId ? { accountId } : {}),
    updatedAt: Date.now(),
  };
}

export function isSessionEmpty(session: Pick<ChatSessionState, "messages" | "draft" | "items" | "pending" | "lastResults" | "controlDraft" | "controlSchema">): boolean {
  const onlyFacts = session.messages.length <= 1 && session.messages.every((m) => m.role === "agent" && m.kind === "facts");
  return (
    onlyFacts &&
    session.draft.length === 0 &&
    Object.keys(session.items).length === 0 &&
    session.pending === undefined &&
    session.lastResults.length === 0 &&
    (!session.controlDraft || Object.keys(session.controlDraft).length === 0) &&
    session.controlSchema === undefined
  );
}

function sanitizePending(raw: unknown): PendingQuestion | undefined {
  if (!isRecord(raw)) return undefined;
  if (!(ASK_FIELDS as readonly unknown[]).includes(raw.field)) return undefined;
  if (typeof raw.question !== "string") return undefined;
  const question = raw.question.trim();
  if (!question || question.length > LIMITS.question || CONTROL_CHAR_RE.test(question) || /[<>]/.test(question)) return undefined;
  let options: string[] | undefined;
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options) || raw.options.length > LIMITS.options) return undefined;
    const clean: string[] = [];
    for (const o of raw.options) {
      if (typeof o !== "string") return undefined;
      const t = o.trim();
      if (!t || t.length > LIMITS.option || CONTROL_CHAR_RE.test(t) || /[<>]/.test(t)) return undefined;
      clean.push(t);
    }
    if (clean.length) options = clean;
  }
  return { field: raw.field as AskField, question, ...(options ? { options } : {}) };
}

function sanitizeResults(raw: unknown): ActionResult[] {
  if (!Array.isArray(raw)) return [];
  const out: ActionResult[] = [];
  for (const r of raw.slice(0, LIMITS.results)) {
    if (!isRecord(r)) continue;
    const action = parseAction(r.action, { allowSimulate: true });
    if (!action.ok) continue;
    if (!(RESULT_STATUSES as readonly unknown[]).includes(r.status)) continue;
    const item: ActionResult = { action: action.value, status: r.status as ResultStatus };
    if (typeof r.code === "string" && CODE_RE.test(r.code)) item.code = r.code;
    if (typeof r.ms === "number" && Number.isFinite(r.ms) && r.ms >= 0 && r.ms <= 3_600_000) item.ms = Math.round(r.ms);
    out.push(item);
  }
  return out;
}

function sanitizeMessages(raw: unknown): { messages: ChatMessage[]; itemKeys: Set<string> } {
  const itemKeys = new Set<string>();
  const out: ChatMessage[] = [{ id: "facts", role: "agent", kind: "facts" }];
  if (!Array.isArray(raw)) return { messages: out, itemKeys };

  const seenIds = new Set<string>(["facts"]);
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (entry.role === "agent" && entry.kind === "facts") continue;
    if (typeof entry.id !== "string" || !entry.id.trim() || entry.id.length > 128) continue;
    const id = entry.id.trim();
    if (seenIds.has(id)) continue;

    if (entry.role === "user") {
      if (typeof entry.text !== "string") continue;
      const text = entry.text.slice(0, MAX_MESSAGE_TEXT);
      if (!text.trim()) continue;
      seenIds.add(id);
      out.push({ id, role: "user", text });
      continue;
    }

    if (entry.role === "agent" && entry.kind === "text") {
      if (typeof entry.text !== "string") continue;
      const text = entry.text.slice(0, MAX_MESSAGE_TEXT);
      if (!text.trim()) continue;
      const by = entry.by === "live" ? "live" : "simulated";
      const provenance = (PROVENANCES as readonly unknown[]).includes(entry.provenance) ? (entry.provenance as Provenance) : undefined;
      let items: PlanItem[] | undefined;
      if (Array.isArray(entry.items)) {
        const cleanItems: PlanItem[] = [];
        for (const it of entry.items.slice(0, LIMITS.actions)) {
          if (!isRecord(it) || typeof it.key !== "string" || !it.key.trim() || it.key.length > 128) continue;
          const parsedAction = parseAction(it.action, { allowSimulate: true });
          if (!parsedAction.ok || parsedAction.value.type === "none") continue;
          const key = it.key.trim();
          if (itemKeys.has(key)) continue;
          itemKeys.add(key);
          cleanItems.push({ key, action: parsedAction.value });
        }
        if (cleanItems.length) items = cleanItems;
      }
      seenIds.add(id);
      out.push({
        id,
        role: "agent",
        kind: "text",
        text,
        by,
        ...(provenance ? { provenance } : {}),
        ...(items ? { items } : {}),
      });
    }
  }

  if (out.length > MAX_SESSION_MESSAGES) {
    const trimmed = [out[0], ...out.slice(-(MAX_SESSION_MESSAGES - 1))];
    const keptKeys = new Set<string>();
    for (const m of trimmed) {
      if (m.role === "agent" && m.kind === "text" && m.items) {
        for (const it of m.items) keptKeys.add(it.key);
      }
    }
    return { messages: trimmed, itemKeys: keptKeys };
  }
  return { messages: out, itemKeys };
}

function sanitizeItems(raw: unknown, allowedKeys?: Set<string>): Record<string, PersistedItemState> {
  if (!isRecord(raw)) return {};
  const out: Record<string, PersistedItemState> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (allowedKeys && !allowedKeys.has(key)) continue;
    if (!isRecord(val)) continue;
    // Strip transient "applying" states on persist/load so an interrupted reload never locks a chip.
    if (!(RESULT_STATUSES as readonly unknown[]).includes(val.status)) continue;
    const entry: PersistedItemState = { status: val.status as ResultStatus };
    if (typeof val.code === "string" && CODE_RE.test(val.code)) entry.code = val.code;
    out[key] = entry;
  }
  return out;
}

function sanitizeControlDraft(raw: unknown): Record<string, StoredControlValue> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, StoredControlValue> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw)) {
    if (count >= MAX_CONTROL_DRAFT_KEYS) break;
    if (key === "__proto__" || key === "constructor" || key === "prototype" || !/^[a-zA-Z0-9_-]{1,80}$/.test(key)) continue;
    if (typeof val === "boolean") {
      out[key] = val;
      count++;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = val;
      count++;
    } else if (typeof val === "string" && val.length <= 500) {
      out[key] = val;
      count++;
    } else if (Array.isArray(val) && val.length <= 128 && val.every((x) => typeof x === "string" && x.length <= 120)) {
      out[key] = [...val];
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

/** Collect all storage keys belonging to persisted AgentChat sessions. */
function listSessionKeys(storage: Storage): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (typeof k === "string" && k.startsWith(CHAT_SESSION_KEY_PREFIX)) keys.push(k);
    }
  } catch {
    /* ignore storage enumeration failure */
  }
  return keys;
}

/** Load and strictly validate the persisted chat session for one project/stub ID. */
export function loadChatSession(
  projectId: string,
  opts: { storage?: Storage; accountId?: string | null } = {},
): ChatSessionState {
  const storage = opts.storage ?? defaultStorage();
  const fallbackAccount = typeof opts.accountId === "string" && opts.accountId ? opts.accountId : undefined;
  if (!isValidProjectId(projectId) || !storage) {
    return createEmptyChatSession(typeof projectId === "string" ? projectId : "", fallbackAccount);
  }
  const key = chatSessionStorageKey(projectId);
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return createEmptyChatSession(projectId, fallbackAccount);
  }
  if (raw === null) return createEmptyChatSession(projectId, fallbackAccount);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearChatSession(projectId, storage);
    return createEmptyChatSession(projectId, fallbackAccount);
  }

  if (!isRecord(parsed) || parsed.version !== CHAT_SESSION_VERSION || parsed.projectId !== projectId) {
    clearChatSession(projectId, storage);
    return createEmptyChatSession(projectId, fallbackAccount);
  }

  const storedAccountId = typeof parsed.accountId === "string" && parsed.accountId.trim() ? parsed.accountId.trim() : undefined;
  // Account isolation: a signed-in account's session is never exposed while auth is unresolved,
  // and is actively cleared on sign-out or account switch.
  if (storedAccountId) {
    if (opts.accountId === undefined) {
      return createEmptyChatSession(projectId);
    }
    if (opts.accountId !== storedAccountId) {
      clearChatSession(projectId, storage);
      return createEmptyChatSession(projectId, fallbackAccount);
    }
  }

  const { messages, itemKeys } = sanitizeMessages(parsed.messages);
  const draft = typeof parsed.draft === "string" ? parsed.draft.slice(0, MAX_DRAFT_LENGTH) : "";
  const items = sanitizeItems(parsed.items, itemKeys);
  const pending = sanitizePending(parsed.pending);
  const lastResults = sanitizeResults(parsed.lastResults);
  const controlDraft = sanitizeControlDraft(parsed.controlDraft);
  const updatedAt = typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) && parsed.updatedAt >= 0 ? parsed.updatedAt : Date.now();
  const hasControlSchema = Object.prototype.hasOwnProperty.call(parsed, "controlSchema") && parsed.controlSchema !== undefined;

  return {
    projectId,
    messages,
    draft,
    items,
    ...(pending ? { pending } : {}),
    lastResults,
    ...(controlDraft ? { controlDraft } : {}),
    ...(hasControlSchema ? { controlSchema: parsed.controlSchema } : {}),
    ...(storedAccountId ? { accountId: storedAccountId } : fallbackAccount ? { accountId: fallbackAccount } : {}),
    updatedAt,
  };
}

function buildEnvelope(session: ChatSessionState, maxMessages = MAX_SESSION_MESSAGES): StoredEnvelope {
  const { messages: cleanMessages, itemKeys } = sanitizeMessages(session.messages);
  const capped = cleanMessages.length > maxMessages ? [cleanMessages[0], ...cleanMessages.slice(-(maxMessages - 1))] : cleanMessages;
  const keptKeys = new Set<string>();
  for (const m of capped) {
    if (m.role === "agent" && m.kind === "text" && m.items) {
      for (const it of m.items) keptKeys.add(it.key);
    }
  }
  const items = sanitizeItems(session.items, keptKeys.size ? keptKeys : itemKeys);
  const pending = sanitizePending(session.pending);
  const lastResults = sanitizeResults(session.lastResults);
  const controlDraft = sanitizeControlDraft(session.controlDraft);
  const draft = typeof session.draft === "string" ? session.draft.slice(0, MAX_DRAFT_LENGTH) : "";
  const accountId = typeof session.accountId === "string" && session.accountId.trim() ? session.accountId.trim() : undefined;

  return {
    version: CHAT_SESSION_VERSION,
    projectId: session.projectId,
    messages: capped,
    draft,
    items,
    ...(pending ? { pending } : {}),
    lastResults,
    ...(controlDraft ? { controlDraft } : {}),
    ...(session.controlSchema !== undefined ? { controlSchema: session.controlSchema } : {}),
    ...(accountId ? { accountId } : {}),
    updatedAt: Number.isFinite(session.updatedAt) && session.updatedAt > 0 ? session.updatedAt : Date.now(),
  };
}

/** Save one project's chat session with safe quota eviction/trimming. Never throws. */
export function saveChatSession(
  session: ChatSessionState,
  opts: { storage?: Storage } = {},
): { ok: boolean; trimmed?: boolean; evicted?: number } {
  const storage = opts.storage ?? defaultStorage();
  if (!isValidProjectId(session.projectId) || !storage) return { ok: false };
  const key = chatSessionStorageKey(session.projectId);

  if (isSessionEmpty(session)) {
    clearChatSession(session.projectId, storage);
    return { ok: true };
  }

  const envelope = buildEnvelope(session, MAX_SESSION_MESSAGES);
  const write = (payload: StoredEnvelope): boolean => {
    try {
      storage.setItem(key, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  };

  if (write(envelope)) return { ok: true };

  // Quota recovery step 1: evict oldest peer project chat sessions (never touching wall data).
  let evicted = 0;
  const peers = listSessionKeys(storage)
    .filter((k) => k !== key)
    .map((k) => {
      let updatedAt = 0;
      try {
        const parsed = JSON.parse(storage.getItem(k) ?? "null") as { updatedAt?: unknown } | null;
        if (parsed && typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)) updatedAt = parsed.updatedAt;
      } catch {
        updatedAt = 0;
      }
      return { key: k, updatedAt };
    })
    .sort((a, b) => a.updatedAt - b.updatedAt);

  for (const peer of peers) {
    try {
      storage.removeItem(peer.key);
      evicted++;
    } catch {
      break;
    }
    if (write(envelope)) return { ok: true, evicted };
  }

  // Quota recovery step 2: trim older messages in this session while keeping draft, pending question, and recent turns.
  for (const limit of [20, 8, 2, 1]) {
    const trimmedEnvelope = buildEnvelope(session, limit);
    if (write(trimmedEnvelope)) return { ok: true, trimmed: true, ...(evicted ? { evicted } : {}) };
  }

  return { ok: false, ...(evicted ? { evicted } : {}) };
}

/** Remove one project's persisted chat session. Never throws. */
export function clearChatSession(projectId: string, storage: Storage | undefined = defaultStorage()): boolean {
  if (!isValidProjectId(projectId) || !storage) return false;
  try {
    storage.removeItem(chatSessionStorageKey(projectId));
    return true;
  } catch {
    return false;
  }
}

/** Remove all persisted AgentChat sessions without touching wall or other app storage keys. */
export function clearAllChatSessions(storage: Storage | undefined = defaultStorage()): number {
  if (!storage) return 0;
  const keys = listSessionKeys(storage);
  let removed = 0;
  for (const k of keys) {
    try {
      storage.removeItem(k);
      removed++;
    } catch {
      /* ignore individual remove failure */
    }
  }
  return removed;
}

/**
 * Enforce account boundaries across stored sessions: clears any session owned by a different
 * signed-in account (including all signed-in sessions when `currentAccountId` is null after
 * sign-out or account deletion). Guest sessions without an `accountId` remain intact.
 */
export function reconcileChatSessionsForAccount(
  currentAccountId: string | null,
  storage: Storage | undefined = defaultStorage(),
): number {
  if (!storage) return 0;
  const keys = listSessionKeys(storage);
  let removed = 0;
  for (const k of keys) {
    try {
      const raw = storage.getItem(k);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      const owner = isRecord(parsed) && typeof parsed.accountId === "string" && parsed.accountId.trim() ? parsed.accountId.trim() : undefined;
      if (owner && owner !== currentAccountId) {
        storage.removeItem(k);
        removed++;
      }
    } catch {
      try {
        storage.removeItem(k);
        removed++;
      } catch {
        /* ignore */
      }
    }
  }
  return removed;
}
