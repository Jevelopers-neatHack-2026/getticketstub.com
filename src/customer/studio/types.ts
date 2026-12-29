import type { ProviderMetadata } from "@/server/ai/providers";

// Studio domain types. Field names follow the shared-contracts catalog where one exists
// (EventIntelligencePackage facts, DesignVersion, FulfillmentQuote); studio-only fields are marked.

/** How a value was obtained. Every claim the demo shows carries one (acceptance item EVAL-03). */
export type BillingMode = "live" | "sandbox" | "simulated";
export type Provenance = "live" | "sandbox" | "simulated" | "estimated" | "pending" | "customer";

export type EventType = "concert" | "game" | "show" | "generic";

/** One researched fact (EventIntelligencePackage.facts[]). Unknown facts stay visible (AGT-01). */
export interface Fact {
  /** Persisted studio entity identity; never a producer/canonical fact ID. */
  clientEntityKey?: string;
  id: string;
  label: string; // short, printed on the stub, e.g. "Night 2 of 3"
  value: string;
  source: string; // e.g. "setlist.fm", "Open-Meteo", "event page (schema.org)"
  sourceUrl?: string;
  confidence: number; // 0..1; under 0.8 renders as a pulsing chip
  performances?: { dateISO: string; venue?: string }[]; // card evidence for related date and venue choices
  alternatives?: string[]; // top guesses for an unsure fact
  provenance: Provenance;
  kept?: boolean; // studio-only: user tapped "Keep on stub"
  retrievedAt?: string; // ISO time the source was read, when known (live research only)
}

export function readablePerformances(value: unknown): value is Fact["performances"] {
  return value === undefined || (Array.isArray(value) && Array.from(value).every(card =>
    card !== null && typeof card === "object" && !Array.isArray(card)
    && typeof card.dateISO === "string" && (card.venue === undefined || typeof card.venue === "string")));
}

/** A permission-sensitive asset found while researching (an image on a page whose rights we can't confirm). Never "allowed" unless a source says so. */
export interface ReviewAsset {
  id: string;
  label: string;
  sourceUrl?: string;
  status: "allowed" | "blocked" | "unknown";
  reason?: string; // plain-language explanation shown to the person
}

/** One entry in a stub's correction history. Entries are never edited or removed; an undo is a new entry (GT-05). */
export interface Correction {
  /** Legacy duplicate IDs made this history entry's target unknowable. Retained for audit only. */
  unresolvedIdentity?: true;
  id: string;
  factId: string; // original source identity
  clientEntityKey?: string; // local target, absent on legacy history
  kind: "correct" | "confirm" | "undo";
  /** Event date before a date answer. Null means missing, omitted means legacy history. */
  previousDateISO?: string | null;
  /** The active answer that supplied the saved calendar date, if known. */
  previousDateAnswerId?: string | null;
  /** Answer that cleared the previous date, or null if it was already missing without an answer. */
  previousDateClearedBy?: string | null;
  /** True when original captures the initial research. Absent on legacy entries and undos. */
  researchStart?: boolean;
  /** Active answer replaced by this edit, independent of device time. */
  previousEditId?: string;
  /** This entry created a placeholder because no fact row existed. */
  createdFact?: true;
  /** The fact as it was before this entry. */
  original: { value: string; label: string; source: string; provenance: Provenance; confidence: number; kept?: boolean };
  /** The fact after this entry. */
  corrected: { value: string; label: string };
  by: "you";
  at: string; // ISO
  reason?: string;
  undoes?: string; // id of the entry an undo reverses
}

export interface GameMoment {
  minute: string;
  text: string;
  starred?: boolean;
}

export interface EventData {
  providerMetadata?: ProviderMetadata;
  type: EventType;
  title: string; // artist, matchup, show or event name
  subtitle?: string; // tour, competition, run
  venue?: string;
  city?: string;
  dateISO?: string; // yyyy-mm-dd
  seat?: string;
  sourceUrl?: string;
  setlist?: { title: string; starred?: boolean }[];
  score?: { home: string; away: string; homeScore: number; awayScore: number; moments: GameMoment[] };
  cast?: { name: string; starred?: boolean }[];
  programme?: string[];
  facts: Fact[];
  assets?: ReviewAsset[];
}

export type Edition = "classic" | "letterpress" | "risograph" | "minimal" | "researched";
export const EDITIONS: Edition[] = ["researched", "letterpress", "risograph", "minimal", "classic"];

export type Material = "digital" | "card" | "print" | "framed";
export type Finish = "matte" | "foil" | "holo";

export const MATERIALS: { id: Material; label: string; priceMinor: number }[] = [
  { id: "digital", label: "Digital", priceMinor: 900 },
  { id: "card", label: "Card", priceMinor: 2900 },
  { id: "print", label: "Print", priceMinor: 4900 },
  { id: "framed", label: "Framed", priceMinor: 8900 },
];

/** Reserve upload and photo markers for artwork supplied by the customer. */
export function remixVibe(vibe?: string): string | undefined {
  return vibe === "own-asset" || vibe === "photo" ? undefined : vibe;
}

/** Art layer: generated, text-free, or user-provided preserved artwork. A remix creates a new DesignVersion. */
export interface ArtLayer {
  providerMetadata?: ProviderMetadata;
  kind: "image" | "procedural";
  src?: string; // image url when kind = image
  seed: number; // deterministic procedural art / foil plate
  vibe?: string; // remix vibe chip used, or "own-asset" for preserved upload
  provenance: Provenance; // "live" only when a real image model produced it
  /** Optional asset ID/version when this art came from a user-provided OwnAssetRecord (#70). */
  assetId?: string;
  assetVersion?: number;
  /** The picture was released to fit browser storage and is not on this copy. Shown as unavailable, never as different art. */
  unavailable?: boolean;
}

export type OwnAssetRole = "artwork" | "background" | "overlay";
export type OwnAssetMime = "image/png" | "image/jpeg" | "image/webp";
export type OwnAssetCropMode = "contain" | "cover" | "crop";

export interface OwnAssetUsagePermission {
  granted: boolean;
  ownerDeclaredRights: boolean;
  scope: "organizer_event" | "personal_stub";
  recordedAt: string;
  /** Explicit opt-in required before an uploaded asset may be sent to generative art remixing. Default false. */
  generativeRefAllowed: boolean;
}

export interface OwnAssetRecord {
  /** Wall sync can store the file before the ID is registered in owner storage. */
  draftOnly?: true;
  id: string;
  version: number;
  assetHash: string;
  name: string;
  mime: OwnAssetMime;
  width: number;
  height: number;
  bytes: number;
  hasTransparency: boolean;
  src: string;
  origin: "user_provided";
  usagePermission: OwnAssetUsagePermission;
  lowPrintRes: boolean;
  status: "active" | "removed" | "revoked";
  createdAt: string;
  replacedAt?: string;
}

export interface OwnAssetPlacement {
  assetId: string;
  assetVersion: number;
  assetHash: string;
  role: OwnAssetRole;
  /** Bounded placement center/anchor in % (0..100). */
  xPct: number;
  yPct: number;
  /** Aspect-preserving scale % relative to target box (10..200). */
  scalePct: number;
  crop: {
    mode: OwnAssetCropMode;
    x: number;
    y: number;
    zoom: number;
  };
}

export type StubSizePresetId = "classic_5_5x2" | "expanded_5_5x2_75" | "long_8_5x2_75" | "stamp_2x3";
export type StubOrientation = "landscape" | "portrait";
export type StubPerforation = "none" | "stub-right" | "stub-bottom";

/** Canonical physical/digital geometry selected for a stub, stored in personalization so DesignVersion stays art-only. */
export interface StubSizeSpec {
  kind: "preset" | "custom";
  presetId?: StubSizePresetId;
  /** Canonical finished trim width and height in inches (exact mm conversion: 25.4 mm/in). */
  widthIn: number;
  heightIn: number;
  orientation: StubOrientation;
  templateId: string;
  templateRevision: string;
  perforation?: StubPerforation;
}

export type TypographyField = "title" | "subtitle" | "meta" | "facts";
export const TYPOGRAPHY_FIELDS: readonly TypographyField[] = ["title", "subtitle", "meta", "facts"];

export interface FieldTypography {
  /** Curated font catalog ID (cleared font only). */
  familyId?: string;
  /** Pinned catalog/file version captured when this setting was written. */
  fontVersion?: string;
  /** Numeric size in points (1 pt = 1/72 inch). Absent on legacy stubs to retain original CSS defaults. */
  sizePt?: number;
  /** Explicitly approved deterministic fallback font ID when the primary font is unavailable or misses glyphs. */
  fallbackFamilyId?: string;
}

export interface TypographySettings {
  /** Catalog version pinned when defaults/overrides were stored so historical stubs never silently shift. */
  catalogVersion: string;
  fields: Partial<Record<TypographyField, FieldTypography>>;
  /** Template/organizer defaults used by "Reset overrides" and preserved on batch reuse. */
  defaults?: Partial<Record<TypographyField, FieldTypography>>;
  /** Organizer/template locks (enforced by UI and server validation). */
  lockedFields?: TypographyField[];
}

/** The stub's settings when a version was made: lets two versions be compared in words (GT-06A). Absent on older versions. */
export interface VersionContext {
  material: Material;
  finish: Finish;
  keptFacts: string[]; // labels of the facts kept on the stub
  personal: { titleFont: number; titleColor: string; foilTitle: boolean; hiddenFields: string[]; note?: string; stubSize?: StubSizeSpec; typography?: TypographySettings; assetOverlay?: OwnAssetPlacement };
}

/** DesignVersion: art changes only. Type, chips and material are personalization on the same version. */
export interface DesignVersion {
  id: string;
  parentId?: string;
  edition: Edition;
  art: ArtLayer;
  createdAt: string;
  context?: VersionContext;
}

export interface Personalization {
  titleFont: 0 | 1 | 2 | 3; // index into the edition's font pairs
  titleColor: string;
  foilTitle: boolean;
  hiddenFields: string[];
  note?: string;
  friends: { name: string; seat?: string; claimed: boolean }[];
  /** Whose stub this is, when it was issued to a named guest (organizer runs, claimed stubs). Printed "Admit · name" on the front and back. A fan's own stub has none. */
  guestName?: string;
  /** Selected size preset or bounded custom dimensions. Absent on legacy stubs until explicitly selected. */
  stubSize?: StubSizeSpec;
  /** Per-field font family, pinned version, pt size, defaults, and organizer locks (issue #92). */
  typography?: TypographySettings;
  /** Applied user-provided asset placement & crop (#70). */
  assetOverlay?: OwnAssetPlacement;
}

export interface Stub {
  id: string;
  createdAt: string;
  event: EventData;
  versions: DesignVersion[];
  currentVersionId: string;
  personal: Personalization;
  material: Material;
  finish: Finish;
  torn: boolean; // finished and pinned to the wall
  wallAngle: number; // -4..4 degrees
  /** Where the stub is pinned on the wall canvas, in canvas px. Unset until it is first placed. */
  wallX?: number;
  wallY?: number;
  photos: string[]; // data urls (local only)
  /** User-provided uploaded assets tracked with version, hash, origin, and usage permission (#70). */
  ownAssets?: OwnAssetRecord[];
  setId?: string; // matching set / claim set
  /** Immutable history of fact corrections, oldest first. */
  corrections?: Correction[];
  /** Date entries in event edit order after a merge. Omitted when the audit trail itself is authoritative. */
  dateCorrectionIds?: string[];
  /** Date audit entries excluded from the winning event when its replay order was saved. */
  auditOnlyDateIds?: string[];
  /** Non-date entries added from losing peers, excluded from venue replay and date fork detection. */
  peerOnlyNonDateIds?: string[];
  /** Winning date and venue entries in edit order as of the last merge. */
  performanceCorrectionIds?: string[];
  /** Epoch ms of the last change. Set on every upsert; the newer one wins when a device and an account merge. */
  updatedAt?: number;
}

export function currentVersion(s: Stub): DesignVersion {
  return s.versions.find((v) => v.id === s.currentVersionId) ?? s.versions[0];
}

/** The stub issued to one named guest: the name prints on the front and back, and the seat stays on the event. */
export function withGuestName(s: Stub, name: string | undefined): Stub {
  const guestName = name?.trim() || undefined;
  return { ...s, personal: { ...s.personal, guestName, friends: [] } };
}

export function formatMoney(minor: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 0 }).format(minor / 100);
}
