"use client";
import { useId, useState } from "react";
import { PaperButton, PunchTabs, SourceMark, TearLink } from "@/customer/desk/Desk";
import { sizeCapabilityStatus } from "@/customer/pages/capabilities";
import { currentVersion, type Stub, type StubOrientation, type StubPerforation, type StubSizePresetId, type StubSizeSpec } from "../types";
import { EDITION_META } from "../stub/editions";
import {
  CUSTOM_SIZE_POLICY,
  STUB_SIZE_PRESETS,
  aspectRatioLabel,
  exportPixelSize,
  formatDimValue,
  formatDimensionsBothUnits,
  presetSizeSpec,
  stubSizeLabel,
  validateCustomSize,
  type SizeUnit,
} from "../stub/sizes";
import { setStubSize } from "./ops";
import styles from "./SizePicker.module.css";

interface Props {
  stub: Stub;
  onChange: (s: Stub) => void;
}

const UNIT_OPTIONS: { value: SizeUnit; label: string }[] = [
  { value: "in", label: "Inches (in)" },
  { value: "mm", label: "Millimeters (mm)" },
];

const ORIENTATION_OPTIONS: { value: StubOrientation; label: string }[] = [
  { value: "landscape", label: "Landscape" },
  { value: "portrait", label: "Portrait" },
];

const PERF_OPTIONS: { value: StubPerforation; label: string }[] = [
  { value: "none", label: "None" },
  { value: "stub-right", label: "Right stub" },
  { value: "stub-bottom", label: "Bottom stub" },
];

export function SizePicker({ stub, onChange }: Props) {
  const id = useId();
  const editionOrientation = EDITION_META[currentVersion(stub).edition]?.orientation ?? "portrait";
  const saved = stub.personal.stubSize;
  const [unit, setUnit] = useState<SizeUnit>("in");
  const [customOpen, setCustomOpen] = useState(false);

  const initialWidthIn = saved?.widthIn ?? (editionOrientation === "portrait" ? 2 : 5.5);
  const initialHeightIn = saved?.heightIn ?? (editionOrientation === "portrait" ? 3 : 2);
  const [draftWidth, setDraftWidth] = useState(() => formatDimValue(initialWidthIn, "in"));
  const [draftHeight, setDraftHeight] = useState(() => formatDimValue(initialHeightIn, "in"));
  const [draftOrientation, setDraftOrientation] = useState<StubOrientation>(saved?.orientation ?? editionOrientation);
  const [draftPerforation, setDraftPerforation] = useState<StubPerforation>(saved?.perforation ?? "none");
  const [statusNote, setStatusNote] = useState("");

  const activeOrientation = saved?.orientation ?? editionOrientation;
  const activePerforation = saved?.perforation ?? "none";
  const cap = sizeCapabilityStatus(saved);

  const openCustomEditor = (base?: StubSizeSpec) => {
    const wIn = base?.widthIn ?? saved?.widthIn ?? (editionOrientation === "portrait" ? 2 : 5.5);
    const hIn = base?.heightIn ?? saved?.heightIn ?? (editionOrientation === "portrait" ? 3 : 2);
    setDraftWidth(formatDimValue(wIn, unit));
    setDraftHeight(formatDimValue(hIn, unit));
    setDraftOrientation(base?.orientation ?? saved?.orientation ?? editionOrientation);
    setDraftPerforation(base?.perforation ?? saved?.perforation ?? "none");
    setCustomOpen(true);
  };

  const handleUnitChange = (nextUnit: SizeUnit) => {
    if (nextUnit === unit) return;
    if (customOpen) {
      const parsedW = Number(draftWidth);
      const parsedH = Number(draftHeight);
      if (Number.isFinite(parsedW) && parsedW > 0) {
        const wIn = unit === "in" ? parsedW : parsedW / 25.4;
        setDraftWidth(formatDimValue(wIn, nextUnit));
      }
      if (Number.isFinite(parsedH) && parsedH > 0) {
        const hIn = unit === "in" ? parsedH : parsedH / 25.4;
        setDraftHeight(formatDimValue(hIn, nextUnit));
      }
    }
    setUnit(nextUnit);
  };

  const selectPreset = (presetId: StubSizePresetId) => {
    const nextSpec = presetSizeSpec(presetId, undefined, activePerforation);
    setCustomOpen(false);
    setStatusNote(`Size set to ${stubSizeLabel(nextSpec)} (${nextSpec.orientation}).`);
    onChange(setStubSize(stub, nextSpec));
  };

  const changeOrientation = (nextOrientation: StubOrientation) => {
    if (customOpen) {
      if (nextOrientation !== draftOrientation) {
        setDraftWidth(draftHeight);
        setDraftHeight(draftWidth);
        setDraftOrientation(nextOrientation);
      }
      return;
    }
    if (!saved) {
      const defaultPreset: StubSizePresetId = nextOrientation === "portrait" ? "stamp_2x3" : "classic_5_5x2";
      const nextSpec = presetSizeSpec(defaultPreset, nextOrientation, activePerforation);
      setStatusNote(`Orientation set to ${nextOrientation}: ${stubSizeLabel(nextSpec)}.`);
      onChange(setStubSize(stub, nextSpec));
      return;
    }
    if (saved.orientation === nextOrientation) return;
    const swapped: StubSizeSpec = {
      ...saved,
      widthIn: saved.heightIn,
      heightIn: saved.widthIn,
      orientation: nextOrientation,
    };
    setStatusNote(`Orientation set to ${nextOrientation}: ${stubSizeLabel(swapped)}.`);
    onChange(setStubSize(stub, swapped));
  };

  const changePerforation = (nextPerf: StubPerforation) => {
    if (customOpen) {
      setDraftPerforation(nextPerf);
      return;
    }
    const base = saved ?? presetSizeSpec(activeOrientation === "portrait" ? "stamp_2x3" : "classic_5_5x2", activeOrientation, nextPerf);
    const nextSpec: StubSizeSpec = { ...base, perforation: nextPerf };
    setStatusNote(nextPerf === "none" ? "Perforation metadata cleared." : `Perforation metadata set to ${nextPerf}.`);
    onChange(setStubSize(stub, nextSpec));
  };

  const draftCheck = customOpen
    ? validateCustomSize({
        width: Number(draftWidth),
        height: Number(draftHeight),
        unit,
        orientation: draftOrientation,
        perforation: draftPerforation,
      })
    : null;

  const draftPreviewPixels = draftCheck?.ok ? exportPixelSize(draftCheck.spec.widthIn, draftCheck.spec.heightIn) : null;
  const savedPixels = saved ? exportPixelSize(saved.widthIn, saved.heightIn) : null;

  return (
    <div className={styles.root}>
      <div className={styles.summary}>
        <p className={styles.current}>
          {saved ? `${stubSizeLabel(saved)} · ${saved.orientation}` : `Edition default (${editionOrientation})`}
        </p>
        <p className={styles.meta}>
          {saved && savedPixels
            ? `Aspect ${aspectRatioLabel(saved.widthIn, saved.heightIn)} · Digital export ${savedPixels.widthPx} × ${savedPixels.heightPx} px (${savedPixels.dpi} dpi) · Template ${saved.templateId} r${saved.templateRevision}`
            : "Choose a researched size or set custom digital dimensions."}
        </p>
      </div>

      <div className={styles.group}>
        <span className="desk-label">Units</span>
        <PunchTabs label="Display units" options={UNIT_OPTIONS} value={unit} onChange={handleUnitChange} />
      </div>

      <div className={styles.group}>
        <span className="desk-label">Presets</span>
        <div className={styles.presets} role="group" aria-label="Stub size presets">
          {STUB_SIZE_PRESETS.map((p) => {
            const active = saved?.kind === "preset" && saved.presetId === p.id;
            const dimsText = `${formatDimValue(p.widthIn, unit)} × ${formatDimValue(p.heightIn, unit)} ${unit}`;
            return (
              <button
                key={p.id}
                type="button"
                className={styles.presetBtn}
                aria-pressed={active}
                onClick={() => selectPreset(p.id)}
              >
                <span className={styles.presetName}>{p.name}</span>
                <span className={styles.presetDims}>{dimsText}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className={styles.group}>
        <span className="desk-label">Orientation</span>
        <PunchTabs label="Orientation" options={ORIENTATION_OPTIONS} value={customOpen ? draftOrientation : activeOrientation} onChange={changeOrientation} />
      </div>

      <div className={styles.group}>
        <span className="desk-label">Perforation metadata</span>
        <PunchTabs label="Perforation metadata" options={PERF_OPTIONS} value={customOpen ? draftPerforation : activePerforation} onChange={changePerforation} />
      </div>

      {!customOpen ? (
        <div className={styles.actions}>
          <PaperButton type="button" onClick={() => openCustomEditor()}>
            Custom dimensions
          </PaperButton>
          {saved ? (
            <TearLink
              type="button"
              onClick={() => {
                setStatusNote("Reset to edition default dimensions.");
                onChange(setStubSize(stub, undefined));
              }}
            >
              Reset to edition default
            </TearLink>
          ) : null}
        </div>
      ) : (
        <form
          className={styles.customBox}
          onSubmit={(e) => {
            e.preventDefault();
            if (!draftCheck?.ok) return;
            setCustomOpen(false);
            setStatusNote(`Applied custom size: ${stubSizeLabel(draftCheck.spec)} (${draftCheck.spec.orientation}).`);
            onChange(setStubSize(stub, draftCheck.spec));
          }}
        >
          <p className="desk-label">Custom dimensions ({unit})</p>
          <div className={styles.inputs}>
            <label className={styles.fieldLabel} htmlFor={`${id}-w`}>
              Width ({unit})
              <input
                id={`${id}-w`}
                className={styles.input}
                type="number"
                step={unit === "in" ? CUSTOM_SIZE_POLICY.stepIn : CUSTOM_SIZE_POLICY.stepMm}
                min={0}
                value={draftWidth}
                aria-invalid={draftCheck && !draftCheck.ok ? true : undefined}
                aria-describedby={`${id}-preview`}
                onChange={(e) => setDraftWidth(e.target.value)}
              />
            </label>
            <label className={styles.fieldLabel} htmlFor={`${id}-h`}>
              Height ({unit})
              <input
                id={`${id}-h`}
                className={styles.input}
                type="number"
                step={unit === "in" ? CUSTOM_SIZE_POLICY.stepIn : CUSTOM_SIZE_POLICY.stepMm}
                min={0}
                value={draftHeight}
                aria-invalid={draftCheck && !draftCheck.ok ? true : undefined}
                aria-describedby={`${id}-preview`}
                onChange={(e) => setDraftHeight(e.target.value)}
              />
            </label>
          </div>

          <div id={`${id}-preview`} className={styles.previewNote}>
            {draftCheck?.ok && draftPreviewPixels ? (
              <p className={styles.meta}>
                {formatDimensionsBothUnits(draftCheck.spec.widthIn, draftCheck.spec.heightIn)} · {draftCheck.spec.orientation} · Aspect{" "}
                {aspectRatioLabel(draftCheck.spec.widthIn, draftCheck.spec.heightIn)} · Export {draftPreviewPixels.widthPx} × {draftPreviewPixels.heightPx} px
              </p>
            ) : draftCheck && !draftCheck.ok ? (
              <div className={styles.errorBox}>
                <p className={styles.error}>{draftCheck.message}</p>
                <TearLink
                  type="button"
                  onClick={() => {
                    const alt = presetSizeSpec(draftCheck.suggestedPresetId);
                    setDraftWidth(formatDimValue(alt.widthIn, unit));
                    setDraftHeight(formatDimValue(alt.heightIn, unit));
                    setDraftOrientation(alt.orientation);
                  }}
                >
                  Use suggested preset
                </TearLink>
              </div>
            ) : null}
          </div>

          <div className={styles.actions}>
            <PaperButton type="submit" disabled={!draftCheck?.ok}>
              Apply size
            </PaperButton>
            <TearLink
              type="button"
              onClick={() => {
                setCustomOpen(false);
                setStatusNote("Custom size cancelled; saved size kept.");
              }}
            >
              Cancel
            </TearLink>
          </div>
        </form>
      )}

      <p className={styles.capNote}>
        <SourceMark p="preview" /> {cap.message}
      </p>
      <p className={styles.statusLine} data-announce="change">
        {statusNote}
      </p>
    </div>
  );
}
