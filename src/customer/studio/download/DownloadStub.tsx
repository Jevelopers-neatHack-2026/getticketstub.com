"use client";
// "Download": the stub as a PNG, exactly as the studio draws it (exportStub.tsx), front or back. Used in the editor tray
// (desktop inspector and phone), the wall lamp and the memory page. Before delivering the file, we compute and verify the
// PNG's SHA-256 digest (GT-07.2) so corrupted or mismatched exports are rejected before handoff.
import { useRef, useState } from "react";
import { PaperButton, TearLink } from "@/customer/desk/Desk";
import { ProgressNote, useProgress } from "@/customer/feedback-messages/progress";
import { reportEvent } from "@/customer/feedback-messages/report";
import { isOnServer } from "@/customer/account/sync";
import { getAccountState } from "@/customer/account/useAccount";
import { flow, errorCode } from "@/customer/flows/events";
import { play } from "../feedback";
import { currentVersion, type Stub } from "../types";
import { deliverPng, renderStubPng, stubFileName, type Delivery, type StubSide } from "./exportStub";
import s from "./DownloadStub.module.css";

type Context = "editor" | "lamp" | "memory";

const DONE: Record<Delivery, string> = {
  download: "Saved to your downloads",
  share: "Saved",
  cancelled: "",
  tab: "Opened in a new tab. Press and hold the picture, then choose Save to Photos.",
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const SHA256_HEX = /^[a-f0-9]{64}$/;

// Standard FIPS 180-4 SHA-256 constants for non-secure contexts where crypto.subtle is unavailable.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Fallback(bytes: Uint8Array): string {
  const bitLenHi = Math.floor(bytes.length / 0x20000000);
  const bitLenLo = (bytes.length << 3) >>> 0;
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

function bytesToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export type ExportDigestFailureReason = "empty_blob" | "invalid_png" | "digest_mismatch" | "digest_failed";

export class ExportDigestError extends Error {
  readonly code = "bad_image";
  constructor(
    public readonly reason: ExportDigestFailureReason,
    message: string,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "ExportDigestError";
  }
}

export interface VerifiedExportDigest {
  sha256: string;
  shortDigest: string;
  bytes: number;
  side: StubSide;
  method: "webcrypto" | "fallback";
}

export interface VerifiedExportResult {
  blob: Blob;
  digest: VerifiedExportDigest;
}

/** Checks the 8-byte PNG magic header so non-PNG or truncated payloads are rejected before handoff. */
export function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/** Concise verifiable fingerprint for UI readouts while the full 64-hex digest stays on data-export-sha256. */
export function formatShortDigest(sha256: string): string {
  const normalized = sha256.trim().toLowerCase();
  if (normalized.length <= 20) return normalized;
  return `${normalized.slice(0, 12)}…${normalized.slice(-8)}`;
}

function compactAssetRef(src: string | undefined): string {
  if (!src) return "";
  return src.startsWith("data:") ? `data:${src.length}:${src.slice(0, 32)}:${src.slice(-32)}` : src;
}

function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/**
 * Deterministic fingerprint of every stub field rendered into the exported PNG so any in-studio
 * edit (facts, title, foil, note, typography, size, version, photos, ownAssets) clears prior
 * verified SHA-256 readouts immediately, even when React state edits do not bump `stub.updatedAt`.
 */
export function exportContentKey(stub: Stub): string {
  const v = currentVersion(stub);
  const snapshot = {
    id: stub.id,
    currentVersionId: stub.currentVersionId,
    updatedAt: stub.updatedAt ?? 0,
    material: stub.material,
    finish: stub.finish,
    version: v
      ? {
          id: v.id,
          edition: v.edition,
          art: {
            kind: v.art.kind,
            src: compactAssetRef(v.art.src),
            seed: v.art.seed,
            vibe: v.art.vibe ?? "",
            provenance: v.art.provenance,
            assetId: v.art.assetId ?? "",
            assetVersion: v.art.assetVersion ?? 0,
            unavailable: Boolean(v.art.unavailable),
          },
        }
      : null,
    event: stub.event,
    personal: stub.personal,
    photos: (stub.photos ?? []).map((p) => compactAssetRef(p)),
    ownAssets: (stub.ownAssets ?? []).map((a) => ({
      id: a.id,
      version: a.version,
      assetHash: a.assetHash,
      status: a.status,
      src: compactAssetRef(a.src),
    })),
  };
  return `${stub.id}:${stub.currentVersionId}:${sha256Fallback(utf8Bytes(JSON.stringify(snapshot))).slice(0, 24)}`;
}

/**
 * Computes SHA-256 hex digest using Web Crypto `crypto.subtle.digest('SHA-256', ...)` when available,
 * falling back to pure-JS FIPS 180-4 SHA-256 in non-secure contexts where `crypto.subtle` is absent.
 */
export async function computeSha256Hex(
  bytes: Uint8Array,
  subtle?: Pick<SubtleCrypto, "digest"> | null,
): Promise<{ hex: string; method: "webcrypto" | "fallback" }> {
  const provider = subtle === undefined ? globalThis.crypto?.subtle : subtle;
  if (provider && typeof provider.digest === "function") {
    try {
      const input = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer;
      const digestBuf = await provider.digest("SHA-256", input);
      const hex = bytesToHex(digestBuf);
      if (!SHA256_HEX.test(hex)) {
        throw new ExportDigestError("digest_failed", "Web Crypto returned a malformed SHA-256 digest.");
      }
      return { hex, method: "webcrypto" };
    } catch (e) {
      if (e instanceof ExportDigestError) throw e;
      throw new ExportDigestError("digest_failed", "SHA-256 digest computation failed.", e);
    }
  }
  return { hex: sha256Fallback(bytes), method: "fallback" };
}

/**
 * Verifies an exported PNG blob before delivery: checks non-empty PNG bytes, computes SHA-256, validates
 * against an optional expected digest, wraps an immutable PNG Blob, and confirms the handoff Blob's digest matches.
 */
export async function verifyExportPngDigest(
  blob: Blob,
  options: {
    side: StubSide;
    expectedSha256?: string;
    subtle?: Pick<SubtleCrypto, "digest"> | null;
  },
): Promise<VerifiedExportResult> {
  let rawBuffer: ArrayBuffer;
  try {
    rawBuffer = await blob.arrayBuffer();
  } catch (e) {
    throw new ExportDigestError("digest_failed", "Could not read exported PNG bytes for verification.", e);
  }
  const bytes = new Uint8Array(rawBuffer);
  if (bytes.byteLength === 0) {
    throw new ExportDigestError("empty_blob", "Exported PNG is empty.");
  }
  if (!hasPngSignature(bytes)) {
    throw new ExportDigestError("invalid_png", "Exported file is not a valid PNG.");
  }
  const primary = await computeSha256Hex(bytes, options.subtle);
  if (options.expectedSha256 !== undefined) {
    const expected = options.expectedSha256.trim().toLowerCase();
    if (!SHA256_HEX.test(expected) || primary.hex !== expected) {
      throw new ExportDigestError("digest_mismatch", "Exported PNG SHA-256 digest did not match the expected digest.");
    }
  }
  const verifiedBlob = new Blob([bytes], { type: "image/png" });
  if (verifiedBlob.size !== bytes.byteLength) {
    throw new ExportDigestError("digest_mismatch", "Exported PNG byte length changed before handoff.");
  }
  const confirmBytes = new Uint8Array(await verifiedBlob.arrayBuffer());
  const confirm = await computeSha256Hex(confirmBytes, options.subtle);
  if (confirm.hex !== primary.hex) {
    throw new ExportDigestError("digest_mismatch", "Exported PNG SHA-256 digest mismatch before handoff.");
  }
  return {
    blob: verifiedBlob,
    digest: {
      sha256: primary.hex,
      shortDigest: formatShortDigest(primary.hex),
      bytes: bytes.byteLength,
      side: options.side,
      method: primary.method,
    },
  };
}

interface Props {
  stub: Stub;
  context: Context;
  /** Extra tear links after the back, e.g. the memory page's story image. */
  children?: React.ReactNode;
  /** The memory page and lamp already have a status line; pass false to skip the hint text. */
  hint?: boolean;
  /** Optional expected SHA-256 digest to pin against the exported PNG before handoff. */
  expectedSha256?: string;
}

export function DownloadStub({ stub, context, children, hint = true, expectedSha256 }: Props) {
  const { state, run, reset, busy } = useProgress();
  const [done, setDone] = useState("");
  const [last, setLast] = useState<StubSide>("front");
  const [verifiedEntry, setVerifiedEntry] = useState<{ key: string; digest: VerifiedExportDigest } | null>(null);
  const [digestErrorEntry, setDigestErrorEntry] = useState<{ key: string; message: string } | null>(null);
  const exportSeq = useRef(0);
  const stubExportKey = exportContentKey(stub);
  const verified = verifiedEntry?.key === stubExportKey ? verifiedEntry.digest : null;
  const digestError = digestErrorEntry?.key === stubExportKey ? digestErrorEntry.message : "";

  async function download(side: StubSide) {
    const seq = ++exportSeq.current;
    const activeKey = stubExportKey;
    setLast(side);
    setDone("");
    setVerifiedEntry(null);
    setDigestErrorEntry(null);
    const startedAt = Date.now();
    const delivery = await run(async () => {
      let rawBlob: Blob;
      try {
        rawBlob = await renderStubPng(stub, side);
      } catch (e) {
        const code = errorCode(e);
        flow("stub_download", { side, context, method: "none", result: "failed", error_code: code });
        if (getAccountState().status === "in" && isOnServer(stub.id)) {
          reportEvent("artifact_downloaded", { side, context, method: "failed", code, durationMs: Math.max(0, Date.now() - startedAt) }, stub.id);
        }
        throw e;
      }
      let checked: VerifiedExportResult;
      try {
        checked = await verifyExportPngDigest(rawBlob, { side, expectedSha256 });
      } catch (e) {
        const code = errorCode(e);
        if (seq === exportSeq.current) {
          setDigestErrorEntry({
            key: activeKey,
            message:
              e instanceof ExportDigestError && e.reason === "digest_mismatch"
                ? "Export verification failed: PNG SHA-256 digest mismatch. Nothing was downloaded."
                : "Export verification failed: could not verify the PNG SHA-256 digest. Nothing was downloaded.",
          });
        }
        flow("stub_download", { side, context, method: "none", result: "failed", error_code: code });
        if (getAccountState().status === "in" && isOnServer(stub.id)) {
          reportEvent("artifact_downloaded", { side, context, method: "failed", code, durationMs: Math.max(0, Date.now() - startedAt) }, stub.id);
        }
        throw e;
      }
      const method = await deliverPng(checked.blob, stubFileName(stub, side));
      flow("stub_download", { side, context, method, result: "generated" });
      if (method !== "cancelled" && getAccountState().status === "in" && isOnServer(stub.id)) {
        reportEvent("artifact_downloaded", { side, context, method, durationMs: Math.max(0, Date.now() - startedAt) }, stub.id);
      }
      if (seq === exportSeq.current) {
        if (method !== "cancelled") setVerifiedEntry({ key: activeKey, digest: checked.digest });
        setDone(DONE[method]);
      }
      return method;
    });
    if (delivery === "cancelled") {
      if (seq === exportSeq.current) setVerifiedEntry(null);
      reset(); // closing the share sheet is not an error and not a save
    } else if (delivery) play("success");
  }

  return (
    <div
      className={s.root}
      data-download-root
      data-export-sha256={verified?.sha256}
      data-export-side={verified?.side}
      data-export-verified={verified ? "true" : digestError ? "failed" : undefined}
    >
      <div className={s.row}>
        <PaperButton type="button" disabled={busy} data-download="front" onClick={() => download("front")}>
          Download PNG
        </PaperButton>
        <TearLink type="button" disabled={busy} data-download="back" onClick={() => download("back")}>
          Back side
        </TearLink>
        {children}
      </div>
      {hint && state.phase === "idle" ? <p className={s.hint}>The stub as printed, at 3x size, with its edges.</p> : null}
      <ProgressNote state={state} labels={{ sending: "Drawing your stub…", done: done || "Saved" }} onRetry={() => download(last)} />
      {verified && state.phase === "done" ? (
        <p
          className={s.hint}
          data-export-digest-status="verified"
          data-export-sha256={verified.sha256}
          style={{ overflowWrap: "anywhere", maxWidth: "100%", margin: 0 }}
        >
          Verified PNG SHA-256:{" "}
          <code
            title={verified.sha256}
            style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace", fontSize: "0.92em" }}
          >
            {verified.shortDigest}
          </code>{" "}
          ({verified.side}, {verified.bytes.toLocaleString("en-US")} bytes)
        </p>
      ) : digestError && state.phase === "failed" ? (
        <p className={s.hint} role="status" data-export-digest-status="failed" style={{ margin: 0 }}>
          {digestError}
        </p>
      ) : null}
    </div>
  );
}
