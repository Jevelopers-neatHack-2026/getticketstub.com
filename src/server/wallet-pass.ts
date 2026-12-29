// Pure Node.js (.pkpass + Google Wallet JWT) commemorative keepsake pass builders.
// Zero app/DB imports so offline tests and fixtures run directly under plain Node.
// Keepsake passes are Apple `generic` / Google `GenericClass`+`GenericObject` only and always
// declare "Commemorative keepsake — not valid for admission."
import { X509Certificate, createHash, createPrivateKey, createSign, sign as cryptoSign } from "node:crypto";
import { deflateRawSync, deflateSync } from "node:zlib";

export const KEEPSAKE_DISCLAIMER = "Commemorative keepsake — not valid for admission.";
export const PKPASS_MIME = "application/vnd.apple.pkpass";
export const GOOGLE_SAVE_ORIGIN = "https://pay.google.com/gp/v/save/";

export interface KeepsakePassStub {
  id: string;
  currentVersionId: string;
  material: string;
  finish: string;
  versions: {
    id: string;
    edition: string | null;
    art: { kind: string; src?: string | null; seed: number; vibe?: string; provenance: string };
  }[];
  event: {
    type: string;
    title: string;
    subtitle?: string | null;
    venue?: string | null;
    city?: string | null;
    dateISO?: string | null;
    seat?: string | null;
    facts?: { id: string; clientEntityKey?: string | null; value?: string }[] | null;
    assets?: { id: string; label: string; sourceUrl?: string; status: "allowed" | "blocked" | "unknown" }[];
  };
  personal: {
    titleColor: string | null;
    foilTitle: boolean;
    guestName?: string | null;
    hiddenFields: string[];
  };
}

export interface KeepsakePassModel {
  stubId: string;
  revisionId: string;
  title: string;
  displayTitle: string;
  subtitle?: string;
  dateDisplay: string;
  venueDisplay: string;
  seatDisplay?: string;
  guestName?: string;
  edition: string;
  finish: string;
  backgroundColor: string;
  foregroundColor: string;
  labelColor: string;
  /** Public HTTPS artwork URL only when explicitly permission-cleared (`status === "allowed"`). */
  publicArtworkUrl?: string;
  /** Scoped opaque memory-page URL only when explicitly shared and opted in. Never an admission barcode. */
  memoryUrl?: string;
  disclaimer: string;
}

export interface ApplePassCredentials {
  passTypeId: string;
  teamId: string;
  passCertPem: string;
  passKeyPem: string;
  passKeyPassphrase?: string;
  wwdrCertPem: string;
}

export interface GoogleWalletCredentials {
  issuerId: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
  classSuffix?: string;
}

// ---------------------------------------------------------------------------------------------
// Content mapping (no admission barcodes, no auto-expiry on historical dates, private art kept out)
// ---------------------------------------------------------------------------------------------

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function truncate(s: string, max: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function formatHistoricalDate(dateISO?: string | null): string {
  if (!dateISO || !/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return "Date not listed";
  const d = new Date(`${dateISO}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateISO;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

class UnreadablePassContent extends Error {}

export function buildKeepsakePassModel(
  stub: KeepsakePassStub,
  opts: { memoryUrl?: string } = {},
): KeepsakePassModel {
  return mapKeepsakePassModel(stub, opts.memoryUrl);
}

/** Return null when stored data needed for the pass is unreadable. */
export function buildComparableKeepsakePassModel(stub: KeepsakePassStub, provider: "apple" | "google", legacy = false): KeepsakePassModel | null {
  try {
    return mapKeepsakePassModel(stub, undefined, provider, legacy);
  } catch (err) {
    if (err instanceof UnreadablePassContent) return null;
    throw err;
  }
}

function mapKeepsakePassModel(
  stub: KeepsakePassStub,
  shareUrl?: string,
  comparisonProvider?: "apple" | "google",
  legacy = false,
): KeepsakePassModel {
  // Check legacy values at the point where selection or rendering reads them.
  const check = (readable: boolean) => {
    if (comparisonProvider && !readable) throw new UnreadablePassContent();
  };
  const text = <T extends string | null | undefined>(value: T): T => {
    check(value == null || typeof value === "string");
    return value;
  };
  const hiddenFields = stub.personal.hiddenFields;
  check(hiddenFields == null || (Array.isArray(hiddenFields) && hiddenFields.every((field) => typeof field === "string")));
  const hidden = new Set(hiddenFields ?? []);
  check(Array.isArray(stub.versions));
  const v = stub.versions.find((version) => {
    check(version != null && typeof version === "object");
    return version.id === stub.currentVersionId;
  }) ?? stub.versions[0];
  check(v == null || typeof v.id === "string");

  const hiddenFact = (id: string, value?: string | null) => {
    if (hidden.has(id)) return true;
    const entries = stub.event.facts ?? [];
    check(Array.isArray(entries));
    const facts = entries.filter((fact) => {
      check(fact != null && typeof fact === "object");
      return fact.id === id;
    });
    // Corrections update both the fact value and the event field. When this identifies
    // one supplier, other local facts do not control it. Ambiguous data stays hidden.
    const matching = facts.length > 1 && value != null
      ? facts.filter((fact) => text(fact.value)?.trim() === text(value).trim())
      : [];
    const candidates = matching.length === 1 ? matching : facts;
    return candidates.some((fact) => {
      const key = text(fact.clientEntityKey);
      return key != null && hidden.has(key);
    });
  };
  const rawTitle = (text(stub.event.title) || "Untitled event").replace(/\s+/g, " ").trim();
  const subtitle = hidden.has("subtitle") ? undefined : text(stub.event.subtitle)?.trim();
  const venueParts = [
    hiddenFact("venue", stub.event.venue) ? undefined : text(stub.event.venue)?.trim(),
    hiddenFact("city", stub.event.city) ? undefined : text(stub.event.city)?.trim(),
  ].filter((x): x is string => Boolean(x));
  const venueDisplay = venueParts.length ? truncate(venueParts.join(", "), 120) : "Venue not listed";
  const dateDisplay = hiddenFact("date", stub.event.dateISO) ? "Date hidden" : formatHistoricalDate(text(stub.event.dateISO));
  const seat = hiddenFact("seat", stub.event.seat) ? undefined : text(stub.event.seat)?.trim();
  const guestName = text(stub.personal.guestName)?.trim();

  const art = hidden.has("art") || (comparisonProvider === "apple" && !legacy) ? undefined : v?.art;
  check(art == null || typeof art === "object");
  const src = art?.kind === "image" ? text(art.src) : undefined;
  // Never look up or publish /api/files/... or data: URLs.
  const lookupUrl = typeof src === "string" && /^https:\/\//i.test(src) ? src : undefined;
  let publicArtworkUrl: string | undefined;
  if (lookupUrl && stub.event.assets != null) {
    check(Array.isArray(stub.event.assets));
    if (stub.event.assets.some((asset) => {
      check(asset != null && typeof asset === "object");
      return asset.status === "allowed" && asset.sourceUrl === lookupUrl;
    })) publicArtworkUrl = lookupUrl;
  }

  const memoryUrl = shareUrl && /^https?:\/\//i.test(shareUrl) ? shareUrl : undefined;
  const titleColor = stub.personal.titleColor;
  const accent = typeof titleColor === "string" && HEX_COLOR.test(titleColor) ? titleColor : "#17140F";

  return {
    stubId: stub.id,
    revisionId: v?.id ?? stub.currentVersionId,
    title: truncate(rawTitle, 240),
    displayTitle: truncate(rawTitle, 84),
    ...(subtitle ? { subtitle: truncate(subtitle, 100) } : {}),
    dateDisplay,
    venueDisplay,
    ...(seat ? { seatDisplay: truncate(seat, 60) } : {}),
    ...(guestName ? { guestName: truncate(guestName, 80) } : {}),
    edition: comparisonProvider === "google" && !legacy ? "classic" : text(v?.edition) ?? "classic",
    finish: stub.finish || "matte",
    backgroundColor: "#FAF6EE",
    foregroundColor: "#17140F",
    labelColor: accent === "#FAF6EE" ? "#5A5245" : accent,
    ...(publicArtworkUrl ? { publicArtworkUrl } : {}),
    ...(memoryUrl ? { memoryUrl } : {}),
    disclaimer: KEEPSAKE_DISCLAIMER,
  };
}

/** Versioned hash of the fields actually emitted by each provider, plus revision. */
export function passBindingHash(model: KeepsakePassModel, provider: "apple" | "google"): string {
  const common = {
    stubId: model.stubId,
    revisionId: model.revisionId,
    displayTitle: model.displayTitle,
    dateDisplay: model.dateDisplay,
    venueDisplay: model.venueDisplay,
    seatDisplay: model.seatDisplay ?? null,
    guestName: model.guestName ?? null,
    backgroundColor: model.backgroundColor,
    memoryUrl: model.memoryUrl ?? null,
    disclaimer: model.disclaimer,
  };
  const content = provider === "apple"
    ? { ...common, title: model.title, subtitle: model.subtitle ?? null, style: `${model.edition} · ${model.finish}`,
      foregroundColor: model.foregroundColor, labelColor: model.labelColor }
    : { ...common, subtitle: model.subtitle ?? "Commemorative keepsake", publicArtworkUrl: model.publicArtworkUrl ?? null };
  return `v2:${createHash("sha256").update(JSON.stringify(content)).digest("hex")}`;
}

/** Earlier bindings cannot identify which individual field changed; compare their original format. */
export function legacyPassBindingHash(model: KeepsakePassModel, provider: "apple" | "google"): string {
  return createHash("sha256").update(JSON.stringify({
    stubId: model.stubId,
    revisionId: model.revisionId,
    title: model.title,
    subtitle: model.subtitle ?? null,
    dateDisplay: model.dateDisplay,
    venueDisplay: model.venueDisplay,
    seatDisplay: model.seatDisplay ?? null,
    guestName: model.guestName ?? null,
    edition: model.edition,
    finish: model.finish,
    publicArtworkUrl: model.publicArtworkUrl ?? null,
    memoryUrl: model.memoryUrl ?? null,
    ...(provider === "apple" ? { labelColor: model.labelColor } : {}),
  })).digest("hex");
}

// ---------------------------------------------------------------------------------------------
// Minimal PNG generator (valid RGBA PNG via node:zlib, used for .pkpass icon/logo assets)
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeTicketStubPng(width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const p = row + 1 + x * 4;
      const border = x < 2 || y < 2 || x >= width - 2 || y >= height - 2;
      const notch = (y === Math.floor(height / 2) || y === Math.floor(height / 2) - 1) && (x < 4 || x >= width - 4);
      if (notch) {
        raw[p] = 250;
        raw[p + 1] = 246;
        raw[p + 2] = 238;
        raw[p + 3] = 255;
      } else if (border) {
        raw[p] = 178;
        raw[p + 1] = 132;
        raw[p + 2] = 66;
        raw[p + 3] = 255;
      } else {
        raw[p] = 23;
        raw[p + 1] = 20;
        raw[p + 2] = 15;
        raw[p + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Minimal ZIP builder (DEFLATE, deterministic timestamps, standard PKZIP central directory)
// ---------------------------------------------------------------------------------------------

function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const compressed = deflateRawSync(entry.data);
    const useDeflate = compressed.length < entry.data.length;
    const payload = useDeflate ? compressed : entry.data;
    const method = useDeflate ? 8 : 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10); // mod time
    lfh.writeUInt16LE(0x5421, 12); // mod date
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(entry.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(0x0800, 8);
    cdfh.writeUInt16LE(method, 10);
    cdfh.writeUInt16LE(0, 12);
    cdfh.writeUInt16LE(0x5421, 14);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(payload.length, 20);
    cdfh.writeUInt32LE(entry.data.length, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30);
    cdfh.writeUInt16LE(0, 32);
    cdfh.writeUInt16LE(0, 34);
    cdfh.writeUInt16LE(0, 36);
    cdfh.writeUInt32LE(0, 38);
    cdfh.writeUInt32LE(offset, 42);

    centralParts.push(cdfh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

// ---------------------------------------------------------------------------------------------
// ASN.1 DER CMS / PKCS#7 detached SignedData signature builder (pure node:crypto)
// ---------------------------------------------------------------------------------------------

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSeq(items: Buffer[]): Buffer {
  return derTlv(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[], sortDer = false): Buffer {
  const ordered = sortDer ? [...items].sort((a, b) => Buffer.compare(a, b)) : items;
  return derTlv(0x31, Buffer.concat(ordered));
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map((n) => Number(n));
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (const v of parts.slice(2)) {
    if (v === 0) {
      out.push(0);
      continue;
    }
    const enc: number[] = [];
    let n = v;
    while (n > 0) {
      enc.unshift((n & 0x7f) | (enc.length ? 0x80 : 0));
      n >>>= 7;
    }
    out.push(...enc);
  }
  return derTlv(0x06, Buffer.from(out));
}

function derInt(n: number): Buffer {
  if (n === 0) return derTlv(0x02, Buffer.from([0]));
  const bytes: number[] = [];
  let v = n;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  }
  if (bytes[0] & 0x80) bytes.unshift(0);
  return derTlv(0x02, Buffer.from(bytes));
}

function derUtcTime(date: Date): Buffer {
  const pad = (x: number) => String(x).padStart(2, "0");
  const yy = pad(date.getUTCFullYear() % 100);
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mi = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return derTlv(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

function readTlvAt(buf: Buffer, pos: number): { tag: number; headerLen: number; contentLen: number; totalLen: number; raw: Buffer; content: Buffer } {
  const tag = buf[pos];
  const lenByte = buf[pos + 1];
  let headerLen = 2;
  let contentLen = lenByte;
  if (lenByte & 0x80) {
    const octets = lenByte & 0x7f;
    headerLen = 2 + octets;
    contentLen = 0;
    for (let i = 0; i < octets; i++) contentLen = (contentLen << 8) | buf[pos + 2 + i];
  }
  const totalLen = headerLen + contentLen;
  return {
    tag,
    headerLen,
    contentLen,
    totalLen,
    raw: buf.subarray(pos, pos + totalLen),
    content: buf.subarray(pos + headerLen, pos + totalLen),
  };
}

/** Extracts exact raw DER `issuer` and `serialNumber` TLVs from a parsed X.509 certificate. */
function extractIssuerAndSerial(cert: X509Certificate): { issuerTlv: Buffer; serialTlv: Buffer } {
  const certSeq = readTlvAt(cert.raw, 0);
  const tbs = readTlvAt(certSeq.content, 0);
  let p = 0;
  const first = readTlvAt(tbs.content, p);
  if ((first.tag & 0xe0) === 0xa0) p += first.totalLen; // optional [0] version
  const serial = readTlvAt(tbs.content, p);
  p += serial.totalLen;
  const sigAlg = readTlvAt(tbs.content, p);
  p += sigAlg.totalLen;
  const issuer = readTlvAt(tbs.content, p);
  return { issuerTlv: issuer.raw, serialTlv: serial.raw };
}

const OID_DATA = "1.2.840.113549.1.7.1";
const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_SHA256 = "2.16.840.1.101.3.4.2.1";
const OID_RSA_SHA256 = "1.2.840.113549.1.1.11";
const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2";
const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_TIME = "1.2.840.113549.1.9.5";
const DER_NULL = Buffer.from([0x05, 0x00]);

export function signDetachedPkcs7(manifestBytes: Buffer, creds: Pick<ApplePassCredentials, "passCertPem" | "passKeyPem" | "passKeyPassphrase" | "wwdrCertPem">, now = new Date()): Buffer {
  const passCert = new X509Certificate(creds.passCertPem);
  const wwdrCert = new X509Certificate(creds.wwdrCertPem);
  const privateKey = createPrivateKey({
    key: creds.passKeyPem,
    ...(creds.passKeyPassphrase ? { passphrase: creds.passKeyPassphrase } : {}),
  });
  const keyType = privateKey.asymmetricKeyType;
  const sigAlg =
    keyType === "ec"
      ? derSeq([derOid(OID_ECDSA_SHA256)])
      : derSeq([derOid(OID_RSA_SHA256), DER_NULL]);

  const digestAlg = derSeq([derOid(OID_SHA256), DER_NULL]);
  const { issuerTlv, serialTlv } = extractIssuerAndSerial(passCert);
  const digest = createHash("sha256").update(manifestBytes).digest();

  const attrContentType = derSeq([derOid(OID_CONTENT_TYPE), derSet([derOid(OID_DATA)])]);
  const attrSigningTime = derSeq([derOid(OID_SIGNING_TIME), derSet([derUtcTime(now)])]);
  const attrMessageDigest = derSeq([derOid(OID_MESSAGE_DIGEST), derSet([derTlv(0x04, digest)])]);

  const signedAttrsList = [attrContentType, attrSigningTime, attrMessageDigest];
  const signedAttrsForSig = derSet(signedAttrsList, true);
  const sigBytes = cryptoSign("sha256", signedAttrsForSig, privateKey);

  // Encode [0] IMPLICIT SET OF Attribute in exact DER-sorted order
  const signedAttrsImplicit = derTlv(0xa0, signedAttrsForSig.subarray(readTlvAt(signedAttrsForSig, 0).headerLen));

  const signerInfo = derSeq([
    derInt(1),
    derSeq([issuerTlv, serialTlv]),
    digestAlg,
    signedAttrsImplicit,
    sigAlg,
    derTlv(0x04, sigBytes),
  ]);

  const certsTag = derTlv(0xa0, Buffer.concat([passCert.raw, wwdrCert.raw]));
  const signedData = derSeq([
    derInt(1),
    derSet([digestAlg]),
    derSeq([derOid(OID_DATA)]),
    certsTag,
    derSet([signerInfo]),
  ]);

  return derSeq([derOid(OID_SIGNED_DATA), derTlv(0xa0, signedData)]);
}

// ---------------------------------------------------------------------------------------------
// Apple .pkpass builder
// ---------------------------------------------------------------------------------------------

export function buildApplePassJson(
  model: KeepsakePassModel,
  opts: { passTypeId: string; teamId: string; serialNumber: string },
): Record<string, unknown> {
  const pass: Record<string, unknown> = {
    formatVersion: 1,
    passTypeIdentifier: opts.passTypeId,
    serialNumber: opts.serialNumber,
    teamIdentifier: opts.teamId,
    organizationName: "TicketStub",
    description: model.title,
    backgroundColor: model.backgroundColor,
    foregroundColor: model.foregroundColor,
    labelColor: model.labelColor,
    generic: {
      primaryFields: [
        {
          key: "event",
          label: "KEEPSAKE",
          value: model.displayTitle,
        },
      ],
      secondaryFields: [
        {
          key: "date",
          label: "DATE",
          value: model.dateDisplay,
        },
        {
          key: "venue",
          label: "VENUE",
          value: model.venueDisplay,
        },
      ],
      auxiliaryFields: [
        ...(model.seatDisplay ? [{ key: "seat", label: "SEAT", value: model.seatDisplay }] : []),
        ...(model.guestName ? [{ key: "admit", label: "ADMIT", value: model.guestName }] : []),
        { key: "notice", label: "STATUS", value: "Commemorative keepsake" },
      ],
      backFields: [
        { key: "disclaimer", label: "Important notice", value: model.disclaimer },
        { key: "full_title", label: "Event", value: model.title },
        ...(model.subtitle ? [{ key: "subtitle", label: "Details", value: model.subtitle }] : []),
        { key: "date_back", label: "Date", value: model.dateDisplay },
        { key: "venue_back", label: "Venue", value: model.venueDisplay },
        ...(model.seatDisplay ? [{ key: "seat_back", label: "Seat", value: model.seatDisplay }] : []),
        { key: "style", label: "Edition", value: `${model.edition} · ${model.finish}` },
        ...(model.memoryUrl ? [{ key: "memory", label: "Memory page", value: model.memoryUrl }] : []),
      ],
    },
    accessibilityLabel: `${model.title}. ${model.dateDisplay}. ${model.venueDisplay}. ${model.disclaimer}`,
  };

  if (model.memoryUrl) {
    pass.barcodes = [
      {
        message: model.memoryUrl,
        format: "PKBarcodeFormatQR",
        messageEncoding: "iso-8859-1",
        altText: "Opens shared memory page — not for admission",
      },
    ];
  }

  return pass;
}

export function buildApplePkpass(
  model: KeepsakePassModel,
  creds: ApplePassCredentials,
  opts: { serialNumber: string; now?: Date },
): Buffer {
  const passJson = Buffer.from(
    JSON.stringify(
      buildApplePassJson(model, {
        passTypeId: creds.passTypeId,
        teamId: creds.teamId,
        serialNumber: opts.serialNumber,
      }),
      null,
      2,
    ),
    "utf8",
  );

  const icon1x = makeTicketStubPng(29, 29);
  const icon2x = makeTicketStubPng(58, 58);
  const logo1x = makeTicketStubPng(50, 50);

  const assets: { name: string; data: Buffer }[] = [
    { name: "pass.json", data: passJson },
    { name: "icon.png", data: icon1x },
    { name: "icon@2x.png", data: icon2x },
    { name: "logo.png", data: logo1x },
  ];

  const manifestObj: Record<string, string> = {};
  for (const asset of assets) {
    manifestObj[asset.name] = createHash("sha1").update(asset.data).digest("hex");
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj, null, 2), "utf8");
  const signatureBytes = signDetachedPkcs7(manifestBytes, creds, opts.now);

  return buildZip([
    ...assets,
    { name: "manifest.json", data: manifestBytes },
    { name: "signature", data: signatureBytes },
  ]);
}

// ---------------------------------------------------------------------------------------------
// Google Wallet GenericClass + GenericObject + RS256 Save JWT builder
// ---------------------------------------------------------------------------------------------

const b64u = (v: string | Buffer) => Buffer.from(v).toString("base64url");

export function buildGoogleWalletPayload(
  model: KeepsakePassModel,
  opts: { issuerId: string; classSuffix: string; objectSuffix: string },
): { classId: string; objectId: string; genericClass: Record<string, unknown>; genericObject: Record<string, unknown> } {
  const classId = `${opts.issuerId}.${opts.classSuffix}`;
  const objectId = `${opts.issuerId}.${opts.objectSuffix}`;

  const genericClass: Record<string, unknown> = {
    id: classId,
    classTemplateInfo: {
      cardTemplateOverride: {
        cardRowTemplateInfos: [
          {
            twoItems: {
              startItem: { firstValue: { fields: [{ fieldPath: "object.textModulesData['date']" }] } },
              endItem: { firstValue: { fields: [{ fieldPath: "object.textModulesData['venue']" }] } },
            },
          },
        ],
      },
    },
  };

  const textModulesData: { id: string; header: string; body: string }[] = [
    { id: "date", header: "DATE", body: model.dateDisplay },
    { id: "venue", header: "VENUE", body: model.venueDisplay },
    ...(model.seatDisplay ? [{ id: "seat", header: "SEAT", body: model.seatDisplay }] : []),
    ...(model.guestName ? [{ id: "admit", header: "ADMIT", body: model.guestName }] : []),
    { id: "notice", header: "NOTICE", body: model.disclaimer },
  ];

  const genericObject: Record<string, unknown> = {
    id: objectId,
    classId,
    state: "ACTIVE",
    hexBackgroundColor: model.backgroundColor,
    cardTitle: {
      defaultValue: { language: "en-US", value: "TicketStub Keepsake" },
    },
    header: {
      defaultValue: { language: "en-US", value: model.displayTitle },
    },
    subheader: {
      defaultValue: { language: "en-US", value: model.subtitle ?? "Commemorative keepsake" },
    },
    textModulesData,
  };

  if (model.publicArtworkUrl) {
    genericObject.heroImage = {
      sourceUri: { uri: model.publicArtworkUrl },
      contentDescription: {
        defaultValue: { language: "en-US", value: `${model.displayTitle} keepsake artwork` },
      },
    };
  }

  if (model.memoryUrl) {
    genericObject.barcode = {
      type: "QR_CODE",
      value: model.memoryUrl,
      alternateText: "Opens shared memory page — not for admission",
    };
  }

  return { classId, objectId, genericClass, genericObject };
}

export function buildGoogleWalletSaveUrl(
  model: KeepsakePassModel,
  creds: GoogleWalletCredentials,
  opts: { objectSuffix: string; origin: string; nowMs?: number },
): { saveUrl: string; jwt: string; classId: string; objectId: string } {
  const classSuffix = creds.classSuffix || "ticketstub_keepsake_v1";
  const { classId, objectId, genericClass, genericObject } = buildGoogleWalletPayload(model, {
    issuerId: creds.issuerId,
    classSuffix,
    objectSuffix: opts.objectSuffix,
  });

  const iat = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64u(
    JSON.stringify({
      iss: creds.serviceAccountEmail,
      aud: "google",
      typ: "savetowallet",
      iat,
      origins: [opts.origin],
      payload: {
        genericClasses: [genericClass],
        genericObjects: [genericObject],
      },
    }),
  );

  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(creds.privateKeyPem, "base64url");
  const jwt = `${header}.${claims}.${signature}`;
  return { saveUrl: `${GOOGLE_SAVE_ORIGIN}${jwt}`, jwt, classId, objectId };
}
