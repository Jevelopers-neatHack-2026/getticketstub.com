"use client";
// The version history (GT-06A): every version with its thumbnail, short id, parent, how it was made, truthful status,
// authorized server artifact resolution for pruned inline art, bounded pagination, cross-tab selection-conflict guard,
// front/back compare in words and side by side (switchable on the phone); restore one without changing or generating
// anything. The selected version is the one checkout and the wall use, and it is named at the top so nothing is ambiguous.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type DesignVersion, type Stub } from "../types";
import { StubView } from "@/customer/studio/stub/StubView";
import { play } from "@/customer/studio/feedback";
import { api, ApiError, type ApprovalInfo } from "@/customer/account/api";
import { useAccount } from "@/customer/account/useAccount";
import { messageFor } from "@/customer/feedback-messages/messages";
import { PaperButton, PunchTabs, Tag, Tags, TearLink } from "@/customer/desk/Desk";
import { WALL_SYNCED } from "@/customer/account/sync";
import { WALL_STORAGE_KEY } from "../store";
import { ApproveSheet, compositionNow } from "../approval/ApproveSheet";
import { printedLines, sameComposition } from "../approval/printed";
import { atVersion } from "../editor/ops";
import { whenLabel } from "../facts/FactsReview";
import {
  applyResolvedArtifacts,
  artUnavailable,
  resolveStubVersionArtifacts,
  type ResolvedArtifactRef,
} from "./retention";
import {
  DEFAULT_VERSION_PAGE_SIZE,
  adoptCrossTabSelection,
  artLabel,
  compareFactRevisions,
  compareVersions,
  detectCrossTabSelectionConflict,
  findVersionPage,
  howMade,
  keepCrossTabSelection,
  listVersions,
  paginateVersions,
  restoreVersion,
  selectedSummary,
  versionHash,
  versionStatusBadges,
  type ApprovalBadgeInput,
  type CrossTabSelectionConflict,
  type VersionStatusBadge,
} from "./versions";
import styles from "./Versions.module.css";

interface Props {
  stub: Stub;
  onChange: (s: Stub) => void;
  /** "side" shows two compared versions next to each other (desktop); "switch" shows one at a time with a switch (phone). */
  layout: "side" | "switch";
  /** Optional page size override for history pagination (defaults to DEFAULT_VERSION_PAGE_SIZE). */
  pageSize?: number;
}

/** Build the preview stub for a specific version, reflecting recorded historical material/finish/personalization when available. */
function previewStubForVersion(stub: Stub, v: DesignVersion): Stub {
  const base = atVersion(stub, v.id);
  if (v.id === stub.currentVersionId || !v.context) return base;
  return {
    ...base,
    material: v.context.material,
    finish: v.context.finish,
    personal: {
      ...base.personal,
      titleFont: v.context.personal.titleFont as 0 | 1 | 2 | 3,
      titleColor: v.context.personal.titleColor,
      foilTitle: v.context.personal.foilTitle,
      hiddenFields: [...v.context.personal.hiddenFields],
      note: v.context.personal.note,
      ...(v.context.personal.stubSize ? { stubSize: v.context.personal.stubSize } : {}),
      ...(v.context.personal.typography ? { typography: v.context.personal.typography } : {}),
      ...(v.context.personal.assetOverlay ? { assetOverlay: v.context.personal.assetOverlay } : {}),
    },
  };
}

function Thumb({ stub, v, flipped = false }: { stub: Stub; v: DesignVersion; flipped?: boolean }) {
  return (
    <span className={styles.thumb} aria-hidden="true">
      <StubView stub={previewStubForVersion(stub, v)} flipped={flipped} size="sm" />
    </span>
  );
}

function BadgeList({ badges }: { badges: readonly VersionStatusBadge[] }) {
  const nonSelected = badges.filter((b) => b.kind !== "selected");
  if (nonSelected.length === 0) return null;
  return (
    <span className={styles.line} role="list" aria-label="Version status">
      {nonSelected.map((badge, idx) => (
        <span key={badge.kind} role="listitem" data-version-badge={badge.kind} title={badge.description}>
          {idx > 0 ? " · " : ""}
          <span className={styles.flag}>{badge.label}</span>
        </span>
      ))}
    </span>
  );
}

function Identity({
  stub,
  v,
  resolution,
}: {
  stub: Stub;
  v: DesignVersion;
  resolution?: ResolvedArtifactRef;
}) {
  const made = howMade(stub, v);
  const art = artLabel(v.art, resolution);
  const parent = v.parentId ? stub.versions.find((x) => x.id === v.parentId) : undefined;
  const artifactStatus = resolution?.status ?? (artUnavailable(v.art) ? "unavailable" : "inline");
  return (
    <span className={styles.meta}>
      <span className={styles.hash}>#{versionHash(v)}</span>
      <span className={styles.line}>{made.text}</span>
      <span className={styles.line} data-sample={art.sample || undefined} data-artifact-status={artifactStatus}>
        {art.text}
      </span>
      {resolution?.reason && (resolution.status === "forbidden" || resolution.status === "missing" || resolution.status === "invalid" || resolution.status === "error") && (
        <span className={styles.line} data-artifact-error={resolution.status}>
          {resolution.reason}
        </span>
      )}
      <span className={styles.line}>
        {parent ? `Made from #${versionHash(parent)}` : v.parentId ? "Made from a version no longer kept" : "No parent"} · {whenLabel(v.createdAt)}
      </span>
    </span>
  );
}

/** The print approval of the selected version (GT-06B): read from the server, changed only by the two buttons. Never a purchase. */
function PrintApproval({
  stub,
  onApprovals,
}: {
  stub: Stub;
  onApprovals?: (stubId: string, all: ApprovalInfo[] | null) => void;
}) {
  const [live, setLive] = useState<ApprovalInfo | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "off">("loading");
  const [said, setSaid] = useState("");
  const [wasStale, setWasStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const stubId = stub.id;
  const versionId = stub.currentVersionId;

  // null: signed out, or not saved to a wall yet (approval needs both).
  const show = useCallback(
    (all: ApprovalInfo[] | null) => {
      onApprovals?.(stubId, all);
      setLive(all?.find((x) => x.approval.purpose === "print.compose" && x.status === "active" && x.approval.binding.versionId === versionId) ?? null);
      setWasStale(all?.find((x) => x.approval.purpose === "print.compose")?.status === "stale"); // the newest one no longer matches the stub
      setState(all ? "ready" : "off");
    },
    [onApprovals, stubId, versionId],
  );
  useEffect(() => {
    let alive = true;
    api.approvals(stubId).then(
      (all) => alive && show(all),
      () => alive && show(null),
    );
    return () => {
      alive = false;
    };
  }, [stubId, show, stub.updatedAt]);
  // The server only sees an edit once the wall sync lands, so ask again then.
  useEffect(() => {
    const again = () => void api.approvals(stubId).then(show, () => show(null));
    window.addEventListener(WALL_SYNCED, again);
    return () => window.removeEventListener(WALL_SYNCED, again);
  }, [stubId, show]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      play("stamp");
      setSaid(done);
    } catch (e) {
      setSaid(messageFor(e instanceof ApiError ? e.code : "unknown").message);
    }
    await api.approvals(stubId).then(show, () => show(null));
    setBusy(false);
  };

  // An edit shows here at once, from the same fields the binding covers, before the server has heard of it: an approval that no
  // longer matches never reads as approved. (Title style, hidden fields and the note are caught when the sync lands.)
  const outOfDate = !!live && (!sameComposition(live.approval.binding.composition, compositionNow(stub)) || (!!live.summary && JSON.stringify(live.summary.printed) !== JSON.stringify(printedLines(stub))));
  if (state === "loading") return null;
  return (
    <div ref={box} tabIndex={-1} className={styles.approval} data-approved={live && !outOfDate ? "true" : undefined}>
      {state === "off" ? (
        <p className={styles.note}>Sign in and save this stub to your wall to approve it for print.</p>
      ) : live && !outOfDate ? (
        <>
          <p className={styles.selectedLine}>
            <strong>Approved for print</strong> · <span className={styles.hash}>{live.approval.id.slice(4, 10)}</span>
          </p>
          <p className={styles.note}>Covers this version, its facts and settings until {whenLabel(live.approval.expiresAt)}. Change any of them and it needs approving again. It isn&apos;t an order.</p>
          <Tags label="Print approval">
            <Tag disabled={busy} onClick={() => act(() => api.revokeApproval(stubId, live.approval.id), "Approval revoked. Your art is still saved.")}>
              Revoke approval
            </Tag>
          </Tags>
        </>
      ) : (
        <>
          <p className={styles.note}>
            {outOfDate || wasStale ? "Out of date: this stub changed since you approved it. Approve it again to cover the change." : "Not approved for print yet."} Approving covers this exact version, its facts and settings for 7 days. It isn&apos;t an order or a payment.
          </p>
          <Tags label="Print approval">
            <Tag disabled={busy} onClick={() => setReviewing(true)} aria-haspopup="dialog">
              Approve for print
            </Tag>
          </Tags>
        </>
      )}
      <p className={styles.note} role="status" data-announce="change">
        {said}
      </p>
      <ApproveSheet
        stub={stub}
        open={reviewing}
        onClose={() => setReviewing(false)}
        onApproved={(done) => {
          setSaid(done);
          // The button that opened the sheet turns into "Approved for print", so focus lands on that line instead.
          void api.approvals(stubId).then(show, () => show(null)).then(() => requestAnimationFrame(() => box.current?.focus({ preventScroll: true })));
        }}
      />
    </div>
  );
}

export function VersionsPanel({ stub, onChange, layout, pageSize = DEFAULT_VERSION_PAGE_SIZE }: Props) {
  const [picks, setPicks] = useState<string[]>([]);
  const [side, setSide] = useState<"a" | "b">("a");
  const [face, setFace] = useState<"front" | "back">("front");
  const [page, setPage] = useState(1);
  const pageSummary = useRef<HTMLParagraphElement>(null);
  const focusPageSummary = useRef(false);
  const [said, setSaid] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const [conflict, setConflict] = useState<CrossTabSelectionConflict | null>(null);
  const [fetchedApprovals, setFetchedApprovals] = useState<{ stubId: string; list: ApprovalInfo[] | null } | null>(null);
  const [artifactState, setArtifactState] = useState<{ stubId: string; map: Record<string, ResolvedArtifactRef> } | null>(null);

  const id = useId();
  const account = useAccount();
  const signedIn = account.status === "in";
  const stubId = stub.id;
  const stubRef = useRef(stub);
  useEffect(() => {
    stubRef.current = stub;
  }, [stub]);

  const handleApprovals = useCallback((forStubId: string, list: ApprovalInfo[] | null) => {
    setFetchedApprovals({ stubId: forStubId, list });
  }, []);

  // Resolve authorized /api/files (and /api/creative fallback) artifact refs for pruned or server-referenced versions.
  // Never runs network lookups when all versions have local inline/procedural/brand art.
  const needsResolutionKey = useMemo(() => {
    return stub.versions
      .filter((v) => !v.id.startsWith("preview-"))
      .map((v) => {
        if (artUnavailable(v.art)) return `${v.id}:unavail`;
        const src = v.art.src ?? "";
        if (src && !src.startsWith("data:") && !src.startsWith("/brand/")) return `${v.id}:ref:${src}`;
        return "";
      })
      .filter(Boolean)
      .join("|");
  }, [stub.versions]);

  useEffect(() => {
    if (!needsResolutionKey || account.status === "loading") return;
    const ac = new AbortController();
    const targetId = stubRef.current.id;
    void resolveStubVersionArtifacts(stubRef.current, {
      signedIn,
      signal: ac.signal,
    }).then((map) => {
      if (ac.signal.aborted || stubRef.current.id !== targetId) return;
      setArtifactState({ stubId: targetId, map });
    });
    return () => ac.abort();
  }, [stubId, needsResolutionKey, signedIn, account.status, retryTick]);

  // Re-verify artifact access when account wall sync lands.
  useEffect(() => {
    if (!signedIn || !needsResolutionKey) return;
    const onSynced = () => setRetryTick((n) => n + 1);
    window.addEventListener(WALL_SYNCED, onSynced);
    return () => window.removeEventListener(WALL_SYNCED, onSynced);
  }, [signedIn, needsResolutionKey]);

  // Cross-tab selection-conflict detection: never silently switches selection.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== WALL_STORAGE_KEY) return;
      setConflict(detectCrossTabSelectionConflict(stubRef.current, e.key === null ? null : e.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const resolutions = useMemo(
    () => (needsResolutionKey && artifactState?.stubId === stubId ? artifactState.map : {}),
    [needsResolutionKey, artifactState, stubId],
  );
  const viewStub = useMemo(() => applyResolvedArtifacts(stub, resolutions), [stub, resolutions]);

  const approvals = fetchedApprovals?.stubId === stubId ? fetchedApprovals.list : null;
  const compNow = useMemo(() => compositionNow(stub), [stub]);
  const printedNowJson = useMemo(() => JSON.stringify(printedLines(stub)), [stub]);
  const badgeApprovals: ApprovalBadgeInput[] | null = useMemo(
    () =>
      approvals
        ? approvals.map((a) => ({
            versionId: a.approval.binding.versionId,
            purpose: a.approval.purpose,
            status: a.status,
            outOfDate:
              a.approval.purpose === "print.compose" &&
              a.status === "active" &&
              (a.approval.binding.versionId !== stub.currentVersionId ||
                !sameComposition(a.approval.binding.composition, compNow) ||
                (!!a.summary && JSON.stringify(a.summary.printed) !== printedNowJson)),
          }))
        : null,
    [approvals, stub.currentVersionId, compNow, printedNowJson],
  );

  const versions = listVersions(viewStub);
  const pageInfo = paginateVersions(versions, page, pageSize);
  useLayoutEffect(() => {
    if (focusPageSummary.current) {
      focusPageSummary.current = false;
      pageSummary.current?.focus();
    }
  }, [pageInfo.page]);
  const selected = selectedSummary(viewStub, resolutions);
  const selectedPage = findVersionPage(versions, stub.currentVersionId, pageSize);
  const [a, b] = picks.map((p) => viewStub.versions.find((v) => v.id === p));
  const changes = a && b ? compareVersions(viewStub, a.id, b.id) : [];
  const factDiff = a && b ? compareFactRevisions(viewStub, a.id, b.id) : null;

  const togglePick = (vid: string) => {
    play("select", { emphasis: "subtle" });
    setPicks((p) => (p.includes(vid) ? p.filter((x) => x !== vid) : [...p, vid].slice(-2)));
  };
  const restore = (v: DesignVersion) => {
    setConflict(null);
    onChange(restoreVersion(stub, v.id));
    play("stamp");
    const res = resolutions[v.id];
    if (res?.status === "forbidden") {
      setSaid(`Selected #${versionHash(v)}, but access to its saved image was refused, so a sample is shown. Nothing was overwritten and nothing was made again.`);
    } else if (res?.status === "missing") {
      setSaid(`Selected #${versionHash(v)}, but its saved image is missing or was revoked on the server, so a sample is shown. Nothing was overwritten and nothing was made again.`);
    } else if (res?.status === "invalid" || res?.status === "error") {
      setSaid(`Selected #${versionHash(v)}, but its server image could not be verified, so a sample is shown. Nothing was overwritten and nothing was made again.`);
    } else if (res?.status !== "resolved" && artUnavailable(v.art)) {
      setSaid(`Selected #${versionHash(v)}, but its image is not kept on this device, so a sample is shown. Nothing was overwritten and nothing was made again.`);
    } else {
      setSaid(`Selected #${versionHash(v)}. Nothing was overwritten and nothing was made again.`);
    }
  };

  return (
    <div className={styles.versions}>
      <section className={styles.selected} aria-label="Selected version">
        <span className="desk-label">Selected for print</span>
        <p className={styles.selectedLine}>
          <span className={styles.hash}>#{selected.hash}</span> {selected.text}
        </p>
        <p className={styles.note}>Checkout and your wall use this version. Pick another below to switch. Nothing is made again.</p>
        <PrintApproval stub={stub} onApprovals={handleApprovals} />
      </section>

      {conflict && conflict.stubId === stubId && (
        <section className={styles.selected} role="region" aria-label="Selection changed in another tab" data-cross-tab-conflict="true">
          <span className="desk-label">Another tab changed selection</span>
          <p className={styles.note}>
            Another tab selected #{conflict.remoteHash ?? "another version"} while this tab has #{conflict.localHash}. Your current selection was kept.
          </p>
          <Tags label="Resolve tab selection conflict">
            {conflict.remoteVersionAvailable && (
              <Tag
                onClick={() => {
                  const next = adoptCrossTabSelection(stub, conflict);
                  setConflict(null);
                  onChange(next);
                  setSaid(`Switched to #${conflict.remoteHash ?? "the other tab's version"} and kept every version from both tabs.`);
                }}
              >
                Switch to #{conflict.remoteHash}
              </Tag>
            )}
            <Tag
              onClick={() => {
                const next = keepCrossTabSelection(stub, conflict);
                setConflict(null);
                if (next !== stub) onChange(next);
                setSaid(`Kept #${conflict.localHash} and preserved versions from the other tab.`);
              }}
            >
              Keep #{conflict.localHash}
            </Tag>
          </Tags>
        </section>
      )}

      <ul className={styles.list} aria-label="Design versions, newest first">
        {pageInfo.items.map((v) => {
          const current = v.id === stub.currentVersionId;
          const res = resolutions[v.id];
          const badges = versionStatusBadges(viewStub, v, badgeApprovals, res);
          const canRetry = res?.status === "error" || (signedIn && res?.status === "unavailable");
          return (
            <li key={v.id} className={styles.row} aria-current={current || undefined} data-current={current || undefined}>
              <Thumb stub={viewStub} v={v} />
              <div className={styles.body}>
                <BadgeList badges={badges} />
                <Identity stub={viewStub} v={v} resolution={res} />
                <Tags label={`Version ${versionHash(v)}`}>
                  <Tag disabled={current} onClick={() => restore(v)} aria-label={current ? `Version ${versionHash(v)} is selected` : `Select version ${versionHash(v)}`}>
                    {current ? "Selected" : "Select"}
                  </Tag>
                  <Tag pressed={picks.includes(v.id)} onClick={() => togglePick(v.id)} aria-label={`Compare version ${versionHash(v)}`}>
                    Compare
                  </Tag>
                  {canRetry && (
                    <Tag onClick={() => setRetryTick((n) => n + 1)} aria-label={`Retry loading artwork for version ${versionHash(v)}`}>
                      Retry artwork
                    </Tag>
                  )}
                </Tags>
              </div>
            </li>
          );
        })}
      </ul>

      {pageInfo.totalPages > 1 && (
        <nav aria-label="Version history pages">
          <p ref={pageSummary} tabIndex={-1} className={styles.note} data-version-page-summary="true">
            Showing {pageInfo.startIndex}–{pageInfo.endIndex} of {pageInfo.totalItems} · Page {pageInfo.page} of {pageInfo.totalPages}
          </p>
          <Tags label="Version pages">
            <PaperButton
              type="button"
              disabled={!pageInfo.hasPrev}
              aria-label={`Newer versions, page ${Math.max(1, pageInfo.page - 1)} of ${pageInfo.totalPages}`}
              onClick={() => {
                const nextPage = Math.max(1, pageInfo.page - 1);
                const target = paginateVersions(versions, nextPage, pageSize);
                focusPageSummary.current = !target.hasPrev;
                setPage(nextPage);
                setSaid(`Showing versions ${target.startIndex}–${target.endIndex} of ${target.totalItems}.`);
              }}
            >
              Newer
            </PaperButton>
            <PaperButton
              type="button"
              disabled={!pageInfo.hasNext}
              aria-label={`Older versions, page ${Math.min(pageInfo.totalPages, pageInfo.page + 1)} of ${pageInfo.totalPages}`}
              onClick={() => {
                const nextPage = Math.min(pageInfo.totalPages, pageInfo.page + 1);
                const target = paginateVersions(versions, nextPage, pageSize);
                focusPageSummary.current = !target.hasNext;
                setPage(nextPage);
                setSaid(`Showing versions ${target.startIndex}–${target.endIndex} of ${target.totalItems}.`);
              }}
            >
              Older
            </PaperButton>
            {selectedPage !== pageInfo.page && (
              <TearLink
                type="button"
                onClick={() => {
                  focusPageSummary.current = true;
                  setPage(selectedPage);
                  setSaid(`Jumped to page ${selectedPage}, showing selected version #${selected.hash}.`);
                }}
              >
                Jump to selected
              </TearLink>
            )}
          </Tags>
        </nav>
      )}

      <p className={styles.note} data-announce="change">
        {said || (picks.length === 1 ? "Pick one more version to compare." : versions.length < 2 ? "Remix the art or try another style and the history builds here." : "Pick two versions to compare them.")}
      </p>

      {a && b && (
        <section className={styles.compare} aria-label={`Comparing ${versionHash(a)} and ${versionHash(b)}`}>
          <span className="desk-label">Comparing</span>
          <PunchTabs
            label="Comparison side"
            options={[
              { value: "front", label: "Front" },
              { value: "back", label: "Back" },
            ]}
            value={face}
            onChange={setFace}
          />
          {layout === "switch" && (
            <PunchTabs
              label="Version to show"
              options={[
                { value: "a", label: `#${versionHash(a)}` },
                { value: "b", label: `#${versionHash(b)}` },
              ]}
              value={side}
              onChange={setSide}
            />
          )}
          <div className={styles.pair} data-layout={layout} data-compare-face={face}>
            {[a, b].map((v, i) =>
              layout === "side" || side === (i === 0 ? "a" : "b") ? (
                <figure key={v.id} className={styles.fig} data-compare-face={face} data-version-id={v.id}>
                  <Thumb stub={viewStub} v={v} flipped={face === "back"} />
                  <figcaption>
                    <span className={styles.line}>{face === "back" ? "Back preview" : "Front preview"}</span>
                    <BadgeList badges={versionStatusBadges(viewStub, v, badgeApprovals, resolutions[v.id])} />
                    <Identity stub={viewStub} v={v} resolution={resolutions[v.id]} />
                    {v.id === stub.currentVersionId && <span className={styles.flag}>Selected</span>}
                  </figcaption>
                </figure>
              ) : null,
            )}
          </div>
          {factDiff && (
            <p className={styles.note} data-fact-revision-summary="true">
              Fact revisions: rev {factDiff.fromRevision} → rev {factDiff.toRevision} ({factDiff.totalChanges}{" "}
              {factDiff.totalChanges === 1 ? "change" : "changes"}) — {factDiff.summary}
            </p>
          )}
          <h4 className={styles.changesHead} id={`${id}-c`}>
            What changed from #{versionHash(a)} to #{versionHash(b)}
          </h4>
          <ul className={styles.changes} aria-labelledby={`${id}-c`}>
            {changes.map((c) => (
              <li key={c.field + c.text}>{c.text}</li>
            ))}
          </ul>
          <p className={styles.note}>Selected versions show the stub as it is now. Others show the settings kept when they were made.</p>
          <TearLink onClick={() => setPicks([])}>Clear the comparison</TearLink>
        </section>
      )}
    </div>
  );
}
