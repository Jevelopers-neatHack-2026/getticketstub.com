// These predicates run both in the browser journey and in its regression tests.
export function sameEditorSurface(doc, surface) {
  const deck = doc.querySelector('[data-deck]');
  return !!surface && surface.isConnected && !!deck && deck.closest('.desk-surface') === surface;
}

export function factsSheetOpen(doc) {
  return [...doc.querySelectorAll('[role="dialog"]:not([inert]):not([aria-hidden="true"])')].some((dialog) => {
    if (dialog.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
    const ids = (dialog.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
    const name = ids.map((id) => doc.getElementById(id)?.textContent?.trim() || '').join(' ').trim();
    return name === 'Facts' && dialog.contains(doc.activeElement);
  });
}

export function factsActionInRegion(doc, region, element) {
  if (!region?.contains(element) || element !== doc.activeElement) return false;
  if (!element.matches('button:enabled') || element.closest('[aria-disabled="true"]')) return false;
  if (!/^(Fix |Add |Remove from stub:)/.test(element.getAttribute('aria-label') || '')) return false;
  if (region.matches('[role="region"][aria-label="Facts"]')) return true;
  if (element.closest('[role="dialog"]') !== region || region.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const ids = (region.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
  return ids.map((id) => doc.getElementById(id)?.textContent?.trim() || '').join(' ').trim() === 'Facts';
}

// Use the same edge check before and after opening Facts and on the other pages.
function cutOffControls() {
  const out = [];
  for (const el of document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [role=radio], [role=switch], [role=slider]')) {
    if (el.closest('[data-cam-world], [inert], [hidden], [aria-hidden=true], [data-skip-cutoff]')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.pointerEvents === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > innerWidth + 1 || r.left < -1) {
      const name = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24);
      out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} ${Math.round(r.left)}..${Math.round(r.right)} ${name}`);
    }
  }
  return out.slice(0, 6);
}

export const cutOffJs = `(${cutOffControls.toString()})()`;

async function visibleFocus(element) {
  // IntersectionObserver accounts for the viewport and every clipping ancestor.
  const visible = await new Promise((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0);
    });
    observer.observe(element);
  });
  return visible && document.activeElement === element &&
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}

// A null result skips an unrelated stop. Either boolean ends the walk.
async function tabUntil(page, expression) {
  for (let i = 0; i < 90; i++) {
    await page.key('Tab');
    const result = await page.eval(expression);
    if (result !== null) return result;
  }
  return false;
}

export async function inspectOpenFacts(page) {
  // Let the sheet slide in or the panel expand before measuring its controls.
  await page.waitFor(`window.__factsRegion.getAnimations().every(a => a.playState !== 'running')`, 1000);
  const control = await tabUntil(page, `(() => {
    const e = document.activeElement;
    if (!(${factsActionInRegion.toString()})(document, window.__factsRegion, e)) return null;
    // Stop on the first fact action, even if a later one would be visible.
    return (${visibleFocus.toString()})(e);
  })()`);
  return { control, cutOff: await page.eval(cutOffJs) };
}

export function factsDismissed(doc, trigger, region, desktop) {
  if (!region) return false;
  if (desktop) {
    if (!trigger || trigger.getAttribute('aria-controls') !== region.id || trigger.getAttribute('aria-expanded') !== 'false') return false;
  } else {
    // The saved sheet may still be interactive even if aria-hidden removes it from the dialog list.
    if ([...doc.querySelectorAll('[role="dialog"]')].some(
      (dialog) => dialog !== region && !dialog.closest('[inert]') && dialog.getAttribute('aria-hidden') !== 'true',
    )) return false;
    if (!region.isConnected) return true;
  }
  if (region.closest('[inert]')) return true;
  for (let node = region; node; node = node.parentElement) {
    if (doc.defaultView.getComputedStyle(node).display === 'none') return true;
  }
  // Descendants can override inherited visibility and remain tabbable.
  return [region, ...region.querySelectorAll('*')].every(
    (node) => doc.defaultView.getComputedStyle(node).visibility === 'hidden',
  );
}

export function factsFocusReturned(doc, trigger) {
  return !!trigger && doc.activeElement === trigger;
}

export function continueAfterFacts(page) {
  return tabUntil(page, `(async () => {
    const e = document.activeElement;
    // A later valid stop must never mask focus entering the dismissed panel or sheet.
    if (window.__factsRegion?.contains(e)) return false;
    if (!e || e.tagName !== 'BUTTON' || /^Facts/.test(e.textContent.trim())) return null;
    if (!e.closest('figure[data-edition], [aria-label="Inspector"], [aria-label="Print your stub"]')) return null;
    return await (${visibleFocus.toString()})(e) ? true : null;
  })()`);
}
