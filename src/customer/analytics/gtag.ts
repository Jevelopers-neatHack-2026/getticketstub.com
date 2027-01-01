// The GA4 adapter, through Google Tag Manager. Nothing here runs until the runtime has consent: no script, no
// dataLayer, no cookie. After consent it injects gtm.js once and pushes only what the runtime hands it. The
// container's Google tag is set to manual page views with Google signals and ad features off. The page pushed
// before gtm.js and every event carry an explicit sanitized page_location/page_referrer/page_title, so those hits
// never fall back to document.location, document.referrer or document.title (which can hold share tokens, typed
// input or stub titles). Hits the Google tag builds by itself are not covered: enhanced measurement must stay off
// in the GA stream. If the script is blocked or times out, the tag is disabled for the rest of the page.
import { EVENTS, INTERNAL_EVENTS, type EventSpec } from "./catalog";
import { GTM_CONTAINER_ID, type AnalyticsConfig } from "./config";
import type { SafeParams } from "./validate";

export interface PageContext {
  page_location: string;
  page_referrer: string;
  page_title: string;
}

export interface Transport {
  /** Inject and configure the tag. Resolves when it has loaded; rejects if blocked or too slow. */
  load(page: PageContext): Promise<void>;
  send(name: string, params: SafeParams): void;
  /** Withdrawal or load failure: stop collection now and remove GA's first-party cookies. Idempotent. */
  pause(): void;
  /** Consent given again in the same page after a withdrawal. */
  resume(page: PageContext): void;
}

/** Recommended ecommerce events whose single variant becomes GA's `items` array. */
const ITEM_EVENTS = new Set(["add_to_cart", "remove_from_cart", "begin_checkout", "view_item"]);

/**
 * Shape validated params the way GA ecommerce reads them: a variant id and quantity move into a
 * one-entry `items` array (GA ignores item fields at event level). Everything else passes through.
 */
export function toGaParams(name: string, params: SafeParams): Record<string, unknown> {
  if (!ITEM_EVENTS.has(name) || typeof params.item_id !== "string") return { ...params };
  const { item_id, quantity, ...rest } = params;
  const [material, finish, size] = item_id.split("_");
  const item: Record<string, string | number> = { item_id, item_category: material, item_variant: `${finish}_${size}` };
  if (typeof quantity === "number" && quantity > 0) item.quantity = quantity;
  return { ...rest, items: [item] };
}

/**
 * Every parameter the container reads, all undefined. GTM keeps dataLayer values between pushes, so each event
 * starts from this or it would inherit the previous event's parameters.
 */
export const EMPTY_PARAMS: Readonly<Record<string, undefined>> = Object.fromEntries(
  [
    ...Object.values<EventSpec>({ ...EVENTS, ...INTERNAL_EVENTS }).flatMap((spec) => [...Object.keys(spec.params), ...Object.keys(spec.fixed ?? {})]),
    "items", "schema_version", "deployment_env", "runtime_mode", "route_template",
    "page_location", "page_referrer", "page_title", "debug_mode",
  ].map((key) => [key, undefined]),
);

export const GTM_ORIGIN = "https://www.googletagmanager.com";
export const LOAD_TIMEOUT_MS = 10_000;

type GtagWindow = Window & { dataLayer?: unknown[]; [disable: `ga-disable-${string}`]: boolean | undefined };

/** Delete GA's cookies (_ga, _ga_<stream>) on this host and each parent domain GA may have used. */
export function clearGaCookies(doc: Document, hostname: string): void {
  let names: string[];
  try {
    names = doc.cookie
      .split(";")
      .map((c) => c.split("=")[0].trim())
      .filter((n) => n === "_ga" || n.startsWith("_ga_") || n === "_gid" || n === "_gat" || n.startsWith("_gat_"));
  } catch {
    return;
  }
  const parts = hostname.split(".");
  const domains = [""];
  for (let i = 0; i < parts.length - 1; i++) domains.push(`; domain=.${parts.slice(i).join(".")}`);
  for (const name of names) {
    for (const d of domains) {
      try {
        doc.cookie = `${name}=; Max-Age=0; path=/${d}`;
      } catch {
        /* a locked-down cookie jar is not our failure to surface */
      }
    }
  }
}

export function createGtagTransport(config: AnalyticsConfig, win: Window = window): Transport {
  const w = win as GtagWindow;
  const doc = win.document;
  const disableKey = `ga-disable-${config.measurementId}` as const;
  let loading: Promise<void> | null = null;
  /** The script failed or timed out: the tag stays disabled for the rest of this page, even if it runs late. */
  let dead = false;

  // Consent and set commands: Google reads the Arguments object, not an array, from the dataLayer.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  function gtag(..._args: unknown[]) {
    // eslint-disable-next-line prefer-rest-params
    (w.dataLayer ??= []).push(arguments);
  }

  const debugMode = config.debug ? true : undefined;

  function push(entry: Record<string, unknown>) {
    (w.dataLayer ??= []).push(entry);
  }

  function setPage(page: PageContext) {
    gtag("set", { ...page });
  }

  // Stop collection now. gtag.js reads ga-disable-<id> and the consent state when it runs, so a script
  // that arrives after this (a slow tag past its timeout) still sends nothing and sets no cookie.
  function disable() {
    w[disableKey] = true;
    if (w.dataLayer) gtag("consent", "update", { analytics_storage: "denied" });
    clearGaCookies(doc, win.location.hostname);
  }

  return {
    load(page) {
      if (loading) return loading;
      w[disableKey] = false;
      w.dataLayer ??= [];
      // Basic consent mode: the tag loads only after the visitor agreed to analytics. Advertising
      // storage and signals stay denied; there is no ad product in this app.
      gtag("consent", "default", {
        analytics_storage: "granted",
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
        functionality_storage: "denied",
        personalization_storage: "denied",
        security_storage: "granted",
      });
      gtag("set", "ads_data_redaction", true);
      gtag("set", "url_passthrough", false);
      // Read by the container's Google tag, which must have the sanitized page before it starts.
      push({ ...page, cookie_flags: "SameSite=Lax;Secure", debug_mode: debugMode });
      push({ "gtm.start": Date.now(), event: "gtm.js" });
      loading = new Promise<void>((resolve, reject) => {
        const script = doc.createElement("script");
        let settled = false;
        const timer = setTimeout(() => finish(new Error("timeout")), LOAD_TIMEOUT_MS);
        function finish(err?: Error) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          script.onload = null;
          script.onerror = null;
          if (err) {
            // Fail closed: blocked or too slow means off for this page, not "maybe later".
            dead = true;
            disable();
            try {
              script.remove?.();
            } catch {
              /* already detached */
            }
            reject(err);
          } else resolve();
        }
        script.async = true;
        script.src = `${GTM_ORIGIN}/gtm.js?id=${GTM_CONTAINER_ID}`;
        script.dataset.analytics = "gtm";
        script.onload = () => finish();
        script.onerror = () => finish(new Error("blocked"));
        doc.head.appendChild(script);
      });
      return loading;
    },
    send(name, params) {
      if (dead) return;
      // Keep the tag-wide page fields current as well. This narrows what gtag.js could attach to hits it
      // builds itself, but it is NOT a guarantee: enhanced measurement (history page views, scrolls,
      // outbound clicks) can read the real URL and must stay off in the GA stream settings.
      if (name === "page_view") setPage({ page_location: String(params.page_location), page_referrer: String(params.page_referrer), page_title: String(params.page_title) });
      const shaped = toGaParams(name, params);
      // GTM merges arrays, so a field of the previous item would survive in the new one: clear them first.
      if (shaped.items) push({ items: undefined });
      push({ ...EMPTY_PARAMS, ...shaped, debug_mode: debugMode, event: name });
    },
    pause() {
      disable();
    },
    resume(page) {
      if (dead) return;
      w[disableKey] = false;
      gtag("consent", "update", { analytics_storage: "granted" });
      setPage(page);
    },
  };
}
