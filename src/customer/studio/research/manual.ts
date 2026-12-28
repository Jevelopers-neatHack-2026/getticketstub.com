import type { EventData, Fact } from "../types";

export const MANUAL_LIMITS = { title: 200, venue: 200, city: 100 } as const;
export interface ManualDetails { title: string; dateISO: string; venue: string; city: string }

export type ManualField = keyof ManualDetails;
export type ManualErrors = Partial<Record<ManualField, string>>;

/** Shared client/server validation. No date rollover or silently truncated customer input. */
export function validateManualDetails(value: unknown): { details?: ManualDetails; errors: ManualErrors } {
  const errors: ManualErrors = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return { errors };
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => !["title", "dateISO", "venue", "city"].includes(k))) return { errors };
  const out = { title: "", dateISO: "", venue: "", city: "" };
  for (const key of ["title", "venue", "city"] as const) {
    const text = v[key] ?? "";
    const label = key === "title" ? "Event name" : key === "venue" ? "Venue" : "City";
    if (typeof text !== "string" || /[\x00-\x1f\x7f]/.test(text)) errors[key] = `${label} must be plain text without control characters.`;
    else if (text.length > MANUAL_LIMITS[key]) errors[key] = `${label} must be ${MANUAL_LIMITS[key]} characters or fewer.`;
    else if (key === "title" && !text.trim()) errors[key] = "Enter an event name.";
    else out[key] = text.trim();
  }
  if (typeof v.dateISO !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(v.dateISO)) errors.dateISO = "Enter a valid event date.";
  else {
    const date = new Date(`${v.dateISO}T12:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== v.dateISO) errors.dateISO = "Enter a valid event date.";
    else out.dateISO = v.dateISO;
  }
  return Object.keys(errors).length ? { errors } : { details: out, errors };
}

export function readManualDetails(value: unknown): ManualDetails | undefined {
  return validateManualDetails(value).details;
}

export function eventFromManual(details: ManualDetails, sourceUrl?: string): EventData {
  const fact = (id: string, value: string): Fact => ({ id, label: value, value, source: "Entered by you", provenance: "customer", confidence: 1, kept: id === "date" });
  return {
    type: "generic", title: details.title, dateISO: details.dateISO,
    ...(details.venue ? { venue: details.venue } : {}), ...(details.city ? { city: details.city } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    facts: [fact("date", details.dateISO), ...(details.venue ? [fact("venue", details.venue)] : []), ...(details.city ? [fact("city", details.city)] : [])],
  };
}
