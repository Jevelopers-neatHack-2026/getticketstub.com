import { activeCorrection } from "../facts/corrections";
import { factKey } from "../facts/identity";
import { isFactEligible } from "../facts/inclusion";
import type { Fact, Stub } from "../types";

/** Credit the displayed answer without changing the lookup stored for history and undo. */
export function factSource(stub: Stub, fact: Fact) {
  const answer = activeCorrection(stub, factKey(fact));
  if (answer?.kind === "correct" && answer.corrected.value.trim() === fact.value.trim() && isFactEligible(stub, fact)) {
    return { provenance: "customer" as const, source: "Your answer", sourceUrl: undefined };
  }
  return fact;
}
