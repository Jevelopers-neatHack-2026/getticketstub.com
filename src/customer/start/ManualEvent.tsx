"use client";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PaperButton, Stamp } from "@/customer/desk/Desk";
import { seatGeekDateSuggestion } from "@/customer/studio/research/seatgeek";
import type { EventData } from "@/customer/studio/types";
import { restrictedMessageFor, type ManualFallback } from "@/customer/studio/research/access";
import { MANUAL_LIMITS, validateManualDetails, type ManualErrors, type ManualField } from "@/customer/studio/research/manual";
import { createManualEvent, failureCopy } from "@/customer/studio/research/client";
import styles from "./ManualEvent.module.css";

/** The same fallback for the landing desk, /make and direct /new links. */
export function ManualEvent({ fallback, guidance: manualGuidance, onDone, onCancel }: { fallback: ManualFallback; guidance?: string; onDone: (event: EventData) => void; onCancel: () => void }) {
  const id = useId();
  const suggestedDate = seatGeekDateSuggestion(fallback);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<ManualErrors>({});
  useEffect(() => {
    active.current = true;
    heading.current?.focus();
    return () => { active.current = false; };
  }, []);
  const guidance = Object.keys(fieldErrors).length ? "Check the highlighted details." : "Check the details before continuing.";
  return (
    <section className={styles.paper} aria-labelledby={`${id}-heading`}>
      <p className="desk-label">Make it from your memory</p>
      <h2 id={`${id}-heading`} ref={heading} tabIndex={-1}>Your night. Your details.</h2>
      <p>{manualGuidance ?? (fallback.provider === "axs"
        ? restrictedMessageFor(fallback.provider)
        : "We couldn’t find all the event details. You can still make a stub by entering them here.")}</p>
      {fallback.provider === "kkday" && <p>Enter the event or visit date for your experience.</p>}
      <a className={styles.link} href={fallback.url} target="_blank" rel="noopener noreferrer">Open event in your browser <span className="visually-hidden">(new tab)</span></a>
      <p className={styles.note}>Details you enter are marked “Entered by you”.</p>
      <form noValidate aria-busy={busy} onChange={(e) => {
        const input = e.target;
        if (!(input instanceof HTMLInputElement)) return;
        const key = input.name as ManualField;
        if (!fieldErrors[key]) return;
        const message = validateManualDetails({ [key]: input.value }).errors[key];
        if (message === fieldErrors[key]) return;
        setFieldErrors((previous) => {
          const next = { ...previous };
          if (message) next[key] = message;
          else delete next[key];
          return next;
        });
      }} onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const formElement = e.currentTarget;
        const form = new FormData(formElement);
        const fields: ManualField[] = ["title", "dateISO", "venue", "city"];
        const values = Object.fromEntries(fields.map((key) => [key, form.get(key)]));
        const { details, errors } = validateManualDetails(values);
        if (!details) {
          flushSync(() => {
            setFieldErrors(errors);
            setError("");
          });
          const first = fields.find((key) => errors[key]);
          if (first) (formElement.elements.namedItem(first) as HTMLInputElement | null)?.focus();
          return;
        }
        setFieldErrors({});
        setBusy(true);
        setError("");
        try {
          const event = await createManualEvent(details, fallback.url);
          if (active.current) onDone(event);
        } catch (err) {
          if (active.current) setError(failureCopy(err, "We couldn't save those details. Try again."));
        } finally { if (active.current) setBusy(false); }
      }}>
        <label htmlFor={`${id}-title`}>Event name</label>
        <input id={`${id}-title`} name="title" aria-invalid={!!fieldErrors.title} aria-describedby={fieldErrors.title ? `${id}-title-error` : undefined} type="text" defaultValue={fallback.title} maxLength={MANUAL_LIMITS.title} required disabled={busy} autoComplete="off" />
        {fieldErrors.title && <p id={`${id}-title-error`} className={styles.note}>{fieldErrors.title}</p>}
        <label htmlFor={`${id}-date`}>Event date{suggestedDate && <span> (suggested from your link)</span>}</label>
        <input id={`${id}-date`} name="dateISO" aria-invalid={!!fieldErrors.dateISO} aria-describedby={fieldErrors.dateISO ? `${id}-date-error` : undefined} type="date" defaultValue={suggestedDate} required disabled={busy} />
        {fieldErrors.dateISO && <p id={`${id}-date-error`} className={styles.note}>{fieldErrors.dateISO}</p>}
        <label htmlFor={`${id}-venue`}>Venue <span>(optional)</span></label>
        <input id={`${id}-venue`} name="venue" aria-invalid={!!fieldErrors.venue} aria-describedby={fieldErrors.venue ? `${id}-venue-error` : undefined} type="text" maxLength={MANUAL_LIMITS.venue} disabled={busy} autoComplete="off" />
        {fieldErrors.venue && <p id={`${id}-venue-error`} className={styles.note}>{fieldErrors.venue}</p>}
        <label htmlFor={`${id}-city`}>City <span>(optional, for weather)</span></label>
        <input id={`${id}-city`} name="city" aria-invalid={!!fieldErrors.city} aria-describedby={fieldErrors.city ? `${id}-city-error` : undefined} type="text" maxLength={MANUAL_LIMITS.city} disabled={busy} autoComplete="off" />
        {fieldErrors.city && <p id={`${id}-city-error`} className={styles.note}>{fieldErrors.city}</p>}
        <p role="status" className={styles.note}>{error || (busy ? "Preparing your event…" : guidance)}</p>
        <div className={styles.actions}>
          <Stamp type="submit" disabled={busy}>{busy ? "Preparing…" : "Make my stub"}</Stamp>
          <PaperButton type="button" onClick={onCancel} disabled={busy}>Use another link</PaperButton>
        </div>
      </form>
    </section>
  );
}
