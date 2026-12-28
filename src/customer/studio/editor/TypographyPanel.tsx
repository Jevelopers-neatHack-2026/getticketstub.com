"use client";
import { useId, useMemo, useState } from "react";
import { PaperButton, PunchTabs, TearLink } from "@/customer/desk/Desk";
import { play } from "@/customer/studio/feedback";
import { TYPOGRAPHY_FIELDS, type Stub, type TypographyField } from "../types";
import {
  CURATED_FONTS,
  FIELD_LABELS,
  curatedFontById,
  isTypographyFieldLocked,
  resolveFieldTypography,
  searchCuratedFonts,
  stubDimensionsIn,
  typographyBoundsFor,
  type FontCategory,
} from "../stub/fonts";
import { useTypographyProof } from "../facts/fitProof";
import {
  approveFieldFallback,
  resetAllTypography,
  resetFieldTypography,
  setFieldFontFamily,
  setFieldFontSize,
} from "./ops";
import styles from "./TypographyPanel.module.css";

interface Props {
  stub: Stub;
  onChange: (s: Stub) => void;
  /** Controlled active field when embedded beside selection state. */
  field?: TypographyField;
  onFieldChange?: (field: TypographyField) => void;
  /** Organizer mode: allows toggling field locks directly. */
  onToggleLock?: (field: TypographyField, locked: boolean) => void;
  /** Hide the fit check when rendered inside an intermediate wizard step. */
  hideProof?: boolean;
}

const CATEGORIES: readonly { id: FontCategory | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "serif", label: "Serif" },
  { id: "sans", label: "Sans" },
  { id: "display", label: "Display" },
  { id: "monospace", label: "Mono" },
];

export function TypographyPanel({ stub, onChange, field: controlledField, onFieldChange, onToggleLock, hideProof }: Props) {
  const [localField, setLocalField] = useState<TypographyField>("title");
  const activeField = controlledField ?? localField;
  const setField = (f: TypographyField) => {
    if (onFieldChange) onFieldChange(f);
    else setLocalField(f);
  };

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<FontCategory | "all">("all");
  const id = useId();

  const resolved = resolveFieldTypography(stub, activeField);
  const bounds = typographyBoundsFor(stub, activeField);
  const dims = stubDimensionsIn(stub);
  const locked = isTypographyFieldLocked(stub, activeField);
  const readOnly = locked && !onToggleLock;

  const fonts = useMemo(() => searchCuratedFonts(query, category), [query, category]);
  const typoProof = useTypographyProof(stub);
  const typoFit = typoProof.status === "ready" ? typoProof.result : null;
  const effectiveSizePt = resolved.sizePt ?? bounds.defaultPt;
  const defaultFallbackId = resolved.font?.fallbackId ?? CURATED_FONTS[0].id;
  const defaultFallback = curatedFontById(defaultFallbackId);

  const commitSize = (nextPt: number) => {
    if (readOnly || !Number.isFinite(nextPt)) return;
    const clamped = Math.max(bounds.minPt, Math.min(bounds.maxPt, Math.round(nextPt)));
    if (clamped === resolved.sizePt) return;
    play("select");
    onChange(setFieldFontSize(stub, activeField, clamped));
  };

  return (
    <div className={styles.panel}>
      <PunchTabs
        label="Typography field"
        options={TYPOGRAPHY_FIELDS.map((f) => ({
          value: f,
          label: isTypographyFieldLocked(stub, f) ? `${FIELD_LABELS[f]} (Locked)` : FIELD_LABELS[f],
        }))}
        value={activeField}
        onChange={(f) => setField(f)}
      />

      {onToggleLock ? (
        <div className={styles.row}>
          <PaperButton
            type="button"
            aria-pressed={locked}
            onClick={() => onToggleLock(activeField, !locked)}
          >
            {locked ? `Unlock ${FIELD_LABELS[activeField]} font & size` : `Lock ${FIELD_LABELS[activeField]} font & size`}
          </PaperButton>
        </div>
      ) : locked ? (
        <p className={styles.lockNote} role="status">
          {FIELD_LABELS[activeField]} font and size are locked by the organizer.
        </p>
      ) : null}

      <div className={styles.sizeBox}>
        <label htmlFor={`${id}-size`} className="desk-label">
          {FIELD_LABELS[activeField]} size (pt) · {effectiveSizePt} pt
        </label>
        <div className={styles.sizeRow}>
          <button
            type="button"
            className={styles.stepBtn}
            aria-label={`Decrease ${FIELD_LABELS[activeField]} font size`}
            disabled={readOnly || effectiveSizePt <= bounds.minPt}
            onClick={() => commitSize(effectiveSizePt - bounds.stepPt)}
          >
            −
          </button>
          <input
            id={`${id}-size`}
            type="number"
            className={styles.sizeInput}
            min={bounds.minPt}
            max={bounds.maxPt}
            step={bounds.stepPt}
            value={effectiveSizePt}
            disabled={readOnly}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= bounds.minPt && v <= bounds.maxPt) commitSize(v);
            }}
          />
          <button
            type="button"
            className={styles.stepBtn}
            aria-label={`Increase ${FIELD_LABELS[activeField]} font size`}
            disabled={readOnly || effectiveSizePt >= bounds.maxPt}
            onClick={() => commitSize(effectiveSizePt + bounds.stepPt)}
          >
            +
          </button>
          <span className="desk-label">pt</span>
        </div>
        <p className={styles.lockNote}>
          Allowed: {bounds.minPt}–{bounds.maxPt} pt (step {bounds.stepPt} pt · 1 pt = 1/72 in on {dims.widthIn} × {dims.heightIn} in). Preview zoom never changes stored pt size.
        </p>
      </div>

      <label htmlFor={`${id}-search`} className="desk-label">
        Font family ({fonts.length} cleared · {resolved.font?.name ?? "Edition default"})
      </label>
      <input
        id={`${id}-search`}
        type="search"
        className={styles.search}
        placeholder="Search serif, sans, display, mono…"
        value={query}
        disabled={readOnly}
        onChange={(e) => setQuery(e.target.value)}
      />

      <div className={styles.cats} role="group" aria-label="Font style categories">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            className={styles.catBtn}
            aria-pressed={category === c.id}
            disabled={readOnly}
            onClick={() => setCategory(c.id)}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className={styles.fontList} role="radiogroup" aria-label={`${FIELD_LABELS[activeField]} font family`}>
        {fonts.map((font) => {
          const checked = resolved.familyId === font.id;
          return (
            <button
              key={font.id}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={readOnly}
              className={styles.fontItem}
              onClick={() => {
                if (readOnly || checked) return;
                play("select");
                onChange(setFieldFontFamily(stub, activeField, font.id));
              }}
            >
              <span className={styles.fontName}>{font.name}</span>
              <span className={styles.fontMeta}>
                {font.category} · {font.license} · {font.weights[0]}–{font.weights[font.weights.length - 1]}
              </span>
              <span className={styles.fontSample} style={{ fontFamily: font.cssStack }}>
                {font.sampleText}
              </span>
            </button>
          );
        })}
      </div>

      <div className={styles.row}>
        <TearLink
          type="button"
          disabled={readOnly || resolved.source !== "override"}
          onClick={() => onChange(resetFieldTypography(stub, activeField))}
        >
          Reset {FIELD_LABELS[activeField].toLowerCase()}
        </TearLink>
        <TearLink
          type="button"
          disabled={!!stub.personal.typography?.lockedFields?.length && stub.personal.typography.lockedFields.length === TYPOGRAPHY_FIELDS.length}
          onClick={() => onChange(resetAllTypography(stub))}
        >
          Reset unlocked overrides
        </TearLink>
      </div>

      {!hideProof && typoProof.status === "failed" ? (
        <div className={styles.findings} role="status">
          <p>Could not check typography locally. Try the check again.</p>
          <button type="button" onClick={typoProof.retry}>Retry typography check</button>
        </div>
      ) : !hideProof && typoFit && (typoFit.findings.length > 0 || typoFit.recordedFallbacks.length > 0) ? (
        <div className={styles.findings} role="status">
          {typoFit.recordedFallbacks.map((fb) => (
            <p key={`${fb.field}-${fb.fallbackId}`}>
              Approved fallback active on {FIELD_LABELS[fb.field]}: {fb.fallbackName}.
            </p>
          ))}
          {typoFit.findings.map((f, i) => (
            <p key={`${f.field}-${f.code}-${i}`}>
              {f.message} {f.suggestion}
            </p>
          ))}
          {(typoFit.findings.some((f) => f.code === "font_missing" || f.code === "font_loading") && defaultFallback && !readOnly) ? (
            <PaperButton
              type="button"
              onClick={() => onChange(approveFieldFallback(stub, activeField, defaultFallback.id))}
            >
              Approve fallback ({defaultFallback.name})
            </PaperButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
