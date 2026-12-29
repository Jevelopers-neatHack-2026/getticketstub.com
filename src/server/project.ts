import "server-only";
import { clampPlacement } from "@/customer/studio/assets/assets";
import { publicFactDefaults } from "@/customer/studio/facts/public";
import { validateTypographySettings } from "@/customer/studio/stub/fonts";
import { isValidStubSizeSpec, presetSizeSpec, validateCustomSize } from "@/customer/studio/stub/sizes";
import { publicVersionHistory } from "@/customer/studio/versions/public-history";
import { artUnavailable, SERVER_FILE_REF_RE } from "@/customer/studio/versions/retention";
import { EDITIONS, type ArtLayer, type DesignVersion, type EventData, type Fact, type OwnAssetPlacement, type OwnAssetRecord, type Provenance, type Stub } from "@/customer/studio/types";
import { BRAND_IMAGES } from "./brand-images";
import { storedFileAvailable } from "./files";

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

function event(e: EventData): EventData {
  const safeEvent = e && typeof e === "object" ? e : ({ type: "generic", title: "", facts: [] } as EventData);
  const out: EventData = {
    type: safeEvent.type,
    title: String(safeEvent.title ?? "").slice(0, 300),
    facts: Array.isArray(safeEvent.facts) ? safeEvent.facts.slice(0, 200).filter((x): x is Fact => !!x && typeof x === "object").map(fact) : [],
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
  return out;
}

const ART_PROVENANCES: readonly Provenance[] = ["live", "sandbox", "simulated", "estimated", "pending", "customer"];

function publicArtSource(a: DesignVersion["art"]) {
  // Public artwork can use a stored file, a bundled image or a credential-free HTTPS URL.
  const { src } = a;
  if (typeof src !== "string") return undefined;
  if (src.startsWith("/")) {
    // Match the raw pathname so URL normalization cannot turn traversal into a valid reference.
    const [path] = src.split(/[?#]/, 1);
    if (SERVER_FILE_REF_RE.test(path)) return path;
    return BRAND_IMAGES.has(path) && !/[\t\r\n]/.test(src) ? src : undefined;
  }
  // Require an explicit host because URL.parse("https:///art.png") treats the filename as a host.
  const [path] = src.split(/[?#]/, 1);
  if (!/^https:\/\/[^/?#\\\s]+(?:[/?#]|$)/.test(src) || /\\/.test(path) || /[\t\r\n]/.test(src)) return undefined;
  const url = URL.parse(src);
  return url && !url.username && !url.password ? src : undefined;
}

function versionId(id: unknown): string {
  return typeof id === "string" ? id : String(num(id) ?? "");
}

function version(v: DesignVersion): DesignVersion {
  const a = v.art;
  const unavailable = artUnavailable(a);
  const src = a.kind === "image" && !unavailable ? publicArtSource(a) : undefined;
  const projected: DesignVersion = {
    id: versionId(v.id) || "legacy",
    ...(typeof v.parentId === "string" ? { parentId: v.parentId } : {}),
    edition: v.edition,
    art: {
      kind: src ? "image" : "procedural",
      ...(src ? { src } : {}),
      seed: num(a.seed) ?? 0,
      ...(str(a.vibe, 120) ? { vibe: str(a.vibe, 120) } : {}),
      provenance: ART_PROVENANCES.includes(a.provenance) ? a.provenance : "simulated",
      ...(str(a.assetId, 128) ? { assetId: str(a.assetId, 128) } : {}),
      ...(num(a.assetVersion) !== undefined ? { assetVersion: num(a.assetVersion) } : {}),
    },
    createdAt: str(v.createdAt, 40) ?? "",
  };
  // Removing a source can turn live or photo art into a released version on the next read.
  if (unavailable || artUnavailable(projected.art)) projected.art.unavailable = true;
  return projected;
}

function publicOwnAsset(a: OwnAssetRecord): OwnAssetRecord | null {
  if (a?.status !== "active") return null;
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

function assetPath(src: unknown) {
  return typeof src === "string" ? src.split(/[?#]/, 1)[0] : undefined;
}

const PUBLIC_ASSET_LIMIT = 20;

function publicAssetPlacement(assets: OwnAssetRecord[], placement: OwnAssetPlacement | undefined, art: ArtLayer | undefined) {
  const placedIndex = placement && (placement.role === "artwork" || placement.role === "background" || placement.role === "overlay")
    ? assets.findIndex((a) => {
        if (a?.status !== "active" || a.id !== placement.assetId || (placement.assetHash && a.assetHash !== placement.assetHash)) return false;
        const version = num(a.version) ?? 1;
        if (version !== (num(placement.assetVersion) ?? 1)) return false;
        return placement.role !== "artwork" || (art?.kind === "image" && !!art.src
          && assetPath(art.src) === assetPath(a.src) && (!art.assetId || art.assetId === str(a.id, 128))
          && (art.assetVersion === undefined || art.assetVersion === version));
      })
    : -1;
  const placedAsset = placedIndex >= 0 ? publicOwnAsset(assets[placedIndex]) : null;
  const ownAssets = assets.slice(0, PUBLIC_ASSET_LIMIT).map(publicOwnAsset)
    .filter((asset, index): asset is OwnAssetRecord => asset !== null
      && (!placedAsset || asset.id !== placedAsset.id || index === placedIndex));
  // The placement may refer to an upload beyond the public metadata budget.
  if (placedAsset && placedIndex >= PUBLIC_ASSET_LIMIT) ownAssets.splice(PUBLIC_ASSET_LIMIT - 1, 1, placedAsset);
  const overlay = placement && placedAsset ? clampPlacement({
    ...placement,
    assetId: placedAsset.id,
    assetVersion: placedAsset.version,
    assetHash: placedAsset.assetHash,
  }) : undefined;
  return { ownAssets, overlay };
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
export async function publicStub(s: Stub): Promise<Stub> {
  return projectStub(s, false);
}

/** Keep the selected edition visible to the wall's validation. */
export async function publicWallStub(s: Stub): Promise<Stub> {
  return projectStub(s, true);
}

async function projectStub(s: Stub, forWall: boolean): Promise<Stub> {
  const p = s.personal;
  const requestedId = versionId(s.currentVersionId);
  const source = Array.isArray(s.versions) ? s.versions : [];
  const assets = Array.isArray(s.ownAssets) ? s.ownAssets : [];
  const fileAvailability = new Map<string, boolean>();
  const inactiveAssets = assets.filter((a) => a && (a.status === "removed" || a.status === "revoked"));
  // The studio resolves exact IDs against the whole history, even if that first
  // record later proves unusable. Do not allow a duplicate to replace it.
  const seen = new Set<unknown>();
  const firstRecords = source.filter((v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    if (!versionId(v.id)) return true;
    if (seen.has(v.id)) return false;
    seen.add(v.id);
    return true;
  });
  const versionRecords = firstRecords.filter((v) =>
    !!v.art && typeof v.art === "object" && !Array.isArray(v.art));
  const activeRecords = versionRecords.filter(({ art }) => {
    const { assetId, assetVersion } = art;
    if (typeof assetId === "string" && inactiveAssets.some((a) => a.id === assetId)) return false;
    const path = assetPath(art.src);
    if (path === undefined || !inactiveAssets.some((a) => assetPath(a.src) === path)) return true;
    // Reuploading identical bytes reuses the file path but creates a new asset ID.
    return typeof assetId === "string" && assetId.length > 0 && num(assetVersion) !== undefined
      && assets.some((a) => a?.status === "active" && a.id === assetId
        && a.version === assetVersion && assetPath(a.src) === path);
  });
  const paths = [...new Set(activeRecords.flatMap(({ art }) => {
    const path = assetPath(art.src);
    return art.kind === "image" && path && SERVER_FILE_REF_RE.test(path) ? [path] : [];
  }))];
  // Bound queued work even for malformed legacy histories with arbitrarily many entries.
  let nextPath = 0;
  await Promise.all(Array.from({ length: Math.min(8, paths.length) }, async () => {
    while (nextPath < paths.length) {
      const path = paths[nextPath++];
      fileAvailability.set(path, await storedFileAvailable(path.slice("/api/files/".length)));
    }
  }));
  const records = activeRecords
    // Keep the original ID and seed presence until selection, before defaults and truncation.
    .map((v) => {
      const projected = version(v);
      const path = assetPath(v.art.src);
      if (v.art.kind === "image" && path && SERVER_FILE_REF_RE.test(path)) {
        if (!fileAvailability.get(path)) {
          projected.art = { kind: "procedural", seed: 0, provenance: "simulated", unavailable: true };
        }
      }
      return { id: v.id, hasSeed: num(v.art.seed) !== undefined, projected };
    });
  const available = records.filter((v) => !v.projected.art.unavailable);
  const withArt = available.filter((v) => v.projected.art.kind === "image" || v.hasSeed);
  const usableVersions = withArt.filter((v) => versionId(v.id) !== "");
  // Only match across ID types when the source has no exact ID, even among unusable records.
  const hasExactId = requestedId !== "" && source.some((v) => v?.id === s.currentVersionId);
  const matchesSelection = ({ id }: Pick<DesignVersion, "id">) => requestedId !== ""
    && (hasExactId ? id === s.currentVersionId : versionId(id) === requestedId);
  const unique = usableVersions;
  const selected = unique.find(matchesSelection)
    ?? unique.find((v) => !forWall || EDITIONS.includes(v.projected.edition));
  const eligible = unique.filter((v) => v === selected || EDITIONS.includes(v.projected.edition));
  // Distinct source IDs (such as 42 and "42") need distinct public IDs.
  // Reserve IDs and references from the entire source, including excluded records.
  const reserved = new Set(firstRecords.flatMap((v) => [versionId(v.id), ...(typeof v.parentId === "string" ? [v.parentId] : [])]));
  const used = new Set<string>(selected ? [selected.projected.id] : []);
  for (const v of eligible) {
    const original = v.projected.id;
    let id = original;
    if (v !== selected && used.has(id)) {
      let n = 1;
      do {
        id = `${original}-${n++}`;
      } while (used.has(id) || reserved.has(id));
    }
    used.add(id);
    if (id !== original) v.projected = { ...v.projected, id };
  }
  const publicIds = new Map(eligible.map((v) => [v.id, v.projected.id]));
  const missingParents = new Map<string, string>();
  const exactParents = new Map(firstRecords.map((v) => [v.id, v]));
  const normalizedParents = new Map<string, DesignVersion>();
  for (const v of firstRecords) {
    const id = versionId(v.id);
    if (!normalizedParents.has(id)) normalizedParents.set(id, v);
  }
  const candidates = eligible.map((v) => {
    const parentId = v.projected.parentId;
    if (parentId === undefined) return v.projected;
    const parent = exactParents.get(parentId) ?? normalizedParents.get(parentId);
    const mapped = parent ? publicIds.get(parent.id) : undefined;
    if (mapped !== undefined) return { ...v.projected, parentId: mapped };
    let missing = missingParents.get(parentId);
    if (missing === undefined) {
      missing = parentId;
      if (used.has(missing)) {
        let n = 1;
        do {
          missing = `${parentId}-${n++}`;
        } while (used.has(missing) || reserved.has(missing));
      }
      missingParents.set(parentId, missing);
      used.add(missing);
    }
    return { ...v.projected, parentId: missing };
  });
  const retained = candidates.slice(0, 50);
  const selectedCandidate = selected ? candidates[eligible.indexOf(selected)] : undefined;
  if (selectedCandidate && !retained.includes(selectedCandidate)) retained.splice(49, 1, selectedCandidate);
  let selectedId = selected?.projected.id ?? requestedId;
  // Prefer real artwork without an ID, then a seed-zero preview, then an unavailable marker.
  if (!retained.length) {
    const fallbackEligible = <T extends { projected: DesignVersion }>(v: T) => !forWall || EDITIONS.includes(v.projected.edition);
    const legacy = withArt.find((v) => fallbackEligible(v) && v.projected.art.kind === "image")
      ?? withArt.find(fallbackEligible) ?? available.find(fallbackEligible) ?? records.find(fallbackEligible);
    if (legacy) retained.push(legacy.projected);
    else if (forWall) {
      // A wall tile still needs a selection. Give the placeholder its own ID so legacy IDs and parents cannot carry file paths.
      const fallback = versionRecords.find(matchesSelection) ?? versionRecords[0];
      if (fallback) retained.push({
        id: "unavailable",
        edition: EDITIONS.includes(fallback.edition) ? fallback.edition : "researched",
        createdAt: str(fallback.createdAt, 40) ?? "",
        art: { kind: "procedural", seed: 0, provenance: "simulated", unavailable: true },
      });
    }
    selectedId = retained[0]?.id ?? selectedId;
  }
  // Normalize the retained editions after filtering so retired designs cannot take history slots.
  const { versions: baseVersions, currentVersionId } = publicVersionHistory(
    retained.map((v) => EDITIONS.includes(v.edition) || (forWall && typeof v.edition === "string")
      ? v : { ...v, edition: "researched" }),
    selectedId,
  );
  const stubSize = publicSize(p?.stubSize);
  const stubStub = { versions: baseVersions, currentVersionId, personal: { stubSize } } as Pick<Stub, "versions" | "currentVersionId" | "personal">;
  const validTypo = p?.typography !== undefined ? validateTypographySettings(p.typography, stubStub, { clampSizes: true }) : null;
  const art = baseVersions.find((v) => v.id === currentVersionId)?.art;
  const { ownAssets, overlay } = publicAssetPlacement(assets, p?.assetOverlay, art);
  return {
    id: s.id,
    createdAt: String(s.createdAt ?? "").slice(0, 40),
    event: event(s.event),
    versions: baseVersions,
    currentVersionId,
    personal: {
      titleFont: ([0, 1, 2, 3] as const).find((n) => n === p?.titleFont) ?? 0,
      titleColor: /^#[0-9a-fA-F]{3,8}$/.test(String(p?.titleColor)) ? p.titleColor : "#000000",
      foilTitle: p?.foilTitle === true,
      hiddenFields: strs(p?.hiddenFields, 50),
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
