import { isRestrictedEvent, readManualFallback, type ManualFallback } from "@/customer/studio/research/access";
import { localCalendarDate } from "@/customer/studio/research/dates";

/** An editable hint from the link, never a verified event fact or a timestamp. */
export function seatGeekDateSuggestion(fallback: ManualFallback): string | undefined {
  if (fallback.provider !== "seatgeek") return;
  const normalized = readManualFallback(fallback);
  if (normalized?.provider !== "seatgeek") return;
  const url = new URL(normalized.url);
  if (url.port || !isRestrictedEvent(url)) return;

  // Only the city segment of /slug/city-date[-time]/category/id carries a date.
  // A date in /events/slug/id could simply be part of the name.
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 4 || url.pathname.match(/\d{4}-\d{2}-\d{2}/g)?.length !== 1) return;
  const date = parts[1].match(/-([1-9]\d{3}-\d{2}-\d{2})(?:-(?:0?[1-9]|1[0-2])(?:-[0-5]\d)?-(?:am|pm))?$/i)?.[1];
  return localCalendarDate(date);
}
