import { parseLumaUrl } from "@/customer/studio/research/luma";
import { parseEventbriteUrl } from "@/customer/studio/research/eventbrite";
import { parseDiceUrl } from "@/customer/studio/research/dice";
import { parseMeetupUrl } from "@/customer/studio/research/meetup";
import { parsePoshUrl } from "@/customer/studio/research/posh";
import { parsePartifulUrl } from "@/customer/studio/research/partiful";
import { parseTicketTailorUrl } from "@/customer/studio/research/tickettailor";
import { parseHumanitixUrl } from "@/customer/studio/research/humanitix";
import { parseTitoUrl } from "@/customer/studio/research/tito";
import { parseBandsintownUrl } from "@/customer/studio/research/bandsintown";
import { parseSongkickUrl } from "@/customer/studio/research/songkick";
import { parseFeverUrl } from "@/customer/studio/research/fever";
import { parseTicketLeapUrl } from "@/customer/studio/research/ticketleap";
import { parseLeapUrl } from "@/customer/studio/research/leap";
import { parseFatsomaUrl } from "@/customer/studio/research/fatsoma";
import { parseWeezeventUrl } from "@/customer/studio/research/weezevent";
import { parseDistrictUrl } from "@/customer/studio/research/district";
import { parseFientaUrl } from "@/customer/studio/research/fienta";
import { parsePuntoticketUrl } from "@/customer/studio/research/puntoticket";
import { parseTicketbudUrl } from "@/customer/studio/research/ticketbud";
import { parseEventbeeUrl } from "@/customer/studio/research/eventbee";
import { parseMoshtixUrl } from "@/customer/studio/research/moshtix";
import { parseNolWorldUrl } from "@/customer/studio/research/nolworld";
import { parseEplusUrl } from "@/customer/studio/research/eplus";
import { parseThaiTicketMajorUrl } from "@/customer/studio/research/thaiticketmajor";
import { parseTicketSpiceUrl } from "@/customer/studio/research/ticketspice";
import { parseEventCreateUrl } from "@/customer/studio/research/eventcreate";
import { parseSimpleTixUrl } from "@/customer/studio/research/simpletix";
import { parseOnTheStageUrl } from "@/customer/studio/research/onthestage";
import { parseTryBookingUrl } from "@/customer/studio/research/trybooking";
import { parseQuicketUrl } from "@/customer/studio/research/quicket";
import { parsePeatixUrl } from "@/customer/studio/research/peatix";
import { parseOztixUrl } from "@/customer/studio/research/oztix";
import { parseTicketCoUrl } from "@/customer/studio/research/ticketco";
import { parseTicketpassUrl } from "@/customer/studio/research/ticketpass";
import { parseSisticUrl } from "@/customer/studio/research/sistic";
import { parseSymplaUrl } from "@/customer/studio/research/sympla";
import { parseShowpassUrl } from "@/customer/studio/research/showpass";
import { parseTicketinoUrl } from "@/customer/studio/research/ticketino";
import { parseTicketPiaUrl } from "@/customer/studio/research/ticketpia";
import { parseTicketmelonUrl } from "@/customer/studio/research/ticketmelon";
import { isRestrictedEvent, manualFallback, providerForUrl } from "@/customer/studio/research/access";
import { isFrontGateShortHost, isTicketWebHost, parseTicketmasterUrl, stripTrackingParams } from "@/customer/studio/research/ticketmaster";

// Client-safe URL intake parsing, validation and normalization equivalent to src/server/intake-url.ts.
// Must contain no server-only or Node built-in imports so browser intake screens can validate before dispatch.

export const INTAKE_URL_CHAR_LIMIT = 2048;
export const BATCH_LINK_LIMIT = 10;

export type IntakeRejection =
  | "url_too_long"
  | "url_malformed"
  | "unsupported_scheme"
  | "url_credentials"
  | "unsupported_port"
  | "blocked_destination";

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: IntakeRejection };

/** Human-readable refusal copy aligned with URL_REFUSAL in src/app/api/research/route.ts. */
export const URL_REFUSAL_REASONS: Record<IntakeRejection, string> = {
  url_too_long: "That link is too long. Paste the event page address.",
  url_malformed: "We couldn't read that link.",
  unsupported_scheme: "Only web links that start with http or https can be read.",
  url_credentials: "Links with a username or password in them can't be read. Paste the plain event page address.",
  unsupported_port: "That link uses a port we don't read. Paste the normal event page address.",
  blocked_destination: "That address isn't a public event page, so we can't read it.",
};

const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i;
const CONTROL = /[\x00-\x20\x7f-\x9f\s\\]/;
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".home.arpa", ".corp", ".intranet", ".localdomain"];

function parseIpv4Octets(ip: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return undefined;
  const octets: number[] = [];
  for (let i = 1; i <= 4; i++) {
    const part = m[i];
    if (part.length > 1 && part.startsWith("0")) return undefined;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
    octets.push(n);
  }
  return octets;
}

function expandIpv6(ip: string): number[] | undefined {
  if (!ip) return undefined;
  let text = ip;
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const p = parseIpv4Octets(v4[1]);
    if (!p) return undefined;
    text = text.slice(0, -v4[1].length) + ((p[0] << 8) | p[1]).toString(16) + ":" + ((p[2] << 8) | p[3]).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return undefined;
  const parts = [...head, ...Array<string>(fill).fill("0"), ...tail];
  if (parts.length !== 8 || parts.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return undefined;
  return parts.map((g) => parseInt(g, 16));
}

function isIpLiteral(ip: string): 0 | 4 | 6 {
  if (parseIpv4Octets(ip)) return 4;
  if (expandIpv6(ip)) return 6;
  return 0;
}

function ipv4Blocked(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

type Prefix = readonly [base: bigint, length: number];

function prefix(text: string): Prefix {
  const [addr, len] = text.split("/");
  const groups = expandIpv6(addr);
  if (!groups) throw new Error(`bad prefix ${text}`);
  return [groups.reduce((acc, g) => (acc << BigInt(16)) | BigInt(g), BigInt(0)), Number(len)];
}

function inPrefix(value: bigint, [base, length]: Prefix): boolean {
  const shift = BigInt(128 - length);
  return value >> shift === base >> shift;
}

const IPV6_ALLOCATED: Prefix[] = [
  "2001:200::/23", "2001:400::/23", "2001:600::/23", "2001:800::/22", "2001:c00::/23", "2001:e00::/23", "2001:1200::/23",
  "2001:1400::/22", "2001:1800::/23", "2001:1a00::/23", "2001:1c00::/22", "2001:2000::/19", "2001:4000::/23", "2001:4200::/23",
  "2001:4400::/23", "2001:4600::/23", "2001:4800::/23", "2001:4a00::/23", "2001:4c00::/23", "2001:5000::/20", "2001:8000::/19",
  "2001:a000::/20", "2001:b000::/20", "2003::/18", "2400::/12", "2410::/12", "2600::/12", "2610::/23", "2620::/23", "2630::/12",
  "2800::/12", "2a00::/12", "2a10::/12", "2c00::/12",
].map(prefix);

const IPV6_DENIED: Prefix[] = ["2001:db8::/32", "2620:4f:8000::/48"].map(prefix);

/** True for private, loopback, link-local, multicast, documentation and otherwise reserved addresses. */
export function isBlockedIpClient(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const kind = isIpLiteral(ip);
  if (kind === 4) {
    const octets = parseIpv4Octets(ip);
    return !octets || ipv4Blocked(octets[0], octets[1], octets[2]);
  }
  if (kind !== 6) return true;
  const groups = expandIpv6(ip);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  if (groups.every((g) => g === 0) || (groups.slice(0, 7).every((g) => g === 0) && g7 === 1)) return true;
  const embedded = [g6 >> 8, g6 & 255, g7 >> 8, g7 & 255] as const;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return ipv4Blocked(embedded[0], embedded[1], embedded[2]);
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return ipv4Blocked(embedded[0], embedded[1], embedded[2]);
  }
  if (g0 === 0x2002) return ipv4Blocked(g1 >> 8, g1 & 255, g2 >> 8);
  const value = groups.reduce((acc, g) => (acc << BigInt(16)) | BigInt(g), BigInt(0));
  if (IPV6_DENIED.some((p) => inPrefix(value, p))) return true;
  return !IPV6_ALLOCATED.some((p) => inPrefix(value, p));
}

function hostBlocked(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (isIpLiteral(host.replace(/^\[|\]$/g, ""))) return isBlockedIpClient(host);
  if (host === "localhost" || !host.includes(".")) return true;
  return BLOCKED_SUFFIXES.some((s) => host.endsWith(s));
}

function hasScheme(raw: string): boolean {
  return SCHEME.test(raw) || raw.startsWith("//");
}

/** Validates a URL instance using the same boundary rules as src/server/intake-url.ts. */
export function checkUrlClient(url: URL): UrlCheck {
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "unsupported_scheme" };
  if (url.href.length > INTAKE_URL_CHAR_LIMIT) return { ok: false, reason: "url_too_long" };
  if (url.username || url.password) return { ok: false, reason: "url_credentials" };
  if (url.port && url.port !== "80" && url.port !== "443") return { ok: false, reason: "unsupported_port" };
  if (!url.hostname || url.hostname.length > 253) return { ok: false, reason: "url_malformed" };
  if (hostBlocked(url.hostname)) return { ok: false, reason: "blocked_destination" };
  return { ok: true, url };
}

/**
 * Validates one pasted link without any network access. Bare "example.com/x" is read as https;
 * other schemes, credentials, non-standard ports or private/reserved hosts are rejected.
 */
export function parseIntakeUrlClient(input: string): UrlCheck {
  const raw = input.trim();
  if (raw.length > INTAKE_URL_CHAR_LIMIT) return { ok: false, reason: "url_too_long" };
  if (!raw || CONTROL.test(raw)) return { ok: false, reason: "url_malformed" };
  if (hasScheme(raw) && !/^https?:\/\//i.test(raw)) return { ok: false, reason: "unsupported_scheme" };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { ok: false, reason: "url_malformed" };
  }
  return checkUrlClient(url);
}

function normalizeUrlKey(url: URL): string {
  const u = new URL(url.href);
  u.hash = "";
  const host = u.hostname.toLowerCase();
  const port = (u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80") || !u.port ? "" : `:${u.port}`;
  const pathname = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "");
  return `${u.protocol}//${host}${port}${pathname}${u.search}`;
}

/** Deduplication key: provider identity or canonical URL when known, else normalized URL. */
export function normalizeIntakeUrlKey(url: URL): string {
  const luma = parseLumaUrl(url);
  if (luma?.kind === "event") {
    // Single-segment slugs keep their existing URL keys; explicit event IDs share one identity.
    return luma.url === `https://luma.com/${luma.id}` ? luma.url : luma.canonicalId;
  }
  const eb = parseEventbriteUrl(url);
  if (eb?.kind === "event") return eb.url;
  const dice = parseDiceUrl(url);
  if (dice?.kind === "event" && !dice.shortLink) return dice.url;
  const meetup = parseMeetupUrl(url);
  if (meetup?.kind === "event") return meetup.url;
  const posh = parsePoshUrl(url);
  if (posh?.kind === "event") return posh.url;
  const partiful = parsePartifulUrl(url);
  if (partiful?.kind === "event") return partiful.url;
  const tt = parseTicketTailorUrl(url);
  if (tt?.kind === "event") return tt.url;
  const hum = parseHumanitixUrl(url);
  if (hum?.kind === "event") return hum.url;
  const tito = parseTitoUrl(url);
  if (tito?.kind === "event") return tito.url;
  const bandsintown = parseBandsintownUrl(url);
  if (bandsintown?.kind === "event") return bandsintown.canonicalUrl;
  const songkick = parseSongkickUrl(url);
  if (songkick?.kind === "event") return songkick.canonicalUrl;
  const fever = parseFeverUrl(url);
  if (fever?.kind === "event") return fever.url;
  const ticketLeap = parseTicketLeapUrl(url);
  if (ticketLeap?.kind === "event") return ticketLeap.url;
  const leap = parseLeapUrl(url);
  if (leap?.kind === "event") return leap.url;
  const fatsoma = parseFatsomaUrl(url);
  if (fatsoma?.kind === "event") return fatsoma.canonicalUrl;
  const weezevent = parseWeezeventUrl(url);
  if (weezevent?.kind === "event") return weezevent.canonicalUrl;
  const district = parseDistrictUrl(url);
  if (district?.kind === "event") return district.url;
  const fienta = parseFientaUrl(url);
  if (fienta?.kind === "event") return fienta.url;
  const puntoticket = parsePuntoticketUrl(url);
  if (puntoticket?.kind === "event") return puntoticket.url;
  const ticketbud = parseTicketbudUrl(url);
  if (ticketbud?.kind === "event") return ticketbud.url;
  const eventbee = parseEventbeeUrl(url);
  if (eventbee?.kind === "event") return eventbee.canonicalUrl;
  const moshtix = parseMoshtixUrl(url);
  if (moshtix?.kind === "event") return moshtix.url;
  const nolworld = parseNolWorldUrl(url);
  if (nolworld?.kind === "event") return nolworld.canonicalUrl;
  const eplus = parseEplusUrl(url);
  if (eplus?.kind === "event") return eplus.url;
  const ttm = parseThaiTicketMajorUrl(url);
  if (ttm?.kind === "event") return ttm.url;
  const ticketSpice = parseTicketSpiceUrl(url);
  if (ticketSpice?.kind === "event") return ticketSpice.url;
  const eventCreate = parseEventCreateUrl(url);
  if (eventCreate?.kind === "event") return eventCreate.url;
  const simpleTix = parseSimpleTixUrl(url);
  if (simpleTix?.kind === "event") return simpleTix.url;
  const onTheStage = parseOnTheStageUrl(url);
  if (onTheStage?.kind === "event") return onTheStage.canonicalUrl;
  const tryBooking = parseTryBookingUrl(url);
  if (tryBooking?.kind === "event") return tryBooking.url;
  const quicket = parseQuicketUrl(url);
  if (quicket?.kind === "event" && !quicket.shortLink) return quicket.canonicalUrl;
  const peatix = parsePeatixUrl(url);
  if (peatix?.kind === "event") return peatix.url;
  const oztix = parseOztixUrl(url);
  if (oztix?.kind === "event") return oztix.url;
  const ticketco = parseTicketCoUrl(url);
  if (ticketco?.kind === "event") return ticketco.url;
  const ticketpass = parseTicketpassUrl(url);
  if (ticketpass?.kind === "event") return ticketpass.canonicalId;
  const sistic = parseSisticUrl(url);
  if (sistic?.kind === "event") return sistic.url;
  const sympla = parseSymplaUrl(url);
  if (sympla?.kind === "event") return sympla.url;
  const showpass = parseShowpassUrl(url);
  if (showpass?.kind === "event") return `https://www.showpass.com/${encodeURIComponent(showpass.slug.toLowerCase())}/`;
  const ticketpia = parseTicketPiaUrl(url);
  if (ticketpia?.kind === "event") return ticketpia.canonicalUrl;
  const ticketmelon = parseTicketmelonUrl(url);
  if (ticketmelon?.kind === "event") return ticketmelon.url;
  const ticketino = parseTicketinoUrl(url);
  if (ticketino?.kind === "event") return ticketino.canonicalId;

  const tm = parseTicketmasterUrl(url);
  if (tm) {
    const clean = tm.platform ? new URL(tm.url) : stripTrackingParams(new URL(tm.url));
    return normalizeUrlKey(clean);
  }
  if (isTicketWebHost(url.hostname) || isFrontGateShortHost(url.hostname)) return normalizeUrlKey(stripTrackingParams(url));

  const restrictedProvider = providerForUrl(url);
  if (restrictedProvider?.id === "billetto" && isRestrictedEvent(url)) {
    const billettoId = url.pathname.match(/^\/e\/[^/]+-(\d+)\/?$/i)?.[1];
    if (billettoId) return `billetto:event:${billettoId}`;
  }
  if (isRestrictedEvent(url)) return normalizeUrlKey(new URL(manualFallback(url).url));

  return normalizeUrlKey(url);
}
