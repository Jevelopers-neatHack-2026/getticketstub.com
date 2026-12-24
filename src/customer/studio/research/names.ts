// Tested ticketer boilerplate cleanup rules.
// Keep rules narrow so legitimate event titles containing "Tickets" or "|" stay intact.

const PREFIX_RULES: readonly RegExp[] = [
  /^Tickets\s+for\s+/i,
  /^Select\s+tickets\s*[–—\-:]\s*/i,
];

const SUFFIX_RULES: readonly RegExp[] = [
  /\s*[·•]\s*Luma\s*$/i,
  /\s*\|\s*TicketWeb(?:\s+[–—-].*)?$/i,
];

/** Strip known ticketer prefixes and suffixes without damaging ordinary event titles. */
export function cleanEventName(raw: string): string {
  let value = raw.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const rule of PREFIX_RULES) {
      const next = value.replace(rule, "").trim();
      if (next && next !== value) {
        value = next;
        changed = true;
      }
    }
    for (const rule of SUFFIX_RULES) {
      const next = value.replace(rule, "").trim();
      if (next && next !== value) {
        value = next;
        changed = true;
      }
    }
  }
  return value;
}

/** Clean an HTML `<title>` / `og:title` fallback by stripping boilerplate first, then splitting on title separators. */
export function cleanTitleFallback(raw: string): string {
  const cleaned = cleanEventName(raw);
  const head = cleaned.split(/\s[|·•–—-]\s/)[0]?.trim();
  return cleanEventName(head || cleaned) || raw.trim();
}
