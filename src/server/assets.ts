import "server-only";
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ASSET_POLICY,
  sha256HexBytes,
  validateOwnAssetCandidate,
} from "@/customer/studio/assets/assets";
import type { OwnAssetMime, OwnAssetRecord } from "@/customer/studio/types";
import type { RequestContext } from "./context";
import { storeDataUrl } from "./files";
import { HttpError } from "./http";
import { getStorage } from "./index";

const ASSET_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const FILE_FROM_SRC = /^\/api\/files\/([a-f0-9]{64}\.(?:png|jpg|webp))$/;

export function ensureOwnerAssetsTable(db: DatabaseSync): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS owner_assets (" +
      "owner_tenant TEXT NOT NULL," +
      "asset_id TEXT NOT NULL," +
      "version INTEGER NOT NULL DEFAULT 1," +
      "asset_hash TEXT NOT NULL," +
      "file_name TEXT NOT NULL," +
      "name TEXT NOT NULL," +
      "mime TEXT NOT NULL," +
      "width INTEGER NOT NULL," +
      "height INTEGER NOT NULL," +
      "bytes INTEGER NOT NULL," +
      "has_transparency INTEGER NOT NULL DEFAULT 0," +
      "scope TEXT NOT NULL," +
      "owner_declared_rights INTEGER NOT NULL DEFAULT 0," +
      "low_print_res INTEGER NOT NULL DEFAULT 0," +
      "status TEXT NOT NULL DEFAULT 'active'," +
      "created_at INTEGER NOT NULL," +
      "replaced_at INTEGER," +
      "PRIMARY KEY (owner_tenant, asset_id)" +
    ");" +
    "CREATE INDEX IF NOT EXISTS owner_assets_file ON owner_assets(file_name, owner_tenant);",
  );
}

interface OwnerAssetDbRow {
  owner_tenant: string;
  asset_id: string;
  version: number;
  asset_hash: string;
  file_name: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  has_transparency: number;
  scope: "organizer_event" | "personal_stub";
  owner_declared_rights: number;
  low_print_res: number;
  status: "active" | "removed" | "revoked";
  created_at: number;
  replaced_at: number | null;
}

function toRecord(r: OwnerAssetDbRow): OwnAssetRecord {
  return {
    id: r.asset_id,
    version: Number(r.version),
    assetHash: r.asset_hash,
    name: r.name,
    mime: r.mime as OwnAssetMime,
    width: Number(r.width),
    height: Number(r.height),
    bytes: Number(r.bytes),
    hasTransparency: Number(r.has_transparency) === 1,
    src: `/api/files/${r.file_name}`,
    origin: "user_provided",
    usagePermission: {
      granted: Number(r.owner_declared_rights) === 1,
      ownerDeclaredRights: Number(r.owner_declared_rights) === 1,
      scope: r.scope,
      recordedAt: new Date(Number(r.created_at)).toISOString(),
      generativeRefAllowed: false,
    },
    lowPrintRes: Number(r.low_print_res) === 1,
    status: r.status,
    createdAt: new Date(Number(r.created_at)).toISOString(),
    ...(r.replaced_at !== null ? { replacedAt: new Date(Number(r.replaced_at)).toISOString() } : {}),
  };
}

function requireAssetOwner(ctx: RequestContext, scope?: "organizer_event" | "personal_stub"): string {
  if (ctx.actor.kind === "anonymous") {
    throw new HttpError(401, "unauthorized", "Sign in or start a draft on this device to manage your assets.");
  }
  if (scope === "organizer_event" && ctx.actor.kind !== "account") {
    throw new HttpError(401, "unauthorized", "Sign in with your organizer account to upload organizer assets.");
  }
  return ctx.tenant.id;
}

const storageDb = (): DatabaseSync => (getStorage() as unknown as { db: DatabaseSync }).db;

export function listOwnerAssets(ctx: RequestContext): OwnAssetRecord[] {
  const owner = requireAssetOwner(ctx);
  const db = storageDb();
  ensureOwnerAssetsTable(db);
  const rows = db
    .prepare("SELECT * FROM owner_assets WHERE owner_tenant = ? AND status != 'removed' ORDER BY created_at DESC, asset_id ASC LIMIT 100")
    .all(owner) as unknown as OwnerAssetDbRow[];
  return rows.map(toRecord);
}

export interface UploadOwnerAssetInput {
  dataUrl: string;
  name: string;
  declaredMime?: string;
  scope: "organizer_event" | "personal_stub";
  ownerDeclaredRights: boolean;
  replaceAssetId?: string;
  targetWidthIn?: number;
}

const DATA_URL = /^data:([^;]+);base64,([A-Za-z0-9+/]+={0,2})$/;

export async function uploadOwnerAsset(ctx: RequestContext, input: UploadOwnerAssetInput): Promise<OwnAssetRecord> {
  const owner = requireAssetOwner(ctx, input.scope);
  if (!input.ownerDeclaredRights) {
    throw new HttpError(400, "bad_request", "Confirm that you have rights to use this asset before uploading.");
  }
  if (input.dataUrl.length > Math.ceil((ASSET_POLICY.maxBytes * 4) / 3) + 128) {
    throw new HttpError(413, "too_large", "Image exceeds the 6 MB upload limit. Export a smaller file and retry.");
  }
  const m = DATA_URL.exec(input.dataUrl.trim());
  if (!m) {
    throw new HttpError(400, "bad_image", "Send a valid base64 PNG, JPEG, or WebP data URL.");
  }
  const bytes = Buffer.from(m[2], "base64");
  const check = validateOwnAssetCandidate({
    bytes,
    declaredMime: input.declaredMime ?? m[1],
    targetWidthIn: input.targetWidthIn,
  });
  if (!check.ok) {
    throw new HttpError(check.code === "too_large" ? 413 : 400, "bad_image", check.message);
  }

  const db = storageDb();
  ensureOwnerAssetsTable(db);
  const replaceId = input.replaceAssetId;
  const findReplacement = () => {
    if (typeof replaceId !== "string" || !ASSET_ID_RE.test(replaceId)) {
      throw new HttpError(404, "not_found", "Asset not found.");
    }
    const row = db.prepare("SELECT * FROM owner_assets WHERE owner_tenant = ? AND asset_id = ?")
      .get(owner, replaceId) as unknown as OwnerAssetDbRow | undefined;
    if (!row) throw new HttpError(404, "not_found", "Asset not found.");
    return row;
  };
  if (replaceId !== undefined) findReplacement();

  const assetHash = await sha256HexBytes(bytes);
  const now = Date.now();
  const cleanName = input.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120) || "asset";
  const persistFile = () => {
    const fileUrl = storeDataUrl(`data:${check.header.mime};base64,${bytes.toString("base64")}`);
    const fileMatch = FILE_FROM_SRC.exec(fileUrl);
    if (!fileMatch) throw new HttpError(500, "internal", "Failed to persist stored file.");
    return fileMatch[1];
  };

  if (replaceId !== undefined) {
    // Recheck under a write lock after hashing, so deletion or another replacement cannot
    // invalidate the target or the version between this check and the update.
    db.exec("BEGIN IMMEDIATE");
    try {
      findReplacement();
      const fileName = persistFile();
      db.prepare(
        "UPDATE owner_assets SET version = version + 1, asset_hash = ?, file_name = ?, name = ?, mime = ?, width = ?, height = ?, bytes = ?, has_transparency = ?, scope = ?, owner_declared_rights = 1, low_print_res = ?, status = 'active', replaced_at = ? WHERE owner_tenant = ? AND asset_id = ?",
      ).run(
        assetHash, fileName, cleanName, check.header.mime, check.header.width, check.header.height,
        bytes.length, check.header.hasTransparency ? 1 : 0, input.scope, check.lowPrintRes ? 1 : 0,
        now, owner, replaceId,
      );
      const updated = findReplacement();
      db.exec("COMMIT");
      return toRecord(updated);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const fileName = persistFile();

  const assetId = `ast_${randomBytes(9).toString("base64url")}`;
  db.prepare(
    "INSERT INTO owner_assets (owner_tenant, asset_id, version, asset_hash, file_name, name, mime, width, height, bytes, has_transparency, scope, owner_declared_rights, low_print_res, status, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'active', ?)",
  ).run(
    owner,
    assetId,
    assetHash,
    fileName,
    cleanName,
    check.header.mime,
    check.header.width,
    check.header.height,
    bytes.length,
    check.header.hasTransparency ? 1 : 0,
    input.scope,
    check.lowPrintRes ? 1 : 0,
    now,
  );
  const row = db
    .prepare("SELECT * FROM owner_assets WHERE owner_tenant = ? AND asset_id = ?")
    .get(owner, assetId) as unknown as OwnerAssetDbRow;
  return toRecord(row);
}

export function getOwnerAsset(ctx: RequestContext, assetId: string): OwnAssetRecord {
  const owner = requireAssetOwner(ctx);
  if (!ASSET_ID_RE.test(assetId)) throw new HttpError(404, "not_found", "Asset not found.");
  const db = storageDb();
  ensureOwnerAssetsTable(db);
  const row = db
    .prepare("SELECT * FROM owner_assets WHERE owner_tenant = ? AND asset_id = ?")
    .get(owner, assetId) as unknown as OwnerAssetDbRow | undefined;
  if (!row) throw new HttpError(404, "not_found", "Asset not found.");
  return toRecord(row);
}

export function removeOrRevokeOwnerAsset(ctx: RequestContext, assetId: string, mode: "removed" | "revoked" = "removed"): { ok: true; status: "removed" | "revoked" } {
  const owner = requireAssetOwner(ctx);
  if (!ASSET_ID_RE.test(assetId)) throw new HttpError(404, "not_found", "Asset not found.");
  const db = storageDb();
  ensureOwnerAssetsTable(db);
  const row = db
    .prepare("SELECT * FROM owner_assets WHERE owner_tenant = ? AND asset_id = ?")
    .get(owner, assetId) as unknown as OwnerAssetDbRow | undefined;
  if (!row) throw new HttpError(404, "not_found", "Asset not found.");
  db.prepare("UPDATE owner_assets SET status = ?, replaced_at = ? WHERE owner_tenant = ? AND asset_id = ?").run(
    mode,
    Date.now(),
    owner,
    assetId,
  );
  return { ok: true, status: mode };
}
