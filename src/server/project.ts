import "server-only";
import { isFactEligible } from "@/customer/studio/facts/inclusion";
import { publicFactDefaults } from "@/customer/studio/facts/public";
import { EDITIONS } from "@/customer/studio/types";
import { publicVersionHistory, uniquePublicVersions } from "@/customer/studio/versions/public-history";
import { validateTypographySettings } from "@/customer/studio/stub/fonts";
import { isValidStubSizeSpec, presetSizeSpec, validateCustomSize } from "@/customer/studio/stub/sizes";
import type { DesignVersion, EventData, Fact, OwnAssetRecord, Stub } from "@/customer/studio/types";

// Public projections. A share link or a public wall is readable by anyone holding the URL, so what they
// see is rebuilt from a whitelist of fields on the way in and again on the way out (old rows were stored
// whole). Guest lists, notes, photos, the claim set id and anything we add to Stub later stay out unless
// someone lists them here.

const str = (v: unknown, max = 500): string | undefined => (typeof v === "string" ? v.slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strs = (v: unknown, max = 100): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max).map((x) => x.slice(0, 200)) : []);

function fact(f: Fact): Fact {
  return {
    id: String(f.id).slice(0, 128),
    // App-owned share DTO retains display identity, never a canonical fact ID.
    ...(typeof f.clientEntityKey === "string" && /^ce_[a-zA-Z0-9-]{1,80}$/.test(f.clientEntityKey) ? { clientEntityKey: f.clientEntityKey } : {}),
    label: String(f.label ?? "").slice(0, 200),
    value: String(f.value ?? "").slice(0, 500),
    source: String(f.source ?? "").slice(0, 200),
    ...(str(f.sourceUrl) ? { sourceUrl: str(f.sourceUrl) } : {}),
    ...publicFactDefaults(f),
    ...(Array.isArray(f.alternatives) ? { alternatives: strs(f.alternatives, 10) } : {}),
    ...(f.kept ? { kept: true } : {}),
  };
}

function projectEvent(stub: Stub) {
  const e = stub.event;
  // Bound hides by the projected rows and groups, regardless of stale references or order.
  const hidden = new Set(Array.isArray(stub.personal?.hiddenFields) ? stub.personal.hiddenFields : []);
  const displayHidden = new Set(["title", "subtitle", "facts", "art", "date", "city", "venue", "seat"].filter(key => hidden.has(key)));
  const safeEvent = e && typeof e === "object" ? e : ({ type: "generic", title: "", facts: [] } as EventData);
  // Eligibility checks the active value per row. A malformed answer cannot invalidate its siblings.
  const originalFacts = Array.isArray(safeEvent.facts) ? safeEvent.facts.filter((x): x is Fact => !!x && typeof x === "object") : [];
  const originalStub = { ...stub, event: { ...safeEvent, facts: originalFacts } };
  const out: EventData = {
    type: safeEvent.type,
    title: String(safeEvent.title ?? "").slice(0, 300),
    facts: (Array.isArray(safeEvent.facts) ? safeEvent.facts.slice(0, 200).filter((x): x is Fact => !!x && typeof x === "object") : []).map((original) => {
      const projected = fact(original);
      if (hidden.has(original.id) || (original.clientEntityKey && hidden.has(original.clientEntityKey))) {
        displayHidden.add(projected.clientEntityKey ?? projected.id);
      }
      // Check the original value and identity before the public fields are truncated.
      if (original.provenance === "pending" && typeof original.value === "string" && typeof (original.clientEntityKey ?? original.id) === "string" && isFactEligible(originalStub, original)) {
        projected.provenance = "customer";
        projected.source = "Customer";
        delete projected.sourceUrl;
      }
      return projected;
    }),
  };
  for (const k of ["subtitle", "venue", "city", "dateISO", "seat", "sourceUrl"] as const) {
    const v = str(safeEvent[k]);
    if (v !== undefined) out[k] = v;
  }
  if (Array.isArray(safeEvent.setlist)) {
    out.setlist = safeEvent.setlist
      .slice(0, 200)
      .filter((s): s is NonNullable<EventData["setlist"]>[number] => !!s && typeof s === "object")
      .map((s) => ({ title: String(s.title ?? "").slice(0, 200), ...(s.starred ? { starred: true } : {}) }));
  }
  if (Array.isArray(safeEvent.cast)) {
    out.cast = safeEvent.cast
      .slice(0, 200)
      .filter((s): s is NonNullable<EventData["cast"]>[number] => !!s && typeof s === "object")
      .map((s) => ({ name: String(s.name ?? "").slice(0, 200), ...(s.starred ? { starred: true } : {}) }));
  }
  if (Array.isArray(safeEvent.programme)) out.programme = strs(safeEvent.programme, 200);
  if (safeEvent.score && typeof safeEvent.score === "object") {
    const sc = safeEvent.score;
    out.score = {
      home: String(sc.home ?? "").slice(0, 100),
      away: String(sc.away ?? "").slice(0, 100),
      homeScore: num(sc.homeScore) ?? 0,
      awayScore: num(sc.awayScore) ?? 0,
      moments: Array.isArray(sc.moments)
        ? sc.moments
            .slice(0, 200)
            .filter((m) => !!m && typeof m === "object")
            .map((m) => ({ minute: String(m.minute ?? "").slice(0, 20), text: String(m.text ?? "").slice(0, 300), ...(m.starred ? { starred: true } : {}) }))
        : [],
    };
  }
  return { displayEvent: out, hiddenFields: [...displayHidden] };
}

function version(v: DesignVersion): DesignVersion {
  const a = v.art;
  // Art is a stored file, a bundled image or a procedural seed. Never an inline data URL.
  const src = typeof a.src === "string" && /^(\/api\/files\/|\/brand\/|https:\/\/)/.test(a.src) ? a.src : undefined;
  return {
    id: v.id,
    ...(typeof v.parentId === "string" ? { parentId: v.parentId } : {}),
    edition: v.edition,
    art: {
      kind: src ? a.kind : "procedural",
      ...(src ? { src } : {}),
      seed: num(a.seed) ?? 0,
      ...(str(a.vibe, 120) ? { vibe: str(a.vibe, 120) } : {}),
      provenance: a.provenance,
      ...(str(a.assetId, 128) ? { assetId: str(a.assetId, 128) } : {}),
      ...(num(a.assetVersion) !== undefined ? { assetVersion: num(a.assetVersion) } : {}),
      ...(a.unavailable === true ? { unavailable: true } : {}),
    },
    createdAt: String(v.createdAt ?? "").slice(0, 40),
  };
}

function publicOwnAsset(a: OwnAssetRecord): OwnAssetRecord | null {
  if (a.status !== "active") return null;
  const src = typeof a.src === "string" && /^(\/api\/files\/|\/brand\/)/.test(a.src) ? a.src : undefined;
  if (!src) return null;
  return {
    id: String(a.id).slice(0, 128),
    version: num(a.version) ?? 1,
    assetHash: String(a.assetHash ?? "").slice(0, 128),
    name: String(a.name ?? "asset").slice(0, 120),
    mime: a.mime,
    width: num(a.width) ?? 64,
    height: num(a.height) ?? 64,
    bytes: num(a.bytes) ?? 0,
    hasTransparency: a.hasTransparency === true,
    src,
    origin: "user_provided",
    usagePermission: {
      granted: a.usagePermission?.granted === true,
      ownerDeclaredRights: a.usagePermission?.ownerDeclaredRights === true,
      scope: a.usagePermission?.scope === "organizer_event" ? "organizer_event" : "personal_stub",
      recordedAt: String(a.usagePermission?.recordedAt ?? "").slice(0, 40),
      generativeRefAllowed: false,
    },
    lowPrintRes: a.lowPrintRes === true,
    status: "active",
    createdAt: String(a.createdAt ?? "").slice(0, 40),
  };
}

function publicSize(size: unknown) {
  if (!isValidStubSizeSpec(size)) return undefined;
  const { widthIn, heightIn, orientation, perforation } = size;
  if (size.kind === "preset" && size.presetId) {
    const preset = presetSizeSpec(size.presetId, orientation, perforation);
    if (preset.widthIn === widthIn && preset.heightIn === heightIn) return preset;
  }
  const custom = validateCustomSize({ width: widthIn, height: heightIn, unit: "in", orientation, perforation });
  return custom.ok ? custom.spec : undefined;
}

/** The part of a stub a link holder may see. No friends, note, photos or claim set. */
export function publicStub(s: Stub): Stub {
  const p = s.personal;
  const { displayEvent, hiddenFields } = projectEvent(s);
  const versions = uniquePublicVersions((Array.isArray(s.versions) ? s.versions : []).filter(
    (v): v is DesignVersion => !!v && typeof v === "object" && typeof v.id === "string" && v.id.length > 0
      && !!v.art && typeof v.art === "object",
  ));
  // Legacy sync accepts stale selections. Match the studio's first-design fallback before remapping IDs.
  const selected = versions.find((v) => v.id === s.currentVersionId) ?? versions[0];
  const limited = versions.filter((v) => v === selected || EDITIONS.includes(v.edition)).slice(0, 50);
  if (selected && !limited.includes(selected)) limited[limited.length - 1] = selected;
  const { versions: baseVersions, currentVersionId } = publicVersionHistory(limited.map(version), selected?.id ?? "");
  const stubSize = publicSize(p?.stubSize);
  const stubStub = { versions: baseVersions, currentVersionId, personal: { stubSize } } as Pick<Stub, "versions" | "currentVersionId" | "personal">;
  const validTypo = p?.typography !== undefined ? validateTypographySettings(p.typography, stubStub, { clampSizes: true }) : null;
  const ownAssets = Array.isArray(s.ownAssets)
    ? s.ownAssets.slice(0, 20).map(publicOwnAsset).filter((x): x is OwnAssetRecord => x !== null)
    : [];
  const overlay = p?.assetOverlay && ownAssets.some((a) => a.id === p.assetOverlay?.assetId) ? p.assetOverlay : undefined;
  return {
    id: s.id,
    createdAt: String(s.createdAt ?? "").slice(0, 40),
    event: displayEvent,
    versions: baseVersions,
    currentVersionId,
    personal: {
      titleFont: ([0, 1, 2, 3] as const).find((n) => n === p?.titleFont) ?? 0,
      titleColor: /^#[0-9a-fA-F]{3,8}$/.test(String(p?.titleColor)) ? p.titleColor : "#000000",
      foilTitle: p?.foilTitle === true,
      hiddenFields,
      friends: [],
      ...(str(p?.guestName, 120) ? { guestName: str(p?.guestName, 120) } : {}),
      ...(stubSize ? { stubSize } : {}),
      ...(validTypo && validTypo.ok ? { typography: validTypo.typography } : {}),
      ...(overlay ? { assetOverlay: overlay } : {}),
    },
    material: s.material,
    finish: s.finish,
    torn: s.torn === true,
    wallAngle: num(s.wallAngle) ?? 0,
    ...(num(s.wallX) !== undefined ? { wallX: num(s.wallX) } : {}),
    ...(num(s.wallY) !== undefined ? { wallY: num(s.wallY) } : {}),
    photos: [],
    ...(ownAssets.length ? { ownAssets } : {}),
    ...(num(s.updatedAt) !== undefined ? { updatedAt: num(s.updatedAt) } : {}),
  };
}
