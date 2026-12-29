"use client";
import { questionKey } from "../facts/corrections";
import { factKey, resolveFact } from "../facts/identity";
import type { Stub } from "../types";
import { PaperSheet, SourceMark } from "@/customer/desk/Desk";
import { FactInclusion, FactQuestion, SourceLine } from "../facts/FactsReview";
import { activeCorrection, factGroup, matchesResearch, openQuestions, originalOf } from "../facts/corrections";
import styles from "./overlays.module.css";

interface Props {
  stub: Stub;
  factId: string | null;
  onChange: (s: Stub) => void;
  onToggleFact: (projectId: string, factId: string) => void;
  onClose: () => void;
}

/** Tapping a chip on the stub: where the fact came from, and the short question when it needs an answer. The same question the Facts panel asks. */
export function ChipPopover({ stub, factId, onChange, onToggleFact, onClose }: Props) {
  const fact = factId ? resolveFact(stub.event.facts, factId) : undefined;
  const question = fact ? openQuestions(stub).find((q) => questionKey(q) === factKey(fact)) : undefined;
  const mine = fact && factGroup(stub, fact) === "corrected" ? activeCorrection(stub, factKey(fact)) : undefined;
  const stale = fact && !mine && !matchesResearch(fact, originalOf(stub, fact));

  return (
    <PaperSheet title={fact ? (question ? question.text : fact.label) : "Fact"} open={!!fact} onClose={onClose}>
      {fact && (
        <div className={styles.stack}>
          <p className={styles.muted}>
            {stale ? "Check this answer against the original source." : <>{mine ? (mine.kind === "confirm" ? "You confirmed this one." : "Your correction.") : null} <SourceLine f={fact} />
            {mine ? null : <SourceMark p={fact.provenance} />}</>}
          </p>
          {question && <FactQuestion stub={stub} q={question} onChange={onChange} onDone={onClose} />}
          <FactInclusion stub={stub} fact={fact} onToggleFact={onToggleFact} />
        </div>
      )}
    </PaperSheet>
  );
}
