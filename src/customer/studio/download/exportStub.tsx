"use client";
// The exact stub as a PNG: the studio's own StubView, rendered once more off screen in its `still` mode (one face, flat,
// no tilt, flip, window light, desk shadow or animation) and rasterised by modern-screenshot (SVG foreignObject over the
// live DOM, so next/font faces, CSS masks, blend modes, cqw units and the procedural art come out as the browser draws them).
//
// What is on the PNG: paper and grain, the edition's edge (perforation, tear-off, corners), the selected version's art,
// every printed word (title, subtitle, venue/date, kept facts, the unsure-fact chips, guest name, the Open-Meteo credit),
// the foil or holo stock at rest, and on the back the setlist/score/cast/programme, note, friends, Memory page code and
// the Ts stamp. What is not: the desk, the drop shadow, tilt and glare, selection outlines, buttons, source marks and
// legends (those live outside StubView), and the stub's accessible description.
// Size: 3x the studio's large stub. Portrait editions 1080 x 1620 (2 x 3 in at 540 dpi), landscape 1680 wide (5.5 in at
// ~305 dpi); the height follows the edition's aspect. The corners outside the perforation stay transparent.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { domToBlob } from "modern-screenshot";
import { currentVersion, type Stub } from "../types";
import { StubView } from "../stub/StubView";
import { EDITION_META } from "../stub/editions";
import { CUSTOM_SIZE_POLICY, DIGITAL_EXPORT_DPI } from "../stub/sizes";
import { planArtFetch } from "./artSource";
import { validateOwnAssetsForOutput } from "../assets/assets";
import { checkFactFit, checkTypographyFit } from "../facts/fitProof";

export type StubSide = "front" | "back";

/** The `lg` stub's CSS width (StubView WIDTHS) times EXPORT_SCALE is the PNG's width. The stub is laid out at the on-screen size (its hairlines and stripe pitch are screen pixels) and drawn 3x. */
const CSS_WIDTH = { portrait: 360, landscape: 560 } as const;
export const EXPORT_SCALE = 3;

/** Intended PNG export pixel dimensions and effective DPI for a stub's current size specification. */
export function exportDimensionsForStub(stub: Stub): {
  cssWidth: number;
  scale: number;
  widthPx: number | null;
  heightPx: number | null;
  dpi: number | null;
} {
  const meta = EDITION_META[currentVersion(stub)?.edition ?? "researched"];
  const spec = stub.personal.stubSize;
  const orientation = spec?.orientation ?? meta.orientation;
  const cssWidth = CSS_WIDTH[orientation];
  if (!spec) {
    return { cssWidth, scale: EXPORT_SCALE, widthPx: null, heightPx: null, dpi: null };
  }
  const baseDpi = spec.widthIn < 3.6 ? 540 : DIGITAL_EXPORT_DPI;
  const targetWidthPx = Math.round(spec.widthIn * baseDpi);
  const cssHeight = cssWidth * (spec.heightIn / spec.widthIn);
  const targetScale = targetWidthPx / cssWidth;
  const fits = (scale: number) => {
    const width = Math.round(cssWidth * scale);
    const height = Math.round(cssHeight * scale);
    return width <= CUSTOM_SIZE_POLICY.maxExportDimensionPx && height <= CUSTOM_SIZE_POLICY.maxExportDimensionPx &&
      width * height <= CUSTOM_SIZE_POLICY.maxExportAreaPx;
  };
  // The limits apply to rounded pixels, so search the common scale rather than rounding a continuous area bound.
  let scale = targetScale;
  if (!fits(scale)) {
    let low = 0;
    let high = scale;
    for (let i = 0; i < 60; i++) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid;
      else high = mid;
    }
    scale = low;
  }
  const widthPx = Math.round(cssWidth * scale);
  const heightPx = Math.round(cssHeight * scale);
  return { cssWidth, scale, widthPx, heightPx, dpi: Math.round(widthPx / spec.widthIn) };
}

/** A failure with a catalog code (feedback-messages), so the screen can say it in words and a flow event can name it. */
function coded(code: string, cause?: unknown): Error {
  return Object.assign(new Error(code, { cause }), { code });
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

async function inlineUrl(srcUrl: string): Promise<string | null> {
  const plan = planArtFetch(srcUrl, location.href);
  if (!plan.fetch) return null;
  let res: Response;
  try {
    res = await fetch(srcUrl, { mode: "cors", credentials: plan.credentials });
  } catch (e) {
    throw coded(new URL(srcUrl, location.href).origin === location.origin ? "network" : "bad_image", e);
  }
  if (!res.ok) throw coded(res.status === 404 ? "not_found" : "unavailable");
  const blob = await res.blob();
  if (!blob.type.startsWith("image/")) throw coded("bad_image");
  return await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(coded("bad_image"));
    r.onload = () => resolve(String(r.result));
    r.readAsDataURL(blob);
  });
}

/** The art as a data URL, so nothing is fetched or tainted while drawing. Cross-origin art that doesn't allow CORS can't be exported. */
async function inlineArt(stub: Stub): Promise<Stub> {
  let next = stub;
  const inlinedBySource = new Map<string, Promise<string | null>>();
  const inline = (src: string) => {
    let result = inlinedBySource.get(src);
    if (!result) {
      result = inlineUrl(src);
      inlinedBySource.set(src, result);
    }
    return result;
  };
  const version = currentVersion(stub);
  const art = version?.art;
  if (art && art.kind === "image" && art.src) {
    const inlined = await inline(art.src);
    if (inlined) {
      next = { ...next, versions: next.versions.map((v) => (v.id === version.id ? { ...v, art: { ...v.art, src: inlined } } : v)) };
    }
  }
  const placementAssetId = stub.personal.assetOverlay?.assetId;
  const placementAssetIndex = placementAssetId ? stub.ownAssets?.findIndex((asset) => asset.id === placementAssetId) : -1;
  const placementAsset = placementAssetIndex !== undefined && placementAssetIndex >= 0 ? stub.ownAssets?.[placementAssetIndex] : undefined;
  if (placementAsset && placementAssetIndex !== undefined && placementAssetIndex >= 0 && placementAsset.status === "active" && placementAsset.src) {
    const inlined = await inline(placementAsset.src);
    if (inlined) {
      const ownAssets = [...(next.ownAssets ?? [])];
      ownAssets[placementAssetIndex] = { ...placementAsset, src: inlined };
      next = { ...next, ownAssets };
    }
  }
  return next;
}

const isWebKitOnly = () => /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|Edg|Android/.test(navigator.userAgent);

/** Renders one face of the stub to a PNG blob. Throws an Error with a catalog `code` when it can't. */
export async function renderStubPng(stub: Stub, side: StubSide = "front"): Promise<Blob> {
  if ((await checkFactFit(stub)).some((f) => f.state !== "visible")) throw coded("fact_layout_overflow");
  const typography = await checkTypographyFit(stub);
  if (typography.approvalBlocked) throw coded("fact_layout_overflow");
  const assets = validateOwnAssetsForOutput(stub);
  if (!assets.ok) throw coded(assets.blocked.some((issue) => issue.code === "asset_stale") ? "asset_stale" : "bad_image");
  if (typeof document === "undefined") throw coded("unknown");
  const drawn = await inlineArt(stub);

  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("inert", "");
  host.setAttribute("data-stub-export", side);
  // Off screen but laid out (not display:none), with the cap that keeps the stub under the viewport lifted.
  host.style.cssText = "position:fixed;left:0;top:0;z-index:-1;clip-path:inset(100%);pointer-events:none;contain:layout;--stub-max:2000px;";
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<StubView stub={drawn} size="lg" still={side} recordedFallbacks={typography.recordedFallbacks} />));
    const node = host.firstElementChild as HTMLElement | null;
    if (!node) throw coded("unknown");
    // Fonts first (the faces are fetched when the text is laid out), then every picture decoded.
    await nextFrame();
    await document.fonts.ready;
    await Promise.all(Array.from(host.querySelectorAll("img")).map((img) => img.decode().catch(() => undefined)));
    await nextFrame();
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) throw coded("unknown");
    const exportSpec = exportDimensionsForStub(drawn);
    // modern-screenshot floors canvas dimensions and measures a browser-rounded layout box. Supply the
    // intended box explicitly so its final canvas agrees with the rounded dimensions reported to callers.
    const captureSize = exportSpec.widthPx === null || exportSpec.heightPx === null ? {} : {
      width: (exportSpec.widthPx + 0.01) / exportSpec.scale,
      height: (exportSpec.heightPx + 0.01) / exportSpec.scale,
    };
    const options = { ...captureSize, scale: exportSpec.scale, backgroundColor: null, type: "image/png", timeout: 15_000, style: { margin: "0" } } as const;
    // The first pass after load can rasterise before the cloned art inside the SVG has been decoded (a cold Linux Chrome
    // produced a PNG with an empty art well), and WebKit paints foreignObject images and fonts on the second pass only.
    // So every browser takes a warm-up pass first: full size on WebKit, a cheap 1x one elsewhere. Its output is discarded.
    await domToBlob(node, isWebKitOnly() ? options : { ...options, scale: 1 }).catch(() => null);
    await nextFrame();
    const blob = await domToBlob(node, options).catch((e) => {
      throw coded("unknown", e);
    });
    if (!blob || blob.size < 1000 || Math.abs(rect.width - exportSpec.cssWidth) > 1) throw coded("unknown");
    return blob;
  } finally {
    root.unmount();
    host.remove();
  }
}

export function stubFileName(stub: Stub, side: StubSide = "front", now = new Date()): string {
  const slug = stub.event.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48).replace(/-$/, "") || "stub";
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return `ticketstub-${slug}-${date}${side === "back" ? "-back" : ""}.png`;
}

export type Delivery = "share" | "tab" | "download" | "cancelled";

const isIos = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function anchorDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Hands the file to the person. iPhone and iPad (Safari ignores `<a download>` for blobs): the share sheet with the file
 * ("Save Image", AirDrop, Files), else the picture opened in a tab to press and hold. Android and desktop: a normal download.
 */
export async function deliverPng(blob: Blob, filename: string): Promise<Delivery> {
  if (isIos()) {
    const file = new File([blob], filename, { type: "image/png" });
    if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return "share";
      } catch (e) {
        if ((e as { name?: string })?.name === "AbortError") return "cancelled";
        // not allowed (the gesture ran out while drawing) or unsupported: fall through to the tab
      }
    }
    const url = URL.createObjectURL(blob);
    const tab = window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    if (tab) return "tab";
  }
  anchorDownload(blob, filename);
  return "download";
}
