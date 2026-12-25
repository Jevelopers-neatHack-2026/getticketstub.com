"use client";
// The version history (GT-06A): every version with its thumbnail, short id, parent, how it was made, when, and distinct
// accessible status badges (selected, approved, stale, unavailable, plus active pending/failed generation candidates);
// bounded pagination for long histories; cross-tab selection-conflict notice preventing silent overwrites; pick any two
// to compare in words, fact-revision count/summary, and front/back previews; restore one without changing or generating
// anything or making network requests.
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { currentVersion, type DesignVersion, type Stub } from "../types";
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
import type { GenerationController, GenerationOp } from "../generation/operations";
import { atVersion } from "../editor/ops";
import { whenLabel } from "../facts/FactsReview";
import { artUnavailable } from "./retention";
import {
  DEFAULT_VERSION_PAGE_SIZE,
  adoptCrossTabSelection,
  artLabel,
  compareFactRevisions,
  compareVersions,
  detectCrossTabSelectionConflict,
  factRevisionForVersion,
  findVersionPage,
  generationCandidateStatus,
  howMade,
  keepCrossTabSelection,
  listVersions,
  paginateVersions,
  restoreVersion,
  selectedSummary,
  versionHash,
  versionStatusBadges,
  type ApprovalBadgeInput,
  type CandidateStatusItem,
  type CrossTabSelectionConflict,
  type VersionStatusBadge,
} from "./versions";
import styles from "./Versions.module.css";

interface Props {
  stub: Stub;
  onChange: (s: Stub) => void;
  /** "side" shows two compared versions next to each other (desktop); "switch" shows one at a time with a switch (phone). */
  layout: "side" | "switch";
  /** Optional editor-owned generation controller so active pending/failed generation candidates appear in history. */
  generation?: GenerationController;
  /** Optional editor-managed cross-tab selection conflict state (when provided, Editor owns the storage listener). */
  selectionConflict?: CrossTabSelectionConflict | null;
  onAdoptConflict?: () => void;
  onKeepConflict?: () => void;
  /** Optional page size override for history pagination (defaults to DEFAULT_VERSION_PAGE_SIZE). */
  pageSize?: number;
}

const NOOP_SUBSCRIBE = () => () => {};
const ZERO_VERSION = () => 0;

function useOptionalGenerationOp(controller: GenerationController | undefined, stubId: string): GenerationOp | null {
  useSyncExternalStore(
    controller ? controller.subscribe : NOOP_SUBSCRIBE,
    controller ? controller.version : ZERO_VERSION,
    ZERO_VERSION,
  );
  return controller ? controller.get(stubId) : null;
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
  if (badges.length === 0) return null;
  return (
    <div className={styles.badges} role="list" aria-label="Version status">
      {badges.map((badge) => (
        <span
          key={badge.kind}
          role="listitem"
          className={styles.badge}
          data-status={badge.kind}
          title={badge.description}
        >
          {badge.label}
        </span>
      ))}
    </div>
  );
}

function Identity({ stub, v }: { stub: Stub; v: DesignVersion }) {
  const made = howMade(stub, v);
  const art = artLabel(v.art);
  const parent = v.parentId ? stub.versions.find((x) => x.id === v.parentId) : undefined;
  const factRev = factRevisionForVersion(stub, v);
  return (
    <span className={styles.meta}>
      <span className={styles.hash}>#{versionHash(v)}</span>
      <span className={styles.line}>{made.text}</span>
      <span className={styles.line} data-sample={art.sample || undefined}>
        {art.text}
      </span>
      <span className={styles.line}>
        {parent ? `Made from #${versionHash(parent)}` : v.parentId ? "Made from a version no longer kept" : "No parent"} · Fact rev {factRev} · {whenLabel(v.createdAt)}
      </span>
    </span>
  );
}

function CandidateRow({ item }: { item: CandidateStatusItem }) {
  return (
    <li
      className={styles.candidateRow}
      data-candidate-status={item.status}
      aria-label={`Candidate artwork: ${item.badge.label}`}
    >
      <div className={styles.badges} role="list" aria-label="Candidate status">
        <span
          role="listitem"
          className={styles.badge}
          data-status={item.badge.kind}
          title={item.badge.description}
        >
          {item.badge.label}
        </span>
      </div>
      <span className={styles.meta}>
        <span className={styles.line}>{item.context}</span>
        <span className={styles.line}>
          {item.parentHash ? `From #${item.parentHash}` : "From current version"} · {whenLabel(item.at)}
        </span>
        <span className={styles.note}>{item.detail}</span>
      </span>
    </li>
  );
}

/** Compact non-silent cross-tab conflict banner shown on the editor when Versions is closed. */
export function CrossTabSelectionBanner({
  conflict,
  onReview,
  onKeep,
}: {
  conflict: CrossTabSelectionConflict;
  onReview: () => void;
  onKeep: () => void;
}) {
  return (
    <section
      className={styles.banner}
      role="status"
      aria-live="polite"
      aria-label="Version selection changed in another tab"
      data-cross-tab-banner="true"
    >
      <p className={styles.bannerText}>
        Another tab selected{" "}
        {conflict.remoteHash ? <strong className={styles.hash}>#{conflict.remoteHash}</strong> : "another version"}.
        {" "}This tab kept <strong className={styles.hash}>#{conflict.localHash}</strong>.
      </p>
      <div className={styles.bannerActions}>
        <PaperButton type="button" onClick={onReview}>
          Review in Versions
        </PaperButton>
        <PaperButton type="button" onClick={onKeep}>
          Keep #{conflict.localHash}
        </PaperButton>
      </div>
    </section>
  );
}

/** The print approval of the selected version (GT-06B): read from the server when signed in, changed only by the two buttons. Never a purchase. */
function PrintApproval({
  stub,
  state,
  live,
  outOfDate,
  wasStale,
  artBlocked,
  onRefresh,
}: {
  stub: Stub;
  state: "loading" | "ready" | "off";
  live: ApprovalInfo | null;
  outOfDate: boolean;
  wasStale: boolean;
  artBlocked: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const stubId = stub.id;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      play("stamp");
      setSaid(done);
    } catch (e) {
      setSaid(messageFor(e instanceof ApiError ? e.code : "unknown").message);
    }
    await onRefresh();
    setBusy(false);
  };

  if (state === "loading") return null;
  return (
    <div ref={box} tabIndex={-1} className={styles.approval} data-approved={live && !outOfDate ? "true" : undefined}>
      {state === "off" ? (
        <p className={styles.note}>Sign in and save this stub to your wall to approve it for print.</p>
      ) : live && !outOfDate && !artBlocked ? (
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
            {artBlocked
              ? "Unavailable artwork: this version's image is not kept on this device (sample shown). Select a version with available artwork or remix before approving for print."
              : outOfDate || wasStale
                ? "Out of date: this stub changed since you approved it. Approve it again to cover the change."
                : "Not approved for print yet."}{" "}
            Approving covers this exact version, its facts and settings for 7 days. It isn&apos;t an order or a payment.
          </p>
          <Tags label="Print approval">
            <Tag disabled={busy || artBlocked} onClick={() => setReviewing(true)} aria-haspopup="dialog">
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
          void onRefresh().then(() => requestAnimationFrame(() => box.current?.focus({ preventScroll: true })));
        }}
      />
    </div>
  );
}

export function VersionsPanel({
  stub,
  onChange,
  layout,
  generation,
  selectionConflict: managedConflict,
  onAdoptConflict,
  onKeepConflict,
  pageSize = DEFAULT_VERSION_PAGE_SIZE,
}: Props) {
  const account = useAccount();
  const [picks, setPicks] = useState<string[]>([]);
  const [side, setSide] = useState<"a" | "b">("a");
  const [face, setFace] = useState<"front" | "back">("front");
  const [page, setPage] = useState(1);
  const [said, setSaid] = useState("");
  const [fetchedApprovals, setFetchedApprovals] = useState<{ stubId: string; list: ApprovalInfo[] | null } | null>(null);
  const [unmanagedConflict, setUnmanagedConflict] = useState<CrossTabSelectionConflict | null>(null);
  const id = useId();
  const stubId = stub.id;
  const stubRef = useRef(stub);
  useEffect(() => {
    stubRef.current = stub;
  }, [stub]);

  // Signed-out browsing makes ZERO network calls; signed-in approvals load once on mount / WALL_SYNCED / explicit action,
  // never on version browse, paginate, compare, flip, or restore.
  const signedIn = account.status === "in";
  const refreshApprovals = useCallback(async () => {
    if (!signedIn) return;
    try {
      const all = await api.approvals(stubId);
      setFetchedApprovals({ stubId, list: all });
    } catch {
      setFetchedApprovals({ stubId, list: null });
    }
  }, [signedIn, stubId]);

  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    api.approvals(stubId).then(
      (all) => alive && setFetchedApprovals({ stubId, list: all }),
      () => alive && setFetchedApprovals({ stubId, list: null }),
    );
    return () => {
      alive = false;
    };
  }, [signedIn, stubId]);

  useEffect(() => {
    if (!signedIn) return;
    const again = () => void refreshApprovals();
    window.addEventListener(WALL_SYNCED, again);
    return () => window.removeEventListener(WALL_SYNCED, again);
  }, [signedIn, refreshApprovals]);

  // Fallback cross-tab storage listener only when VersionsPanel is mounted standalone without Editor managing conflict state.
  const isManagedConflict = managedConflict !== undefined;
  useEffect(() => {
    if (isManagedConflict) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== WALL_STORAGE_KEY) return;
      setUnmanagedConflict(detectCrossTabSelectionConflict(stubRef.current, e.key === null ? null : e.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [isManagedConflict]);

  const conflict = isManagedConflict ? managedConflict : unmanagedConflict;

  const approvals = signedIn && fetchedApprovals?.stubId === stubId ? fetchedApprovals.list : null;
  const approvalState: "loading" | "ready" | "off" =
    account.status === "loading"
      ? "loading"
      : !signedIn
        ? "off"
        : fetchedApprovals?.stubId !== stubId
          ? "loading"
          : approvals
            ? "ready"
            : "off";

  const compNow = useMemo(() => compositionNow(stub), [stub]);
  const printedNowJson = useMemo(() => JSON.stringify(printedLines(stub)), [stub]);

  const live = useMemo(
    () =>
      approvals?.find(
        (x) =>
          x.approval.purpose === "print.compose" &&
          x.status === "active" &&
          x.approval.binding.versionId === stub.currentVersionId,
      ) ?? null,
    [approvals, stub.currentVersionId],
  );
  const outOfDate =
    !!live &&
    (!sameComposition(live.approval.binding.composition, compNow) ||
      (!!live.summary && JSON.stringify(live.summary.printed) !== printedNowJson));
  const activeElsewhere =
    !live &&
    !!approvals?.some(
      (x) =>
        x.approval.purpose === "print.compose" &&
        x.status === "active" &&
        x.approval.binding.versionId !== stub.currentVersionId,
    );
  const wasStale =
    approvals?.find((x) => x.approval.purpose === "print.compose")?.status === "stale" || activeElsewhere;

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

  const genOp = useOptionalGenerationOp(generation, stubId);
  const candidate = useMemo(() => generationCandidateStatus(stub, genOp), [stub, genOp]);

  const versions = listVersions(stub);
  const pageInfo = paginateVersions(versions, page, pageSize);
  const selectedVersion = currentVersion(stub);
  const selected = selectedSummary(stub);
  const selectedFactRev = factRevisionForVersion(stub, selectedVersion);
  const selectedPage = findVersionPage(versions, stub.currentVersionId, pageSize);
  const [a, b] = picks.map((p) => stub.versions.find((v) => v.id === p));
  const changes = a && b ? compareVersions(stub, a.id, b.id) : [];
  const factDiff = a && b ? compareFactRevisions(stub, a.id, b.id) : null;

  const togglePick = (vid: string) => {
    play("select", { emphasis: "subtle" });
    setPicks((p) => (p.includes(vid) ? p.filter((x) => x !== vid) : [...p, vid].slice(-2)));
  };
  const restore = (v: DesignVersion) => {
    if (!isManagedConflict) setUnmanagedConflict(null);
    onChange(restoreVersion(stub, v.id));
    play("stamp");
    setSaid(
      artUnavailable(v.art)
        ? `Selected #${versionHash(v)}, but its image is not kept on this device, so a sample is shown. Nothing was overwritten and nothing was made again.`
        : `Selected #${versionHash(v)}. Nothing was overwritten and nothing was made again.`,
    );
  };

  const handleAdoptConflict = () => {
    if (!conflict) return;
    if (onAdoptConflict) {
      onAdoptConflict();
    } else {
      const next = adoptCrossTabSelection(stub, conflict);
      setUnmanagedConflict(null);
      if (next !== stub) onChange(next);
    }
    play("stamp");
    setSaid(
      conflict.remoteHash
        ? `Switched to #${conflict.remoteHash} from the other tab. Nothing was overwritten and nothing was made again.`
        : "Switched to the other tab's version.",
    );
  };

  const handleKeepConflict = () => {
    if (!conflict) return;
    if (onKeepConflict) {
      onKeepConflict();
    } else {
      const next = keepCrossTabSelection(stub, conflict);
      setUnmanagedConflict(null);
      onChange(next);
    }
    play("select", { emphasis: "subtle" });
    setSaid(`Kept #${conflict.localHash} selected in this tab.`);
  };

  return (
    <div className={styles.versions}>
      {conflict && (
        <section
          className={styles.conflict}
          role="status"
          aria-live="polite"
          aria-label="Version selection changed in another tab"
          data-cross-tab-conflict="true"
        >
          <span className="desk-label">Selection changed in another tab</span>
          <p className={styles.conflictText}>
            Another tab selected{" "}
            {conflict.remoteHash ? <span className={styles.hash}>#{conflict.remoteHash}</span> : "another version"}.
            {" "}This tab is still on <span className={styles.hash}>#{conflict.localHash}</span>. Nothing was switched automatically.
          </p>
          {!conflict.remoteVersionAvailable && (
            <p className={styles.note}>That version is unavailable in the stored copy, so it cannot be loaded here.</p>
          )}
          <div className={styles.conflictActions}>
            {conflict.remoteVersionAvailable && (
              <PaperButton type="button" onClick={handleAdoptConflict}>
                Use #{conflict.remoteHash}
              </PaperButton>
            )}
            <PaperButton type="button" onClick={handleKeepConflict}>
              Keep #{conflict.localHash}
            </PaperButton>
          </div>
        </section>
      )}

      <section className={styles.selected} aria-label="Selected version">
        <span className="desk-label">Selected for print</span>
        <p className={styles.selectedLine}>
          <span className={styles.hash}>#{selected.hash}</span> {selected.text} · Fact rev {selectedFactRev}
        </p>
        <p className={styles.note}>Checkout and your wall use this version. Pick another below to switch. Nothing is made again.</p>
        <PrintApproval
          stub={stub}
          state={approvalState}
          live={live}
          outOfDate={outOfDate}
          wasStale={wasStale}
          artBlocked={artUnavailable(selectedVersion.art)}
          onRefresh={refreshApprovals}
        />
      </section>

      <ul className={styles.list} aria-label="Design versions, newest first">
        {candidate && pageInfo.page === 1 && <CandidateRow item={candidate} />}
        {pageInfo.items.map((v) => {
          const current = v.id === stub.currentVersionId;
          const badges = versionStatusBadges(stub, v, badgeApprovals);
          return (
            <li
              key={v.id}
              className={styles.row}
              aria-current={current || undefined}
              data-current={current || undefined}
              data-version-id={v.id}
            >
              <Thumb stub={stub} v={v} />
              <div className={styles.body}>
                <BadgeList badges={badges} />
                <Identity stub={stub} v={v} />
                <Tags label={`Version ${versionHash(v)}`}>
                  <Tag disabled={current} onClick={() => restore(v)} aria-label={current ? `Version ${versionHash(v)} is selected` : `Select version ${versionHash(v)}`}>
                    {current ? "Selected" : "Select"}
                  </Tag>
                  <Tag pressed={picks.includes(v.id)} onClick={() => togglePick(v.id)} aria-label={`Compare version ${versionHash(v)}`}>
                    Compare
                  </Tag>
                </Tags>
              </div>
            </li>
          );
        })}
      </ul>

      {pageInfo.totalPages > 1 && (
        <nav className={styles.pagination} aria-label="Version history pages">
          <p className={styles.pageMeta} data-version-page-summary="true">
            Showing {pageInfo.startIndex}–{pageInfo.endIndex} of {pageInfo.totalItems} · Page {pageInfo.page} of {pageInfo.totalPages}
          </p>
          <div className={styles.pageButtons}>
            <PaperButton
              type="button"
              disabled={!pageInfo.hasPrev}
              aria-label={`Newer versions, page ${Math.max(1, pageInfo.page - 1)} of ${pageInfo.totalPages}`}
              onClick={() => {
                const nextPage = Math.max(1, pageInfo.page - 1);
                const target = paginateVersions(versions, nextPage, pageSize);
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
                  setPage(selectedPage);
                  setSaid(`Jumped to page ${selectedPage}, showing selected version #${selected.hash}.`);
                }}
              >
                Jump to selected
              </TearLink>
            )}
          </div>
        </nav>
      )}

      <p className={styles.note} data-announce="change">
        {said || (picks.length === 1 ? "Pick one more version to compare." : versions.length < 2 ? "Remix the art or try another style and the history builds here." : "Pick two versions to compare them.")}
      </p>

      {a && b && (
        <section className={styles.compare} aria-label={`Comparing ${versionHash(a)} and ${versionHash(b)}`}>
          <span className="desk-label">Comparing</span>
          <div className={styles.compareControls}>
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
          </div>
          <div className={styles.pair} data-layout={layout} data-compare-face={face}>
            {[a, b].map((v, i) =>
              layout === "side" || side === (i === 0 ? "a" : "b") ? (
                <figure key={v.id} className={styles.fig} data-compare-face={face} data-version-id={v.id}>
                  <Thumb stub={stub} v={v} flipped={face === "back"} />
                  <figcaption>
                    <span className={styles.faceLabel}>{face === "back" ? "Back preview" : "Front preview"}</span>
                    <BadgeList badges={versionStatusBadges(stub, v, badgeApprovals)} />
                    <Identity stub={stub} v={v} />
                  </figcaption>
                </figure>
              ) : null,
            )}
          </div>
          {factDiff && (
            <div className={styles.factSummary} data-fact-revision-summary="true">
              <h4 className={styles.factSummaryHead}>
                Fact revisions: rev {factDiff.fromRevision} → rev {factDiff.toRevision} ({factDiff.totalChanges}{" "}
                {factDiff.totalChanges === 1 ? "change" : "changes"})
              </h4>
              <p className={styles.factSummaryText}>{factDiff.summary}</p>
            </div>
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
