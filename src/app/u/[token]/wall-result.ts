import { readableWall } from "@/customer/studio/store";
import { validateTypographySettings } from "@/customer/studio/stub/fonts";
import { isValidStubSizeSpec } from "@/customer/studio/stub/sizes";
import { currentVersion, EDITIONS, type Stub } from "@/customer/studio/types";

type WallResult = { status: "success"; stubs: Stub[] } | { status: "error" } | { status: "missing" };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const optionalString = (v: unknown) => v === undefined || typeof v === "string";

// Weather attribution uses the correction target and undo chain, including on legacy links.
function readableCorrections(history: unknown): boolean {
  return history === undefined || Array.isArray(history) && history.every((entry) =>
    record(entry) && typeof entry.id === "string" && typeof entry.factId === "string"
    && optionalString(entry.clientEntityKey)
    && (entry.unresolvedIdentity === undefined || entry.unresolvedIdentity === true)
    && (entry.kind === "correct" || entry.kind === "confirm" || entry.kind === "undo" && typeof entry.undoes === "string"));
}

/** Check the public projection before layout or rendering. An unreadable row makes the whole reply unusable. */
export function wallResult(reply: unknown): WallResult {
  if (!record(reply) || !readableWall(reply.stubs)) return { status: "error" };
  const safe = reply.stubs.every((s) => {
    const e = s.event;
    const overlay = s.personal.assetOverlay;
    return readableCorrections(s.corrections)
      && [s.wallX, s.wallY, s.wallAngle].every((value) => value === undefined || finite(value))
      && optionalString(s.finish) && optionalString(s.personal.titleColor)
      && (s.personal.titleFont === undefined || [0, 1, 2, 3].includes(s.personal.titleFont))
      && (s.ownAssets === undefined || Array.isArray(s.ownAssets) && s.ownAssets.every((a) => record(a) && typeof a.id === "string" && typeof a.status === "string" && typeof a.src === "string" && typeof a.name === "string"))
      && (overlay === undefined || record(overlay) && typeof overlay.assetId === "string" && ["artwork", "background", "overlay"].includes(overlay.role as string)
        && [overlay.xPct, overlay.yPct, overlay.scalePct].every(finite) && record(overlay.crop)
        && ["contain", "cover", "crop"].includes(overlay.crop.mode as string) && [overlay.crop.x, overlay.crop.y, overlay.crop.zoom].every(finite))
      && EDITIONS.includes(currentVersion(s).edition)
      && (s.personal.stubSize === undefined || isValidStubSizeSpec(s.personal.stubSize))
      && (s.personal.typography === undefined || validateTypographySettings(s.personal.typography, s, { clampSizes: true }).ok)
      && (e.type === undefined || ["concert", "game", "show", "generic"].includes(e.type))
      && [e.subtitle, e.venue, e.city, e.dateISO, e.seat].every(optionalString)
      && e.facts.every((f) => record(f) && typeof f.id === "string" && typeof f.label === "string" && typeof f.value === "string" && typeof f.source === "string")
      && s.personal.hiddenFields.every((x) => typeof x === "string")
      && s.personal.friends.every((f) => record(f) && typeof f.name === "string")
      && optionalString(s.personal.note) && optionalString(s.personal.guestName)
      && (e.setlist === undefined || Array.isArray(e.setlist) && e.setlist.every((x) => record(x) && typeof x.title === "string"))
      && (e.cast === undefined || Array.isArray(e.cast) && e.cast.every((x) => record(x) && typeof x.name === "string"))
      && (e.programme === undefined || Array.isArray(e.programme) && e.programme.every((x) => typeof x === "string"))
      && (e.score === undefined || record(e.score) && finite(e.score.homeScore) && finite(e.score.awayScore) && Array.isArray(e.score.moments) && e.score.moments.every((x) => record(x) && typeof x.minute === "string" && typeof x.text === "string"));
  });
  if (!safe) return { status: "error" };
  const stubs = reply.stubs.map((row) => {
    const s = { ...row, versions: row.versions.filter((v) => EDITIONS.includes(v.edition)) };
    if (s.personal.typography === undefined) return s;
    const typography = validateTypographySettings(s.personal.typography, s, { clampSizes: true });
    return typography.ok ? { ...s, personal: { ...s.personal, typography: typography.typography } } : s;
  });
  return { status: "success", stubs };
}

export function wallFailure(error: unknown): WallResult {
  return record(error) && error.status === 404 ? { status: "missing" } : { status: "error" };
}
