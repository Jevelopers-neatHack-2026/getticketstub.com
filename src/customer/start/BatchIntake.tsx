"use client";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { PaperButton, Stamp, TearLink } from "@/customer/desk/Desk";
import { count, errorCode, flow } from "@/customer/flows/events";
import { failureCopy, researchEvent } from "@/customer/studio/research/client";
import { createBatchPasteOwnership } from "./batch-paste";
import {
  BATCH_LINK_LIMIT,
  existingStubForUrl,
  isMultiLinePaste,
  keepStubResult,
  parseBatchPaste,
  removeBatchRow,
  updateBatchRowText,
  withBatchRows,
  type BatchRow,
  type BatchSummary,
} from "./make";
import s from "./StudioStart.module.css";

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");
const freshId = () => Math.random().toString(36).slice(2, 10);

type EntrySurface = "home" | "make";

function batchCounts(rows: BatchRow[]) {
  let done = 0;
  let reopened = 0;
  let failed = 0;
  let queued = 0;
  let researching = 0;
  for (const r of rows) {
    if (r.status === "done") done++;
    else if (r.status === "reopened") reopened++;
    else if (r.status === "failed") failed++;
    else if (r.status === "queued") queued++;
    else if (r.status === "researching") researching++;
  }
  return { done, reopened, failed, queued, researching };
}

function rowStatusLabel(row: BatchRow): string {
  switch (row.status) {
    case "valid":
      return row.existingOnWall ? "Already on wall" : "Ready";
    case "invalid":
      return "Needs fixing";
    case "queued":
      return "Queued";
    case "researching":
      return "Researching…";
    case "done":
      return "Added";
    case "reopened":
      return "Reopened";
    case "failed":
      return "Failed";
  }
}

export function BatchIntake(props: {
  entry: EntrySurface;
  titleId: string;
  initialSummary: BatchSummary | null;
  initialRawText?: string;
  onExitBatch: () => void;
}) {
  const { entry, titleId, onExitBatch } = props;
  const router = useRouter();
  const textareaId = useId();
  const noteId = useId();
  const listHeadingId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeRef = useRef(true);
  const runningRef = useRef(false);
  const duplicateNoticeRef = useRef("");
  const pasteOwnershipRef = useRef<ReturnType<typeof createBatchPasteOwnership> | null>(null);
  if (pasteOwnershipRef.current == null) {
    pasteOwnershipRef.current = createBatchPasteOwnership();
  }

  const [rawText, setRawText] = useState(props.initialRawText ?? "");
  const [summary, setSummary] = useState<BatchSummary | null>(props.initialSummary);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [batchDone, setBatchDone] = useState(false);
  const [announceText, setAnnounceText] = useState<string>(() => {
    if (!props.initialSummary) return "Multi-link mode. Paste one event link per line.";
    const { rows, validCount, invalidCount, duplicateCount, overLimit } = props.initialSummary;
    if (overLimit) return `Pasted ${rows.length} links. Remove ${rows.length - BATCH_LINK_LIMIT} to stay within the ${BATCH_LINK_LIMIT}-link limit.`;
    const parts = [`${validCount} ready`];
    if (invalidCount > 0) parts.push(`${invalidCount} ${invalidCount === 1 ? "line needs" : "lines need"} fixing`);
    if (duplicateCount > 0) parts.push(`${duplicateCount} ${duplicateCount === 1 ? "duplicate" : "duplicates"} removed`);
    return parts.join(", ") + ".";
  });

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      pasteOwnershipRef.current?.invalidate();
    };
  }, []);

  useEffect(() => {
    if (!props.initialSummary) textareaRef.current?.focus();
  }, [props.initialSummary]);

  const parseAndShow = (text: string, via: "button" | "field" | "manual") => {
    duplicateNoticeRef.current = "";
    const trimmed = text.trim();
    if (!trimmed) {
      flow("intake_invalid", { entry, reason: "empty" });
      setAnnounceText("Paste at least one event link first.");
      textareaRef.current?.focus();
      return;
    }
    const parsed = parseBatchPaste(text);
    setSummary(parsed);
    setRawText(text);
    setBatchDone(false);
    setEditingId(null);
    flow("intake_batch_paste", {
      entry,
      via,
      line_count: count(parsed.lineCount),
      valid_count: count(parsed.validCount),
      invalid_count: count(parsed.invalidCount),
      duplicate_count: count(parsed.duplicateCount),
      existing_count: count(parsed.existingCount),
      over_limit: parsed.overLimit,
    });
    if (parsed.overLimit) {
      setAnnounceText(`Pasted ${parsed.rows.length} links. Remove ${parsed.rows.length - BATCH_LINK_LIMIT} to stay within the ${BATCH_LINK_LIMIT}-link limit.`);
    } else {
      const msgParts = [`${parsed.validCount} ready`];
      if (parsed.invalidCount > 0) msgParts.push(`${parsed.invalidCount} ${parsed.invalidCount === 1 ? "line needs" : "lines need"} fixing`);
      if (parsed.duplicateCount > 0) msgParts.push(`${parsed.duplicateCount} ${parsed.duplicateCount === 1 ? "duplicate" : "duplicates"} removed`);
      setAnnounceText(msgParts.join(", ") + ".");
    }
  };

  const pasteIntoTextarea = async () => {
    const ownership = pasteOwnershipRef.current!;
    const requestId = ownership.begin();
    try {
      const text = await navigator.clipboard.readText();
      if (!ownership.isActive(requestId)) return;
      if (!text.trim()) {
        flow("intake_paste", { entry, via: "button", result: "empty" });
        setAnnounceText("Your clipboard is empty. Copy your event links first.");
        textareaRef.current?.focus();
        return;
      }
      flow("intake_paste", { entry, via: "button", result: "success" });
      parseAndShow(text, "button");
    } catch {
      if (!ownership.isActive(requestId)) return;
      flow("intake_paste", { entry, via: "button", result: "denied" });
      setAnnounceText("Your browser won't let us read the clipboard. Paste directly into the box.");
      textareaRef.current?.focus();
    }
  };

  const handleRowChange = (rowId: string, nextValue: string) => {
    duplicateNoticeRef.current = "";
    setEditingId(rowId);
    setSummary((prev) => (prev ? updateBatchRowText(prev, rowId, nextValue, { commitDuplicates: false }) : prev));
  };

  const commitRowEdit = (rowId: string) => {
    setEditingId(null);
    if (!summary) return;
    const currentRow = summary.rows.find((r) => r.id === rowId);
    const next = updateBatchRowText(summary, rowId, currentRow?.originalText ?? "", { commitDuplicates: true });
    setSummary(next);
    const row = next.rows.find((r) => r.id === rowId);
    const removed = summary.rows.find((r) => !next.rows.some((kept) => kept.id === r.id));
    if (removed) {
      const kept = next.rows.find((r) => r.dedupeKey && r.dedupeKey === (removed.id === rowId ? currentRow?.dedupeKey : row?.dedupeKey));
      duplicateNoticeRef.current = `Line ${removed.lineNumber} removed as a duplicate${kept ? ` of line ${kept.lineNumber}` : ""}. `;
      setAnnounceText(`${duplicateNoticeRef.current}${next.validCount} ${next.validCount === 1 ? "link" : "links"} ready.`);
    } else if (row?.status === "valid") {
      duplicateNoticeRef.current = "";
      setAnnounceText(`Line ${row.lineNumber} is valid. ${next.validCount} ${next.validCount === 1 ? "link" : "links"} ready.`);
    } else {
      duplicateNoticeRef.current = "";
      setAnnounceText(`Line ${row?.lineNumber ?? currentRow?.lineNumber}: ${row?.errorMessage ?? "Invalid link."}`);
    }
  };

  const handleRemoveRow = (rowId: string) => {
    if (!summary) return;
    duplicateNoticeRef.current = "";
    const target = summary.rows.find((r) => r.id === rowId);
    const next = removeBatchRow(summary, rowId);
    if (next.rows.length === 0) {
      setSummary(null);
      setRawText("");
      setBatchDone(false);
      setEditingId(null);
      setAnnounceText("All links removed. Paste links or switch back to a single link.");
      return;
    }
    setSummary(next);
    if (editingId === rowId) setEditingId(null);
    setAnnounceText(
      target
        ? `Removed line ${target.lineNumber}. ${next.validCount} ${next.validCount === 1 ? "link" : "links"} ready.`
        : `${next.validCount} ${next.validCount === 1 ? "link" : "links"} ready.`,
    );
  };

  const runQueue = async (targetIds: string[], isRetry: boolean) => {
    if (runningRef.current || !summary) return;
    // Commit any unblurred inline edits first so duplicates collapse cleanly before dispatch.
    let committed = summary;
    if (editingId) {
      const editedRow = summary.rows.find((r) => r.id === editingId);
      if (editedRow) committed = updateBatchRowText(summary, editingId, editedRow.originalText, { commitDuplicates: true });
    }
    setEditingId(null);
    const removed = summary.rows.find((r) => !committed.rows.some((kept) => kept.id === r.id));
    const edited = summary.rows.find((r) => r.id === editingId);
    const kept = removed && committed.rows.find((r) => r.dedupeKey && r.dedupeKey === edited?.dedupeKey);
    const duplicateNotice = removed ? `Line ${removed.lineNumber} removed as a duplicate${kept ? ` of line ${kept.lineNumber}` : ""}. ` : duplicateNoticeRef.current;
    duplicateNoticeRef.current = "";

    if (committed.overLimit) {
      setSummary(committed);
      setAnnounceText(`${duplicateNotice}Remove ${committed.rows.length - BATCH_LINK_LIMIT} links before starting.`);
      return;
    }

    const targets = committed.rows.filter((r) => isRetry ? targetIds.includes(r.id) && r.status === "failed" : r.status === "valid" && !r.duplicateOfLine);
    if (targets.length === 0) {
      setSummary(committed);
      if (duplicateNotice) setAnnounceText(`${duplicateNotice}No links ready.`);
      return;
    }

    const targetSet = new Set(targets.map((r) => r.id));
    if (!isRetry) {
      const allExisting = targets.every((r) => !!existingStubForUrl(r.dedupeKey ?? r.normalizedUrl ?? ""));
      flow("intake_submit", { entry, input_source: "link", result: allExisting ? "reopened" : "accepted" });
    }

    runningRef.current = true;
    setRunning(true);
    setBatchDone(false);
    setSummary(withBatchRows(committed, committed.rows.map((r) => (targetSet.has(r.id) ? { ...r, status: "queued", errorMessage: undefined, errorCode: undefined } : r))));
    setAnnounceText(`${duplicateNotice}Starting ${targets.length} ${targets.length === 1 ? "link" : "links"}…`);

    let created = 0;
    let reopened = 0;
    let failed = 0;

    const patchRow = (rowId: string, patch: Partial<BatchRow>) => {
      if (!activeRef.current) return;
      setSummary((prev) => (prev ? withBatchRows(prev, prev.rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r))) : prev));
    };

    for (const row of targets) {
      if (!activeRef.current) break;
      const url = row.normalizedUrl;
      if (!url) continue;

      // Re-check wall immediately before research so existing stubs are reopened without re-fetching.
      const existing = existingStubForUrl(row.dedupeKey ?? url);
      if (existing) {
        reopened++;
        patchRow(row.id, {
          status: "reopened",
          existingOnWall: true,
          stubId: existing.id,
          stubTitle: existing.event.title,
        });
        continue;
      }

      patchRow(row.id, { status: "researching" });
      flow("creation_start", { entry, input_source: "link" });
      try {
        const event = await researchEvent({ url });
        if (!activeRef.current) break;
        const kept = keepStubResult(event, freshId());
        flow("creation_complete", {
          entry,
          input_source: "link",
          result: kept.created ? "created" : "reopened",
          storage: kept.stored ? "ok" : "failed",
        });
        if (!kept.stored) {
          failed++;
          patchRow(row.id, {
            status: "failed",
            errorCode: "storage_unavailable",
            errorMessage: "Your browser wouldn't save that stub to the wall. Free up space and retry.",
          });
          continue;
        }
        if (kept.created) created++;
        else reopened++;
        patchRow(row.id, {
          status: kept.created ? "done" : "reopened",
          stubId: kept.id,
          stubTitle: event.title,
          errorMessage: undefined,
          errorCode: undefined,
        });
      } catch (err) {
        if (!activeRef.current) break;
        const code = errorCode(err);
        flow("creation_error", { entry, input_source: "link", error_code: code });
        failed++;
        patchRow(row.id, {
          status: "failed",
          errorCode: code,
          errorMessage: failureCopy(err, "We couldn't read that link."),
        });
      }
    }

    if (!activeRef.current) return;
    runningRef.current = false;
    setRunning(false);
    setBatchDone(true);

    flow("intake_batch_complete", {
      entry,
      total_count: count(targets.length),
      created_count: count(created),
      reopened_count: count(reopened),
      failed_count: count(failed),
      is_retry: isRetry,
    });

    const outcomeParts: string[] = [];
    if (created > 0) outcomeParts.push(`${created} added`);
    if (reopened > 0) outcomeParts.push(`${reopened} reopened`);
    if (failed > 0) outcomeParts.push(`${failed} failed`);
    setAnnounceText(`${duplicateNotice}${outcomeParts.length ? `Batch complete: ${outcomeParts.join(", ")}.` : "Batch complete."}`);
  };

  const startBatch = () => {
    if (!summary) return;
    const validIds = summary.rows.filter((r) => r.status === "valid" && !r.duplicateOfLine).map((r) => r.id);
    void runQueue(validIds, false);
  };

  const retryRow = (rowId: string) => {
    void runQueue([rowId], true);
  };

  const retryAllFailed = () => {
    if (!summary) return;
    const failedIds = summary.rows.filter((r) => r.status === "failed").map((r) => r.id);
    void runQueue(failedIds, true);
  };

  const counts = summary ? batchCounts(summary.rows) : null;
  const totalRun = counts ? counts.done + counts.reopened + counts.failed + counts.queued + counts.researching : 0;
  const finishedCount = counts ? counts.done + counts.reopened + counts.failed : 0;
  const hasStarted = totalRun > 0;
  const hasSucceeded = counts ? counts.done + counts.reopened > 0 : false;

  return (
    <div className={s.entry}>
      <h2 id={titleId} className={s.title}>
        Paste several links. We design each stub.
      </h2>
      <p className={s.lede}>
        Add one event link per line (up to {BATCH_LINK_LIMIT} per batch). Valid links land on your wall one by one.
      </p>

      {!summary ? (
        <>
          <form
            className={s.ticketWrap}
            onSubmit={(e) => {
              e.preventDefault();
              pasteOwnershipRef.current?.invalidate();
              parseAndShow(rawText, "manual");
            }}
          >
            <div className={cx(s.ticket, s.batchTicket)}>
              <div className={s.main}>
                <p className={s.admit}>Batch intake</p>
                <label htmlFor={textareaId} className={cx("desk-label", s.linkLabel)}>
                  Event links (one per line)
                </label>
                <textarea
                  ref={textareaRef}
                  id={textareaId}
                  className={s.inkArea}
                  rows={4}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder={"ticketmaster.com/event/1\nticketmaster.com/event/2"}
                  value={rawText}
                  aria-describedby={announceText ? noteId : undefined}
                  onChange={(e) => {
                    pasteOwnershipRef.current?.invalidate();
                    setRawText(e.target.value);
                  }}
                  onPaste={(e) => {
                    pasteOwnershipRef.current?.invalidate();
                    const pasted = e.clipboardData.getData("text");
                    if (isMultiLinePaste(pasted) && !rawText.trim()) {
                      e.preventDefault();
                      flow("intake_paste", { entry, via: "field", result: "success" });
                      parseAndShow(pasted, "field");
                    }
                  }}
                />
              </div>
              <div className={s.tearOff}>
                <span className={s.no} aria-hidden="true">
                  Max {BATCH_LINK_LIMIT}
                </span>
                <PaperButton type="button" className={s.paste} onClick={pasteIntoTextarea}>
                  Paste
                </PaperButton>
              </div>
            </div>
            <span className={s.slot} aria-hidden="true" />
          </form>

          <p id={noteId} className={s.note} data-announce>
            {announceText}
          </p>

          <div className={s.batchActions}>
            <Stamp type="button" onClick={() => { pasteOwnershipRef.current?.invalidate(); parseAndShow(rawText, "manual"); }}>
              Check links
            </Stamp>
            <TearLink type="button" className={s.modeLink} onClick={() => { pasteOwnershipRef.current?.invalidate(); onExitBatch(); }}>
              Back to single link
            </TearLink>
          </div>
        </>
      ) : (
        <div className={s.batchPanel}>
          <div className={s.batchMeta} aria-labelledby={listHeadingId}>
            <span id={listHeadingId} className={cx("desk-label", s.batchCount)}>
              {summary.rows.length} {summary.rows.length === 1 ? "link" : "links"} · max {BATCH_LINK_LIMIT}
            </span>
            {summary.duplicateCount > 0 ? (
              <span className={s.batchPill}>
                {summary.duplicateCount} {summary.duplicateCount === 1 ? "duplicate" : "duplicates"} removed
              </span>
            ) : null}
            {summary.existingCount > 0 ? (
              <span className={s.batchPill}>{summary.existingCount} already on wall</span>
            ) : null}
          </div>

          {hasStarted && counts ? (
            <div className={s.batchProgress}>
              <progress
                className={s.progressBar}
                value={finishedCount}
                max={totalRun}
                aria-label="Overall batch progress"
              />
              <p className={s.progressText}>
                {running
                  ? `Adding links: ${finishedCount} of ${totalRun} finished`
                  : `Finished: ${counts.done} added, ${counts.reopened} reopened, ${counts.failed} failed`}
              </p>
            </div>
          ) : null}

          {summary.overLimit ? (
            <p className={s.batchError} role="status" data-announce>
              You pasted {summary.rows.length} links. The limit is {BATCH_LINK_LIMIT} links per batch — remove{" "}
              {summary.rows.length - BATCH_LINK_LIMIT}{" "}
              {summary.rows.length - BATCH_LINK_LIMIT === 1 ? "link" : "links"} to continue.
            </p>
          ) : null}

          <p id={noteId} className={s.note} data-announce>
            {announceText}
          </p>

          <ol className={s.batchList} aria-label="Pasted event links">
            {summary.rows.map((row) => {
              const rowInputId = `${textareaId}-row-${row.id}`;
              const rowErrId = `${textareaId}-err-${row.id}`;
              const isPendingRow = row.status === "valid" || row.status === "invalid";
              const isEditing = isPendingRow && !running && (editingId === row.id || row.status === "invalid");
              return (
                <li key={row.id} className={cx(s.batchRow, row.status === "invalid" && s.batchRowInvalid, row.status === "failed" && s.batchRowFailed)}>
                  <div className={s.rowHeader}>
                    <span className={s.rowLine}>Line {row.lineNumber}</span>
                    <span className={cx(s.rowBadge, s[`badge_${row.status}`])}>{rowStatusLabel(row)}</span>
                  </div>

                  <div className={s.rowBody}>
                    {isEditing ? (
                      <div className={s.rowEditWrap}>
                        <label htmlFor={rowInputId} className="visually-hidden">
                          Line {row.lineNumber} link
                        </label>
                        <input
                          id={rowInputId}
                          type="text"
                          inputMode="url"
                          autoComplete="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          className={s.rowInput}
                          value={row.originalText}
                          aria-invalid={row.status === "invalid" ? true : undefined}
                          aria-describedby={row.status === "invalid" || row.duplicateOfLine ? rowErrId : undefined}
                          onFocus={() => setEditingId(row.id)}
                          onChange={(e) => handleRowChange(row.id, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitRowEdit(row.id);
                            }
                          }}
                          onBlur={() => commitRowEdit(row.id)}
                        />
                        {row.status === "invalid" ? (
                          <p id={rowErrId} className={s.rowError}>
                            {row.errorMessage}
                          </p>
                        ) : row.duplicateOfLine ? (
                          <p id={rowErrId} className={s.rowMeta}>
                            Matches line {row.duplicateOfLine} — will collapse to one link.
                          </p>
                        ) : null}
                      </div>
                    ) : (
                      <>
                        <p className={s.rowUrl}>{row.normalizedUrl ?? row.originalText}</p>
                        {row.stubTitle ? <p className={s.rowMeta}>{row.stubTitle}</p> : null}
                        {row.existingOnWall && row.status === "valid" ? (
                          <p className={s.rowMeta}>Already on your wall — will reopen without researching again.</p>
                        ) : null}
                        {row.status === "failed" && row.errorMessage ? (
                          <p className={s.rowError}>{row.errorMessage}</p>
                        ) : null}
                      </>
                    )}
                  </div>

                  <div className={s.rowActions}>
                    {isPendingRow && !running ? (
                      <>
                        {isEditing ? (
                          <PaperButton
                            type="button"
                            className={s.rowBtn}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => commitRowEdit(row.id)}
                            aria-label={`Apply line ${row.lineNumber}`}
                          >
                            Apply
                          </PaperButton>
                        ) : (
                          <PaperButton
                            type="button"
                            className={s.rowBtn}
                            onClick={() => setEditingId(row.id)}
                            aria-label={`Edit line ${row.lineNumber}`}
                          >
                            Edit
                          </PaperButton>
                        )}
                        <PaperButton
                          type="button"
                          className={s.rowBtn}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => handleRemoveRow(row.id)}
                          aria-label={`Remove line ${row.lineNumber}`}
                        >
                          Remove
                        </PaperButton>
                      </>
                    ) : null}

                    {(row.status === "done" || row.status === "reopened") && row.stubId ? (
                      <PaperButton
                        type="button"
                        className={s.rowBtn}
                        onClick={() => router.push(`/studio/${row.stubId}`)}
                        aria-label={`Open stub for line ${row.lineNumber}`}
                      >
                        Open stub
                      </PaperButton>
                    ) : null}

                    {row.status === "failed" ? (
                      <PaperButton
                        type="button"
                        className={s.rowBtn}
                        disabled={running}
                        onClick={() => retryRow(row.id)}
                        aria-label={`Retry line ${row.lineNumber}`}
                      >
                        Retry
                      </PaperButton>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>

          <div className={s.batchActions}>
            {summary.validCount > 0 || !batchDone ? (
              <Stamp
                type="button"
                disabled={running || summary.validCount === 0 || summary.overLimit}
                onClick={startBatch}
              >
                {running
                  ? "Adding links…"
                  : summary.validCount > 0
                    ? `Add ${summary.validCount} ${summary.validCount === 1 ? "link" : "links"}`
                    : "Add links"}
              </Stamp>
            ) : null}

            {!running && counts && counts.failed > 0 ? (
              <Stamp type="button" onClick={retryAllFailed}>
                Retry failed ({counts.failed})
              </Stamp>
            ) : null}

            {!running && hasSucceeded ? (
              <PaperButton type="button" onClick={() => router.push("/wall")}>
                Open your wall
              </PaperButton>
            ) : null}

            {!running ? (
              <>
                <PaperButton
                  type="button"
                  onClick={() => {
                    pasteOwnershipRef.current?.invalidate();
                    setSummary(null);
                    setRawText("");
                    setBatchDone(false);
                    setEditingId(null);
                    setAnnounceText("Paste a new list of links, one per line.");
                  }}
                >
                  Paste new list
                </PaperButton>
                <TearLink type="button" className={s.modeLink} onClick={() => { pasteOwnershipRef.current?.invalidate(); onExitBatch(); }}>
                  Back to single link
                </TearLink>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
