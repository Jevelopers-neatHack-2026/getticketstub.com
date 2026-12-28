"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api } from "@/customer/account/api";
import { PaperButton } from "@/customer/desk/Desk";
import { StubView } from "@/customer/studio/stub/StubView";
import { decodeWall, formatDate, memoryPath } from "@/customer/pages/share";
import { useMounted } from "@/customer/pages/useMounted";
import { StampLink } from "@/customer/pages/ui";
import { DeskPage, Pin, chrome as c } from "@/app/wall/chrome";
import { Canvas } from "@/app/wall/Canvas";
import { dealMissing } from "@/app/wall/placement";
import { flow } from "@/customer/flows/events";
import s from "./public.module.css";
import { wallFailure, wallResult } from "./wall-result";

export default function PublicWall({ token }: { token: string }) {
  const mounted = useMounted();
  // A short token is the account's public wall on the server; an old link carries the stubs themselves.
  const asked = /^[A-Za-z0-9_-]{6,64}$/.test(token); // Match parseToken on the server.
  const legacy = useMemo(() => mounted && !asked ? wallResult({ stubs: decodeWall(token) }) : null, [mounted, asked, token]);
  const [attempt, setAttempt] = useState(0);
  const navigationId = useMemo(() => ({ token }), [token]);
  const [remote, setRemote] = useState<{ navigationId: object; attempt: number; result: ReturnType<typeof wallResult> } | null>(null);
  useEffect(() => {
    if (!mounted || !asked) return;
    let live = true;
    api.publicWall(token).then(
      (reply) => { if (live) setRemote({ navigationId, attempt, result: wallResult(reply) }); },
      (error: unknown) => { if (live) setRemote({ navigationId, attempt, result: wallFailure(error) }); },
    );
    return () => { live = false; };
  }, [mounted, token, asked, navigationId, attempt]);

  const outcome = asked
    ? remote?.navigationId === navigationId && remote.attempt === attempt ? remote.result : null
    : legacy;
  const stubs = useMemo(() => dealMissing(outcome?.status === "success" ? outcome.stubs : []).stubs, [outcome]);
  const cities = new Set(stubs.map((x) => x.event.city).filter(Boolean)).size;

  // One landing per navigation, using only bounded values and the current link's outcome.
  const landed = useRef<object | null>(null);
  useEffect(() => {
    if (!mounted || !outcome || landed.current === navigationId) return;
    landed.current = navigationId;
    flow("share_landing", {
      surface: "public_wall",
      result: !asked ? (stubs.length ? "valid" : "invalid")
        : outcome.status === "success" ? "valid" : outcome.status === "missing" ? "not_found" : "error",
      viewer: "visitor",
      link_kind: asked ? "server" : "encoded",
    });
  }, [mounted, outcome, navigationId, asked, stubs.length]);

  if (!mounted || !outcome) return <DeskPage><div className={s.lost} role="status">Loading wall…</div></DeskPage>;
  if (outcome.status !== "success" || stubs.length === 0) {
    const retryable = asked && outcome.status === "error";
    const empty = outcome.status === "success" && asked;
    return (
      <DeskPage>
        <div className={s.lost} role="status">
          <h1 className={c.title}>{empty ? "This wall is empty." : "We couldn't open this wall."}</h1>
          <p className={s.lede}>{empty ? "There are no stubs on this wall yet." : retryable ? "We couldn't load this wall. Please try again." : "The link may be cut short. Ask for the link again, or make a wall of your own."}</p>
          {retryable ? <PaperButton type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</PaperButton> : null}
          <StampLink href="/" onClick={() => flow("cta_select", { cta: "make_own", context: "public_wall" })}>
            Make your own wall
          </StampLink>
        </div>
      </DeskPage>
    );
  }

  return (
    <DeskPage>
      <div className={c.head}>
        <h1 className={c.title}>A TicketStub wall</h1>
        <p className={c.caption}>
          {stubs.length} {stubs.length === 1 ? "night" : "nights"}
          {cities > 0 ? ` · ${cities} ${cities === 1 ? "city" : "cities"}` : ""}
        </p>
      </div>
      <section className={s.board}>
        <Canvas
          label="A TicketStub wall. Drag the cork to move around, scroll to zoom. Plus and minus zoom, 0 fits, F is fullscreen."
          layoutKey={stubs.map((st) => st.id).join(",")}
          panOverStubs
        >
          {stubs.map((st, i) => (
            <div
              key={`${st.id}-${i}`}
              className={s.pinned}
              data-stub-area
              style={{ ["--x" as string]: `${st.wallX ?? 0}px`, ["--y" as string]: `${st.wallY ?? 0}px`, ["--angle" as string]: `${st.wallAngle ?? 0}deg`, ["--i" as string]: Math.min(i, 12) } as CSSProperties}
            >
              <Pin seed={`${st.id}-${i}`} />
              <Link
                href={memoryPath(st)}
                className={s.stubLink}
                onClick={() => flow("public_wall_select", { rank: i + 1 })}
                aria-label={`Open ${st.event.title}${st.event.dateISO ? `, ${formatDate(st.event.dateISO)}` : ""}`}>
                <StubView stub={st} size="sm" />
              </Link>
              <p className={s.label}>{st.event.title}</p>
            </div>
          ))}
        </Canvas>
      </section>
      <p className={s.note}>Only people with the link can see this.</p>
      <div className={s.cta}>
        <p className={s.ctaText}>Turn your ticket into a stub worth keeping.</p>
        <StampLink href="/" onClick={() => flow("cta_select", { cta: "make_own", context: "public_wall" })}>
          Make your own wall
        </StampLink>
      </div>
    </DeskPage>
  );
}
