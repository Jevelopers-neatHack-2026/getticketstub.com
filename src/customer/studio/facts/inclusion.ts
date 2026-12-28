// @ts-expect-error Plain Node approval tools require the .ts extension.
import { factKey } from "./identity.ts";
// @ts-expect-error Plain Node approval tools require the .ts extension.
import { activeCorrection } from "./corrections.ts";
import type { Fact, Stub } from "../types";

/** These facts are rendered from event fields, never a duplicate optional fact line. */
export const CORE_FACT_FIELDS = { title: "title", date: "dateISO", venue: "venue" } as const;
export const isCoreFact = (f: Pick<Fact, "id">): boolean => Object.hasOwn(CORE_FACT_FIELDS, f.id);

/** Pending source data is usable only when this row has an active, meaningful customer answer. */
export function isFactEligible(stub: Pick<Stub, "event" | "corrections">, f: Fact): boolean {
  if (typeof f.value !== "string") return false;
  const value = f.value.trim();
  if (!value) return false;
  if (f.provenance !== "pending") return true;
  if (["pending", "not known yet"].includes(value.toLowerCase())) return false;
  const entry = activeCorrection(stub, factKey(f));
  if (entry?.kind !== "correct") return false;
  const answer = entry.corrected?.value;
  return typeof answer === "string" && answer.trim() === value;
}

export type FactSelection = Pick<Stub, "event" | "corrections"> & { personal: Pick<Stub["personal"], "hiddenFields"> };

export function isFactIncluded(stub: FactSelection, f: Fact): boolean {
  const hidden = stub.personal.hiddenFields;
  if (hidden.includes(factKey(f)) || hidden.includes(f.id)) return false;
  if (isCoreFact(f)) return !!stub.event[CORE_FACT_FIELDS[f.id as keyof typeof CORE_FACT_FIELDS]];
  return !!f.kept && !hidden.includes("facts") && isFactEligible(stub, f);
}

export const includedExtraFacts = (stub: FactSelection): Fact[] => (stub.event.facts ?? []).filter((f) => !isCoreFact(f) && isFactIncluded(stub, f));

// The approval sheet lists only included optional rows. The signed binding
// separately retains all kept rows for compatibility with older approvals.
export function approvalFacts(stub: FactSelection): Fact[] {
  const rows = (stub.event.facts ?? []).filter(f => isCoreFact(f) ? f.kept : isFactIncluded(stub, f));
  if (rows.some(f => !isCoreFact(f) && f.provenance === "pending")) return rows;
  return rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Shared by the issuer and owner-only local comparisons. Keep the legacy
 * source data, marking only pending answers that actually print. */
export function boundApprovalFacts(stub: FactSelection) {
  // Keep the legacy sort, but commit to every optional slot competing for space with an answer.
  const included = includedExtraFacts(stub);
  const bindOrder = included.some(f => f.provenance === "pending");
  let printIndex = 0;
  return (stub.event.facts ?? [])
    .filter(f => f.kept)
    .map(f => ({
      id: f.id, label: f.label, value: f.value, source: f.source, provenance: f.provenance,
      ...(bindOrder && included[printIndex] === f ? {
        ...(f.provenance === "pending" ? { printedAnswer: true } : {}),
        printIndex: printIndex++,
      } : {}),
    }))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
