"use client";
import { useEffect } from "react";
import { EmptyState, PaperLink, StampLink, TearAnchor } from "@/customer/pages/ui";
import { PaperButton } from "@/customer/desk/Desk";

/** A screen threw while rendering; offer recovery without assuming a save succeeded. */
export default function RouteError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("[app] route error");
  }, [error]);
  return (
    <main className="desk-surface" role="alert" style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: "var(--ts-space-5)" }}>
      <EmptyState kind="stub" title="The press jammed." body="Something went wrong. Recent changes may not have been saved. Try again or check your wall.">
        <PaperButton onClick={() => retry()}>Try again</PaperButton>
        <StampLink href="/make">Make a stub</StampLink>
        <PaperLink href="/wall">Your wall</PaperLink>
        <TearAnchor href="/help">Help</TearAnchor>
      </EmptyState>
    </main>
  );
}
