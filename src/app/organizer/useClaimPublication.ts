"use client";
import { useLayoutEffect, useState } from "react";
import type { OrganizerEventReply } from "@/customer/account/api";
import { getAccountState, pendingAccountRefresh } from "@/customer/account/useAccount";
import { useProgress } from "@/customer/feedback-messages/progress";

export function useClaimPublication(accountId: string | undefined) {
  const [publication, setPublication] = useState<{ accountId: string; result: OrganizerEventReply } | "local" | null>(null);
  const [owner, setOwner] = useState<string>();
  const progress = useProgress();
  const accountChanged = owner !== undefined && owner !== accountId;

  function invalidateClaims() {
    // reset also drops any response still pending for the previous guest list.
    progress.reset();
    setOwner(undefined);
    setPublication(null);
  }

  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (accountChanged) invalidateClaims();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountChanged]);

  async function publishGuests(requestAccountId: string, send: () => Promise<OrganizerEventReply>) {
    setOwner(requestAccountId);
    const result = await progress.run(async () => {
      const reply = await send();
      // The focus check may still be finding out which account is signed in.
      const refresh = pendingAccountRefresh();
      return refresh && !await refresh ? null : reply;
    });
    if (result === undefined) return;
    progress.reset();
    const latest = getAccountState();
    if (!result || latest.status !== "in" || latest.account.id !== requestAccountId) return;
    setPublication({ accountId: requestAccountId, result });
    return result;
  }

  function publishLocal() {
    progress.reset();
    setOwner(undefined);
    setPublication("local");
  }

  const visible = publication === "local" || publication === null
    ? publication : publication.accountId === accountId ? publication.result : null;
  return { publication: visible, progress, invalidateClaims, publishGuests, publishLocal, watchAccount: owner !== undefined };
}
