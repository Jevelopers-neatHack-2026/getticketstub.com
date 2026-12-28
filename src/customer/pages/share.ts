"use client";
import { publicFactDefaults } from "@/customer/studio/facts/public";
import { readableGenerationHistory } from "@/customer/studio/generation/readable-history";
import { publicVersionHistory } from "@/customer/studio/versions/public-history";
import { decodeStub, encodeStub } from "@/customer/studio/store";
import { currentVersion, type Stub } from "@/customer/studio/types";
import { flow, type EventParams } from "@/customer/flows/events";

/** Where a share started (the screen), and what was shared: both bounded, never the link itself. */
export type ShareContext = NonNullable<EventParams<"share">["context"]>;
export type ShareContent = NonNullable<EventParams<"share">["content_type"]>;
/** How a share ended: the share sheet finished, the person closed it, the link was copied, or nothing worked. */
export type ShareOutcome = "shared" | "cancelled" | "copied" | "failed";

export function absoluteUrl(path: string): string {
  if (typeof window === "undefined") return path;
  return `${window.location.origin}${path}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  let ta: HTMLTextAreaElement | undefined;
  let previous: Element | null = null;
  try {
    previous = document.activeElement;
    ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    if (ta) {
      const restore = document.activeElement === ta;
      ta.remove();
      if (restore && previous instanceof HTMLElement && previous.isConnected) {
        try { previous.focus(); } catch { /* focus may no longer be available */ }
      }
    }
  }
}

/** Copy a link and report it once as a share by copy. Use this, not copyText, where a person copies a link to send. */
export async function copyLink(url: string, context: ShareContext, content: ShareContent): Promise<boolean> {
  const ok = await copyText(url);
  flow("share", { method: "copy", content_type: content, context, result: ok ? "success" : "failure" });
  return ok;
}

/**
 * The share sheet when there is one, else (or, with `copyOnCancel`, after it is closed) a copied link. Reports exactly one
 * `share` event: closing the sheet is a cancel, not a failure, and a resolved share sheet is the browser's word, not proof of delivery.
 */
export async function shareLink(data: ShareData & { url: string }, context: ShareContext, content: ShareContent, opts: { copyOnCancel?: boolean } = {}): Promise<ShareOutcome> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share(data);
      flow("share", { method: "native", content_type: content, context, result: "success" });
      return "shared";
    } catch (err) {
      const cancelled = (err as { name?: unknown } | null)?.name === "AbortError";
      if (cancelled && !opts.copyOnCancel) {
        flow("share", { method: "native", content_type: content, context, result: "cancel" });
        return "cancelled";
      }
    }
  }
  return (await copyLink(data.url, context, content)) ? "copied" : "failed";
}

export const memoryPath = (stub: Stub) => `/s/${encodeStub(stub)}`;

/** Lean copy for list tokens: only the current design version travels. */
function lean(stub: Stub): Stub {
  const selected = currentVersion(stub);
  return { ...stub, photos: [], currentVersionId: selected?.id ?? stub.currentVersionId, versions: selected ? [selected] : [] };
}

export const WALL_TOKEN_MAX = 6;

/** Public wall token: up to 6 encoded stubs joined by "." (base64url never contains "."). */
export function encodeWall(stubs: Stub[]): string {
  return stubs.slice(0, WALL_TOKEN_MAX).map((s) => encodeStub(lean(s))).join(".");
}

export function decodeWall(token: string): Stub[] {
  const stubs: Stub[] = [];
  for (const segment of token.split(".")) {
    const stub = decodeStub(segment);
    if (!stub || typeof stub !== "object" || !stub.event) return [];
    if (!Array.isArray(stub.event.facts)) return [];
    stub.event.facts = stub.event.facts.map((f) =>
      f && typeof f === "object" ? {
        ...f,
        source: f.source ?? "",
        sourceUrl: f.sourceUrl ?? undefined,
        retrievedAt: f.retrievedAt ?? undefined,
        kept: f.kept ?? undefined,
        alternatives: f.alternatives ?? undefined,
        performances: f.performances ?? undefined,
        ...publicFactDefaults(f),
      } : f);
    // Older links can carry whitespace or duplicate IDs, without a server projection.
    if (readableGenerationHistory(stub) && (new Set(stub.versions.map((v) => v.id)).size !== stub.versions.length
      || stub.versions.some((v) => !v.id.trim() || (v.parentId && !v.parentId.trim())))) {
      stubs.push({ ...stub, ...publicVersionHistory(stub.versions, stub.currentVersionId) });
    } else {
      stubs.push(stub);
    }
  }
  return stubs;
}

export function isStub(s: unknown): s is Stub {
  return !!s && typeof s === "object" && "event" in s && "id" in s && "versions" in s;
}

export function formatDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
