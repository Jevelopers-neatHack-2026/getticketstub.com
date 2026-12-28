"use client";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useEffect, useState } from "react";
import { TYPOGRAPHY_FIELDS, type Stub, type TypographyField } from "../types";
import { StubView } from "../stub/StubView";
import {
  FIELD_LABELS,
  inspectStubTypography,
  resolveFieldTypography,
  type FontLoadState,
  type StubTypographyInspection,
  type TypographyFinding,
} from "../stub/fonts";
import { includedExtraFacts } from "./inclusion";
import {
  combineStubFactFit,
  measureContentClipping,
  measureFactFit,
  planBackFacts,
  summarizeFactFitWarnings,
  type FactFit,
  type StubLayoutFit,
} from "./fit";

function readBrowserFontStates(stub: Stub): Partial<Record<string, FontLoadState>> {
  const states: Partial<Record<string, FontLoadState>> = {};
  if (typeof document === "undefined" || !("fonts" in document)) return states;
  const loadedFamilies = new Set<string>();
  const loadingFamilies = new Set<string>();
  for (const face of document.fonts) {
    const fam = face.family.replace(/["']/g, "").toLowerCase();
    if (face.status === "loaded") loadedFamilies.add(fam);
    else if (face.status === "loading") loadingFamilies.add(fam);
  }
  for (const field of TYPOGRAPHY_FIELDS) {
    const resolved = resolveFieldTypography(stub, field);
    if (!resolved.font) continue;
    const nameLower = resolved.font.name.toLowerCase();
    // next/font/google registers hashed family names containing the base name or variable class
    const matchLoaded = [...loadedFamilies].some((f) => f.includes(nameLower.replace(/\s+/g, "_")) || f.includes(nameLower));
    const matchLoading = [...loadingFamilies].some((f) => f.includes(nameLower.replace(/\s+/g, "_")) || f.includes(nameLower));
    if (matchLoaded) states[resolved.font.id] = "ready";
    else if (matchLoading) states[resolved.font.id] = "loading";
    else if (resolved.font.baseline) states[resolved.font.id] = "ready";
  }
  return states;
}

function measureDomTypographyOverflow(figure: HTMLElement, stub: Stub): TypographyFinding[] {
  const typo = stub.personal.typography;
  if (!typo) return [];
  const findings: TypographyFinding[] = [];
  const face = figure.querySelector<HTMLElement>("[class*='front']") ?? figure;
  const faceRect = face.getBoundingClientRect();

  for (const field of TYPOGRAPHY_FIELDS) {
    const active = typo.fields?.[field] ?? typo.defaults?.[field];
    if (!active) continue;
    const els = Array.from(figure.querySelectorAll<HTMLElement>(`[data-typo-field="${field}"]`));
    for (const el of els) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const boxRect = el.getBoundingClientRect();
      const clippedVert = el.scrollHeight > el.clientHeight + 2;
      const clippedHoriz = el.scrollWidth > el.clientWidth + 2;
      const outsideFace =
        faceRect.width > 0 &&
        faceRect.height > 0 &&
        (boxRect.right > faceRect.right + 1 ||
          boxRect.bottom > faceRect.bottom + 1 ||
          boxRect.left < faceRect.left - 1 ||
          boxRect.top < faceRect.top - 1);
      if (clippedVert || clippedHoriz || outsideFace) {
        findings.push({
          field: field as TypographyField,
          code: "overflow",
          severity: "error",
          message: `${FIELD_LABELS[field]} overflows or clips at its current font size on the stub preview.`,
          suggestion: `Lower the ${FIELD_LABELS[field].toLowerCase()} point size, shorten text, or choose a wider stub size.`,
        });
        break;
      }
    }
  }
  return findings;
}

/** Local browser proof only; not canonical print preflight or a supplier eligibility grant. */
export async function checkStubLayoutFit(stub: Stub): Promise<StubLayoutFit> {
  const requested = includedExtraFacts(stub);
  const backPlan = planBackFacts(stub);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;z-index:-1;clip-path:inset(100%);pointer-events:none;--stub-max:2000px;";
  host.setAttribute("aria-hidden", "true");
  host.inert = true;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<><StubView stub={stub} size="lg" still="front" /><StubView stub={stub} size="lg" still="back" /></>));
    await document.fonts.ready;
    const [frontEl, backEl] = Array.from(host.children) as [HTMLElement | undefined, HTMLElement | undefined];
    const frontFit = frontEl && requested.length ? measureFactFit(frontEl, requested, { stub, face: "front", backPlan }) : [];
    const backFit = backEl && requested.length ? measureFactFit(backEl, requested, { stub, face: "back", backPlan }) : [];
    const facts = requested.length ? combineStubFactFit(requested, frontFit, backFit, backPlan) : [];
    const clipped = [
      ...(frontEl ? measureContentClipping(frontEl) : []),
      ...(backEl ? measureContentClipping(backEl) : []),
    ];
    return { facts, backPlan, clipped };
  } finally {
    root.unmount();
    host.remove();
  }
}

export async function checkFactFit(stub: Stub): Promise<FactFit[]> {
  if (!includedExtraFacts(stub).length) return [];
  return (await checkStubLayoutFit(stub)).facts;
}

/** Local browser typography proof: combines font availability, script/glyph coverage, and rendered field overflow. */
export async function checkTypographyFit(stub: Stub): Promise<StubTypographyInspection> {
  if (typeof document === "undefined") return inspectStubTypography(stub);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;z-index:-1;clip-path:inset(100%);pointer-events:none;--stub-max:2000px;";
  host.setAttribute("aria-hidden", "true");
  host.inert = true;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<StubView stub={stub} size="lg" still="front" />));
    await document.fonts.ready;
    const figure = host.firstElementChild as HTMLElement | null;
    const layoutFindings = figure ? measureDomTypographyOverflow(figure, stub) : [];
    const fontStates = readBrowserFontStates(stub);
    return inspectStubTypography(stub, { fontStates, layoutFindings });
  } finally {
    root.unmount();
    host.remove();
  }
}

type ProofState<T> =
  | { status: "checking"; retry: () => void }
  | { status: "failed"; retry: () => void }
  | { status: "ready"; result: T; retry: () => void };

function useLocalProof<T>(stub: Stub, measure: (stub: Stub) => Promise<T>): ProofState<T> {
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState<{ stub: Stub; attempt: number; outcome: { status: "ready"; result: T } | { status: "failed" } } | null>(null);
  useEffect(() => {
    let live = true;
    void measure(stub).then(
      (result) => { if (live) setChecked({ stub, attempt, outcome: { status: "ready", result } }); },
      () => { if (live) setChecked({ stub, attempt, outcome: { status: "failed" } }); },
    );
    return () => { live = false; };
  }, [stub, attempt, measure]);
  const retry = () => setAttempt((n) => n + 1);
  if (checked?.stub !== stub || checked.attempt !== attempt) return { status: "checking", retry };
  return { ...checked.outcome, retry };
}

export function useStubLayoutProof(stub: Stub): ProofState<StubLayoutFit> {
  return useLocalProof(stub, checkStubLayoutFit);
}

export function useTypographyProof(stub: Stub): ProofState<StubTypographyInspection> {
  return useLocalProof(stub, checkTypographyFit);
}

// Compatibility for consumers that only use successful results.
export function useStubLayoutFit(stub: Stub): StubLayoutFit | null {
  const proof = useStubLayoutProof(stub);
  return proof.status === "ready" ? proof.result : null;
}

export function useFactFit(stub: Stub): FactFit[] | null {
  return useStubLayoutFit(stub)?.facts ?? null;
}

export function useTypographyFit(stub: Stub): StubTypographyInspection | null {
  const proof = useTypographyProof(stub);
  return proof.status === "ready" ? proof.result : null;
}

export function FactFitNotice({ stub }: { stub: Stub }) {
  const proof = useStubLayoutProof(stub);
  const hasExtra = includedExtraFacts(stub).length > 0;
  if (proof.status === "failed") return <div role="status"><p>Could not check the local layout. Try the check again.</p><button type="button" onClick={proof.retry}>Retry layout check</button></div>;
  if (proof.status === "checking") {
    return hasExtra ? <p role="status">Checking selected facts against both faces…</p> : null;
  }
  const report = proof.result;
  const summary = summarizeFactFitWarnings(report.facts, report.backPlan, report.clipped);
  if (!hasExtra && !summary.advisoryMessages.length) return null;
  return (
    <div role="status">
      {summary.blockingMessage ? (
        <p>{summary.blockingMessage}</p>
      ) : hasExtra ? (
        <p>Selected extra facts fit on at least one face of the local proof.</p>
      ) : null}
      {summary.advisoryMessages.map((msg, i) => (
        <p key={i}>{msg}</p>
      ))}
    </div>
  );
}

export function TypographyFitNotice({ stub }: { stub: Stub }) {
  const proof = useTypographyProof(stub);
  if (proof.status === "failed") return <div role="status"><p>Could not check typography locally. Try the check again.</p><button type="button" onClick={proof.retry}>Retry typography check</button></div>;
  if (proof.status === "checking") return <p role="status">Checking typography fit and font coverage…</p>;
  const report = proof.result;
  if (!report.findings.length && !report.recordedFallbacks.length) return null;
  return (
    <div role="status">
      {report.recordedFallbacks.map((fb) => (
        <p key={`${fb.field}-${fb.fallbackId}`}>
          {FIELD_LABELS[fb.field]} uses approved fallback font {fb.fallbackName} in place of {fb.primaryId}.
        </p>
      ))}
      {report.findings.map((f, i) => (
        <p key={`${f.field}-${f.code}-${i}`}>
          {f.message} {f.suggestion}
        </p>
      ))}
    </div>
  );
}
