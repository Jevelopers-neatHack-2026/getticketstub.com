"use client";
// Organizer mode: a locked design that attendees claim within, plus a client-side CSV guest list parser.
import { NEATHACK, newStub } from "@/customer/studio/fixtures";
import { EDITIONS, TYPOGRAPHY_FIELDS, type Edition, type EventData, type OwnAssetPlacement, type OwnAssetRecord, type Stub, type TypographyField, type TypographySettings } from "@/customer/studio/types";
import { CURATED_FONT_CATALOG_VERSION } from "@/customer/studio/stub/fonts";
import { flow } from "@/customer/flows/events";

export * from "./bulk-orders";

export interface OrganizerDesign {
  v: 1;
  setId: string;
  organizer: string;
  title: string;
  edition: Edition;
  allowed: [Edition, Edition]; // attendees may switch between these two only
  locks: { logo: boolean; title: boolean; typographyFields?: TypographyField[] };
  /** Organizer-chosen font families & pt sizes reused across the guest batch while preserving guest text. */
  typography?: TypographySettings;
  /** Organizer-uploaded assets reused consistently across every guest stub in the batch (#70). */
  ownAssets?: OwnAssetRecord[];
  assetOverlay?: OwnAssetPlacement;
}

export function defaultDesign(): OrganizerDesign {
  return {
    v: 1,
    setId: `org-${Math.random().toString(36).slice(2, 8)}`,
    organizer: "",
    title: NEATHACK.title,
    edition: "researched",
    allowed: ["researched", "minimal"],
    locks: { logo: true, title: true },
  };
}

export function designEvent(d: OrganizerDesign): EventData {
  return { ...NEATHACK, title: d.title || NEATHACK.title, subtitle: d.organizer ? `Hosted by ${d.organizer}` : NEATHACK.subtitle };
}

/** A stub for one attendee (or the organizer preview). */
export function designStub(d: OrganizerDesign, opts: { id?: string; name?: string; seat?: string; edition?: Edition } = {}): Stub {
  const ev = designEvent(d);
  const st = newStub(opts.seat ? { ...ev, seat: opts.seat } : ev, opts.id);
  st.versions = st.versions.map((v) => ({ ...v, edition: opts.edition ?? d.edition }));
  st.setId = d.setId;
  st.wallAngle = 0;
  if (d.typography || d.locks.typographyFields?.length) {
    const lockedSet = new Set<TypographyField>(d.typography?.lockedFields ?? []);
    for (const f of d.locks.typographyFields ?? []) lockedSet.add(f);
    const mergedDefaults = { ...(d.typography?.defaults ?? {}), ...(d.typography?.fields ?? {}) };
    st.personal = {
      ...st.personal,
      typography: {
        catalogVersion: d.typography?.catalogVersion ?? CURATED_FONT_CATALOG_VERSION,
        fields: { ...(d.typography?.fields ?? {}) },
        ...(Object.keys(mergedDefaults).length ? { defaults: mergedDefaults } : {}),
        ...(lockedSet.size ? { lockedFields: [...lockedSet] } : {}),
      },
    };
  }
  if (d.ownAssets?.length) st.ownAssets = d.ownAssets.map((a) => ({ ...a }));
  if (d.assetOverlay) {
    st.personal = { ...st.personal, assetOverlay: { ...d.assetOverlay, crop: { ...d.assetOverlay.crop } } };
  }
  if (d.assetOverlay?.role === "artwork") {
    const asset = d.ownAssets?.find((a) => a.id === d.assetOverlay?.assetId && a.status === "active");
    if (asset) {
      st.versions = st.versions.map((v) => ({
        ...v,
        art: {
          kind: "image",
          src: asset.src,
          seed: v.art.seed,
          vibe: "own-asset",
          provenance: "customer",
          assetId: asset.id,
          assetVersion: asset.version,
        },
      }));
    }
  }
  if (opts.name) st.personal = { ...st.personal, friends: [{ name: opts.name, seat: opts.seat, claimed: true }] };
  return st;
}

function toB64Url(s: string): string {
  return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64Url(s: string): string {
  return decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))));
}

export function encodeDesign(d: OrganizerDesign): string {
  return toB64Url(JSON.stringify(d));
}
// Links are untrusted JSON. Check the shapes consumed by the preview without rewriting
// the payload, so older version-one links and their optional features remain intact.
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function optional(value: unknown, check: (value: unknown) => boolean): boolean {
  return value === undefined || check(value);
}
const string = (value: unknown): boolean => typeof value === "string";
const number = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value);
const bool = (value: unknown): boolean => typeof value === "boolean";
const oneOf = (value: unknown, choices: readonly string[]): boolean => typeof value === "string" && choices.includes(value);
const typographyFields = (value: unknown): boolean => Array.isArray(value) && value.every((field) => oneOf(field, TYPOGRAPHY_FIELDS));

function typographyMap(value: unknown): boolean {
  return record(value) && Object.entries(value).every(([field, entry]) =>
    oneOf(field, TYPOGRAPHY_FIELDS) && record(entry) &&
    optional(entry.familyId, string) && optional(entry.fontVersion, string) &&
    optional(entry.fallbackFamilyId, string) && optional(entry.sizePt, number));
}
function typographySettings(value: unknown): boolean {
  return record(value) && string(value.catalogVersion) && typographyMap(value.fields) &&
    optional(value.defaults, typographyMap) && optional(value.lockedFields, typographyFields);
}
function ownAsset(value: unknown): boolean {
  if (!record(value) || !record(value.usagePermission)) return false;
  const permission = value.usagePermission;
  return string(value.id) && number(value.version) && string(value.assetHash) && string(value.name) &&
    oneOf(value.mime, ["image/png", "image/jpeg", "image/webp"]) && number(value.width) && number(value.height) &&
    number(value.bytes) && bool(value.hasTransparency) && string(value.src) && value.origin === "user_provided" &&
    bool(permission.granted) && bool(permission.ownerDeclaredRights) &&
    oneOf(permission.scope, ["organizer_event", "personal_stub"]) && string(permission.recordedAt) &&
    bool(permission.generativeRefAllowed) && bool(value.lowPrintRes) &&
    oneOf(value.status, ["active", "removed", "revoked"]) && string(value.createdAt) && optional(value.replacedAt, string);
}
function assetPlacement(value: unknown): boolean {
  if (!record(value) || !record(value.crop)) return false;
  return string(value.assetId) && number(value.assetVersion) && string(value.assetHash) &&
    oneOf(value.role, ["artwork", "background", "overlay"]) && number(value.xPct) && number(value.yPct) &&
    number(value.scalePct) && oneOf(value.crop.mode, ["contain", "cover", "crop"]) &&
    number(value.crop.x) && number(value.crop.y) && number(value.crop.zoom);
}
function organizerDesign(value: unknown): value is OrganizerDesign {
  if (!record(value) || !record(value.locks)) return false;
  return value.v === 1 && string(value.setId) && string(value.organizer) && string(value.title) &&
    oneOf(value.edition, EDITIONS) && Array.isArray(value.allowed) && value.allowed.length === 2 &&
    value.allowed.every((edition) => oneOf(edition, EDITIONS)) &&
    bool(value.locks.logo) && bool(value.locks.title) && optional(value.locks.typographyFields, typographyFields) &&
    optional(value.typography, typographySettings) &&
    optional(value.ownAssets, (assets) => Array.isArray(assets) && assets.every(ownAsset)) &&
    optional(value.assetOverlay, assetPlacement);
}

export function decodeDesign(token: string | undefined): OrganizerDesign | null {
  if (!token) return null;
  try {
    const d: unknown = JSON.parse(fromB64Url(token));
    return organizerDesign(d) ? d : null;
  } catch {
    return null;
  }
}

/* CSV */

export interface GuestList {
  headers: string[];
  rows: string[][];
}
export interface ColumnMap {
  name: number;
  seat: number;
  extra: number; // -1 when none
}

/** Comma-separated records, including quoted cells that span lines. */
export function parseCsv(text: string): GuestList {
  const input = text.replace(/^﻿/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let recordStart = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') {
      if (quoted && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" && !quoted) {
      if (input.slice(recordStart, i).trim()) records.push([...row, cell.trim()]);
      row = [];
      cell = "";
      recordStart = i + 1;
    } else cell += ch;
  }
  // Never expose the completed prefix of a malformed file as an orderable roster.
  if (quoted) return { headers: [], rows: [] };
  if (input.slice(recordStart).trim()) records.push([...row, cell.trim()]);
  const [head = [], ...rows] = records;
  return { headers: head, rows: rows.filter((r) => r.some((c) => c)) };
}

const NAME_KEYS = ["name", "full_name", "fullname", "full name", "attendee", "guest"];
const SEAT_KEYS = ["seat", "bib", "seat_number", "table", "badge"];

export function autoMatch(headers: string[]): ColumnMap {
  const norm = headers.map((h) => h.toLowerCase().trim());
  const find = (keys: string[]) => norm.findIndex((h) => keys.includes(h));
  const name = Math.max(0, find(NAME_KEYS));
  const seat = find(SEAT_KEYS);
  const extra = norm.findIndex((_, i) => i !== name && i !== seat);
  return { name, seat, extra };
}

export const SAMPLE_CSV = `full_name,seat,team
Priya Raman,A12,Jevelopers
Tomás Ortega,A13,Jevelopers
Mei Chen,B04,Night Owls
Kwame Mensah,B05,Night Owls
Sofia Lindqvist,C01,Paperclip
Arjun Mehta,C02,Paperclip`;

export const SAMPLE_BULK_CSV = `full_name,seat,team,quantity,address_line1,city,state,postal_code,country
Priya Raman,A12,Jevelopers,2,120 Market St,San Francisco,CA,94105,US
Tomás Ortega,A13,Jevelopers,1,245 Congress Ave,Austin,TX,78701,US
Mei Chen,B04,Night Owls,1,350 King St W,Toronto,ON,M5V 1J5,CA
Kwame Mensah,B05,Night Owls,2,10 Downing St,London,,SW1A 2AA,GB`;

/** What a parsed guest list amounts to, as counts only: never a header, a cell, a name or the file's name. */
export function csvSummary(list: GuestList): { result: "parsed" | "empty" | "no_rows"; row_count: number; column_count: number } {
  const column_count = Math.min(100, list.headers.length);
  const row_count = Math.min(1000, list.rows.length);
  if (list.headers.length === 0) return { result: "empty", row_count, column_count };
  if (list.rows.length === 0) return { result: "no_rows", row_count, column_count };
  return { result: "parsed", row_count, column_count };
}

/** Guests a mapping yields (rows with a name), and rows it drops for having none. */
export function mappedCounts(list: GuestList, nameColumn: number): { row_count: number; missing_name_count: number } {
  const named = list.rows.filter((r) => (r[nameColumn] ?? "").trim()).length;
  return { row_count: Math.min(1000, list.rows.length), missing_name_count: Math.min(1000, list.rows.length - named) };
}

/** The wizard's steps, in order, as the analytics catalog names them. */
export const ORGANIZER_STEPS = ["design", "guests", "check", "publish"] as const;

/**
 * Report the step the wizard settles on when it opens: Design, or Publish when a draft came back from sign-in. Once per
 * mount: `seen` is the component's ref, which survives Strict Mode's second effect run (and that second run no longer
 * finds the draft, so without the guard it would wrongly add a Design step).
 */
export function reportOpeningStep(seen: { current: boolean }, restored: boolean): void {
  if (seen.current) return;
  seen.current = true;
  flow("organizer_step", restored ? { step: "publish", via: "restore" } : { step: "design", via: "open" });
}

/** Report a move between steps (Back, Next, the step list). Moving to the step already shown is not a move. */
export function reportStepMove(from: number, to: number): void {
  if (from === to || !ORGANIZER_STEPS[to]) return;
  flow("organizer_step", { step: ORGANIZER_STEPS[to], via: "nav" });
}
