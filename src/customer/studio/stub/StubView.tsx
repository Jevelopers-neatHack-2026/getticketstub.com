"use client";
import { factKey } from "../facts/identity";
// The stub. Three layers per face:
//   ART       currentVersion(stub).art (image, or procedural from seed). Never contains text.
//   LIVE TYPE title / subtitle / place+date / kept facts as a fact line / unsure facts as pulsing chips.
//   MATERIAL  paper + grain, edition edge (perforated stamp, admit-one corners, tear-off), foil + glare.
// Back (flipped): setlist / score / cast / programme by event.type, note, friends, "Memory page" QR, Ts stamp.
/* eslint-disable @next/next/no-img-element */
import { useEffect, useState, useCallback, useId, useMemo, useRef, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { includedExtraFacts } from "../facts/inclusion";
import { isFromOpenMeteo, planBackFacts } from "../facts/fit";
import { currentVersion, type ArtLayer, type Edition, type Fact, type Stub } from "../types";
import { EDITION_META, type EditionMeta } from "./editions";
import { loadFieldFonts } from "../facts/browser-fonts";
import { inspectStubTypography, resolveFieldTypography, type StubTypographyInspection } from "./fonts";
import { Foil, foilTextClass } from "./Foil";
import { proceduralArt } from "./proceduralArt";
import { hashSeed, rng } from "./rng";
import { useTilt } from "./useTilt";
import s from "./StubView.module.css";

export type StubElement = "title" | "subtitle" | "facts" | "art";

export interface StubViewProps {
  stub: Stub;
  flipped?: boolean;
  /** Export mode (src/customer/studio/download): one face, flat on the page, as printed. No tilt, flip, light, shadow or animation. */
  still?: "front" | "back";
  recordedFallbacks?: StubTypographyInspection["recordedFallbacks"];
  tilt?: boolean;
  size?: "sm" | "md" | "lg";
  selected?: string | null;
  onSelect?: (element: StubElement) => void;
  onChipTap?: (factId: string) => void;
  className?: string;
}

const WIDTHS = {
  portrait: { sm: 140, md: 260, lg: 360 },
  landscape: { sm: 230, md: 420, lg: 560 },
} as const;

const ASPECT: Record<Edition, string> = {
  researched: "2 / 3",
  risograph: "2 / 3",
  minimal: "2 / 3",
  letterpress: "1.9 / 1",
  classic: "2.4 / 1",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface DateParts {
  dd: string;
  mm: string;
  yyyy: string;
  yy: string;
  mon: string;
  dow: string;
  long: string; // 12 Oct 2024
}

function parseDate(iso?: string): DateParts | null {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  if (!m) return null;
  const [, y, mo, d] = m;
  const mi = Number(mo) - 1;
  if (mi < 0 || mi > 11) return null;
  const dow = DAYS[new Date(Date.UTC(Number(y), mi, Number(d))).getUTCDay()];
  return { dd: d, mm: mo, yyyy: y, yy: y.slice(2), mon: MONTHS[mi], dow, long: `${Number(d)} ${MONTHS[mi]} ${y}` };
}

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** The paper's noise as an inline SVG, for export mode only: the screen tiles it as a CSS data-URL background, which the PNG rasteriser cannot carry (its "#" cuts the URL). Same filter, same alpha. */
function GrainNoise() {
  const id = `g${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <svg width="100%" height="100%" aria-hidden="true" style={{ position: "absolute", inset: 0 }}>
      <filter id={id} x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" stitchTiles="stitch" />
        <feColorMatrix values="0 0 0 0 0.55 0 0 0 0 0.5 0 0 0 0 0.42 0 0 0 0.55 0" />
      </filter>
      <rect width="100%" height="100%" filter={`url(#${id})`} />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* shared render context                                               */

interface Ctx {
  stub: Stub;
  edition: Edition;
  meta: EditionMeta;
  date: DateParts | null;
  place: string;
  facts: Fact[];
  show: (key: string) => boolean;
  foilTitle: boolean;
  selected?: string | null;
  onSelect?: (el: StubElement) => void;
  onChipTap?: (factId: string) => void;
}

function Pick({ c, el, className, children }: { c: Ctx; el: StubElement; className?: string; children: ReactNode }) {
  const selected = c.selected === el;
  const typoAttr = el === "title" || el === "subtitle" ? { "data-typo-field": el, "data-clip-guard": el, dir: "auto" as const } : {};
  if (!c.onSelect) return <span className={cx(s.pick, className)} {...typoAttr}>{children}</span>;
  return (
    <button
      type="button"
      className={cx(s.pick, s.pickBtn, selected && s.selected, className)}
      aria-pressed={selected}
      {...typoAttr}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        c.onSelect?.(el);
      }}
    >
      {children}
    </button>
  );
}

function Title({ c, className, children }: { c: Ctx; className?: string; children?: ReactNode }) {
  return (
    <Pick c={c} el="title" className={cx(s.title, c.foilTitle && c.edition !== "risograph" && cx(foilTextClass, s.foilTitle), className)}>
      {children ?? c.stub.event.title}
    </Pick>
  );
}

function Subtitle({ c, className }: { c: Ctx; className?: string }) {
  const sub = c.stub.event.subtitle;
  if (!sub || !c.show("subtitle")) return null;
  return (
    <Pick c={c} el="subtitle" className={cx(s.subtitle, className)}>
      {sub}
    </Pick>
  );
}

/** "Admit · Jamie R." in the edition's own type and ink, last on the type block so it can't meet the title or the art. Only when the stub was issued to a named guest. */
function Admit({ c, className }: { c: Ctx; className?: string }) {
  const name = c.stub.personal.guestName;
  if (!name) return null;
  return (
    <span className={cx(s.admit, className)}>
      Admit<span aria-hidden="true"> · </span>
      <span className={s.admitName}>{name}</span>
    </span>
  );
}

function Chip({ c, f }: { c: Ctx; f: Fact }) {
  if (!c.onChipTap)
    return (
      <span className={s.chip} data-fact-id={factKey(f)}>
        {f.label}
        <span className={s.chipQ} aria-hidden="true">?</span>
      </span>
    );
  return (
    <button
      type="button"
      className={s.chip}
      data-fact-id={factKey(f)}
      aria-label={`Unsure: ${f.label}. Tap to check.`}
      onClick={(e) => {
        e.stopPropagation();
        c.onChipTap?.(factKey(f));
      }}
    >
      {f.label}
      <span className={s.chipQ} aria-hidden="true">?</span>
    </button>
  );
}

function WeatherCredit() {
  return <span className={s.weatherCredit} data-clip-guard="weather_credit">Weather data by Open-Meteo.com</span>;
}

function Facts({ c, className, sep = " · ", upper }: { c: Ctx; className?: string; sep?: string; upper?: boolean }) {
  if (!c.show("facts")) return null;
  if (!c.facts.length) return null;
  // Keep contiguous runs in source order; uncertainty changes presentation, not position.
  const runs: { sure: boolean; facts: Fact[] }[] = [];
  for (const fact of c.facts) {
    const sure = fact.confidence >= 0.8;
    const last = runs[runs.length - 1];
    if (last?.sure === sure) last.facts.push(fact);
    else runs.push({ sure, facts: [fact] });
  }
  return (
    <div className={cx(s.facts, className)} data-typo-field="facts" dir="auto">
      {runs.map((run) => run.sure ? (
        <Pick key={factKey(run.facts[0])} c={c} el="facts" className={s.factLine}>
          {run.facts.map((f, i) => <span key={factKey(f)} data-fact-id={factKey(f)}>{i > 0 ? sep : ""}{upper ? f.label.toUpperCase() : f.label}</span>)}
        </Pick>
      ) : (
        <span key={factKey(run.facts[0])} className={s.chips} data-independent-font="">
          {run.facts.map((f) => (
            <Chip key={factKey(f)} c={c} f={f} />
          ))}
        </span>
      ))}
      {c.facts.some(isFromOpenMeteo(c.stub)) && <WeatherCredit />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* art                                                                 */

function OwnAssetLayer({ c, layer }: { c: Ctx; layer: "background" | "overlay" }) {
  const placement = c.stub.personal.assetOverlay;
  if (!placement || placement.role !== layer) return null;
  const asset = c.stub.ownAssets?.find((a) => a.id === placement.assetId);
  if (!asset || asset.status !== "active" || !asset.src) return null;

  const objectFit = placement.crop.mode === "contain" ? "contain" : "cover";
  const objectPosition = `${placement.crop.x}% ${placement.crop.y}%`;
  const zoom = placement.crop.zoom / 100;

  if (layer === "background") {
    return (
      <div className={s.ownBg} data-own-asset={asset.id} data-own-role="background" aria-hidden="true">
        <img
          src={asset.src}
          alt=""
          className={s.ownBgImg}
          style={{
            objectFit,
            objectPosition,
            transform: `translate(${(placement.xPct - 50) * 0.4}%, ${(placement.yPct - 50) * 0.4}%) scale(${(placement.scalePct / 100) * zoom})`,
          }}
          draggable={false}
          decoding="sync"
        />
      </div>
    );
  }

  return (
    <div
      className={s.ownOverlay}
      data-own-asset={asset.id}
      data-own-role="overlay"
      style={{
        left: `${placement.xPct}%`,
        top: `${placement.yPct}%`,
        width: `${placement.scalePct}%`,
      }}
    >
      <img
        src={asset.src}
        alt={asset.name}
        className={s.ownOverlayImg}
        style={{
          objectFit,
          objectPosition,
          transform: zoom !== 1 ? `scale(${zoom})` : undefined,
        }}
        draggable={false}
        decoding="sync"
      />
    </div>
  );
}

function ArtLayers({ art, edition, overlay }: { art: ArtLayer; edition: Edition; overlay?: Stub["personal"]["assetOverlay"] }) {
  if (art.kind === "image" && art.src) {
    const match = overlay && overlay.role === "artwork" && (!art.assetId || art.assetId === overlay.assetId);
    const imgStyle: CSSProperties | undefined = match
      ? {
          objectFit: overlay.crop.mode === "contain" ? "contain" : "cover",
          objectPosition: `${overlay.crop.x}% ${overlay.crop.y}%`,
          transform: `scale(${overlay.crop.zoom / 100})`,
        }
      : undefined;
    const img = <img className={s.artImg} src={art.src} style={imgStyle} alt="" draggable={false} decoding="sync" />;
    if (edition === "risograph")
      return (
        <>
          <div className={cx(s.risoLayer, s.risoPink)}>{img}</div>
          <div className={cx(s.risoLayer, s.risoTeal)}>{img}</div>
        </>
      );
    return img;
  }
  const layers = proceduralArt(art.seed, edition);
  if (edition === "risograph")
    return (
      <>
        <div className={s.risoLayer} style={{ background: layers[0] }} />
        <div className={cx(s.risoLayer)} style={{ background: layers[1], transform: "translate(1.2%, 0.9%)" }} />
      </>
    );
  return <div className={s.artProc} style={{ background: layers[0] }} />;
}

function ArtBox({ c }: { c: Ctx }) {
  const art = currentVersion(c.stub)?.art;
  const unavailable = !art || art.unavailable === true;
  const selected = c.selected === "art";
  return (
    <div className={s.artBox}>
      <div className={s.artInner}>
        {!unavailable && <ArtLayers art={art} edition={c.edition} overlay={c.stub.personal.assetOverlay} />}
      </div>
      {unavailable && <div className={s.artStatus}>Art unavailable</div>}
      {c.onSelect && (
        <button
          type="button"
          className={cx(s.artButton, selected && s.selected)}
          aria-label="Artwork"
          aria-pressed={selected}
          onClick={(e) => {
            e.stopPropagation();
            c.onSelect?.("art");
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* fronts                                                              */

function metaLine(_c: Ctx, parts: (string | undefined | false)[], sep = " · ") {
  return parts.filter(Boolean).join(sep);
}

function ResearchedFront({ c }: { c: Ctx }) {
  const e = c.stub.event;
  const meta = metaLine(c, [c.show("venue") && e.venue, c.show("city") && e.city, c.show("date") && c.date?.long]);
  return (
    <>
      <ArtBox c={c} />
      <div className={s.type} data-safe-area="front">
        <Title c={c} />
        <Subtitle c={c} />
        {meta && <span className={s.meta} data-typo-field="meta" data-clip-guard="meta" dir="auto">{meta}</span>}
        <span className={s.rule} aria-hidden="true" />
        <Facts c={c} />
        <Admit c={c} />
      </div>
    </>
  );
}

function LetterpressFront({ c }: { c: Ctx }) {
  const e = c.stub.event;
  const meta = metaLine(c, [c.show("venue") && e.venue, c.show("city") && e.city]);
  return (
    <>
      <div className={s.lpFrame} aria-hidden="true" />
      <div className={s.lpAdmit} aria-hidden="true">
        Admit one
      </div>
      <span className={cx(s.lpCorner, s.lpCornerTL)} aria-hidden="true">
        No. {String(hashSeed(c.stub.id) % 100000).padStart(5, "0")}
      </span>
      {c.stub.personal.guestName ? (
        <span className={cx(s.lpCorner, s.lpCornerBR)}>
          <Admit c={c} className={s.lpAdmitName} />
        </span>
      ) : (
        <span className={cx(s.lpCorner, s.lpCornerBR)} aria-hidden="true">
          Admit one
        </span>
      )}
      <ArtBox c={c} />
      <div className={s.type} data-safe-area="front">
        {meta && <span className={s.meta} data-typo-field="meta" data-clip-guard="meta" dir="auto">{meta}</span>}
        <Title c={c} />
        <Subtitle c={c} />
        {e.seat && c.show("seat") && <span className={s.seat}>{e.seat}</span>}
        <Facts c={c} />
      </div>
      {c.date && c.show("date") && (
        <span className={s.lpStamp} aria-hidden="true">
          {c.date.dd} {c.date.mon} {c.date.yyyy}
        </span>
      )}
    </>
  );
}

function RisoFront({ c }: { c: Ctx }) {
  const e = c.stub.event;
  const meta = metaLine(c, [c.show("date") && c.date?.long, c.show("venue") && e.venue, c.show("city") && e.city]);
  return (
    <>
      <ArtBox c={c} />
      <div className={s.type} data-safe-area="front">
        <div className={s.risoBlock}>
          <Title c={c} />
        </div>
        <Subtitle c={c} />
        {meta && <span className={s.meta} data-typo-field="meta" data-clip-guard="meta" dir="auto">{meta}</span>}
        <Facts c={c} sep=" / " />
        <Admit c={c} />
      </div>
    </>
  );
}

function MinimalFront({ c }: { c: Ctx }) {
  const e = c.stub.event;
  const meta = metaLine(c, [c.show("venue") && e.venue, c.show("city") && e.city, c.show("seat") && e.seat]);
  const showDate = c.date && c.show("date");
  return (
    <>
      <span className={s.minNum} aria-hidden="true">
        {showDate ? `${c.date!.dd}.${c.date!.mm}` : "00.00"}
      </span>
      {showDate && (
        <span className={s.minYear} aria-hidden="true">
          {c.date!.dow} {c.date!.yyyy}
        </span>
      )}
      <ArtBox c={c} />
      <span className={s.minBlock} aria-hidden="true" />
      <div className={s.type} data-safe-area="front">
        <Title c={c} />
        <Subtitle c={c} />
        {meta && <span className={s.meta} data-typo-field="meta" data-clip-guard="meta" dir="auto">{meta}</span>}
        <Facts c={c} sep="  /  " />
        <Admit c={c} />
      </div>
    </>
  );
}

function ClassicFront({ c }: { c: Ctx }) {
  const e = c.stub.event;
  const no = String(hashSeed(c.stub.id) % 1000000).padStart(6, "0");
  const rows: [string, string][] = [];
  if (e.venue && c.show("venue")) rows.push(["Venue", [e.venue, c.show("city") && e.city].filter(Boolean).join(", ")]);
  else if (e.city && c.show("city")) rows.push(["City", e.city]);
  if (c.date && c.show("date")) rows.push(["Date", `${c.date.dow} ${c.date.long}`]);
  if (e.seat && c.show("seat")) rows.push(["Seat", e.seat]);
  return (
    <>
      <div className={s.type} data-safe-area="front">
        <div className={s.clHead} aria-hidden="true">
          <span>Admit one</span>
          <span>No {no}</span>
        </div>
        <Title c={c} className={c.foilTitle ? undefined : s.dotMatrix} />
        <Subtitle c={c} />
        {rows.length > 0 && (
          <dl className={s.clRows} data-typo-field="meta" dir="auto">
            {rows.map(([k, v]) => (
              <div key={k} style={{ display: "contents" }}>
                <dt>{k}</dt>
                <dd data-clip-guard="meta">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        <Facts c={c} sep=" * " upper />
        <Admit c={c} />
      </div>
      <span className={s.clPerf} aria-hidden="true" />
      <div className={s.clStub}>
        <ArtBox c={c} />
        {c.date && c.show("date") && (
          <span className={s.clStubDate}>
            {c.date.dd}.{c.date.mm}.{c.date.yy}
          </span>
        )}
        {e.seat && c.show("seat") && <span>{e.seat.split("·")[0]}</span>}
        <span className={s.clBarcode} aria-hidden="true" />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* back                                                                */

function QrPlaceholder({ seed }: { seed: string }) {
  const cells = useMemo(() => {
    const r = rng(hashSeed(seed + ":qr"));
    const N = 21;
    const out: [number, number][] = [];
    const inFinder = (x: number, y: number) => (x < 8 && y < 8) || (x > N - 9 && y < 8) || (x < 8 && y > N - 9);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (!inFinder(x, y) && r() > 0.52) out.push([x, y]);
    return out;
  }, [seed]);
  const finder = (x: number, y: number) => (
    <g key={`${x}-${y}`}>
      <rect x={x} y={y} width={7} height={7} fill="#17140F" />
      <rect x={x + 1} y={y + 1} width={5} height={5} fill="#fff" />
      <rect x={x + 2} y={y + 2} width={3} height={3} fill="#17140F" />
    </g>
  );
  return (
    <svg viewBox="0 0 21 21" shapeRendering="crispEdges" aria-hidden="true">
      {cells.map(([x, y]) => (
        <rect key={`${x}.${y}`} x={x} y={y} width={1} height={1} fill="#17140F" />
      ))}
      {finder(0, 0)}
      {finder(14, 0)}
      {finder(0, 14)}
    </svg>
  );
}

function BackList({ c }: { c: Ctx }) {
  const e = c.stub.event;
  const backPlan = planBackFacts(c.stub);
  const cap = backPlan.capacity;
  const excludedAttr = backPlan.excluded.length ? backPlan.excluded.map((x) => `${x.id}:${x.reason}`).join(",") : undefined;
  const listAttrs = {
    "data-back-list": "",
    "data-back-capacity": cap,
    ...(backPlan.occupiedBy ? { "data-back-occupied": backPlan.occupiedBy } : {}),
    ...(excludedAttr ? { "data-excluded-facts": excludedAttr } : {}),
  };
  if (e.type === "concert" && e.setlist?.length) {
    return (
      <ol className={s.backList} {...listAttrs}>
        {e.setlist.slice(0, cap).map((song, i) => (
          <li key={i} className={song.starred ? s.starred : undefined} data-clip-guard="back_item">
            <span className={s.backIdx}>{String(i + 1).padStart(2, "0")}</span>
            <span>{song.title}</span>
            {song.starred && (
              <span className={s.star} aria-label="starred">
                ★
              </span>
            )}
          </li>
        ))}
      </ol>
    );
  }
  if (e.type === "game" && e.score) {
    const sc = e.score;
    return (
      <div className={s.backList} {...listAttrs}>
        <div className={s.score}>
          <span className={s.scoreNum}>
            {sc.homeScore}–{sc.awayScore}
          </span>
          <span>Full time</span>
        </div>
        <ul className={s.backList}>
          {sc.moments.slice(0, cap - 2).map((m, i) => (
            <li key={i} className={m.starred ? s.starred : undefined} data-clip-guard="back_item">
              <span className={s.backIdx}>{m.minute}</span>
              <span>{m.text}</span>
              {m.starred && (
                <span className={s.star} aria-label="starred">
                  ★
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (e.type === "show" && e.cast?.length) {
    return (
      <ul className={s.backList} {...listAttrs}>
        {e.cast.slice(0, cap).map((p, i) => (
          <li key={i} className={p.starred ? s.starred : undefined} data-clip-guard="back_item">
            <span>{p.name}</span>
            {p.starred && (
              <span className={s.star} aria-label="starred">
                ★
              </span>
            )}
          </li>
        ))}
      </ul>
    );
  }
  if (e.programme?.length) {
    const overflow = e.programme.length > cap ? e.programme.length - cap : undefined;
    return (
      <ul className={s.backList} {...listAttrs} data-programme-overflow={overflow}>
        {e.programme.slice(0, cap).map((p, i) => (
          <li key={i} data-clip-guard="back_item">
            <span className={s.backIdx}>·</span>
            <span>{p}</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className={s.backList} {...listAttrs}>
      {backPlan.listed.map((f) => (
        <li key={factKey(f)} data-fact-row="">
          <span className={s.backIdx}>·</span>
          <span data-fact-id={factKey(f)}>{f.label}</span>
        </li>
      ))}
      {backPlan.credited && (
        <li>
          <WeatherCredit />
        </li>
      )}
    </ul>
  );
}

const KICKER: Record<string, string> = { concert: "Setlist", game: "Final score", show: "Cast", generic: "Programme" };

function Back({ c }: { c: Ctx }) {
  const e = c.stub.event;
  const { note, friends } = c.stub.personal;
  return (
    <div className={s.backBody}>
      <div className={s.backHead}>
        <span className={s.backKicker}>{KICKER[e.type] ?? "Programme"}</span>
        <span className={s.backTitle}>{e.title}</span>
        <Admit c={c} className={s.backAdmit} />
      </div>
      <BackList c={c} />
      {(note || friends.length > 0) && (
        <div style={{ display: "flex", flexDirection: "column", gap: "calc(1.6 * var(--u))", minWidth: 0 }}>
          {note && <p className={s.note} data-clip-guard="note">&ldquo;{note}&rdquo;</p>}
          {friends.length > 0 && (
            <div className={s.friends} aria-label={`With ${friends.map((f) => f.name).join(", ")}`}>
              {friends.slice(0, 6).map((f, i) => (
                <span
                  key={i}
                  className={cx(s.friend, f.claimed ? s.friendClaimed : s.friendOpen)}
                  title={f.name + (f.claimed ? "" : " (not claimed yet)")}
                  aria-hidden="true"
                >
                  {initials(f.name)}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      <div className={s.backFoot}>
        <div className={s.qrWrap}>
          <div className={s.qr}>
            <QrPlaceholder seed={c.stub.id} />
          </div>
          <span className={s.qrLabel}>
            Memory page
            <span className={s.qrSub}>Scan to relive it</span>
          </span>
        </div>
        <img className={s.tsStamp} src="/brand/ts-stamp-mono-ink.svg" alt="TicketStub" draggable={false} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

const FRONTS: Record<Edition, (p: { c: Ctx }) => ReactNode> = {
  researched: ResearchedFront,
  letterpress: LetterpressFront,
  risograph: RisoFront,
  minimal: MinimalFront,
  classic: ClassicFront,
};

export function StubView({ stub, flipped = false, still, recordedFallbacks, tilt = false, size = "md", selected = null, onSelect, onChipTap, className }: StubViewProps) {
  const frontRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ stub: Stub; fallbacks: StubTypographyInspection["recordedFallbacks"] } | null>(null);
  useEffect(() => {
    const front = frontRef.current;
    if (still || recordedFallbacks || !front || !stub.personal.typography) return;
    let live = true;
    void loadFieldFonts(stub, front).then((fieldFontStates) => {
      if (live) setPreview({ stub, fallbacks: inspectStubTypography(stub, { fieldFontStates }).recordedFallbacks });
    });
    return () => { live = false; };
  }, [stub, still, recordedFallbacks]);

  const tiltRef = useRef<HTMLDivElement | null>(null);
  const { requestGyro } = useTilt(tiltRef, tilt);
  const version = currentVersion(stub);
  const edition: Edition = version?.edition ?? "researched";
  const meta = EDITION_META[edition];
  const e = stub.event;

  const c: Ctx = useMemo(() => {
    const hidden = new Set(stub.personal.hiddenFields);
    const show = (k: string) => !hidden.has(k);
    const facts = includedExtraFacts(stub);
    return {
      stub,
      edition,
      meta,
      date: parseDate(e.dateISO),
      place: [e.venue, e.city].filter(Boolean).join(", "),
      facts,
      show,
      foilTitle: stub.personal.foilTitle,
      selected,
      onSelect,
      onChipTap,
    };
  }, [stub, e, edition, meta, selected, onSelect, onChipTap]);

  const onClick = useCallback(() => {
    if (!tilt) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) void requestGyro();
  }, [tilt, requestGyro]);

  const Front = FRONTS[edition];
  const activeBack = still ? still === "back" : flipped;
  const titleTypo = resolveFieldTypography(stub, "title");
  const subtitleTypo = resolveFieldTypography(stub, "subtitle");
  const metaTypo = resolveFieldTypography(stub, "meta");
  const factsTypo = resolveFieldTypography(stub, "facts");
  const titleFont = titleTypo.cssStack ?? meta.fontPairs[stub.personal.titleFont] ?? meta.fontPairs[0];
  const stubSize = stub.personal.stubSize;
  const orientation = stubSize?.orientation ?? meta.orientation;
  const aspect = stubSize ? `${stubSize.widthIn} / ${stubSize.heightIn}` : ASPECT[edition];
  const vars = {
    "--w": `${WIDTHS[orientation][size]}px`,
    "--aspect": aspect,
    "--paper": meta.paper,
    "--ink": meta.ink,
    "--accent": meta.accent,
    "--body": meta.bodyFont,
    "--title-font": titleFont,
    ...(titleTypo.sizeCqw ? { "--title-size": titleTypo.sizeCqw } : {}),
    ...(subtitleTypo.cssStack ? { "--subtitle-font": subtitleTypo.cssStack } : {}),
    ...(subtitleTypo.sizeCqw ? { "--subtitle-size": subtitleTypo.sizeCqw } : {}),
    ...(metaTypo.cssStack ? { "--meta-font": metaTypo.cssStack } : {}),
    ...(metaTypo.sizeCqw ? { "--meta-size": metaTypo.sizeCqw } : {}),
    ...(factsTypo.cssStack ? { "--facts-font": factsTypo.cssStack } : {}),
    ...(factsTypo.sizeCqw ? { "--facts-size": factsTypo.sizeCqw } : {}),
    "--title-color": stub.personal.titleColor || meta.titleColor,
  } as CSSProperties;
  const fallbacks = recordedFallbacks ?? (!still && preview?.stub === stub ? preview.fallbacks : undefined);
  for (const { field, fallbackId } of fallbacks ?? []) {
    const { fallbackFont } = resolveFieldTypography(stub, field);
    if (fallbackFont?.id === fallbackId) {
      Object.assign(vars, { [`--${field}-font`]: fallbackFont.cssStack });
    }
  }

  // The name is short (what it is); the description carries the rest (when, where, which facts, how it is finished).
  const label = `${e.title}, ${meta.label} edition stub${activeBack ? ", back" : ""}`;
  const shownFacts = c.show("facts") ? c.facts : [];
  const unsureCount = shownFacts.filter((f) => !(f.confidence >= 0.8)).length;
  const description = [
    c.show("subtitle") && e.subtitle,
    c.show("venue") && e.venue,
    c.show("city") && e.city,
    c.show("date") && c.date?.long,
    stub.personal.guestName ? `Admits ${stub.personal.guestName}` : undefined,
    shownFacts.length ? `Facts on the stub: ${shownFacts.map((f) => f.label).join(", ")}` : undefined,
    unsureCount ? `${unsureCount} unsure ${unsureCount === 1 ? "fact" : "facts"} to check` : undefined,
    `${stub.finish} finish`,
    activeBack ? "Showing the back" : "Showing the front",
  ]
    .filter(Boolean)
    .join(". ");
  const descId = useId();
  const backPlan = useMemo(() => planBackFacts(stub), [stub]);

  return (
    <figure
      className={cx(s.stub, s[edition], s[orientation], flipped && !still && s.flipped, still && s.still, still === "back" && s.stillBack, className)}
      style={vars}
      aria-label={label}
      aria-describedby={descId}
      data-edition={edition}
      data-size={size}
      data-orientation={orientation}
      data-back-occupied={backPlan.occupiedBy ?? undefined}
      data-back-excluded-count={backPlan.excluded.length || undefined}
      data-template={stubSize?.templateId}
      data-perforation={stubSize?.perforation && stubSize.perforation !== "none" ? stubSize.perforation : undefined}
      data-guest={stub.personal.guestName ? "" : undefined}
      data-typo-title-size={titleTypo.sizeCqw ? "" : undefined}
      data-typo-subtitle-font={subtitleTypo.cssStack ? "" : undefined}
      data-typo-subtitle-size={subtitleTypo.sizeCqw ? "" : undefined}
      data-typo-meta-font={metaTypo.cssStack ? "" : undefined}
      data-typo-meta-size={metaTypo.sizeCqw ? "" : undefined}
      data-typo-facts-font={factsTypo.cssStack ? "" : undefined}
      data-typo-facts-size={factsTypo.sizeCqw ? "" : undefined}
      onClick={onClick}
    >
      <span id={descId} hidden>
        {description}
      </span>
      <div ref={tiltRef} className={s.tilt}>
        <div className={s.flipper}>
          <div ref={frontRef} className={cx(s.face, s.front)} aria-hidden={activeBack || undefined}>
            <div className={s.paper} />
            <OwnAssetLayer c={c} layer="background" />
            <Front c={c} />
            <OwnAssetLayer c={c} layer="overlay" />
            <div className={s.grain} aria-hidden="true">
              {still && <GrainNoise />}
            </div>
            <Foil finish={stub.finish} seed={stub.id} />
          </div>
          <div className={cx(s.face, s.back)} aria-hidden={!activeBack || undefined}>
            <div className={s.paper} />
            <Back c={c} />
            <div className={s.grain} aria-hidden="true">
              {still && <GrainNoise />}
            </div>
            <Foil finish="matte" seed={stub.id + ":back"} />
          </div>
        </div>
      </div>
    </figure>
  );
}
