"use client";
// Research agent chat. Opens only when the person taps Ask or types to the margin notes. Narrates facts
// with a source mark, lets the person add or remove extra facts with shared FactInclusion semantics (#93),
// persists conversation/draft/proposals/pending questions per project across sheet close and page reload (GT-04.4),
// validates creative control schemas strictly before rendering safe Apply / Regenerate controls (GT-04.1..3),
// and turns chat requests into typed actions (ticketstub.agent-action/1) applied only when the owner taps Apply.

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Edition, Finish, Provenance, Stub, TypographyField } from "../types";
import { failureCopy, planAgent } from "../research/client";
import { MarkLegend, PaperButton, SourceMark, Tag, Tags } from "@/customer/desk/Desk";
import { haptic, play } from "@/customer/studio/feedback";
import { factKey, resolveFact } from "../facts/identity";
import { activeCorrection, applyCorrection, blockerMessage, isIsoDate, requiredBlockers } from "../facts/corrections";
import { includedExtraFacts, isFactIncluded } from "../facts/inclusion";
import { FactInclusion } from "../facts/FactsReview";
import {
  setEdition,
  setFieldFontFamily,
  setFieldFontSize,
  setFinish,
  setFont,
  setHidden,
  setTitleColour,
  toggleFoil,
  toggleProjectFact,
} from "../editor/ops";
import {
  NOTE_MAX_LENGTH,
  controlSchemaRejectionCopy,
  defaultControlDraft,
  hasUnsafeControlText,
  parseControlSchema,
  studioControlSchema,
  validateControl,
  validateControlDraft,
  type ControlDraft,
  type ValidatedControlSchema,
} from "../creative/controls";
import type { Control, ControlSchema, ControlValue } from "../creative/contracts";
import { clock, errorCode, flow, since } from "@/customer/flows/events";
import { announce } from "@/customer/a11y/announce";
import { MESSAGE_CODES } from "@/customer/feedback-messages/messages";
import { useAccount } from "@/customer/account/useAccount";
import { WALL_CHANGED, stubPresence } from "../store";
import { WALL_SYNCED } from "@/customer/account/sync";
import { AGENT_SCHEMA, describeAction, summarize } from "./protocol";
import type { Action, ActionResult, PendingQuestion, ResultStatus } from "./protocol";
import { applyToStub, proceduralArt, withArt } from "./apply";
import {
  CHAT_SESSION_CLEAR_EVENT,
  chatSessionStorageKey,
  clearChatSession,
  isSessionEmpty,
  loadChatSession,
  reconcileChatSessionsForAccount,
  saveChatSession,
  type ChatMessage,
  type ItemState,
  type PlanItem,
  type PersistedItemState,
} from "./chat-session";
import type { GenerationController } from "../generation/operations";
import { remixProducer } from "../generation/producers";
import styles from "./AgentChat.module.css";

const SUGGESTIONS = ["Make it moodier", "Add the weather", "Use my photo"] as const;
const SUGGESTION_KIND = { "Make it moodier": "moodier", "Add the weather": "weather", "Use my photo": "photo" } as const satisfies Record<(typeof SUGGESTIONS)[number], string>;

const rid = () => Math.random().toString(36).slice(2, 10);
const safeScopeId = (s: string) => s.replace(/[^A-Za-z0-9_:.+-]/g, "-").replace(/^[^A-Za-z0-9_-]/, "p").slice(0, 120) || "project";

function shortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

const MAX_CONTROL_LABEL_LEN = 120;

export const SUPPORTED_LOCAL_CONTROL_IDS = new Set([
  "edition",
  "title_font",
  "title_font_family",
  "subtitle_font_family",
  "meta_font_family",
  "facts_font_family",
  "title_size_pt",
  "subtitle_size_pt",
  "meta_size_pt",
  "facts_size_pt",
  "title_colour",
  "foil_title",
  "finish",
  "kept_facts",
  "hidden_facts",
  "note",
  "art_vibe",
  "art_seed",
]);

function sanitizeLocalControlText(raw: string, maxLen: number, fallback: string): string {
  const collapsed = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const clipped = collapsed.length > maxLen ? `${collapsed.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : collapsed;
  if (!clipped) return fallback;
  if (hasUnsafeControlText(clipped)) return fallback;
  return clipped;
}

/** Build the default local creative-controls/1.1 schema for the current stub without self-rejecting on valid user text or duplicate legacy fact IDs. */
export function buildLocalControlSchema(stub: Stub): ControlSchema {
  const projectId = safeScopeId(stub.id);
  const designId = safeScopeId(stub.currentVersionId);
  const scope = { tenantId: "studio-local", projectId };
  const briefId = `brief-${projectId}`;
  const versions = { brief: "PENDING_brief_version", design: designId, composition: "PENDING_composition_version" };
  const safeNote = stub.personal.note ? sanitizeLocalControlText(stub.personal.note, NOTE_MAX_LENGTH, "") : "";
  const safeFacts = stub.event.facts
    .filter((f) => typeof f.id === "string" && f.id.length <= MAX_CONTROL_LABEL_LEN && !hasUnsafeControlText(f.id))
    .map((f, index) => {
      const safeFallback = f.id && !hasUnsafeControlText(f.id) ? f.id.slice(0, MAX_CONTROL_LABEL_LEN) : `Fact ${index + 1}`;
      return {
        ...f,
        label: sanitizeLocalControlText(f.label || safeFallback, MAX_CONTROL_LABEL_LEN, safeFallback),
      };
    });
  const safeStub: Stub = {
    ...stub,
    event: {
      ...stub.event,
      facts: safeFacts,
    },
    personal: {
      ...stub.personal,
      note: safeNote,
    },
  };
  try {
    const candidate = studioControlSchema(scope, briefId, versions, safeStub);
    if (parseControlSchema(candidate).ok) return candidate;
  } catch {
    // Legacy stubs with duplicate source fact IDs omit ambiguous fact controls instead of inventing IDs.
  }
  return studioControlSchema(scope, briefId, versions);
}

export interface ControlApplyOutcome {
  ok: boolean;
  appliedLabels: string[];
  clearedKeys: string[];
  error?: string;
  message?: string;
}

/** Pure, testable execution path for AgentChat's schema-driven Apply controls button. */
export async function executeControlChanges(input: {
  rawSchema: unknown;
  draft: ControlDraft;
  getStub: () => Stub;
  commit: (next: Stub) => void;
  startGeneration: (vibe?: string) => Promise<{ started: boolean; op: { phase: string; message?: string } }>;
}): Promise<ControlApplyOutcome> {
  const rechecked = parseControlSchema(input.rawSchema);
  if (!rechecked.ok) {
    return { ok: false, appliedLabels: [], clearedKeys: [], error: controlSchemaRejectionCopy(rechecked.code) };
  }
  const checkedDraft = validateControlDraft(rechecked.schema, input.draft);
  if (!checkedDraft.ok) {
    return { ok: false, appliedLabels: [], clearedKeys: [], error: checkedDraft.message };
  }

  // Refuse unmapped external controls explicitly instead of silently reporting them as applied.
  const unmapped = checkedDraft.changes.filter(({ control }) => !SUPPORTED_LOCAL_CONTROL_IDS.has(control.id));
  if (unmapped.length > 0) {
    const labels = unmapped.map(({ control }) => control.label).join(", ");
    return {
      ok: false,
      appliedLabels: [],
      clearedKeys: [],
      error: `These controls aren't connected to local studio edits yet (${labels}). Use the studio controls directly or ask in chat.`,
    };
  }

  const compositionChanges = checkedDraft.changes.filter(({ control }) => control.route === "composition.update");
  const artworkChanges = checkedDraft.changes.filter(({ control }) => control.route === "artwork.edit");

  // Check required fact blockers BEFORE committing any edits when the batch includes an artwork edit.
  if (artworkChanges.length > 0) {
    const blockers = requiredBlockers(input.getStub());
    if (blockers.length > 0) {
      const msg = blockerMessage(blockers) ?? "Confirm the required facts before editing artwork.";
      return { ok: false, appliedLabels: [], clearedKeys: [], error: msg, message: msg };
    }
  }

  let next = input.getStub();
  const compositionLabels: string[] = [];
  const compositionKeys: string[] = [];

  for (const { control, value } of compositionChanges) {
    switch (control.id) {
      case "edition":
        next = setEdition(next, value as Edition);
        break;
      case "title_font":
        next = setFont(next, value as 0 | 1 | 2 | 3);
        break;
      case "title_font_family":
      case "subtitle_font_family":
      case "meta_font_family":
      case "facts_font_family": {
        const field = control.id.replace("_font_family", "") as TypographyField;
        next = setFieldFontFamily(next, field, value as string);
        break;
      }
      case "title_size_pt":
      case "subtitle_size_pt":
      case "meta_size_pt":
      case "facts_size_pt": {
        const field = control.id.replace("_size_pt", "") as TypographyField;
        next = setFieldFontSize(next, field, value as number);
        break;
      }
      case "title_colour":
        next = setTitleColour(next, value as string);
        break;
      case "foil_title":
        if (next.personal.foilTitle !== value) next = toggleFoil(next);
        break;
      case "finish":
        next = setFinish(next, value as Finish);
        break;
      case "kept_facts": {
        const desired = new Set(value as string[]);
        for (const f of next.event.facts) {
          const shouldInclude = desired.has(f.id);
          if (isFactIncluded(next, f) !== shouldInclude) {
            next = toggleProjectFact(next, next.id, factKey(f));
          }
        }
        break;
      }
      case "hidden_facts": {
        const desired = new Set(value as string[]);
        for (const opt of control.options ?? []) {
          const id = String(opt.value);
          const wantHidden = desired.has(id);
          const target = id === "subtitle" ? "subtitle" : (() => {
            const match = next.event.facts.find((f) => f.id === id);
            return match ? factKey(match) : id;
          })();
          const currentlyHidden = next.personal.hiddenFields.includes(target) || next.personal.hiddenFields.includes(id);
          if (currentlyHidden !== wantHidden) next = setHidden(next, target, wantHidden);
        }
        break;
      }
      case "note":
        next = { ...next, personal: { ...next.personal, note: value as string } };
        break;
    }
    compositionLabels.push(formatControlSummary(control, value));
    compositionKeys.push(control.id);
  }

  if (next !== input.getStub()) input.commit(next);

  if (artworkChanges.length === 0) {
    return {
      ok: true,
      appliedLabels: compositionLabels,
      clearedKeys: compositionKeys,
      message: `Applied design controls (${compositionLabels.join(", ")}). Nothing was approved or purchased.`,
    };
  }

  const artVibeChange = artworkChanges.find(({ control }) => control.id === "art_vibe")?.value as string | undefined;
  const artSeedChange = artworkChanges.find(({ control }) => control.id === "art_seed")?.value as number | undefined;
  const artworkLabels = artworkChanges.map(({ control, value }) => formatControlSummary(control, value));
  const artworkKeys = artworkChanges.map(({ control }) => control.id);
  const compPrefix = compositionLabels.length ? `Applied ${compositionLabels.join(", ")}. ` : "";

  if (artSeedChange !== undefined && artVibeChange === undefined) {
    const curVibe = typeof input.draft.art_vibe === "string" && input.draft.art_vibe.trim() ? input.draft.art_vibe.trim() : undefined;
    input.commit(withArt(input.getStub(), { kind: "procedural", seed: artSeedChange, vibe: curVibe, provenance: "simulated" }));
    const allLabels = [...compositionLabels, ...artworkLabels];
    return {
      ok: true,
      appliedLabels: allLabels,
      clearedKeys: [...compositionKeys, ...artworkKeys],
      message: `Applied design controls (${allLabels.join(", ")}). Nothing was approved or purchased.`,
    };
  }

  const vibe = artVibeChange?.trim() ? artVibeChange.trim() : undefined;
  let result: { started: boolean; op: { phase: string; message?: string } };
  try {
    result = await input.startGeneration(vibe);
  } catch (e) {
    const errMsg = failureCopy(e, "Could not update the artwork right now. Your current artwork version is unchanged.");
    return {
      ok: false,
      appliedLabels: compositionLabels,
      clearedKeys: compositionKeys,
      error: errMsg,
      message: `${compPrefix}${errMsg}`,
    };
  }

  if (!result.started) {
    return {
      ok: false,
      appliedLabels: compositionLabels,
      clearedKeys: compositionKeys,
      error: "Another artwork update is already running.",
      message: compPrefix ? `${compPrefix}Another artwork update is already running.` : undefined,
    };
  }

  if (result.op.phase === "applied") {
    const allLabels = [...compositionLabels, ...artworkLabels];
    return {
      ok: true,
      appliedLabels: allLabels,
      clearedKeys: [...compositionKeys, ...artworkKeys],
      message: `Applied design controls (${allLabels.join(", ")}). Nothing was approved or purchased.`,
    };
  }

  if (result.op.phase === "ready") {
    return {
      ok: false,
      appliedLabels: compositionLabels,
      clearedKeys: compositionKeys,
      message: `${compPrefix}A new artwork preview is ready for review. Your current version stays active until you apply it.`,
    };
  }

  if (result.op.phase === "canceled" || result.op.phase === "discarded") {
    const msg = "Artwork update was canceled. Your current artwork version is unchanged.";
    return {
      ok: false,
      appliedLabels: compositionLabels,
      clearedKeys: compositionKeys,
      error: msg,
      message: `${compPrefix}${msg}`,
    };
  }

  if (result.op.phase === "interrupted") {
    const msg = result.op.message || "Artwork update was interrupted. Your current artwork version is unchanged.";
    return {
      ok: false,
      appliedLabels: compositionLabels,
      clearedKeys: compositionKeys,
      error: msg,
      message: `${compPrefix}${msg}`,
    };
  }

  const failMsg = result.op.message || "Could not update the artwork right now. Your current artwork version is unchanged.";
  return {
    ok: false,
    appliedLabels: compositionLabels,
    clearedKeys: compositionKeys,
    error: failMsg,
    message: `${compPrefix}${failMsg}`,
  };
}

/** Downscale a photo so it fits local storage. */
function readPhoto(file: File, max = 1200): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read"));
    reader.onload = () => {
      const src = String(reader.result);
      const img = new Image();
      img.onerror = () => reject(new Error("decode"));
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        const ctx = c.getContext("2d");
        if (!ctx) return resolve(src);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.82));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

function sameValue(a: ControlValue | undefined, b: ControlValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}

function formatControlSummary(c: Control, val: ControlValue): string {
  if (typeof val === "boolean") return `${c.label}: ${val ? "On" : "Off"}`;
  if (Array.isArray(val)) return `${c.label}: ${val.length} selected`;
  const opt = c.options?.find((o) => o.value === val);
  return `${c.label}: ${opt ? opt.label : String(val)}`;
}

function toPersistedItems(items: Record<string, ItemState>): Record<string, PersistedItemState> {
  const out: Record<string, PersistedItemState> = {};
  for (const [k, v] of Object.entries(items)) {
    if (v.status === "applying") continue;
    out[k] = v.code ? { status: v.status, code: v.code } : { status: v.status };
  }
  return out;
}

export interface AgentChatProps {
  stub: Stub;
  onChange: (s: Stub) => void;
  /** The editor's art-generation controller: an action asks it for art and learns what became of it. */
  generation: GenerationController;
  /** Flip the editor to the back of the stub (the show_back action). */
  onShowBack?: () => void;
  /** A line typed into a margin note: sent as the first message. */
  initial?: string;
  /** Optional external/untrusted creative control schema; strictly validated via parseControlSchema before rendering. */
  controlSchema?: unknown;
  /** Optional shared fact inclusion toggle handler; defaults to toggleProjectFact. */
  onToggleFact?: (projectId: string, factId: string) => void;
}

/** Keyed by project/stub ID so switching projects always cleanly isolates and reloads per-project session state. */
export function AgentChat(props: AgentChatProps) {
  return <AgentChatSession key={props.stub.id} {...props} />;
}

function AgentChatSession(props: AgentChatProps) {
  const { stub } = props;
  const { status: accountStatus, account } = useAccount();
  const accountScope: string | null | undefined =
    accountStatus === "in" ? (account?.id ?? null) : accountStatus === "out" ? null : undefined;
  const inputId = useId();
  const controlsRegionId = useId();

  const [initialSession] = useState(() => loadChatSession(stub.id, { accountId: accountScope }));
  const [messages, setMessages] = useState<ChatMessage[]>(() => initialSession.messages);
  const [draft, setDraft] = useState<string>(() => initialSession.draft);
  const [busy, setBusy] = useState<string | undefined>();
  const [items, setItems] = useState<Record<string, ItemState>>(() => initialSession.items);
  const [pending, setPending] = useState<PendingQuestion | undefined>(() => initialSession.pending);
  const [lastResults, setLastResults] = useState<ActionResult[]>(() => initialSession.lastResults);
  const [controlDraft, setControlDraft] = useState<ControlDraft>(() => initialSession.controlDraft ?? {});
  const [sessionControlSchema, setSessionControlSchema] = useState<unknown>(() => initialSession.controlSchema);
  const [sessionAccountId, setSessionAccountId] = useState<string | undefined>(() => initialSession.accountId);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sentInitial = useRef(false);
  const mountedRef = useRef(false);
  const prevMsgCountRef = useRef(messages.length);
  const itemsRef = useRef<Record<string, ItemState>>(initialSession.items);
  const lastResultsRef = useRef<ActionResult[]>(initialSession.lastResults);
  const pendingRef = useRef<PendingQuestion | undefined>(initialSession.pending);
  const applyingControlsRef = useRef(false);
  const prevAccountRef = useRef<string | null | undefined>(accountScope);
  const skipPersistRef = useRef(false);
  const hadContentRef = useRef(!isSessionEmpty(initialSession));

  // Latest stub/callbacks for async handlers.
  const stubRef = useRef(stub);
  const onChangeRef = useRef(props.onChange);
  const onShowBackRef = useRef(props.onShowBack);
  const onToggleFactRef = useRef(props.onToggleFact);
  useLayoutEffect(() => {
    stubRef.current = stub;
    onChangeRef.current = props.onChange;
    onShowBackRef.current = props.onShowBack;
    onToggleFactRef.current = props.onToggleFact;
    itemsRef.current = items;
    lastResultsRef.current = lastResults;
    pendingRef.current = pending;
  });

  const resetLocalState = useCallback((clearStored: boolean) => {
    skipPersistRef.current = true;
    hadContentRef.current = false;
    if (clearStored) clearChatSession(stubRef.current.id);
    itemsRef.current = {};
    lastResultsRef.current = [];
    pendingRef.current = undefined;
    setMessages([{ id: "facts", role: "agent", kind: "facts" }]);
    setDraft("");
    setItems({});
    setPending(undefined);
    setLastResults([]);
    setControlDraft({});
    setSessionControlSchema(undefined);
    setSessionAccountId(undefined);
    setControlError(null);
    setBusy(undefined);
  }, []);

  // Persist per-project conversation, unsent draft, action item states, pending question, and local control draft.
  useEffect(() => {
    if (skipPersistRef.current) {
      skipPersistRef.current = false;
      return;
    }
    const effectiveAccount = accountScope ?? sessionAccountId;
    const nextState = {
      projectId: stub.id,
      messages,
      draft,
      items: toPersistedItems(items),
      ...(pending ? { pending } : {}),
      lastResults,
      ...(Object.keys(controlDraft).length ? { controlDraft } : {}),
      ...(sessionControlSchema !== undefined ? { controlSchema: sessionControlSchema } : {}),
      ...(effectiveAccount ? { accountId: effectiveAccount } : {}),
      updatedAt: Date.now(),
    };
    if (isSessionEmpty(nextState)) {
      if (hadContentRef.current && accountScope !== undefined) {
        hadContentRef.current = false;
        clearChatSession(stub.id);
      }
      return;
    }
    hadContentRef.current = true;
    saveChatSession(nextState);
  }, [stub.id, messages, draft, items, pending, lastResults, controlDraft, sessionControlSchema, accountScope, sessionAccountId]);

  // Enforce account boundaries: hydrate signed-in account's saved session once auth resolves,
  // and clear/reset immediately on sign-out or account switch.
  useEffect(() => {
    if (accountScope === undefined) return;
    const prev = prevAccountRef.current;
    prevAccountRef.current = accountScope;
    reconcileChatSessionsForAccount(accountScope);
    const ownerMismatch = sessionAccountId !== undefined && sessionAccountId !== accountScope;
    const signedOutOrSwitched = prev !== undefined && prev !== null && prev !== accountScope;
    if (ownerMismatch || signedOutOrSwitched) {
      const t = window.setTimeout(() => resetLocalState(true), 0);
      return () => window.clearTimeout(t);
    }
    if (prev === undefined && accountScope !== null && !hadContentRef.current) {
      const hydrated = loadChatSession(stub.id, { accountId: accountScope });
      if (!isSessionEmpty(hydrated)) {
        const t = window.setTimeout(() => {
          skipPersistRef.current = true;
          hadContentRef.current = true;
          itemsRef.current = hydrated.items;
          lastResultsRef.current = hydrated.lastResults;
          pendingRef.current = hydrated.pending;
          setMessages(hydrated.messages);
          setDraft(hydrated.draft);
          setItems(hydrated.items);
          setPending(hydrated.pending);
          setLastResults(hydrated.lastResults);
          setControlDraft(hydrated.controlDraft ?? {});
          setSessionControlSchema(hydrated.controlSchema);
          setSessionAccountId(hydrated.accountId);
        }, 0);
        return () => window.clearTimeout(t);
      }
    }
  }, [accountScope, sessionAccountId, stub.id, resetLocalState]);

  // Reset if browser storage is cleared, this session key is removed externally, or this project is deleted from the wall.
  useEffect(() => {
    const myKey = chatSessionStorageKey(stub.id);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || (e.key === myKey && e.newValue === null)) {
        resetLocalState(false);
      }
    };
    const onWall = () => {
      if (stubPresence(stub.id) === "absent") resetLocalState(true);
    };
    const onClear = () => resetLocalState(true);
    window.addEventListener("storage", onStorage);
    window.addEventListener(WALL_CHANGED, onWall);
    window.addEventListener(WALL_SYNCED, onWall);
    window.addEventListener(CHAT_SESSION_CLEAR_EVENT, onClear);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(WALL_CHANGED, onWall);
      window.removeEventListener(WALL_SYNCED, onWall);
      window.removeEventListener(CHAT_SESSION_CLEAR_EVENT, onClear);
    };
  }, [stub.id, resetLocalState]);

  // Jump immediately on mount if restored history exists; smooth-scroll only on newly appended messages or busy updates.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      prevMsgCountRef.current = messages.length;
      if (messages.length > 1) el.scrollTop = el.scrollHeight;
      return;
    }
    if (messages.length > prevMsgCountRef.current || busy) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
    prevMsgCountRef.current = messages.length;
  }, [messages, busy]);

  // Strict runtime validation of the active control schema (GT-04.1).
  const rawControlSchema: unknown = useMemo(
    () => (props.controlSchema !== undefined ? props.controlSchema : sessionControlSchema !== undefined ? sessionControlSchema : buildLocalControlSchema(stub)),
    [props.controlSchema, sessionControlSchema, stub],
  );
  const parsedControls = useMemo(() => parseControlSchema(rawControlSchema), [rawControlSchema]);
  const validSchema: ValidatedControlSchema | null = parsedControls.ok ? parsedControls.schema : null;

  const baseControlDraft = useMemo(
    () => (validSchema ? defaultControlDraft(validSchema) : {}),
    [validSchema],
  );
  const mergedControlDraft = useMemo<ControlDraft>(() => {
    if (!validSchema) return {};
    const out: ControlDraft = { ...baseControlDraft };
    for (const c of validSchema.controls) {
      // Never apply a stale local draft override over an organizer/policy locked control.
      if (!c.locked && Object.prototype.hasOwnProperty.call(controlDraft, c.id)) {
        out[c.id] = controlDraft[c.id];
      }
    }
    return out;
  }, [validSchema, baseControlDraft, controlDraft]);

  const draftValidation = useMemo(
    () => (validSchema ? validateControlDraft(validSchema, mergedControlDraft) : null),
    [validSchema, mergedControlDraft],
  );
  const hasDraftChanges = useMemo(() => {
    if (!validSchema) return false;
    return validSchema.controls.some((c) => !sameValue(mergedControlDraft[c.id], c.default_value));
  }, [validSchema, mergedControlDraft]);

  const say = (text: string, by: "simulated" | "live" = "simulated", provenance?: Provenance, plan?: Action[]) =>
    setMessages((m) => [
      ...m,
      { id: rid(), role: "agent", kind: "text", text, by, provenance, ...(plan?.length ? { items: plan.map((action) => ({ key: rid(), action })) } : {}) },
    ]);
  const setItem = (key: string, state: ItemState) => {
    itemsRef.current = { ...itemsRef.current, [key]: state };
    setItems(itemsRef.current);
  };
  const userSays = (text: string) => setMessages((m) => [...m, { id: rid(), role: "user", text }]);

  const commit = (next: Stub) => {
    stubRef.current = next;
    onChangeRef.current(next);
  };

  const toggleFact = (projectId: string, factId: string) => {
    if (onToggleFactRef.current) {
      onToggleFactRef.current(projectId, factId);
      return;
    }
    const current = stubRef.current;
    const next = toggleProjectFact(current, projectId, factId);
    if (next !== current) commit(next);
  };

  const pickAlternative = (ref: string, alt: string) => {
    const current = stubRef.current;
    const f = resolveFact(current.event.facts, ref);
    if (!f) return;
    const value = alt.trim();
    const next = applyCorrection(current, { factId: factKey(f), value });
    if (next === current) {
      say(f.id === "date" ? "That date was not changed. Choose a real calendar date." : "That answer was not changed. Choose a non-empty answer.");
      return;
    }
    commit(next);
    say(`Fixed. ${f.id === "date" && isIsoDate(value) ? shortDate(value) : value} is on your stub.`);
  };

  /** Carry out one action through the editor's own edit paths and report what actually happened. */
  const runAction = async (action: Action): Promise<ActionResult> => {
    const t0 = clock();
    const done = (status: ResultStatus, code?: string): ActionResult => {
      const known = code && (MESSAGE_CODES as readonly string[]).includes(code) ? (code as (typeof MESSAGE_CODES)[number]) : code === "invalid_value" ? "bad_request" : undefined;
      if (action.type !== "none" && action.type !== "ask_user") flow("agent_action", { action: action.type, result: status, error_code: status === "applied" ? undefined : known, duration_ms: since(t0) });
      play(status === "applied" ? (action.type === "remix_art" ? "remix" : "success") : "tick", { emphasis: "subtle" });
      return { action, status, ...(code ? { code } : {}), ms: since(t0) };
    };
    if (action.type === "remix_art") {
      if (requiredBlockers(stubRef.current).length > 0) {
        return done("rejected", "review_required");
      }
      setBusy(action.procedural ? "Adding procedural art…" : "Remixing the art…");
      if (action.procedural) {
        commit(withArt(stubRef.current, proceduralArt(action.vibe)));
        return done("applied");
      }
      // what was typed is the vibe; only "custom" is reported. The controller commits the art (or holds it for review) against the current draft.
      try {
        const { started, op } = await props.generation.start({
          via: "agent",
          vibe: action.vibe,
          fallback: "offer",
          run: remixProducer("agent", action.vibe, "custom", action.simulate),
        });
        if (!started) return done("rejected", "busy");
        if (op.phase === "applied") return done("applied");
        // the cap is a failure for the agent: nothing was generated, and the procedural fallback is offered instead
        if (op.phase === "ready") return done("rejected", "needs_review");
        return done("failed", op.code ?? "unknown");
      } catch (e) {
        return done("failed", errorCode(e));
      }
    }
    if (action.type === "show_back") {
      if (!onShowBackRef.current) return done("failed", "unavailable");
      onShowBackRef.current();
      return done("applied");
    }
    if (action.type === "ask_user" || action.type === "none") return done("rejected", "invalid_value");
    const out = applyToStub(stubRef.current, action);
    if (!out.ok) return done("rejected", out.code);
    commit(out.stub);
    return done("applied");
  };

  /** One agent turn: a plan for a message, or the follow-up to results. Shows the reply and its proposed actions. */
  const turn = async (message: string | undefined, results?: ActionResult[]) => {
    setBusy(message === undefined ? "Checking what happened…" : "Thinking…");
    try {
      const res = await planAgent({
        schema: AGENT_SCHEMA,
        state: summarize(stubRef.current),
        ...(message !== undefined ? { message } : {}),
        ...(results?.length ? { results } : {}),
        ...(message !== undefined && pendingRef.current ? { pending: pendingRef.current } : {}),
      });
      // the first typed question this reply asks becomes the pending one; anything else clears it
      const q = res.actions.find((a): a is Extract<Action, { type: "ask_user" }> => a.type === "ask_user" && !!a.field);
      const nextPending = q?.field ? { field: q.field, question: q.question, ...(q.options?.length ? { options: q.options } : {}) } : undefined;
      pendingRef.current = nextPending;
      setPending(nextPending);
      if (message !== undefined) flow("agent_message", { intent: res.actions.some((a) => a.type !== "ask_user") ? "action" : "question", result: res.provenance === "live" ? "live" : "rules" });
      say(res.reply, res.provenance === "live" ? "live" : "simulated", undefined, res.actions);
    } catch (error) {
      if (message !== undefined) flow("agent_message", { intent: "question", result: "error", error_code: errorCode(error) });
      say(failureCopy(error, "The agent is unavailable. Try again in a moment."));
    } finally {
      setBusy(undefined);
    }
  };

  /** Apply the chosen actions in order, then tell the agent what actually happened. */
  const apply = async (chosen: PlanItem[]) => {
    if (busy) return;
    const todo = chosen.filter((it) => it.action.type !== "ask_user" && !itemsRef.current[it.key]);
    if (!todo.length) return;
    const results: ActionResult[] = [];
    for (const it of todo) {
      setItem(it.key, { status: "applying" });
      const r = await runAction(it.action);
      setItem(it.key, { status: r.status, code: r.code });
      results.push(r);
    }
    setBusy(undefined);
    lastResultsRef.current = results;
    setLastResults(results);
    announce(`${results.filter((r) => r.status === "applied").length} of ${results.length} changes applied.`);
    await turn(undefined, results);
  };

  /** Apply validated local control draft changes cleanly (GT-04.1..3): composition edits stay composition revisions, artwork edits create a new DesignVersion. */
  const applyControls = async () => {
    if (busy || applyingControlsRef.current) return;
    applyingControlsRef.current = true;
    setControlError(null);
    try {
      const outcome = await executeControlChanges({
        rawSchema: rawControlSchema,
        draft: mergedControlDraft,
        getStub: () => stubRef.current,
        commit,
        startGeneration: async (vibe) => {
          setBusy("Updating artwork…");
          try {
            return await props.generation.start({
              via: "agent",
              vibe,
              fallback: "offer",
              run: remixProducer("agent", vibe, "custom"),
            });
          } finally {
            setBusy(undefined);
          }
        },
      });
      if (outcome.clearedKeys.length > 0) {
        setControlDraft((prev) => {
          const nextDraft = { ...prev };
          for (const key of outcome.clearedKeys) delete nextDraft[key];
          return nextDraft;
        });
      }
      if (outcome.error) setControlError(outcome.error);
      if (outcome.ok) {
        play("success", { emphasis: "subtle" });
        announce(`Applied ${outcome.appliedLabels.length} design control ${outcome.appliedLabels.length === 1 ? "change" : "changes"}.`);
      }
      if (outcome.message) say(outcome.message);
    } finally {
      applyingControlsRef.current = false;
    }
  };

  /** Explicit Regenerate operation (GT-04.2 / GT-04.3): always creates a new immutable DesignVersion, never fires on keystroke. */
  const regenerateArt = async () => {
    if (busy || applyingControlsRef.current) return;
    const blockers = requiredBlockers(stubRef.current);
    if (blockers.length > 0) {
      const msg = blockerMessage(blockers) ?? "Confirm the required facts before regenerating artwork.";
      setControlError(msg);
      say(msg);
      return;
    }
    const rawVibe = mergedControlDraft.art_vibe;
    const vibe = typeof rawVibe === "string" && rawVibe.trim() ? rawVibe.trim() : undefined;
    applyingControlsRef.current = true;
    setControlError(null);
    setBusy("Regenerating the art…");
    try {
      const { started, op } = await props.generation.start({
        via: "agent",
        vibe,
        fallback: "offer",
        run: remixProducer("agent", vibe, "custom"),
      });
      if (!started) {
        setControlError("Artwork generation is already running.");
        return;
      }
      if (op.phase === "applied") {
        play("remix", { emphasis: "subtle" });
        announce("Artwork regenerated as a new design version.");
        say(vibe ? `Regenerated the artwork with the ${vibe} vibe as a new design version.` : "Regenerated the artwork as a new design version.");
      } else if (op.phase === "ready") {
        say("A new artwork preview is ready for review. Your current version stays active until you apply it.");
      } else if (op.phase === "canceled" || op.phase === "discarded") {
        const msg = "Artwork regeneration was canceled. Your current version is unchanged.";
        setControlError(msg);
        say(msg);
      } else {
        const msg = op.message || "Could not regenerate the art right now. Your current version is unchanged.";
        setControlError(msg);
        say(msg);
      }
    } catch (e) {
      const msg = failureCopy(e, "Could not regenerate the art right now. Your current version is unchanged.");
      setControlError(msg);
      say(msg);
    } finally {
      setBusy(undefined);
      applyingControlsRef.current = false;
    }
  };

  const addWeather = () => {
    const facts = stubRef.current.event.facts;
    const i = facts.findIndex((f) => f.id === "weather");
    const f = facts[i];
    if (!f || f.provenance === "pending") {
      flow("agent_message", { intent: "weather", result: "pending" });
      say("No weather for this date yet. It stays pending until we can confirm it.", "simulated", "pending");
      return;
    }
    if (!isFactIncluded(stubRef.current, f)) {
      toggleFact(stubRef.current.id, factKey(f));
    }
    flow("agent_message", { intent: "weather", result: "rules" });
    say(`Added the weather: ${f.label}. Source: ${f.source}.`, "simulated", f.provenance);
  };

  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    setBusy("Adding your photo…");
    try {
      const data = await readPhoto(file);
      const s = stubRef.current;
      commit({ ...s, photos: [...s.photos, data] });
      flow("photo_add", { via: "agent", result: "success", photo_count: s.photos.length + 1 });
      say("Added your photo to the stub. It stays on this device.");
    } catch {
      flow("photo_add", { via: "agent", result: "error", photo_count: stubRef.current.photos.length });
      say("We couldn't read that photo. Try a JPG or PNG.");
    } finally {
      setBusy(undefined);
    }
  };

  const handle = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    userSays(text);
    const t = text.toLowerCase();
    const answering = pendingRef.current?.options?.some((o) => o.toLowerCase() === t);
    if (!answering && /\bweather\b|\brain\b|\btemperature\b/.test(t) && !/\bmood|remix|art\b/.test(t)) {
      pendingRef.current = undefined;
      setPending(undefined);
      return addWeather();
    }
    if (!answering && /\bphoto\b|\bpicture\b|\bimage of mine\b/.test(t)) {
      pendingRef.current = undefined;
      setPending(undefined);
      flow("agent_message", { intent: "photo", result: "rules" });
      say("Choose a photo to add to your stub.");
      fileRef.current?.click();
      return;
    }
    return turn(text.slice(0, 400), lastResultsRef.current);
  };

  useEffect(() => {
    if (sentInitial.current || !props.initial) return;
    sentInitial.current = true;
    void handle(props.initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const state = summarize(stub);
  const facts = stub.event.facts;
  const extraIncludedCount = includedExtraFacts(stub).length;
  const blockers = requiredBlockers(stub);

  const live = messages.some((m) => m.role === "agent" && m.kind === "text" && m.by === "live");
  const marks: (Provenance | "sandbox")[] = [...new Set<Provenance | "sandbox">([...facts.map((f) => f.provenance), live ? "live" : "simulated"])];

  const setDraftValue = (controlId: string, value: ControlValue) => {
    setControlError(null);
    setControlDraft((prev) => ({ ...prev, [controlId]: value }));
  };

  return (
    <div className={styles.root}>
      <div className={styles.list} ref={listRef} data-announce="added">
        {messages.map((m) => {
          if (m.role === "user") {
            return (
              <div key={m.id} className={`${styles.msg} ${styles.user}`}>
                {m.text}
              </div>
            );
          }
          if (m.kind === "facts") {
            return (
              <div key={m.id} className={`${styles.msg} ${styles.agent}`}>
                <p>
                  {facts.length
                    ? `Found ${facts.length} ${facts.length === 1 ? "fact" : "facts"} for ${stub.event.title}. Choose which extra facts appear on your stub.`
                    : `No facts found for ${stub.event.title} yet.`}
                </p>
                <ul className={styles.facts}>
                  {facts.map((f) => {
                    const unsure = f.confidence < 0.8 && f.provenance !== "pending" && !activeCorrection(stub, factKey(f));
                    const missing = f.provenance === "pending" || !f.value.trim();
                    return (
                      <li key={factKey(f)} className={styles.fact} data-unsure={unsure || undefined}>
                        <div className={styles.factRow} style={{ flexWrap: "wrap" }}>
                          <span className={styles.factLabel}>
                            {f.label}
                            <SourceMark p={f.provenance} />
                          </span>
                          {missing ? (
                            <span className={styles.meta}>Not known yet</span>
                          ) : (
                            <FactInclusion stub={stub} fact={f} onToggleFact={toggleFact} />
                          )}
                        </div>
                        <div className={styles.meta}>
                          {f.sourceUrl ? (
                            <a href={f.sourceUrl} target="_blank" rel="noreferrer noopener">
                              {f.source}
                            </a>
                          ) : (
                            <span>{f.source}</span>
                          )}
                        </div>
                        {unsure ? (
                          <>
                            <span className={styles.ask}>Is this right?</span>
                            {f.alternatives?.length ? (
                              <Tags label="Alternatives">
                                {f.alternatives.map((alt) => {
                                  const isDate = f.id === "date" && isIsoDate(alt);
                                  return (
                                    <Tag key={alt} pressed={f.value === alt && !!activeCorrection(stub, factKey(f))} onClick={() => pickAlternative(factKey(f), alt)}>
                                      {isDate ? shortDate(alt) : alt}
                                    </Tag>
                                  );
                                })}
                              </Tags>
                            ) : (
                              <Tags>
                                <Tag onClick={() => commit(applyCorrection(stubRef.current, { factId: factKey(f), value: f.value }))}>Yes, keep it</Tag>
                              </Tags>
                            )}
                          </>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                <div className={styles.meta}>
                  <span>
                    {extraIncludedCount} {extraIncludedCount === 1 ? "extra fact" : "extra facts"} selected
                  </span>
                </div>
              </div>
            );
          }
          const proposals = (m.items ?? []).filter((it) => it.action.type !== "ask_user");
          const questions = (m.items ?? []).filter((it): it is PlanItem & { action: Extract<Action, { type: "ask_user" }> } => it.action.type === "ask_user");
          const waiting = proposals.filter((it) => !items[it.key]);
          return (
            <div key={m.id} className={`${styles.msg} ${styles.agent}`}>
              <p>
                {m.text}
                {m.provenance ? <SourceMark p={m.provenance} /> : null}
              </p>
              {proposals.length ? (
                <ul className={styles.actions} aria-label="Proposed changes">
                  {proposals.map((it) => {
                    const st = items[it.key];
                    return (
                      <li key={it.key} className={styles.action} data-status={st?.status}>
                        <span className={styles.actionText}>{describeAction(it.action, state, stub.personal.note)}</span>
                        {st && st.status !== "applying" ? (
                          <span className={styles.actionState}>{st.status === "applied" ? "Applied" : st.status === "failed" ? "Failed" : "Not applied"}</span>
                        ) : (
                          <PaperButton className={styles.apply} disabled={!!busy || !!st} onClick={() => void apply([it])}>
                            {st ? "Applying…" : "Apply"}
                            <span className="visually-hidden"> {describeAction(it.action, state, stub.personal.note)}</span>
                          </PaperButton>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {/* two remixes are alternatives (a fallback or a retry), not a set to apply together */}
              {waiting.length > 1 && proposals.filter((it) => it.action.type === "remix_art").length < 2 ? (
                <div className={styles.applyAll}>
                  <PaperButton disabled={!!busy} onClick={() => void apply(waiting)}>
                    Apply all {waiting.length}
                  </PaperButton>
                </div>
              ) : null}
              {questions.map((q) => (
                <div key={q.key} className={styles.question}>
                  <p>{q.action.question}</p>
                  {q.action.options?.length ? (
                    <Tags label="Answers">
                      {q.action.options.map((o) => (
                        <Tag key={o} disabled={!!busy} onClick={() => void handle(o)}>
                          {o}
                        </Tag>
                      ))}
                    </Tags>
                  ) : null}
                </div>
              ))}
            </div>
          );
        })}
        {busy ? <div className={`${styles.msg} ${styles.agent} ${styles.typing}`}>{busy}</div> : null}
      </div>

      <div className={styles.foot}>
        {!parsedControls.ok ? (
          <div
            role="status"
            data-control-schema-state="rejected"
            data-rejection-code={parsedControls.code}
            style={{
              display: "grid",
              gap: "8px",
              padding: "10px 12px",
              borderRadius: "4px",
              background: "var(--desk-paper-raised)",
              boxShadow: "inset 0 0 0 1px var(--desk-rule-strong)",
              fontSize: "0.88rem",
            }}
          >
            <p style={{ margin: 0 }}>{controlSchemaRejectionCopy(parsedControls.code)}</p>
            {sessionControlSchema !== undefined && props.controlSchema === undefined ? (
              <div>
                <PaperButton
                  type="button"
                  data-controls-schema-reset
                  onClick={() => {
                    setSessionControlSchema(undefined);
                    setControlDraft({});
                    setControlError(null);
                  }}
                >
                  Reset controls
                </PaperButton>
              </div>
            ) : null}
          </div>
        ) : (
          <div style={{ display: "grid", gap: "8px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", justifyContent: "space-between" }}>
              <PaperButton
                type="button"
                aria-expanded={controlsOpen}
                aria-controls={controlsRegionId}
                data-controls-toggle
                onClick={() => setControlsOpen((o) => !o)}
              >
                {controlsOpen ? "Hide design controls" : "Design controls"}
              </PaperButton>
              {hasDraftChanges ? <span className={styles.meta}>Unsaved control draft</span> : null}
            </div>
            {controlsOpen && validSchema ? (
              <section
                id={controlsRegionId}
                aria-label="Design controls"
                data-control-schema-state="valid"
                data-schema-version={validSchema.schema_version}
                style={{
                  display: "grid",
                  gap: "10px",
                  padding: "10px 12px",
                  borderRadius: "4px",
                  background: "var(--desk-paper-raised)",
                  boxShadow: "inset 0 0 0 1px var(--desk-rule)",
                  maxHeight: "260px",
                  overflowY: "auto",
                  minWidth: 0,
                }}
              >
                <p className={styles.meta} style={{ margin: 0 }}>
                  Adjust controls below, then press Apply controls. Nothing is approved or purchased here.
                </p>
                {validSchema.controls.map((c) => {
                  const fieldId = `${controlsRegionId}-${c.id}`;
                  const value = mergedControlDraft[c.id];
                  const check = validateControl(validSchema.controls, c.id, value);
                  const invalid = !c.locked && !check.ok;
                  return (
                    <div key={c.id} data-control-id={c.id} data-control-kind={c.kind} data-control-route={c.route} style={{ display: "grid", gap: "4px", minWidth: 0 }}>
                      {c.kind === "select" ? (
                        <>
                          <label htmlFor={fieldId} className="desk-label">
                            {c.label}
                            {c.locked ? " (Locked)" : ""}
                          </label>
                          <select
                            id={fieldId}
                            disabled={c.locked || !!busy}
                            value={String(value ?? "")}
                            onChange={(e) => {
                              const nextVal = c.value_type === "integer" ? Number(e.target.value) : e.target.value;
                              setDraftValue(c.id, nextVal);
                            }}
                            style={{
                              minHeight: "44px",
                              width: "100%",
                              boxSizing: "border-box",
                              padding: "0 10px",
                              borderRadius: "6px",
                              border: "1px solid var(--desk-rule-strong)",
                              background: "var(--desk-paper-sunk)",
                              color: "var(--desk-ink)",
                              font: "var(--type-body)",
                            }}
                          >
                            {(c.options ?? []).map((opt) => (
                              <option key={String(opt.value)} value={String(opt.value)}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </>
                      ) : c.kind === "toggle" ? (
                        <label
                          htmlFor={fieldId}
                          style={{ display: "inline-flex", alignItems: "center", gap: "8px", minHeight: "44px", cursor: c.locked ? "not-allowed" : "pointer" }}
                        >
                          <input
                            id={fieldId}
                            type="checkbox"
                            disabled={c.locked || !!busy}
                            checked={Boolean(value)}
                            onChange={(e) => setDraftValue(c.id, e.target.checked)}
                            style={{ width: "20px", height: "20px", flex: "none" }}
                          />
                          <span className="desk-label">
                            {c.label}
                            {c.locked ? " (Locked)" : ""} · {Boolean(value) ? "Enabled" : "Off"}
                          </span>
                        </label>
                      ) : c.kind === "range" ? (
                        <>
                          <label htmlFor={fieldId} className="desk-label">
                            {c.label}
                            {c.locked ? " (Locked)" : ""}
                          </label>
                          <input
                            id={fieldId}
                            type="number"
                            className={styles.input}
                            disabled={c.locked || !!busy}
                            min={c.min}
                            max={c.max}
                            step={1}
                            value={typeof value === "number" ? value : ""}
                            onChange={(e) => {
                              const n = Number(e.target.value);
                              if (e.target.value !== "" && Number.isFinite(n)) setDraftValue(c.id, Math.trunc(n));
                            }}
                          />
                        </>
                      ) : c.kind === "text" ? (
                        <>
                          <label htmlFor={fieldId} className="desk-label">
                            {c.label}
                            {c.locked ? " (Locked)" : ""}
                          </label>
                          <input
                            id={fieldId}
                            type="text"
                            className={styles.input}
                            disabled={c.locked || !!busy}
                            maxLength={c.max_length}
                            value={typeof value === "string" ? value : ""}
                            onChange={(e) => setDraftValue(c.id, e.target.value)}
                            autoComplete="off"
                          />
                        </>
                      ) : (
                        <>
                          <span id={fieldId} className="desk-label">
                            {c.label}
                            {c.locked ? " (Locked)" : ""}
                          </span>
                          <div role="group" aria-labelledby={fieldId} style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                            {(c.options ?? []).length === 0 ? (
                              <span className={styles.meta}>No options available</span>
                            ) : (
                              (c.options ?? []).map((opt) => {
                                const list = Array.isArray(value) ? value : [];
                                const id = String(opt.value);
                                const selected = list.includes(id);
                                return (
                                  <label
                                    key={id}
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "6px",
                                      minHeight: "44px",
                                      padding: "0 10px",
                                      borderRadius: "6px",
                                      background: "var(--desk-paper-sunk)",
                                      boxShadow: "inset 0 0 0 1px var(--desk-rule)",
                                      cursor: c.locked ? "not-allowed" : "pointer",
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={selected}
                                      disabled={c.locked || !!busy}
                                      onChange={() => {
                                        const nextList = selected ? list.filter((x) => x !== id) : [...list, id];
                                        setDraftValue(c.id, nextList);
                                      }}
                                      style={{ width: "18px", height: "18px", flex: "none" }}
                                    />
                                    <span>{opt.label}</span>
                                  </label>
                                );
                              })
                            )}
                          </div>
                        </>
                      )}
                      {invalid ? (
                        <span role="alert" className={styles.meta}>
                          {check.message}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
                {controlError ? (
                  <p role="alert" className={styles.meta} style={{ margin: 0 }}>
                    {controlError}
                  </p>
                ) : null}
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                  <PaperButton
                    type="button"
                    data-controls-apply
                    disabled={!!busy || !hasDraftChanges || !draftValidation?.ok}
                    onClick={() => void applyControls()}
                  >
                    Apply controls
                  </PaperButton>
                  <PaperButton
                    type="button"
                    data-controls-regenerate
                    disabled={!!busy || blockers.length > 0}
                    onClick={() => void regenerateArt()}
                  >
                    Regenerate art
                  </PaperButton>
                  {hasDraftChanges ? (
                    <PaperButton
                      type="button"
                      data-controls-reset
                      disabled={!!busy}
                      onClick={() => {
                        setControlDraft({});
                        setControlError(null);
                      }}
                    >
                      Reset draft
                    </PaperButton>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
        )}

        <Tags label="Suggestions">
          {SUGGESTIONS.map((s) => (
            <Tag
              key={s}
              disabled={!!busy}
              onClick={() => {
                flow("agent_suggestion", { suggestion: SUGGESTION_KIND[s] });
                void handle(s);
              }}
            >
              {s}
            </Tag>
          ))}
        </Tags>

        <form
          className={styles.composer}
          onSubmit={(e) => {
            e.preventDefault();
            const t = draft;
            if (!t.trim()) return;
            setDraft("");
            play("tap", { emphasis: "subtle" });
            haptic(6);
            void handle(t);
          }}
        >
          <label htmlFor={inputId} className="desk-label">
            Ask for a change
          </label>
          <div className={styles.composerRow}>
            <input
              id={inputId}
              className={styles.input}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Make it feel like a summer night"
              autoComplete="off"
              enterKeyHint="send"
            />
            <PaperButton type="submit" disabled={!draft.trim() || !!busy}>
              Send
            </PaperButton>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              void onPhoto(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </form>
        <MarkLegend marks={marks} />
      </div>
    </div>
  );
}
