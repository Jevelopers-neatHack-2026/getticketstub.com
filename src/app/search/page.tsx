import type { Metadata } from "next";
import { Suspense } from "react";
import { SearchShows } from "./SearchShows";
import { canonical } from "../site";

export const metadata: Metadata = {
  title: "Search for your show · TicketStub",
  alternates: canonical("/search"),
};

export default function SearchPage() {
  return (
    <Suspense fallback={null}>
      <SearchShows />
    </Suspense>
  );
}
