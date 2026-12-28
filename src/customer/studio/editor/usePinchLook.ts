"use client";
// Phone: pinch the stub to look closer. Two fingers zoom the deck about the pinch centre (and follow the
// fingers a little); let go and it springs back to fit. There is no persistent pan, so swipe-to-deal and
// tap-to-edit are untouched. Only two touch pointers make a pinch: one finger never does.
import { useEffect, useRef, type RefObject } from "react";

const MAX_LOOK = 3;
const MIN_SPAN = 40; // two fingers closer than this are a mistake, not a pinch
const SPRING_MS = 560;

interface Opts {
  enabled: boolean;
  areaRef: RefObject<HTMLElement | null>;
  /** A pinch begins: other one-finger gestures on the stage stand down. */
  onStart: () => void;
}

export function usePinchLook({ enabled, areaRef, onStart }: Opts): { active: RefObject<boolean> } {
  const active = useRef(false);
  const startRef = useRef(onStart);
  useEffect(() => {
    startRef.current = onStart;
  });

  useEffect(() => {
    if (!enabled) return;
    const area = areaRef.current;
    if (!area) return;
    const touches = new Map<number, { x: number; y: number }>();
    const pinchContacts = new Set<number>();
    // Blur can hide releases; retain their IDs without blocking unrelated future taps.
    const blurredContacts = new Set<number>();
    let pinch: { d: number; cx: number; cy: number; el: HTMLElement; ids: [number, number] } | null = null;
    let returning: HTMLElement | null = null;
    let settling = 0;
    let lastEnd = 0;
    const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const span = (ids: [number, number]) => {
      const a = touches.get(ids[0])!;
      const b = touches.get(ids[1])!;
      return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    };

    const begin = () => {
      if (pinch || settling || touches.size !== 2) return;
      const el = area.querySelector<HTMLElement>("[data-deck]");
      if (!el) return;
      const ids = [...touches.keys()] as [number, number];
      const p = span(ids);
      if (p.d < MIN_SPAN) return;
      startRef.current();
      const r = el.getBoundingClientRect();
      pinch = { d: p.d, cx: p.cx, cy: p.cy, el, ids };
      ids.forEach(id => pinchContacts.add(id));
      active.current = true;
      el.style.transition = "none";
      el.style.transformOrigin = `${p.cx - r.left}px ${p.cy - r.top}px`;
    };
    const end = () => {
      if (!pinch) return;
      const { el } = pinch;
      pinch = null;
      active.current = false;
      lastEnd = performance.now();
      if (reduced()) {
        el.style.transition = "none";
        el.style.transform = "";
        el.style.transformOrigin = "";
        el.style.transition = "";
        return;
      }
      // spring back to fit
      returning = el;
      el.style.transition = `transform ${SPRING_MS}ms var(--desk-spring)`;
      el.style.transform = "";
      settling = window.setTimeout(() => {
        settling = 0;
        returning = null;
        el.style.transition = "";
        el.style.transformOrigin = "";
      }, SPRING_MS + 40);
    };

    const interrupt = () => {
      const el = pinch?.el ?? returning;
      if (pinch) lastEnd = performance.now();
      pinch = null;
      active.current = false;
      touches.clear();
      window.clearTimeout(settling);
      settling = 0;
      returning = null;
      if (el) {
        el.style.transition = "none";
        el.style.transform = "";
        el.style.transformOrigin = "";
        // Apply the reset before restoring the stylesheet transition, cancelling any running spring.
        void window.getComputedStyle(el).transform;
        el.style.transition = "";
      }
    };

    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      // A new down with the same ID means the old release was missed.
      blurredContacts.delete(e.pointerId);
      // Once the pinch fingers are up, a new touch starts an independent tap.
      if (pinchContacts.size === 0) lastEnd = 0;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      begin();
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!pinch) return;
      const p = span(pinch.ids);
      const s = Math.min(MAX_LOOK, Math.max(1, p.d / pinch.d));
      pinch.el.style.transform = `translate(${p.cx - pinch.cx}px, ${p.cy - pinch.cy}px) scale(${s})`;
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      touches.delete(e.pointerId);
      const wasPinchContact = pinchContacts.delete(e.pointerId);
      const wasBlurredContact = blurredContacts.delete(e.pointerId);
      if (wasPinchContact || wasBlurredContact) lastEnd = performance.now();
      if (pinch?.ids.includes(e.pointerId)) end();
    };
    const interruptTouch = (id: number) => {
      if (!touches.has(id)) return;
      if (pinch?.ids.includes(id) || returning) interrupt();
      else touches.delete(id);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      const wasPinchContact = pinchContacts.delete(e.pointerId);
      const wasBlurredContact = blurredContacts.delete(e.pointerId);
      if (wasPinchContact || wasBlurredContact) lastEnd = performance.now();
      interruptTouch(e.pointerId);
    };
    const onBlur = () => {
      interrupt();
      pinchContacts.forEach(id => blurredContacts.add(id));
      pinchContacts.clear();
    };
    const onLostCapture = (e: PointerEvent) => {
      // A child can lose capture when the stage takes it over for a drag.
      if (e.pointerType !== "touch" || area.hasPointerCapture(e.pointerId)) return;
      // Capture can end before lift. Keep suppressing clicks until pointerup or pointercancel.
      interruptTouch(e.pointerId);
    };
    // the lifting fingers must not count as a tap on a field
    const onClick = (e: MouseEvent) => {
      if ("pointerType" in e && (e.pointerType === "mouse" || e.pointerType === "pen")) return;
      if (e.detail !== 0 && (pinchContacts.size > 0 || (lastEnd && performance.now() - lastEnd < 400))) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    // while pinching, the page must not scroll under the fingers
    const onTouchMove = (e: TouchEvent) => {
      if (pinch && e.cancelable) e.preventDefault();
    };

    area.addEventListener("pointerdown", onDown, true);
    area.addEventListener("pointermove", onMove);
    area.addEventListener("pointerup", onUp);
    area.addEventListener("pointercancel", onCancel);
    area.addEventListener("lostpointercapture", onLostCapture);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    area.addEventListener("click", onClick, true);
    area.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      area.removeEventListener("pointerdown", onDown, true);
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerup", onUp);
      area.removeEventListener("pointercancel", onCancel);
      area.removeEventListener("lostpointercapture", onLostCapture);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
      area.removeEventListener("click", onClick, true);
      area.removeEventListener("touchmove", onTouchMove);
      interrupt();
    };
  }, [enabled, areaRef]);

  return { active };
}
