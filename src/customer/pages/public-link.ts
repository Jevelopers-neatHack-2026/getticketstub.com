import type { DesignVersion, EventData, Fact, OwnAssetRecord, Stub } from "@/customer/studio/types";
import { validateTypographySettings } from "@/customer/studio/stub/fonts";

// Keep this browser-side allowlist aligned with server/project.ts. A link is readable by its holder.
const str = (v: unknown, max = 500): string | undefined => typeof v === "string" ? v.slice(0, max) : undefined;
const num = (v: unknown): number | undefined => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const strs = (v: unknown, max: number): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max).map(x => x.slice(0, 200)) : [];
const choice = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(v as T) ? v as T : fallback;

function fact(f: Fact): Fact {
  return {
    id: str(f.id, 128) ?? "", ...(typeof f.clientEntityKey === "string" && /^ce_[a-zA-Z0-9-]{1,80}$/.test(f.clientEntityKey) ? { clientEntityKey: f.clientEntityKey } : {}),
    label: str(f.label, 200) ?? "", value: str(f.value, 500) ?? "", source: str(f.source, 200) ?? "",
    ...(str(f.sourceUrl) ? { sourceUrl: str(f.sourceUrl) } : {}), confidence: num(f.confidence) ?? 0,
    ...(Array.isArray(f.alternatives) ? { alternatives: strs(f.alternatives, 10) } : {}),
    provenance: choice(f.provenance, ["live", "sandbox", "simulated", "estimated", "pending", "customer"], "pending"), ...(f.kept === true ? { kept: true } : {}),
  };
}
function event(e: EventData): EventData {
  const out: EventData = { type: choice(e?.type, ["concert", "game", "show", "generic"], "generic"), title: str(e?.title, 300) ?? "", facts: Array.isArray(e?.facts) ? e.facts.slice(0, 200).filter(f => f && typeof f === "object").map(fact) : [] };
  for (const k of ["subtitle", "venue", "city", "dateISO", "seat", "sourceUrl"] as const) { const v = str(e?.[k]); if (v !== undefined) out[k] = v; }
  if (Array.isArray(e?.setlist)) out.setlist = e.setlist.slice(0, 200).filter(x => x && typeof x === "object").map(x => ({ title: str(x.title, 200) ?? "", ...(x.starred === true ? { starred: true } : {}) }));
  if (Array.isArray(e?.cast)) out.cast = e.cast.slice(0, 200).filter(x => x && typeof x === "object").map(x => ({ name: str(x.name, 200) ?? "", ...(x.starred === true ? { starred: true } : {}) }));
  if (Array.isArray(e?.programme)) out.programme = strs(e.programme, 200);
  if (e?.score && typeof e.score === "object") { const s = e.score; out.score = { home: str(s.home, 100) ?? "", away: str(s.away, 100) ?? "", homeScore: num(s.homeScore) ?? 0, awayScore: num(s.awayScore) ?? 0, moments: Array.isArray(s.moments) ? s.moments.slice(0, 200).filter(m => m && typeof m === "object").map(m => ({ minute: str(m.minute, 20) ?? "", text: str(m.text, 300) ?? "", ...(m.starred === true ? { starred: true } : {}) })) : [] }; }
  return out;
}
function version(v: DesignVersion): DesignVersion {
  const a = v.art;
  const src = typeof a.src === "string" && /^(\/api\/files\/|\/brand\/|https:\/\/)/.test(a.src) ? a.src : undefined;
  return { id: str(v.id, 128) ?? "", edition: choice(v.edition, ["classic", "letterpress", "risograph", "minimal", "researched"], "classic"), art: {
    kind: src ? choice(a.kind, ["image", "procedural"], "procedural") : "procedural", ...(src ? { src } : {}), seed: num(a.seed) ?? 0,
    ...(str(a.vibe, 120) ? { vibe: str(a.vibe, 120) } : {}), provenance: choice(a.provenance, ["live", "sandbox", "simulated", "estimated", "pending", "customer"], "pending"),
    ...(str(a.assetId, 128) ? { assetId: str(a.assetId, 128) } : {}), ...(num(a.assetVersion) !== undefined ? { assetVersion: num(a.assetVersion) } : {}), ...(a.unavailable === true ? { unavailable: true } : {}),
  }, createdAt: str(v.createdAt, 40) ?? "" };
}

/** Project the selected design, never its private history or unrelated uploads. */
export function publicLinkStub(s: Stub): Stub {
  const candidates = Array.isArray(s.versions) ? s.versions.filter(v => v && typeof v === "object" && v.art && typeof v.art === "object") : [];
  const chosen = candidates.find(v => v.id === s.currentVersionId) ?? candidates[0];
  const versions = chosen ? [version(chosen)] : [];
  const currentVersionId = versions[0]?.id ?? "";
  const p = s.personal;
  const typo = p?.typography && versions.length ? validateTypographySettings(p.typography, { versions, currentVersionId, personal: { stubSize: p.stubSize } } as Pick<Stub, "versions" | "currentVersionId" | "personal">) : null;
  const placement = p?.assetOverlay;
  const asset = Array.isArray(s.ownAssets) && placement ? s.ownAssets.find(a => a && a.id === placement.assetId && a.status === "active" && typeof a.src === "string" && /^(\/api\/files\/|\/brand\/)/.test(a.src)) : undefined;
  let publicAsset: OwnAssetRecord | undefined;
  if (asset) publicAsset = { id: str(asset.id, 128) ?? "", version: num(asset.version) ?? 1, assetHash: str(asset.assetHash, 128) ?? "", name: str(asset.name, 120) ?? "asset", mime: choice(asset.mime, ["image/png", "image/jpeg", "image/webp"], "image/png"), width: num(asset.width) ?? 64, height: num(asset.height) ?? 64, bytes: num(asset.bytes) ?? 0, hasTransparency: asset.hasTransparency === true, src: asset.src, origin: "user_provided", usagePermission: { granted: asset.usagePermission?.granted === true, ownerDeclaredRights: asset.usagePermission?.ownerDeclaredRights === true, scope: asset.usagePermission?.scope === "organizer_event" ? "organizer_event" : "personal_stub", recordedAt: str(asset.usagePermission?.recordedAt, 40) ?? "", generativeRefAllowed: false }, lowPrintRes: asset.lowPrintRes === true, status: "active", createdAt: str(asset.createdAt, 40) ?? "" };
  const overlay = publicAsset && placement?.crop ? { assetId: publicAsset.id, assetVersion: num(placement.assetVersion) ?? 1, assetHash: str(placement.assetHash, 128) ?? "", role: choice(placement.role, ["artwork", "background", "overlay"], "overlay"), xPct: num(placement.xPct) ?? 50, yPct: num(placement.yPct) ?? 50, scalePct: num(placement.scalePct) ?? 100, crop: { mode: choice(placement.crop.mode, ["contain", "cover", "crop"], "contain"), x: num(placement.crop.x) ?? 50, y: num(placement.crop.y) ?? 50, zoom: num(placement.crop.zoom) ?? 100 } } : undefined;
  return { id: str(s.id, 128) ?? "", createdAt: str(s.createdAt, 40) ?? "", event: event(s.event), versions, currentVersionId,
    personal: { titleFont: ([0, 1, 2, 3] as const).find(n => n === p?.titleFont) ?? 0, titleColor: /^#[0-9a-fA-F]{3,8}$/.test(String(p?.titleColor)) ? p.titleColor : "#000000", foilTitle: p?.foilTitle === true, hiddenFields: strs(p?.hiddenFields, 50), friends: [], ...(str(p?.guestName, 120) ? { guestName: str(p?.guestName, 120) } : {}), ...(typo?.ok ? { typography: typo.typography } : {}), ...(overlay ? { assetOverlay: overlay } : {}) },
    material: choice(s.material, ["digital", "card", "print", "framed"], "digital"), finish: choice(s.finish, ["matte", "foil", "holo"], "matte"), torn: s.torn === true, wallAngle: num(s.wallAngle) ?? 0, ...(num(s.wallX) !== undefined ? { wallX: num(s.wallX) } : {}), ...(num(s.wallY) !== undefined ? { wallY: num(s.wallY) } : {}), photos: [], ...(publicAsset ? { ownAssets: [publicAsset] } : {}), ...(num(s.updatedAt) !== undefined ? { updatedAt: num(s.updatedAt) } : {}) };
}
