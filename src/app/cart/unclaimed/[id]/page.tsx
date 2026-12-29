import type { Metadata } from "next";
import UnclaimedClient from "./UnclaimedClient";

export const metadata: Metadata = { title: "An unclaimed seat · TicketStub" };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default async function UnclaimedPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const raw = sp.seat;
  const parsed = typeof raw === "string" && /^(0|[1-9]\d*)$/.test(raw) ? Number(raw) : NaN;
  const seat = raw === undefined ? undefined : Number.isSafeInteger(parsed) ? parsed : null;
  return <UnclaimedClient id={decodeURIComponent(id)} seatIndex={seat} />;
}
