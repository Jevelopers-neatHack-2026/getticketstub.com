"use client";
// "Download": the stub as a PNG, exactly as the studio draws it (exportStub.tsx), front or back. Used in the editor tray
// (desktop inspector and phone), the wall lamp and the memory page. Progress and failures use the shared honest pattern.
import { useEffect, useRef, useState } from "react";
import { PaperButton, TearLink } from "@/customer/desk/Desk";
import { ProgressNote, useProgress } from "@/customer/feedback-messages/progress";
import { reportEvent } from "@/customer/feedback-messages/report";
import { isOnServer } from "@/customer/account/sync";
import { getAccountState } from "@/customer/account/useAccount";
import { flow, errorCode } from "@/customer/flows/events";
import { play } from "../feedback";
import type { Stub } from "../types";
import { deliverPng, renderStubPng, stubFileName, type Delivery, type StubSide } from "./exportStub";
import s from "./DownloadStub.module.css";

type Context = "editor" | "lamp" | "memory";

const DONE: Record<Delivery, string> = {
  download: "Saved to your downloads",
  share: "Saved",
  cancelled: "",
  tab: "Opened in a new tab. Press and hold the picture, then choose Save to Photos.",
};

interface Props {
  stub: Stub;
  context: Context;
  /** Extra tear links after the back, e.g. the memory page's story image. */
  children?: React.ReactNode;
  /** The memory page and lamp already have a status line; pass false to skip the hint text. */
  hint?: boolean;
}

export function DownloadStub({ stub, context, children, hint = true }: Props) {
  const { state, run, reset, busy } = useProgress();
  const [done, setDone] = useState("");
  const [last, setLast] = useState<StubSide>("front");
  const [delivering, setDelivering] = useState(false);
  const attempt = useRef(0);
  const deliveryOpen = useRef(false);

  useEffect(() => () => { attempt.current++; }, []);

  async function download(side: StubSide) {
    // A native share sheet cannot be recalled or safely opened twice.
    if (deliveryOpen.current) return;
    const mine = ++attempt.current;
    const current = () => attempt.current === mine;
    setLast(side);
    setDone("");
    const startedAt = Date.now();
    const delivery = await run(async () => {
      let method: Delivery;
      let generated = false;
      try {
        const blob = await renderStubPng(stub, side);
        generated = true;
        if (!current()) return undefined;
        deliveryOpen.current = true;
        setDelivering(true);
        try {
          method = await deliverPng(blob, stubFileName(stub, side));
        } finally {
          deliveryOpen.current = false;
          if (current()) setDelivering(false);
        }
      } catch (e) {
        if (!current()) throw e;
        const code = errorCode(e);
        flow("stub_download", { side, context, method: "none", result: generated ? "generated" : "failed", error_code: code });
        if (getAccountState().status === "in" && isOnServer(stub.id)) {
          reportEvent("artifact_downloaded", { side, context, method: "failed", code, durationMs: Math.max(0, Date.now() - startedAt) }, stub.id);
        }
        throw e;
      }
      if (!current()) return undefined;
      flow("stub_download", { side, context, method, result: "generated" });
      if (method !== "cancelled" && getAccountState().status === "in" && isOnServer(stub.id)) {
        reportEvent("artifact_downloaded", { side, context, method, durationMs: Math.max(0, Date.now() - startedAt) }, stub.id);
      }
      setDone(DONE[method]);
      return method;
    });
    if (!current()) return;
    if (delivery === "cancelled") reset(); // closing the share sheet is not an error and not a save
    else if (delivery) play("success");
  }

  return (
    <div className={s.root} data-download-root>
      <div className={s.row}>
        <PaperButton type="button" disabled={busy || delivering} data-download="front" onClick={() => download("front")}>
          Download PNG
        </PaperButton>
        <TearLink type="button" disabled={busy || delivering} data-download="back" onClick={() => download("back")}>
          Back side
        </TearLink>
        {children}
      </div>
      {hint && state.phase === "idle" ? <p className={s.hint}>The stub as printed, at 3x size, with its edges.</p> : null}
      <ProgressNote state={state} labels={{ sending: "Drawing your stub…", done: done || "Saved" }} onRetry={delivering ? undefined : () => download(last)} />
    </div>
  );
}
