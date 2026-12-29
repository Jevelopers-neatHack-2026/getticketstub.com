"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Stub } from "../types";
import { TearGesture, type TearMethod } from "@/customer/studio/stub/TearGesture";
import { flow } from "@/customer/flows/events";
import { PathTrack } from "@/customer/wayfinding/PathTrack";
import { PaperButton } from "@/customer/desk/Desk";
import { announce } from "@/customer/a11y/announce";
import { useDialogFocus } from "@/customer/a11y/focus";
import { EditSaveNotice } from "./EditSaveNotice";
import styles from "./TearFlow.module.css";

const FADE_MS = 600;

/**
 * Full-screen stage for the tear. The paper desk fades in, you tear the stub off, it flies up and out,
 * and the wall takes over (/wall?pinned=<id> plays the landing and the pin). No sheet, no dimmed
 * editor: the torn state must be saved before the wall takes over.
 */
export function TearStage({ stub, onCancel, onSave, saveUnavailable }: { stub: Stub; onCancel: () => void; onSave: (stub: Stub) => "ok" | "failed" | "conflict"; saveUnavailable: boolean }) {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const methodRef = useRef<TearMethod | null>(null);
  const completed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  // a dialog: focus lands on the tear handle, Tab stays here, and "Back to styling" returns it to the tear strip
  useDialogFocus(stageRef, true, '[role="slider"]');

  useEffect(() => {
    router.prefetch("/wall");
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [router]);

  // the desk fades back out, then the editor is back
  const cancel = useCallback(() => {
    setLeaving((was) => {
      if (!was) timer.current = setTimeout(onCancel, FADE_MS);
      return true;
    });
  }, [onCancel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancel]);

  const saveTear = () => {
    if (completed.current || !methodRef.current) return;
    const result = onSave({ ...stub, torn: true });
    setSaveFailed(result === "failed");
    setConflict(result === "conflict");
    if (result === "ok") completed.current = true;
    if (result === "ok") flow("tear_complete", { method: methodRef.current, storage: "ok" });
    else flow("tear_save_failed", { method: methodRef.current, reason: result === "conflict" ? "conflict" : "storage" });
    if (result === "ok") {
      announce("Torn off. Pinning it to your wall.");
      router.push(`/wall?pinned=${encodeURIComponent(stub.id)}`);
    }
  };

  const torn = (method: TearMethod) => {
    if (methodRef.current) return;
    methodRef.current = method;
    saveTear();
  };

  return (
    <div ref={stageRef} className={`desk-surface ${styles.stage} ${leaving ? styles.leaving : ""}`} role="dialog" aria-modal="true" aria-label="Tear off your stub">
      <EditSaveNotice show={saveUnavailable} />
      <PathTrack current="tear" stubId={stub.id} className={styles.track} />
      <div className={styles.area}>
        <TearGesture stub={stub} onTorn={torn} />
      </div>
      {conflict && <p role="alert">This stub changed or was deleted elsewhere. Your draft is still here. Go back to styling and copy your changes before reloading to review the latest version.</p>}
      {saveFailed && <PaperButton type="button" onClick={saveTear}>Try saving again</PaperButton>}
      <PaperButton type="button" onClick={cancel}>
        Back to styling
      </PaperButton>
    </div>
  );
}

/**
 * Opening "On your wall" on a stub that is already torn goes to the wall with the stub lifted.
 * The old sheet over a dimmed editor is gone; the wall is where the next steps live.
 */
export function FinishSheet({ stub, open, onClose }: { stub: Stub; open: boolean; onClose: () => void }) {
  const router = useRouter();
  useEffect(() => {
    if (!open) return;
    onClose();
    router.push(`/wall?lift=${encodeURIComponent(stub.id)}`);
  }, [open, onClose, router, stub.id]);
  return null;
}
