import "server-only";
import { X509Certificate, createPrivateKey, randomBytes } from "node:crypto";
import { APPROVAL_TTL_MS } from "./approval-token";
import { ORDER_AUTH_TTL_MS } from "./order-auth-token";
import { isLiveRuntime } from "./context";
import { HttpError } from "./http";
import { loadKeyring, type Keyring, type KeysetProblem } from "./keyring";
import type { ApplePassCredentials, GoogleWalletCredentials } from "./wallet-pass";

// The environment bindings for the versioned token key sets (integration-evals decision 0003, row K4). Each token class
// has its own key set, so one leaked secret can mint only one class:
//   APPROVAL_SIGNING_KEYS    artwork approvals (ticketstub.approval/1, 7-day tokens)
//   ORDER_AUTH_SIGNING_KEYS  order authorizations (ticketstub.order-authorization/1, 15-minute tokens)
// ORDER_AUTH_CONSUMER_KEY is not a token key: it only signs consumer requests (order-authorization.ts).
// CONTEXT_SECRET stays a single key, for five-minute context tokens only (context.ts). The format and the rules are in
// keyring.ts and docs/architecture/identity.md "Signing keys".

export const APPROVAL_KEYS_ENV = "APPROVAL_SIGNING_KEYS";
export const ORDER_AUTH_KEYS_ENV = "ORDER_AUTH_SIGNING_KEYS";
const ORDER_AUTH_CONSUMER_ENV = "ORDER_AUTH_CONSUMER_KEY";

const g = globalThis as unknown as { __ticketstubKeyringFallback?: Map<string, Buffer>; __ticketstubKeyringWarned?: Set<string> };

/**
 * Outside live mode, an unset key set signs with a random key that lives as long as the process (tokens die on restart).
 * A production build (NODE_ENV=production) that is not in live runtime gets a warning once: a deployment that forgot or
 * mistyped TICKETSTUB_RUNTIME_MODE would otherwise run on throwaway keys with records marked mode "sandbox".
 */
function fallbackKey(name: string): Buffer {
  if (process.env.NODE_ENV === "production") warn(name, "fallback_in_production");
  const m = (g.__ticketstubKeyringFallback ??= new Map());
  let k = m.get(name);
  if (!k) m.set(name, (k = randomBytes(32)));
  return k;
}

/** Once per process and problem: the variable name and a fixed code, never a value. */
function warn(name: string, problem: KeysetProblem | "fallback_in_production") {
  const seen = (g.__ticketstubKeyringWarned ??= new Set());
  if (seen.has(`${name}:${problem}`)) return;
  seen.add(`${name}:${problem}`);
  console.error(
    problem === "fallback_in_production"
      ? `[signing-keys] ${name} is unset and TICKETSTUB_RUNTIME_MODE is not "live" in a production build: signing with a per-process random key (records say mode "sandbox")`
      : `[signing-keys] ${name} unavailable: ${problem}`,
  );
}

/** A single-key secret's raw string (keyring.ts compares it in both readings: text and base64url). */
function secret(name: string): string[] {
  const s = process.env[name]?.trim();
  return s ? [s] : [];
}

/** Every key string another key set's variable holds, without validating it, so no two token classes share a key. */
function setKeyStrings(name: string): string[] {
  try {
    const doc = JSON.parse(process.env[name] ?? "") as { keys?: { key?: unknown }[] };
    return (Array.isArray(doc.keys) ? doc.keys : []).flatMap((e) => (typeof e?.key === "string" && e.key ? [e.key] : []));
  } catch {
    return [];
  }
}

function keyringFor(name: string, retentionMs: number, forbidden: string[]): Keyring | null {
  const r = loadKeyring({ name, raw: process.env[name], live: isLiveRuntime(), retentionMs, forbidden, fallback: () => fallbackKey(name) });
  if (r.ok) return r.keyring;
  warn(name, r.problem);
  return null;
}

/** The approval keyring, or null when it is unset in live mode or invalid in any mode (then nothing verifies). */
export function approvalKeyring(): Keyring | null {
  return keyringFor(APPROVAL_KEYS_ENV, APPROVAL_TTL_MS, [...secret("CONTEXT_SECRET"), ...secret(ORDER_AUTH_CONSUMER_ENV), ...setKeyStrings(ORDER_AUTH_KEYS_ENV)]);
}

/** The approval keyring for issuing. Throws 503 signing_unavailable when there is none, before anything is written. */
export function requireApprovalKeyring(): Keyring {
  const k = approvalKeyring();
  if (!k) throw new HttpError(503, "signing_unavailable", "Approvals aren't set up on this server yet.");
  return k;
}

/** The order-authorization keyring, or null when it is unset in live mode or invalid in any mode (then nothing verifies). */
export function orderAuthKeyring(): Keyring | null {
  return keyringFor(ORDER_AUTH_KEYS_ENV, ORDER_AUTH_TTL_MS, [...secret("CONTEXT_SECRET"), ...secret(ORDER_AUTH_CONSUMER_ENV), ...setKeyStrings(APPROVAL_KEYS_ENV)]);
}

/** The order-authorization keyring for issuing. Throws 503 signing_unavailable when there is none, before anything is written. */
export function requireOrderAuthKeyring(): Keyring {
  const k = orderAuthKeyring();
  if (!k) throw new HttpError(503, "signing_unavailable", "Order authorization isn't set up on this server yet.");
  return k;
}

// ---------------------------------------------------------------------------------------------
// Wallet pass signing credentials (server-only; never log values or return them to clients)
// ---------------------------------------------------------------------------------------------

export type WalletCapability = "live" | "demo" | "demo_restricted" | "unconfigured";

export interface WalletProviderStatus {
  capability: WalletCapability;
  reason: "ok" | "missing_credentials" | "invalid_credentials" | "public_disabled" | "demo_restricted";
}

const normalizePem = (raw: string | undefined): string => {
  const t = raw?.trim() ?? "";
  if (!t) return "";
  if (t.includes("-----BEGIN ")) return t.replace(/\\n/g, "\n");
  try {
    const decoded = Buffer.from(t, "base64").toString("utf8");
    return decoded.includes("-----BEGIN ") ? decoded : "";
  } catch {
    return "";
  }
};

export const isWalletPublicEnabled = (): boolean =>
  isLiveRuntime() && process.env.TICKETSTUB_WALLET_PUBLIC?.trim() === "1";

function loadAppleCredentials(): { ok: true; creds: ApplePassCredentials } | { ok: false; reason: "missing_credentials" | "invalid_credentials" } {
  const passTypeId = process.env.APPLE_PASS_TYPE_ID?.trim() ?? "";
  const teamId = process.env.APPLE_TEAM_ID?.trim() ?? "";
  const passCertPem = normalizePem(process.env.APPLE_PASS_CERT_PEM);
  const passKeyPem = normalizePem(process.env.APPLE_PASS_KEY_PEM);
  const wwdrCertPem = normalizePem(process.env.APPLE_WWDR_CERT_PEM);
  const passKeyPassphrase = process.env.APPLE_PASS_KEY_PASSPHRASE?.trim() || undefined;
  if (!passTypeId || !teamId || !passCertPem || !passKeyPem || !wwdrCertPem) {
    return { ok: false, reason: "missing_credentials" };
  }
  if (!/^[A-Za-z0-9.]{3,128}$/.test(passTypeId) || !/^[A-Z0-9]{10}$/.test(teamId)) {
    return { ok: false, reason: "invalid_credentials" };
  }
  try {
    new X509Certificate(passCertPem);
    new X509Certificate(wwdrCertPem);
    createPrivateKey({ key: passKeyPem, ...(passKeyPassphrase ? { passphrase: passKeyPassphrase } : {}) });
  } catch {
    return { ok: false, reason: "invalid_credentials" };
  }
  return { ok: true, creds: { passTypeId, teamId, passCertPem, passKeyPem, passKeyPassphrase, wwdrCertPem } };
}

export function appleWalletStatus(): WalletProviderStatus {
  const loaded = loadAppleCredentials();
  if (!loaded.ok) return { capability: "unconfigured", reason: loaded.reason };
  if (!isWalletPublicEnabled()) return { capability: "unconfigured", reason: "public_disabled" };
  return { capability: "live", reason: "ok" };
}

export function requireAppleWalletConfig(): ApplePassCredentials {
  const loaded = loadAppleCredentials();
  if (!loaded.ok || !isWalletPublicEnabled()) {
    throw new HttpError(503, "wallet_unconfigured", "Apple Wallet passes aren't set up on this server yet.");
  }
  return loaded.creds;
}

function loadGoogleCredentials(): { ok: true; creds: GoogleWalletCredentials } | { ok: false; reason: "missing_credentials" | "invalid_credentials" } {
  const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID?.trim() ?? "";
  const serviceAccountEmail = process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?.trim() ?? "";
  const privateKeyPem = normalizePem(process.env.GOOGLE_WALLET_PRIVATE_KEY);
  const classSuffix = process.env.GOOGLE_WALLET_CLASS_SUFFIX?.trim() || "ticketstub_keepsake_v1";
  if (!issuerId || !serviceAccountEmail || !privateKeyPem) {
    return { ok: false, reason: "missing_credentials" };
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(issuerId) || !/^\S+@\S+\.\S+$/.test(serviceAccountEmail) || !/^[A-Za-z0-9._-]{1,64}$/.test(classSuffix)) {
    return { ok: false, reason: "invalid_credentials" };
  }
  try {
    const key = createPrivateKey(privateKeyPem);
    if (key.asymmetricKeyType !== "rsa") return { ok: false, reason: "invalid_credentials" };
  } catch {
    return { ok: false, reason: "invalid_credentials" };
  }
  return { ok: true, creds: { issuerId, serviceAccountEmail, privateKeyPem, classSuffix } };
}

function isGoogleDemoTester(email: string | null | undefined): boolean {
  if (!email) return false;
  const target = email.trim().toLowerCase();
  return (process.env.GOOGLE_WALLET_DEMO_EMAILS ?? "")
    .split(",")
    .some((e) => e.trim() !== "" && e.trim().toLowerCase() === target);
}

export function googleWalletStatus(actorEmail?: string | null): WalletProviderStatus {
  const loaded = loadGoogleCredentials();
  if (!loaded.ok) return { capability: "unconfigured", reason: loaded.reason };
  if (isWalletPublicEnabled()) return { capability: "live", reason: "ok" };
  const demoMode = process.env.GOOGLE_WALLET_MODE?.trim().toLowerCase() === "demo";
  if (!demoMode) return { capability: "unconfigured", reason: "public_disabled" };
  if (isGoogleDemoTester(actorEmail)) return { capability: "demo", reason: "ok" };
  return { capability: "demo_restricted", reason: "demo_restricted" };
}

export function requireGoogleWalletConfig(actorEmail?: string | null): { creds: GoogleWalletCredentials; mode: "live" | "demo" } {
  const loaded = loadGoogleCredentials();
  if (!loaded.ok) {
    throw new HttpError(503, "wallet_unconfigured", "Google Wallet passes aren't set up on this server yet.");
  }
  if (isWalletPublicEnabled()) return { creds: loaded.creds, mode: "live" };
  const demoMode = process.env.GOOGLE_WALLET_MODE?.trim().toLowerCase() === "demo";
  if (!demoMode) {
    throw new HttpError(503, "wallet_unconfigured", "Google Wallet passes aren't set up on this server yet.");
  }
  if (!isGoogleDemoTester(actorEmail)) {
    throw new HttpError(403, "wallet_demo_restricted", "Google Wallet testing is limited to invited accounts right now.");
  }
  return { creds: loaded.creds, mode: "demo" };
}
