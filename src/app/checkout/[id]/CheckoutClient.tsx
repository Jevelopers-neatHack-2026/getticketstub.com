"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { MarkLegend, PaperButton, Rule, FinishSwatches, PunchTabs, SandboxStrip, SourceMark, Stamp, TearLink, type MarkKind } from "@/customer/desk/Desk";
import { StubView } from "@/customer/studio/stub/StubView";
import { MaterialFrame } from "@/customer/studio/editor/MaterialFrame";
import { VariantNote, pickFinish, pickMaterial } from "@/customer/studio/editor/MaterialPicker";
import { haptic } from "@/customer/studio/feedback";
import { getStub, upsertStub } from "@/customer/studio/store";
import { MATERIALS, currentVersion, formatMoney, type DesignVersion, type Finish, type Material, type Stub } from "@/customer/studio/types";
import { PageShell, EmptyState, OnDesk, PaperLink, StampLink, TearAnchor, ui } from "@/customer/pages/ui";
import { blockerMessage, requiredBlockers } from "@/customer/studio/facts/corrections";
import { formatDate } from "@/customer/pages/share";
import { AfterPay, PayResumeNote, ReceiptField, askToSignIn, useReceiptEmail } from "@/customer/account/Receipt";
import { api, type ApprovalInfo } from "@/customer/account/api";
import { WALL_SYNCED } from "@/customer/account/sync";
import { useOrderFlow } from "@/customer/account/useOrderFlow";
import { printedLines, sameComposition, type Composition } from "@/customer/studio/approval/printed";
import { artUnavailable as studioArtUnavailable } from "@/customer/studio/versions/retention";
import { versionHash as studioVersionHash } from "@/customer/studio/versions/versions";
import { FINISHES, SANDBOX_LABEL, cartItemFromStub, finishMarks, finishPrices, gateFor, quote, sizeOrderGate, sizesFor, defaultSize, type PrintSize } from "@/customer/pages/commerce";
import { CAPABILITY_VERSION, HOLO_WORDS, SIZE_COPY, statusMark } from "@/customer/pages/capabilities";
import { addToCartAndFly } from "@/customer/cart/cartStore";
import { useMounted, nowMs } from "@/customer/pages/useMounted";
import { flow, major, variantId } from "@/customer/flows/events";
import s from "./checkout.module.css";

const MATERIAL_OPTIONS = MATERIALS.map((m) => ({ value: m.id, label: m.label, sub: formatMoney(m.priceMinor) }));

/** A size is a tab ("Classic stub") with what its number measures beneath ("2 × 5.5 in trim"). */
const sizeOption = (sz: PrintSize) => ({ value: sz, label: SIZE_COPY[sz].name, sub: SIZE_COPY[sz].measure });

export type DeliveryMode = "digital" | "physical";

export interface CheckoutDeliveryMode {
  mode: DeliveryMode;
  badge: string;
  summary: string;
}

export interface CheckoutVersionIdentity {
  versionId: string;
  shortHash: string;
  hashLabel: string;
  edition: string;
  accessibleLabel: string;
}

export type PrintApprovalStatus = "approved" | "unapproved" | "stale";

export interface CheckoutApprovalSummary {
  status: PrintApprovalStatus;
  label: string;
  detail: string;
  approvalId: string | null;
  expiresAt: string | null;
  signedIn: boolean;
  loading: boolean;
  synced: boolean;
}

function fallbackVersionHash(v: DesignVersion): string {
  const src = v.art.src ?? "";
  const art = src.startsWith("data:") ? `data:${src.length}:${src.slice(-24)}` : src;
  const text = [v.id, v.parentId ?? "", v.edition, v.art.kind, art, v.art.seed, v.art.vibe ?? ""].join("|");
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

function computeShortHash(v: DesignVersion): string {
  return typeof studioVersionHash === "function" ? studioVersionHash(v) : fallbackVersionHash(v);
}

/** Formats the selected immutable version identifier (`#<short-hash>` plus accessible full version id). */
export function formatVersionIdentity(stub: Pick<Stub, "versions" | "currentVersionId">): CheckoutVersionIdentity {
  const v = currentVersion(stub as Stub);
  if (!v) {
    return {
      versionId: stub.currentVersionId || "unknown",
      shortHash: "000000",
      hashLabel: "#000000",
      edition: "unknown",
      accessibleLabel: `Selected version #000000 (version ID ${stub.currentVersionId || "unknown"})`,
    };
  }
  const shortHash = computeShortHash(v);
  const hashLabel = `#${shortHash}`;
  return {
    versionId: v.id,
    shortHash,
    hashLabel,
    edition: v.edition,
    accessibleLabel: `Selected version ${hashLabel} (version ID ${v.id}, ${v.edition} style)`,
  };
}

/** Separates digital delivery from physical print/framed fulfillment unambiguously (GT-07.1). */
export function describeDeliveryMode(material: Material): CheckoutDeliveryMode {
  if (material === "digital") {
    return {
      mode: "digital",
      badge: "Digital delivery",
      summary: "Digital file route (PNG export and wallet pass preview) · no shipping or physical print handoff.",
    };
  }
  return {
    mode: "physical",
    badge: "Physical fulfillment",
    summary:
      material === "framed"
        ? "Physical framed print route · requires shipping and confirmed print production handoff."
        : "Physical printed stock route · requires shipping and confirmed print production handoff.",
  };
}

/** Normalizes the authoritative quote ID returned by the pricing boundary for display, or null when absent. */
export function formatQuoteId(quoteId: string | null | undefined): string | null {
  if (typeof quoteId !== "string") return null;
  const trimmed = quoteId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function matchesComposition(bound: unknown, current: Composition): boolean {
  if (typeof sameComposition === "function") return sameComposition(bound, current);
  if (!bound || typeof bound !== "object" || Array.isArray(bound)) return false;
  const rec = bound as Record<string, unknown>;
  return (["edition", "material", "finish", "size"] as const).every(
    (k) => Object.hasOwn(rec, k) && typeof rec[k] === "string" && rec[k] === current[k],
  );
}

function matchesPrintedFacts(approval: ApprovalInfo, stub: Stub): boolean {
  if (!approval.summary) return true;
  if (typeof printedLines !== "function") return true;
  return JSON.stringify(approval.summary.printed) === JSON.stringify(printedLines(stub));
}

function isArtUnavailable(a: DesignVersion["art"]): boolean {
  if (typeof studioArtUnavailable === "function") return studioArtUnavailable(a);
  return a.unavailable === true || (!a.src && (a.vibe === "photo" || (a.kind === "procedural" && a.provenance === "live")));
}

function formatExpiryDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * Derives checkout's truthful signed-in print approval state (`approved` / `unapproved` / `stale`).
 * Print approval covers exact design/facts/composition only; it is never a purchase authorization.
 */
export function resolvePrintApprovalStatus(params: {
  stub: Stub;
  material: Material;
  finish: Finish;
  size: PrintSize;
  signedIn: boolean;
  loading?: boolean;
  approvals: ApprovalInfo[] | null;
}): CheckoutApprovalSummary {
  const { stub, material, finish, size, signedIn, loading = false, approvals } = params;
  const selected = formatVersionIdentity(stub);
  if (loading) {
    return {
      status: "unapproved",
      label: "Checking…",
      detail: "Checking signed print approval status for this version.",
      approvalId: null,
      expiresAt: null,
      signedIn,
      loading: true,
      synced: false,
    };
  }
  if (!signedIn) {
    return {
      status: "unapproved",
      label: "Unapproved",
      detail: "Sign in and approve this version in Studio to bind a print approval. Print approval is separate from ordering.",
      approvalId: null,
      expiresAt: null,
      signedIn: false,
      loading: false,
      synced: false,
    };
  }
  if (approvals === null) {
    return {
      status: "unapproved",
      label: "Unapproved",
      detail: "Save this stub to your wall and approve it in Studio to bind a signed print approval.",
      approvalId: null,
      expiresAt: null,
      signedIn: true,
      loading: false,
      synced: false,
    };
  }

  const printApprovals = approvals.filter((a) => a.approval.purpose === "print.compose");
  if (!printApprovals.length) {
    return {
      status: "unapproved",
      label: "Unapproved",
      detail: `No print approval for ${selected.hashLabel} yet. Approve this exact version in Studio before print production.`,
      approvalId: null,
      expiresAt: null,
      signedIn: true,
      loading: false,
      synced: true,
    };
  }

  const currentComp: Composition = { edition: selected.edition, material, finish, size };
  const selectedVersion = currentVersion(stub);
  const localArtMissing = Boolean(selectedVersion?.art && isArtUnavailable(selectedVersion.art));
  const exactActive = !localArtMissing
    ? printApprovals.find(
        (a) =>
          a.status === "active" &&
          a.approval.binding.versionId === selected.versionId &&
          matchesComposition(a.approval.binding.composition, currentComp) &&
          matchesPrintedFacts(a, stub),
      )
    : undefined;
  if (exactActive) {
    const shortId = exactActive.approval.id.slice(4, 10) || exactActive.approval.id;
    return {
      status: "approved",
      label: "Approved",
      detail: `Signed print approval ${shortId} covers ${selected.hashLabel} (${material}, ${finish}, ${size}) until ${formatExpiryDate(exactActive.approval.expiresAt)}. Separate from purchase.`,
      approvalId: exactActive.approval.id,
      expiresAt: exactActive.approval.expiresAt,
      signedIn: true,
      loading: false,
      synced: true,
    };
  }

  const activeDrifted = printApprovals.find((a) => a.status === "active");
  if (activeDrifted) {
    const shortId = activeDrifted.approval.id.slice(4, 10) || activeDrifted.approval.id;
    return {
      status: "stale",
      label: "Stale",
      detail: localArtMissing
        ? `Artwork for ${selected.hashLabel} is unavailable on this device (sample shown). Approval ${shortId} cannot be verified against placeholder art.`
        : `Approval ${shortId} no longer matches the selected version or print options (${material}, ${finish}, ${size}). Re-approve in Studio.`,
      approvalId: activeDrifted.approval.id,
      expiresAt: activeDrifted.approval.expiresAt,
      signedIn: true,
      loading: false,
      synced: true,
    };
  }

  const newest = printApprovals[0];
  if (newest.status === "stale" || newest.status === "expired") {
    return {
      status: "stale",
      label: "Stale",
      detail:
        newest.status === "expired"
          ? `Previous print approval expired. Review and approve ${selected.hashLabel} again in Studio.`
          : `Print approval is out of date after edits. Review and approve ${selected.hashLabel} again in Studio.`,
      approvalId: newest.approval.id,
      expiresAt: newest.approval.expiresAt,
      signedIn: true,
      loading: false,
      synced: true,
    };
  }

  return {
    status: "unapproved",
    label: "Unapproved",
    detail: "Previous print approval was revoked. Approve this version again in Studio before print production.",
    approvalId: newest.approval.id,
    expiresAt: newest.approval.expiresAt,
    signedIn: true,
    loading: false,
    synced: true,
  };
}

export default function CheckoutClient({ id }: { id: string }) {
  const mounted = useMounted();
  const [stub, setStub] = useState<Stub | null | undefined>(undefined);
  const [size, setSize] = useState<PrintSize>("classic");
  const receipt = useReceiptEmail();
  const email = receipt.email;
  const [error, setError] = useState("");
  const [paid, setPaid] = useState(false);
  const { placed, progress, place: placeOrder, retry } = useOrderFlow();
  const [quoteAt, setQuoteAt] = useState(nowMs);
  const [now, setNow] = useState(nowMs);
  // The stub being priced: material and finish live on it, exactly as in the editor.
  const [draft, setDraft] = useState<Stub | null>(null);
  const [approvalFetch, setApprovalFetch] = useState<{ key: string; items: ApprovalInfo[] | null } | null>(null);
  const deskRef = useRef<HTMLDivElement>(null);
  const guestPlacement = useRef<(() => void) | null>(null);

  if (mounted && stub === undefined) {
    const st = getStub(id) ?? null;
    setStub(st);
    if (st) {
      setDraft(st);
      setSize(defaultSize(st));
    }
  }

  useEffect(() => {
    const t = setInterval(() => setNow(nowMs()), 15_000);
    return () => clearInterval(t);
  }, []);

  const canFetchApprovals = Boolean(stub && receipt.signedIn && !receipt.savingOff && typeof api?.approvals === "function");
  const approvalFetchKey = stub ? `${stub.id}:${stub.updatedAt ?? 0}:${receipt.signedIn ? "in" : "out"}` : "";

  useEffect(() => {
    if (!canFetchApprovals || !stub) return;
    let alive = true;
    const stubId = stub.id;
    const load = () => {
      void api.approvals(stubId).then(
        (items) => {
          if (alive) setApprovalFetch({ key: approvalFetchKey, items });
        },
        () => {
          if (alive) setApprovalFetch({ key: approvalFetchKey, items: null });
        },
      );
    };
    load();
    if (typeof window !== "undefined" && typeof window.addEventListener === "function" && typeof WALL_SYNCED === "string") {
      window.addEventListener(WALL_SYNCED, load);
      return () => {
        alive = false;
        window.removeEventListener(WALL_SYNCED, load);
      };
    }
    return () => {
      alive = false;
    };
  }, [canFetchApprovals, stub, approvalFetchKey]);

  // Checkout began once the stub is found: once per visit, whatever re-renders or Strict Mode remounts do.
  const began = useRef(false);
  useEffect(() => {
    if (!stub || began.current) return;
    began.current = true;
    const qq = quote(stub.material, stub.finish, defaultSize(stub));
    flow("begin_checkout", { currency: "USD", value: major(qq.totalMinor), item_id: variantId(qq.material, qq.finish, qq.size), item_count: 1, context: "checkout", capability: "sandbox" });
  }, [stub]);

  const material = draft?.material ?? "print";
  const finish = draft?.finish ?? "foil";
  const q = useMemo(() => quote(material, finish, size), [material, finish, size]);
  const physical = material !== "digital";
  const delivery = describeDeliveryMode(material);
  const quoteRef = formatQuoteId(q.quoteId);
  const expiresAt = quoteAt + 15 * 60_000;
  const minsLeft = Math.max(0, Math.ceil((expiresAt - now) / 60_000));
  const expired = minsLeft === 0;
  // the quote running out is reported when it happens (the 15 s clock), not on every render while it stays out
  useEffect(() => {
    if (expired && stub) flow("quote_expired", { context: "checkout" });
  }, [expired, stub]);
  const sizes = sizesFor(material);
  const finishLabel = FINISHES.find((f) => f.id === finish)?.label ?? finish;
  const materialLabel = MATERIALS.find((m) => m.id === material)?.label ?? material;

  // A preview can be quoted as a sandbox fixture; what the gate holds back (an unavailable finish, or a preview in live mode) can't be ordered.
  const gate = draft ? sizeOrderGate(draft, material, finish, size) : gateFor(material, finish, size);
  const blockers = draft ? requiredBlockers(draft) : [];
  const factBlockerNote = blockerMessage(blockers);
  const blockedByFacts = blockers.length > 0;
  const mark = statusMark(q.variantStatus);
  const legend: MarkKind[] = ["estimated", ...(mark ? [mark] : [])];

  // Changing the material, finish or size is a different quote (its id names the choice and the capability version), so the clock restarts.
  function update(next: Stub, option: "material" | "finish") {
    flow("product_option", { option, material: next.material, finish: next.finish, context: "checkout" });
    setDraft(next);
    setSize((cur) => (sizesFor(next.material).includes(cur) ? cur : defaultSize(next)));
    setQuoteAt(nowMs());
    setError("");
  }

  // Signed out, Pay opens the sign-in sheet first; "Continue as guest" (or being signed in) goes straight on.
  function pay() {
    if (!stub || !draft || paid) return;
    if (blockedByFacts) {
      setError(factBlockerNote ?? "Confirm required facts before printing.");
      return;
    }
    if (gate.ok && Date.now() < expiresAt && !receipt.problem && askToSignIn(receipt, () => guestPlacement.current?.())) return;
    placeAsGuest();
  }
  function placeAsGuest() {
    if (!stub || !draft || paid) return;
    if (blockedByFacts) {
      setError(factBlockerNote ?? "Confirm required facts before printing.");
      return;
    }
    if (!gate.ok) {
      flow("checkout_invalid", { reason: "variant_blocked" });
      setError(gate.message);
      return;
    }
    const invokedAt = Date.now();
    if (invokedAt >= expiresAt) {
      setNow(invokedAt);
      flow("checkout_invalid", { reason: "quote_expired" });
      setError("This quote has run out. Refresh it to see the current price.");
      return;
    }
    if (receipt.problem) {
      flow("checkout_invalid", { reason: "email" });
      setError(receipt.problem);
      document.getElementById("co-email")?.focus();
      return;
    }
    setPaid(true);
    // a sandbox card: nothing is charged. The order itself is reported by placeOrder once the server answers.
    flow("add_payment_info", { payment_type: "card", capability: "sandbox" });
    placeOrder({
      stubIds: [stub.id],
      lines: [{ title: stub.event.title, material, finish, size, totalMinor: q.totalMinor, variantStatus: q.variantStatus }],
      capabilityVersion: q.capabilityVersion,
      totalMinor: q.totalMinor,
      currency: q.currency,
      quoteId: q.quoteId,
      method: "card",
      email: email || undefined,
    }, () => upsertStub({ ...stub, material, finish, torn: true }));
    haptic([18, 40, 28]);
  }

  // The sheet keeps its original request while this page's quote, choices and receipt can change.
  useEffect(() => {
    guestPlacement.current = placeAsGuest;
    return () => { guestPlacement.current = null; };
  });

  if (!mounted || stub === undefined) return <PageShell back={{ href: "/wall", label: "Wall" }}>{null}</PageShell>;
  if (stub === null || !draft) {
    return (
      <PageShell back={{ href: "/wall", label: "Wall" }}>
        <EmptyState kind="stub" title="This stub isn't on this device." body="Stubs live on the device that made them. Open your wall and pick the one you want to print.">
          <StampLink href="/wall">Open your wall</StampLink>
        </EmptyState>
      </PageShell>
    );
  }

  // Stays on the page: the stub flies to the cart button in the corner and the count stamps up.
  function toCart(from: Element | null) {
    if (!stub || !draft) return;
    if (blockedByFacts) {
      setError(factBlockerNote ?? "Confirm required facts before printing.");
      return;
    }
    if (!gate.ok) {
      flow("checkout_invalid", { reason: "variant_blocked" });
      setError(gate.message);
      return;
    }
    addToCartAndFly(cartItemFromStub(draft, material, finish, size), draft, deskRef.current ?? from, "checkout");
  }

  const e = stub.event;
  const when = [formatDate(e.dateISO), e.venue].filter(Boolean).join(" · ");
  const version = formatVersionIdentity(draft);
  const approvalLoading = receipt.status === "loading" || (canFetchApprovals && approvalFetch?.key !== approvalFetchKey);
  const approval = resolvePrintApprovalStatus({
    stub: draft,
    material,
    finish,
    size,
    signedIn: Boolean(receipt.signedIn && !receipt.savingOff),
    loading: approvalLoading,
    approvals: approvalFetch?.key === approvalFetchKey ? approvalFetch.items : null,
  });
  const approvalBadgeClass =
    approval.status === "approved"
      ? `${s.statusBadge} ${s.statusApproved}`
      : approval.status === "stale"
        ? `${s.statusBadge} ${s.statusStale}`
        : `${s.statusBadge} ${s.statusUnapproved}`;

  return (
    <PageShell back={{ href: `/studio/${stub.id}`, label: "Back to your stub" }}>
      <SandboxStrip>{SANDBOX_LABEL}</SandboxStrip>
      <div className={s.layout}>
        <div className={s.desk} ref={deskRef}>
          <OnDesk>
            <MaterialFrame material={material} finish={finish}>
              <StubView stub={draft} size="md" tilt />
            </MaterialFrame>
          </OnDesk>
          <p className={s.cap}>
            <span className={s.capTitle}>{e.title}</span>
            {when ? <span className={s.capMeta}>{when}</span> : null}
          </p>
        </div>

        <section className={s.sheet} aria-labelledby="co-h">
          <header className={s.head}>
            <div className={s.headTop}>
              <p className="desk-label">Checkout</p>
              <span
                className={`${s.deliveryBadge} ${delivery.mode === "digital" ? s.deliveryDigital : s.deliveryPhysical}`}
                data-delivery-mode={delivery.mode}
              >
                {delivery.badge}
              </span>
            </div>
            <h1 id="co-h" className={s.title}>
              {physical ? "Put it on paper." : "Keep it forever."}
            </h1>
            <p className={s.deliveryNote}>{delivery.summary}</p>
          </header>

          <div className={s.handoff} data-handoff-summary>
            <dl className={s.handoffList}>
              <div className={s.handoffRow}>
                <dt>Selected version</dt>
                <dd>
                  <code
                    className={s.mono}
                    data-handoff-version-hash={version.shortHash}
                    data-handoff-version-id={version.versionId}
                    title={version.versionId}
                    aria-label={version.accessibleLabel}
                  >
                    {version.hashLabel}
                  </code>
                  <span className={s.metaId}>
                    {version.edition} · {version.versionId}
                  </span>
                </dd>
              </div>
              <div className={s.handoffRow}>
                <dt>Print approval</dt>
                <dd>
                  <span
                    className={approvalBadgeClass}
                    data-handoff-approval={approval.status}
                    data-approval-id={approval.approvalId ?? undefined}
                    data-approval-loading={approval.loading ? "true" : undefined}
                  >
                    {approval.label}
                  </span>
                  <span className={s.metaNote}>{approval.detail}</span>
                  {!approval.loading && approval.status !== "approved" ? (
                    <TearAnchor href={`/studio/${stub.id}`}>Review in studio</TearAnchor>
                  ) : null}
                </dd>
              </div>
            </dl>
          </div>

          <div className={s.group}>
            <span className="desk-label">Material</span>
            <PunchTabs label="Material" options={MATERIAL_OPTIONS} value={material} onChange={(m: Material) => update(pickMaterial(draft, m), "material")} />
          </div>

          <div className={s.group}>
            <span className="desk-label">Finish</span>
            <FinishSwatches value={finish} prices={finishPrices(material)} marks={finishMarks(material, size)} onChange={(f) => update(pickFinish(draft, f), "finish")} />
            <VariantNote material={material} finish={finish} size={size} withSize={false} />
          </div>

          <div className={s.group}>
            <span className="desk-label">Size</span>
            {sizes.length > 1 ? (
              <PunchTabs
                label="Size"
                options={sizes.map(sizeOption)}
                value={size}
                onChange={(v) => {
                  flow("product_option", { option: "size", material, finish, size: v, context: "checkout" });
                  setSize(v);
                  setQuoteAt(nowMs());
                  setError("");
                }}
              />
            ) : (
              <p className={s.sizeLine}>
                <span>{sizeOption(size).label}</span>
                <span className={s.sizeSub}>{sizeOption(size).sub}</span>
              </p>
            )}
            <p className={ui.status}>{SIZE_COPY[size].caption}</p>
          </div>

          <Rule kind="perf" />

          <dl className={s.receipt}>
            <div className={s.line}>
              <dt>{materialLabel}</dt>
              <dd>{formatMoney(q.itemMinor)}</dd>
            </div>
            <div className={s.line}>
              <dt>{finish === "holo" && physical ? HOLO_WORDS : `${finishLabel} finish`}</dt>
              <dd>{finish === "holo" && physical ? "Not printed" : q.finishMinor ? formatMoney(q.finishMinor) : "Included"}</dd>
            </div>
            {physical ? (
              <div className={s.line}>
                <dt>Shipping</dt>
                <dd>
                  {formatMoney(q.shippingMinor)}
                  <SourceMark p="estimated" />
                </dd>
              </div>
            ) : null}
            <div className={`${s.line} ${s.total}`}>
              <dt>Total</dt>
              <dd>{formatMoney(q.totalMinor)}</dd>
            </div>
          </dl>
          <div className={s.quote}>
            {quoteRef ? (
              <span className={s.quoteIdWrap}>
                <span className={s.quoteIdLabel}>Quote ID</span>
                <code className={s.mono} data-handoff-quote-id={quoteRef}>
                  {quoteRef}
                </code>
              </span>
            ) : null}
            {expired ? (
              <>
                <span data-announce>This quote has run out.</span>
                <TearLink
                  type="button"
                  onClick={() => {
                    flow("quote_refresh", { context: "checkout" });
                    setQuoteAt(nowMs());
                    setError("");
                  }}
                >
                  Refresh the quote
                </TearLink>
              </>
            ) : (
              <span>
                Quote holds for {minsLeft} min
                <SourceMark p="estimated" />. A quote is not a charge. Prices are sandbox fixtures, not printer quotes · capability map {CAPABILITY_VERSION}.
              </span>
            )}
          </div>

          {paid ? null : <ReceiptField id="co-email" r={receipt} error={receipt.problem && error === receipt.problem ? error : ""} onChange={() => setError("")} />}

          {paid ? null : <PayResumeNote r={receipt} />}

          <div className={s.actions}>
            {paid ? (
              <div className={s.done}>
                <AfterPay placed={placed} email={email} signedIn={receipt.signedIn} progress={progress} onRetry={retry} />
              </div>
            ) : (
              <Stamp block onClick={pay} disabled={!gate.ok || blockedByFacts}>
                Pay {formatMoney(q.totalMinor)}
              </Stamp>
            )}
            {factBlockerNote && !paid ? (
              <p className={ui.err} data-announce>
                {factBlockerNote}{" "}
                <PaperLink href={`/studio/${stub.id}`}>Review facts</PaperLink>
              </p>
            ) : !gate.ok && !paid ? (
              <p className={ui.err} data-announce>
                {gate.message}
              </p>
            ) : error && error !== receipt.problem ? (
              <p className={ui.err} data-announce>
                {error}
              </p>
            ) : null}
            <PaperButton type="button" block onClick={(e) => toCart(e.currentTarget)} disabled={paid || !gate.ok || blockedByFacts}>
              Add to cart
            </PaperButton>
          </div>

          <MarkLegend marks={legend} />
        </section>
      </div>
    </PageShell>
  );
}
