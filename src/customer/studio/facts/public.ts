import type { Fact } from "../types";

/** Legacy claims without recognized provenance must stay off the printed stub. */
export function publicFactDefaults(fact: Fact): Pick<Fact, "confidence" | "provenance"> {
  const { confidence, provenance } = fact;
  return {
    confidence: Number.isFinite(confidence) && confidence >= 0 && confidence <= 1 ? confidence : 0,
    provenance: (["live", "sandbox", "simulated", "estimated", "pending", "customer"] as const)
      .find((p) => p === provenance) ?? "pending",
  };
}
