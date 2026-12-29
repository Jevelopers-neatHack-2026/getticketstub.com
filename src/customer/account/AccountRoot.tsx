"use client";
// Mounted once, in NavFrame, on every route. It owns the sign-in sheet, keeps the wall synced while
// someone is signed in, and answers the two ways the emailed link can come back (?signedIn=1, ?signin=expired).
import { useEffect, useState } from "react";
import { Stamped, TearLink } from "@/customer/desk/Desk";
import { haptic } from "@/customer/studio/feedback";
import { messageFor } from "@/customer/feedback-messages/messages";
import { signInToPublish } from "./organizerSignIn";
import { SignInSheet } from "./SignInSheet";
import { closeSignIn, getSignInRequest, isPaySignIn, markPayResumed, openSignIn, payReturnTo, useSignInRequest } from "./signin";
import { startSync, syncNow, WALL_SYNC_RESULT, type SyncResult, type SyncResultEvent } from "./sync";
import { getAccountState, pendingAccountRefresh, refreshAccount, useAccount } from "./useAccount";
import { isSavingOff, SAVING_OFF_LINE } from "./saving";
import { flow } from "@/customer/flows/events";
import s from "./account.module.css";

/** The emailed link's return is reported once per page load, even when a remount (Strict Mode) runs the effect again. */
let returnReported = false;

type Slip = { id: number; kind: "saved"; text: string } | { id: number; kind: "expired" } | { id: number; kind: "offline" } | { id: number; kind: "unconfirmed"; retry: () => void } | { id: number; kind: "savingOff" } | { id: number; kind: "local"; text: string };

const localFailure = (r: SyncResult): boolean => !!(r.localReadFailed || r.localPersistenceFailed);
const localMessage = (r: SyncResult): string => r.remoteAcknowledged
  ? "The server acknowledged your wall, but this browser could not safely update its saved data. Keep this page open and retry."
  : "Some saved data on this browser could not be read. Nothing was sent to the server. Keep this page open and retry.";

const stubs = (n: number) => `${n} ${n === 1 ? "stub" : "stubs"}`;

function landed(): "signedIn" | "expired" | null {
  const q = new URLSearchParams(window.location.search);
  if (q.get("signedIn") === "1") return "signedIn";
  if (q.get("signin") === "expired") return "expired";
  return null;
}

export function AccountRoot() {
  const request = useSignInRequest();
  const { status, account, savingOff } = useAccount();
  const signedInAccountId = account?.id;
  const [slip, setSlip] = useState<Slip | null>(null);
  const [leavingId, setLeavingId] = useState<number | null>(null);
  const leaving = !!slip && leavingId === slip.id;

  // Read the address before any screen tidies it (the wall drops its own params when a stub lands).
  const [came] = useState(() => (typeof window === "undefined" ? null : landed()));

  useEffect(() => {
    if (!came) return;
    const q = new URLSearchParams(window.location.search);
    q.delete("signedIn");
    q.delete("signin");
    const rest = q.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
    const path = window.location.pathname;
    const claimReturn = /^\/claim\/(?:g\/)?[^/]+\/?$/.test(path) ? `${path}${rest ? `?${rest}` : ""}` : undefined;
    const payReturn = q.get("resume") === "pay" ? payReturnTo() : undefined;
    const retry = () => {
      if (claimReturn) openSignIn({ reason: "claim", returnTo: claimReturn });
      else if (payReturn) openSignIn({ reason: "checkout", returnTo: payReturn });
      else if (/^\/organizer\/?$/.test(path)) signInToPublish();
      else if (/^\/account\/?$/.test(path)) openSignIn({ reason: "save", returnTo: "/account" });
      else openSignIn({ reason: "save" });
    };
    let live = true;
    if (came === "expired") {
      if (!returnReported) flow("sign_in_return", { result: "expired" });
      returnReported = true;
      // after hydration, so the server's markup and the first client render agree
      void Promise.resolve().then(() => { if (live) setSlip({ id: Date.now(), kind: "expired" }); });
      return () => { live = false; };
    }
    void (async () => {
      let refreshed = true;
      try { refreshed = await refreshAccount(); } catch { refreshed = false; }
      // signed in only when the server's /api/auth/me says so, not because the address carries ?signedIn=1
      const current = getAccountState();
      const confirmed = refreshed && current.status === "in";
      if (!returnReported) flow("sign_in_return", { result: confirmed ? "signed_in" : "not_signed_in" });
      returnReported = true;
      if (!live) return;
      if (isSavingOff()) {
        setSlip({ id: Date.now(), kind: "savingOff" });
        return;
      }
      if (!confirmed || current.status !== "in") {
        setSlip({ id: Date.now(), kind: "unconfirmed", retry });
        return;
      }
      const accountId = current.account.id;
      const r = await syncNow();
      const latest = getAccountState();
      if (!live || r.cancelled || latest.status !== "in" || latest.account.id !== accountId || r.accountId !== accountId) return;
      if (isSavingOff()) {
        setSlip({ id: Date.now(), kind: "savingOff" });
        return;
      }
      haptic([14]);
      setSlip(localFailure(r) ? { id: Date.now(), kind: "local", text: localMessage(r) } : r.ok ? { id: Date.now(), kind: "saved", text: r.count > 0 ? `Saved. ${stubs(r.count)} on your wall.` : "Saved. Your wall is ready." } : { id: Date.now(), kind: "offline" });
    })();
    return () => {
      live = false;
    };
  }, [came]);

  // Signed in: merge now, then on every change and on focus.
  useEffect(() => {
    if (status !== "in") return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) setSlip(previous => previous?.kind === "unconfirmed" ? null : previous);
    });
    const result = (event: Event) => {
      const r = (event as CustomEvent<SyncResultEvent>).detail;
      const current = getAccountState();
      if (current.status !== "in" || !r.accountId || r.accountId !== current.account.id) return;
      if (localFailure(r)) setSlip({ id: Date.now(), kind: "local", text: localMessage(r) });
      else if (r.ok) setSlip(previous => previous?.kind === "local" ? null : previous);
    };
    window.addEventListener(WALL_SYNC_RESULT, result);
    void syncNow();
    const stop = startSync();
    return () => { active = false; stop(); window.removeEventListener(WALL_SYNC_RESULT, result); };
  }, [status, signedInAccountId]);

  // Link sent from a pay step, opened in another tab of this browser: the cookie is shared, so ask the server on focus
  // and every few seconds, and when it says signed in, hand the person back to the pay step they left. A link opened
  // on another device can't be seen from here. A retry may have no guest button.
  const payLinkSent = request?.sent && isPaySignIn(request) ? request.sent : null;
  useEffect(() => {
    if (!payLinkSent) return;
    let live = true;
    const ask = () => void (async () => {
      try {
        await pendingAccountRefresh();
        if (!live || !(await refreshAccount()) || !live) return;
        const current = getAccountState();
        if (getSignInRequest()?.sent !== payLinkSent || payLinkSent.priorSession === undefined ||
            current.status !== "in" || !current.account.sessionMarker ||
            current.account.sessionMarker === payLinkSent.priorSession ||
            current.account.email.trim().toLowerCase() !== payLinkSent.email.trim().toLowerCase()) return;
        markPayResumed();
        closeSignIn();
      } catch { /* Keep the instructions open until a refresh succeeds. */ }
    })();
    const t = setInterval(ask, 3000);
    window.addEventListener("focus", ask);
    document.addEventListener("visibilitychange", ask);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener("focus", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [payLinkSent]);

  const retryDisabled = slip?.kind === "unconfirmed" && savingOff;

  // Recovery and local persistence slips wait to be answered; the others lift away.
  useEffect(() => {
    if (!slip || (slip.kind === "expired" || (slip.kind === "unconfirmed" && !retryDisabled) || slip.kind === "local")) return;
    const a = setTimeout(() => setLeavingId(slip.id), 4600);
    const b = setTimeout(() => setSlip(null), 4920);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, [slip, retryDisabled]);

  return (
    <>
      <SignInSheet request={request} />
      {slip ? (
        <div className={s.toast} data-leaving={leaving} data-persistence={slip.kind === "local"} key={slip.id}>
          {slip.kind === "saved" ? (
            <>
              <Stamped>Saved</Stamped>
              <p className={s.toastText} data-announce>{slip.text.replace(/^Saved\.\s*/, "")}</p>
            </>
          ) : slip.kind === "local" ? (
            <>
              <p className={s.toastText} role="status" data-announce>{slip.text}</p>
              <TearLink type="button" onClick={() => void syncNow()}>Retry saving on this device</TearLink>
            </>
          ) : slip.kind === "savingOff" || retryDisabled ? (
            <p className={s.toastText} data-announce>{SAVING_OFF_LINE}</p>
          ) : slip.kind === "unconfirmed" ? (
            <>
              <p className={s.toastText} data-announce>We couldn&apos;t confirm your sign-in. Please try signing in again.</p>
              <TearLink type="button" onClick={() => { setSlip(null); slip.retry(); }}>Sign in</TearLink>
              <TearLink type="button" onClick={() => setSlip(null)}>Dismiss</TearLink>
            </>
          ) : slip.kind === "offline" ? (
            <p className={s.toastText} data-announce>You&apos;re signed in. We&apos;ll save your wall as soon as we can reach the server.</p>
          ) : (
            <>
              <p className={s.toastText} data-announce>{messageFor("signin_expired").message} We can send a fresh one.</p>
              <TearLink
                type="button"
                onClick={() => {
                  setSlip(null);
                  openSignIn({ reason: "save" });
                }}
              >
                {messageFor("signin_expired").action?.label}
              </TearLink>
              <TearLink type="button" onClick={() => setSlip(null)}>
                Dismiss
              </TearLink>
            </>
          )}
        </div>
      ) : null}
    </>
  );
}
