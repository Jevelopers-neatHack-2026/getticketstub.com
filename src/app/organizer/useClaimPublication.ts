"use client";
import { useState } from "react";
import type { OrganizerEventReply } from "@/customer/account/api";
import { useProgress } from "@/customer/feedback-messages/progress";

export function useClaimPublication() {
  const [publication, setPublication] = useState<OrganizerEventReply | "local" | null>(null);
  const progress = useProgress();

  function invalidateClaims() {
    // reset also drops any response still pending for the previous guest list.
    progress.reset();
    setPublication(null);
  }

  async function publishGuests(send: () => Promise<OrganizerEventReply>) {
    const result = await progress.run(send);
    if (result) {
      progress.reset();
      setPublication(result);
    }
    return result;
  }

  function publishLocal() {
    progress.reset();
    setPublication("local");
  }

  return { publication, progress, invalidateClaims, publishGuests, publishLocal };
}
