import type { Fact, Stub } from "../types";
import { factKey } from "./identity";
import { isFactEligible } from "./inclusion";

/** Credit active pending answers on shares while preserving the original source for undo. */
export function publicFactSource(stub: Pick<Stub, "event" | "corrections">, fact: Fact): Fact {
  if (fact.provenance === "pending" && typeof factKey(fact) === "string" && isFactEligible(stub, fact)) {
    return { ...fact, provenance: "customer", source: "Customer", sourceUrl: undefined };
  }
  return fact;
}

/** Legacy claims without recognized provenance must stay off the printed stub. */
export function publicFactDefaults(fact: Fact): Pick<Fact, "confidence" | "provenance"> {
  const { confidence, provenance } = fact;
  return {
    confidence: Number.isFinite(confidence) && confidence >= 0 && confidence <= 1 ? confidence : 0,
    provenance: (["live", "sandbox", "simulated", "estimated", "pending", "customer"] as const)
      .find((p) => p === provenance) ?? "pending",
  };
}
