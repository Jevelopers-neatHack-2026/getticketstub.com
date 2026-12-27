import type { Metadata } from "next";
import { EmptyState, PaperLink, StampLink } from "@/customer/pages/ui";

export const metadata: Metadata = { title: "Payment · TicketStub", robots: { index: false } };

/** The return URL cannot confirm payment; the signed provider webhook determines order status. */
export default function PaymentReturn() {
  return (
    <main className="desk-surface" style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: "var(--ts-space-5)" }}>
      <EmptyState
        kind="stub"
        title="Your payment status is not confirmed here."
        body="An order can appear in your account before payment clears. Before paying again, check your email for a receipt or contact your payment provider."
      >
        <StampLink href="/cart">Back to your cart</StampLink>
        <PaperLink href="/account">Your account</PaperLink>
        <PaperLink href="/wall">Your wall</PaperLink>
      </EmptyState>
    </main>
  );
}
