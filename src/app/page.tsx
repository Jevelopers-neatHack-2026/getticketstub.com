import type { Metadata } from "next";
import { Landing } from "@/customer/landing/Landing";
import { StudioStart } from "@/customer/start/StudioStart";
import { SITE_ORIGIN, canonical } from "./site";

export const metadata: Metadata = {
  title: "Personalized keepsake ticket stubs · TicketStub",
  description: "Paste an event link and we design a personalized keepsake ticket stub for the concert, festival, game or show you want to remember. Printed editions are in preview.",
  alternates: canonical("/"),
};

// Only what the page itself says: the name, the address, the mark and the footer's own description.
const STRUCTURED_DATA = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${SITE_ORIGIN}/#organization`,
      name: "TicketStub",
      url: SITE_ORIGIN,
      logo: `${SITE_ORIGIN}/brand/app-icon.svg`,
      description: "Personalized ticket stub keepsakes for the concerts, festivals, games and shows you want to remember.",
    },
    {
      "@type": "WebSite",
      "@id": `${SITE_ORIGIN}/#website`,
      name: "TicketStub",
      alternateName: "getticketstub",
      url: SITE_ORIGIN,
      inLanguage: "en",
      publisher: { "@id": `${SITE_ORIGIN}/#organization` },
    },
  ],
};

export default function Home() {
  // the landing page's hero, then the studio start on the cream paper desk, then the rest of the landing page
  return (
    <>
      <Landing>
        <div id="start" className="desk-surface">
          <StudioStart />
        </div>
      </Landing>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(STRUCTURED_DATA) }} />
    </>
  );
}
