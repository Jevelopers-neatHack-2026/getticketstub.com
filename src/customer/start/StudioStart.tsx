"use client";
// The start section: paste a link onto a paper ticket and the stub prints right here. Self-contained,
// so a landing page can drop it under its hero. It brings its own paper desk; nothing outside it is assumed.
import { useRouter } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PaperButton, Stamp, Tag, Tags, TearLink } from "@/customer/desk/Desk";
import { LeavesMark } from "@/customer/pages/ui";
import {
  PALE_HOURS,
  demoStubId,
  newStub,
  type DemoKey,
} from "@/customer/studio/fixtures";
import { Printing } from "@/customer/studio/research/Printing";
import type { EventData } from "@/customer/studio/types";
import { StubView } from "@/customer/studio/stub/StubView";
import {
  DEMO_TAGS,
  existingStub,
  inputFromDemo,
  inputFromText,
  inputSource,
  isMultiLinePaste,
  keepStubResult,
  looksLikeLink,
  parseBatchPaste,
  type BatchSummary,
  type PrintInput,
} from "./make";
import { BatchIntake } from "./BatchIntake";
import { EmailScanIntake } from "./EmailScanIntake";
import { count, errorCode, flow } from "@/customer/flows/events";
import { useIdleSway } from "./useIdleSway";
import { useReducedMotion } from "@/customer/landing/MotionContext";
import { ManualEvent } from "./ManualEvent";
import { readManualFallback, type ManualFallback } from "@/customer/studio/research/access";
import { setWebMcpIntakeHandler } from "@/customer/studio/webmcp/context";
import type { WebMcpIntakeOutcome } from "@/customer/studio/webmcp/types";
import s from "./StudioStart.module.css";

type Phase = "idle" | "feeding" | "printing" | "recovery" | "leaving";
interface Job {
  input: PrintInput;
  stubId: string;
}

interface EventChoice {
  id: string;
  name: string;
  dateISO?: string;
  venue?: string;
  city?: string;
  url: string;
}

const FEED_MS = 560;
const LEAVE_MS = 420;
const PASTE_LAND_MS = 380;

const cx = (...c: (string | false | undefined)[]) =>
  c.filter(Boolean).join(" ");
const freshId = () => Math.random().toString(36).slice(2, 10);

/** `fill`: the section is the whole page (/make) and centres its content in the screen height. Without it, it sizes to its content, for sitting under a hero. */
export function StudioStart({ fill = false }: { fill?: boolean } = {}) {
  const router = useRouter();
  const reduced = useReducedMotion();
  // where this start section sits: the whole /make page, or under the landing hero
  const entry = fill ? "make" : "home";
  const inputId = useId();
  const noteId = useId();
  const titleId = useId();
  const section = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const printingRef = useRef<HTMLDivElement>(null);
  const errorFocus = useRef<{ origin: Element | null; cancel: () => void } | null>(null);
  const showcase = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const [link, setLink] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [job, setJob] = useState<Job | null>(null);
  const [unsaved, setUnsaved] = useState<EventData | null>(null);
  const completed = useRef(false);
  const printed = useRef(false);
  const [manual, setManual] = useState<ManualFallback | undefined>();
  const [manualGuidance, setManualGuidance] = useState<string | undefined>();
  const [choices, setChoices] = useState<EventChoice[]>([]);
  const [batchMode, setBatchMode] = useState<{ summary: BatchSummary | null; rawText: string } | null>(null);
  const [mailMode, setMailMode] = useState(false);
  useLayoutEffect(() => {
    if (phase !== "idle" || !message || !errorFocus.current) return;
    const pending = errorFocus.current;
    pending.cancel();
    errorFocus.current = null;
    if (document.activeElement === document.body || document.activeElement === pending.origin) {
      inputRef.current?.focus();
    }
  }, [phase, message]);
  useEffect(() => () => errorFocus.current?.cancel(), []);
  const phaseRef = useRef(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  const pendingWebMcpRef = useRef<((outcome: WebMcpIntakeOutcome) => void) | null>(null);

  useIdleSway(showcase);

  // A finished stub for the shelf: only facts we are sure of, so nothing on it pulses.
  const sample = useMemo(
    () =>
      newStub(
        {
          ...PALE_HOURS,
          facts: PALE_HOURS.facts.filter((f) => f.confidence >= 0.8),
        },
        "start-showcase",
      ),
    [],
  );

  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((id) => window.clearTimeout(id));
  }, []);

  // Printing happens in place, on the same paper: the section only grows to the height of the screen.
  const inPress = phase !== "idle";

  const open = (id: string) => {
    setPhase("leaving");
    later(() => router.push(`/studio/${id}`), LEAVE_MS);
  };

  const begin = (next: Job) => {
    setManual(undefined);
    setMessage(null);
    setUnsaved(null);
    completed.current = false;
    printed.current = false;
    setJob(next);
    setPhase("feeding");
    section.current?.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "start",
    });
    later(() => setPhase("printing"), FEED_MS);
  };
  const beginRef = useRef(begin);
  useEffect(() => {
    beginRef.current = begin;
  });

  useEffect(() => {
    setWebMcpIntakeHandler((normalizedUrl) => {
      if (phaseRef.current !== "idle") {
        return Promise.resolve({
          ok: false,
          error: { code: "conflict", message: "A stub is already printing. Wait for it to finish before submitting another link." },
        });
      }
      if (pendingWebMcpRef.current) {
        return Promise.resolve({
          ok: false,
          error: { code: "conflict", message: "Another intake request is already running." },
        });
      }
      return new Promise<WebMcpIntakeOutcome>((resolve) => {
        pendingWebMcpRef.current = resolve;
        setBatchMode(null);
        setLink(normalizedUrl);
        const input: PrintInput = { url: normalizedUrl };
        flow("intake_submit", { entry, input_source: "link", result: "accepted" });
        beginRef.current({ input, stubId: freshId() });
      });
    });
    return () => {
      setWebMcpIntakeHandler(null);
      const pending = pendingWebMcpRef.current;
      if (pending) {
        pendingWebMcpRef.current = null;
        pending({ ok: false, error: { code: "cancelled", message: "Intake closed before printing finished." } });
      }
    };
  }, [entry]);

  const openBatch = (raw: string, via: "button" | "field" | "manual") => {
    const parsed = parseBatchPaste(raw);
    setMessage(null);
    setBatchMode({ summary: parsed, rawText: raw });
    flow("intake_batch_paste", {
      entry,
      via,
      line_count: count(parsed.lineCount),
      valid_count: count(parsed.validCount),
      invalid_count: count(parsed.invalidCount),
      duplicate_count: count(parsed.duplicateCount),
      existing_count: count(parsed.existingCount),
      over_limit: parsed.overLimit,
    });
  };

  const submit = (value: string) => {
    if (isMultiLinePaste(value)) {
      openBatch(value, "field");
      return;
    }
    const v = value.trim();
    if (!v) {
      flow("intake_invalid", { entry, reason: "empty" });
      setMessage("Paste your event link first.");
      inputRef.current?.focus();
      return;
    }
    const input = inputFromText(v);
    flow("intake_submit", { entry, input_source: inputSource(input), result: "accepted" });
    begin({ input, stubId: freshId() });
  };

  // Opening a demo twice reopens the stub that is already on the wall.
  const demo = (key: DemoKey) => {
    const id = demoStubId(key);
    if (existingStub(undefined, id)) {
      flow("intake_submit", { entry, input_source: "demo", result: "reopened" });
      setPhase("feeding");
      later(() => open(id), FEED_MS);
      return;
    }
    flow("intake_submit", { entry, input_source: "demo", result: "accepted" });
    begin({ input: inputFromDemo(key), stubId: id });
  };

  // A pasted link lands on the ticket, then prints on its own.
  const landLink = (text: string) => {
    setLink(text);
    setMessage(null);
    if (looksLikeLink(text.trim())) later(() => submit(text), PASTE_LAND_MS);
  };

  const paste = async () => {
    try {
      const raw = await navigator.clipboard.readText();
      const text = raw.trim();
      if (!text) {
        flow("intake_paste", { entry, via: "button", result: "empty" });
        setMessage(
          "Your clipboard is empty. Copy the event page link first.",
        );
        inputRef.current?.focus();
        return;
      }
      flow("intake_paste", { entry, via: "button", result: "success" });
      if (isMultiLinePaste(raw)) {
        openBatch(raw, "button");
        return;
      }
      landLink(text);
    } catch {
      flow("intake_paste", { entry, via: "button", result: "denied" });
      setMessage(
        "Your browser won't let us read the clipboard. Press and hold the line to paste.",
      );
      inputRef.current?.focus();
    }
  };

  const saveCompleted = (event: EventData, currentJob: Job, first: boolean) => {
    if (completed.current) return;
    const kept = keepStubResult(event, currentJob.stubId);
    if (first) flow("creation_complete", { entry, input_source: inputSource(currentJob.input), result: kept.created ? "created" : "reopened", storage: kept.stored ? "ok" : "failed" });
    if (!kept.stored) {
      setUnsaved(event);
      setPhase("recovery");
      return;
    }
    completed.current = true;
    setUnsaved(null);
    const resolvePending = pendingWebMcpRef.current;
    if (resolvePending) {
      pendingWebMcpRef.current = null;
      resolvePending({ ok: true, stubId: kept.id, title: event.title, created: kept.created, stored: true });
    }
    if (!first) setJob(null);
    open(kept.id);
  };

  const printing = phase === "printing" || phase === "leaving";

  return (
    <section
      ref={section}
      data-reduced-motion={reduced ? "" : undefined}
      className={cx(
        "desk-surface",
        s.section,
        fill && s.fill,
        inPress && s.press,
      )}
      aria-labelledby={manual ? undefined : titleId}
    >
      <div className={s.frame}>
        {manual ? (
          <ManualEvent fallback={manual} guidance={manualGuidance}
            onDone={(event) => begin({ input: { event }, stubId: freshId() })}
            onCancel={() => { setManual(undefined); requestAnimationFrame(() => inputRef.current?.focus()); }} />
        ) : phase === "recovery" && unsaved && job ? (
          <div className={s.entry} role="alert">
            <h2 id={titleId} className={s.title}>Your wall could not be saved.</h2>
            <p className={s.lede}>{unsaved.title} is ready. Retry saving it, or return to intake.</p>
            <Stamp onClick={() => saveCompleted(unsaved, job, false)}>Retry save</Stamp>
            <PaperButton onClick={() => {
              const pending = pendingWebMcpRef.current;
              pendingWebMcpRef.current = null;
              pending?.({ ok: false, error: { code: "cancelled", message: "Intake was abandoned before the wall was saved." } });
              setUnsaved(null);
              setJob(null);
              setPhase("idle");
              requestAnimationFrame(() => inputRef.current?.focus());
            }}>Return to intake</PaperButton>
          </div>
        ) : printing ? (
          job && (
            <div
              ref={printingRef}
              className={cx(s.printing, phase === "leaving" && s.printingOut)}
            >
              <Printing
                input={job.input}
                stubId={job.stubId}
                entry={entry}
                onDone={(event) => {
                  if (printed.current) return;
                  printed.current = true;
                  saveCompleted(event, job, true);
                }}
                onError={(msg, err) => {
                  flow("creation_error", { entry, input_source: inputSource(job.input), error_code: errorCode(err) });
                  const resolvePending = pendingWebMcpRef.current;
                  if (resolvePending) {
                    pendingWebMcpRef.current = null;
                    resolvePending({
                      ok: false,
                      error: { code: errorCode(err), message: msg || "Try a different link, or search for your show." },
                    });
                  }
                  setPhase("idle");
                  setJob(null);
                  const fallback = readManualFallback((err as { fallback?: unknown } | null)?.fallback);
                  if (fallback) { setChoices([]); setManualGuidance((err as { code?: unknown } | null)?.code === "multiple_performances" ? msg : undefined); setManual(fallback); setMessage(null); return; }
                  const picked = (err as { choices?: unknown } | null)?.choices;
                  if (Array.isArray(picked) && picked.length > 0) {
                    setChoices(picked as EventChoice[]);
                  } else {
                    setChoices([]);
                  }
                  setMessage(
                    msg || "Try a different link, or search for your show.",
                  );
                  // Restore only if focus still belongs to the departing print (or was lost to body).
                  // A later pointer, key or focus action cancels the handoff before React commits.
                  const origin = document.activeElement;
                  if (origin === document.body || (origin && printingRef.current?.contains(origin))) {
                    const cancel = () => {
                      document.removeEventListener("pointerdown", abandon, true);
                      document.removeEventListener("keydown", abandon, true);
                      document.removeEventListener("focusin", abandon, true);
                    };
                    const abandon = () => { cancel(); errorFocus.current = null; };
                    errorFocus.current = { origin, cancel };
                    document.addEventListener("pointerdown", abandon, true);
                    document.addEventListener("keydown", abandon, true);
                    document.addEventListener("focusin", abandon, true);
                  }
                }}
              />
            </div>
          )
        ) : (
          <div className={cx(s.desk, phase === "feeding" && s.feeding)}>
            <div ref={showcase} className={s.shelf} aria-hidden="true">
              <StubView stub={sample} size="lg" tilt className={s.bigStub} />
            </div>

            {mailMode ? (
              <EmailScanIntake
                titleId={titleId}
                onExit={() => {
                  setMailMode(false);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              />
            ) : batchMode ? (
              <BatchIntake
                entry={entry}
                titleId={titleId}
                initialSummary={batchMode.summary}
                initialRawText={batchMode.rawText}
                onExitBatch={() => {
                  setBatchMode(null);
                  requestAnimationFrame(() => inputRef.current?.focus());
                }}
              />
            ) : (
            <div className={s.entry}>
              <h2 id={titleId} className={s.title}>
                Paste your link. We design the stub.
              </h2>
              <p className={s.lede}>
                Use the event page link, or type the night. We find it
                and design your keepsake stub.
              </p>

              <form
                className={s.ticketWrap}
                onSubmit={(e) => {
                  e.preventDefault();
                  submit(link);
                }}
              >
                <div className={s.ticket}>
                  <div className={s.main}>
                    <p className={s.admit}>Admit one</p>
                    <label
                      htmlFor={inputId}
                      className={cx("desk-label", s.linkLabel)}
                    >
                      Event link
                    </label>
                    <input
                      ref={inputRef}
                      id={inputId}
                      className={s.ink}
                      type="text"
                      inputMode="url"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      enterKeyHint="go"
                      placeholder="ticketmaster.com/event/…"
                      value={link}
                      disabled={phase !== "idle"}
                      required
                      aria-invalid={message ? true : undefined}
                      aria-describedby={message ? noteId : undefined}
                      onChange={(e) => {
                        setLink(e.target.value);
                        if (message) setMessage(null);
                      }}
                      onPaste={(e) => {
                        const raw = e.clipboardData.getData("text");
                        const text = raw.trim();
                        if (text) {
                          e.preventDefault();
                          flow("intake_paste", { entry, via: "field", result: "success" });
                          if (isMultiLinePaste(raw)) {
                            openBatch(raw, "field");
                            return;
                          }
                          landLink(text);
                        }
                      }}
                    />
                  </div>
                  <div className={s.tearOff}>
                    <span className={s.no} aria-hidden="true">
                      No. 0001
                    </span>
                    <PaperButton
                      type="button"
                      className={s.paste}
                      onClick={paste}
                      disabled={phase !== "idle"}
                    >
                      Paste
                    </PaperButton>
                  </div>
                </div>
                <span className={s.slot} aria-hidden="true" />
              </form>

              <p
                id={noteId}
                className={s.note}
                data-announce
              >
                {message ?? ""}
              </p>

              {choices.length > 0 ? (
                <div className={s.demos}>
                  <p className={cx("desk-label", s.demoLabel)}>Pick your festival day</p>
                  <Tags label="Festival days">
                    {choices.map((c) => (
                      <Tag
                        key={c.id}
                        type="button"
                        disabled={phase !== "idle"}
                        onClick={() => {
                          setChoices([]);
                          setMessage(null);
                          setLink(c.url);
                          submit(c.url);
                        }}
                      >
                        {c.dateISO ? `${c.dateISO} — ${c.name}` : c.name}
                      </Tag>
                    ))}
                  </Tags>
                </div>
              ) : null}

              <div className={s.actions}>
                <Stamp
                  type="button"
                  disabled={phase !== "idle"}
                  onClick={() => submit(link)}
                >
                  Make my stub
                </Stamp>
                <TearLink
                  type="button"
                  className={s.modeLink}
                  disabled={phase !== "idle"}
                  onClick={() => setBatchMode({ summary: null, rawText: "" })}
                >
                  Paste several links
                </TearLink>
                <TearLink
                  type="button"
                  className={s.modeLink}
                  disabled={phase !== "idle"}
                  onClick={() => {
                    setBatchMode(null);
                    setMailMode(true);
                  }}
                >
                  Scan email
                </TearLink>
              </div>

              <div className={s.demos}>
                <p className={cx("desk-label", s.demoLabel)}>Or try a demo</p>
                <Tags label="Demo events">
                  {DEMO_TAGS.map((d) => (
                    <Tag
                      key={d.key}
                      type="button"
                      disabled={phase !== "idle"}
                      onClick={() => demo(d.key)}
                    >
                      {d.label}
                    </Tag>
                  ))}
                </Tags>
              </div>

              <TearLink
                type="button"
                className={s.search}
                onClick={() => {
                  flow("cta_select", { cta: "search", context: entry });
                  router.push("/search");
                }}
              >
                No link? Search for your show
                <LeavesMark />
              </TearLink>
            </div>
            )}
          </div>
        )}
      </div>
      {phase === "leaving" ? (
        <div className={s.curtain} aria-hidden="true" />
      ) : null}
    </section>
  );
}
