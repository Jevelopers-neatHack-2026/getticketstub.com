// These predicates run both in the browser journey and in its regression tests.
export function factsSheetOpen(doc) {
  return [...doc.querySelectorAll('[role="dialog"]:not([inert]):not([aria-hidden="true"])')].some((dialog) => {
    if (dialog.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
    const ids = (dialog.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
    const name = ids.map((id) => doc.getElementById(id)?.textContent?.trim() || '').join(' ').trim();
    return name === 'Facts' && dialog.contains(doc.activeElement);
  });
}

export function factsActionInSheet(doc, element) {
  const dialog = element.closest('[role="dialog"]:not([inert]):not([aria-hidden="true"])');
  if (!dialog || !dialog.contains(doc.activeElement)) return false;
  const ids = (dialog.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
  const name = ids.map((id) => doc.getElementById(id)?.textContent?.trim() || '').join(' ').trim();
  return name === 'Facts' && element.tagName === 'BUTTON' && /^(Fix |Add |Remove from stub:)/.test(element.getAttribute('aria-label') || '');
}

export function factsPanelDismissed(doc, trigger, region) {
  if (!trigger || !region || trigger.getAttribute('aria-controls') !== region.id || trigger.getAttribute('aria-expanded') !== 'false') return false;
  const style = doc.defaultView.getComputedStyle(region);
  return !!region.closest('[inert], [hidden], [aria-hidden="true"]') || style.display === 'none' || style.visibility === 'hidden';
}

export function factsFocusReturned(doc, trigger) {
  return !!trigger && doc.activeElement === trigger;
}
