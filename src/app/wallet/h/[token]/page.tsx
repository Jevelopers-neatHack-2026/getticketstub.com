import type { Metadata } from "next";
import HandoffClient from "./HandoffClient";

export const metadata: Metadata = { title: "Wallet Handoff · TicketStub" };

export default async function WalletHandoffPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <HandoffClient token={decodeURIComponent(token)} />;
}
