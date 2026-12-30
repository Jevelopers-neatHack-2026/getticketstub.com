"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Stub } from "../types";
import { LeavesMark } from "@/customer/pages/ui";
import { PaperButton, SandboxStrip, Stamp, Tag, Tags } from "@/customer/desk/Desk";
import { openCount } from "../facts/FactsReview";
import { blockerMessage, requiredBlockers } from "../facts/corrections";
import { selectedSummary } from "../versions/versions";
import { inspectStubSize } from "../stub/sizes";
import { MaterialPicker, ctaVerb, totalLabel } from "./MaterialPicker";
import { SizePicker } from "./SizePicker";
import { TearStrip } from "./TearStrip";
import { DownloadStub } from "../download/DownloadStub";
import { flow } from "@/customer/flows/events";
import styles from "./Tray.module.css";

interface Props {
  stub: Stub;
  onChange: (s: Stub) => void;
  onTear: () => void;
  /** Leave the stock and finish pickers out when another panel on the page already holds them. */
  compact?: boolean;
  /** Opens the Title & style, Facts, Versions, or Typography sheet (phone). Without it the buttons are left out because the inspector holds those panels. */
  onOpen?: (what: "text" | "facts" | "versions" | "typography") => void;
  onReviewFacts?: () => void;
}

/** The paper tray under the stub, in order: stock, finish, the stamped main action, then the tear. */
export function Tray({ stub, onChange, onTear, compact, onOpen, onReviewFacts }: Props) {
  const router = useRouter();
  const [sizeOpen, setSizeOpen] = useState(false);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const handoffTimer = useRef<number | null>(null);
  const handoffPending = useRef(false);
  const selected = selectedSummary(stub);
  const open = openCount(stub);
  const blockers = requiredBlockers(stub);
  const blockedNote = blockerMessage(blockers);
  const blockedByFacts = blockers.length > 0;
  const referencedAssetIds = new Set([
    stub.personal.assetOverlay?.assetId,
    stub.versions.find((version) => version.id === stub.currentVersionId)?.art?.assetId,
  ].filter((assetId): assetId is string => Boolean(assetId)));
  const reviewedAssets = [...referencedAssetIds].sort().map((assetId) =>
    stub.ownAssets?.find((asset) => asset.id === assetId) ?? null,
  );
  const reviewedKey = JSON.stringify([
    stub.id,
    stub.currentVersionId,
    selected.hash,
    stub.event,
    stub.personal,
    stub.material,
    stub.finish,
    reviewedAssets,
  ]);
  const currentReviewedKey = useRef(reviewedKey);
  const currentBlockedByFacts = useRef(blockedByFacts);
  useLayoutEffect(() => {
    currentReviewedKey.current = reviewedKey;
    currentBlockedByFacts.current = blockedByFacts;
  }, [reviewedKey, blockedByFacts]);
  const kept = stub.versions.filter((v) => !v.id.startsWith("preview-")).length;
  const sizeInfo = inspectStubSize(stub);
  useLayoutEffect(() => {
    return () => {
      if (handoffTimer.current !== null) window.clearTimeout(handoffTimer.current);
      handoffTimer.current = null;
      handoffPending.current = false;
      setPendingKey(null);
    };
  }, [reviewedKey, blockedByFacts]);
  return (
    <section className={styles.tray} aria-label="Print your stub">
      <div className={styles.sandbox}>
        <SandboxStrip />
      </div>
      {!compact && (
        <>
          <PaperButton type="button" block aria-expanded={sizeOpen} onClick={() => setSizeOpen((v) => !v)}>
            {sizeInfo.spec ? `Size · ${sizeInfo.spec.widthIn} × ${sizeInfo.spec.heightIn} in` : "Size · Edition default"}
          </PaperButton>
          {sizeOpen ? <SizePicker stub={stub} onChange={onChange} /> : null}
          <MaterialPicker stub={stub} onChange={onChange} />
        </>
      )}
      {onOpen && (
        <Tags label="Review your stub">
          <Tag onClick={() => onOpen("text")}>Title &amp; style</Tag>
          <Tag count={open || undefined} countNote="to check" onClick={() => onOpen("facts")}>
            Facts
          </Tag>
          <Tag count={kept} countNote="kept" onClick={() => onOpen("versions")}>
            Versions
          </Tag>
          <Tag onClick={() => onOpen("typography")}>
            Typography
          </Tag>
        </Tags>
      )}
      <p className={styles.note}>
        Prints version <span className={styles.version}>#{selected.hash}</span>: {selected.text}.
      </p>
      {blockedNote ? (
        <p className={styles.note} role="status">
          {blockedNote}{" "}
          {(onOpen || onReviewFacts) ? (
            <PaperButton type="button" onClick={() => (onOpen ? onOpen("facts") : onReviewFacts?.())}>
              Review facts
            </PaperButton>
          ) : null}
        </p>
      ) : null}
      <Stamp
        block
        disabled={blockedByFacts || pendingKey === reviewedKey}
        price={totalLabel(stub.material, stub.finish)}
        onClick={() => {
          if (blockedByFacts || handoffPending.current) return;
          handoffPending.current = true;
          setPendingKey(reviewedKey);
          const handoffKey = reviewedKey;
          flow("cta_select", { cta: "print", context: "editor" });
          // Let the stamp land before the page changes.
          handoffTimer.current = window.setTimeout(() => {
            handoffTimer.current = null;
            if (currentBlockedByFacts.current || currentReviewedKey.current !== handoffKey) return;
            try {
              router.push(`/checkout/${stub.id}`);
            } catch (error) {
              handoffPending.current = false;
              setPendingKey(null);
              throw error;
            }
          }, 200);
        }}
      >
        {ctaVerb(stub.material)}
        <LeavesMark />
      </Stamp>
      <DownloadStub stub={stub} context="editor" />
      <TearStrip torn={stub.torn} onTear={onTear} />
    </section>
  );
}
