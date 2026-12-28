"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MarkLegend, PaperButton, Rule, FinishSwatches, PunchTabs, SandboxStrip, SourceMark, Stamp, TearLink, type MarkKind } from "@/customer/desk/Desk";
import { StubView } from "@/customer/studio/stub/StubView";
import { MaterialFrame } from "@/customer/studio/editor/MaterialFrame";
import { VariantNote, pickFinish, pickMaterial } from "@/customer/studio/editor/MaterialPicker";
import { haptic } from "@/customer/studio/feedback";
import { getStub, upsertStub } from "@/customer/studio/store";
import { MATERIALS, currentVersion, formatMoney, type Material, type Stub } from "@/customer/studio/types";
import { PageShell, EmptyState, OnDesk, PaperLink, StampLink, TearAnchor, ui } from "@/customer/pages/ui";
import { blockerMessage, requiredBlockers } from "@/customer/studio/facts/corrections";
import { formatDate } from "@/customer/pages/share";
import { AfterPay, PayResumeNote, ReceiptField, askToSignIn, useReceiptEmail } from "@/customer/account/Receipt";
import type { ApprovalInfo } from "@/customer/account/api";
import {
  fetchOrderStanding,
  revokeOrderConfirmation,
  toBoundAuthorization,
  useOrderFlow,
  type ServerOrderAuthView,
} from "@/customer/account/useOrderFlow";
import {
  FINISHES,
  SANDBOX_LABEL,
  boundAuthorizationMatches,
  buildOrderDestination,
  cartItemFromStub,
  defaultSize,
  finishMarks,
  finishPrices,
  gateFor,
  handoffSummaryFor,
  quote,
  sizeOrderGate,
  sizesFor,
  type BoundOrderAuthorization,
  type PrintSize,
} from "@/customer/pages/commerce";
import { CAPABILITY_VERSION, HOLO_WORDS, SIZE_COPY, authorizationGate, runtimeMode, statusMark, variantFor } from "@/customer/pages/capabilities";
import { addToCartAndFly } from "@/customer/cart/cartStore";
import { useMounted, nowMs } from "@/customer/pages/useMounted";
import { flow, major, variantId } from "@/customer/flows/events";
import s from "./checkout.module.css";

// The existing lightweight hook host implements passive effects only.
const useCheckoutCommitEffect = useLayoutEffect ?? useEffect;

const MATERIAL_OPTIONS = MATERIALS.map((m) => ({ value: m.id, label: m.label, sub: formatMoney(m.priceMinor) }));

/** A size is a tab ("Classic stub") with what its number measures beneath ("2 × 5.5 in trim"). */
const sizeOption = (sz: PrintSize) => ({ value: sz, label: SIZE_COPY[sz].name, sub: SIZE_COPY[sz].measure });

function matchesCurrentComposition(
  info: ApprovalInfo,
  edition: string,
  material: Material,
  finish: string,
  size: PrintSize,
): boolean {
  const c = info.approval.binding.composition;
  return c.edition === edition && c.material === material && c.finish === finish && c.size === size;
}

function versionShort(id: string): string {
  return id.length > 10 ? id.slice(-6) : id;
}

export default function CheckoutClient({ id }: { id: string }) {
  const mounted = useMounted();
  const [stub, setStub] = useState<Stub | null | undefined>(undefined);
  const [size, setSize] = useState<PrintSize>("classic");
  const receipt = useReceiptEmail();
  const email = receipt.email;
  const [error, setError] = useState("");
  const [authNotice, setAuthNotice] = useState<string | { authorizationId: string; message: string } | { revokedBinding: string }>("");
  const [paid, setPaid] = useState(false);
  const orderFlow = useOrderFlow();
  const { placed, progress, place: placeOrder, retry } = orderFlow;
  const authorizing = !!orderFlow.authorizing;
  const [quoteAt, setQuoteAt] = useState(nowMs);
  const [now, setNow] = useState(nowMs);
  // The stub being priced: material and finish live on it, exactly as in the editor.
  const [draft, setDraft] = useState<Stub | null>(null);
  const [standingData, setStandingData] = useState<{
    stubId: string;
    approvals: ApprovalInfo[] | null;
    authorizations: ServerOrderAuthView[] | null;
  } | null>(null);
  const [activeAuth, setActiveAuth] = useState<BoundOrderAuthorization | null>(null);
  const [revokedTerms, setRevokedTerms] = useState<Record<string, { quote: string; attempt: number }>>({});
  const [confirmedTerms, setConfirmedTerms] = useState<Record<string, number>>({});
  const [revokedAuthIds, setRevokedAuthIds] = useState<Set<string>>(() => new Set());
  const pendingRevocations = useRef(new Set<string>());
  const deskRef = useRef<HTMLDivElement>(null);
  const guestPlacement = useRef<(() => void) | null>(null);
  const standingPromise = useRef<Promise<{ approvals: ApprovalInfo[] | null; authorizations: ServerOrderAuthView[] | null }> | null>(null);
  const authAttempt = useRef(0);
  const authMounted = useRef(false);

  useCheckoutCommitEffect(() => {
    authMounted.current = true;
    const attemptRef = authAttempt;
    return () => {
      authMounted.current = false;
      attemptRef.current++;
    };
  }, []);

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
  const expiresAt = quoteAt + 15 * 60_000;
  const minsLeft = Math.max(0, Math.ceil((expiresAt - now) / 60_000));
  const expired = minsLeft === 0;
  const destination = useMemo(
    () => (stub ? buildOrderDestination(stub.id, material, finish, size) : null),
    [stub, material, finish, size],
  );

  // the quote running out is reported when it happens (the 15 s clock), not on every render while it stays out
  useEffect(() => {
    if (expired && stub) flow("quote_expired", { context: "checkout" });
  }, [expired, stub]);

  const fetchableStanding = Boolean(
    mounted && stub && receipt.signedIn && !receipt.savingOff && typeof fetch === "function" && typeof fetchOrderStanding === "function",
  );
  const standingReady = Boolean(stub && receipt.signedIn && !receipt.savingOff && standingData?.stubId === stub.id);
  const approvals = standingReady ? standingData?.approvals ?? null : null;
  const serverAuths = standingReady ? standingData?.authorizations ?? null : null;

  // Load current print approvals and order authorizations when signed in.
  useEffect(() => {
    if (!fetchableStanding || !stub) return;
    let alive = true;
    const targetId = stub.id;
    const req = fetchOrderStanding(targetId);
    standingPromise.current = req;
    void req.then((res) => {
      if (!alive) return;
      setStandingData({ stubId: targetId, approvals: res.approvals, authorizations: res.authorizations });
    });
    return () => {
      alive = false;
    };
  }, [fetchableStanding, stub]);

  const sizes = sizesFor(material);
  const finishLabel = FINISHES.find((f) => f.id === finish)?.label ?? finish;
  const materialLabel = MATERIALS.find((m) => m.id === material)?.label ?? material;
  const currentEdition = draft ? currentVersion(draft).edition : "classic";

  // A preview can be quoted as a sandbox fixture; what the gate holds back (an unavailable finish, or a preview in live mode) can't be ordered.
  const mode = runtimeMode();
  const gate = draft ? sizeOrderGate(draft, material, finish, size) : gateFor(material, finish, size);
  const currentVariant = variantFor(material, size, finish);
  const canAuthorizeSandbox = authorizationGate(currentVariant, "sandbox", mode).ok;
  const blockers = draft ? requiredBlockers(draft) : [];
  const factBlockerNote = blockerMessage(blockers);
  const blockedByFacts = blockers.length > 0;
  const mark = statusMark(q.variantStatus);
  const legend: MarkKind[] = ["estimated", ...(mark ? [mark] : [])];

  // Resolve current print.compose approval & order authorization standing.
  const printApprovals = useMemo(
    () => (approvals ?? []).filter((a) => a.approval.purpose === "print.compose"),
    [approvals],
  );
  const newestApproval = printApprovals[0] ?? null;
  const matchingApproval = useMemo(() => {
    if (!stub || !draft) return null;
    return (
      printApprovals.find(
        (a) =>
          a.status === "active" &&
          a.approval.binding.versionId === stub.currentVersionId &&
          matchesCurrentComposition(a, currentEdition, material, finish, size),
      ) ?? null
    );
  }, [printApprovals, stub, draft, currentEdition, material, finish, size]);

  // A refreshed quote still needs reconfirmation if its binding is unchanged.
  const quoteTerms = JSON.stringify([stub?.id, stub?.currentVersionId, material, finish, size, q.quoteId,
    q.totalMinor, q.currency, q.capabilityVersion, destination?.ref, destination?.digest]);
  const approvalTerms = (approval: ApprovalInfo | null) => JSON.stringify([quoteTerms, approval?.approval.id]);
  const terms = approvalTerms(matchingApproval);
  // Compare request order so a late revocation cannot supersede a newer confirmation.
  function requiresReconfirmation(approval: ApprovalInfo | null) {
    const key = approvalTerms(approval);
    if (approval) return (revokedTerms[key]?.attempt ?? 0) > (confirmedTerms[key] ?? 0);
    // Missing standing cannot establish that a different approval covers this quote.
    return Object.entries(revokedTerms).some(([binding, revoked]) =>
      revoked.quote === quoteTerms && revoked.attempt > (confirmedTerms[binding] ?? 0),
    );
  }
  const needsReconfirmation = requiresReconfirmation(matchingApproval);

  // A generation also changes when a quote is revisited, so an old reply cannot
  // become current again just because the visible terms happen to match.
  useCheckoutCommitEffect(() => {
    authAttempt.current++;
  }, [id, quoteTerms, quoteAt, expired, receipt.signedIn, receipt.savingOff]);

  // Pay can be waiting for the first standing read. Only a subsequent
  // change of approval supersedes the attempt that requested that read.
  const hadStanding = useRef(false);
  useCheckoutCommitEffect(() => {
    if (hadStanding.current) authAttempt.current++;
    hadStanding.current = standingReady;
  }, [standingReady, matchingApproval?.approval.id]);

  const hydratedServerAuth = useMemo(() => {
    if (!stub || !destination || !matchingApproval || !serverAuths || typeof toBoundAuthorization !== "function") return null;
    for (const view of serverAuths) {
      if (revokedAuthIds.has(view.authorization.id)) continue;
      const candidate = toBoundAuthorization(view);
      if (!candidate) continue;
      const bound = { ...candidate, stubId: stub.id };
      if (
        boundAuthorizationMatches(bound, {
          stubId: stub.id,
          versionId: stub.currentVersionId,
          material,
          finish,
          size,
          quantity: 1,
          quoteId: q.quoteId,
          amountMinor: q.totalMinor,
          currency: q.currency,
          capabilityVersion: q.capabilityVersion,
          provider: "sandbox",
          destination,
          designGrantId: matchingApproval.approval.id,
          nowMs: now,
        })
      ) {
        return bound;
      }
    }
    return null;
  }, [stub, destination, matchingApproval, serverAuths, revokedAuthIds, material, finish, size, q, now]);

  const validBoundAuth = useMemo(() => {
    const candidate = activeAuth && !revokedAuthIds.has(activeAuth.authorizationId) ? activeAuth : hydratedServerAuth;
    if (needsReconfirmation || !canAuthorizeSandbox || !stub || !destination || !candidate || expired) return null;
    if (revokedAuthIds.has(candidate.authorizationId)) return null;
    const ok = boundAuthorizationMatches(candidate, {
      stubId: stub.id,
      versionId: stub.currentVersionId,
      material,
      finish,
      size,
      quantity: 1,
      quoteId: q.quoteId,
      amountMinor: q.totalMinor,
      currency: q.currency,
      capabilityVersion: q.capabilityVersion,
      provider: "sandbox",
      destination,
      designGrantId: matchingApproval?.approval.id,
      nowMs: now,
    });
    return ok ? candidate : null;
  }, [needsReconfirmation, canAuthorizeSandbox, stub, destination, activeAuth, hydratedServerAuth, expired, revokedAuthIds, material, finish, size, q, matchingApproval, now]);

  const handoff = useMemo(
    () =>
      handoffSummaryFor(material, {
        provider: physical ? "sandbox" : validBoundAuth ? validBoundAuth.provider : "direct_digital",
        destinationRef: destination?.ref,
        destinationDigest: destination?.digest,
        authorizationId: validBoundAuth?.authorizationId,
        actionId: validBoundAuth?.actionId,
        orderRef: validBoundAuth?.orderRef,
        authorizedAt: validBoundAuth?.issuedAt,
        expiresAt: validBoundAuth?.expiresAt,
      }),
    [material, physical, destination, validBoundAuth],
  );

  function currentAuthNotice() {
    if (expired && activeAuth) return "Your order confirmation expired with the quote. Refresh the quote and confirm again.";
    if (typeof authNotice === "string") return authNotice;
    if ("revokedBinding" in authNotice) {
      return needsReconfirmation && authNotice.revokedBinding === terms
        ? "Order confirmation revoked. No order will be placed until you confirm again."
        : "";
    }
    return receipt.signedIn && !receipt.savingOff && validBoundAuth?.authorizationId === authNotice.authorizationId
      ? authNotice.message
      : "";
  }
  const effectiveAuthNotice = currentAuthNotice();

  const newestServerAuth = serverAuths?.[0] ?? null;
  const authBlockedReason = useMemo(() => {
    if (!receipt.signedIn || !canAuthorizeSandbox) return "";
    if (needsReconfirmation) {
      return "Your order confirmation was revoked. Confirm the updated terms again or review in studio before placing.";
    }
    if (matchingApproval) return "";
    if (newestApproval) {
      if (newestApproval.status === "revoked") return "Your print approval was revoked. Approve this stub again in studio before ordering.";
      if (newestApproval.status === "expired") return "Your print approval expired. Approve this stub again in studio before ordering.";
      if (newestApproval.status === "stale") return "This stub changed since your print approval. Review and approve again in studio before ordering.";
      return "Your print approval covers a different material, finish, size, or version. Approve this choice in studio or switch back before ordering.";
    }
    if (newestServerAuth && newestServerAuth.status !== "active") {
      if (newestServerAuth.status === "revoked") return "A previous order confirmation for this stub was revoked. Approve and confirm again before ordering.";
      if (newestServerAuth.status === "expired") return "Your previous order confirmation expired. Confirm again before ordering.";
      if (newestServerAuth.status === "claimed") return "A previous order confirmation for this order was already claimed. Refresh your quote to start a new confirmation.";
      return "Your previous order confirmation is no longer current. Review in studio and confirm again before ordering.";
    }
    return "";
  }, [receipt.signedIn, canAuthorizeSandbox, needsReconfirmation, matchingApproval, newestApproval, newestServerAuth]);

  function invalidateOnTermChange(what: string) {
    authAttempt.current++;
    orderFlow.resetAttempt?.();
    if (activeAuth) {
      setActiveAuth(null);
      setAuthNotice(`Order confirmation cleared because the ${what} changed. Review the updated quote and confirm again.`);
    } else {
      setAuthNotice("");
    }
  }

  // Changing the material, finish or size is a different quote (its id names the choice and the capability version), so the clock restarts.
  function update(next: Stub, option: "material" | "finish") {
    flow("product_option", { option, material: next.material, finish: next.finish, context: "checkout" });
    setDraft(next);
    setSize((cur) => (sizesFor(next.material).includes(cur) ? cur : defaultSize(next)));
    setQuoteAt(nowMs());
    setError("");
    invalidateOnTermChange(option);
  }

  async function confirmOrderAuthorization() {
    if (!stub || !draft || paid || authorizing) return;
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
      setActiveAuth(null);
      flow("checkout_invalid", { reason: "quote_expired" });
      setError("This quote has run out. Refresh it to see the current price.");
      return;
    }
    if (!canAuthorizeSandbox) return;
    if (!receipt.signedIn) {
      askToSignIn(receipt, () => {});
      return;
    }
    if (!matchingApproval) {
      setError(authBlockedReason || "Approve this exact version and composition in studio before issuing an order confirmation.");
      return;
    }
    if (!destination || typeof orderFlow.authorize !== "function") return;
    setError("");
    setAuthNotice("");
    const attempt = ++authAttempt.current;
    const res = await orderFlow.authorize({
      stubId: stub.id,
      approvalId: matchingApproval.approval.id,
      expectedVersionId: stub.currentVersionId,
      material,
      finish,
      size,
      quantity: 1,
      provider: "sandbox",
      quote: { id: q.quoteId, amountMinor: q.totalMinor, currency: q.currency },
      destination,
      capabilityVersion: q.capabilityVersion,
    });
    if (!authMounted.current || authAttempt.current !== attempt || Date.now() >= expiresAt) return;
    if (!res.ok) {
      setActiveAuth(null);
      setError(res.message);
      return;
    }
    if (!boundAuthorizationMatches(res.authorization, {
      stubId: stub.id, versionId: stub.currentVersionId, material, finish, size, quantity: 1,
      quoteId: q.quoteId, amountMinor: q.totalMinor, currency: q.currency,
      capabilityVersion: q.capabilityVersion, provider: "sandbox", destination,
      designGrantId: matchingApproval.approval.id, nowMs: Date.now(),
    })) return;
    setConfirmedTerms((previous) => ({ ...previous, [terms]: attempt }));
    setActiveAuth(res.authorization);
    setAuthNotice({
      authorizationId: res.authorization.authorizationId,
      message: `Order confirmed (${res.authorization.authorizationId.slice(0, 14)}…). Ready to place within 15 min.`,
    });
  }

  async function revokeAuth() {
    if (!stub || !validBoundAuth || authorizing) return;
    if (typeof revokeOrderConfirmation !== "function") return;
    const authorizationId = validBoundAuth.authorizationId;
    if (pendingRevocations.current.has(authorizationId)) return;
    pendingRevocations.current.add(authorizationId);
    setError("");
    const attempt = ++authAttempt.current;
    try {
      await revokeOrderConfirmation(stub.id, authorizationId);
      orderFlow.resetAttempt?.(authorizationId);
      if (!authMounted.current) return;
      setRevokedAuthIds((ids) => new Set(ids).add(authorizationId));
      setRevokedTerms((previous) => ({
        ...previous,
        [terms]: { quote: quoteTerms, attempt: Math.max(previous[terms]?.attempt ?? 0, attempt) },
      }));
      if (authAttempt.current !== attempt || Date.now() >= expiresAt) return;
      setActiveAuth(null);
      setAuthNotice({ revokedBinding: terms });
    } catch {
      if (!authMounted.current || authAttempt.current !== attempt || Date.now() >= expiresAt) return;
      setError("We couldn't revoke that confirmation right now. Try again in a moment.");
    } finally {
      pendingRevocations.current.delete(authorizationId);
    }
  }

  function submitOrder(guestContinuation: boolean) {
    if (!stub || !draft || paid || authorizing) return;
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
      setActiveAuth(null);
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

    const orderDraft = {
      stubIds: [stub.id],
      lines: [{ title: stub.event.title, material, finish, size, totalMinor: q.totalMinor, variantStatus: q.variantStatus }],
      capabilityVersion: q.capabilityVersion,
      totalMinor: q.totalMinor,
      currency: q.currency,
      quoteId: q.quoteId,
      method: "card" as const,
      email: email || undefined,
      handoff,
    };
    const onPlaced = () => upsertStub({ ...stub, material, finish, torn: true });

    // Guest continuation skips server authorization (guests cannot hold order authorizations).
    if (guestContinuation || !receipt.signedIn) {
      setPaid(true);
      // a sandbox card: nothing is charged. The order itself is reported by placeOrder once the server answers.
      flow("add_payment_info", { payment_type: "card", capability: "sandbox" });
      placeOrder(orderDraft, onPlaced);
      haptic([18, 40, 28]);
      return;
    }

    const attempt = ++authAttempt.current;
    const isCurrent = () => authMounted.current && authAttempt.current === attempt && Date.now() < expiresAt;
    const runWithStanding = (resolvedApprovals: ApprovalInfo[] | null, resolvedAuths: ServerOrderAuthView[] | null) => {
      if (!isCurrent()) return;
      if (!canAuthorizeSandbox && !physical) {
        // Live-mode direct digital delivery proceeds without a sandbox fulfillment authorization.
        setPaid(true);
        flow("add_payment_info", { payment_type: "card", capability: "sandbox" });
        placeOrder(orderDraft, onPlaced);
        haptic([18, 40, 28]);
        return;
      }

      const aprList = (resolvedApprovals ?? []).filter((a) => a.approval.purpose === "print.compose");
      const activeMatch =
        aprList.find(
          (a) =>
            a.status === "active" &&
            a.approval.binding.versionId === stub.currentVersionId &&
            matchesCurrentComposition(a, currentEdition, material, finish, size),
        ) ?? null;
      const latestApr = aprList[0] ?? null;
      const latestAuth = resolvedAuths?.[0] ?? null;

      if (requiresReconfirmation(activeMatch)) {
        setError("Your order confirmation was revoked. Confirm the updated terms again or review in studio before placing.");
        return;
      }
      if (!activeMatch && latestApr) {
        const msg =
          latestApr.status === "revoked"
            ? "Your print approval was revoked. Approve this stub again in studio before ordering."
            : latestApr.status === "expired"
              ? "Your print approval expired. Approve this stub again in studio before ordering."
              : latestApr.status === "stale"
                ? "This stub changed since your print approval. Review and approve again in studio before ordering."
                : "Your print approval covers a different material, finish, size, or version. Approve this choice in studio or switch back before ordering.";
        setError(msg);
        return;
      }
      if (!activeMatch && latestAuth && latestAuth.status !== "active") {
        setError("Your previous order confirmation is no longer valid. Review in studio and confirm again before ordering.");
        return;
      }

      if (activeMatch && destination) {
        flow("add_payment_info", { payment_type: "card", capability: "sandbox" });
        placeOrder(orderDraft, onPlaced, {
          requireAuthorization: true,
          isCurrent,
          stubId: stub.id,
          approvalId: activeMatch.approval.id,
          expectedVersionId: stub.currentVersionId,
          material,
          finish,
          size,
          quantity: 1,
          provider: "sandbox",
          quote: { id: q.quoteId, amountMinor: q.totalMinor, currency: q.currency },
          destination,
          capabilityVersion: q.capabilityVersion,
          existing: validBoundAuth,
          onAuthorized: (auth) => {
            setActiveAuth(auth);
            setPaid(true);
          },
          onDenied: (_code, msg) => {
            setPaid(false);
            setActiveAuth(null);
            setError(msg);
          },
        });
        haptic([18, 40, 28]);
        return;
      }

      // Unapproved demo-preview stub (no approval or authorization history on the server).
      setPaid(true);
      flow("add_payment_info", { payment_type: "card", capability: "sandbox" });
      placeOrder(orderDraft, onPlaced);
      haptic([18, 40, 28]);
    };

    if (fetchableStanding && !standingReady && standingPromise.current) {
      void standingPromise.current.then((res) => runWithStanding(res.approvals, res.authorizations));
      return;
    }
    runWithStanding(approvals, serverAuths);
  }

  // Signed out, Pay opens the sign-in sheet first; "Continue as guest" (or being signed in) goes straight on.
  function pay() {
    if (!stub || !draft || paid || authorizing) return;
    if (blockedByFacts) {
      setError(factBlockerNote ?? "Confirm required facts before printing.");
      return;
    }
    if (gate.ok && Date.now() < expiresAt && !receipt.problem && askToSignIn(receipt, () => guestPlacement.current?.())) return;
    submitOrder(!receipt.signedIn);
  }
  function placeAsGuest() {
    submitOrder(true);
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
  const authMinsLeft = validBoundAuth ? Math.max(0, Math.ceil((Date.parse(validBoundAuth.expiresAt) - now) / 60_000)) : 0;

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
            <p className="desk-label">Checkout</p>
            <h1 id="co-h" className={s.title}>
              {physical ? "Put it on paper." : "Keep it forever."}
            </h1>
          </header>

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
                  invalidateOnTermChange("size");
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
            {expired ? (
              <>
                <span data-announce>This quote has run out.</span>
                <TearLink
                  type="button"
                  onClick={() => {
                    authAttempt.current++;
                    const refreshed = nowMs();
                    flow("quote_refresh", { context: "checkout" });
                    setQuoteAt(refreshed);
                    setNow(refreshed);
                    setActiveAuth(null);
                    setError("");
                    setAuthNotice("");
                    orderFlow.resetAttempt?.();
                  }}
                >
                  Refresh the quote
                </TearLink>
              </>
            ) : (
              <span>
                Quote holds for {minsLeft} min
                <SourceMark p="estimated" />. A quote is not a charge or an order authorization. Prices are sandbox fixtures, not printer quotes · capability map {CAPABILITY_VERSION}.
              </span>
            )}
          </div>

          <div
            className={s.group}
            data-handoff={handoff.channel}
            data-order-auth-panel="true"
            style={{ padding: "12px 14px", border: "1px solid var(--desk-rule)", borderRadius: 6, minWidth: 0, overflowWrap: "anywhere" }}
          >
            <h2 className="desk-label" style={{ margin: 0 }}>
              {physical ? "Physical print handoff" : "Digital delivery handoff"}
            </h2>
            <p className={ui.status} style={{ margin: 0 }}>
              {handoff.summary}
            </p>
            <p className={ui.status} style={{ margin: 0 }}>
              Quote <span>{q.quoteId}</span> · {formatMoney(q.totalMinor)} {q.currency} max · qty 1 · version #{versionShort(stub.currentVersionId)} ·{" "}
              {q.sku ? `SKU ${q.sku}` : physical ? "SKU unconfirmed (sandbox)" : "PNG & wallet pass"}
            </p>
            {destination ? (
              <p className={ui.status} style={{ margin: 0 }}>
                {physical ? `Destination ref ${destination.ref}` : `Delivery target ${email || "this device / account"}`}
              </p>
            ) : null}
            {receipt.signedIn && !paid ? (
              !canAuthorizeSandbox && !physical ? (
                <p className={ui.status} style={{ margin: 0 }} data-order-auth-status="direct_digital">
                  Direct digital delivery (live mode — no physical fulfillment authorization required).
                </p>
              ) : matchingApproval ? (
                validBoundAuth ? (
                  <div style={{ display: "grid", gap: 6 }} data-order-auth-status="active">
                    <p className={ui.status} style={{ margin: 0 }}>
                      Order confirmed ({validBoundAuth.authorizationId}) · holds {authMinsLeft} min · provider {validBoundAuth.provider}.
                    </p>
                    <div>
                      <TearLink type="button" onClick={revokeAuth} disabled={authorizing}>
                        Revoke confirmation
                      </TearLink>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "grid", gap: 8 }} data-order-auth-status="ready">
                    <p className={ui.status} style={{ margin: 0 }}>
                      Print approval ready ({matchingApproval.approval.id}). Confirming binds this exact quote, version, and handoff before ordering.
                    </p>
                    <PaperButton
                      type="button"
                      block
                      onClick={confirmOrderAuthorization}
                      disabled={authorizing || !gate.ok || blockedByFacts || expired}
                    >
                      {authorizing ? "Confirming order…" : "Confirm & authorize order"}
                    </PaperButton>
                  </div>
                )
              ) : authBlockedReason ? (
                <p className={ui.err} style={{ margin: 0 }} data-order-auth-status="blocked" data-announce>
                  {authBlockedReason}{" "}
                  <TearAnchor href={`/studio/${stub.id}`}>Review in studio</TearAnchor>
                </p>
              ) : standingReady ? (
                <p className={ui.status} style={{ margin: 0 }} data-order-auth-status="unapproved">
                  No print approval on file yet (sandbox preview checkout only).{" "}
                  <TearAnchor href={`/studio/${stub.id}`}>Approve in studio</TearAnchor>
                </p>
              ) : null
            ) : null}
            {effectiveAuthNotice && !paid ? (
              <p className={ui.status} style={{ margin: 0 }} data-announce>
                {effectiveAuthNotice}
              </p>
            ) : null}
          </div>

          {paid ? null : <ReceiptField id="co-email" r={receipt} error={receipt.problem && error === receipt.problem ? error : ""} onChange={() => setError("")} />}

          {paid ? null : <PayResumeNote r={receipt} />}

          <div className={s.actions}>
            {paid ? (
              <div className={s.done}>
                <AfterPay placed={placed} email={email} signedIn={receipt.signedIn} progress={progress} onRetry={retry} />
                {placed?.order?.handoff?.authorizationId ? (
                  <p className={ui.status} style={{ margin: 0 }}>
                    Authorized handoff {placed.order.handoff.authorizationId} ({placed.order.handoff.channel}).
                  </p>
                ) : null}
              </div>
            ) : (
              <Stamp block onClick={pay} disabled={!gate.ok || blockedByFacts || authorizing || !!authBlockedReason}>
                {authorizing ? "Confirming order…" : `Pay ${formatMoney(q.totalMinor)}`}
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
            <PaperButton type="button" block onClick={(e) => toCart(e.currentTarget)} disabled={paid || authorizing || !gate.ok || blockedByFacts}>
              Add to cart
            </PaperButton>
          </div>

          <MarkLegend marks={legend} />
        </section>
      </div>
    </PageShell>
  );
}
