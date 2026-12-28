"use client";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useId, useRef, useState } from "react";
import { PaperButton, Stamp, TearLink } from "@/customer/desk/Desk";
import { openSignIn } from "@/customer/account/signin";
import { useAccount } from "@/customer/account/useAccount";
import { researchEvent } from "@/customer/studio/research/client";
import { loadWall } from "@/customer/studio/store";
import { EDITIONS, MATERIALS, type Edition, type Material } from "@/customer/studio/types";
import {
  buildMailReviewBatch,
  cancelQueuedRows,
  markBatchQueued,
  patchBatchRow,
  resolveMailCandidateEvent,
  retryableRowIds,
  saveMailCandidateStub,
  setAllMailSelection,
  toggleMailCandidate,
  updateMailCandidate,
  type MailBatchPreferences,
  type MailCandidate,
  type MailRange,
  type MailReviewBatch,
  type RawMailCandidate,
} from "./mail-intake";
import s from "./StudioStart.module.css";

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");
const freshId = () => Math.random().toString(36).slice(2, 10);

const RANGES: { id: MailRange; label: string }[] = [
  { id: "30d", label: "Last 30 days" },
  { id: "90d", label: "Last 90 days" },
  { id: "1y", label: "Last year" },
  { id: "all", label: "All history" },
];

interface ConnectionView {
  connected: boolean;
  provider: string;
  scope: string;
  connectedAt: string | null;
  retentionNotice: string;
}

interface ScanReply {
  candidates: RawMailCandidate[];
  scannedMessages: number;
  excludedUnrelated: number;
  totalMatchedMessages: number;
  nextCursor: string | null;
  partial: boolean;
  scanLimitReached: boolean;
  completenessNote: string;
}

function statusLabel(row: MailCandidate): string {
  switch (row.status) {
    case "ready":
      return row.existingStubId ? "Already on wall" : "Ready";
    case "needs_review":
      return "Needs review";
    case "unsupported":
      return "Unsupported";
    case "queued":
      return "Queued";
    case "processing":
      return "Creating…";
    case "completed":
      return "Created";
    case "reopened":
      return "Reopened";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
  }
}

function batchCounts(rows: MailCandidate[]) {
  let completed = 0;
  let reopened = 0;
  let failed = 0;
  let cancelled = 0;
  let queued = 0;
  let processing = 0;
  for (const r of rows) {
    if (r.status === "completed") completed++;
    else if (r.status === "reopened") reopened++;
    else if (r.status === "failed") failed++;
    else if (r.status === "cancelled") cancelled++;
    else if (r.status === "queued") queued++;
    else if (r.status === "processing") processing++;
  }
  return { completed, reopened, failed, cancelled, queued, processing };
}

export function EmailScanIntake(props: {
  titleId: string;
  onExit: () => void;
}) {
  const { titleId, onExit } = props;
  const router = useRouter();
  const { status: accountStatus, account } = useAccount();
  const accountId = account?.id;
  const rangeId = useId();
  const editionId = useId();
  const materialId = useId();
  const noteId = useId();
  const activeRef = useRef(true);
  const sessionRef = useRef(0);
  const cancelRequestedRef = useRef(false);
  const runningRef = useRef(false);

  const [conn, setConn] = useState<ConnectionView | null>(null);
  const [range, setRange] = useState<MailRange>("90d");
  const [prefs, setPrefs] = useState<MailBatchPreferences>({ edition: "researched", material: "card" });
  const [scanMeta, setScanMeta] = useState<Omit<ScanReply, "candidates"> | null>(null);
  const [batch, setBatch] = useState<MailReviewBatch | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{ title: string; dateISO: string; venue: string; seat: string }>({
    title: "",
    dateISO: "",
    venue: "",
    seat: "",
  });
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [recovery, setRecovery] = useState<{ code: string; message: string } | null>(null);
  const [announceText, setAnnounceText] = useState("Connect the read-only demo mailbox to scan for ticket confirmations.");

  useLayoutEffect(() => {
    const session = sessionRef;
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      session.current++;
    };
  }, []);

  const clearSession = () => {
    sessionRef.current++;
    runningRef.current = false;
    cancelRequestedRef.current = false;
    setBusy(false);
    setRunning(false);
    setBatch(null);
    setScanMeta(null);
    setEditingId(null);
    setEditDraft({ title: "", dateISO: "", venue: "", seat: "" });
    setRecovery(null);
    setAnnounceText("Connect the read-only demo mailbox to scan for ticket confirmations.");
  };

  const readConnection = (current: () => boolean) => {
    void fetch("/api/mail-intake", { credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as ConnectionView;
        if (current()) setConn(data);
      })
      .catch(() => {});
  };

  useLayoutEffect(() => {
    clearSession();
    setConn(null);
    if (accountStatus !== "in") return;
    let live = true;
    const generation = sessionRef;
    const session = generation.current;
    readConnection(() => live && activeRef.current && sessionRef.current === session);
    return () => {
      live = false;
      generation.current++;
    };
  }, [accountStatus, accountId]);

  const callMailApi = async <T,>(method: "POST" | "DELETE", body?: unknown): Promise<T | null> => {
    const session = sessionRef.current;
    const current = () => activeRef.current && sessionRef.current === session;
    setBusy(true);
    setRecovery(null);
    try {
      const res = await fetch("/api/mail-intake", {
        method,
        credentials: "same-origin",
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
      if (!current()) return null;
      if (!res.ok || !data) {
        const code = data?.error?.code ?? "unavailable";
        const message = data?.error?.message ?? "We couldn't reach your mailbox connector right now.";
        if (code === "unauthorized" || code === "expired") {
          clearSession();
          setConn((prev) => (prev ? { ...prev, connected: false } : prev));
        }
        setRecovery({ code, message });
        setAnnounceText(message);
        return null;
      }
      return data;
    } catch {
      if (!current()) return null;
      const message = "We couldn't reach the mailbox service. Try again in a moment.";
      setRecovery({ code: "network", message });
      setAnnounceText(message);
      return null;
    } finally {
      if (current()) setBusy(false);
    }
  };

  const connect = async () => {
    const session = ++sessionRef.current;
    const res = await callMailApi<ConnectionView>("POST", { action: "connect", provider: "mock_gmail" });
    if (!activeRef.current || sessionRef.current !== session) return;
    if (!res) {
      readConnection(() => activeRef.current && sessionRef.current === session);
      return;
    }
    clearSession();
    setConn(res);
    setAnnounceText("Connected read-only demo mailbox. Choose a scan range and scan for tickets.");
  };

  const disconnect = async () => {
    const session = ++sessionRef.current;
    const res = await callMailApi<{ connected: false; revoked: true }>("DELETE");
    if (!res || !activeRef.current || sessionRef.current !== session) return;
    clearSession();
    setConn((prev) => (prev ? { ...prev, connected: false, connectedAt: null } : null));
    setAnnounceText("Mailbox disconnected and access revoked.");
  };

  const scan = async (cursor?: string | null) => {
    const session = sessionRef.current;
    const res = await callMailApi<ScanReply>("POST", {
      action: "scan",
      range,
      ...(cursor ? { cursor } : {}),
    });
    if (!res || !activeRef.current || sessionRef.current !== session) return;
    const wall = loadWall();
    const nextBatch = buildMailReviewBatch(res.candidates, wall, cursor ? batch : null);
    setBatch(nextBatch);
    setScanMeta({
      scannedMessages: res.scannedMessages,
      excludedUnrelated: res.excludedUnrelated,
      totalMatchedMessages: res.totalMatchedMessages,
      nextCursor: res.nextCursor,
      partial: res.partial,
      scanLimitReached: res.scanLimitReached,
      completenessNote: res.completenessNote,
    });
    setAnnounceText(res.completenessNote);
  };

  const startEditing = (row: MailCandidate) => {
    setEditingId(row.id);
    setEditDraft({
      title: row.title,
      dateISO: row.dateISO ?? "",
      venue: row.venue ?? "",
      seat: row.seat ?? "",
    });
  };

  const saveEdit = (id: string) => {
    if (!batch) return;
    const next = updateMailCandidate(batch, id, editDraft);
    setBatch(next);
    setEditingId(null);
    const updated = next.rows.find((r) => r.id === id);
    if (updated?.status === "ready") {
      setAnnounceText(`Updated ${updated.title}. Ready for batch creation.`);
    } else if (updated?.uncertaintyReason) {
      setAnnounceText(updated.uncertaintyReason);
    }
  };

  const executeBatch = async (targetIds: string[]) => {
    if (!batch || runningRef.current || targetIds.length === 0) return;
    const session = sessionRef.current;
    const current = () => activeRef.current && sessionRef.current === session;
    runningRef.current = true;
    cancelRequestedRef.current = false;
    setRunning(true);
    setBatch((prev) => (prev ? markBatchQueued(prev, targetIds) : prev));
    setAnnounceText(`Creating ${targetIds.length} ${targetIds.length === 1 ? "stub" : "stubs"}…`);

    const targetSet = new Set(targetIds);
    const snapshotRows = batch.rows.filter((r) => targetSet.has(r.id));

    for (const row of snapshotRows) {
      if (!current() || cancelRequestedRef.current) {
        if (current()) {
          setBatch((prev) => (prev ? cancelQueuedRows(prev) : prev));
        }
        break;
      }

      const wall = loadWall();
      const existingMatch = row.existingStubId ? wall.find((s) => s.id === row.existingStubId) : undefined;
      if (existingMatch) {
        setBatch((prev) =>
          prev ? patchBatchRow(prev, row.id, { status: "reopened", stubId: existingMatch.id }) : prev,
        );
        continue;
      }

      setBatch((prev) => (prev ? patchBatchRow(prev, row.id, { status: "processing" }) : prev));
      try {
        const event = await resolveMailCandidateEvent(row, researchEvent);
        if (!current()) break;
        const saved = saveMailCandidateStub(event, freshId(), prefs);
        if (!saved.stored) {
          setBatch((prev) =>
            prev
              ? patchBatchRow(prev, row.id, {
                  status: "failed",
                  errorCode: "storage_unavailable",
                  errorMessage: "Browser storage refused to save this stub. Free up space and retry.",
                })
              : prev,
          );
          continue;
        }
        setBatch((prev) =>
          prev
            ? patchBatchRow(prev, row.id, {
                status: saved.created ? "completed" : "reopened",
                stubId: saved.id,
                errorCode: undefined,
                errorMessage: undefined,
              })
            : prev,
        );
      } catch (err) {
        if (!current()) break;
        setBatch((prev) =>
          prev
            ? patchBatchRow(prev, row.id, {
                status: "failed",
                errorCode: "unavailable",
                errorMessage: err instanceof Error && err.message ? err.message : "Could not create this stub.",
              })
            : prev,
        );
      }
    }

    if (!current()) return;
    runningRef.current = false;
    setRunning(false);
    setAnnounceText(cancelRequestedRef.current ? "Batch cancelled. Completed stubs remain saved." : "Batch complete.");
  };

  const selectedReadyIds = batch ? batch.rows.filter((r) => r.status === "ready" && r.selected).map((r) => r.id) : [];
  const selectableCount = batch ? batch.rows.filter((r) => r.status === "ready").length : 0;
  const retryIds = batch ? retryableRowIds(batch) : [];
  const counts = batch ? batchCounts(batch.rows) : null;
  const totalRun = counts ? counts.completed + counts.reopened + counts.failed + counts.cancelled + counts.queued + counts.processing : 0;
  const finishedCount = counts ? counts.completed + counts.reopened + counts.failed + counts.cancelled : 0;
  const hasSucceeded = counts ? counts.completed + counts.reopened > 0 : false;

  return (
    <div className={s.entry}>
      <h2 id={titleId} className={s.title}>
        Scan email for tickets. Create stubs in one batch.
      </h2>
      <p className={s.lede}>
        Connect the read-only demo mailbox (`mock_gmail`), review discovered tickets, and turn selected shows into stubs.
      </p>

      {accountStatus !== "in" ? (
        <div className={s.batchPanel}>
          <p className={s.rowMeta}>
            Mailbox connections belong to your signed-in account so credentials stay on the server and never live in browser storage.
          </p>
          <div className={s.batchActions}>
            <Stamp type="button" onClick={() => openSignIn({ reason: "save" })}>
              Sign in to connect mailbox
            </Stamp>
            <TearLink type="button" className={s.modeLink} onClick={onExit}>
              Back to single link
            </TearLink>
          </div>
        </div>
      ) : (
        <div className={s.batchPanel}>
          <div className={s.batchMeta}>
            <span className={s.batchPill}>Provider: Mock Gmail (demo)</span>
            <span className={s.batchPill}>Scope: mail.tickets.readonly</span>
            <span className={s.batchPill}>{conn?.connected ? "Connected" : "Disconnected"}</span>
          </div>

          <p className={s.rowMeta}>
            {conn?.retentionNotice ??
              "Read-only demo connector. Credentials stay on the server; raw emails and admission barcodes are never stored, logged, or sent to the browser."}
          </p>

          <div className={s.mailControls}>
            {!conn?.connected ? (
              <Stamp type="button" disabled={busy} onClick={connect}>
                {busy ? "Connecting…" : "Connect demo mailbox"}
              </Stamp>
            ) : (
              <>
                <label htmlFor={rangeId} className="desk-label">
                  Scan range
                </label>
                <select
                  id={rangeId}
                  className={s.mailSelect}
                  value={range}
                  disabled={busy || running}
                  onChange={(e) => setRange(e.target.value as MailRange)}
                >
                  {RANGES.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <Stamp type="button" disabled={busy || running} onClick={() => void scan(null)}>
                  {busy ? "Scanning…" : "Scan mailbox"}
                </Stamp>
                <PaperButton type="button" className={s.rowBtn} disabled={busy || running} onClick={disconnect}>
                  Disconnect
                </PaperButton>
              </>
            )}
          </div>

          {recovery ? (
            <p className={s.batchError} role="alert" data-announce>
              {recovery.message}
            </p>
          ) : null}

          {scanMeta ? (
            <p className={scanMeta.partial ? s.batchError : s.rowMeta} role="status">
              {scanMeta.completenessNote}
            </p>
          ) : null}

          {batch ? (
            <>
              <div className={s.batchMeta}>
                <span className={cx("desk-label", s.batchCount)}>
                  {batch.rows.length} {batch.rows.length === 1 ? "candidate" : "candidates"} · max {batch.limit}
                </span>
                {batch.duplicateCount > 0 ? (
                  <span className={s.batchPill}>{batch.duplicateCount} duplicates collapsed</span>
                ) : null}
                {batch.existingCount > 0 ? (
                  <span className={s.batchPill}>{batch.existingCount} already on wall</span>
                ) : null}
              </div>

              <div className={s.mailControls}>
                <label htmlFor={editionId} className="desk-label">
                  Batch style
                </label>
                <select
                  id={editionId}
                  className={s.mailSelect}
                  value={prefs.edition}
                  disabled={running}
                  onChange={(e) => setPrefs((p) => ({ ...p, edition: e.target.value as Edition }))}
                >
                  {EDITIONS.map((ed) => (
                    <option key={ed} value={ed}>
                      {ed}
                    </option>
                  ))}
                </select>
                <label htmlFor={materialId} className="desk-label">
                  Stock
                </label>
                <select
                  id={materialId}
                  className={s.mailSelect}
                  value={prefs.material}
                  disabled={running}
                  onChange={(e) => setPrefs((p) => ({ ...p, material: e.target.value as Material }))}
                >
                  {MATERIALS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                {selectableCount > 0 && !running ? (
                  <>
                    <PaperButton type="button" className={s.rowBtn} onClick={() => setBatch(setAllMailSelection(batch, true))}>
                      Select all
                    </PaperButton>
                    <PaperButton type="button" className={s.rowBtn} onClick={() => setBatch(setAllMailSelection(batch, false))}>
                      Deselect all
                    </PaperButton>
                  </>
                ) : null}
              </div>

              {totalRun > 0 && counts ? (
                <div className={s.batchProgress}>
                  <progress className={s.progressBar} value={finishedCount} max={totalRun} aria-label="Email batch progress" />
                  <p className={s.progressText}>
                    {running
                      ? `Processing batch: ${finishedCount} of ${totalRun} finished`
                      : `Finished: ${counts.completed} created, ${counts.reopened} reopened, ${counts.failed} failed, ${counts.cancelled} cancelled`}
                  </p>
                </div>
              ) : null}

              <ol className={s.batchList} aria-label="Discovered email tickets">
                {batch.rows.map((row) => {
                  const isEditing = editingId === row.id;
                  return (
                    <li
                      key={row.id}
                      className={cx(
                        s.batchRow,
                        row.status === "failed" && s.batchRowFailed,
                        row.status === "needs_review" && s.batchRowInvalid,
                      )}
                    >
                      <div className={s.rowHeader}>
                        <span className={s.rowLine}>
                          {row.sourceType.toUpperCase()} · {row.providerMessageLabel}
                        </span>
                        <span className={cx(s.rowBadge, s[`badge_${row.status}`])}>{statusLabel(row)}</span>
                      </div>

                      <div className={s.rowBody}>
                        {isEditing ? (
                          <div className={s.rowEditWrap}>
                            <input
                              type="text"
                              className={s.rowInput}
                              aria-label="Event title"
                              value={editDraft.title}
                              onChange={(e) => setEditDraft((d) => ({ ...d, title: e.target.value }))}
                            />
                            <input
                              type="text"
                              className={s.rowInput}
                              aria-label="Event date (YYYY-MM-DD)"
                              placeholder="YYYY-MM-DD"
                              value={editDraft.dateISO}
                              onChange={(e) => setEditDraft((d) => ({ ...d, dateISO: e.target.value }))}
                            />
                            <input
                              type="text"
                              className={s.rowInput}
                              aria-label="Event venue"
                              value={editDraft.venue}
                              onChange={(e) => setEditDraft((d) => ({ ...d, venue: e.target.value }))}
                            />
                            <input
                              type="text"
                              className={s.rowInput}
                              aria-label="Seat (optional)"
                              value={editDraft.seat}
                              onChange={(e) => setEditDraft((d) => ({ ...d, seat: e.target.value }))}
                            />
                          </div>
                        ) : (
                          <>
                            <p className={s.rowUrl}>{row.title}</p>
                            <p className={s.rowMeta}>
                              {[row.dateISO ?? "Date needed", row.venue ?? "Venue needed", row.seat].filter(Boolean).join(" · ")}
                            </p>
                            {row.attachmentName ? <p className={s.rowMeta}>Attachment: {row.attachmentName}</p> : null}
                            {row.uncertaintyReason ? <p className={s.rowError}>{row.uncertaintyReason}</p> : null}
                            {row.unsupportedReason ? <p className={s.rowError}>{row.unsupportedReason}</p> : null}
                            {row.errorMessage ? <p className={s.rowError}>{row.errorMessage}</p> : null}
                          </>
                        )}
                      </div>

                      <div className={s.rowActions}>
                        {row.status === "ready" && !running ? (
                          <label className={s.mailCheck}>
                            <input
                              type="checkbox"
                              checked={row.selected}
                              onChange={() => setBatch((prev) => (prev ? toggleMailCandidate(prev, row.id) : prev))}
                            />
                            Include
                          </label>
                        ) : null}

                        {(row.status === "ready" || row.status === "needs_review") && !running ? (
                          isEditing ? (
                            <>
                              <PaperButton type="button" className={s.rowBtn} onClick={() => saveEdit(row.id)}>
                                Save details
                              </PaperButton>
                              <PaperButton type="button" className={s.rowBtn} onClick={() => setEditingId(null)}>
                                Cancel edit
                              </PaperButton>
                            </>
                          ) : (
                            <PaperButton type="button" className={s.rowBtn} onClick={() => startEditing(row)}>
                              {row.status === "needs_review" ? "Review & fix" : "Edit"}
                            </PaperButton>
                          )
                        ) : null}

                        {(row.status === "completed" || row.status === "reopened") && row.stubId ? (
                          <PaperButton type="button" className={s.rowBtn} onClick={() => router.push(`/studio/${row.stubId}`)}>
                            Open stub
                          </PaperButton>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>

              <div className={s.batchActions}>
                {selectedReadyIds.length > 0 && !running ? (
                  <Stamp type="button" disabled={batch.overLimit} onClick={() => void executeBatch(selectedReadyIds)}>
                    Create {selectedReadyIds.length} {selectedReadyIds.length === 1 ? "stub" : "stubs"}
                  </Stamp>
                ) : null}

                {running ? (
                  <PaperButton
                    type="button"
                    className={s.rowBtn}
                    onClick={() => {
                      cancelRequestedRef.current = true;
                    }}
                  >
                    Cancel remaining
                  </PaperButton>
                ) : null}

                {!running && retryIds.length > 0 ? (
                  <Stamp type="button" onClick={() => void executeBatch(retryIds)}>
                    Retry / resume ({retryIds.length})
                  </Stamp>
                ) : null}

                {!running && scanMeta?.nextCursor ? (
                  <PaperButton type="button" className={s.rowBtn} disabled={busy} onClick={() => void scan(scanMeta.nextCursor)}>
                    Load more messages
                  </PaperButton>
                ) : null}

                {!running && hasSucceeded ? (
                  <PaperButton type="button" className={s.rowBtn} onClick={() => router.push("/wall")}>
                    Open your wall
                  </PaperButton>
                ) : null}
              </div>
            </>
          ) : null}

          <p id={noteId} className={s.note} data-announce>
            {announceText}
          </p>

          <div className={s.batchActions}>
            <TearLink type="button" className={s.modeLink} onClick={onExit}>
              Back to single link
            </TearLink>
          </div>
        </div>
      )}
    </div>
  );
}
