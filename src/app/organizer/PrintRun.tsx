"use client";
// The print run: the paper desk fades in and every guest's stub feeds out of the printer slot, one after
// another, with the printer running. They pile up under the slot; then "Published" lands.
// Same printer and slot as the fan reveal (research/Printing.tsx), run once per guest.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useDialogFocus } from "@/customer/a11y/focus";
import { PaperButton, SourceMark, Stamped, TearLink } from "@/customer/desk/Desk";
import { FeedbackNote } from "@/customer/feedback-messages/progress";
import { StubView } from "@/customer/studio/stub/StubView";
import { haptic, play, stopPrint } from "@/customer/studio/feedback";
import type { Stub } from "@/customer/studio/types";
import s from "./printrun.module.css";

const PILE = 6; // stubs kept in the DOM under the slot; older ones have long since left

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function PrintRun({ stubs, names, orderId, problem, onClose, onClaim }: { stubs: Stub[]; names: string[]; orderId: string; problem?: string; onClose: () => void; onClaim: () => void }) {
  const n = stubs.length;
  const [initiallyReduced] = useState(reducedMotion);
  const [count, setCount] = useState(initiallyReduced ? n : 0);
  const [done, setDone] = useState(initiallyReduced);
  const [leaving, setLeaving] = useState(false);
  const runTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exiting = useRef(false);
  const stage = useRef<HTMLElement>(null);
  useDialogFocus(stage, true, "self");
  // A run of 6 prints leisurely; a run of 200 still ends in about six seconds.
  const per = clamp(Math.round(5600 / Math.max(1, n)), 160, 700);

  useEffect(() => {
    if (!initiallyReduced) play("print");
    return () => stopPrint();
  }, [initiallyReduced]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const settle = () => {
      if (media.matches) {
        if (runTimer.current !== null) clearTimeout(runTimer.current);
        stopPrint();
        setCount(n);
        setDone(true);
      }
    };
    media.addEventListener("change", settle);
    if (media.matches && !initiallyReduced) settle();
    return () => media.removeEventListener("change", settle);
  }, [n, initiallyReduced]);

  useEffect(() => () => {
    if (exitTimer.current !== null) clearTimeout(exitTimer.current);
  }, []);

  useEffect(() => {
    if (done) return;
    if (count >= n) {
      const t = setTimeout(() => {
        stopPrint();
        setDone(true);
        haptic([18, 40, 28]);
      }, per + 350);
      runTimer.current = t;
      return () => clearTimeout(t);
    }
    const t = setTimeout(
      () => {
        setCount((c) => c + 1);
        haptic(4);
      },
      count === 0 ? 450 : per,
    );
    runTimer.current = t;
    return () => clearTimeout(t);
  }, [count, n, per, done]);

  function close(after: () => void) {
    if (exiting.current) return;
    exiting.current = true;
    setLeaving(true);
    play("close");
    exitTimer.current = setTimeout(after, 600);
  }

  const first = Math.max(0, count - PILE);
  const visible = stubs.slice(first, count).map((st, k) => ({ st, i: first + k }));
  const current = count > 0 ? names[count - 1] : "";

  return (
    <section ref={stage} className={`desk-surface ${s.stage}`} data-leaving={leaving ? "" : undefined} role="dialog" aria-modal="true" aria-label="Sandbox print run of every guest's stub" style={{ "--feed": `${Math.min(per * 0.9, 560)}ms` } as CSSProperties}>
      {/* said twice, not 200 times: when the run starts and when it ends */}
      <span className="visually-hidden" data-announce>
        {done ? `Run complete. ${n} ${n === 1 ? "stub" : "stubs"} printed.` : "Sandbox print run started."}
      </span>
      <div className={s.status}>
        {done ? (
          <Stamped>Run complete</Stamped>
        ) : (
          <span className={s.count}>
            {count === 0 ? "Starting the sandbox run…" : `Sandbox run: stub ${count} of ${n}`}
            <SourceMark p="simulated" />
          </span>
        )}
      </div>
      <p className={s.guest}>{done ? `${n} ${n === 1 ? "stub" : "stubs"}, one for every guest` : current || " "}</p>

      <div className={s.printer}>
        <div className={s.slot} aria-hidden />
        <div className={s.window}>
          {visible.map(({ st, i }) => {
            const depth = count - 1 - i;
            return (
              <div key={st.id} className={s.sheet} data-fresh={depth === 0 && !done ? "" : undefined} style={{ "--depth": depth, "--r": i % 2 ? 1.6 : -1.4 } as CSSProperties}>
                <StubView stub={st} size="md" />
              </div>
            );
          })}
        </div>
      </div>

      <div className={s.meter} aria-hidden>
        <span style={{ width: `${n ? (count / n) * 100 : 0}%` }} />
      </div>

      {done ? (
        <div className={s.after}>
          <p className={s.summary}>
            Sandbox order <span className={s.num}>{orderId}</span>
            <SourceMark p="sandbox" />. This run is a preview: no real charge, and nothing went to a printer.
          </p>
          {problem ? <FeedbackNote code={problem}>{null}</FeedbackNote> : null}
          <div className={s.actions}>
            <PaperButton type="button" onClick={() => close(onClose)}>
              Back to the organizer
            </PaperButton>
            <TearLink type="button" onClick={() => close(onClaim)}>
              Share a claim link too
            </TearLink>
          </div>
        </div>
      ) : count > 1 ? (
        <TearLink type="button" onClick={() => setCount(n)}>
          Skip to the end
        </TearLink>
      ) : null}
    </section>
  );
}
