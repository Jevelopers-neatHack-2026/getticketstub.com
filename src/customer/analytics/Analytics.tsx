"use client";
// Mounted once in the root layout. Points the runtime at this deployment (settings come from the server
// per request), follows the consent choice, records one page view per App Router navigation and
// reports Web Vitals and route timing. With no configuration it renders nothing and sends nothing.
import { usePathname, useSearchParams } from "next/navigation";
import { useReportWebVitals } from "next/web-vitals";
import { Suspense, useLayoutEffect, useState, type ReactNode } from "react";
import { isAnalyticsConfig, type AnalyticsConfig } from "./config";
import { readConsent, subscribeConsent } from "./consent";
import { ConsentControls } from "./ConsentControls";
import { isStaffPath } from "./routes";
import { configureAnalytics, recordPageView, setRejectHandler, trackInternal, updateConsent } from "./runtime";
import { takeRouteTiming, vitalParams } from "./timing";

function PageViews() {
  const pathname = usePathname();
  const search = useSearchParams();
  const query = search?.toString() ?? "";
  // A layout effect: React runs every layout effect of a commit before any passive effect, so the new page is
  // recorded before the new route's mount effects (organizer_step, wall_view, studio_open) are tracked and
  // stamped. A click handler that navigates still runs before the commit, so it keeps the page it was on.
  useLayoutEffect(() => {
    if (!pathname) return;
    const fresh = recordPageView(pathname, query);
    if (!fresh) return;
    // End the route timing after the new route has painted.
    const raf = requestAnimationFrame(() => {
      const timing = takeRouteTiming();
      if (timing) trackInternal("route_timing", timing);
    });
    return () => cancelAnimationFrame(raf);
  }, [pathname, query]);
  return null;
}

function Vitals() {
  useReportWebVitals((metric) => {
    const params = vitalParams(metric);
    if (params) trackInternal("web_vital", params);
  });
  return null;
}

/**
 * Settings and the stored choice are applied in a layout effect: React runs every layout effect of a commit
 * before any passive effect, so the runtime is configured (and a remembered "Allow" applied) before page
 * components' mount effects send studio_open, wall_view and the like, although this component sits after the
 * page in the layout. Nothing happens during render. Events sent before the first page view is recorded are
 * held by the runtime and stamped with that page.
 */
function Runtime({ config }: { config: AnalyticsConfig }) {
  const { measurementId, environment, runtimeMode, debug } = config;
  useLayoutEffect(() => {
    configureAnalytics({ config: { measurementId, environment, runtimeMode, debug } });
    if (process.env.NODE_ENV !== "production") {
      setRejectHandler((name, reason) => console.warn(`[analytics] dropped ${name}: ${reason}`));
    }
    updateConsent(readConsent());
    return subscribeConsent(updateConsent);
  }, [measurementId, environment, runtimeMode, debug]);
  return null;
}

/**
 * Staff pages are not measured: opened directly, they never load the tag or ask for a choice. Once a public page has
 * been shown, everything stays mounted, on staff pages too: the tag may be loaded, so a withdrawal (here or in another
 * tab) must still reach it, and remounting Vitals would repeat its reports. The runtime sends nothing for staff pages.
 * The pathname is read here, not in Analytics, because re-rendering Vitals on a navigation also repeats its reports.
 */
function PublicLanding({ children }: { children: ReactNode }) {
  const isPublic = !isStaffPath(usePathname() ?? "");
  const [started, setStarted] = useState(isPublic);
  if (isPublic && !started) setStarted(true);
  return started || isPublic ? children : null;
}

export function Analytics({ config }: { config: AnalyticsConfig | null }) {
  if (!isAnalyticsConfig(config)) return null;
  return (
    <PublicLanding>
      <Runtime config={config} />
      <Suspense fallback={null}>
        <PageViews />
      </Suspense>
      <Vitals />
      <ConsentControls />
    </PublicLanding>
  );
}
