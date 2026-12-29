// Keeping a version's picture (GT-06A, GT-02.3). Inline art is large, so a full browser store may have to let go of
// some. When it does, the version says so (art.unavailable) instead of quietly showing different art, and any other
// copy of the same version that still has its picture (the account's wall, another tab) or an authorized server
// artifact ref (/api/files/<sha256>.<ext> or /api/creative) is used to fill it back in safely.
import type { ArtLayer, DesignVersion, Stub } from "../types";
import { historyArt } from "./history-art";
import { dataUrlFileName, sha256Hex } from "../generation/art-identity";

const isInline = (src: string | undefined): src is string => !!src && src.startsWith("data:");

/** Strict content-addressed server file reference served by GET /api/files/[name]. */
export const SERVER_FILE_REF_RE = /^\/api\/files\/([a-f0-9]{64})\.(png|jpg|webp)$/;
export const MAX_ARTIFACT_BYTES = 6 * 1024 * 1024;

const MIME_BY_EXT: Record<"png" | "jpg" | "webp", "image/png" | "image/jpeg" | "image/webp"> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

const EXT_BY_MIME: Record<string, "png" | "jpg" | "webp"> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
};

export interface ParsedServerFileRef {
  url: string;
  name: string;
  sha256: string;
  ext: "png" | "jpg" | "webp";
  mime: "image/png" | "image/jpeg" | "image/webp";
}

/**
 * Validates a relative `/api/files/<64-hex>.<png|jpg|webp>` reference.
 * Rejects external URLs, traversal, query/hash parameters, and unknown extensions.
 */
export function parseServerFileRef(ref: string | undefined | null): ParsedServerFileRef | null {
  if (typeof ref !== "string") return null;
  const m = SERVER_FILE_REF_RE.exec(ref);
  if (!m) return null;
  const sha256 = m[1];
  const ext = m[2] as "png" | "jpg" | "webp";
  return {
    url: `/api/files/${sha256}.${ext}`,
    name: `${sha256}.${ext}`,
    sha256,
    ext,
    mime: MIME_BY_EXT[ext],
  };
}

export interface CreativeArtifactMetadata {
  artifact_id?: string;
  content_hash?: string;
  media_type?: string;
  uri?: string;
  url?: string;
}

/**
 * Maps a creative-engine DesignVersion artifact record to a strict `/api/files/<sha256>.<ext>` reference.
 * Rejects `PENDING_` placeholders, malformed digests, untrusted URLs, and non-raster media types.
 */
export function creativeArtifactToFileRef(artifact: CreativeArtifactMetadata | null | undefined): string | null {
  if (!artifact || typeof artifact !== "object") return null;
  const direct = parseServerFileRef(artifact.uri ?? artifact.url);
  if (direct) return direct.url;
  if (typeof artifact.content_hash !== "string" || typeof artifact.media_type !== "string") return null;
  const hm = /^sha256:([a-f0-9]{64})$/.exec(artifact.content_hash);
  const mime = artifact.media_type.trim().toLowerCase();
  const ext = Object.hasOwn(EXT_BY_MIME, mime) ? EXT_BY_MIME[mime] : undefined;
  if (!hm || !ext) return null;
  return `/api/files/${hm[1]}.${ext}`;
}

/** Session-scoped index of content-addressed `/api/files/` paths for inline art pruned in this runtime. */
const MAX_REMEMBERED_REFS = 500;
const rememberedRefs = new Map<string, string>();
const refKey = (stubId: string, versionId: string) => `${stubId}\u0000${versionId}`;

/** Records a validated server file reference for `(stubId, versionId)` in memory only (never widens localStorage). */
export function rememberArtifactRef(stubId: string, versionId: string, ref: string): boolean {
  if (!stubId || !versionId) return false;
  const parsed = parseServerFileRef(ref);
  if (!parsed) return false;
  const key = refKey(stubId, versionId);
  if (rememberedRefs.has(key)) rememberedRefs.delete(key);
  else if (rememberedRefs.size >= MAX_REMEMBERED_REFS) {
    const oldest = rememberedRefs.keys().next().value;
    if (oldest !== undefined) rememberedRefs.delete(oldest);
  }
  rememberedRefs.set(key, parsed.url);
  return true;
}

/** Returns a previously remembered `/api/files/<sha256>.<ext>` candidate for `(stubId, versionId)`, if any. */
export function knownArtifactRef(stubId: string, versionId: string): string | undefined {
  if (!stubId || !versionId) return undefined;
  return rememberedRefs.get(refKey(stubId, versionId));
}

/** Clears remembered artifact references (for one stub or all stubs, primarily for tests/sign-out). */
export function forgetArtifactRefs(stubId?: string): void {
  if (!stubId) {
    rememberedRefs.clear();
    return;
  }
  const prefix = `${stubId}\u0000`;
  for (const k of [...rememberedRefs.keys()]) {
    if (k.startsWith(prefix)) rememberedRefs.delete(k);
  }
}

/**
 * True when this version's picture is not on this copy. Covers the explicit marker and the old silent drop, which left
 * generated ("live") art as procedural with no image, and photo versions left with no image.
 */
export function artUnavailable(a: ArtLayer): boolean {
  // a photo remix always had a picture, so a photo version with none lost it, whatever its provenance says
  return a.unavailable === true || (!a.src && (a.vibe === "photo" || (a.kind === "procedural" && a.provenance === "live")));
}

/** The version with its inline picture released and said so. Everything else about it (id, parent, seed, vibe) stays. */
export function releaseArt(v: DesignVersion): DesignVersion {
  return { ...v, art: { ...v.art, kind: "procedural", src: undefined, unavailable: true } };
}

/** Inline-art versions that are not the selected one, oldest first: the order a full store lets go of them. */
export function releasable(stubs: Stub[]): { stubId: string; versionId: string; at: string }[] {
  const out: { stubId: string; versionId: string; at: string }[] = [];
  for (const s of stubs) {
    for (const v of s.versions) {
      if (v.id !== s.currentVersionId && isInline(v.art.src)) out.push({ stubId: s.id, versionId: v.id, at: v.createdAt });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** The stubs with the first `count` releasable versions (see `releasable`) released. The selected version is never touched. */
export function releaseOldest(stubs: Stub[], count: number): Stub[] {
  if (count <= 0) return stubs;
  const drop = new Set(releasable(stubs).slice(0, count).map((r) => `${r.stubId}\u0000${r.versionId}`));
  return stubs.map((s) =>
    s.versions.some((v) => drop.has(`${s.id}\u0000${v.id}`))
      ? {
          ...s,
          versions: s.versions.map((v) => {
            if (!drop.has(`${s.id}\u0000${v.id}`)) return v;
            const fileName = v.art.src?.startsWith("data:") ? dataUrlFileName(v.art.src) : null;
            if (fileName) rememberArtifactRef(s.id, v.id, `/api/files/${fileName}`);
            return releaseArt(v);
          }),
        }
      : s,
  );
}

/**
 * `next` with any version whose picture is unavailable taking it back from the same version in `kept`, when `kept`
 * still has it. Matches by version id only; nothing else about the version changes. Returns `next` itself when nothing is restored.
 */
export function retainArt(next: Stub, kept: Stub | undefined): Stub {
  if (!kept || kept.id !== next.id) return next;
  const have = new Map(kept.versions.map((v) => [v.id, v]));
  let changed = false;
  const versions = next.versions.map((v) => {
    const old = have.get(v.id);
    if (!old || !artUnavailable(v.art) || artUnavailable(old.art) || !old.art.src) return v;
    changed = true;
    return { ...v, art: old.art };
  });
  return changed ? { ...next, versions } : next;
}

/** Verifies that a remote version shares the exact immutable identity of a local version (never swaps unrelated art). */
export function versionsShareIdentity(local: DesignVersion, remote: DesignVersion): boolean {
  return (
    local.id === remote.id &&
    (local.parentId ?? "") === (remote.parentId ?? "") &&
    local.edition === remote.edition &&
    local.createdAt === remote.createdAt &&
    local.art.seed === remote.art.seed &&
    (local.art.vibe ?? "") === (remote.art.vibe ?? "") &&
    local.art.provenance === remote.art.provenance &&
    local.art.assetId === remote.art.assetId &&
    local.art.assetVersion === remote.art.assetVersion
  );
}

function sniffImageBytes(b: Uint8Array): "png" | "jpg" | "webp" | null {
  if (b.length > 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return "webp";
  }
  return null;
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  if (typeof Buffer !== "undefined") {
    return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export type ArtifactRefStatus =
  | "inline"
  | "resolved"
  | "unavailable"
  | "forbidden"
  | "missing"
  | "invalid"
  | "error";

export type ArtifactResolutions = Readonly<Record<string, ResolvedArtifactRef>>;

export interface ResolvedArtifactRef {
  stubId: string;
  versionId: string;
  status: ArtifactRefStatus;
  /** Safe displayable URL (verified inline or fetched image bytes). Undefined when refused, missing, or unavailable. */
  src?: string;
  /** Validated `/api/files/<sha256>.<ext>` ref on the server, if known. */
  serverRef?: string;
  reason?: string;
}

export interface CreativeVersionItem {
  project_id?: string;
  brief_id?: string;
  design_version_id: string;
  artifact?: CreativeArtifactMetadata;
}

export interface CreativeVersionListResult {
  status: number;
  items?: CreativeVersionItem[];
}

export interface ResolveArtifactOptions {
  signedIn?: boolean;
  /** Resolve only these versions while retaining the full history for ancestry checks. */
  versionIds?: ReadonlySet<string>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Optional explicit candidate server refs keyed by versionId (always validated and fetched with auth). */
  serverRefs?: Readonly<Record<string, string>>;
  /** Optional override for reading the signed-in user's server wall (defaults to POST /api/wall/sync { stubs: [], deleted: [] }). */
  wallLookup?: (signal?: AbortSignal) => Promise<{ status: number; stubs?: Stub[] } | null>;
  /** Optional override for reading /api/creative version list (always scoped strictly to stub.id). */
  creativeLookup?: (projectId: string, signal?: AbortSignal) => Promise<CreativeVersionListResult | null>;
  /** When true and signedIn, queries POST /api/creative operation="list" as a fallback if wallLookup has no ref. */
  useCreativeApi?: boolean;
}

const isStaticBrandAsset = (src: string): boolean => /^\/brand\/[A-Za-z0-9._/-]+$/.test(src) && !src.includes("..");
const briefIdForStub = (stubId: string): string => `brief-${stubId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 100) || "x"}`;
const safeActionId = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return "00000000-0000-4000-8000-000000000000";
};

/**
 * Fetches one strictly validated `/api/files/<sha256>.<ext>` artifact using same-origin credentials,
 * verifies HTTP status, content-type, magic bytes, byte budget, and SHA-256 integrity.
 */
export async function fetchAuthorizedArtifactFile(
  ref: string,
  stubId: string,
  versionId: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ResolvedArtifactRef> {
  const parsed = parseServerFileRef(ref);
  if (!parsed) {
    return { stubId, versionId, status: "invalid", reason: "Untrusted or malformed artwork reference." };
  }
  let res: Response;
  try {
    res = await fetchImpl(parsed.url, { method: "GET", credentials: "same-origin", signal });
  } catch {
    return { stubId, versionId, status: "error", serverRef: parsed.url, reason: "We couldn't reach the server for this artwork." };
  }
  if (signal?.aborted) {
    await res.body?.cancel().catch(() => undefined);
    return { stubId, versionId, status: "error", serverRef: parsed.url, reason: "Artwork request was cancelled." };
  }
  if (res.status === 401 || res.status === 403) {
    return { stubId, versionId, status: "forbidden", serverRef: parsed.url, reason: "Access to this saved artwork was refused." };
  }
  if (res.status === 404) {
    return { stubId, versionId, status: "missing", serverRef: parsed.url, reason: "This saved artwork is missing or was revoked on the server." };
  }
  if (!res.ok) {
    return { stubId, versionId, status: "error", serverRef: parsed.url, reason: "The server couldn't return this saved artwork." };
  }

  const rawCt = res.headers?.get?.("content-type") ?? "";
  const ct = rawCt.split(";")[0].trim().toLowerCase();
  if (ct && ct !== parsed.mime && !(parsed.ext === "jpg" && ct === "image/jpg")) {
    await res.body?.cancel().catch(() => undefined);
    return { stubId, versionId, status: "invalid", serverRef: parsed.url, reason: "Server returned an unexpected content type for this artwork." };
  }

  const rawLength = res.headers?.get?.("content-length");
  const declaredLength = rawLength && /^\d+$/.test(rawLength.trim()) ? Number(rawLength.trim()) : NaN;
  if (declaredLength > MAX_ARTIFACT_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return { stubId, versionId, status: "invalid", serverRef: parsed.url, reason: "Saved artwork size is outside safe bounds." };
  }

  let bytes: Uint8Array;
  try {
    if (!res.body) {
      bytes = new Uint8Array(await res.arrayBuffer());
    } else {
      const reader = res.body.getReader();
      let buffer = new Uint8Array(0);
      let total = 0;
      const cancelOnAbort = () => { void reader.cancel().catch(() => undefined); };
      signal?.addEventListener("abort", cancelOnAbort, { once: true });
      try {
        while (true) {
          if (signal?.aborted) throw new Error("cancelled");
          const { done, value } = await reader.read();
          if (done) break;
          if (value.byteLength > MAX_ARTIFACT_BYTES - total) {
            await reader.cancel().catch(() => undefined);
            return { stubId, versionId, status: "invalid", serverRef: parsed.url, reason: "Saved artwork size is outside safe bounds." };
          }
          const needed = total + value.byteLength;
          if (needed > buffer.byteLength) {
            const capacity = Math.min(MAX_ARTIFACT_BYTES, Math.max(needed, buffer.byteLength * 2, 1024));
            const grown = new Uint8Array(capacity);
            grown.set(buffer.subarray(0, total));
            buffer = grown;
          }
          buffer.set(value, total);
          total = needed;
        }
      } finally {
        signal?.removeEventListener("abort", cancelOnAbort);
        reader.releaseLock();
      }
      bytes = buffer.subarray(0, total);
    }
  } catch {
    void res.body?.cancel().catch(() => undefined);
    return { stubId, versionId, status: "error", serverRef: parsed.url, reason: signal?.aborted ? "Artwork request was cancelled." : "Couldn't read saved artwork bytes." };
  }
  if (signal?.aborted) {
    await res.body?.cancel().catch(() => undefined);
    return { stubId, versionId, status: "error", serverRef: parsed.url, reason: "Artwork request was cancelled." };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ARTIFACT_BYTES) {
    return { stubId, versionId, status: "invalid", serverRef: parsed.url, reason: "Saved artwork size is outside safe bounds." };
  }
  if (sniffImageBytes(bytes) !== parsed.ext) {
    return { stubId, versionId, status: "invalid", serverRef: parsed.url, reason: "Saved artwork bytes do not match an image format." };
  }
  if (sha256Hex(bytes) !== parsed.sha256) {
    return { stubId, versionId, status: "invalid", serverRef: parsed.url, reason: "Saved artwork failed integrity verification." };
  }

  return {
    stubId,
    versionId,
    status: "resolved",
    src: bytesToDataUrl(bytes, parsed.mime),
    serverRef: parsed.url,
  };
}

/**
 * Resolves all version artifacts for `stub` without mutating stored drafts or triggering generation.
 * Pruned inline art and `/api/files/` references are verified through authorized server lookups and
 * content-hash verification; missing, revoked, unauthorized, or cross-project refs fail closed.
 */
export async function resolveStubVersionArtifacts(
  stub: Stub,
  options: ResolveArtifactOptions = {},
): Promise<Record<string, ResolvedArtifactRef>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const signedIn = options.signedIn === true;
  const signal = options.signal;
  const versions = stub.versions.filter((v) => !v.id.startsWith("preview-") && (!options.versionIds || options.versionIds.has(v.id)));
  const out: Record<string, ResolvedArtifactRef> = {};
  const needsServerRef: DesignVersion[] = [];
  const directFileFetch: { version: DesignVersion; ref: string }[] = [];

  for (const v of versions) {
    if (!artUnavailable(historyArt(stub, v))) {
      if (v.art.kind === "procedural") {
        out[v.id] = { stubId: stub.id, versionId: v.id, status: "inline" };
        continue;
      }
      const src = v.art.src;
      if (src && (isInline(src) || isStaticBrandAsset(src))) {
        out[v.id] = { stubId: stub.id, versionId: v.id, status: "inline", src };
        continue;
      }
      if (src) {
        const parsed = parseServerFileRef(src);
        if (!parsed) {
          out[v.id] = { stubId: stub.id, versionId: v.id, status: "invalid", reason: "Untrusted or malformed artwork reference." };
          continue;
        }
        directFileFetch.push({ version: v, ref: parsed.url });
        continue;
      }
    }
    const localCandidate = options.serverRefs?.[v.id] ?? knownArtifactRef(stub.id, v.id);
    if (localCandidate !== undefined) {
      const parsed = parseServerFileRef(localCandidate);
      if (!parsed) {
        out[v.id] = { stubId: stub.id, versionId: v.id, status: "invalid", reason: "Untrusted or malformed artwork reference." };
      } else {
        directFileFetch.push({ version: v, ref: parsed.url });
      }
      continue;
    }
    needsServerRef.push(v);
  }

  let wallReply: { status: number; stubs?: Stub[] } | null | undefined;
  let creativeReply: CreativeVersionListResult | null | undefined;

  if (needsServerRef.length > 0 && (signedIn || options.wallLookup || options.creativeLookup)) {
    const readWallFromServer =
      options.wallLookup ??
      (signedIn
        ? async (sig?: AbortSignal) => {
            try {
              const res = await fetchImpl("/api/wall/sync", {
                method: "POST",
                credentials: "same-origin",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ stubs: [], deleted: [] }),
                signal: sig,
              });
              if (!res.ok) return { status: res.status };
              const data = (await res.json()) as { stubs?: unknown };
              return { status: res.status, stubs: Array.isArray(data?.stubs) ? (data.stubs as Stub[]) : [] };
            } catch {
              return null;
            }
          }
        : undefined);

    if (readWallFromServer) {
      try {
        wallReply = await readWallFromServer(signal);
      } catch {
        wallReply = null;
      }
    }

    const remoteStubs = wallReply?.status === 200 && Array.isArray(wallReply.stubs)
      ? wallReply.stubs.filter((s) => s && typeof s === "object" && s.id === stub.id && Array.isArray(s.versions))
      : [];
    const stillMissing: DesignVersion[] = [];

    for (const v of needsServerRef) {
      const candidates = new Map<string, string>();
      let invalid = false;
      for (const remoteStub of remoteStubs) {
        for (const rv of remoteStub.versions) {
          if (!rv || typeof rv !== "object" || !rv.art || typeof rv.art !== "object" || !versionsShareIdentity(v, rv)) continue;
          const src = rv.art.src;
          if (artUnavailable(rv.art) || !src) continue;
          if (typeof src !== "string") { invalid = true; continue; }
          const parsed = parseServerFileRef(src);
          const inlineName = isInline(src) ? dataUrlFileName(src) : null;
          const key = parsed?.url ?? (inlineName ? `/api/files/${inlineName}` : null);
          if (!key) invalid = true;
          else if (!candidates.has(key)) candidates.set(key, parsed?.url ?? src);
        }
      }
      if (candidates.size > 1) {
        out[v.id] = { stubId: stub.id, versionId: v.id, status: "invalid", reason: "Conflicting server artwork for this version." };
        continue;
      }
      const src = candidates.values().next().value;
      if (src) {
        const parsed = parseServerFileRef(src);
        if (parsed) directFileFetch.push({ version: v, ref: parsed.url });
        else out[v.id] = { stubId: stub.id, versionId: v.id, status: "resolved", src };
        continue;
      }
      if (invalid) {
        out[v.id] = { stubId: stub.id, versionId: v.id, status: "invalid", reason: "Server artwork reference failed validation." };
        continue;
      }
      stillMissing.push(v);
    }

    if (stillMissing.length > 0 && (options.creativeLookup || (options.useCreativeApi && signedIn))) {
      const readCreativeFromServer =
        options.creativeLookup ??
        (async (projectId: string, sig?: AbortSignal) => {
          try {
            const res = await fetchImpl("/api/creative", {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                projectId,
                operation: "list",
                actionId: safeActionId(),
                payload: { brief_id: briefIdForStub(projectId), limit: 100 },
              }),
              signal: sig,
            });
            if (!res.ok) return { status: res.status };
            const body = (await res.json()) as { result?: { items?: CreativeVersionItem[] } };
            return { status: res.status, items: Array.isArray(body?.result?.items) ? body.result.items : [] };
          } catch {
            return null;
          }
        });
      try {
        creativeReply = await readCreativeFromServer(stub.id, signal);
      } catch {
        creativeReply = null;
      }
    }

    const expectedBrief = briefIdForStub(stub.id);
    for (const v of stillMissing) {
      if (creativeReply?.status === 200 && Array.isArray(creativeReply.items)) {
        const refs = new Set<string>();
        for (const entry of creativeReply.items) {
          if (!entry || typeof entry !== "object" || entry.design_version_id !== v.id ||
              (entry.project_id !== undefined && entry.project_id !== stub.id) ||
              (entry.brief_id !== undefined && entry.brief_id !== expectedBrief)) continue;
          const ref = creativeArtifactToFileRef(entry.artifact);
          if (ref) refs.add(ref);
        }
        if (refs.size > 1) {
          out[v.id] = { stubId: stub.id, versionId: v.id, status: "invalid", reason: "Conflicting server artwork for this version." };
          continue;
        }
        const creativeRef = refs.values().next().value;
        if (creativeRef) {
          directFileFetch.push({ version: v, ref: creativeRef });
          continue;
        }
      }
      if (wallReply?.status === 401 || wallReply?.status === 403 || creativeReply?.status === 401 || creativeReply?.status === 403) {
        out[v.id] = { stubId: stub.id, versionId: v.id, status: "forbidden", reason: "Access to server-saved artwork was refused." };
      } else if (creativeReply?.status === 404) {
        out[v.id] = { stubId: stub.id, versionId: v.id, status: "missing", reason: "This saved artwork was not found on the server." };
      } else {
        out[v.id] = {
          stubId: stub.id,
          versionId: v.id,
          status: "unavailable",
          reason: signedIn ? "Image not kept on this device or on the server." : "Image not kept on this device. Sign in to check server-saved artwork.",
        };
      }
    }
  } else {
    for (const v of needsServerRef) {
      out[v.id] = {
        stubId: stub.id,
        versionId: v.id,
        status: "unavailable",
        reason: "Image not kept on this device. Sign in to check server-saved artwork.",
      };
    }
  }

  if (directFileFetch.length > 0) {
    const settled: ResolvedArtifactRef[] = new Array(directFileFetch.length);
    let next = 0;
    const worker = async () => {
      while (next < directFileFetch.length) {
        const index = next++;
        const { version, ref } = directFileFetch[index];
        settled[index] = signal?.aborted
          ? { stubId: stub.id, versionId: version.id, status: "error", serverRef: ref, reason: "Artwork request was cancelled." }
          : await fetchAuthorizedArtifactFile(ref, stub.id, version.id, fetchImpl, signal);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, directFileFetch.length) }, () => worker()));
    for (const res of settled) {
      if (res.status === "resolved" && res.serverRef) rememberArtifactRef(stub.id, res.versionId, res.serverRef);
      out[res.versionId] = res;
    }
  }

  return out;
}

/**
 * Returns an in-memory view of `stub` with resolved server artwork applied for display only.
 * Refused, missing, or invalid server refs stay explicitly unavailable; `currentVersionId` is never altered.
 */
export function applyResolvedArtifacts(stub: Stub, resolved: Readonly<Record<string, ResolvedArtifactRef>>): Stub {
  let changed = false;
  const versions = stub.versions.map((v) => {
    const r = resolved[v.id];
    if (!r || r.stubId !== stub.id || r.versionId !== v.id) {
      // Until verification finishes, matching server URLs are not evidence of matching pictures.
      const src = v.art.src;
      if (!src || isInline(src) || isStaticBrandAsset(src)) return v;
      changed = true;
      return releaseArt(v);
    }
    if (r.status === "resolved" && r.src) {
      if (v.art.kind === "image" && v.art.src === r.src && !v.art.unavailable) return v;
      changed = true;
      return { ...v, art: { ...v.art, kind: "image" as const, src: r.src, unavailable: false } };
    }
    if (r.status === "forbidden" || r.status === "missing" || r.status === "invalid" || r.status === "error") {
      if (v.art.kind === "procedural" && v.art.src === undefined && v.art.unavailable === true) return v;
      changed = true;
      return { ...v, art: { ...v.art, kind: "procedural" as const, src: undefined, unavailable: true } };
    }
    return v;
  });
  return changed ? { ...stub, versions } : stub;
}
