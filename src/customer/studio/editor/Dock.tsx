"use client";
// Docks the floating toolbar to the element that is selected on the stub. Positions come from its rectangle,
// so it follows zoom, frames, the deal and the stub's own tilt.
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

interface Spot {
  x: number;
  y: number;
  place: "above" | "below";
  arrow: number;
  maxWidth: number;
  maxHeight: number;
  scroll: boolean;
}

const GAP = 10;
const MARGIN = 8;

export function DockedToolbar({ container, active, track, clip = false, children }: { container: RefObject<HTMLElement | null>; active: boolean; track: string; clip?: boolean; children: ReactNode }) {
  const dock = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<Spot | null>(null);

  // The stub settles, tilts and is dealt: measure now, follow it for a moment, then on resize.
  useLayoutEffect(() => {
    if (!active) return;
    const measure = () => {
      const box = container.current;
      const el = box?.querySelector<HTMLElement>("figure[data-edition] button[aria-pressed='true']");
      if (!box || !el) {
        setSpot(null);
        return;
      }
      const b = box.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = Math.max(viewport?.offsetLeft ?? 0, b.left);
      const top = Math.max(viewport?.offsetTop ?? 0, clip ? b.top : -Infinity);
      const right = Math.min((viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth), b.right);
      const bottom = Math.min((viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight), clip ? b.bottom : Infinity);
      const maxWidth = Math.max(0, right - left - 2 * MARGIN);
      const maxHeight = Math.max(0, bottom - top - 2 * MARGIN);
      const w = Math.min(dock.current?.offsetWidth ?? 0, maxWidth);
      const h = Math.min(dock.current?.offsetHeight ?? 0, maxHeight);
      const content = dock.current?.firstElementChild as HTMLElement | null;
      // The grid can extend past the toolbar’s CSS width cap.
      const contentWidth = Math.max(content?.offsetWidth ?? 0, content?.scrollWidth ?? 0);
      const scroll = (content?.offsetHeight ?? h) > maxHeight || contentWidth > w;
      const centre = r.left + r.width / 2 - b.left;
      const half = w / 2;
      const x = Math.min(Math.max(centre, left - b.left + MARGIN + half), Math.max(left - b.left + MARGIN + half, right - b.left - MARGIN - half));
      const above = r.top - GAP - (top + MARGIN);
      const below = bottom - MARGIN - (r.bottom + GAP);
      const place: Spot["place"] = above >= h || (below < h && above >= below) ? "above" : "below";
      const desiredTop = place === "above" ? r.top - GAP - h : r.bottom + GAP;
      const dockTop = Math.min(Math.max(desiredTop, top + MARGIN), Math.max(top + MARGIN, bottom - MARGIN - h));
      const y = dockTop - b.top + (place === "above" ? h : 0);
      const arrow = Math.min(Math.max(centre - x + half, 18), Math.max(18, w - 18));
      setSpot((p) => (p && Math.abs(p.x - x) < 0.5 && Math.abs(p.y - y) < 0.5 && p.place === place && Math.abs(p.arrow - arrow) < 0.5 && p.maxWidth === maxWidth && p.maxHeight === maxHeight && p.scroll === scroll ? p : { x, y, place, arrow, maxWidth, maxHeight, scroll }));
    };
    measure();
    let raf = 0;
    const until = performance.now() + 900;
    const tick = () => {
      measure();
      if (performance.now() < until) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure);
    window.addEventListener("ts-camera", measure);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    const ro = new ResizeObserver(measure);
    if (container.current) ro.observe(container.current);
    if (dock.current) ro.observe(dock.current);
    if (dock.current?.firstElementChild) ro.observe(dock.current.firstElementChild);
    const mo = new MutationObserver(measure);
    if (container.current) mo.observe(container.current, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-pressed"] });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("ts-camera", measure);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
      ro.disconnect();
      mo.disconnect();
    };
  }, [active, track, container, clip]);

  if (!active) return null;
  return (
    <div
      ref={dock}
      data-stub-area
      data-dock={spot?.place ?? "above"}
      style={{
        position: "absolute",
        left: spot?.x ?? 0,
        top: spot?.y ?? 0,
        transform: spot?.place === "below" ? "translate(-50%, 0)" : "translate(-50%, -100%)",
        visibility: spot ? "visible" : "hidden",
        maxWidth: spot?.maxWidth,
        maxHeight: spot?.maxHeight,
        overflow: spot?.scroll ? "auto" : "visible",
        zIndex: 30,
        ["--arrow" as string]: `${spot?.arrow ?? 0}px`,
      }}
    >
      {children}
    </div>
  );
}
