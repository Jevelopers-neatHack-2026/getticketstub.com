import type { Metadata } from "next";
import OrganizerClient from "./OrganizerClient";
import { canonical } from "../site";

export const metadata: Metadata = {
  title: "Stubs for every guest · TicketStub",
  description: "Upload your guest list. Every guest gets their own stub.",
  alternates: canonical("/organizer"),
};

export default function OrganizerPage() {
  return <OrganizerClient />;
}
