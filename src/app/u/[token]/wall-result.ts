import { readableWall } from "@/customer/studio/store";
import type { Stub } from "@/customer/studio/types";

type WallResult = { status: "success"; stubs: Stub[] } | { status: "error" } | { status: "missing" };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const optionalString = (v: unknown) => v === undefined || typeof v === "string";

/** Check the public projection before layout or rendering. An unreadable row makes the whole reply unusable. */
export function wallResult(reply: unknown): WallResult {
  if (!record(reply) || !readableWall(reply.stubs)) return { status: "error" };
  const safe = reply.stubs.every((s) => {
    const e = s.event;
    return s.versions.every((v) => ["researched", "letterpress", "risograph", "minimal", "classic"].includes(v.edition))
      && (s.personal.stubSize === undefined || record(s.personal.stubSize) && (s.personal.stubSize.orientation === "portrait" || s.personal.stubSize.orientation === "landscape"))
      && [e.subtitle, e.venue, e.city, e.dateISO, e.seat].every(optionalString)
      && e.facts.every((f) => record(f) && typeof f.id === "string" && typeof f.label === "string" && typeof f.value === "string" && typeof f.source === "string")
      && s.personal.hiddenFields.every((x) => typeof x === "string")
      && s.personal.friends.every((f) => record(f) && typeof f.name === "string")
      && optionalString(s.personal.note) && optionalString(s.personal.guestName)
      && (e.setlist === undefined || Array.isArray(e.setlist) && e.setlist.every((x) => record(x) && typeof x.title === "string"))
      && (e.cast === undefined || Array.isArray(e.cast) && e.cast.every((x) => record(x) && typeof x.name === "string"))
      && (e.programme === undefined || Array.isArray(e.programme) && e.programme.every((x) => typeof x === "string"))
      && (e.score === undefined || record(e.score) && Array.isArray(e.score.moments) && e.score.moments.every((x) => record(x) && typeof x.minute === "string" && typeof x.text === "string"));
  });
  return safe ? { status: "success", stubs: reply.stubs } : { status: "error" };
}

export function wallFailure(error: unknown): WallResult {
  return record(error) && error.status === 404 ? { status: "missing" } : { status: "error" };
}
