import type { ProviderId, RestrictedProviderId } from "./providerIds";

// Shared provider labels and fallback contract. No provider URLs are fetched here.
export interface RestrictedProviderSpec {
  id: RestrictedProviderId;
  label: string;
  hosts: readonly string[];
  subdomains: boolean;
  /** When set, matching paths short-circuit before fetching and non-matching paths are refused. */
  eventPath?: RegExp;
  nonEventMessage?: string;
}

export const PROVIDERS: readonly RestrictedProviderSpec[] = [
  { id: "axs", label: "AXS", hosts: ["axs.com"], subdomains: true },
  { id: "seatgeek", label: "SeatGeek", hosts: ["seatgeek.com", "seatgeek.ca"], subdomains: true },
  { id: "stubhub", label: "StubHub", hosts: ["stubhub.com", "stubhub.ca", "stubhub.co.uk", "stubhub.ie", "viagogo.com"], subdomains: true },
  {
    id: "ra",
    label: "Resident Advisor",
    hosts: ["ra.co", "www.ra.co", "residentadvisor.net", "www.residentadvisor.net", "de.ra.co", "ja.ra.co"],
    subdomains: false,
    eventPath: /^\/events\/\d+\/?$/,
    nonEventMessage: "Use a Resident Advisor event link, not a listing or profile page.",
  },
  { id: "eventim", label: "EVENTIM", hosts: ["eventim.com", "eventim.us", "eventim.de", "eventim.co.uk"], subdomains: true },
  { id: "see_tickets", label: "See Tickets", hosts: ["seetickets.com", "seetickets.us"], subdomains: true },
  { id: "shotgun", label: "Shotgun", hosts: ["shotgun.live"], subdomains: true },
  { id: "etix", label: "Etix", hosts: ["etix.com"], subdomains: true },
  { id: "tixr", label: "Tixr", hosts: ["tixr.com"], subdomains: true },
  { id: "skiddle", label: "Skiddle", hosts: ["skiddle.com"], subdomains: true },
  { id: "fienta", label: "Fienta", hosts: ["fienta.com", "www.fienta.com"], subdomains: false },
  { id: "puntoticket", label: "Punto Ticket", hosts: ["puntoticket.com", "www.puntoticket.com"], subdomains: false },
  { id: "ticketbud", label: "Ticketbud", hosts: ["ticketbud.com"], subdomains: true },
  { id: "eventbee", label: "Eventbee", hosts: ["eventbee.com", "www.eventbee.com"], subdomains: false },
  { id: "moshtix", label: "Moshtix", hosts: ["moshtix.com.au", "www.moshtix.com.au", "moshtix.co.nz", "www.moshtix.co.nz"], subdomains: false },
  { id: "nolworld", label: "NOL World", hosts: ["world.nol.com"], subdomains: false },
  { id: "eplus", label: "eplus", hosts: ["eplus.jp", "www.eplus.jp"], subdomains: false },
  { id: "thaiticketmajor", label: "ThaiTicketMajor", hosts: ["thaiticketmajor.com", "www.thaiticketmajor.com", "booking.thaiticketmajor.com"], subdomains: false },
];

export type { ProviderId };
export interface ManualFallback {
  kind: "manual_event";
  provider: ProviderId;
  url: string;
  title: string;
}

export function providerForUrl(url: URL) {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return PROVIDERS.find((p) => p.hosts.some((root) => host === root || (p.subdomains && host.endsWith(`.${root}`))));
}

export function providerLabel(id: ProviderId): string {
  return PROVIDERS.find((p) => p.id === id)?.label ?? "This site";
}

/** Pre-fetch short-circuit for verified restricted event URL shapes. Listings and lookalikes are not events. */
export function isRestrictedEvent(url: URL): boolean {
  const provider = providerForUrl(url);
  return Boolean(provider?.eventPath?.test(url.pathname));
}

/** Return a non-event refusal message when a restricted provider defines strict event paths and the URL does not match. */
export function restrictedNonEventRefusal(url: URL): string | undefined {
  const provider = providerForUrl(url);
  if (!provider?.eventPath || provider.eventPath.test(url.pathname)) return undefined;
  return provider.nonEventMessage ?? `Use a ${provider.label} event link, not a listing or profile page.`;
}

export function manualFallback(url: URL): ManualFallback {
  const provider = providerForUrl(url)?.id ?? "unknown";
  const clean = new URL(url);
  clean.search = "";
  clean.hash = "";
  let slug = "";
  if (provider === "axs") slug = url.pathname.match(/\/events\/\d+\/([^/]+)/)?.[1] ?? "";
  if (provider === "stubhub") slug = url.pathname.match(/^\/([^/]+)\/event\/\d+/)?.[1] ?? "";
  try { slug = decodeURIComponent(slug); } catch { slug = ""; }
  const title = slug.replace(/[-_]+/g, " ").replace(/[\x00-\x1f\x7f]/g, "").slice(0, 200).trim();
  return { kind: "manual_event", provider, url: clean.href, title };
}

/** Validate response data before it becomes a browser link or form default. */
export function readManualFallback(value: unknown): ManualFallback | undefined {
  if (!value || typeof value !== "object") return;
  const v = value as Partial<ManualFallback>;
  if (v.kind !== "manual_event" || typeof v.url !== "string" || typeof v.title !== "string") return;
  try {
    const url = new URL(v.url);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    return manualFallback(url);
  } catch { return; }
}

export class AccessRestrictedError extends Error {
  constructor() { super("Event page access is restricted."); }
}

/** Strong challenge markers only; an ordinary error or event mentioning Cloudflare is insufficient. */
export function isAccessChallenge(status: number, headers: Headers, text = ""): boolean {
  if (headers.get("cf-mitigated") === "challenge" || headers.has("x-datadome") || /challenge|captcha/i.test(headers.get("x-amzn-waf-action") ?? "")) return true;
  const page = text.slice(0, 100_000);
  return /<title[^>]*>\s*(?:Vercel Security Checkpoint|Just a moment\.\.\.|Attention Required!(?:\s*\|\s*Cloudflare)?|Access Denied|Verification Required|Human [Vv]erification)\s*<\/title>/i.test(page)
    || /(?:captcha-delivery\.com|geo\.captcha-delivery\.com|challenges\.cloudflare\.com|awswaf\.com\/|static\.arkoselabs\.com)/i.test(page)
    || /(?:Checking your browser before accessing|Enable JavaScript and cookies to continue|id=["'](?:challenge-form|cf-challenge-running)["']|class=["'][^"']*cf-browser-verification|_cf_chl_opt)/i.test(page)
    || ((status === 403 || status === 429) && /(?:unusual traffic|sorry, you have been blocked|akamai.*(?:access denied|reference #))/i.test(page));
}
