"use client";
import { useId, useRef, useState } from "react";
import { PaperButton, PunchTabs, TearLink } from "@/customer/desk/Desk";
import type { OwnAssetCropMode, OwnAssetRecord, OwnAssetRole, Stub } from "../types";
import {
  ASSET_POLICY,
  applyConfirmedReplacement,
  applyOwnAsset,
  isOwnerAssetId,
  removeOwnAsset,
  revokeOwnAsset,
  sha256HexBytes,
  updateOwnAssetPlacement,
  validateOwnAssetCandidate,
  validateOwnAssetsForOutput,
} from "../assets/assets";
import styles from "./OwnAssetPanel.module.css";

interface Props {
  stub: Stub;
  onChange: (s: Stub) => void;
  scope: "organizer_event" | "personal_stub";
  lockedLogo?: boolean;
}

const ROLE_OPTIONS: { value: OwnAssetRole; label: string }[] = [
  { value: "overlay", label: "Overlay / Logo" },
  { value: "background", label: "Background" },
  { value: "artwork", label: "Artwork" },
];

const CROP_OPTIONS: { value: OwnAssetCropMode; label: string }[] = [
  { value: "contain", label: "Contain" },
  { value: "cover", label: "Cover" },
  { value: "crop", label: "Crop" },
];

function fileToDataUrl(bytes: Uint8Array, mime: string): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not encode uploaded asset."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(new Blob([copy], { type: mime }));
  });
}

export function OwnAssetPanel({ stub, onChange, scope, lockedLogo }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const [role, setRole] = useState<OwnAssetRole>(stub.personal.assetOverlay?.role ?? "overlay");
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const uploadingRef = useRef(false);

  const assets = stub.ownAssets ?? [];
  const activeOverlay = stub.personal.assetOverlay;
  const outputCheck = validateOwnAssetsForOutput(stub);

  const clearSelection = () => {
    setSelectedFile(null);
    setRightsConfirmed(false);
    setReplaceId(null);
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleFile = async () => {
    const file = selectedFile;
    const replacingId = replaceId;
    // Older embedded drafts predate the explicit marker.
    const target = assets.find((asset) => asset.id === replacingId);
    const ownerId = target?.draftOnly === true || target?.src.startsWith("data:image/") ? null : replacingId;
    if (!file || uploadingRef.current) return;
    setError(null);
    if (!rightsConfirmed) {
      setError("Confirm usage rights before uploading your asset.");
      return;
    }
    uploadingRef.current = true;
    setBusy(true);
    setStatus("Validating image format, size, and dimensions…");
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const checked = validateOwnAssetCandidate({
        bytes: buf,
        declaredMime: file.type || undefined,
        targetWidthIn: stub.personal.stubSize?.widthIn ?? 2,
      });
      if (!checked.ok) {
        setError(checked.message);
        setStatus("");
        setBusy(false);
        return;
      }

      const dataUrl = await fileToDataUrl(buf, checked.header.mime);
      const hash = await sha256HexBytes(buf);
      const nowIso = new Date().toISOString();

      let uploaded: OwnAssetRecord | null = null;
      let localDraft = false;
      setStatus("Uploading to owner-scoped storage…");
      try {
        const res = await fetch("/api/assets", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            dataUrl,
            name: file.name,
            declaredMime: checked.header.mime,
            scope,
            ownerDeclaredRights: true,
            ...(ownerId ? { replaceAssetId: ownerId } : {}),
            ...(stub.personal.stubSize ? { targetWidthIn: stub.personal.stubSize.widthIn } : {}),
          }),
        });
        if (!res.ok) {
          throw new Error(`The server refused this upload (HTTP ${res.status}). Check the file and try again.`);
        }
        let payload: unknown;
        try { payload = await res.json(); } catch { throw new Error("The server returned an unreadable upload result. The save could not be confirmed; check owner storage before retrying."); }
        const asset = (payload as { asset?: unknown } | null)?.asset;
        const candidate = asset as Partial<OwnAssetRecord> | null;
        const permission = candidate?.usagePermission;
        const { mime, width, height, hasTransparency } = checked.header;
        const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[mime];
        const validRecord = !!candidate && typeof candidate === "object" &&
          isOwnerAssetId(candidate.id) && candidate.draftOnly === undefined &&
          Number.isInteger(candidate.version) && (candidate.version ?? 0) >= 1 &&
          candidate.assetHash === hash && candidate.src === `/api/files/${hash}.${extension}` &&
          typeof candidate.name === "string" && candidate.name.length > 0 &&
          candidate.mime === mime && candidate.bytes === buf.byteLength &&
          candidate.width === width && candidate.height === height &&
          candidate.hasTransparency === hasTransparency && candidate.lowPrintRes === checked.lowPrintRes &&
          candidate.origin === "user_provided" && typeof permission === "object" && permission !== null &&
          permission.granted === true && permission.ownerDeclaredRights === true &&
          permission.scope === scope &&
          typeof permission.recordedAt === "string" && permission.generativeRefAllowed === false &&
          candidate.status === "active" &&
          typeof candidate.createdAt === "string";
        const previous = assets.find((item) => item.id === candidate?.id);
        if (!validRecord || (ownerId
          ? candidate.id !== ownerId || !previous || candidate.version! <= previous.version
          : previous !== undefined)) {
          throw new Error("The server returned an invalid or outdated upload record. The save could not be confirmed; check owner storage before retrying.");
        }
        uploaded = candidate as OwnAssetRecord;
      } catch (uploadErr) {
        if (!(uploadErr instanceof TypeError) && !(uploadErr instanceof DOMException && uploadErr.name === "NetworkError")) throw uploadErr;
        if (replacingId) throw new Error("Could not confirm the save with owner storage. The replacement was not applied to this draft; reconnect and check owner storage before retrying.");
        localDraft = true;
      }

      const record: OwnAssetRecord = uploaded ?? {
        id: `ast_${Math.random().toString(36).slice(2, 10)}`,
        draftOnly: true,
        version: 1,
        assetHash: hash,
        name: file.name.slice(0, 120) || "asset",
        mime: checked.header.mime,
        width: checked.header.width,
        height: checked.header.height,
        bytes: buf.byteLength,
        hasTransparency: checked.header.hasTransparency,
        src: dataUrl,
        origin: "user_provided",
        usagePermission: {
          granted: true,
          ownerDeclaredRights: true,
          scope,
          recordedAt: nowIso,
          generativeRefAllowed: false,
        },
        lowPrintRes: checked.lowPrintRes,
        status: "active",
        createdAt: nowIso,
      };

      const nextStub = replacingId
        ? applyConfirmedReplacement(stub, replacingId, record)
        : applyOwnAsset(stub, record, role);
      onChange(nextStub);
      const saved = nextStub.ownAssets?.find((asset) => asset.id === record.id) ?? record;
      setStatus(
        `${localDraft ? "Added to this draft" : "Saved to owner storage"}: ${saved.name} v${saved.version}${checked.lowPrintRes ? ` (low print resolution: ${saved.width}×${saved.height} px)` : ` (${saved.width}×${saved.height} px)`}.${localDraft ? " Owner save is unconfirmed. Reloading may lose it." : ""}`,
      );
      clearSelection();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed. Check the file and try again.");
      setStatus("");
    } finally {
      uploadingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className={styles.panel}>
      <p className={styles.hint}>
        Supported: PNG (transparency), JPEG, WebP · up to {ASSET_POLICY.maxBytes / (1024 * 1024)} MB · {ASSET_POLICY.minWidthPx}–{ASSET_POLICY.maxWidthPx} px (150+ DPI recommended for print). Uploaded assets stay preserved as supplied and are never redrawn automatically.
      </p>

      <label className={styles.checkRow} htmlFor={`${id}-rights`}>
        <input
          id={`${id}-rights`}
          type="checkbox"
          checked={rightsConfirmed}
          disabled={!selectedFile || busy}
          onChange={(e) => setRightsConfirmed(e.target.checked)}
        />
        <span> {selectedFile ? `I hold rights to use ${selectedFile.name} on these stubs${replaceId ? ` as the replacement for ${assets.find((asset) => asset.id === replaceId)?.name ?? "the selected asset"}` : ""}.` : "Select an image to confirm your usage rights."}</span>
      </label>

      <div className={styles.uploadRow}>
        <PunchTabs label="Asset placement role" options={ROLE_OPTIONS} value={role} onChange={setRole} />
      </div>

      <div className={styles.uploadRow}>
        <PaperButton
          type="button"
          disabled={busy || (lockedLogo && role === "overlay")}
          onClick={() => {
            clearSelection();
            setStatus("");
            inputRef.current?.click();
          }}
        >
          {busy ? "Uploading…" : "Upload image asset"}
        </PaperButton>
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Upload PNG, JPEG, or WebP asset"
          className={styles.hiddenInput}
          disabled={busy}
          onChange={(e) => {
            setSelectedFile(e.currentTarget.files?.[0] ?? null);
            setRightsConfirmed(false);
            setError(null);
            setStatus("");
            e.currentTarget.value = "";
          }}
        />
      </div>

      {selectedFile ? (
        <div className={styles.uploadRow}>
          <PaperButton type="button" disabled={busy} onClick={() => void handleFile()}>
            Save asset
          </PaperButton>
          <TearLink type="button" disabled={busy} onClick={clearSelection}>Cancel</TearLink>
        </div>
      ) : null}

      {status ? (
        <p className={styles.hint} role="status">
          {status}
        </p>
      ) : null}

      {error ? (
        <div className={styles.error} role="alert">
          <p>{error}</p>
          {selectedFile ? (
            <TearLink type="button" disabled={busy} onClick={() => void handleFile()}>
              Retry upload
            </TearLink>
          ) : null}
        </div>
      ) : null}

      {assets.length > 0 ? (
        <div className={styles.assetList} aria-label="Uploaded assets">
          {assets.map((asset) => (
            <div key={asset.id} className={styles.assetCard}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={asset.src} alt={asset.name} className={styles.thumb} />
              <div className={styles.meta}>
                <strong>
                  {asset.name} · v{asset.version} ({asset.status})
                </strong>
                <span>
                  {asset.width}×{asset.height} px · {asset.hasTransparency ? "transparent alpha" : "opaque"} · #{asset.assetHash.slice(0, 8)}
                </span>
                {asset.lowPrintRes ? <span>Warning: below 150 DPI print resolution threshold.</span> : null}
              </div>
              <div className={styles.actions}>
                <PaperButton
                  type="button"
                  disabled={busy || asset.status !== "active" || (lockedLogo && role === "overlay")}
                  onClick={() => onChange(applyOwnAsset(stub, asset, role))}
                >
                  Apply as {role}
                </PaperButton>
                <TearLink
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    clearSelection();
                    setStatus("");
                    setReplaceId(asset.id);
                    inputRef.current?.click();
                  }}
                >
                  Replace
                </TearLink>
                {asset.status === "active" ? (
                  <>
                    <TearLink type="button" disabled={busy} onClick={() => onChange(removeOwnAsset(stub, asset.id))}>
                      Remove
                    </TearLink>
                    <TearLink type="button" disabled={busy} onClick={() => onChange(revokeOwnAsset(stub, asset.id))}>
                      Revoke
                    </TearLink>
                  </>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {activeOverlay ? (
        <div className={styles.controls}>
          <span className="desk-label">Placement & fit ({activeOverlay.role})</span>
          <PunchTabs
            label="Asset crop and fit mode"
            options={CROP_OPTIONS}
            value={activeOverlay.crop.mode}
            onChange={(mode) => onChange(updateOwnAssetPlacement(stub, { crop: { ...activeOverlay.crop, mode } }))}
          />
          <label className={styles.rangeRow} htmlFor={`${id}-scale`}>
            <span>Scale</span>
            <input
              id={`${id}-scale`}
              type="range"
              min={ASSET_POLICY.placementBounds.scalePctMin}
              max={ASSET_POLICY.placementBounds.scalePctMax}
              value={activeOverlay.scalePct}
              onChange={(e) => onChange(updateOwnAssetPlacement(stub, { scalePct: Number(e.target.value) }))}
            />
            <span>{activeOverlay.scalePct}%</span>
          </label>
          <label className={styles.rangeRow} htmlFor={`${id}-x`}>
            <span>Position X</span>
            <input
              id={`${id}-x`}
              type="range"
              min={0}
              max={100}
              value={activeOverlay.xPct}
              onChange={(e) => onChange(updateOwnAssetPlacement(stub, { xPct: Number(e.target.value) }))}
            />
            <span>{activeOverlay.xPct}%</span>
          </label>
          <label className={styles.rangeRow} htmlFor={`${id}-y`}>
            <span>Position Y</span>
            <input
              id={`${id}-y`}
              type="range"
              min={0}
              max={100}
              value={activeOverlay.yPct}
              onChange={(e) => onChange(updateOwnAssetPlacement(stub, { yPct: Number(e.target.value) }))}
            />
            <span>{activeOverlay.yPct}%</span>
          </label>
          <label className={styles.rangeRow} htmlFor={`${id}-zoom`}>
            <span>Crop zoom</span>
            <input
              id={`${id}-zoom`}
              type="range"
              min={ASSET_POLICY.placementBounds.cropZoomMin}
              max={ASSET_POLICY.placementBounds.cropZoomMax}
              value={activeOverlay.crop.zoom}
              onChange={(e) =>
                onChange(updateOwnAssetPlacement(stub, { crop: { ...activeOverlay.crop, zoom: Number(e.target.value) } }))
              }
            />
            <span>{activeOverlay.crop.zoom}%</span>
          </label>
        </div>
      ) : null}

      {outputCheck.blocked.map((issue) => (
        <p key={issue.assetId} className={styles.error} role="status">
          {issue.message} {issue.suggestion}
        </p>
      ))}
      {outputCheck.warnings.map((warn) => (
        <p key={`w-${warn.assetId}`} className={styles.warn} role="status">
          {warn.message} {warn.suggestion}
        </p>
      ))}
      <p className={styles.hint}>
        Replacing or removing an asset updates the design revision and requires fresh print approval before export or ordering.
      </p>
    </div>
  );
}
