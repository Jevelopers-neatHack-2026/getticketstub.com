import type { Metadata, Viewport } from "next";
import {
  Bebas_Neue,
  Fraunces,
  IBM_Plex_Mono,
  Inter_Tight,
  JetBrains_Mono,
  Libre_Baskerville,
  Oswald,
  Playfair_Display,
  Space_Grotesk,
} from "next/font/google";
import { Analytics } from "@/customer/analytics/Analytics";
import { analyticsConfigFromEnv } from "@/customer/analytics/config";
import { WebMcpMount } from "@/customer/studio/webmcp/WebMcpMount";
import { webMcpConfigFromEnv } from "@/customer/studio/webmcp/config";
import { DemoPill } from "@/customer/nav/DemoPill";
import { NavFrame } from "@/customer/nav/NavFrame";
import { configuredOrigin } from "@/server/http";
import "./globals.css";

const fraunces = Fraunces({
  subsets: ["latin"],
  axes: ["SOFT", "WONK", "opsz"],
  variable: "--font-display",
  display: "swap",
});

const interTight = Inter_Tight({
  subsets: ["latin"],
  variable: "--font-ui",
  display: "swap",
});

const playfairDisplay = Playfair_Display({
  subsets: ["latin"],
  style: ["normal", "italic"],
  variable: "--font-serif-editorial",
  display: "swap",
  preload: false,
});

const libreBaskerville = Libre_Baskerville({
  subsets: ["latin"],
  weight: ["400", "700"],
  style: ["normal", "italic"],
  variable: "--font-serif-book",
  display: "swap",
  preload: false,
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-sans-grotesk",
  display: "swap",
  preload: false,
});

const oswald = Oswald({
  subsets: ["latin"],
  variable: "--font-display-condensed",
  display: "swap",
  preload: false,
});

const bebasNeue = Bebas_Neue({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-display-poster",
  display: "swap",
  preload: false,
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  style: ["normal", "italic"],
  variable: "--font-mono-tech",
  display: "swap",
  preload: false,
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "600"],
  style: ["normal", "italic"],
  variable: "--font-mono-thermal",
  display: "swap",
  preload: false,
});

const FONT_VARIABLES = [
  fraunces.variable,
  interTight.variable,
  playfairDisplay.variable,
  libreBaskerville.variable,
  spaceGrotesk.variable,
  oswald.variable,
  bebasNeue.variable,
  jetbrainsMono.variable,
  ibmPlexMono.variable,
].join(" ");

// TICKETSTUB_RUNTIME_MODE is a runtime secret on the host, so render per request instead of
// baking the demo banner into the build. Analytics settings are read the same way: one build can run
// as production, preview or with analytics off.
export const dynamic = "force-dynamic";

const DESCRIPTION = "Paste your event link and we design a personalized keepsake stub of the night. Digital keepsake from $9; printed editions in preview.";

// Every page shares one link preview (Open Graph + X card); the image is app/opengraph-image.png and twitter-image.png.
// Absolute image URLs need the public origin: APP_URL on the host, getticketstub.com otherwise.
export function generateMetadata(): Metadata {
  return {
    metadataBase: new URL(configuredOrigin() ?? "https://getticketstub.com"),
    title: "TicketStub",
    description: "Turn your ticket into a stub worth keeping.",
    icons: { icon: "/brand/favicon.svg" },
    openGraph: {
      type: "website",
      siteName: "TicketStub",
      locale: "en_US",
      title: "TicketStub: keep the night",
      description: DESCRIPTION,
    },
    twitter: {
      card: "summary_large_image",
      title: "TicketStub: keep the night",
      description: DESCRIPTION,
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#F4ECDD", // paper by day: the OS theme never flips the chrome
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light" data-runtime-mode={process.env.TICKETSTUB_RUNTIME_MODE === "live" ? "live" : "demo"} className={FONT_VARIABLES}>
      <body>
        <NavFrame notice={process.env.TICKETSTUB_RUNTIME_MODE !== "live" ? <DemoPill /> : null}>
          {children}
        </NavFrame>
        <Analytics config={analyticsConfigFromEnv(process.env)} />
        <WebMcpMount config={webMcpConfigFromEnv(process.env)} />
      </body>
    </html>
  );
}
