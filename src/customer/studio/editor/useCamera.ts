"use client";
// The cutting mat's camera. One state, {x, y, s}, is the whole truth: it drives the transform on the
// world layer (the stub), the grid on the mat and both inch rulers. It lives in a ref and is painted
// from requestAnimationFrame, so zooming and panning never re-render React.
//
//   screen = camera.xy + world * camera.s      (world = px at "fit", measured from the area's top left)
//
// Inputs: wheel and pinch zoom around the pointer; two-finger trackpad scroll, middle-drag, space +
// drag, empty-mat drag and touch drag pan; + - 0 and arrows from the keyboard; double-click fits.
//
// Sharp zoom: the stub is live type in container units, not a bitmap. While the camera moves, the world
// layer is promoted (will-change) so the gesture is cheap and the raster is allowed to go soft; 150 ms
// after the last input the promotion is dropped (data-moving) and the browser re-rasters the stub at its
// zoomed pixel size, so type, perforations, foil and art are crisp up to 400%. Nothing is re-laid out,
// so the grid, the rulers and the hit-testing never move.
//
// Also here: the minimap (an overview card while away from fit), the measure readout (inches under the
// cursor, on both rulers) and framing a rectangle ("zoom to selection"). The camera is never persisted:
// every visit starts at fit.
import { useCallback, useEffect, useRef, type RefObject } from "react";

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;
const KEY_STEP = 1.25;
const PAN_STEP = 64;
const KEEP_PX = 64; // how much of the stub must stay on the mat
const EASE_MS = 70; // time constant of the eased zoom
const MIN_LABEL_PX = 100;
const SETTLE_MS = 150; // after the last input the stub is re-rastered at its zoomed size
const MINI_PX = 132; // the long side of the minimap // the closest two ruler numbers may sit
/** Ruler steps in inches. Each also sets the grid: major lines every step, fine lines every quarter (fifth from 5 up). */
const STEPS = [0.25, 0.5, 1, 2, 5, 10];

interface Cam {
  x: number;
  y: number;
  s: number;
}
interface Anchor {
  px: number;
  py: number;
  wx: number;
  wy: number;
}
interface Metrics {
  ox: number;
  oy: number;
  fw: number;
  fh: number;
  inch: number;
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const isAway = (c: Cam) => Math.abs(c.s - 1) > 0.001 || Math.abs(c.x) > 0.5 || Math.abs(c.y) > 0.5;

/* ---- Wheel classification -------------------------------------------------------------------
   A browser gives no flag that says "mouse" or "trackpad", so we infer it, most certain evidence
   first, and latch the answer for the burst (reset after 300 ms of quiet):
   1. ctrlKey                     -> pinch (trackpads send pinch as ctrl+wheel). Zoom, proportional.
   2. deltaMode line or page      -> mouse wheel (Firefox, some Linux setups). Zoom.
   3. wheelDeltaY a multiple of 120 that is not -3 x deltaY -> notched mouse wheel. Zoom.
   4. Fractional deltas, or deltaX without shift -> trackpad (a mouse never does either). Pan.
   5. |deltaY| a whole multiple of 100, arriving after a pause -> notched mouse wheel. Zoom.
   6. Anything else keeps the latched device; the first event of a burst falls back to the
      platform default: pan on macOS (small whole deltas are almost always a trackpad there), zoom
      everywhere else. So a mouse wheel zooms unless the device has already proved it is a trackpad. */
type Device = "wheel" | "pad";

export interface CameraApi {
  /** Animate back to fit. */
  fit: () => void;
  /** Zoom about the middle of the mat, by a factor. */
  zoomBy: (factor: number) => void;
  /** Frame a rectangle (screen px, e.g. a field's bounding box) in the middle of the mat, eased. */
  frame: (r: DOMRect) => void;
  /** The camera right now: scale, and whether it has left fit. */
  read: () => { s: number; away: boolean };
  /** True while a drag-pan is running, so other pointer gestures on the mat stand down. */
  panning: RefObject<boolean>;
}

interface Opts {
  enabled: boolean;
  matRef: RefObject<HTMLElement | null>;
  areaRef: RefObject<HTMLElement | null>;
  /** Changes whenever the stub's size on the mat may have changed (style, stock). */
  layoutKey: string;
  /** The stub's printed width in inches for an edition. */
  inchesWide: (edition: string) => number;
  numClass: string;
  /** Cancel the swipe and return its pointer ID only if it was dragging. */
  onCancelGesture: (pointerId?: number) => number | undefined;
}

export function useCamera({ enabled, matRef, areaRef, layoutKey, inchesWide, numClass, onCancelGesture }: Opts): CameraApi {
  const cam = useRef<Cam>({ x: 0, y: 0, s: 1 });
  const tgt = useRef<Cam>({ x: 0, y: 0, s: 1 });
  const anchor = useRef<Anchor | null>(null);
  const met = useRef<Metrics>({ ox: 0, oy: 0, fw: 0, fh: 0, inch: 180 });
  const raf = useRef(0);
  const last = useRef(0);
  const idle = useRef(0);
  const panning = useRef(false);
  // Keep resize history when the caller supplies a new callback on a panel render.
  const widthRef = useRef(inchesWide);
  useEffect(() => {
    widthRef.current = inchesWide;
  });
  const cancelRef = useRef(onCancelGesture);
  useEffect(() => {
    cancelRef.current = onCancelGesture;
  });
  const els = useRef<{
    world: HTMLElement | null; body: HTMLElement | null; top: HTMLElement | null; left: HTMLElement | null; bandT: HTMLElement | null; bandL: HTMLElement | null; pct: HTMLElement | null; fitBtn: HTMLElement | null;
    mini: HTMLElement | null; miniStub: HTMLElement | null; miniView: HTMLElement | null; hx: HTMLElement | null; hy: HTMLElement | null; read: HTMLElement | null;
  }>({
    world: null, body: null, top: null, left: null, bandT: null, bandL: null, pct: null, fitBtn: null,
    mini: null, miniStub: null, miniView: null, hx: null, hy: null, read: null,
  });
  const mini = useRef({ rx: 0, ry: 0, k: 1 });
  const ptr = useRef({ x: 0, y: 0, on: false });
  const mraf = useRef(0);

  /* ---------- the measure tool: inches under the cursor, from the stub's top left ---------- */
  const paintMeasure = useCallback(() => {
    const e = els.current;
    const area = areaRef.current;
    if (!e.read || !area) return;
    const p = ptr.current;
    const on = p.on ? "true" : "false";
    if (e.read.dataset.on !== on) {
      e.read.dataset.on = on;
      if (e.hx) e.hx.dataset.on = on;
      if (e.hy) e.hy.dataset.on = on;
    }
    if (!p.on) return;
    const m = met.current;
    const c = cam.current;
    const inch = (v: number) => {
      const t = (Math.round(v * 100) / 100).toFixed(2);
      return t.startsWith("-") ? `−${t.slice(1)}` : t;
    };
    const text = `${inch(((p.x - c.x) / c.s - m.ox) / m.inch)} × ${inch(((p.y - c.y) / c.s - m.oy) / m.inch)} in`;
    if (e.read.textContent !== text) e.read.textContent = text;
    const w = e.read.offsetWidth;
    const h = e.read.offsetHeight;
    const tx = p.x + 14 + w > area.clientWidth - 4 ? p.x - 14 - w : p.x + 14;
    const ty = p.y + 20 + h > area.clientHeight - 4 ? p.y - 18 - h : p.y + 20;
    e.read.style.transform = `translate(${tx}px, ${ty}px)`;
    if (e.hx) e.hx.style.transform = `translateX(${p.x}px)`;
    if (e.hy) e.hy.style.transform = `translateY(${p.y}px)`;
  }, [areaRef]);

  /* ---------- painting ---------- */
  const paint = useCallback(() => {
    const e = els.current;
    const area = areaRef.current;
    if (!e.world || !e.body || !area) return;
    const { x, y, s } = cam.current;
    const m = met.current;
    e.world.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    e.world.style.setProperty("--inv", String(1 / s)); // hairlines drawn on the stub keep their weight

    const P = m.inch * s;
    const step = STEPS.find((st) => st * P >= MIN_LABEL_PX) ?? STEPS[STEPS.length - 1];
    const gx = step * P;
    const gf = gx / (step >= 5 ? 5 : 4);
    const sub = gx / (step >= 5 ? 10 : 8);
    const sx = x + m.ox * s;
    const sy = y + m.oy * s;

    e.body.style.backgroundSize = `${gx}px 100%, 100% ${gx}px, ${gf}px 100%, 100% ${gf}px`;
    e.body.style.backgroundPosition = `${sx}px 0, 0 ${sy}px, ${sx}px 0, 0 ${sy}px`;
    if (e.top) {
      e.top.style.backgroundSize = `${gx}px 12px, ${gx / 2}px 8px, ${sub}px 4px`;
      e.top.style.backgroundPosition = `${sx}px 100%, ${sx}px 100%, ${sx}px 100%`;
    }
    if (e.left) {
      e.left.style.backgroundSize = `12px ${gx}px, 8px ${gx / 2}px, 4px ${sub}px`;
      e.left.style.backgroundPosition = `100% ${sy}px, 100% ${sy}px, 100% ${sy}px`;
    }
    if (e.bandT) {
      e.bandT.style.left = `${sx}px`;
      e.bandT.style.width = `${m.fw * s}px`;
    }
    if (e.bandL) {
      e.bandL.style.top = `${sy}px`;
      e.bandL.style.height = `${m.fh * s}px`;
    }

    const fmt = (i: number, zero: string) => {
      if (i === 0) return zero;
      const v = Math.round(i * step * 1000) / 1000;
      return (v < 0 ? "−" : "") + String(Math.abs(v));
    };
    const labels = (host: HTMLElement | null, origin: number, length: number, axis: "x" | "y") => {
      if (!host) return;
      const lo = Math.floor(-origin / gx);
      const hi = Math.ceil((length - origin) / gx);
      const count = Math.max(0, hi - lo + 1);
      const keep = host.querySelectorAll(":scope > [data-n]");
      for (let k = keep.length; k < count; k++) {
        const el = document.createElement("span");
        el.className = numClass;
        el.dataset.n = "";
        host.appendChild(el);
      }
      const nodes = host.querySelectorAll<HTMLElement>(":scope > [data-n]");
      nodes.forEach((el, k) => {
        if (k >= count) {
          el.remove();
          return;
        }
        const i = lo + k;
        const text = fmt(i, axis === "x" ? "0 in" : "0");
        if (el.textContent !== text) el.textContent = text;
        const p = origin + i * gx;
        el.style.transform = axis === "x" ? `translateX(${p}px)` : `translateY(${p}px)`;
      });
    };
    labels(e.top, sx, e.body.clientWidth, "x");
    labels(e.left, sy, e.body.clientHeight, "y");

    const pct = Math.round(s * 100);
    if (e.pct && e.pct.textContent !== `${pct}%`) e.pct.textContent = `${pct}%`;
    const away = isAway(cam.current);
    if (e.fitBtn) e.fitBtn.dataset.fit = away ? "false" : "true";

    if (e.mini) {
      // the overview covers the stub and a margin round it; the viewport rectangle is the mat's window onto it
      const pad = Math.max(m.fw, m.fh) * 0.6;
      const rx = m.ox - pad;
      const ry = m.oy - pad;
      const rw = m.fw + pad * 2;
      const rh = m.fh + pad * 2;
      const k = rw > 0 && rh > 0 ? MINI_PX / Math.max(rw, rh) : 1;
      mini.current = { rx, ry, k };
      e.mini.dataset.on = away ? "true" : "false";
      e.mini.style.width = `${rw * k}px`;
      e.mini.style.height = `${rh * k}px`;
      if (e.miniStub) {
        e.miniStub.style.transform = `translate(${(m.ox - rx) * k}px, ${(m.oy - ry) * k}px)`;
        e.miniStub.style.width = `${m.fw * k}px`;
        e.miniStub.style.height = `${m.fh * k}px`;
      }
      if (e.miniView) {
        e.miniView.style.transform = `translate(${(-x / s - rx) * k}px, ${(-y / s - ry) * k}px)`;
        e.miniView.style.width = `${(area.clientWidth / s) * k}px`;
        e.miniView.style.height = `${(area.clientHeight / s) * k}px`;
      }
    }
    paintMeasure();
    window.dispatchEvent(new Event("ts-camera"));
  }, [areaRef, numClass, paintMeasure]);

  /* ---------- the loop ---------- */
  const flagMoving = useCallback(() => {
    const w = els.current.world;
    if (!w) return;
    // will-change keeps a drag cheap, but is dropped at rest so the stub is re-sharpened at its new size
    w.dataset.moving = "true";
    window.clearTimeout(idle.current);
    idle.current = window.setTimeout(() => delete w.dataset.moving, SETTLE_MS);
  }, []);

  const loop = useRef<(now: number) => void>(() => {});
  const frame = useCallback(
    (now: number) => {
      raf.current = 0;
      const dt = Math.min(48, now - (last.current || now - 16));
      last.current = now;
      const c = cam.current;
      const t = tgt.current;
      let more = false;
      if (anchor.current) {
        const a = anchor.current;
        const ds = Math.log(t.s / c.s);
        if (Math.abs(ds) < 0.0006) {
          c.s = t.s;
        } else {
          c.s = c.s * Math.exp(ds * (1 - Math.exp(-dt / EASE_MS)));
          more = true;
        }
        c.x = a.px - a.wx * c.s;
        c.y = a.py - a.wy * c.s;
        if (!more) {
          t.x = c.x;
          t.y = c.y;
          anchor.current = null;
        }
      } else if (c.x !== t.x || c.y !== t.y || c.s !== t.s) {
        const k = 1 - Math.exp(-dt / EASE_MS);
        const near = Math.abs(t.x - c.x) < 0.3 && Math.abs(t.y - c.y) < 0.3 && Math.abs(Math.log(t.s / c.s)) < 0.0006;
        if (near) {
          c.x = t.x;
          c.y = t.y;
          c.s = t.s;
        } else {
          c.x += (t.x - c.x) * k;
          c.y += (t.y - c.y) * k;
          c.s *= Math.exp(Math.log(t.s / c.s) * k);
          more = true;
        }
      }
      paint();
      flagMoving();
      if (more) raf.current = requestAnimationFrame((n) => loop.current(n));
    },
    [paint, flagMoving],
  );
  useEffect(() => {
    loop.current = frame;
  });
  const kick = useCallback(() => {
    if (!raf.current) raf.current = requestAnimationFrame((n) => loop.current(n));
  }, []);

  /** Set the camera now (drags, reduced motion). */
  const jump = useCallback(
    (next: Cam) => {
      anchor.current = null;
      cam.current = { ...next };
      tgt.current = { ...next };
      kick();
    },
    [kick],
  );

  /** Keep part of the stub on the mat. */
  const bound = useCallback(
    (c: Cam): Cam => {
      const area = areaRef.current;
      if (!area) return c;
      const m = met.current;
      const aw = area.clientWidth;
      const ah = area.clientHeight;
      const keepX = Math.min(KEEP_PX, m.fw * c.s * 0.5);
      const keepY = Math.min(KEEP_PX, m.fh * c.s * 0.5);
      const loX = keepX - m.ox * c.s - m.fw * c.s;
      const hiX = aw - keepX - m.ox * c.s;
      const loY = keepY - m.oy * c.s - m.fh * c.s;
      const hiY = ah - keepY - m.oy * c.s;
      return { s: c.s, x: loX > hiX ? c.x : clamp(c.x, loX, hiX), y: loY > hiY ? c.y : clamp(c.y, loY, hiY) };
    },
    [areaRef],
  );

  /** Eased move to a target (keys, buttons, fit). */
  const glide = useCallback(
    (next: Cam) => {
      if (reduced()) {
        jump(next);
        return;
      }
      anchor.current = null;
      tgt.current = { ...next };
      kick();
    },
    [jump, kick],
  );

  /** Zoom about a point on the area (px from its top left). Wheel steps stack up on the target scale. */
  const zoomAt = useCallback(
    (px: number, py: number, factor: number, instant = false) => {
      const c = cam.current;
      const from = anchor.current ? tgt.current.s : c.s;
      const s = clamp(from * factor, MIN_SCALE, MAX_SCALE);
      if (instant || reduced()) {
        const real = clamp(c.s * factor, MIN_SCALE, MAX_SCALE);
        const wx = (px - c.x) / c.s;
        const wy = (py - c.y) / c.s;
        jump({ s: real, x: px - wx * real, y: py - wy * real });
        return;
      }
      anchor.current = { px, py, wx: (px - c.x) / c.s, wy: (py - c.y) / c.s };
      tgt.current = { ...tgt.current, s };
      kick();
    },
    [jump, kick],
  );

  const centre = useCallback((): [number, number] => {
    const a = areaRef.current;
    return a ? [a.clientWidth / 2, a.clientHeight / 2] : [0, 0];
  }, [areaRef]);

  const fit = useCallback(() => glide({ x: 0, y: 0, s: 1 }), [glide]);
  const frameRect = useCallback(
    (r: DOMRect) => {
      const area = areaRef.current;
      if (!area) return;
      const ar = area.getBoundingClientRect();
      const c = cam.current;
      const ww = r.width / c.s;
      const wh = r.height / c.s;
      if (ww < 1 || wh < 1) return;
      const wx = (r.left - ar.left - c.x) / c.s + ww / 2;
      const wy = (r.top - ar.top - c.y) / c.s + wh / 2;
      // fill about 70% of the mat, never zooming out
      const s = clamp(Math.min((area.clientWidth * 0.7) / ww, (area.clientHeight * 0.7) / wh), 1, MAX_SCALE);
      glide({ s, x: area.clientWidth / 2 - wx * s, y: area.clientHeight / 2 - wy * s });
    },
    [areaRef, glide],
  );
  const read = useCallback(() => ({ s: cam.current.s, away: isAway(cam.current) }), []);
  const zoomBy = useCallback(
    (f: number) => {
      const [px, py] = centre();
      zoomAt(px, py, f);
    },
    [centre, zoomAt],
  );

  /* ---------- measuring: the stub's real size on the mat, so the grid is in true inches ---------- */
  useEffect(() => {
    if (!enabled) return;
    const mat = matRef.current;
    const body = mat?.querySelector<HTMLElement>("[data-cam-body]") ?? null;
    if (!mat || !body) return;
    els.current = {
      world: mat.querySelector("[data-cam-world]"),
      body,
      top: mat.querySelector("[data-cam-top]"),
      left: mat.querySelector("[data-cam-left]"),
      bandT: mat.querySelector("[data-cam-band-t]"),
      bandL: mat.querySelector("[data-cam-band-l]"),
      pct: document.querySelector("[data-cam-pct]"),
      fitBtn: document.querySelector("[data-cam-fit]"),
      mini: mat.querySelector("[data-cam-mini]"),
      miniStub: mat.querySelector("[data-cam-mini-stub]"),
      miniView: mat.querySelector("[data-cam-mini-view]"),
      hx: mat.querySelector("[data-cam-hx]"),
      hy: mat.querySelector("[data-cam-hy]"),
      read: mat.querySelector("[data-cam-read]"),
    };
    let r = 0;
    const until = performance.now() + 1000;
    const measure = () => {
      const fig = body.querySelector<HTMLElement>("[data-card] figure[data-edition]");
      if (!fig) return;
      const { x, y, s } = cam.current;
      const fr = fig.getBoundingClientRect();
      // A hidden or not-yet-laid-out edition can briefly report zero width. Keep the last
      // usable calibration until the figure has real bounds; zero would collapse the ruler scale.
      if (!(fr.width > 0) || !Number.isFinite(fr.width)) return;
      const br = body.getBoundingClientRect();
      const next = {
        inch: fr.width / s / (widthRef.current(fig.dataset.edition ?? "") || 2),
        ox: (fr.left - br.left - x) / s,
        oy: (fr.top - br.top - y) / s,
        fw: fr.width / s,
        fh: fr.height / s,
      };
      const p = met.current;
      // Keep positional noise from triggering paints, but never hide a real inch-scale change:
      // even a small custom-width change must recalibrate the grid and cursor readout.
      if (Math.abs(p.ox - next.ox) < 0.5 && Math.abs(p.oy - next.oy) < 0.5 &&
          Math.abs(p.fw - next.fw) < 0.5 && Math.abs(p.fh - next.fh) < 0.5 && p.inch === next.inch) return;
      met.current = next;
      paint();
    };
    const tick = () => {
      measure();
      if (performance.now() < until) r = requestAnimationFrame(tick);
    };
    r = requestAnimationFrame(tick);
    // When the mat changes size (a side panel folds), a camera that has left fit keeps the stub where it is;
    // at fit the stub simply stays centred, so the grid follows it frame by frame.
    let aw0 = 0;
    let ah0 = 0;
    const ro = new ResizeObserver(() => {
      const area = areaRef.current;
      if (area) {
        const aw = area.clientWidth;
        const ah = area.clientHeight;
        if (aw0 && isAway(cam.current) && (aw !== aw0 || ah !== ah0)) {
          const k = cam.current.s;
          for (const c of [cam.current, tgt.current]) {
            c.x -= ((aw - aw0) / 2) * k;
            c.y -= ((ah - ah0) / 2) * k;
          }
        }
        aw0 = aw;
        ah0 = ah;
      }
      measure();
      paint();
    });
    ro.observe(body);
    return () => {
      cancelAnimationFrame(r);
      ro.disconnect();
    };
  }, [enabled, matRef, areaRef, layoutKey, paint]);

  // Stop the loop on unmount.
  useEffect(() => {
    return () => {
      cancelAnimationFrame(raf.current);
      cancelAnimationFrame(mraf.current);
      raf.current = 0;
      window.clearTimeout(idle.current);
    };
  }, []);

  /* ---------- input ---------- */
  useEffect(() => {
    if (!enabled) return;
    const area = areaRef.current;
    if (!area) return;
    const rectOf = () => area.getBoundingClientRect();
    const onStub = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("[data-stub-area]");
    const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']");

    // wheel
    const dev = { kind: (isMac() ? "pad" : "wheel") as Device, at: 0 };
    const onWheel = (e: WheelEvent) => {
      const dock = (e.target as Element | null)?.closest?.<HTMLElement>("[data-dock]");
      const toolbar = dock?.firstElementChild;
      if (toolbar && (toolbar.scrollWidth > toolbar.clientWidth || toolbar.scrollHeight > toolbar.clientHeight)) return;
      e.preventDefault();
      const now = performance.now();
      const gap = now - dev.at;
      dev.at = now;
      const mul = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dx = e.deltaX * mul;
      const dy = e.deltaY * mul;
      const r = rectOf();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;

      if (e.ctrlKey) {
        // pinch (or ctrl + mouse wheel): proportional, with a ceiling so one notch can't overshoot
        zoomAt(px, py, Math.exp(-clamp(dy, -40, 40) * 0.01), true);
        return;
      }
      if (gap > 300) dev.kind = isMac() ? "pad" : "wheel";
      const wd = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
      if (e.deltaMode !== 0) dev.kind = "wheel";
      else if (wd && wd % 120 === 0 && wd !== -3 * e.deltaY && e.deltaX === 0) dev.kind = "wheel";
      else if (!Number.isInteger(e.deltaX) || !Number.isInteger(e.deltaY) || (e.deltaX !== 0 && !e.shiftKey)) dev.kind = "pad";
      else if (Math.abs(e.deltaY) >= 100 && e.deltaY % 100 === 0 && gap > 60) dev.kind = "wheel";

      if (e.shiftKey && dy === 0 && dx !== 0) {
        // shift + wheel arrives as horizontal scroll: pan sideways
        jump(bound({ ...cam.current, x: cam.current.x - dx }));
      } else if (dev.kind === "pad") {
        jump(bound({ ...cam.current, x: cam.current.x - dx, y: cam.current.y - dy }));
      } else {
        // the step is proportional to the notch, so one notch is about 22%
        zoomAt(px, py, Math.exp(-clamp(dy, -240, 240) * 0.002));
      }
    };

    // drag
    let space = false;
    let hover = false;
    const drag = { id: -1, x: 0, y: 0, moved: 0, kind: "" };
    // A finger can still click after a pinch is interrupted and another pointer taps.
    // Each guard holds a timer ID once the pointer lifts, or zero while held.
    const clickGuards = new Map<number, number>();
    const clearClickGuard = (id: number) => {
      const timer = clickGuards.get(id);
      if (timer) window.clearTimeout(timer);
      return clickGuards.delete(id);
    };
    const cancelSwipe = (id?: number, guard = true) => {
      const draggedPointer = cancelRef.current(id);
      if (guard && draggedPointer !== undefined) clickGuards.set(draggedPointer, 0);
    };
    let lastUp = -1;
    const touches = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; s: number; mx: number; my: number; wx: number; wy: number } | null = null;
    const setMode = () => {
      if (space && hover) area.dataset.space = "true";
      else delete area.dataset.space;
    };
    const stop = () => {
      panning.current = false;
      delete area.dataset.panning;
    };
    const releaseCapture = (id: number) => {
      try {
        area.releasePointerCapture(id);
      } catch {
        /* capture may already have gone */
      }
    };
    const abandonDrag = (scope: "touch" | "all") => {
      const ids = new Set(touches.keys());
      // A single touch not owned by the camera may be an editor swipe that
      // transferred capture to the area. Reset it before releasing capture.
      if (touches.size === 1 && !pinch && !touches.has(drag.id)) cancelSwipe();
      if (scope === "all" && drag.id !== -1) ids.add(drag.id);
      if (ids.has(drag.id)) drag.id = -1;
      touches.clear();
      pinch = null;
      if (drag.id === -1) stop();
      for (const id of ids) releaseCapture(id);
    };
    const onDown = (e: PointerEvent) => {
      clearClickGuard(e.pointerId);
      const middle = e.button === 1;
      if (!middle && miniEl?.contains(e.target as Node)) return;
      if (e.pointerType === "touch") {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) {
          cancelSwipe();
          const [a, b] = [...touches.values()];
          const r = rectOf();
          const mx = (a.x + b.x) / 2 - r.left;
          const my = (a.y + b.y) / 2 - r.top;
          pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: cam.current.s, mx, my, wx: (mx - cam.current.x) / cam.current.s, wy: (my - cam.current.y) / cam.current.s };
          panning.current = true;
          area.dataset.panning = "true";
          for (const id of touches.keys()) clickGuards.set(id, 0);
          return;
        }
      }
      const grab = middle || (e.button === 0 && (space || (!onStub(e.target) && !(e.target as HTMLElement).closest("[role='toolbar'], a, input, textarea, button"))));
      if (middle) e.preventDefault(); // no browser autoscroll
      if (!grab || drag.id !== -1 || pinch) return;
      drag.id = e.pointerId;
      drag.x = e.clientX;
      drag.y = e.clientY;
      drag.moved = 0;
      drag.kind = middle ? "middle" : "left";
      panning.current = true;
      area.dataset.panning = "true";
      try {
        area.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      anchor.current = null;
      tgt.current = { ...cam.current };
    };
    const trackMovement = (dx: number, dy: number) => {
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved > 4) clickGuards.set(drag.id, 0);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" && touches.has(e.pointerId)) {
        const prev = touches.get(e.pointerId)!;
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch && touches.size >= 2) {
          const [a, b] = [...touches.values()];
          const r = rectOf();
          const mx = (a.x + b.x) / 2 - r.left;
          const my = (a.y + b.y) / 2 - r.top;
          const s = clamp(pinch.s * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d), MIN_SCALE, MAX_SCALE);
          jump({ s, x: mx - pinch.wx * s, y: my - pinch.wy * s });
          return;
        }
        if (drag.id === e.pointerId) {
          trackMovement(e.clientX - prev.x, e.clientY - prev.y);
          jump(bound({ ...cam.current, x: cam.current.x + (e.clientX - prev.x), y: cam.current.y + (e.clientY - prev.y) }));
        }
        return;
      }
      if (e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      trackMovement(dx, dy);
      jump(bound({ ...cam.current, x: cam.current.x + dx, y: cam.current.y + dy }));
    };
    const onUp = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (pinch && touches.size === 1) {
        // Hand the pan to the remaining finger, releasing any displaced mouse.
        pinch = null;
        const [[id, p]] = [...touches.entries()];
        if (drag.id !== -1 && drag.id !== id) releaseCapture(drag.id);
        drag.id = id;
        drag.x = p.x;
        drag.y = p.y;
        drag.moved = 0;
        clickGuards.set(id, 0);
        return;
      }
      if (e.pointerId !== drag.id) return;
      drag.id = -1;
      if (!pinch) stop();
      releaseCapture(e.pointerId);
    };
    // Watch for release outside the mat too. Allow delayed touch clicks,
    // then retire the guard even if the browser never sends a click.
    const onPointerEnd = (e: PointerEvent) => {
      const id = e.pointerId;
      if (e.type === "pointercancel") {
        clearClickGuard(id);
        return;
      }
      if (e.isPrimary !== false) lastUp = id;
      if (clickGuards.has(id)) {
        clickGuards.set(id, window.setTimeout(() => clickGuards.delete(id), 1000));
      }
    };
    const onClickCap = (e: PointerEvent) => {
      if (e.detail === 0) return;
      // Older browsers dispatch click as a MouseEvent without a pointer ID.
      if (clearClickGuard(e.pointerId ?? lastUp)) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    const noMiddle = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };
    const onDbl = (e: MouseEvent) => {
      if (!onStub(e.target) && !(e.target as HTMLElement).closest("[role='toolbar'], a, input, textarea, button")) fit();
    };

    // keys, while the mat has focus
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      const c = cam.current;
      const moved = Math.abs(c.s - 1) > 0.001 || Math.abs(c.x) > 0.5 || Math.abs(c.y) > 0.5;
      const pan = (dx: number, dy: number) => {
        const k = e.shiftKey ? 3 : 1;
        glide(bound({ ...tgt.current, x: tgt.current.x + dx * k, y: tgt.current.y + dy * k }));
      };
      let handled = true;
      if (e.key === "+" || e.key === "=") zoomBy(KEY_STEP);
      else if (e.key === "-" || e.key === "_") zoomBy(1 / KEY_STEP);
      else if (e.key === "0") fit();
      // at fit the arrows keep dealing styles; once the camera has moved (or with shift) they pan
      else if (e.key === "ArrowLeft" && (moved || e.shiftKey)) pan(PAN_STEP, 0);
      else if (e.key === "ArrowRight" && (moved || e.shiftKey)) pan(-PAN_STEP, 0);
      else if (e.key === "ArrowUp" && (moved || e.shiftKey)) pan(0, PAN_STEP);
      else if (e.key === "ArrowDown" && (moved || e.shiftKey)) pan(0, -PAN_STEP);
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onSpaceDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      const t = e.target as HTMLElement | null;
      if (t && t !== document.body && t !== area && !area.contains(t)) return;
      if (!hover && t !== area) return;
      if (t?.closest("button, a, [role='radio'], [role='tab']")) return;
      e.preventDefault();
      space = true;
      setMode();
    };
    const onSpaceUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      space = false;
      setMode();
    };
    const onEnter = () => {
      hover = true;
      setMode();
    };
    const onLeave = () => {
      hover = false;
      setMode();
      ptr.current.on = false;
      paintMeasure();
    };
    // the measure tool follows the cursor from rAF
    const onHover = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const r = rectOf();
      const over = (e.target as HTMLElement).closest?.("[data-note], [data-cam-mini]");
      ptr.current = { x: e.clientX - r.left, y: e.clientY - r.top, on: !over };
      if (!mraf.current)
        mraf.current = requestAnimationFrame(() => {
          mraf.current = 0;
          paintMeasure();
        });
    };

    // the minimap: click or drag to move the camera
    const miniEl = els.current.mini;
    const mdrag = { id: -1, dx: 0, dy: 0 };
    const centreOn = (wx: number, wy: number): Cam => ({ s: cam.current.s, x: area.clientWidth / 2 - wx * cam.current.s, y: area.clientHeight / 2 - wy * cam.current.s });
    const miniWorld = (e: PointerEvent) => {
      const r = miniEl!.getBoundingClientRect();
      const mm = mini.current;
      return { wx: mm.rx + (e.clientX - r.left) / mm.k, wy: mm.ry + (e.clientY - r.top) / mm.k };
    };
    const onMiniDown = (e: PointerEvent) => {
      if (e.button !== 0 || mdrag.id !== -1) return;
      e.preventDefault();
      const w = miniWorld(e);
      const c = cam.current;
      const onRect = !!(e.target as HTMLElement).closest("[data-cam-mini-view]");
      mdrag.id = e.pointerId;
      mdrag.dx = onRect ? w.wx - (area.clientWidth / 2 - c.x) / c.s : 0;
      mdrag.dy = onRect ? w.wy - (area.clientHeight / 2 - c.y) / c.s : 0;
      try {
        miniEl!.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      miniEl!.dataset.dragging = "true";
      if (!onRect) glide(bound(centreOn(w.wx, w.wy)));
    };
    const onMiniMove = (e: PointerEvent) => {
      if (e.pointerId !== mdrag.id) return;
      const w = miniWorld(e);
      jump(bound(centreOn(w.wx - mdrag.dx, w.wy - mdrag.dy)));
    };
    const onMiniUp = (e: PointerEvent) => {
      if (e.pointerId !== mdrag.id) return;
      mdrag.id = -1;
      delete miniEl!.dataset.dragging;
      try {
        miniEl!.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
    };
    const abandonMini = () => {
      const id = mdrag.id;
      mdrag.id = -1;
      if (!miniEl) return;
      delete miniEl.dataset.dragging;
      if (id !== -1) {
        try {
          miniEl.releasePointerCapture(id);
        } catch {
          /* capture may already have gone */
        }
      }
    };
    const onMiniLost = (e: PointerEvent) => {
      if (e.pointerId === mdrag.id) abandonMini();
    };
    const onCancel = (e: PointerEvent) => {
      const id = e.pointerId;
      const pinchPointers = pinch ? [...touches.keys()].slice(0, 2) : [];
      if (pinchPointers.includes(id) || (id === drag.id && touches.has(id))) {
        abandonDrag("touch");
      } else if (id === drag.id) {
        // A mouse pan can coexist with a pinch or a transferred touch swipe.
        drag.id = -1;
        if (!pinch) stop();
        releaseCapture(id);
      } else if (pinch && touches.delete(id)) {
        // Only the first two tracked touches drive the current pinch.
        releaseCapture(id);
      } else if (touches.delete(id)) {
        // A transferred swipe can end while another pointer keeps panning.
        cancelSwipe(id, e.type !== "pointercancel");
        releaseCapture(id);
      }
    };
    const onLost = (e: PointerEvent) => {
      if (e.target !== area && area.hasPointerCapture(e.pointerId)) return;
      if (miniEl?.contains(e.target as Node)) return;
      onCancel(e);
    };
    const onDocumentLost = (e: PointerEvent) => {
      // Removing a capture target sends loss directly to the document.
      if (e.target !== document) return;
      if (e.pointerId === mdrag.id) onMiniLost(e);
      else onLost(e);
    };
    if (miniEl) {
      miniEl.addEventListener("pointerdown", onMiniDown);
      miniEl.addEventListener("pointermove", onMiniMove);
      miniEl.addEventListener("pointerup", onMiniUp);
      miniEl.addEventListener("pointercancel", onMiniUp);
      miniEl.addEventListener("lostpointercapture", onMiniLost);
    }
    const onBlur = () => {
      space = false;
      setMode();
      abandonDrag("all");
      abandonMini();
    };

    area.addEventListener("wheel", onWheel, { passive: false });
    area.addEventListener("pointerdown", onDown, true);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onCancel);
    area.addEventListener("lostpointercapture", onLost);
    document.addEventListener("lostpointercapture", onDocumentLost);
    document.addEventListener("pointerup", onPointerEnd, true);
    document.addEventListener("pointercancel", onPointerEnd, true);
    area.addEventListener("click", onClickCap, true);
    area.addEventListener("auxclick", noMiddle);
    area.addEventListener("mousedown", noMiddle);
    area.addEventListener("dblclick", onDbl);
    area.addEventListener("keydown", onKey);
    area.addEventListener("pointerenter", onEnter);
    area.addEventListener("pointerleave", onLeave);
    area.addEventListener("pointermove", onHover);
    window.addEventListener("keydown", onSpaceDown);
    window.addEventListener("keyup", onSpaceUp);
    window.addEventListener("blur", onBlur);
    return () => {
      area.removeEventListener("wheel", onWheel);
      area.removeEventListener("pointerdown", onDown, true);
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerup", onUp);
      area.removeEventListener("pointercancel", onCancel);
      area.removeEventListener("lostpointercapture", onLost);
      document.removeEventListener("lostpointercapture", onDocumentLost);
      document.removeEventListener("pointerup", onPointerEnd, true);
      document.removeEventListener("pointercancel", onPointerEnd, true);
      for (const id of clickGuards.keys()) clearClickGuard(id);
      area.removeEventListener("click", onClickCap, true);
      area.removeEventListener("auxclick", noMiddle);
      area.removeEventListener("mousedown", noMiddle);
      area.removeEventListener("dblclick", onDbl);
      area.removeEventListener("keydown", onKey);
      area.removeEventListener("pointerenter", onEnter);
      area.removeEventListener("pointerleave", onLeave);
      area.removeEventListener("pointermove", onHover);
      if (miniEl) {
        miniEl.removeEventListener("pointerdown", onMiniDown);
        miniEl.removeEventListener("pointermove", onMiniMove);
        miniEl.removeEventListener("pointerup", onMiniUp);
        miniEl.removeEventListener("pointercancel", onMiniUp);
        miniEl.removeEventListener("lostpointercapture", onMiniLost);
      }
      window.removeEventListener("keydown", onSpaceDown);
      window.removeEventListener("keyup", onSpaceUp);
      window.removeEventListener("blur", onBlur);
      onBlur();
    };
  }, [enabled, areaRef, zoomAt, jump, bound, glide, zoomBy, fit, paintMeasure]);

  return { fit, zoomBy, frame: frameRect, read, panning };
}
