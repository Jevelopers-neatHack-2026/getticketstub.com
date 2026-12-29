// What an approval covers, in words (GT-06B.1). Pure and shared: the server stores printedSummary() beside each approval
// (owner-only, never in the signed record) and the review sheet shows printedLines() for the stub in front of the owner.
// The binding retains every kept row for compatibility. Only a printedAnswer flag makes an optional pending row
// visible here, with customer attribution. The signed research provenance stays unchanged.
import { approvalFacts, boundApprovalFacts, isCoreFact, type FactSelection } from "../facts/inclusion.ts";
import type { Fact, Stub } from "../types";

export interface PrintedLine {
  key: string;
  label: string;
  value: string;
  /** Provenance of a kept fact; the event's own fields (title, venue, date, seat) have none. */
  provenance?: string;
}
export interface ApprovalSummary {
  printed: PrintedLine[];
  /** Owner-only comparison data. Never render hidden or unanswered rows. */
  boundFacts?: ReturnType<typeof boundApprovalFacts>;
}
/** Which parts of the stub differ from an approval's binding right now, by comparing hashes. Owner-only, computed by the server. */
export interface ApprovalDrift {
  version: boolean;
  art: boolean;
  design: boolean;
  facts: boolean;
  composition: boolean;
}
export interface Composition {
  edition: string;
  material: string;
  finish: string;
  size: string;
}

/** The server canonicalizes object keys; equality depends on the four bound
 * composition values, never their insertion order in a JSON response. */
export function sameComposition(value: unknown, current: Composition): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const bound = value as Record<string, unknown>;
  return (["edition", "material", "finish", "size"] as const).every((key) =>
    Object.hasOwn(bound, key) && typeof bound[key] === "string" && bound[key] === current[key]);
}

const EVENT_LINES: [keyof Stub["event"], string][] = [
  ["type", "Kind of event"],
  ["title", "Title"],
  ["subtitle", "Subtitle"],
  ["venue", "Venue"],
  ["city", "City"],
  ["dateISO", "Date"],
  ["seat", "Seat"],
];

function formatLines(stub: FactSelection, facts: Pick<Fact, "id" | "label" | "value" | "provenance">[], legacy = false): PrintedLine[] {
  const e = stub.event;
  const lines: PrintedLine[] = [];
  for (const [k, label] of EVENT_LINES) {
    const v = e[k];
    if (typeof v === "string" && v.trim()) lines.push({ key: k, label, value: v });
  }
  for (const f of facts) {
    const answer = !legacy && f.provenance === "pending" && !isCoreFact(f);
    lines.push({ key: `fact:${f.id}`, label: f.label, value: f.value, provenance: answer ? "customer" : f.provenance });
  }
  return lines;
}

export function printedLines(stub: FactSelection): PrintedLine[] {
  return formatLines(stub, approvalFacts(stub));
}

/** Older summaries listed every kept row. Only accept that exact snapshot
 * while no optional pending answer adds a printedAnswer flag to the binding. */
export function matchesPrintedSummary(stub: FactSelection, summary: ApprovalSummary): boolean {
  const bound = boundApprovalFacts(stub);
  const stored = JSON.stringify(summary.printed);
  if (summary.boundFacts) {
    // Core rows do not have a print index in the binding. Ignore their position
    // among optional rows, including in summaries saved before this comparison.
    const normalize = (lines: PrintedLine[]) => {
      const core = lines.filter(line => line.key === "fact:title" || line.key === "fact:date" || line.key === "fact:venue");
      const rest = lines.filter(line => !core.includes(line));
      return { rest, core: core.map(line => JSON.stringify(line)).sort() };
    };
    return JSON.stringify(normalize(summary.printed)) === JSON.stringify(normalize(printedLines(stub))) &&
      JSON.stringify(summary.boundFacts) === JSON.stringify(bound);
  }
  return !bound.some(f => f.printedAnswer) && stored === JSON.stringify(formatLines(stub, bound, true));
}

/** UI-only row identity, deliberately separate from the source/content-only approval summary DTO. */
export function printedRowKeys(stub: FactSelection): string[] {
  const lines = printedLines(stub);
  const facts = approvalFacts(stub);
  const offset = lines.length - facts.length;
  return lines.map((line,i) => i < offset ? line.key : (facts[i-offset].clientEntityKey ?? facts[i-offset].id));
}

export const printedSummary = (stub: FactSelection): ApprovalSummary => ({
  printed: printedLines(stub),
  boundFacts: boundApprovalFacts(stub),
});

export function parseSummary(json: string | null): ApprovalSummary | null {
  if (!json) return null;
  try {
    const s: unknown = JSON.parse(json);
    if (!s || typeof s !== "object" || Array.isArray(s) || !("printed" in s) || !Array.isArray(s.printed)) return null;
    const printed: PrintedLine[] = [];
    for (const row of s.printed) {
      if (!row || typeof row !== "object" || Array.isArray(row) ||
          typeof row.key !== "string" || typeof row.label !== "string" || typeof row.value !== "string" ||
          ("provenance" in row && typeof row.provenance !== "string")) return null;
      const { key, label, value, provenance } = row;
      printed.push(provenance === undefined ? { key, label, value } : { key, label, value, provenance });
    }
    if (!("boundFacts" in s)) return { printed };
    if (!Array.isArray(s.boundFacts)) return null;
    const boundFacts: ReturnType<typeof boundApprovalFacts> = [];
    for (const row of s.boundFacts) {
      if (!row || typeof row !== "object" || Array.isArray(row) ||
          typeof row.id !== "string" || typeof row.label !== "string" || typeof row.value !== "string" ||
          typeof row.source !== "string" || typeof row.provenance !== "string" ||
          ("printedAnswer" in row && row.printedAnswer !== true) ||
          ("printIndex" in row && (!Number.isSafeInteger(row.printIndex) || row.printIndex < 0))) return null;
      const { id, label, value, source, provenance, printedAnswer, printIndex } = row;
      boundFacts.push({ id, label, value, source, provenance, ...(printedAnswer ? { printedAnswer: true } : {}), ...(printIndex === undefined ? {} : { printIndex }) });
    }
    return { printed, boundFacts };
  } catch {
    return null;
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const SIZE_WORDS: Record<string, string> = { classic: "Classic stub", stamp: "Stamp", framed: "Framed print", file: "Digital file" };
export const sizeWords = (size: string) => SIZE_WORDS[size] ?? cap(size);

/** "Letterpress style, Print, Foil finish, Classic stub" as separate labelled parts. */
export function compositionParts(c: Composition): { label: string; value: string }[] {
  return [
    { label: "Style", value: cap(c.edition) },
    { label: "Material", value: cap(c.material) },
    { label: "Finish", value: cap(c.finish) },
    { label: "Size", value: sizeWords(c.size) },
  ];
}

function dateWords(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
export const valueWords = (l: PrintedLine) => (l.key === "dateISO" ? dateWords(l.value) : l.key === "type" ? cap(l.value) : l.value);

export interface ChangeSource {
  id: string;
  status: "active" | "revoked" | "expired" | "stale";
  binding: { versionId: string; composition: Composition };
  summary: ApprovalSummary | null;
  drift: ApprovalDrift | null;
}

/**
 * Plain-words differences between an earlier approval and the stub as it would be approved now.
 * Can say: the version, the art, each composition field (style, material, finish, size) and which printed facts were
 * added, removed or changed (when the earlier approval kept a summary). Cannot say: what exactly changed in the title
 * style, hidden fields or note (only that something in the settings did), or art detail beyond "the art changed".
 */
export function changesSince(prev: ChangeSource | undefined, now: { printed: PrintedLine[]; composition: Composition; stub?: FactSelection }): { first: boolean; items: string[]; same: boolean; hash: string } {
  if (!prev) return { first: true, items: [], same: false, hash: "" };
  const hash = prev.id.slice(4, 10);
  const items: string[] = [];
  const d = prev.drift;
  const pc = prev.binding.composition;
  if (d?.art) items.push("Art changed");
  else if (d?.version) items.push("A different version is selected, with the same art");
  for (const [label, a, b] of [
    ["Style", pc.edition, now.composition.edition],
    ["Material", pc.material, now.composition.material],
    ["Finish", pc.finish, now.composition.finish],
    ["Size", pc.size, now.composition.size],
  ] as const) {
    if (a !== b) items.push(`${label}: ${label === "Size" ? sizeWords(a) : cap(a)} → ${label === "Size" ? sizeWords(b) : cap(b)}`);
  }
  const localDrift = !!(prev.summary && now.stub && !matchesPrintedSummary(now.stub, prev.summary));
  if (prev.summary && (!now.stub || localDrift)) {
    const group = (lines: PrintedLine[]) => {
      const groups = new Map<string, PrintedLine[]>();
      for (const line of lines) groups.set(line.key, [...(groups.get(line.key) ?? []), line]);
      return groups;
    };
    const was = group(prev.summary.printed);
    // Legacy snapshots include hidden and unanswered kept rows. Compare like
    // with like, giving customer credit only to answers that now print.
    const current = now.stub && !prev.summary.boundFacts
      ? formatLines(now.stub, boundApprovalFacts(now.stub).map(f =>
          f.printedAnswer ? { ...f, provenance: "customer" as const } : f), true)
      : now.printed;
    const is = group(current);
    const names: string[] = [];
    for (const [k, lines] of is) {
      const remaining = [...(was.get(k) ?? [])];
      const added: PrintedLine[] = [];
      for (const line of lines) {
        const match = remaining.findIndex((old) => old.label === line.label && old.value === line.value && old.provenance === line.provenance);
        if (match >= 0) remaining.splice(match, 1);
        else added.push(line);
      }
      if (remaining.length && added.length && (remaining.length > 1 || added.length > 1)) {
        const changed = Math.min(remaining.length, added.length);
        const extra = added.length - remaining.length;
        names.push(`shared source: ${changed} changed${extra ? `, ${Math.abs(extra)} ${extra > 0 ? "added" : "removed"}` : ""}`);
      } else if (remaining.length && added.length) {
        names.push(`${added[0].label} changed`);
      } else {
        for (const line of added) names.push(`${line.label} added`);
        for (const line of remaining) names.push(`${line.label} removed`);
      }
    }
    for (const [k, lines] of was) if (!is.has(k)) for (const line of lines) names.push(`${line.label} removed`);
    // The sheet uses the text as a React key, so combine identical descriptions
    // while keeping the number of occurrences visible.
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const [name, count] of counts) items.push(`Facts: ${name}${count > 1 ? ` (${count} occurrences)` : ""}`);
  } else if (d?.facts) items.push("Facts changed");
  if ((d?.facts || localDrift) && !items.some((i) => i.startsWith("Facts"))) items.push("Facts: a source or detail changed");
  // Something in the signed settings moved that the words above don't name (typography, size/dimensions, uploaded asset, hidden fields, note).
  if (d?.composition && !items.some((i) => /^(Style|Material|Finish|Size):/.test(i))) items.push("Typography, size/dimensions, uploaded asset, hidden fields or note changed");
  if (d?.design && !items.length) items.push("Design settings changed");
  return { first: false, items, same: !items.length && d !== null && !d.version && !d.art && !d.design && !d.facts && !d.composition, hash };
}

/** Human-readable summary of any active user-provided asset bound on this stub (#70). */
export function ownAssetSummary(stub: Pick<Stub, "ownAssets" | "personal" | "versions" | "currentVersionId">): {
  name: string;
  version: number;
  role: string;
  hashPrefix: string;
} | null {
  const overlay = stub.personal.assetOverlay;
  const assetId = overlay?.assetId ?? stub.versions.find((v) => v.id === stub.currentVersionId)?.art.assetId;
  if (!assetId) return null;
  const rec = stub.ownAssets?.find((a) => a.id === assetId);
  if (!rec) return null;
  return {
    name: rec.name,
    version: rec.version,
    role: overlay?.role ?? "artwork",
    hashPrefix: rec.assetHash.slice(0, 8),
  };
}
