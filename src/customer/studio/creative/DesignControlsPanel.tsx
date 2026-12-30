"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { PaperButton, TearLink } from "@/customer/desk/Desk";
import { announce } from "@/customer/a11y/announce";
import { play } from "@/customer/studio/feedback";
import { vibeOf } from "@/customer/flows/events";
import type { ArtifactResolutions } from "../versions/retention";
import type { Stub } from "../types";
import { currentVersion, remixVibe } from "../types";
import { blockerMessage, requiredBlockers } from "../facts/corrections";
import type { GenerationController } from "../generation/operations";
import { useGenerationOp } from "../generation/useGeneration";
import { remixProducer } from "../generation/producers";
import {
  activeFollowUpQuestions,
  applyControlDraftToStub,
  buildControlApplySubmission,
  buildDefaultControlDraft,
  canonicalJson,
  localStudioControlSchema,
  validateControlDraft,
  validateControlSchema,
  validateDesignControlEnvelope,
  validateDesignControlSchema,
  type ControlDraft,
  type ValidatedControlSchema,
} from "./controls";
import type { Control, ControlValue } from "./contracts";
import { readStoredDraft, writeStoredDraft, type StoredDraftState } from "./storedDraft";
import styles from "./DesignControlsPanel.module.css";

interface Props {
  stub: Stub;
  resolutions: ArtifactResolutions;
  onChange: (s: Stub) => void;
  generation: GenerationController;
  /** Optional external/untrusted ControlSchema (validated fail-closed before rendering). */
  schemaOverride?: unknown;
  /** Optional external DesignControlSchema wrapper (verified against the inner schema & hash). */
  envelopeOverride?: unknown;
  onApplied?: (summary: string) => void;
  onDone?: (warning?: string) => void;
}

const storageKeyFor = (stubId: string) => `ticketstub.design-controls.draft.v1.${stubId}`;
const removalWarning = "The saved draft could not be removed. It may reappear; reopen design controls and reset it when storage is available.";

function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function draftReadMessage(kind: "invalid" | "unavailable"): string {
  return kind === "invalid"
    ? "The saved design draft was damaged or had an unsupported format. Reset it to continue with the current stub settings."
    : "Saved design drafts could not be read. Retry before editing to protect any saved draft.";
}

export type DesignControlsApplyOutcome =
  | { kind: "applied"; summary: string }
  | { kind: "ready"; message: string; committedStub?: Stub }
  | { kind: "error"; error: string; committedStub?: Stub };

/** Validates, commits composition edits, and dispatches explicit artwork generation without reporting premature success. */
export async function submitDesignControlsApply(params: {
  stub: Stub;
  resolutions: ArtifactResolutions;
  validSchema: ValidatedControlSchema;
  activeDraft: ControlDraft;
  usingOverride: boolean;
  generation?: Pick<GenerationController, "start">;
  onChange: (s: Stub) => void;
}): Promise<DesignControlsApplyOutcome> {
  const { stub, validSchema, activeDraft, usingOverride, generation, onChange } = params;
  const actionId = `apply-${Date.now().toString(36)}`;
  const built = await buildControlApplySubmission(validSchema, activeDraft, {
    actionId,
    requireStudioAllowlist: !usingOverride,
  });
  if (!built.ok) {
    return { kind: "error", error: `${built.code}: ${built.message}` };
  }
  const applied = applyControlDraftToStub(stub, validSchema, activeDraft, {
    allowArtworkUpdates: !generation,
    resolutions: params.resolutions,
  });
  if (!applied.ok) {
    return { kind: "error", error: `${applied.code}: ${applied.message}` };
  }

  let committedStub: Stub | undefined;
  if (applied.compositionChanges.length > 0) {
    onChange(applied.stub);
    committedStub = applied.stub;
  }

  let artNote = "";
  if (applied.needsArtworkDispatch && generation) {
    if (requiredBlockers(applied.stub).length > 0) {
      return {
        kind: "error",
        error: "review_required: Resolve required event facts before regenerating artwork.",
        committedStub,
      };
    }
    const vibeChange = applied.artworkChanges.find((c) => c.controlId === "art_vibe");
    const vibe = vibeChange ? (vibeChange.value as string) || undefined : remixVibe(currentVersion(applied.stub).art.vibe);
    const { started, op: genOp } = await generation.start({
      via: "sheet",
      vibe,
      fallback: "apply",
      run: remixProducer("sheet", vibe, vibeOf(vibe)),
    });
    if (!started && genOp.phase === "pending") {
      return { kind: "error", error: "An artwork generation is already in progress.", committedStub };
    }
    if (genOp.phase === "ready") {
      return { kind: "ready", message: genOp.message, committedStub };
    }
    if (genOp.phase !== "applied") {
      return { kind: "error", error: `${genOp.code ?? genOp.phase}: ${genOp.message}`, committedStub };
    }
    artNote = " Artwork updated as a new version.";
  }

  const summary = `Applied ${applied.compositionChanges.length + applied.artworkChanges.length} design control change(s).${artNote} Prior approval (if any) is dirtied; Apply never approves or purchases.`;
  return { kind: "applied", summary };
}

export function DesignControlsPanel({
  resolutions,
  stub,
  onChange,
  generation,
  schemaOverride,
  envelopeOverride,
  onApplied,
  onDone,
}: Props) {
  const baseId = useId();
  const curVersion = currentVersion(stub);
  const [overrideCleared, setOverrideCleared] = useState(false);
  const usingOverride = schemaOverride !== undefined && !overrideCleared;
  const usingEnvelopeOverride = envelopeOverride !== undefined && !overrideCleared;

  const rawSchema = useMemo(() => {
    if (usingOverride) return schemaOverride;
    try {
      return localStudioControlSchema(
        { tenantId: "ticketstub-studio", projectId: stub.id },
        `brief-${stub.id}`,
        { brief: "brief-local-1", design: curVersion.id, composition: `comp-${stub.versions.length}` },
        stub,
      );
    } catch (e) {
      return e instanceof Error ? e : new Error("Failed to construct local control schema.");
    }
  }, [usingOverride, schemaOverride, stub, curVersion.id]);

  const schemaCheck = useMemo(() => {
    if (rawSchema instanceof Error) {
      return { ok: false as const, code: "validation" as const, message: rawSchema.message };
    }
    return validateControlSchema(rawSchema, { requireStudioAllowlist: !usingOverride });
  }, [rawSchema, usingOverride]);

  const syncEnvelopeCheck = useMemo(() => {
    if (!usingEnvelopeOverride) return null;
    return validateDesignControlEnvelope(envelopeOverride);
  }, [usingEnvelopeOverride, envelopeOverride]);

  const [asyncEnvelopeMismatch, setAsyncEnvelopeMismatch] = useState<{ key: string; message: string } | null>(null);
  const envelopeKey = useMemo(
    () =>
      usingEnvelopeOverride && syncEnvelopeCheck?.ok && schemaCheck.ok
        ? `${canonicalJson(syncEnvelopeCheck.envelope)}|${canonicalJson(schemaCheck.schema)}`
        : "",
    [usingEnvelopeOverride, syncEnvelopeCheck, schemaCheck],
  );

  useEffect(() => {
    if (!envelopeKey || !usingEnvelopeOverride || !syncEnvelopeCheck?.ok || !schemaCheck.ok) return;
    let active = true;
    void validateDesignControlSchema(syncEnvelopeCheck.envelope, schemaCheck.schema, {
      requireStudioAllowlist: !usingOverride,
    }).then((res) => {
      if (!active || res.ok) return;
      setAsyncEnvelopeMismatch({ key: envelopeKey, message: `${res.code}: ${res.message}` });
    });
    return () => {
      active = false;
    };
  }, [envelopeKey, usingEnvelopeOverride, syncEnvelopeCheck, schemaCheck, usingOverride]);

  const envelopeError =
    syncEnvelopeCheck && !syncEnvelopeCheck.ok
      ? `${syncEnvelopeCheck.code}: ${syncEnvelopeCheck.message}`
      : asyncEnvelopeMismatch && asyncEnvelopeMismatch.key === envelopeKey
        ? asyncEnvelopeMismatch.message
        : null;

  const validSchema: ValidatedControlSchema | null = schemaCheck.ok && !envelopeError ? schemaCheck.schema : null;
  const defaultDraft = useMemo(
    () => (validSchema ? buildDefaultControlDraft(validSchema) : { selections: {}, answers: {} }),
    [validSchema],
  );
  const defaultDraftJson = useMemo(() => canonicalJson(defaultDraft), [defaultDraft]);

  const [initialDraftRead] = useState(() =>
    typeof window === "undefined"
      ? { kind: "empty" as const }
      : readStoredDraft(sessionStorageOrNull(), storageKeyFor(stub.id)),
  );
  const [draftState, setDraftState] = useState<StoredDraftState | null>(
    initialDraftRead.kind === "valid" ? initialDraftRead.state ?? null : null,
  );
  const [draftReadIssue, setDraftReadIssue] = useState<"invalid" | "unavailable" | null>(
    initialDraftRead.kind === "invalid" || initialDraftRead.kind === "unavailable" ? initialDraftRead.kind : null,
  );

  const [storageIssue, setStorageIssue] = useState<string | null>(null);
  const [storageRemovalFailed, setStorageRemovalFailed] = useState(false);
  const recoveryRequired = draftReadIssue !== null;

  const hasUncommittedOnOtherVersion =
    !!draftState &&
    draftState.versionId !== curVersion.id &&
    canonicalJson(draftState.draft) !== (draftState.baselineJson ?? defaultDraftJson);

  const staleNotice = hasUncommittedOnOtherVersion
    ? `Draft edits were saved on version ${draftState.versionId}, which differs from current version ${curVersion.id}. Review or discard the stale draft before applying.`
    : null;

  const activeDraft: ControlDraft =
    draftState && draftState.versionId === curVersion.id ? draftState.draft : defaultDraft;

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  const op = useGenerationOp(generation, stub.id);
  const genBusy = op?.phase === "pending";
  const busy = applying || genBusy;

  const draftCheck = useMemo(() => {
    if (!validSchema) return null;
    return validateControlDraft(validSchema, activeDraft);
  }, [validSchema, activeDraft]);

  const isDirty = useMemo(() => {
    if (!validSchema) return false;
    return canonicalJson(activeDraft) !== defaultDraftJson;
  }, [validSchema, activeDraft, defaultDraftJson]);

  const blockers = requiredBlockers(stub);
  const blockedNote = blockerMessage(blockers);

  if (!schemaCheck.ok || envelopeError || !validSchema) {
    const reason = !schemaCheck.ok ? `${schemaCheck.code}: ${schemaCheck.message}` : envelopeError ?? "Invalid control schema.";
    return (
      <section className={styles.panel} aria-label="Design controls" data-testid="design-controls-error">
        <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
          <strong>Design controls unavailable (fail-closed)</strong>
          <span>{reason}</span>
          {(schemaOverride !== undefined || envelopeOverride !== undefined) && !overrideCleared ? (
            <div>
              <PaperButton
                type="button"
                onClick={() => {
                  setOverrideCleared(true);
                  setAsyncEnvelopeMismatch(null);
                  setApplyError(null);
                }}
              >
                Restore studio controls
              </PaperButton>
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  const persistDraft = (state: StoredDraftState | null) => {
    const saved = writeStoredDraft(sessionStorageOrNull(), storageKeyFor(stub.id), state);
    setStorageRemovalFailed(!saved && state === null);
    setStorageIssue(saved ? null : state
      ? "Draft changes could not be saved in this browser session. Keep this panel open or try editing again."
      : removalWarning);
    return saved;
  };

  const updateSelection = (controlId: string, value: ControlValue) => {
    setApplyError(null);
    setStatusMessage(null);
    const nextDraft: ControlDraft = {
      selections: { ...activeDraft.selections, [controlId]: value },
      answers: { ...activeDraft.answers },
    };
    const nextState: StoredDraftState = {
      versionId: curVersion.id,
      draft: nextDraft,
      baselineJson: defaultDraftJson,
    };
    setDraftState(nextState);
    persistDraft(nextState);
  };

  const updateAnswer = (questionId: string, value: string) => {
    setApplyError(null);
    setStatusMessage(null);
    const nextDraft: ControlDraft = {
      selections: { ...activeDraft.selections },
      answers: { ...activeDraft.answers, [questionId]: value },
    };
    const nextState: StoredDraftState = {
      versionId: curVersion.id,
      draft: nextDraft,
      baselineJson: defaultDraftJson,
    };
    setDraftState(nextState);
    persistDraft(nextState);
  };

  const retryDraftRead = () => {
    const result = readStoredDraft(sessionStorageOrNull(), storageKeyFor(stub.id));
    setDraftReadIssue(result.kind === "invalid" || result.kind === "unavailable" ? result.kind : null);
    if (result.kind === "valid") setDraftState(result.state);
    if (result.kind === "empty") setDraftState(null);
  };

  const resetDraft = () => {
    if (draftReadIssue === "unavailable") return;
    const removed = persistDraft(null);
    if (!removed && (recoveryRequired || staleNotice)) return;
    setDraftState(null);
    setApplyError(null);
    setDraftReadIssue(null);
    setStatusMessage("Draft reset to current stub settings.");
  };

  const preserveArtworkDraft = (committedStub: Stub) => {
    const nextDefault = buildDefaultControlDraft(
      localStudioControlSchema(
        { tenantId: validSchema.tenant_id, projectId: validSchema.project_id },
        `brief-${stub.id}`,
        { brief: "brief-local-1", design: currentVersion(committedStub).id, composition: `comp-${committedStub.versions.length}` },
        committedStub,
      ),
    );
    const preservedDraft: ControlDraft = {
      selections: {
        ...nextDefault.selections,
        ...(Object.hasOwn(activeDraft.selections, "art_vibe") ? { art_vibe: activeDraft.selections.art_vibe } : {}),
        ...(Object.hasOwn(activeDraft.selections, "art_seed") ? { art_seed: activeDraft.selections.art_seed } : {}),
      },
      answers: { ...nextDefault.answers },
    };
    const preservedState: StoredDraftState = {
      versionId: currentVersion(committedStub).id,
      draft: preservedDraft,
      baselineJson: canonicalJson(nextDefault),
    };
    setDraftState(preservedState);
    persistDraft(preservedState);
  };

  const handleApply = async () => {
    if (busy || staleNotice || recoveryRequired) return;
    setApplying(true);
    setApplyError(null);
    setStatusMessage(null);
    try {
      const outcome = await submitDesignControlsApply({
        resolutions,
        stub,
        validSchema,
        activeDraft,
        usingOverride,
        generation,
        onChange,
      });
      if (outcome.kind === "error") {
        setApplyError(outcome.error);
        if (outcome.committedStub) preserveArtworkDraft(outcome.committedStub);
        announce(outcome.error);
        return;
      }
      if (outcome.kind === "ready") {
        setStatusMessage(outcome.message);
        if (outcome.committedStub) preserveArtworkDraft(outcome.committedStub);
        announce(outcome.message);
        return;
      }
      play("success", { emphasis: "subtle" });
      const removed = persistDraft(null);
      setDraftState(null);
      setStatusMessage(outcome.summary);
      const message = removed ? outcome.summary : `${outcome.summary} ${removalWarning}`;
      announce(message);
      onApplied?.(message);
      onDone?.(removed ? undefined : removalWarning);
    } finally {
      setApplying(false);
    }
  };

  const handleRegenerate = async () => {
    if (!generation || busy || blockers.length > 0 || staleNotice || recoveryRequired) return;
    setApplyError(null);
    const vibeSel = activeDraft.selections.art_vibe;
    const vibe = typeof vibeSel === "string" && vibeSel ? vibeSel : remixVibe(curVersion.art.vibe);
    play("remix");
    const { started, op: genOp } = await generation.start({
      via: "sheet",
      vibe,
      fallback: "apply",
      run: remixProducer("sheet", vibe, vibeOf(vibe)),
    });
    if (!started) {
      setApplyError("An artwork generation is already running.");
      return;
    }
    setStatusMessage(genOp.message);
  };

  const activeQuestions = activeFollowUpQuestions(validSchema, activeDraft);
  const fieldErrors = draftCheck && !draftCheck.ok ? draftCheck.fieldErrors : {};
  const canApply = !!draftCheck?.ok && !busy && !staleNotice && !recoveryRequired;

  const renderControl = (c: Control) => {
    const cid = `${baseId}-${c.id}`;
    const value = activeDraft.selections[c.id] ?? c.default_value;
    const err = fieldErrors[c.id];
    const disabled = c.locked || busy || !!staleNotice || recoveryRequired;

    return (
      <div key={c.id} className={styles.control} data-control-id={c.id} data-locked={c.locked ? "true" : "false"}>
        <div className={styles.controlHead}>
          {c.kind === "multi_select" ? (
            <span className={styles.label}>{c.label}</span>
          ) : (
            <label htmlFor={cid} className={styles.label}>
              {c.label}
            </label>
          )}
          <span className={styles.badge}>
            {c.locked ? "Locked" : c.route === "artwork.edit" ? "New version" : "Composition"}
          </span>
        </div>

        {c.kind === "select" ? (
          <select
            id={cid}
            className={styles.select}
            disabled={disabled}
            value={String(value)}
            aria-invalid={err ? "true" : undefined}
            onChange={(e) => {
              const raw = e.target.value;
              updateSelection(c.id, c.value_type === "integer" ? Number(raw) : raw);
            }}
          >
            {(c.options ?? []).map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
        ) : null}

        {c.kind === "toggle" ? (
          <label className={styles.checkRow}>
            <input
              id={cid}
              type="checkbox"
              className={styles.checkbox}
              disabled={disabled}
              checked={Boolean(value)}
              onChange={(e) => updateSelection(c.id, e.target.checked)}
            />
            <span>{Boolean(value) ? "On" : "Off"}</span>
          </label>
        ) : null}

        {c.kind === "text" ? (
          <input
            id={cid}
            type="text"
            className={styles.input}
            disabled={disabled}
            maxLength={c.max_length}
            value={typeof value === "string" ? value : ""}
            aria-invalid={err ? "true" : undefined}
            onChange={(e) => updateSelection(c.id, e.target.value)}
          />
        ) : null}

        {c.kind === "range" ? (
          <div className={styles.rangeRow}>
            <input
              id={cid}
              type="range"
              className={styles.range}
              disabled={disabled}
              min={c.min}
              max={c.max}
              value={typeof value === "number" ? value : Number(c.default_value)}
              onChange={(e) => updateSelection(c.id, Number(e.target.value))}
            />
            <input
              type="number"
              aria-label={`${c.label} value`}
              className={styles.rangeNum}
              disabled={disabled}
              min={c.min}
              max={c.max}
              value={typeof value === "number" ? value : Number(c.default_value)}
              aria-invalid={err ? "true" : undefined}
              onChange={(e) => {
                const n = Number(e.target.value);
                updateSelection(c.id, Number.isFinite(n) ? Math.trunc(n) : 0);
              }}
            />
          </div>
        ) : null}

        {c.kind === "multi_select" ? (
          <fieldset className={styles.fieldset} disabled={disabled}>
            <legend className="visually-hidden">{c.label}</legend>
            {(c.options ?? []).length === 0 ? (
              <span className={styles.meta}>No selectable items on this stub.</span>
            ) : (
              (c.options ?? []).map((o) => {
                const list = Array.isArray(value) ? value : [];
                const val = String(o.value);
                const checked = list.includes(val);
                return (
                  <label key={val} className={styles.checkRow}>
                    <input
                      type="checkbox"
                      className={styles.checkbox}
                      checked={checked}
                      onChange={(e) => {
                        const next = e.target.checked ? [...list, val] : list.filter((x) => x !== val);
                        updateSelection(c.id, next);
                      }}
                    />
                    <span>{o.label}</span>
                  </label>
                );
              })
            )}
          </fieldset>
        ) : null}

        {err ? (
          <span className={styles.fieldError} role="alert">
            {err}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <section className={styles.panel} aria-label="Declarative design controls" data-testid="design-controls-panel">
      <div className={styles.headerRow}>
        <span className={styles.meta}>
          Schema {validSchema.schema_version} · Version {curVersion.id}
        </span>
        <span className={styles.meta}>{isDirty ? "Draft edits pending" : "Matches stub"}</span>
      </div>

      <div className={styles.banner}>
        <span>
          Draft edits stay local until you apply them. Applying never approves artwork or authorizes a purchase.
        </span>
      </div>

      {draftReadIssue ? (
        <div className={`${styles.banner} ${styles.bannerError}`} role="alert" data-testid="design-controls-draft-recovery">
          <span>{draftReadMessage(draftReadIssue)}</span>
          {draftReadIssue === "unavailable" ? (
            <PaperButton type="button" onClick={retryDraftRead}>Retry reading saved draft</PaperButton>
          ) : (
            <div>
              <PaperButton type="button" onClick={resetDraft}>
                Reset saved draft
              </PaperButton>
            </div>
          )}
        </div>
      ) : null}

      {storageIssue ? (
        <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
          <span>{storageIssue}</span>
          {storageRemovalFailed ? <PaperButton type="button" onClick={resetDraft}>Retry removing saved draft</PaperButton> : null}
        </div>
      ) : null}

      {staleNotice ? (
        <div className={`${styles.banner} ${styles.bannerError}`} role="alert" data-testid="design-controls-stale-notice">
          <span>{staleNotice}</span>
          <div>Saved selections<pre>{JSON.stringify(draftState?.draft.selections, null, 2)}</pre></div>
          <div>Saved answers<pre>{JSON.stringify(draftState?.draft.answers, null, 2)}</pre></div>
          <div>
            <PaperButton type="button" onClick={resetDraft}>
              Discard stale draft
            </PaperButton>
          </div>
        </div>
      ) : null}

      <div className={styles.list}>{validSchema.controls.map(renderControl)}</div>

      {activeQuestions.map((q) => {
        const qid = `${baseId}-q-${q.id}`;
        const ans = activeDraft.answers[q.id] ?? q.default_value;
        const qErr = fieldErrors[q.id];
        return (
          <div key={q.id} className={styles.control} data-question-id={q.id}>
            <div className={styles.controlHead}>
              <label htmlFor={qid} className={styles.label}>
                {q.label}
              </label>
              <span className={styles.badge}>{q.locked ? "Locked" : "Follow-up"}</span>
            </div>
            <select
              id={qid}
              className={styles.select}
              disabled={q.locked || busy || !!staleNotice || recoveryRequired}
              value={ans}
              onChange={(e) => updateAnswer(q.id, e.target.value)}
            >
              {q.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {qErr ? (
              <span className={styles.fieldError} role="alert">
                {qErr}
              </span>
            ) : null}
          </div>
        );
      })}

      {applyError ? (
        <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
          {applyError}
        </div>
      ) : null}

      {statusMessage ? (
        <div className={styles.banner} role="status">
          {statusMessage}
        </div>
      ) : null}

      {blockedNote ? (
        <div className={styles.banner} role="status">
          {blockedNote}
        </div>
      ) : null}

      {op ? (
        <div className={styles.banner} role="status" data-generation-phase={op.phase}>
          <span>
            Generation ({op.phase}): {op.message}
          </span>
          <div className={styles.actions}>
            {op.phase === "pending" ? (
              <PaperButton type="button" onClick={() => generation.cancel(op.runId)}>
                Cancel generation
              </PaperButton>
            ) : null}
            {op.phase === "ready" ? (
              <>
                <PaperButton type="button" onClick={() => generation.apply(op.runId)}>
                  Apply ready art
                </PaperButton>
                <TearLink type="button" onClick={() => generation.discard(op.runId)}>
                  Discard ready art
                </TearLink>
              </>
            ) : null}
            {(op.phase === "failed" || op.phase === "canceled" || op.phase === "interrupted") && generation.canRetry(op.runId) ? (
              <PaperButton type="button" onClick={() => void generation.retry(op.runId)?.catch(() => undefined)}>
                Retry generation
              </PaperButton>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className={styles.actions}>
        <PaperButton type="button" disabled={!canApply} onClick={() => void handleApply()}>
          {applying ? "Applying…" : "Apply design changes"}
        </PaperButton>
        {generation ? (
          <PaperButton
            type="button"
            disabled={busy || blockers.length > 0 || !!staleNotice || recoveryRequired}
            onClick={() => void handleRegenerate()}
          >
            {genBusy ? "Regenerating…" : "Regenerate art"}
          </PaperButton>
        ) : null}
        <TearLink type="button" disabled={!isDirty || busy || recoveryRequired} onClick={resetDraft}>
          Reset draft
        </TearLink>
      </div>
    </section>
  );
}
