"use client";
// Focus for overlays (GT-11.1): when a dialog opens, focus moves into it; Tab and Shift+Tab stay inside it; when it
// closes, focus goes back to whatever opened it. Esc stays with each dialog, because what Esc means differs.
import { useEffect, type RefObject } from "react";

// What had focus before a dialog took it. A dialog's own autoFocus runs before our effect does, so reading
// document.activeElement when the effect starts would already be inside the dialog. This remembers the last
// control focused outside any modal and the first entry into each modal, including a portaled child.
type FocusTarget = HTMLElement | SVGElement;
const isFocusTarget = (el: unknown): el is FocusTarget => el instanceof HTMLElement || el instanceof SVGElement;
const isEditingHost = (el: FocusTarget) => el instanceof HTMLElement && !el.hasAttribute("tabindex")
  && el.isContentEditable && !el.parentElement?.isContentEditable;
let lastOutside: FocusTarget | null = null;
let lastFocused: FocusTarget | null = null;
let focusVersion = 0;
let modalsAtOutsideFocus = new WeakSet<Element>();
const modalOpeners = new WeakMap<Element, FocusTarget>();
// Restore through the remaining dialog's own focus fallback and Tab history.
const dialogFocus = new WeakMap<HTMLElement, (preferred?: FocusTarget, closing?: HTMLElement) => boolean>();
type Opening = {
  topDialog?: () => HTMLElement | undefined;
  parent?: HTMLElement;
  enteredFrom: FocusTarget | undefined;
  resolveOpener: (dialogs: HTMLElement[]) => void;
  open: () => boolean;
};
const pendingOpenings = new Map<HTMLElement, Opening>();
let openingFrame: number | undefined;

// A portal can receive autofocus before either effect runs. Treat its controls
// like DOM descendants when deciding whether a focus transition was an entry.
function ownsFocus(root: Element, target: Element, seen = new Set<Element>()): boolean {
  if (root.contains(target)) return true;
  const ids = root.getAttribute("aria-owns");
  if (!ids || seen.has(root)) return false;
  const tree = root.getRootNode();
  if (!(tree instanceof Document || tree instanceof ShadowRoot)) return false;
  seen.add(root);
  return ids.split(/\s+/).some((id) => {
    const owned = tree.getElementById(id);
    return owned && ownsFocus(owned, target, seen);
  });
}

// When both roots are new, autofocus alone cannot distinguish a prepended
// child from the parent of an appended child. Remember insertion order even
// for dialogs mounted inside a newly inserted wrapper.
const insertions = new WeakMap<Element, number>();
let insertionOrder = 0;
function rememberInsertions(records: MutationRecord[]) {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node instanceof Element) insertions.set(node, ++insertionOrder);
    }
  }
}
const insertionObserver = typeof document === "undefined" ? undefined : new MutationObserver(rememberInsertions);
insertionObserver?.observe(document, { childList: true, subtree: true });

function mountedAt(dialog: HTMLElement) {
  // Existing dialogs precede even new roots with no observed insertion (0).
  if (modalsAtOutsideFocus.has(dialog)) return -1;
  let order = 0;
  for (let el: Element | null = dialog; el; el = el.parentElement) {
    order = Math.max(order, insertions.get(el) ?? 0);
  }
  return order;
}

function compareOpenings(a: HTMLElement, b: HTMLElement) {
  const order = mountedAt(a) - mountedAt(b);
  if (order) return order;
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

function canOpenFrom(dialog: HTMLElement, parent: HTMLElement) {
  if (ownsFocus(dialog, parent)) return false;
  if (ownsFocus(parent, dialog)) return true;
  const mount = mountedAt(dialog);
  const parentMount = mountedAt(parent);
  if (mount !== parentMount) return parentMount < mount;
  if (mount <= 0) {
    // For roots with no new insertion, a recorded entry is stronger evidence
    // than DOM order or the focus snapshot taken by the other effect.
    const entry = pendingOpenings.get(dialog)?.enteredFrom;
    const reverseEntry = pendingOpenings.get(parent)?.enteredFrom;
    if (entry && parent.contains(entry)) return true;
    if (reverseEntry && dialog.contains(reverseEntry)) return false;
  }
  // In a new batch, child autofocus can run before the parent's first focus.
  // Keep the batch's document order when that return could resemble an entry.
  return compareOpenings(parent, dialog) < 0;
}

// Resolve the whole frame together. React can register children before parents.
// Resolve opener relationships before picking the top dialog.
function resolveOpenings() {
  // Effects can run before the observer callback in the same task.
  if (pendingOpenings.size > 1 && insertionObserver) rememberInsertions(insertionObserver.takeRecords());
  // A sheet stack knows its own layer order, even when portals reverse DOM order.
  const dialogs = [...pendingOpenings].filter(([root, { topDialog }]) =>
    root.isConnected && (!topDialog || topDialog() === root)).map(([root]) => root).sort(compareOpenings);
  for (const root of dialogs) pendingOpenings.get(root)?.resolveOpener(dialogs);
  // Keep the layer below each opening for dismissal. Explicit ownership takes
  // precedence when other portals are opening in the same frame.
  const stack: HTMLElement[] = [];
  while (dialogs.length) {
    const top = topOpening(dialogs);
    if (!top) break;
    stack.push(top);
    dialogs.splice(dialogs.indexOf(top), 1);
  }
  return stack.map((root, index) => {
    const opening = pendingOpenings.get(root)!;
    const below = stack.slice(index + 1);
    const opener = modalOpeners.get(root);
    opening.parent = below.find((parent) => ownsFocus(parent, root))
      ?? below.find((parent) => opener && parent.contains(opener)) ?? below[0];
    return opening;
  });
}

function focusTopOpening() {
  openingFrame = undefined;
  const openings = resolveOpenings();
  pendingOpenings.clear();
  // A connected child can have become hidden or inert since registration.
  // Only yield to another opening if every attempt failed without a redirect.
  for (const opening of openings) if (opening.open()) return;
}

function topOpening(dialogs: HTMLElement[]) {
  const explicitLeaves = dialogs.filter((parent) =>
    !dialogs.some((child) => child !== parent && ownsFocus(parent, child)));
  // Check inferred openers against the mount order and recorded entries.
  const leaves = explicitLeaves.filter((parent) => !dialogs.some((child) => {
    const opener = modalOpeners.get(child);
    return child !== parent && opener && parent.contains(opener) && canOpenFrom(child, parent);
  }));
  return (leaves.length ? leaves : explicitLeaves.length ? explicitLeaves : dialogs).at(-1);
}

if (typeof document !== "undefined") {
  const current = document.activeElement;
  const rememberOutside = (target: FocusTarget) => {
    lastOutside = target;
    modalsAtOutsideFocus = new WeakSet(document.body.querySelectorAll('[aria-modal="true"]'));
  };
  if (isFocusTarget(current) && current !== document.body) {
    lastFocused = current;
    if (!current.closest('[aria-modal="true"]')) rememberOutside(current);
  }
  document.addEventListener(
    "focusin",
    (e) => {
      focusVersion++;
      const t = e.target;
      if (!isFocusTarget(t) || t === document.body) return;
      const modal = t.closest('[aria-modal="true"]');
      // Capture the transition before an autofocus target hides its opener from
      // the passive effect. Do not replace a parent's opener when a child returns.
      if (modal && lastFocused?.isConnected && !modalOpeners.has(modal) && !ownsFocus(modal, lastFocused)) {
        modalOpeners.set(modal, lastFocused);
      }
      if (!modal) rememberOutside(t);
      lastFocused = t;
    },
    true,
  );
}

/** Layout alone is not focusability: visibility and inherited fieldset disability matter too. */
function availableForFocus(el: FocusTarget, excludeAriaHidden = true): boolean {
  if (el.matches(":disabled") || el.closest("[inert]") || (excludeAriaHidden && el.closest('[aria-hidden="true"]'))) return false;
  if (el instanceof HTMLAreaElement) {
    // An image-map shape belongs to its rendered image, not the map/area CSS box.
    // A hidden map still supplies shapes; a hidden/inert image does not.
    const map = el.closest("map");
    const tree = map?.getRootNode();
    if (!map?.name || !(tree instanceof Document || tree instanceof ShadowRoot)) return false;
    const firstMap = [...tree.querySelectorAll("map")].find((item) => item.name === map.name);
    if (firstMap !== map) return false;
    return [...tree.querySelectorAll<HTMLImageElement>("img[usemap]")]
      .some((image) => image.useMap === `#${map.name}` && availableForFocus(image, excludeAriaHidden));
  }
  if (!el.getClientRects().length) return false;
  // Descendants of closed details can retain layout boxes but are not native keyboard targets.
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement && !parent.open) {
      const summary = [...parent.children].find((child) => child.tagName === "SUMMARY");
      if (!summary?.contains(el)) return false;
    }
  }
  const visibility = getComputedStyle(el).visibility;
  return visibility !== "hidden" && visibility !== "collapse";
}

export function focusables(root: HTMLElement): FocusTarget[] {
  // Ask the native elements for their tabindex instead of maintaining a partial tag-name list.
  // A top-level editing host is natively sequential even though its default tabIndex is -1.
  return [...root.querySelectorAll("*")].filter(isFocusTarget)
    .filter((el) => (el.tabIndex >= 0 || isEditingHost(el)) && availableForFocus(el));
}

/** A scroll container with no sequentially focusable descendants is a native
 * tab stop in modern browsers even though its tabIndex property remains -1. */
function implicitScrollStops(root: HTMLElement, sequential: FocusTarget[]): Set<HTMLElement> {
  const sequentialTargets = new Set(sequential);
  const subtreeHasStop = new Map<Element, boolean>();
  const stops = new Set<HTMLElement>();
  const elements = [...root.querySelectorAll("*")];
  for (const el of elements.reverse()) {
    const descendantStop = [...el.children].some((child) => subtreeHasStop.get(child) ?? false);
    if (el instanceof HTMLElement && !el.hasAttribute("tabindex") && !isEditingHost(el)
      && !sequentialTargets.has(el) && availableForFocus(el)) {
      const style = getComputedStyle(el);
      const scrollable = ((style.overflowX === "auto" || style.overflowX === "scroll") && el.scrollWidth > el.clientWidth)
        || ((style.overflowY === "auto" || style.overflowY === "scroll") && el.scrollHeight > el.clientHeight);
      if (scrollable && !descendantStop) stops.add(el);
    }
    const ownStop = isFocusTarget(el) && sequentialTargets.has(el);
    const implicitStop = el instanceof HTMLElement && stops.has(el);
    subtreeHasStop.set(el, ownStop || implicitStop || descendantStop);
  }
  return stops;
}

/** Native Tab already understands radios and browser-owned controls. Temporarily make
 * excluded subtrees inert while its default action runs, then restore only our own writes. */
function excludeHiddenForTab(root: HTMLElement, excludeOutside = false): () => void {
  const owned: { el: FocusTarget; name: "inert" | "tabindex"; before: string | null; value: string }[] = [];
  const write = (el: FocusTarget, name: "inert" | "tabindex", value: string) => {
    if (owned.some((item) => item.el === el && item.name === name)) return;
    owned.push({ el, name, before: el.getAttribute(name), value });
    el.setAttribute(name, value);
  };
  for (const el of root.querySelectorAll('[aria-hidden="true"]')) {
    if (el instanceof HTMLElement) {
      if (!el.hasAttribute("inert")) write(el, "inert", "");
    } else if (el instanceof SVGElement) {
      // SVG does not implement HTML's inert attribute. Mask its native stops without
      // changing SVG structure, and restore the exact original tabindex after Tab.
      for (const target of [el, ...el.querySelectorAll("*")].filter(isFocusTarget)) {
        if (target.tabIndex >= 0 || isEditingHost(target)) write(target, "tabindex", "-1");
      }
    }
  }
  if (excludeOutside) {
    // Native Tab must see the dialog's own sequential order when entering a
    // browser-owned stop such as an iframe. Temporarily make sibling branches
    // inert so outside positives and earlier document-order controls cannot
    // steal that transition; restore only attributes this handler owns.
    const excludeSibling = (el: Element) => {
      if (el instanceof HTMLElement) {
        if (!el.hasAttribute("inert")) write(el, "inert", "");
      } else if (el instanceof SVGElement) {
        for (const target of [el, ...el.querySelectorAll("*")].filter(isFocusTarget)) {
          if (target.tabIndex >= 0) write(target, "tabindex", "-1");
        }
      }
    };
    for (let branch: Element = root; branch !== document.body;) {
      const parent = branch.parentNode;
      const siblings = parent instanceof ShadowRoot ? parent.children : parent instanceof Element ? parent.children : [];
      for (const sibling of siblings) if (sibling !== branch) excludeSibling(sibling);
      if (parent instanceof ShadowRoot) branch = parent.host;
      else if (parent instanceof Element) branch = parent;
      else break;
    }
  }
  const changed = new Map<Node, Set<string>>();
  const observe = (records: MutationRecord[]) => {
    for (const record of records) {
      const names = changed.get(record.target) ?? new Set<string>();
      if (record.attributeName) names.add(record.attributeName);
      changed.set(record.target, names);
    }
  };
  const observer = new MutationObserver(observe);
  for (const { el } of owned) observer.observe(el, { attributes: true, attributeFilter: ["inert", "tabindex"] });
  return () => {
    observe(observer.takeRecords());
    observer.disconnect();
    for (const { el, name, before, value } of owned) {
      // A widget that changes this attribute owns its new value, including same-value
      // writes or removal. Only restore untouched writes made by this key handler.
      if (!changed.get(el)?.has(name) && el.getAttribute(name) === value) {
        if (before === null) el.removeAttribute(name);
        else el.setAttribute(name, before);
      }
    }
  };
}

function sameRadioGroup(a: Element | null, b: FocusTarget): boolean {
  return a instanceof HTMLInputElement && b instanceof HTMLInputElement && a.type === "radio" && b.type === "radio"
    && a.name !== "" && a.name === b.name && a.form === b.form && a.getRootNode() === b.getRootNode();
}

/** Use sequential tabindex order only for modal boundaries; interior movement stays native. */
function boundaryStops(root: HTMLElement): { targets: FocusTarget[]; implicitScrolls: Set<HTMLElement> } {
  const sequential = focusables(root);
  const sequentialTargets = new Set(sequential);
  const implicitScrolls = implicitScrollStops(root, sequential);
  const order = [...root.querySelectorAll("*")].filter(isFocusTarget)
    .filter((el) => sequentialTargets.has(el) || implicitScrolls.has(el as HTMLElement));
  const targets = order.filter((el) => {
    if (!(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name) return true;
    const tree = el.getRootNode();
    if (!(tree instanceof Document || tree instanceof ShadowRoot)) return true;
    const checked = [...tree.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')]
      .find((other) => other.name === el.name && other.form === el.form);
    // A native group can extend outside the modal through form=. Do not promote an
    // unchecked interior member when its checked peer is still keyboard-focusable.
    return !checked || checked === el || checked.tabIndex < 0 || !availableForFocus(checked, false);
  }).sort((a, b) => {
    // Implicit editing hosts and scroll containers participate in the native
    // zero-tabindex phase despite exposing -1 through the tabIndex property.
    const ai = isEditingHost(a) || implicitScrolls.has(a as HTMLElement) ? 0 : a.tabIndex;
    const bi = isEditingHost(b) || implicitScrolls.has(b as HTMLElement) ? 0 : b.tabIndex;
    if (ai === bi) return 0;
    if (ai === 0) return 1;
    if (bi === 0) return -1;
    return ai - bi;
  });
  return { targets, implicitScrolls };
}

/**
 * Hold focus inside `ref` while `active`. `initial` picks what gets focus first (a selector inside the dialog);
 * by default the first control, or the dialog itself when it has none ("self" always picks the dialog). Restores focus to the opener on close.
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, active: boolean, initial?: string, topDialog?: () => HTMLElement | undefined): void {
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const here = isFocusTarget(document.activeElement) ? document.activeElement : null;
    const focusAtStart = focusVersion;
    const enteredFrom = modalOpeners.get(root);
    const outside = lastOutside;
    // A child portal may already have taken autofocus before the parent effect.
    const top = topDialog?.();
    const child = top !== root ? top : undefined;
    let opener = [here, enteredFrom, child && modalOpeners.get(child), outside].find((target) =>
      target?.isConnected && !ownsFocus(root, target) && !child?.contains(target));
    if (opener) modalOpeners.set(root, opener);
    const resolveOpener = (dialogs: HTMLElement[]) => {
      // Resolve the original entry for each dialog before any effect can
      // overwrite it with a snapshot from the other portal.
      const recordedParent = (dialog: HTMLElement) => {
        const entry = pendingOpenings.get(dialog)?.enteredFrom;
        if (!entry) return undefined;
        return dialogs.find((other) => other !== dialog && other.contains(entry) && canOpenFrom(dialog, other));
      };
      const recordedChain = (dialog: HTMLElement) => {
        const chain: HTMLElement[] = [];
        const seen = new Set([dialog]);
        let parent = recordedParent(dialog);
        while (parent && !seen.has(parent)) {
          chain.push(parent);
          seen.add(parent);
          parent = recordedParent(parent);
        }
        return parent ? [] : chain;
      };
      const chain = recordedChain(root);
      const snapshotIsChild = opener && dialogs.some((other) =>
        other !== root && other.contains(opener!) && recordedChain(other).includes(root));
      const portalOf = (target: FocusTarget) => dialogs.find((other) =>
        other !== root && ownsFocus(other, target) && !canOpenFrom(root, other));
      if (enteredFrom?.isConnected && !ownsFocus(root, enteredFrom) && !portalOf(enteredFrom)
        && (chain.length || snapshotIsChild)) {
        opener = enteredFrom;
        modalOpeners.set(root, opener);
        return;
      }
      if (snapshotIsChild && opener && !portalOf(opener)) {
        // The parent had no recorded outside entry; its effect saw the child's
        // autofocus instead. Do not turn that inverse snapshot into an opener.
        opener = undefined;
        modalOpeners.delete(root);
        return;
      }
      // Both the effect snapshot and the recorded entry can be controls in
      // the same newly opened portal. Follow original entries, independent of
      // the order in which effects update modalOpeners.
      if (!opener || !portalOf(opener)) return;
      const seen = new Set<HTMLElement>();
      let source: FocusTarget | undefined = enteredFrom ?? opener;
      while (source) {
        const portal = portalOf(source);
        if (!portal || seen.has(portal)) break;
        seen.add(portal);
        source = pendingOpenings.get(portal)?.enteredFrom;
      }
      opener = [source, outside].find((target) =>
        target?.isConnected && !ownsFocus(root, target) && !portalOf(target));
      if (opener) modalOpeners.set(root, opener);
      else modalOpeners.delete(root);
    };
    if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
    const canKeepFocus = (target: Element) => {
      if (!ownsFocus(root, target)) return true;
      const modal = target.closest('[aria-modal="true"]');
      if (modal && modal !== root && !modal.contains(root)) return true;
      return isFocusTarget(target) && availableForFocus(target);
    };
    const refused = new WeakSet<FocusTarget>();
    const tryFocus = (target: FocusTarget, preventScroll = false) => {
      let redirected = false;
      const onFocus = (event: FocusEvent) => { if (event.target !== target) redirected = true; };
      document.addEventListener("focus", onFocus, true);
      try {
        target.focus({ preventScroll });
      } finally {
        document.removeEventListener("focus", onFocus, true);
      }
      const focused = document.activeElement;
      // A redirect can return focus to the element active before this attempt.
      // Focus handlers can also make a destination unavailable before returning.
      if (focused && focused !== document.body
        && (focused === target ? availableForFocus(target) : redirected && canKeepFocus(focused))) {
        refused.delete(target);
        return true;
      }
      refused.add(target);
      return false;
    };
    const focusInitial = (preferred?: FocusTarget, closing?: HTMLElement) => {
      const current = document.activeElement;
      if (isFocusTarget(current) && !closing?.contains(current) && ownsFocus(root, current)
        && current !== root && availableForFocus(current)) return true;
      // Explicit initial targets may have tabindex=-1 (for example a heading), but must still be available.
      const requested = initial && initial !== "self" ? root.querySelector<FocusTarget>(initial) : null;
      const list = initial === "self" ? [] : focusables(root);
      const candidates = [
        ...(preferred ? [preferred] : []),
        ...(requested ? [requested] : []),
        ...list.filter((el) => !el.hasAttribute("data-close")),
        ...list.filter((el) => el.hasAttribute("data-close")),
        root,
      ];
      for (const target of new Set(candidates)) {
        // Earlier focus handlers can move, hide, disable, or remove later candidates.
        if (!root.isConnected || !root.contains(target) || closing?.contains(target) || !availableForFocus(target)) continue;
        if (target !== root && target !== preferred && target !== requested && target.tabIndex < 0 && !isEditingHost(target)) continue;
        if (tryFocus(target, true)) return true;
      }
      return false;
    };
    dialogFocus.set(root, focusInitial);
    const open = () => {
      // A deliberate move can return to the element that was focused at registration.
      // Focus left on the body still needs the initial fallback.
      const current = document.activeElement;
      if (current && current !== document.body && (current !== here || focusVersion !== focusAtStart)
        && canKeepFocus(current)) return true;
      return focusInitial();
    };
    const opening: Opening = { topDialog, enteredFrom, resolveOpener, open };
    pendingOpenings.set(root, opening);
    // A child can unmount before the frame; remember the stack while its
    // ownership and DOM ancestry are still available.
    resolveOpenings();
    openingFrame ??= requestAnimationFrame(focusTopOpening);
    // Retry failed stops on each visit in case their focus handlers have changed.
    const focusInOrder = (list: FocusTarget[], reverse: boolean, start?: FocusTarget) => {
      const step = reverse ? -1 : 1;
      let index = start ? list.indexOf(start) : reverse ? list.length - 1 : 0;
      for (let count = 0; count < list.length; count++) {
        const target = list[index];
        // A failed attempt can change the remaining stops, including tabindex and radio groups.
        const eligible = count === 0 ? root.contains(target) && availableForFocus(target)
          : boundaryStops(root).targets.includes(target);
        if (eligible && tryFocus(target)) return;
        index = (index + step + list.length) % list.length;
      }
      if (root.isConnected) root.focus();
    };
    let restoreHidden: (() => void) | null = null;
    let nativeBoundary: { list: FocusTarget[]; reverse: boolean } | null = null;
    let restoreTimer: ReturnType<typeof setTimeout> | undefined;
    const restore = () => {
      clearTimeout(restoreTimer);
      restoreHidden?.();
      restoreHidden = null;
    };
    let nativeTabHeld = false;
    let boundaryKey: KeyboardEvent | null = null;
    const clearBoundary = () => { nativeBoundary = null; nativeTabHeld = false; boundaryKey = null; };
    const onKeyUp = () => { nativeTabHeld = false; };
    const onWindowBlur = () => {
      // A native media control at the document edge can Tab directly into browser
      // chrome without dispatching focusin. Contain only the in-flight Tab default,
      // never a later pointer/window change after its keyup or another key event.
      // Entering a contained iframe blurs this Window without leaving the dialog.
      // Keep its exit sentinel: child keyboard events cannot bubble to this Window.
      // Parent pointer/new-key intent and cleanup still discard it. Do not read the
      // frame document; opaque sandboxed and cross-origin frames use the same path.
      const target = document.activeElement;
      if (target instanceof HTMLIFrameElement && root.contains(target)) {
        nativeTabHeld = false;
        return;
      }
      const boundary = nativeTabHeld && !boundaryKey?.defaultPrevented
        && boundaryKey?.eventPhase === Event.NONE ? nativeBoundary : null;
      clearBoundary();
      if (boundary) focusInOrder(boundary.list, boundary.reverse);
    };
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!nativeBoundary || !isFocusTarget(target) || root.contains(target)) return;
      // A widget's synchronous focus() is intentional, including a handler that
      // cancels later in its callback. Native sequential focus runs after dispatch.
      if (boundaryKey?.defaultPrevented || boundaryKey?.eventPhase !== Event.NONE) {
        clearBoundary();
        return;
      }
      const modal = target.closest('[aria-modal="true"]');
      // Yield to a newly opened modal, not to the ancestor/portal parent whose
      // control native media navigation just reached while this dialog is active.
      const parentModal = opening.parent ?? opener?.closest('[aria-modal="true"]') ?? null;
      if (modal && modal !== parentModal && !modal.contains(root)) return;
      const { list, reverse } = nativeBoundary;
      // Native controls can own internal focus stops that are opaque to the document.
      // Contain their actual exit rather than intercepting their internal Tab movement.
      nativeBoundary = null;
      focusInOrder(list, reverse);
    };
    const ownsTab = () => {
      if (topDialog && topDialog() !== root) return false;
      const at = document.activeElement;
      const modal = at?.closest('[aria-modal="true"]');
      // A nested or portaled dialog owns its Tab, even when the parent has no usable controls.
      return !modal || !!at && root.contains(at) && (modal === root || !root.contains(modal));
    };
    const onCaptureKey = (e: KeyboardEvent) => {
      clearBoundary();
      if (e.key !== "Tab" || e.defaultPrevented || !ownsTab()) return;
      restore();
      // Prepare native containment before a widget can stop propagation. Do not
      // cancel or move focus here; target/document widgets retain first refusal.
      restoreHidden = excludeHiddenForTab(root);
      restoreTimer = setTimeout(restore, 0);
      const { targets: list } = boundaryStops(root);
      boundaryKey = e;
      nativeBoundary = { list, reverse: e.shiftKey };
      nativeTabHeld = true;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented || !ownsTab()) return;
      const at = document.activeElement;
      const { targets: list, implicitScrolls } = boundaryStops(root);
      if (!list.length) {
        e.preventDefault();
        root.focus();
        return;
      }
      const first = list[0], last = list[list.length - 1];
      nativeBoundary = { list, reverse: e.shiftKey };
      nativeTabHeld = true;
      // A media element's active internal control is not exposed through activeElement.
      // Let the browser traverse it; onFocusIn contains the exit from this modal.
      if (at instanceof HTMLMediaElement && at.controls) return;
      // A focused named radio represents its group even when none is checked.
      // Positive-tabindex containment must not insert its other members as stops.
      const sequential = list.filter((el) => el === at || !sameRadioGroup(at, el));
      const index = sequential.findIndex((el) => el === at);
      const next = index < 0 ? null : sequential[(index + (e.shiftKey ? -1 : 1) + sequential.length) % sequential.length];
      const crossesBoundary = e.shiftKey ? at === first || at === root : at === last;
      const positiveTransition = isFocusTarget(at) && next && (at.tabIndex > 0 || (e.shiftKey && next.tabIndex > 0));
      // The document's positive-tabindex phase can otherwise jump to a zero-indexed control
      // outside this modal. Contain that explicit ordering transition, not ordinary native Tab.
      if (next && implicitScrolls.has(next as HTMLElement)) {
        // Focus the browser-owned implicit scroll stop directly. Native Tab
        // would choose the same target, while direct focus keeps outside stops
        // from changing the modal's boundary order.
        e.preventDefault();
        focusInOrder(sequential, e.shiftKey, next);
      } else if (next instanceof HTMLIFrameElement) {
        // focus() on an iframe reaches its child BODY, not its first sequential
        // child. Let this trusted native Tab enter the opaque child document.
        // Sibling branches are masked only for this default action so the
        // browser's next stop remains within this modal in either direction.
        restore();
        restoreHidden = excludeHiddenForTab(root, true);
        restoreTimer = setTimeout(restore, 0);
      } else if (next && (refused.has(next) || positiveTransition)) {
        e.preventDefault();
        focusInOrder(sequential, e.shiftKey, next);
      } else if (!root.contains(at) || crossesBoundary || (at === root && refused.has(first))) {
        e.preventDefault();
        focusInOrder(list, e.shiftKey);
      }
    };
    // Window bubble runs after target and document-delegated widgets, regardless of registration order.
    // Clear the previous keyboard continuation before a widget handles any new input.
    // Native media can finish a focus transition after the keydown task has ended.
    window.addEventListener("keydown", onCaptureKey, true);
    window.addEventListener("pointerdown", clearBoundary, true);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("keydown", onKey);
    window.addEventListener("focusin", onFocusIn);
    return () => {
      pendingOpenings.delete(root);
      dialogFocus.delete(root);
      if (!pendingOpenings.size && openingFrame !== undefined) {
        cancelAnimationFrame(openingFrame);
        openingFrame = undefined;
      }
      modalOpeners.delete(root);
      window.removeEventListener("keydown", onCaptureKey, true);
      window.removeEventListener("pointerdown", clearBoundary, true);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focusin", onFocusIn);
      clearBoundary();
      restore();
      // Back to the opener, unless focus already went somewhere on purpose (a link that navigated, another dialog).
      const now = document.activeElement;
      if (!now || now === document.body || root.contains(now)) {
        // Simultaneous dialogs can share an outside opener. Save it for the
        // final dismissal, even if the closing child is still in the DOM.
        const parent = opening.parent;
        const remaining = topDialog ? topDialog() : parent?.isConnected && dialogFocus.has(parent) ? parent : undefined;
        if (remaining) dialogFocus.get(remaining)?.(opener && remaining.contains(opener) ? opener : undefined, root);
        else if (opener?.isConnected) opener.focus({ preventScroll: true });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ref, topDialog]);
}
