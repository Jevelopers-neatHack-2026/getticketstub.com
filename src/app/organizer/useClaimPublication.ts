"use client";
import { useLayoutEffect, useRef, useState } from "react";
import type { OrganizerEventReply } from "@/customer/account/api";
import { accountRefreshFailures, getAccountState, pendingAccountRefresh, refreshAccount } from "@/customer/account/useAccount";
import { useProgress } from "@/customer/feedback-messages/progress";

export function useClaimPublication(accountId: string | undefined) {
  const [publication, setPublication] = useState<{ accountId: string; result: OrganizerEventReply } | "local" | null>(null);
  const [owner, setOwner] = useState<string>();
  const [verificationNeeded, setVerificationNeeded] = useState(false);
  const pending = useRef<{ accountId: string; result: OrganizerEventReply; accept: (result: OrganizerEventReply) => void } | null>(null);
  const verifying = useRef(false);
  const progress = useProgress();
  const accountChanged = owner !== undefined && owner !== accountId;

  function invalidateClaims() {
    // reset also drops any response still pending for the previous guest list.
    progress.reset();
    pending.current = null;
    verifying.current = false;
    setVerificationNeeded(false);
    setOwner(undefined);
    setPublication(null);
  }

  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (accountChanged) invalidateClaims();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountChanged]);

  async function publishGuests(requestAccountId: string, send: () => Promise<OrganizerEventReply>, accept: (result: OrganizerEventReply) => void = () => {}) {
    if (pending.current) return;
    setOwner(requestAccountId);
    const failures = accountRefreshFailures();
    const result = await progress.run(async () => {
      const reply = await send();
      // The focus check may still be finding out which account is signed in.
      const refresh = pendingAccountRefresh();
      const confirmed = !refresh || await refresh;
      return { reply, confirmed: confirmed && accountRefreshFailures() === failures };
    });
    if (result === undefined) return;
    progress.reset();
    const latest = getAccountState();
    if (latest.status !== "in" || latest.account.id !== requestAccountId) return;
    if (!result.confirmed) {
      pending.current = { accountId: requestAccountId, result: result.reply, accept };
      setVerificationNeeded(true);
      return;
    }
    setPublication({ accountId: requestAccountId, result: result.reply });
    accept(result.reply);
    return result.reply;
  }

  async function retryVerification() {
    const held = pending.current;
    if (!held || verifying.current) return;
    verifying.current = true;
    const confirmed = await progress.run(() => refreshAccount());
    if (pending.current !== held) return;
    verifying.current = false;
    if (confirmed === undefined) return;
    progress.reset();
    const latest = getAccountState();
    if (!confirmed || latest.status !== "in" || latest.account.id !== held.accountId) return;
    pending.current = null;
    setVerificationNeeded(false);
    setPublication({ accountId: held.accountId, result: held.result });
    held.accept(held.result);
  }

  function publishLocal() {
    invalidateClaims();
    setPublication("local");
  }

  const visible = publication === "local" || publication === null
    ? publication : publication.accountId === accountId ? publication.result : null;
  return { publication: visible, progress, invalidateClaims, publishGuests, publishLocal, verificationNeeded, retryVerification, watchAccount: owner !== undefined };
}
