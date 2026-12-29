"use client";
// The corkboard as an endless canvas, shared by /wall and /u/[token]: cork that tiles in every direction under a
// camera (wheel, pinch, drag), a paper control cluster (zoom, fit, fullscreen) and a way back when the stubs are out of sight.
// The stage is the element that goes fullscreen, so `overlay` (the lamp) renders inside it and stays visible.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { play, useMuted } from "@/customer/studio/feedback";
import { SoundIcon } from "@/customer/desk/icons";
import { setLiveRegionTarget } from "@/customer/a11y/announce";
import { chrome as c } from "./chrome";
import { MIN_SCALE, useBoardCamera } from "./useBoardCamera";
import s from "./canvas.module.css";

export interface CanvasApi {
  scale: () => number;
  panning: RefObject<boolean>;
  fullscreen: () => boolean;
  /** Re-read where the stubs are (after one moved). */
  measure: () => void;
}

type Fs = "off" | "native" | "css";

interface Props {
  label: string;
  /** Changes whenever a stub was added, removed, moved or filtered: the camera re-reads where they are. */
  layoutKey: string;
  /** A change here (the filter) glides the camera back to fit. */
  fitKey?: string;
  /** Read-only boards let a drag that starts on a stub pan the board. */
  panOverStubs?: boolean;
  stubDragRef?: RefObject<{ pid: number } | null>;
  /** A stub drag must give way to a pinch or interrupted input. Return the moved pointer ID, if any. */
  onCancelGesture?: (interrupted?: boolean) => number | undefined;
  onFullscreen?: (on: boolean) => void;
  apiRef?: RefObject<CanvasApi | null>;
  /** Rendered inside the stage, over the board (the lamp). */
  overlay?: ReactNode;
  /** A message above the board, independent of the lamp overlay. */
  notice?: ReactNode;
  /** Reveal the same message again when another move fails without a focus change. */
  noticeRevision?: number;
  children: ReactNode;
}

const Minus = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
  </svg>
);
const Plus = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M3 8h10M8 3v10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
  </svg>
);
const Expand = ({ out }: { out: boolean }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path
      d={out ? "M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" : "M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  </svg>
);

export function Canvas({ label, layoutKey, fitKey, panOverStubs = false, stubDragRef, onCancelGesture, onFullscreen, apiRef, overlay, notice, noticeRevision, children }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const revealRef = useRef<(() => void) | null>(null);
  const [fs, setFs] = useState<Fs>("off");
  const [muted, setMuted] = useMuted();
  const [toolbarItem, setToolbarItem] = useState("out");
  const toolbarRef = useRef<HTMLDivElement>(null);
  const soundFocused = useRef(false);
  const selectedItem = useRef("out");
  const currentItem = toolbarItem === "sound" && fs === "off" ? "fullscreen" : toolbarItem;

  useEffect(() => {
    if (fs === "off" && soundFocused.current) {
      if (document.activeElement === document.body) {
        toolbarRef.current?.querySelector<HTMLButtonElement>('[data-toolbar-item="fullscreen"]')?.focus();
      }
      soundFocused.current = false;
    }
  }, [fs]);

  const onToolbarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-toolbar-item]:not(:disabled)"));
    const index = buttons.indexOf(e.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    else if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (index + 1) % buttons.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (index + buttons.length - 1) % buttons.length;
    else return;
    e.preventDefault();
    e.stopPropagation();
    buttons[next].focus();
  };
  const toolbarButton = (item: string) => ({
    "data-toolbar-item": item,
    tabIndex: currentItem === item ? 0 : -1,
  });
  const onToolbarFocus = (e: React.FocusEvent<HTMLDivElement>) => {
    const item = (e.target as HTMLElement).dataset.toolbarItem;
    if (!item) return;
    soundFocused.current = item === "sound";
    selectedItem.current = item;
    setToolbarItem(item);
  };
  const onToolbarBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).dataset.toolbarItem === "sound") soundFocused.current = false;
  };
  const fsRef = useRef<Fs>("off");
  const pendingRef = useRef<{ active: boolean } | null>(null);
  const mountedRef = useRef(false);
  const cancelRef = useRef(onCancelGesture);
  const notifyRef = useRef(onFullscreen);
  useEffect(() => {
    cancelRef.current = onCancelGesture;
    notifyRef.current = onFullscreen;
  });
  const cam = useBoardCamera({ areaRef, grabStubs: panOverStubs, stubDragRef, onCancelGesture: (interrupted) => cancelRef.current?.(interrupted) });

  useLayoutEffect(() => {
    const area = areaRef.current;
    const message = noticeRef.current;
    const back = backRef.current;
    const stage = stageRef.current;
    const toolbar = stage?.querySelector<HTMLElement>('[role="toolbar"]');
    if (!area || !message || !stage || !toolbar) return;

    const viewport = window.visualViewport;
    const cart = fs === "off" ? document.querySelector("[data-cart-button]") : null;
    const sidebar = fs === "off" ? document.querySelector('aside[aria-label="TicketStub"]') : null;
    const demo = fs === "off" ? document.querySelector("[data-demo-pill]") : null;
    const content = fs === "off" ? document.querySelector<HTMLElement>("#content") : null;
    // Outside the frame the notice needs its own space in the page grid.
    // Keep the focused stub still, accounting for browser scroll anchoring.
    const reserveSpace = (above: number, below: number) => {
      const top = above ? `${above}px` : "";
      const bottom = below ? `${below}px` : "";
      if (stage.style.marginTop === top && stage.style.marginBottom === bottom) return;
      const before = area.getBoundingClientRect().top;
      stage.style.marginTop = top;
      stage.style.marginBottom = bottom;
      const shift = area.getBoundingClientRect().top - before;
      if (shift) window.scrollBy({ top: shift, behavior: "instant" });
    };

    const returnToStage = () => {
      if (message.popover !== "manual") return;
      message.hidePopover();
      message.popover = null;
      message.style.translate = "";
    };

    const positionNotice = (revealFocus: boolean, useViewport = false, compact = false): void => {
      if (message.hidden) return;
      if (compact) message.dataset.compact = "true";
      else delete message.dataset.compact;
      if (back) delete back.dataset.compact;
      const lost = back && area.dataset.lost === "true";
      let board = area.getBoundingClientRect();
      const focused = area.querySelector<HTMLElement>("[data-stub-id]:focus");
      const scale = cam.scale();
      const ring = 6 * scale; // The 2px outline and 4px offset scale with the world.
      const vx = viewport?.offsetLeft ?? 0;
      const vy = viewport?.offsetTop ?? 0;
      const vw = viewport?.width ?? window.innerWidth;
      const vh = viewport?.height ?? window.innerHeight;

      const offscreen = () =>
        board.top >= vy + vh || board.bottom <= vy || board.left >= vx + vw || board.right <= vx;
      if (offscreen()) {
        returnToStage();
        // Keep ordinary scrolling free. A refused arrow prevents the browser's
        // default scroll, so reveal focus before measuring the layout again.
        if (!revealFocus || !focused) return;
        const rect = focused.getBoundingClientRect();
        window.scrollBy({
          top: (rect.top + rect.bottom - vh) / 2 - vy,
          left: (rect.left + rect.right - vw) / 2 - vx,
          behavior: "instant",
        });
        board = area.getBoundingClientRect();
        if (offscreen()) return;
      }
      const controls = toolbar.getBoundingClientRect();
      const stub = focused?.getBoundingClientRect();
      const clearsFocus = (x: number, y: number, width: number, height: number) =>
        !stub || x + width <= stub.left - ring || x >= stub.right + ring ||
        y + height <= stub.top - ring || y >= stub.bottom + ring;

      // A thin strip cannot fit the padding and a line of text. Use the top
      // layer to escape the page clip and sidebar without moving focus.
      const inset = message.offsetLeft;
      let left = Math.max(board.left + inset, vx);
      let edge = Math.min(board.right - inset, vx + vw);
      const readableWidth = Math.min(160, vw);
      const expand = useViewport || edge - left < readableWidth;
      const floating = expand && typeof message.showPopover === "function";
      if (expand) {
        edge = vx + vw;
        // Keep the fixed navigation (including Sound) visible when the
        // top layer can still fit a readable column beside it.
        const railEdge = sidebar?.getBoundingClientRect().right ?? vx;
        if (floating) left = edge - railEdge >= 160 ? Math.max(vx, railEdge) : vx;
        else {
          // A stage child is clipped by the content frame and sits below the rail.
          const contentBox = content?.getBoundingClientRect?.();
          left = Math.max(vx, railEdge, contentBox?.left ?? vx);
          edge = Math.min(edge, contentBox?.right ?? edge);
        }
      }
      if (!floating) returnToStage();
      else if (message.popover !== "manual") {
        message.popover = "manual";
        message.showPopover();
      }

      // Set the available width before reading the bottom offset and wrapped height.
      const availableWidth = Math.max(0, Math.floor(edge - left));
      message.style.setProperty("--viewport-width", `${availableWidth}px`);
      // Fixed popovers measure their bottom inset from the layout viewport.
      const baseX = floating ? inset : board.left + inset;
      const baseY = floating ? message.offsetTop : board.top + message.offsetTop;
      // Back can grow taller than its minimum when its label wraps. Ignore its
      // entrance transform and reserve the settled button plus its focus ring.
      const boardLimit = Math.min(
        floating ? board.bottom - (window.innerHeight - baseY) : baseY,
        lost ? board.top + back.offsetTop - 10 - message.offsetHeight : Infinity,
      );
      const width = message.offsetWidth;
      const height = message.offsetHeight;
      const right = edge - width;
      const lastRow = vy + vh - height;
      const canExpand = !expand && width < vw && typeof message.showPopover === "function";

      // The fixed corners sit above the desk, even where the notice leaves the frame.
      // Only shorten a column when the visible control extends into it.
      const cartBox = cart?.getBoundingClientRect();
      const demoBox = demo?.getBoundingClientRect();
      const columns = (right > left ? [left, right] : [left]).map((x) => {
        const overlaps = (box: DOMRect) =>
          box.bottom > vy && box.top < vy + vh && box.right > x && box.left < x + width;
        const min = cartBox && overlaps(cartBox) ? cartBox.bottom + 6 : vy;
        const max = demoBox && overlaps(demoBox) ? demoBox.top - 6 - height : lastRow;
        const top = Math.max(board.top + 18, min);
        const start = x + width <= controls.left - 10 ? top : Math.max(top, controls.bottom + 10);
        return { x, min, max, start, bottom: Math.min(boardLimit, max) };
      });

      // Prefer the usual bottom corner, then try above or alongside the focus ring.
      for (const { x, start, bottom } of columns) {
        if (start > bottom) continue;
        for (const y of [bottom, start]) {
          if (!clearsFocus(x, y, width, height)) continue;
          reserveSpace(0, 0);
          message.style.translate = `${x - baseX}px ${y - baseY}px`;
          return;
        }
      }

      const above = board.top - 10 - height;
      const below = board.bottom + 10;
      if (lost) {
        // Only wrap beside Back if it occupies the proposed row and there is
        // a readable column left over after clearing its outline.
        const { min, max } = columns[0];
        const rowStart = Math.max(min, controls.bottom + 10);
        const origin = () => (floating ? 0 : board.top) + message.offsetTop;
        const row = () => Math.min(max + height - message.offsetHeight, Math.max(origin(), rowStart));
        back.dataset.compact = "true";
        const button = back.getBoundingClientRect();
        const proposedY = row();
        const besideWidth = Math.floor(Math.min(edge, button.left - 10) - left);
        if (besideWidth >= readableWidth && left + message.offsetWidth > button.left - 10 && left < button.right + 10 &&
          proposedY < button.bottom + 10 && proposedY + message.offsetHeight > button.top - 10) {
          message.style.setProperty("--viewport-width", `${besideWidth}px`);
          const y = row();
          if (y >= rowStart && message.offsetWidth <= besideWidth &&
            clearsFocus(left, y, message.offsetWidth, message.offsetHeight)) {
            reserveSpace(0, 0);
            message.style.translate = `${left - baseX}px ${y - origin()}px`;
            return;
          }
        }
        delete back.dataset.compact;
        message.style.setProperty("--viewport-width", `${availableWidth}px`);

        // Try a full-width row outside the frame or on either side of Back.
        // The settled offset keeps its entrance animation out of the calculation.
        const backBox = back.getBoundingClientRect();
        const backTop = board.top + back.offsetTop;
        const backBottom = backTop + backBox.bottom - backBox.top;
        for (const { x, min, max } of columns) {
          const clears = (y: number, boxLeft: number, boxRight: number, boxTop: number, boxBottom: number) =>
            x + width <= boxLeft - 10 || x >= boxRight + 10 || y + height <= boxTop - 10 || y >= boxBottom + 10;
          const y = [above, below, Math.min(max, backTop - 10 - height), Math.max(min, backBottom + 10), max, min].find((y) =>
            y >= min && y <= max &&
            clears(y, backBox.left, backBox.right, backTop, backBottom) &&
            clears(y, controls.left, controls.right, controls.top, controls.bottom) && clearsFocus(x, y, width, height)
          );
          if (y === undefined) continue;
          reserveSpace(Math.max(0, board.top - y), Math.max(0, y + height - board.bottom));
          message.style.translate = `${x - baseX}px ${y - baseY}px`;
          return;
        }
        if (canExpand) return positionNotice(revealFocus, true, compact);
        if (!compact) return positionNotice(revealFocus, useViewport, true);
      }

      // A short viewport may have room beside the ring even when neither row
      // fits across it. Measure each column again after the text wraps.
      const outside = columns.find(({ min, max }) =>
        (above >= min && above <= max) || (below >= min && below <= max)
      );
      if (!lost && stub && !outside) {
        for (const [columnLeft, columnRight] of [[left, Math.min(edge, stub.left - ring)], [Math.max(left, stub.right + ring), edge]]) {
          const available = Math.floor(columnRight - columnLeft);
          if (available < 60) continue;
          message.style.setProperty("--viewport-width", `${available}px`);
          const w = message.offsetWidth;
          const h = message.offsetHeight;
          const x = columnLeft;
          const overlaps = (box: DOMRect) => box.bottom > vy && box.top < vy + vh && box.right > x && box.left < x + w;
          const min = cartBox && overlaps(cartBox) ? cartBox.bottom + 6 : vy;
          const max = demoBox && overlaps(demoBox) ? demoBox.top - 6 - h : vy + vh - h;
          const start = Math.max(board.top + 18, min, x + w <= controls.left - 10 ? vy : controls.bottom + 10);
          const bottom = Math.min(floating ? board.bottom - (window.innerHeight - message.offsetTop) : board.top + message.offsetTop, max);
          if (w <= available && start <= bottom) {
            const newBaseY = floating ? message.offsetTop : board.top + message.offsetTop;
            reserveSpace(0, 0);
            message.style.translate = `${x - baseX}px ${bottom - newBaseY}px`;
            return;
          }
        }
        message.style.setProperty("--viewport-width", `${availableWidth}px`);
      }

      // With only a sliver of the board visible, use viewport space just outside
      // the frame. The notice remains a stage child in both fullscreen modes.
      // If the fixed corners leave too few lines beside the focus ring, try
      // wrapping across the viewport before accepting an overlap.
      const constrained = columns.some(({ min, max }) => min > vy || max < lastRow);
      if (!outside && constrained && canExpand) {
        return positionNotice(revealFocus, true);
      }
      // Reserve space for the pair, but only bring it into view on failure or
      // focus change. Scroll and layout events must let the user move past it.
      if (!outside && !lost && stub && fs === "off") {
        const aboveFocus = stub.bottom + ring - (board.top - 10 - height);
        const belowFocus = board.bottom + 10 + height - (stub.top - ring);
        const useAbove = aboveFocus <= belowFocus;
        const span = useAbove ? aboveFocus : belowFocus;
        const target = useAbove ? above : below;
        const lowerScroll = Math.max(target - columns[0].max, stub.bottom + ring - (vy + vh));
        const upperScroll = Math.min(target - columns[0].min, stub.top - ring - vy);
        if (span <= vh && lowerScroll <= upperScroll) {
          reserveSpace(useAbove ? height + 10 : 0, useAbove ? 0 : height + 10);
          const { x, min, max } = columns[0];
          if (revealFocus) {
            const movedBoard = area.getBoundingClientRect();
            const movedStub = area.querySelector<HTMLElement>("[data-stub-id]:focus")?.getBoundingClientRect();
            if (movedStub) {
              const target = useAbove ? movedBoard.top - 10 - height : movedBoard.bottom + 10;
              const lower = Math.max(target - max, movedStub.bottom + ring - (vy + vh));
              const upper = Math.min(target - min, movedStub.top - ring - vy);
              const scroll = Math.max(lower, Math.min(0, upper));
              if (scroll) window.scrollBy({ top: scroll, behavior: "instant" });
            }
          }
          const updatedBoard = area.getBoundingClientRect();
          const newBaseY = floating ? message.offsetTop : updatedBoard.top + message.offsetTop;
          // Use the gap before letting the notice scroll away with the board.
          const edgeY = useAbove ? updatedBoard.top - height : updatedBoard.bottom;
          const noticeY = useAbove
            ? Math.min(edgeY, Math.max(edgeY - 10, min))
            : Math.max(edgeY, Math.min(edgeY + 10, max));
          message.style.translate = `${x - baseX}px ${noticeY - newBaseY}px`;
          return;
        }
        // Even without fixed controls, one extra line can put the pair over the height limit.
        if (canExpand) return positionNotice(revealFocus, true);
      }
      if (!outside && !lost && stub) {
        // In fullscreen or when the page cannot fit the pair, use the lowest
        // available row. Revealing focus may pan the camera to fit the ring.
        const { x, min, max } = columns[0];
        const y = Math.max(vy, Math.min(lastRow, Math.max(min, max)));
        const visibleTop = Math.max(min, board.top);
        const top = Math.max(visibleTop, controls.bottom);
        const height = stub.bottom - stub.top + 2 * ring;
        if (y - top < height && canExpand) return positionNotice(revealFocus, true, compact);
        message.style.translate = `${x - baseX}px ${y - baseY}px`;
        const start = Math.max(vx, board.left);
        const end = Math.min(vx + vw, board.right);
        const bottom = Math.min(y, board.bottom);
        const slots = [
          { left: start, right: end, top },
          { left: start, right: Math.min(end, controls.left), top: visibleTop },
          { left: Math.max(start, controls.right), right: end, top: visibleTop },
        ];
        const contained = slots.some(({ left, right, top }) =>
          stub.left - ring >= left && stub.right + ring <= right &&
          stub.top - ring >= top && stub.bottom + ring <= bottom
        );
        if (contained) return;
        const width = stub.right - stub.left + 2 * ring;
        // Compare the complete outline against each slot before changing the camera.
        // Keep a pixel on each edge for rounding of the measured boxes.
        let factor = 0;
        let slot = slots[0];
        for (const candidate of slots) {
          const fit = Math.min(1, (candidate.right - candidate.left - 2) / width, (bottom - candidate.top - 2) / height);
          if (fit > factor) {
            factor = fit;
            slot = candidate;
          }
        }
        if (!compact && fs !== "off" && factor * scale < MIN_SCALE) {
          return positionNotice(revealFocus, useViewport, true);
        }
        if (revealFocus && factor > 0) {
          const cx = (stub.left + stub.right) / 2;
          const cy = (stub.top + stub.bottom) / 2;
          const halfWidth = width * factor / 2 + 1;
          const targetX = Math.min(slot.right - halfWidth, Math.max(slot.left + halfWidth, cx));
          const targetY = (slot.top + bottom) / 2;
          cam.reframe(cx - board.left, cy - board.top, targetX - board.left, targetY - board.top, factor);
        }
        return;
      }
      const { x, min, max, start, bottom } = outside ?? columns[0];
      let y = Math.min(boardLimit, Math.max(start, bottom));
      if (above >= vy) y = above;
      else if (below <= lastRow) y = below;
      y = Math.max(min, Math.min(y, max));
      // On very short screens even the gap between the controls can be too small.
      y = Math.max(vy, Math.min(y, lastRow));
      reserveSpace(Math.max(0, board.top - y), Math.max(0, y + height - board.bottom));
      message.style.translate = `${x - baseX}px ${y - baseY}px`;
    };

    const placeNotice = () => positionNotice(false);
    const revealNotice = () => positionNotice(true);
    const resizeNotice = fs === "off" ? placeNotice : revealNotice;
    revealRef.current = revealNotice;

    // NavFrame mounts the cart and account sheets alongside the page. The cart
    // stays mounted through its closing animation, after aria-expanded resets.
    const frame = content?.parentElement;
    const covered = () => Boolean(content?.inert || frame?.querySelector('[aria-modal="true"]'));
    message.hidden = covered();
    const overlays = new MutationObserver(() => {
      message.hidden = covered();
      if (message.hidden) returnToStage();
      else placeNotice();
    });
    if (frame) overlays.observe(frame, { childList: true });
    if (content) overlays.observe(content, { childList: true, subtree: true, attributeFilter: ["inert"] });

    area.addEventListener("focusin", revealNotice);
    window.addEventListener("scroll", placeNotice);
    window.addEventListener("resize", resizeNotice);
    viewport?.addEventListener("scroll", placeNotice);
    viewport?.addEventListener("resize", resizeNotice);
    // The camera pans and zooms by writing transforms outside React.
    const moves = new MutationObserver(placeNotice);
    moves.observe(area, { subtree: true, attributes: true, attributeFilter: ["style", "data-lost"] });
    const sizes = new ResizeObserver(placeNotice);
    sizes.observe(area);
    sizes.observe(message);
    sizes.observe(toolbar);
    if (back) sizes.observe(back);
    // Siblings above the stage can shift it without changing its own size.
    for (let node: HTMLElement | null = stage; node?.parentElement; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (sibling === node) break;
        sizes.observe(sibling);
      }
    }
    if (cart) sizes.observe(cart);
    if (demo) sizes.observe(demo);
    if (sidebar) sizes.observe(sidebar);
    return () => {
      revealRef.current = null;
      overlays.disconnect();
      area.removeEventListener("focusin", revealNotice);
      window.removeEventListener("scroll", placeNotice);
      window.removeEventListener("resize", resizeNotice);
      viewport?.removeEventListener("scroll", placeNotice);
      viewport?.removeEventListener("resize", resizeNotice);
      moves.disconnect();
      sizes.disconnect();
      if (back) delete back.dataset.compact;
      delete message.dataset.compact;
      returnToStage();
      reserveSpace(0, 0);
    };
  }, [cam, notice, fs]);

  // Reuse the placement listeners and reserved space across repeated failures.
  useLayoutEffect(() => {
    revealRef.current?.();
  }, [cam, notice, fs, noticeRevision]);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = { scale: cam.scale, panning: cam.panning, fullscreen: () => fsRef.current !== "off", measure: cam.measure };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, cam]);

  // A visit starts at fit. A second pass catches stubs that settled a moment late, unless the visitor already moved.
  useEffect(() => {
    const r = requestAnimationFrame(() => cam.fitNow());
    const t = window.setTimeout(() => {
      if (!cam.touched.current) cam.fitNow();
    }, 700);
    return () => {
      cancelAnimationFrame(r);
      clearTimeout(t);
    };
  }, [cam]);

  // stubs moved, came or went: re-read where they are (the camera stays put)
  useEffect(() => {
    const r = requestAnimationFrame(() => cam.measure());
    return () => cancelAnimationFrame(r);
  }, [cam, layoutKey]);

  // the filter changed: show what is left
  const firstFit = useRef(true);
  useEffect(() => {
    if (firstFit.current) {
      firstFit.current = false;
      return;
    }
    const r = requestAnimationFrame(() => cam.fit());
    return () => cancelAnimationFrame(r);
  }, [cam, fitKey]);

  const apply = useCallback(
    (next: Fs) => {
      const was = fsRef.current;
      fsRef.current = next;
      if (next === "off" && selectedItem.current === "sound") {
        selectedItem.current = "fullscreen";
        setToolbarItem("fullscreen");
      }
      setFs(next);
      if ((was === "off") !== (next === "off")) {
        play(next === "off" ? "close" : "open", { emphasis: "subtle" });
        notifyRef.current?.(next !== "off");
        // the board changed size: frame the stubs again once the layout has settled
        requestAnimationFrame(() => requestAnimationFrame(() => cam.fit()));
      }
    },
    [cam],
  );

  const enter = useCallback(() => {
    const el = stageRef.current;
    if (!el || pendingRef.current || document.fullscreenElement) return;
    if (document.fullscreenEnabled && typeof el.requestFullscreen === "function") {
      const pending = { active: true };
      pendingRef.current = pending;
      const settle = (failed: boolean) => {
        if (pendingRef.current === pending) pendingRef.current = null;
        if (!pending.active || !mountedRef.current) {
          if (document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
        } else if (document.fullscreenElement === el) {
          apply("native");
        } else if (failed && !document.fullscreenElement) {
          apply("css");
        }
      };
      try {
        void el.requestFullscreen().then(() => settle(false), () => settle(true));
      } catch {
        settle(true);
      }
    } else {
      // iOS Safari has no element fullscreen: fill the viewport instead
      apply("css");
    }
  }, [apply]);
  const exit = useCallback(() => {
    if (pendingRef.current) pendingRef.current.active = false;
    if (document.fullscreenElement === stageRef.current && stageRef.current) void document.exitFullscreen().catch(() => {});
    else apply("off");
  }, [apply]);
  const toggle = useCallback(() => (fsRef.current === "off" && !pendingRef.current ? enter() : exit()), [enter, exit]);

  useEffect(() => {
    const onChange = () => {
      const pending = pendingRef.current;
      if (stageRef.current && document.fullscreenElement === stageRef.current) {
        if (pending?.active) apply("native");
        else if (pending && !pending.active) void document.exitFullscreen().catch(() => {});
      } else if (fsRef.current === "native") {
        if (pending) pending.active = false;
        apply("off");
      } else if (pending && document.fullscreenElement) {
        pending.active = false;
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [apply]);

  // the CSS fallback has no browser Esc, and it must not let the page scroll behind it
  useEffect(() => {
    if (fs !== "css") return;
    const onKey = (e: KeyboardEvent) => {
      // the lamp takes Esc first when a stub is lifted
      if (e.key === "Escape" && !e.defaultPrevented && !e.repeat && !stageRef.current?.querySelector('[role="dialog"], dialog[open]')) exit();
    };
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = "hidden";
    root.setAttribute("data-board-fs", ""); // the sidebar and cart sit above the page's layer: canvas.module.css hides them
    window.addEventListener("keydown", onKey);
    return () => {
      root.style.overflow = prev;
      root.removeAttribute("data-board-fs");
      window.removeEventListener("keydown", onKey);
    };
  }, [fs, exit]);
  useEffect(() => {
    if (fs === "off" || !stageRef.current) return;
    setLiveRegionTarget(stageRef.current);
    return () => setLiveRegionTarget(null);
  }, [fs]);
  useEffect(() => {
    mountedRef.current = true;
    const stage = stageRef.current;
    return () => {
      mountedRef.current = false;
      if (pendingRef.current) pendingRef.current.active = false;
      if (stage && document.fullscreenElement === stage) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || stageRef.current?.querySelector('[role="dialog"], dialog[open]')) return;
    if ((e.key === "f" || e.key === "F") && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable='true']")) {
      e.preventDefault();
      toggle();
    }
  };

  return (
    <div ref={stageRef} className={s.stage} data-fs={fs} onKeyDown={onKeyDown}>
      <div ref={areaRef} className={`${c.cork} ${s.area}`} tabIndex={0} role="group" aria-label={label} data-lost="false">
        <div className={s.world} data-cam-world>
          {children}
        </div>
      </div>
      <div className={s.frame} aria-hidden="true" />
      <button ref={backRef} type="button" className={s.back} data-cam-ui onClick={cam.fit}>
        Back to your stubs
      </button>
      <div ref={toolbarRef} className={s.controls} data-cam-ui data-lamp={overlay ? "" : undefined} role="toolbar" aria-label="Board view" onKeyDown={onToolbarKeyDown} onFocus={onToolbarFocus} onBlur={onToolbarBlur}>
        <button {...toolbarButton("out")} type="button" className={s.btn} aria-label="Zoom out" title="Zoom out (−)" onClick={() => cam.zoomBy(1 / 1.25)}>
          <Minus />
        </button>
        <span className={s.pct} data-cam-pct aria-live="off">
          100%
        </span>
        <button {...toolbarButton("in")} type="button" className={s.btn} aria-label="Zoom in" title="Zoom in (+)" onClick={() => cam.zoomBy(1.25)}>
          <Plus />
        </button>
        <button {...toolbarButton("fit")} type="button" className={`${s.btn} ${s.fit}`} title="Fit all stubs (0)" onClick={cam.fit}>
          Fit
        </button>
        <span className={s.sep} aria-hidden="true" />
        {fs !== "off" ? (
          // fullscreen hides the sidebar, where the sound switch lives: it stays one press away here
          <button
            {...toolbarButton("sound")}
            type="button"
            className={s.btn}
            aria-label={muted ? "Sound off. Press to turn it on" : "Sound on. Press to turn it off"}
            title={muted ? "Sound is off" : "Sound is on"}
            onClick={() => {
              setMuted(!muted);
              if (muted) play("toggle", { emphasis: "subtle", direction: "forward" });
            }}
          >
            <SoundIcon muted={muted} />
          </button>
        ) : null}
        <button
          {...toolbarButton("fullscreen")}
          type="button"
          className={s.btn}
          aria-label={fs === "off" ? "Fullscreen" : "Exit fullscreen"}
          aria-pressed={fs !== "off"}
          title={fs === "off" ? "Fullscreen (F)" : "Exit fullscreen (Esc)"}
          onClick={toggle}
        >
          <Expand out={fs !== "off"} />
        </button>
      </div>
      {notice ? <div ref={noticeRef} className={s.notice} data-cam-ui>{notice}</div> : null}
      {overlay}
    </div>
  );
}
