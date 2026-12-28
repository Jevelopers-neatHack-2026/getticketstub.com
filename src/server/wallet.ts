import "server-only";
import { randomBytes } from "node:crypto";
import type { Stub } from "@/customer/studio/types";
import { listApprovals, type ApprovalView } from "./approval";
import { type RequestContext, requireCapability } from "./context";
import { hashToken, newToken } from "./crypto";
import { HttpError, appOrigin, notFound } from "./http";
import { getStorage, requireStorage, storageAvailable } from "./index";
import { publicStub } from "./project";
import {
  approvalKeyring,
  appleWalletStatus,
  googleWalletStatus,
  requireAppleWalletConfig,
  requireGoogleWalletConfig,
  type WalletProviderStatus,
} from "./signing-keys";
import type { Storage, WalletPassRow, WalletProvider } from "./storage";
import { parseToken } from "./validate";
import {
  buildApplePkpass,
  buildGoogleWalletSaveUrl,
  buildKeepsakePassModel,
  passArtwork,
  passBindingHash,
  selectPassVersion,
} from "./wallet-pass";

export const HANDOFF_TTL_MS = 15 * 60_000;

export interface WalletPassSummary {
  id: string;
  provider: WalletProvider;
  passTypeId: string;
  serialNumber: string;
  revisionId: string;
  status: "active" | "revoked";
  reissueCount: number;
  needsReissue: boolean;
  hasMemoryQr: boolean;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

export interface WalletOverview {
  capabilities: {
    apple: WalletProviderStatus;
    google: WalletProviderStatus;
  };
  signedIn: boolean;
  approved: boolean;
  approvalId: string | null;
  passes: WalletPassSummary[];
}

// Wall sync permits optional fields with non-text values. Do not build a model
// from those records: their issued content cannot be compared reliably.
function hasComparableWalletFields(stub: Stub): boolean {
  // The pass builder omits cleared fields or supplies their defaults.
  const nullableText = (value: unknown) => value == null || typeof value === "string";
  const hiddenFields = stub.personal.hiddenFields;
  if (hiddenFields !== undefined && (!Array.isArray(hiddenFields) || !hiddenFields.every((field) => typeof field === "string"))) return false;
  if (!Array.isArray(stub.versions) || !stub.versions.every((version) =>
    version !== null && typeof version === "object" && typeof version.id === "string"
  )) return false;
  const selected = selectPassVersion(stub);
  if (!nullableText(selected?.edition)) return false;
  const artwork = passArtwork(selected, new Set(hiddenFields));
  if (!artwork.valid) return false;
  if (artwork.lookupUrl) {
    const assets = stub.event.assets;
    if (assets != null && (!Array.isArray(assets) || !assets.every((asset) =>
      asset !== null && typeof asset === "object"
    ))) return false;
  }
  const facts = stub.event.facts;
  if (facts != null && (!Array.isArray(facts) || !facts.every((fact) =>
    fact !== null && typeof fact === "object" && typeof fact.id === "string"
    && nullableText(fact.value) && nullableText(fact.clientEntityKey)
  ))) return false;

  const { subtitle, venue, city, dateISO, seat } = stub.event;
  return [subtitle, venue, city, dateISO, seat, stub.personal.guestName].every(nullableText)
    && nullableText(stub.personal.titleColor);
}

async function summarizeStoredPasses(storage: Storage, rows: WalletPassRow[], stub: Stub, req?: Request) {
  return Promise.all(rows.map(async (row) => {
    // Revoking a share deletes its URL but leaves the issued token on the pass.
    const missingShare = row.status === "active" && row.shareToken !== null
      && (await storage.getShare(row.shareToken)) === null;
    return summarizePass(row, stub, req, missingShare);
  }));
}

function summarizePass(row: WalletPassRow, stub: Stub, req?: Request, missingShare = false): WalletPassSummary {
  let needsReissue = false;
  if (row.status === "active") {
    if (missingShare || row.revisionId !== stub.currentVersionId || !hasComparableWalletFields(stub)) {
      needsReissue = true;
    } else {
      if (row.shareToken !== null && !req) {
        throw new HttpError(503, "origin_unavailable", "The public URL isn't configured on this server.");
      }
      const memoryUrl = row.shareToken !== null && req ? `${appOrigin(req)}/s/${row.shareToken}` : undefined;
      needsReissue = row.bindingHash !== passBindingHash(buildKeepsakePassModel(stub, { memoryUrl }), row.provider);
    }
  }
  return {
    id: row.id,
    provider: row.provider,
    passTypeId: row.passTypeId,
    serialNumber: row.serialNumber,
    revisionId: row.revisionId,
    status: row.status,
    reissueCount: row.reissueCount,
    needsReissue,
    hasMemoryQr: row.shareToken !== null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    revokedAt: row.revokedAt === null ? null : new Date(row.revokedAt).toISOString(),
  };
}

async function activeApprovalFor(tenant: string, stub: Stub): Promise<ApprovalView | null> {
  if (!approvalKeyring()) return null;
  const approvals = await listApprovals(tenant, stub.id);
  return (
    approvals.find(
      (a) =>
        a.status === "active" &&
        a.approval.binding.versionId === stub.currentVersionId &&
        (a.approval.purpose === "print.compose" || a.approval.purpose === "artifact.download"),
    ) ?? null
  );
}

async function actorEmailFor(ctx: RequestContext): Promise<string | null> {
  if (ctx.actor.kind !== "account" || !storageAvailable()) return null;
  const acct = await getStorage().getAccount(ctx.actor.id);
  return acct?.email ?? null;
}

export async function getWalletOverview(ctx: RequestContext, stubId?: string, req?: Request): Promise<WalletOverview> {
  const email = await actorEmailFor(ctx);
  const capabilities = {
    apple: appleWalletStatus(),
    google: googleWalletStatus(email),
  };
  if (ctx.actor.kind !== "account" || !storageAvailable() || !stubId || ctx.role !== "owner") {
    return { capabilities, signedIn: ctx.actor.kind === "account", approved: false, approvalId: null, passes: [] };
  }
  const storage = getStorage();
  const stub = await storage.getWallStub(ctx.tenant.id, stubId);
  if (!stub) {
    return { capabilities, signedIn: true, approved: false, approvalId: null, passes: [] };
  }
  const [passes, approval] = await Promise.all([
    storage.listWalletPasses(ctx.tenant.id, stubId),
    activeApprovalFor(ctx.tenant.id, stub),
  ]);
  return {
    capabilities,
    signedIn: true,
    approved: approval !== null,
    approvalId: approval?.approval.id ?? null,
    passes: await summarizeStoredPasses(storage, passes, stub, req),
  };
}

export type IssuedWalletResult =
  | { kind: "apple"; buffer: Buffer; filename: string; pass: WalletPassSummary; action: "created" | "reused" | "reissued" }
  | { kind: "google"; mode: "live" | "demo"; saveUrl: string; classId: string; objectId: string; pass: WalletPassSummary; action: "created" | "reused" | "reissued" };

export async function issueWalletPass(
  ctx: RequestContext,
  req: Request,
  input: { stubId: string; provider: WalletProvider; includeMemoryQr?: boolean },
): Promise<IssuedWalletResult> {
  requireStorage();
  if (ctx.actor.kind !== "account") {
    throw new HttpError(401, "unauthorized", "Sign in with an emailed link to do that.");
  }
  requireCapability(ctx, "stub.read");
  requireCapability(ctx, "stub.approve");

  const email = await actorEmailFor(ctx);
  // Fail closed on unconfigured / demo-restricted providers before touching DB records.
  const appleCreds = input.provider === "apple" ? requireAppleWalletConfig() : null;
  const googleCfg = input.provider === "google" ? requireGoogleWalletConfig(email) : null;

  const storage = getStorage();
  const stub = await storage.getWallStub(ctx.tenant.id, input.stubId);
  if (!stub) throw notFound();

  const approval = await activeApprovalFor(ctx.tenant.id, stub);
  if (!approval) {
    throw new HttpError(409, "approval_required", "Approve this version in the studio before making a wallet pass.");
  }

  const now = Date.now();
  let shareToken: string | null = null;
  let memoryUrl: string | undefined;
  if (input.includeMemoryQr) {
    requireCapability(ctx, "share.create");
    shareToken = await storage.upsertShare(ctx.tenant.id, publicStub(stub), newToken(9), now);
    memoryUrl = `${appOrigin(req)}/s/${shareToken}`;
  }

  const model = buildKeepsakePassModel(stub, { memoryUrl });
  const bindingHash = passBindingHash(model, input.provider);
  const existing = (await storage.listWalletPasses(ctx.tenant.id, stub.id)).find((p) => p.provider === input.provider);

  if (input.provider === "apple" && appleCreds) {
    const serialNumber = existing?.serialNumber ?? `ts_${randomBytes(10).toString("hex")}`;
    const { row, action } = await storage.upsertWalletPass(
      {
        id: existing?.id ?? `wp_${randomBytes(12).toString("base64url")}`,
        tenant: ctx.tenant.id,
        stubId: stub.id,
        provider: "apple",
        passTypeId: appleCreds.passTypeId,
        serialNumber,
        revisionId: stub.currentVersionId,
        bindingHash,
        approvalId: approval.approval.id,
        shareToken,
      },
      now,
    );
    const buffer = buildApplePkpass(model, appleCreds, { serialNumber: row.serialNumber, now: new Date(now) });
    return {
      kind: "apple",
      buffer,
      filename: `ticketstub-${row.serialNumber.slice(0, 16)}.pkpass`,
      pass: summarizePass(row, stub, req),
      action,
    };
  }

  if (input.provider === "google" && googleCfg) {
    const { creds, mode } = googleCfg;
    const classSuffix = creds.classSuffix || "ticketstub_keepsake_v1";
    const safeStub = stub.id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 32);
    const serialNumber = existing?.serialNumber ?? `ts_${safeStub}_${randomBytes(6).toString("hex")}`;
    const { row, action } = await storage.upsertWalletPass(
      {
        id: existing?.id ?? `wp_${randomBytes(12).toString("base64url")}`,
        tenant: ctx.tenant.id,
        stubId: stub.id,
        provider: "google",
        passTypeId: `${creds.issuerId}.${classSuffix}`,
        serialNumber,
        revisionId: stub.currentVersionId,
        bindingHash,
        approvalId: approval.approval.id,
        shareToken,
      },
      now,
    );
    const built = buildGoogleWalletSaveUrl(model, creds, {
      objectSuffix: row.serialNumber,
      origin: appOrigin(req),
      nowMs: now,
    });
    return {
      kind: "google",
      mode,
      saveUrl: built.saveUrl,
      classId: built.classId,
      objectId: built.objectId,
      pass: summarizePass(row, stub, req),
      action,
    };
  }

  throw new HttpError(503, "wallet_unconfigured", "Wallet passes aren't set up on this server yet.");
}

export async function revokeWalletPass(ctx: RequestContext, stubId: string, provider: WalletProvider): Promise<"revoked" | "already" | "missing"> {
  requireStorage();
  if (ctx.actor.kind !== "account") throw new HttpError(401, "unauthorized", "Sign in with an emailed link to do that.");
  requireCapability(ctx, "stub.read");
  const storage = getStorage();
  const now = Date.now();
  const result = await storage.revokeWalletPass(ctx.tenant.id, stubId, provider, now);
  if (result !== "missing") {
    await storage.revokeWalletHandoffs(ctx.tenant.id, stubId, now, provider);
  }
  return result;
}

function targetPassRevoked(passes: { provider: WalletProvider; status: string }[], provider: WalletProvider | "any"): boolean {
  return provider === "any"
    ? passes.some((p) => p.status === "revoked")
    : passes.some((p) => p.provider === provider && p.status === "revoked");
}

export async function createPhoneHandoff(
  ctx: RequestContext,
  stubId: string,
  provider: WalletProvider | "any" = "any",
): Promise<{ token: string; path: string; expiresAt: string }> {
  requireStorage();
  if (ctx.actor.kind !== "account") throw new HttpError(401, "unauthorized", "Sign in with an emailed link to do that.");
  requireCapability(ctx, "stub.read");
  const storage = getStorage();
  const stub = await storage.getWallStub(ctx.tenant.id, stubId);
  if (!stub) throw notFound();
  const passes = await storage.listWalletPasses(ctx.tenant.id, stubId);
  if (targetPassRevoked(passes, provider)) {
    throw new HttpError(409, "wallet_revoked", "This pass record was revoked. Reissue the pass before sending it to a phone.");
  }
  const token = newToken(18);
  const now = Date.now();
  const expiresAt = now + HANDOFF_TTL_MS;
  await storage.createWalletHandoff(hashToken(token), { tenant: ctx.tenant.id, stubId, provider, kind: "phone" }, now, expiresAt);
  return { token, path: `/wallet/h/${token}`, expiresAt: new Date(expiresAt).toISOString() };
}

export async function resolvePhoneHandoff(rawToken: string, req?: Request): Promise<{
  stub: Stub;
  provider: WalletProvider | "any";
  expiresAt: string;
  capabilities: { apple: WalletProviderStatus; google: WalletProviderStatus };
  passes: WalletPassSummary[];
}> {
  requireStorage();
  const token = parseToken(rawToken);
  const storage = getStorage();
  const res = await storage.getWalletHandoff(hashToken(token), Date.now());
  if (res.status === "expired") {
    throw new HttpError(410, "expired", "This link has expired. Ask whoever sent it for a new one.");
  }
  if (res.status !== "active") throw notFound();
  if (targetPassRevoked(res.passes, res.provider)) throw notFound();
  const acct = await storage.getAccount(res.tenant);
  return {
    stub: publicStub(res.stub),
    provider: res.provider,
    expiresAt: new Date(res.expiresAt).toISOString(),
    capabilities: {
      apple: appleWalletStatus(),
      google: googleWalletStatus(acct?.email ?? null),
    },
    passes: await summarizeStoredPasses(storage, res.passes, res.stub, req),
  };
}
