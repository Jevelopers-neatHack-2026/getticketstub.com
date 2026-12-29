const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Verify a Gregorian YYYY-MM-DD calendar date (rejects Feb 30, month 13, etc.). */
export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function formatCalendarDate(year: number, month: number, day: number): string | undefined {
  return isValidCalendarDate(year, month, day) ? `${year}-${pad2(month)}-${pad2(day)}` : undefined;
}

/** Validate an IANA time zone identifier. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Format an instant into YYYY-MM-DD in the given IANA time zone. */
export function localDateInTimeZone(isoInstant: string, timeZone: string): string | undefined {
  if (!isValidTimeZone(timeZone)) return undefined;
  const ms = Date.parse(isoInstant);
  if (!Number.isFinite(ms)) return undefined;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  return year && month && day ? `${year}-${month}-${day}` : undefined;
}

const SCHEMA_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

/**
 * Extract a local YYYY-MM-DD calendar date from a schema.org date/datetime string.
 * When `timeZone` is supplied and the timestamp is UTC (`Z` or `+00:00`/`+0000`),
 * convert the instant into that IANA time zone instead of slicing the UTC date.
 * Set `convertOffsets` to also convert timestamps with nonzero offsets.
 */
export function localCalendarDate(value: unknown, timeZone?: string, options?: { convertOffsets?: boolean }): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = SCHEMA_DATE_RE.exec(value.trim());
  if (!match) return undefined;
  const [, y, m, d, offset] = match;
  const calendar = formatCalendarDate(Number(y), Number(m), Number(d));
  if (!calendar) return undefined;
  if (timeZone && offset && (options?.convertOffsets || offset === "Z" || /^[+-]00:?00$/.test(offset))) {
    // Normalize compact offsets for Date.parse across runtimes.
    const normalized = value.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    return localDateInTimeZone(normalized, timeZone) ?? calendar;
  }
  return calendar;
}

const monthIndex = (token: string): number => MONTHS.indexOf(token.slice(0, 3).toLowerCase()) + 1;

export interface GuessedDateRange {
  startISO: string;
  endISO?: string;
}

/**
 * Guess a start date (and optional end date) from visible title/description text.
 * Supports ISO ranges, English month ranges ("July 13–19, 2026", "13–19 Jul 2026",
 * "July 13 – August 2, 2026", "December 31, 2026 – January 2, 2027"),
 * European dotted ranges ("15. - 18.10.2026"), and single dates.
 */
export function guessDateRangeFromText(text: string): GuessedDateRange | undefined {
  // 1. ISO date or ISO range ("2026-10-15 – 2026-10-18")
  const isoRange = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\s*[–—-]\s*(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoRange) {
    const startISO = formatCalendarDate(Number(isoRange[1]), Number(isoRange[2]), Number(isoRange[3]));
    const endISO = formatCalendarDate(Number(isoRange[4]), Number(isoRange[5]), Number(isoRange[6]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }
  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const startISO = formatCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (startISO) return { startISO };
  }

  // Both endpoints must be adjacent to the range separator, not merely dates in the same text.
  const explicitMdy = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\s*[–—-]\s*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i);
  if (explicitMdy) {
    const startISO = formatCalendarDate(Number(explicitMdy[3]), monthIndex(explicitMdy[1]), Number(explicitMdy[2]));
    const endISO = formatCalendarDate(Number(explicitMdy[6]), monthIndex(explicitMdy[4]), Number(explicitMdy[5]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }
  const explicitDmy = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+(20\d{2})\s*[–—-]\s*(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+(20\d{2})\b/i);
  if (explicitDmy) {
    const startISO = formatCalendarDate(Number(explicitDmy[3]), monthIndex(explicitDmy[2]), Number(explicitDmy[1]));
    const endISO = formatCalendarDate(Number(explicitDmy[6]), monthIndex(explicitDmy[5]), Number(explicitDmy[4]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }

  // 2. Same-month English ranges: "July 13–19, 2026" or "13–19 July 2026"
  const mdyRange = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*[–—-]\s*(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i);
  if (mdyRange) {
    const mo = monthIndex(mdyRange[1]);
    const startISO = formatCalendarDate(Number(mdyRange[4]), mo, Number(mdyRange[2]));
    const endISO = formatCalendarDate(Number(mdyRange[4]), mo, Number(mdyRange[3]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }
  const dmyRange = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*[–—-]\s*(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+(20\d{2})\b/i);
  if (dmyRange) {
    const mo = monthIndex(dmyRange[3]);
    const startISO = formatCalendarDate(Number(dmyRange[4]), mo, Number(dmyRange[1]));
    const endISO = formatCalendarDate(Number(dmyRange[4]), mo, Number(dmyRange[2]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }

  // 3. Cross-month English ranges: "July 28 – August 2, 2026" or "28 Jul – 2 Aug 2026"
  const crossMdy = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*[–—-]\s*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i);
  if (crossMdy) {
    const startISO = formatCalendarDate(Number(crossMdy[5]), monthIndex(crossMdy[1]), Number(crossMdy[2]));
    const endISO = formatCalendarDate(Number(crossMdy[5]), monthIndex(crossMdy[3]), Number(crossMdy[4]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }
  const crossDmy = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*[–—-]\s*(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+(20\d{2})\b/i);
  if (crossDmy) {
    const startISO = formatCalendarDate(Number(crossDmy[5]), monthIndex(crossDmy[2]), Number(crossDmy[1]));
    const endISO = formatCalendarDate(Number(crossDmy[5]), monthIndex(crossDmy[4]), Number(crossDmy[3]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }

  // 4. Dotted European ranges: "15. - 18.10.2026" or "15.10. - 18.10.2026"
  const dotSameMonth = text.match(/\b(\d{1,2})\.\s*[–—-]\s*(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  if (dotSameMonth) {
    const startISO = formatCalendarDate(Number(dotSameMonth[4]), Number(dotSameMonth[3]), Number(dotSameMonth[1]));
    const endISO = formatCalendarDate(Number(dotSameMonth[4]), Number(dotSameMonth[3]), Number(dotSameMonth[2]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }
  const dotCrossMonth = text.match(/\b(\d{1,2})\.(\d{1,2})\.\s*[–—-]\s*(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  if (dotCrossMonth) {
    const startISO = formatCalendarDate(Number(dotCrossMonth[5]), Number(dotCrossMonth[2]), Number(dotCrossMonth[1]));
    const endISO = formatCalendarDate(Number(dotCrossMonth[5]), Number(dotCrossMonth[4]), Number(dotCrossMonth[3]));
    if (startISO) return { startISO, endISO: endISO && endISO > startISO ? endISO : undefined };
  }

  // 5. Single named-month dates: "15 Oct 2026" / "Oct 15, 2026"
  const m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+(20\d{2})\b/i);
  if (m) {
    const startISO = formatCalendarDate(Number(m[3]), monthIndex(m[2]), Number(m[1]));
    if (startISO) return { startISO };
  }
  const m2 = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i);
  if (m2) {
    const startISO = formatCalendarDate(Number(m2[3]), monthIndex(m2[1]), Number(m2[2]));
    if (startISO) return { startISO };
  }

  // 6. Single dotted European date: "15.10.2026"
  const dotSingle = text.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  if (dotSingle) {
    const startISO = formatCalendarDate(Number(dotSingle[3]), Number(dotSingle[2]), Number(dotSingle[1]));
    if (startISO) return { startISO };
  }

  return undefined;
}
