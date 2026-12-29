// Organizer and optional individual user-provided asset policy, binary header inspection,
// placement/crop bounds, batch consistency, and output validation (issue #70).
// Pure TypeScript (works in browser, server, and Node tests without React or fs).
import {
  currentVersion,
  type OwnAssetCropMode,
  type OwnAssetMime,
  type OwnAssetPlacement,
  type OwnAssetRecord,
  type OwnAssetRole,
  type Stub,
} from "../types";

export const OWN_ASSET_AUDIENCE = {
  organizer: "required",
  individual: "enabled",
  note: "Both organizers (batch-reused logos, artwork, backgrounds) and individual studio users share this validated asset pipeline.",
} as const;

export function isOwnerAssetId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(value);
}

export const ASSET_POLICY = {
  allowedMimes: ["image/png", "image/jpeg", "image/webp"] as readonly OwnAssetMime[],
  maxBytes: 6 * 1024 * 1024,
  minWidthPx: 64,
  minHeightPx: 64,
  maxWidthPx: 4096,
  maxHeightPx: 4096,
  recommendedPrintDpi: 300,
  minPrintDpi: 150,
  minPrintShortEdgePx: 600,
  placementBounds: {
    xPctMin: 0,
    xPctMax: 100,
    yPctMin: 0,
    yPctMax: 100,
    scalePctMin: 10,
    scalePctMax: 200,
    cropZoomMin: 100,
    cropZoomMax: 250,
  },
} as const;

export interface ParsedImageHeader {
  mime: OwnAssetMime;
  width: number;
  height: number;
  hasTransparency: boolean;
}

function readU16BE(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}

function readU32BE(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function readU16LE(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}

function readU24LE(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
}

function asciiAt(b: Uint8Array, o: number, len: number): string {
  let out = "";
  for (let i = 0; i < len && o + i < b.length; i++) out += String.fromCharCode(b[o + i]);
  return out;
}

/**
 * Inspects real magic bytes, pixel dimensions, and alpha/transparency capability without executing SVG/HTML or external decoders.
 * Returns null if the bytes are malformed, unsafe (SVG/HTML/PDF/script), or outside PNG/JPEG/WebP.
 */
export function inspectAssetBytesHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (!bytes || bytes.length < 16) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR chunk (length 13, type 'IHDR', width 4, height 4, bitDepth 1, colorType 1)
  if (
    bytes.length >= 26 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    asciiAt(bytes, 12, 4) === "IHDR"
  ) {
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    const colorType = bytes[25];
    const hasTransparency = colorType === 4 || colorType === 6 || hasPngTrnsChunk(bytes);
    if (!width || !height) return null;
    return { mime: "image/png", width, height, hasTransparency };
  }

  // JPEG: FF D8 FF ... scan SOFn markers for dimensions
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let i = 2;
    while (i + 4 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      while (i < bytes.length && bytes[i] === 0xff) i++;
      if (i >= bytes.length) break;
      const marker = bytes[i++];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) continue;
      if (i + 1 >= bytes.length) break;
      const segLen = readU16BE(bytes, i);
      if (segLen < 2 || i + segLen > bytes.length) break;
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = readU16BE(bytes, i + 3);
        const width = readU16BE(bytes, i + 5);
        if (!width || !height) return null;
        return { mime: "image/jpeg", width, height, hasTransparency: false };
      }
      i += segLen;
    }
    return null;
  }

  // WebP: RIFF .... WEBP + VP8X | VP8L | VP8
  if (bytes.length >= 30 && asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") {
    const chunk = asciiAt(bytes, 12, 4);
    if (chunk === "VP8X") {
      const flags = bytes[20];
      const hasTransparency = (flags & 0x10) !== 0;
      const width = readU24LE(bytes, 24) + 1;
      const height = readU24LE(bytes, 27) + 1;
      return width > 0 && height > 0 ? { mime: "image/webp", width, height, hasTransparency } : null;
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f && bytes.length >= 25) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      const hasTransparency = (b3 & 0x10) !== 0;
      return width > 0 && height > 0 ? { mime: "image/webp", width, height, hasTransparency } : null;
    }
    if (chunk === "VP8 " && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = readU16LE(bytes, 26) & 0x3fff;
      const height = readU16LE(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { mime: "image/webp", width, height, hasTransparency: false } : null;
    }
  }

  return null;
}

function hasPngTrnsChunk(bytes: Uint8Array): boolean {
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const len = readU32BE(bytes, offset);
    const type = asciiAt(bytes, offset + 4, 4);
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") break;
    offset += 12 + len;
  }
  return false;
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function isLowPrintResolution(width: number, height: number, scalePct = 100, targetWidthIn = 2): boolean {
  const minDim = Math.min(width, height);
  if (minDim < ASSET_POLICY.minPrintShortEdgePx) return true;
  const printIn = Math.max(0.4, (targetWidthIn * scalePct) / 100);
  return width / printIn < ASSET_POLICY.minPrintDpi;
}

export type ValidateAssetResult =
  | { ok: true; header: ParsedImageHeader; lowPrintRes: boolean }
  | { ok: false; code: "unsupported_format" | "too_large" | "malformed" | "bad_dimensions"; message: string };

/**
 * Validates raw upload bytes & metadata against ASSET_POLICY.
 * Rejects SVG, HTML, scripts, corrupted containers, oversized payloads, and tiny/oversized dimensions.
 */
export function validateOwnAssetCandidate(input: {
  bytes: Uint8Array;
  declaredMime?: string;
  targetWidthIn?: number;
}): ValidateAssetResult {
  const { bytes, declaredMime, targetWidthIn = 2 } = input;
  if (!bytes || bytes.length === 0) {
    return { ok: false, code: "malformed", message: "The file is empty. Choose a PNG, JPEG, or WebP image." };
  }
  if (bytes.length > ASSET_POLICY.maxBytes) {
    return { ok: false, code: "too_large", message: "Image exceeds the 6 MB upload limit. Export a smaller file and retry." };
  }
  if (declaredMime && !(ASSET_POLICY.allowedMimes as readonly string[]).includes(declaredMime)) {
    return {
      ok: false,
      code: "unsupported_format",
      message: "Unsupported file format. Only PNG (with transparency), JPEG, and WebP images are accepted.",
    };
  }
  const header = inspectAssetBytesHeader(bytes);
  if (!header) {
    return {
      ok: false,
      code: "malformed",
      message: "We couldn't verify valid PNG, JPEG, or WebP image data. SVG, HTML, and corrupted files are blocked.",
    };
  }
  if (declaredMime && declaredMime !== header.mime && !(declaredMime === "image/jpg" && header.mime === "image/jpeg")) {
    return {
      ok: false,
      code: "unsupported_format",
      message: `File contents (${header.mime}) do not match declared type (${declaredMime}).`,
    };
  }
  if (
    header.width < ASSET_POLICY.minWidthPx ||
    header.height < ASSET_POLICY.minHeightPx ||
    header.width > ASSET_POLICY.maxWidthPx ||
    header.height > ASSET_POLICY.maxHeightPx
  ) {
    return {
      ok: false,
      code: "bad_dimensions",
      message: `Image dimensions (${header.width} × ${header.height} px) must be between ${ASSET_POLICY.minWidthPx} × ${ASSET_POLICY.minHeightPx} px and ${ASSET_POLICY.maxWidthPx} × ${ASSET_POLICY.maxHeightPx} px.`,
    };
  }
  return {
    ok: true,
    header,
    lowPrintRes: isLowPrintResolution(header.width, header.height, 100, targetWidthIn),
  };
}

export function clampPlacement(input: Partial<OwnAssetPlacement> & { assetId: string; assetVersion: number; assetHash: string; role: OwnAssetRole }): OwnAssetPlacement {
  const b = ASSET_POLICY.placementBounds;
  const clamp = (n: number | undefined, fallback: number, min: number, max: number) =>
    typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  const mode: OwnAssetCropMode =
    input.crop?.mode === "contain" || input.crop?.mode === "cover" || input.crop?.mode === "crop"
      ? input.crop.mode
      : input.role === "overlay"
        ? "contain"
        : "cover";
  return {
    assetId: input.assetId,
    assetVersion: input.assetVersion,
    assetHash: input.assetHash,
    role: input.role,
    xPct: clamp(input.xPct, input.role === "overlay" ? 84 : 50, b.xPctMin, b.xPctMax),
    yPct: clamp(input.yPct, input.role === "overlay" ? 14 : 50, b.yPctMin, b.yPctMax),
    scalePct: clamp(input.scalePct, input.role === "overlay" ? 24 : 100, b.scalePctMin, b.scalePctMax),
    crop: {
      mode,
      x: clamp(input.crop?.x, 50, 0, 100),
      y: clamp(input.crop?.y, 50, 0, 100),
      zoom: clamp(input.crop?.zoom, 100, b.cropZoomMin, b.cropZoomMax),
    },
  };
}

/** Registers or updates an asset record on the stub and applies it at the requested role & placement without AI redraw. */
export function applyOwnAsset(
  stub: Stub,
  asset: OwnAssetRecord,
  role: OwnAssetRole,
  placementOverrides: Partial<OwnAssetPlacement> = {},
): Stub {
  const existing = (stub.ownAssets ?? []).filter((a) => a.id !== asset.id);
  const nextAssets = [...existing, { ...asset, status: "active" as const }];
  const placement = clampPlacement({
    ...placementOverrides,
    assetId: asset.id,
    assetVersion: asset.version,
    assetHash: asset.assetHash,
    role,
  });

  if (role === "artwork") {
    const cur = currentVersion(stub);
    const nextVersion = {
      id: `v-${asset.id}-${asset.version}-${Math.random().toString(36).slice(2, 6)}`,
      parentId: cur.id,
      edition: cur.edition,
      art: {
        kind: "image" as const,
        src: asset.src,
        seed: cur.art.seed,
        vibe: "own-asset",
        provenance: "customer" as const,
        assetId: asset.id,
        assetVersion: asset.version,
      },
      createdAt: new Date().toISOString(),
    };
    return {
      ...stub,
      ownAssets: nextAssets,
      versions: [...stub.versions, nextVersion],
      currentVersionId: nextVersion.id,
      personal: { ...stub.personal, assetOverlay: placement },
    };
  }

  return {
    ...stub,
    ownAssets: nextAssets,
    personal: { ...stub.personal, assetOverlay: placement },
  };
}

export function updateOwnAssetPlacement(stub: Stub, patch: Partial<OwnAssetPlacement>): Stub {
  const cur = stub.personal.assetOverlay;
  if (!cur) return stub;
  const nextPlacement = clampPlacement({ ...cur, ...patch, crop: { ...cur.crop, ...(patch.crop ?? {}) } });
  return { ...stub, personal: { ...stub.personal, assetOverlay: nextPlacement } };
}

/** Replaces an existing uploaded asset with a new version, updating active overlay/artwork and invalidating prior approvals. */
export function replaceOwnAsset(stub: Stub, assetId: string, replacement: Omit<OwnAssetRecord, "id" | "version">, confirmedVersion?: number): Stub {
  const prev = (stub.ownAssets ?? []).find((a) => a.id === assetId);
  const nextVersionNum = confirmedVersion ?? (prev?.version ?? 0) + 1;
  const updatedRecord: OwnAssetRecord = {
    ...replacement,
    id: assetId,
    version: nextVersionNum,
    status: "active",
    replacedAt: new Date().toISOString(),
  };
  return applyConfirmedReplacement(stub, assetId, updatedRecord);
}

/** A draft-only asset receives a new ID on its first confirmed owner save. */
export function applyConfirmedReplacement(stub: Stub, assetId: string, record: OwnAssetRecord): Stub {
  const overlay = stub.personal.assetOverlay;
  const placement = overlay?.assetId === assetId ? overlay : undefined;
  const next = { ...stub, ownAssets: (stub.ownAssets ?? []).filter((a) => a.id !== assetId) };
  if (currentVersion(stub).art.assetId === assetId && placement?.role !== "artwork") {
    // Artwork can still be current after a different placement was applied.
    const updated = applyOwnAsset(next, record, "artwork");
    if (!placement) return { ...updated, personal: stub.personal };
    return applyOwnAsset(updated, record, placement.role, placement);
  }
  return applyOwnAsset(next, record, placement?.role ?? "overlay", placement);
}

/** Removes an asset from active use (or leaves explicit removed state if keepReference is true so output gates catch it). */
export function removeOwnAsset(stub: Stub, assetId: string, opts: { keepPlacementBlocked?: boolean } = {}): Stub {
  const now = new Date().toISOString();
  const nextAssets = (stub.ownAssets ?? []).map((a) =>
    a.id === assetId ? { ...a, status: "removed" as const, replacedAt: now } : a,
  );
  const keepRef = opts.keepPlacementBlocked === true;
  const overlayMatches = stub.personal.assetOverlay?.assetId === assetId;
  return {
    ...stub,
    ownAssets: nextAssets,
    personal: {
      ...stub.personal,
      assetOverlay: overlayMatches && !keepRef ? undefined : stub.personal.assetOverlay,
    },
  };
}

/** Marks an asset revoked without removing active references so export/approval immediately blocks with recovery copy. */
export function revokeOwnAsset(stub: Stub, assetId: string): Stub {
  const now = new Date().toISOString();
  return {
    ...stub,
    ownAssets: (stub.ownAssets ?? []).map((a) =>
      a.id === assetId ? { ...a, status: "revoked" as const, replacedAt: now } : a,
    ),
  };
}

export interface OwnAssetOutputIssue {
  assetId: string;
  code: "asset_missing" | "asset_removed" | "asset_revoked" | "asset_unpermitted" | "asset_stale" | "low_print_resolution";
  severity: "error" | "warn";
  message: string;
  suggestion: string;
}

export function validateOwnAssetsForOutput(stub: Stub): {
  ok: boolean;
  blocked: OwnAssetOutputIssue[];
  warnings: OwnAssetOutputIssue[];
} {
  const blocked: OwnAssetOutputIssue[] = [];
  const warnings: OwnAssetOutputIssue[] = [];
  const curVersion = currentVersion(stub);
  const refs: ({ assetId: string; assetVersion?: number } &
    ({ kind: "placement"; assetHash: string } | { kind: "artwork" }))[] = [];

  if (stub.personal.assetOverlay) {
    refs.push({ kind: "placement", assetId: stub.personal.assetOverlay.assetId, assetVersion: stub.personal.assetOverlay.assetVersion, assetHash: stub.personal.assetOverlay.assetHash });
  }
  if (curVersion?.art.assetId) {
    refs.push({ kind: "artwork", assetId: curVersion.art.assetId, assetVersion: curVersion.art.assetVersion });
  }

  for (const ref of refs) {
    const rec = (stub.ownAssets ?? []).find((a) => a.id === ref.assetId);
    if (!rec) {
      blocked.push({
        assetId: ref.assetId,
        code: "asset_missing",
        severity: "error",
        message: "This stub references a user-provided asset that is missing.",
        suggestion: "Upload a replacement asset or clear the placement before approving or exporting.",
      });
      continue;
    }
    if (rec.status === "removed") {
      blocked.push({
        assetId: rec.id,
        code: "asset_removed",
        severity: "error",
        message: `Asset "${rec.name}" was removed.`,
        suggestion: "Remove the placement or upload a replacement asset before approving or exporting.",
      });
      continue;
    }
    if (rec.status === "revoked") {
      blocked.push({
        assetId: rec.id,
        code: "asset_revoked",
        severity: "error",
        message: `Asset "${rec.name}" access was revoked.`,
        suggestion: "Replace or remove the revoked asset before approving or exporting.",
      });
      continue;
    }
    if (!rec.usagePermission.granted || !rec.usagePermission.ownerDeclaredRights) {
      blocked.push({
        assetId: rec.id,
        code: "asset_unpermitted",
        severity: "error",
        message: `Asset "${rec.name}" does not have confirmed usage rights.`,
        suggestion: "Confirm usage rights for this asset or remove it before approving or exporting.",
      });
      continue;
    }
    if (
      (ref.kind === "placement" && (ref.assetVersion !== rec.version || ref.assetHash !== rec.assetHash)) ||
      (ref.kind === "artwork" && ref.assetVersion !== rec.version)
    ) {
      blocked.push({
        assetId: rec.id,
        code: "asset_stale",
        severity: "error",
        message: `Asset "${rec.name}" in the selected design no longer matches the current asset.`,
        suggestion: "Reselect the current artwork or replace the placement before approving or exporting.",
      });
      continue;
    }
    if (rec.lowPrintRes && !warnings.some((warning) => warning.assetId === rec.id)) {
      warnings.push({
        assetId: rec.id,
        code: "low_print_resolution",
        severity: "warn",
        message: `Asset "${rec.name}" (${rec.width} × ${rec.height} px) is below 150 DPI for print production.`,
        suggestion: "Upload a higher-resolution PNG/JPEG/WebP before ordering physical prints.",
      });
    }
  }

  const uniqueBlocked = blocked.filter((issue, index) =>
    blocked.findIndex((other) => other.assetId === issue.assetId && other.code === issue.code) === index,
  );
  return { ok: uniqueBlocked.length === 0, blocked: uniqueBlocked, warnings };
}

export interface BatchAssetIssue extends OwnAssetOutputIssue {
  rowIndex: number;
  guestName: string;
}

export function validateBatchOwnAssets(stubs: Stub[]): { ok: boolean; blocked: BatchAssetIssue[]; warnings: BatchAssetIssue[] } {
  const blocked: BatchAssetIssue[] = [];
  const warnings: BatchAssetIssue[] = [];
  stubs.forEach((stub, rowIndex) => {
    const guestName = stub.personal.guestName || `Guest ${rowIndex + 1}`;
    const res = validateOwnAssetsForOutput(stub);
    for (const b of res.blocked) blocked.push({ ...b, rowIndex, guestName });
    for (const w of res.warnings) warnings.push({ ...w, rowIndex, guestName });
  });
  return { ok: blocked.length === 0, blocked, warnings };
}
