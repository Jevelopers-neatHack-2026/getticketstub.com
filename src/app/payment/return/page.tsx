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
        body="Before making another payment, check your email for a receipt and, if you have an account, check your orders. If you're still unsure, check with your payment provider."
      >
        <StampLink href="/cart">Back to your cart</StampLink>
        <PaperLink href="/account">Your account</PaperLink>
        <PaperLink href="/wall">Your wall</PaperLink>
      </EmptyState>
    </main>
  );
}
