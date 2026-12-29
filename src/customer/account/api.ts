"use client";
// The account API client. Every call fails soft: a missing server, a network error or an odd reply
// becomes an ApiError the caller can ignore, so the signed-out, local-only app keeps working.
import type { Order } from "@/customer/pages/commerce";
import { withReadableCorrectionMetadata } from "@/customer/studio/facts/correction-metadata";
import type { Stub } from "@/customer/studio/types";
import type { ApprovalDrift, ApprovalSummary, Composition } from "@/customer/studio/approval/printed";
import { SAVING_OFF_CODE, markSavingOff } from "./saving";
import { readApprovalHistory, readApprovalResult } from "./approval-reply";

export interface Account {
  id: string;
  email: string;
  sessionMarker?: string;
}
export type LinkReason = "save" | "checkout" | "claim";

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

async function call<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  readApproval?: (reply: unknown, status: number) => T,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network", "We couldn't reach the server.");
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON: a 404 page, or no server at all */
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    if (err?.code === SAVING_OFF_CODE) markSavingOff();
    if (readApproval) {
      const allowed = [SAVING_OFF_CODE, "approval_conflict", "approval_unavailable", "signing_unavailable", "unauthorized", "forbidden", "not_found", "rate_limited", "bad_request", "bad_origin"];
      throw new ApiError(typeof err?.code === "string" && allowed.includes(err.code) ? err.code : "unknown", "Something went wrong.", res.status);
    }
    throw new ApiError(err?.code ?? "unavailable", err?.message ?? "Something went wrong.", res.status);
  }
  // Even an unreadable 2xx reply can follow a saved approval.
  if (readApproval) return readApproval(data, res.status);
  if (data === null || typeof data !== "object") throw new ApiError("unavailable", "The server sent something we didn't expect.", res.status);
  return data as T;
}

export interface SyncReply {
  stubs: Stub[];
  deleted: string[];
  now: number;
  revision?: number;
  incarnations?: Record<string, number>;
}

export class SyncConflictError extends ApiError {
  constructor(
    message: string,
    public readonly current: SyncReply,
  ) {
    super("conflict", message, 409);
  }
}
export interface ClaimInfo {
  stub: Stub;
  guestName: string;
  seat?: string;
  claimed: boolean;
  expired: boolean;
}
export interface GiftInfo {
  stub: Stub;
  to: string;
  message: string;
  openedAt: number | null;
}
export interface ProjectEventRecord {
  schema: string;
  type: string;
  at: number;
  requestId: string;
  actor: "account" | "guest" | "anonymous";
  projectRef?: string;
  mode: "sandbox" | "live";
  fields: Record<string, string | number | boolean>;
}
export interface ProjectEventsReply {
  schema: string;
  project: { kind: "stub" | "event"; ref: string };
  events: ProjectEventRecord[];
}
/** An artwork approval as the owner sees it (GT-06B). `approval.binding` holds hashes, never content. */
export interface ApprovalInfo {
  approval: { id: string; purpose: "print.compose" | "artifact.download"; issuedAt: string; expiresAt: string; binding: { versionId: string; composition: Composition } };
  status: "active" | "revoked" | "expired" | "stale";
  revokedAt: string | null;
  /** Owner-only extras for the review sheet (GT-06B.1). */
  summary: ApprovalSummary | null;
  drift: ApprovalDrift | null;
}
export interface OrganizerEventReply {
  eventId: string;
  claims: { token: string; name: string; seat?: string }[];
}

export type WalletCapability = "live" | "demo" | "demo_restricted" | "unconfigured";

export interface WalletProviderStatusInfo {
  capability: WalletCapability;
  reason: "ok" | "missing_credentials" | "invalid_credentials" | "public_disabled" | "demo_restricted";
}

export interface WalletPassSummary {
  id: string;
  provider: "apple" | "google";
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

export interface WalletOverviewReply {
  capabilities: {
    apple: WalletProviderStatusInfo;
    google: WalletProviderStatusInfo;
  };
  signedIn: boolean;
  approved: boolean;
  approvalId: string | null;
  passes: WalletPassSummary[];
}

export interface GoogleWalletSaveReply {
  provider: "google";
  mode: "live" | "demo";
  saveUrl: string;
  classId: string;
  objectId: string;
  pass: WalletPassSummary;
  action: "created" | "reused" | "reissued";
}

export interface WalletHandoffReply {
  token: string;
  path: string;
  expiresAt: string;
}

export interface WalletHandoffResolveReply {
  stub: Stub;
  provider: "apple" | "google" | "any";
  expiresAt: string;
  capabilities: {
    apple: WalletProviderStatusInfo;
    google: WalletProviderStatusInfo;
  };
  passes: WalletPassSummary[];
}

export const api = {
  me: async () => {
    const res = await call<{ account: Account | null; storage?: "ok" | "unavailable" }>("GET", "/api/auth/me");
    if (res.storage === "unavailable") markSavingOff();
    return res.account;
  },
  link: (email: string, reason: LinkReason, returnTo?: string) => call<{ ok: true; sandbox?: true; devLink?: string }>("POST", "/api/auth/link", { email, reason, returnTo }),
  signOut: () => call<{ ok: true }>("POST", "/api/auth/signout", {}),
  sync: async (
    stubs: Stub[],
    deleted: string[],
    opts?: { expectedRevision?: number; incarnations?: Record<string, number>; signal?: AbortSignal },
  ): Promise<SyncReply> => {
    const payload = {
      stubs: stubs.map(withReadableCorrectionMetadata),
      deleted,
      ...(opts?.expectedRevision !== undefined ? { expectedRevision: opts.expectedRevision } : {}),
      ...(opts?.incarnations && Object.keys(opts.incarnations).length > 0 ? { incarnations: opts.incarnations } : {}),
    };
    let res: Response;
    try {
      res = await fetch("/api/wall/sync", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: opts?.signal,
      });
    } catch {
      throw new ApiError("network", "We couldn't reach the server.");
    }
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* not JSON */
    }
    if (res.status === 409 && data !== null && typeof data === "object") {
      const conflict = data as Partial<SyncReply> & { error?: { message?: string } };
      if (Array.isArray(conflict.stubs) && Array.isArray(conflict.deleted)) {
        throw new SyncConflictError(
          conflict.error?.message ?? "Your wall changed in another tab or device.",
          {
            stubs: conflict.stubs,
            deleted: conflict.deleted,
            now: typeof conflict.now === "number" ? conflict.now : Date.now(),
            ...(typeof conflict.revision === "number" ? { revision: conflict.revision } : {}),
            ...(conflict.incarnations ? { incarnations: conflict.incarnations } : {}),
          },
        );
      }
    }
    if (!res.ok) {
      const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
      throw new ApiError(err?.code ?? "unavailable", err?.message ?? "Something went wrong.", res.status);
    }
    if (data === null || typeof data !== "object") throw new ApiError("unavailable", "The server sent something we didn't expect.", res.status);
    return data as SyncReply;
  },
  setPublic: (isPublic: boolean) => call<{ token: string | null }>("PUT", "/api/wall/public", { isPublic }),
  /** "Stop sharing" the public page: private, and the old link dies for good. */
  stopSharingWall: () => call<{ token: string | null }>("PUT", "/api/wall/public", { isPublic: false, rotate: true }),
  /** "Stop sharing" one stub: its share link answers 404 from now on. */
  stopSharing: (stubId: string) => call<{ ok: true; revoked: boolean }>("POST", "/api/share/revoke", { stubId }),
  /** A gift: the message is stored under its own token, never in a share. The reply's sharePath is the link to hand over. */
  createGift: (stubId: string, to: string, message: string) => call<{ giftToken: string; sharePath: string }>("POST", "/api/gift", { stub: stubId, to, message }),
  gift: (giftToken: string) => call<GiftInfo>("GET", `/api/gift/${encodeURIComponent(giftToken)}`),
  /** Takes a gift back: the message is deleted and the link answers 404. */
  revokeGift: (giftToken: string) => call<{ ok: true; revoked: boolean }>("DELETE", `/api/gift/${encodeURIComponent(giftToken)}`),
  publicWall: (token: string) => call<{ stubs: Stub[] }>("GET", `/api/u/${encodeURIComponent(token)}`),
  order: (order: Omit<Order, "id" | "mode" | "createdAt">, attemptId: string) => call<{ order: Order; checkoutUrl?: string }>("POST", "/api/orders", { order, attemptId }),
  recoverOrderShipment: (orderId: string, shipmentId: string) =>
    call<{ order: Order }>("PATCH", "/api/orders", { orderId, recoverShipmentId: shipmentId }),
  share: (stub: Stub) => call<{ token: string }>("POST", "/api/share", { stub }),
  sharedStub: (token: string) => call<{ stub: Stub }>("GET", `/api/share/${encodeURIComponent(token)}`),
  publishEvent: (title: string, stub: Stub, guests: { name: string; seat?: string }[], expectedAccountId: string, expiresInDays?: number) =>
    call<OrganizerEventReply>("POST", "/api/organizer/events", { title, stub, guests, expectedAccountId, expiresInDays }),
  claimInfo: (token: string) => call<ClaimInfo>("GET", `/api/claim/${encodeURIComponent(token)}`),
  orders: async () => (await call<{ orders: Order[] }>("GET", "/api/orders")).orders,
  projectEvents: (projectSelector: string) =>
    call<ProjectEventsReply>("GET", `/api/events?project=${encodeURIComponent(projectSelector)}`),
  changeEmail: (email: string) => call<{ ok: true; sandbox?: true; devLink?: string }>("POST", "/api/account/email", { email }),
  deleteAccount: (confirm: string) => call<{ ok: true }>("DELETE", "/api/account", { confirm }),
  /** The owner's approvals for one stub, newest first. 404 when the stub isn't on their wall. */
  approvals: (stubId: string) =>
    call("GET", `/api/approvals?project=stub:${encodeURIComponent(stubId)}`, undefined, (reply, status) => {
      const result = readApprovalHistory(reply, stubId);
      if (!result) throw new ApiError("unavailable", "The server sent something we didn't expect.", status);
      return result;
    }),
  /** Approves the selected version for printing. `expectedVersionId` is the one on screen; the server refuses (409) if it has moved on. */
  approve: (stubId: string, expectedVersionId: string, expectedComposition: Composition) =>
    call("POST", "/api/approvals", { stubId, purpose: "print.compose", expectedVersionId }, (reply, status) => {
      const result = readApprovalResult(reply, stubId, expectedVersionId, expectedComposition);
      if (!result) throw new ApiError("approval_unconfirmed", "We couldn't confirm your print approval.", status);
      return result;
    }),
  revokeApproval: (stubId: string, approvalId: string) => call<{ ok: true; already: boolean }>("POST", "/api/approvals/revoke", { stubId, approvalId }),
  claim: (token: string) => call<{ stub: Stub }>("POST", `/api/claim/${encodeURIComponent(token)}`, {}),
  walletOverview: (stubId?: string) =>
    call<WalletOverviewReply>("GET", stubId ? `/api/wallet?stubId=${encodeURIComponent(stubId)}` : "/api/wallet"),
  issueGoogleWallet: (stubId: string, includeMemoryQr = false) =>
    call<GoogleWalletSaveReply>("POST", "/api/wallet", { stubId, provider: "google", includeMemoryQr }),
  downloadApplePkpass: async (stubId: string, includeMemoryQr = false): Promise<{ blob: Blob; filename: string; action: string }> => {
    let res: Response;
    try {
      res = await fetch("/api/wallet", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stubId, provider: "apple", includeMemoryQr }),
      });
    } catch {
      throw new ApiError("network", "We couldn't reach the server.");
    }
    if (!res.ok) {
      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        /* non-JSON failure */
      }
      const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
      if (err?.code === SAVING_OFF_CODE) markSavingOff();
      throw new ApiError(err?.code ?? "unavailable", err?.message ?? "Something went wrong.", res.status);
    }
    const cd = res.headers.get("content-disposition") ?? "";
    const fnMatch = /filename="([^"]+)"/.exec(cd);
    return {
      blob: await res.blob(),
      filename: fnMatch?.[1] ?? "ticketstub.pkpass",
      action: res.headers.get("x-ticketstub-pass-action") ?? "created",
    };
  },
  revokeWalletPass: (stubId: string, provider: "apple" | "google") =>
    call<{ ok: true; already: boolean }>("POST", "/api/wallet/revoke", { stubId, provider }),
  createWalletHandoff: (stubId: string, provider: "apple" | "google" | "any" = "any") =>
    call<WalletHandoffReply>("POST", "/api/wallet/handoff", { stubId, provider }),
  resolveWalletHandoff: (token: string) =>
    call<WalletHandoffResolveReply>("GET", `/api/wallet/handoff/${encodeURIComponent(token)}`),
};

export const EMAIL_RE = /^\S+@\S+\.\S+$/;
