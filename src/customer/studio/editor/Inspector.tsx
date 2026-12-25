"use client";
// The desktop inspector: collapsible paper panels (Selected, Facts, Material & finish, Memories)
// built from the desk parts. Opening and closing a panel plays the sheet cues.
import { useId, useState, type ReactNode } from "react";
import type { Stub } from "../types";
import { currentVersion } from "../types";
import { EDITION_META } from "@/customer/studio/stub/editions";
import { play } from "@/customer/studio/feedback";
import { PaperButton, PunchTabs, Switch, Tag, Tags, TearLink } from "@/customer/desk/Desk";
import { fontName, hiddenLabel, hideSelection, setFieldFontSize, setFont, setHidden, setTitleColour, swatchLabel, TITLE_SWATCHES, toggleFoil, type Selectable } from "./ops";
import { isTypographyFieldLocked, resolveFieldTypography, typographyBoundsFor } from "../stub/fonts";
import { TypographyPanel } from "./TypographyPanel";
import { includedExtraFacts } from "../facts/inclusion";
import { FactsReview, openCount } from "../facts/FactsReview";
import { VersionsPanel } from "../versions/VersionsPanel";
import type { CrossTabSelectionConflict } from "../versions/versions";
import type { GenerationController } from "../generation/operations";
import { MaterialPicker } from "./MaterialPicker";
import { SizePicker } from "./SizePicker";
import { OwnAssetPanel } from "./OwnAssetPanel";
import { Memories } from "./Memories";
import { inspectStubSize } from "../stub/sizes";
import styles from "./Inspector.module.css";

function Chevron() {
  return (
    <svg className={styles.chevron} viewBox="0 0 24 24" aria-hidden="true">
      <path d="m8 10 4 4 4-4" />
    </svg>
  );
}

/** A paper panel that folds. The heading is a button; the body opens with the paper. */
export function DeskPanel({
  title,
  meta,
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  children,
}: {
  title: string;
  meta?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const id = useId();
  return (
    <section className={styles.panel} data-open={open}>
      <h2 className={styles.panelHead}>
        <button
          type="button"
          className={styles.panelButton}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            play(open ? "close" : "open", { emphasis: "subtle" });
            setOpen(!open);
          }}
        >
          <span className={styles.panelTitle}>{title}</span>
          {meta ? <span className={styles.panelMeta}>{meta}</span> : null}
          <Chevron />
        </button>
      </h2>
      <div className={styles.panelBody} id={id} role="region" aria-label={title} inert={!open}>
        <div className={styles.panelInner}>{children}</div>
      </div>
    </section>
  );
}

interface Props {
  stub: Stub;
  selected: Selectable | null;
  onChange: (s: Stub) => void;
  onToggleFact: (projectId: string, factId: string) => void;
  onDeselect: () => void;
  onRemix: () => void;
  generation?: GenerationController;
  selectionConflict?: CrossTabSelectionConflict | null;
  onAdoptConflict?: () => void;
  onKeepConflict?: () => void;
  versionsOpen?: boolean;
  onVersionsOpenChange?: (open: boolean) => void;
}

/** Shared 44 px+ controls for title font, size, colour, foil, and subtitle/fact visibility (desktop Inspector & phone sheet). */
export function TitleStyleControls({
  stub,
  onChange,
  onHide,
  sel = "title",
}: {
  stub: Stub;
  onChange: (s: Stub) => void;
  onHide?: () => void;
  sel?: "title" | "subtitle";
}) {
  const meta = EDITION_META[currentVersion(stub).edition];
  const fonts = (meta?.fontPairs ?? []).map((stack, i) => ({ value: String(i), label: fontName(stack, `Font ${i + 1}`), stack }));
  const hidden = stub.personal.hiddenFields;
  const subHidden = hidden.includes("subtitle");
  const factsHidden = hidden.includes("facts");
  const titleLocked = isTypographyFieldLocked(stub, "title");
  const fieldLocked = isTypographyFieldLocked(stub, sel);
  const bounds = typographyBoundsFor(stub, sel);
  const currentSizePt = resolveFieldTypography(stub, sel).sizePt ?? bounds.defaultPt;
  return (
    <div className={styles.stack}>
      <span className="desk-label">Font{titleLocked ? " (Locked by organizer)" : ""}</span>
      {!titleLocked ? (
        <PunchTabs
          label="Font"
          options={fonts.map((f) => ({ value: f.value, label: f.label }))}
          value={String(stub.personal.titleFont)}
          onChange={(v) => onChange(setFont(stub, Number(v) as 0 | 1 | 2 | 3))}
        />
      ) : null}
      <div className={styles.swatches}>
        <PaperButton
          type="button"
          disabled={fieldLocked || currentSizePt <= bounds.minPt}
          onClick={() => onChange(setFieldFontSize(stub, sel, currentSizePt - 1))}
        >
          − pt
        </PaperButton>
        <span className="desk-label">{currentSizePt} pt</span>
        <PaperButton
          type="button"
          disabled={fieldLocked || currentSizePt >= bounds.maxPt}
          onClick={() => onChange(setFieldFontSize(stub, sel, currentSizePt + 1))}
        >
          + pt
        </PaperButton>
      </div>
      <span className="desk-label">Colour · {swatchLabel(stub.personal.titleColor)}</span>
      <div role="radiogroup" aria-label="Title colour" className={styles.swatches}>
        {TITLE_SWATCHES.map((sw) => (
          <button
            key={sw.label}
            type="button"
            role="radio"
            aria-checked={stub.personal.titleColor === sw.value}
            className={styles.swatch}
            title={sw.label}
            onClick={() => {
              if (stub.personal.titleColor === sw.value) return;
              play("select");
              onChange(setTitleColour(stub, sw.value));
            }}
          >
            <span className={styles.dot} style={{ background: sw.value || "var(--ts-foil)" }} aria-hidden="true" />
            <span className="visually-hidden">{sw.label}</span>
          </button>
        ))}
      </div>
      <Switch checked={stub.personal.foilTitle} onChange={() => onChange(toggleFoil(stub))} hint="A foil title catches the light">
        Foil title
      </Switch>
      {stub.event.subtitle && (
        <PaperButton
          onClick={() => {
            if (subHidden) {
              onChange(setHidden(stub, "subtitle", false));
            } else {
              onChange(hideSelection(stub, "subtitle"));
              onHide?.();
            }
          }}
        >
          {subHidden ? "Show the subtitle" : "Hide the subtitle"}
        </PaperButton>
      )}
      <PaperButton
        onClick={() => {
          if (factsHidden) {
            onChange(setHidden(stub, "facts", false));
          } else {
            onChange(hideSelection(stub, "facts"));
            onHide?.();
          }
        }}
      >
        {factsHidden ? "Show the fact line" : "Hide the fact line"}
      </PaperButton>
    </div>
  );
}

export function Inspector({
  stub,
  selected: sel,
  onChange,
  onToggleFact,
  onDeselect,
  onRemix,
  generation,
  selectionConflict,
  onAdoptConflict,
  onKeepConflict,
  versionsOpen,
  onVersionsOpenChange,
}: Props) {
  const hidden = stub.personal.hiddenFields;
  const [editText, setEditText] = useState(false);
  const selTypoField = sel === "title" || sel === "subtitle" || sel === "facts" ? sel : undefined;
  const titleTypo = resolveFieldTypography(stub, "title");
  const titleBounds = typographyBoundsFor(stub, "title");

  return (
    <>
      <DeskPanel title="Selected" meta={sel ? { title: "Title", subtitle: "Subtitle", facts: "Fact line", art: "Art" }[sel] : undefined}>
        {!sel && !editText && (
          <div className={styles.stack}>
            <p className={styles.hint}>Click the title, subtitle, facts or art on the stub, or open Title &amp; style below.</p>
            <PaperButton onClick={() => setEditText(true)}>Title &amp; style</PaperButton>
          </div>
        )}
        {(sel === "title" || sel === "subtitle" || (!sel && editText)) && (
          <div className={styles.stack}>
            <TitleStyleControls
              stub={stub}
              sel={sel === "subtitle" ? "subtitle" : "title"}
              onChange={onChange}
              onHide={onDeselect}
            />
            {!sel && editText && <PaperButton onClick={() => setEditText(false)}>Done</PaperButton>}
          </div>
        )}
        {sel === "art" && (
          <div className={styles.stack}>
            <p className={styles.hint}>Each remix is kept, so you can always go back.</p>
            <PaperButton onClick={onRemix}>Remix the art</PaperButton>
          </div>
        )}
        {sel === "facts" && (
          <TearLink
            onClick={() => {
              onChange(hideSelection(stub, "facts"));
              onDeselect();
            }}
          >
            Hide the fact line
          </TearLink>
        )}
        {hidden.length > 0 && (
          <div className={styles.stack}>
            <span className="desk-label">Hidden on the stub</span>
            <Tags label="Hidden on the stub">
              {hidden.map((f) => (
                <Tag key={f} onClick={() => onChange(setHidden(stub, f, false))}>
                  Show {hiddenLabel(stub, f)}
                </Tag>
              ))}
            </Tags>
          </div>
        )}
      </DeskPanel>

      <DeskPanel
        title="Typography"
        meta={<span className={`${styles.num} ${styles.plain}`}>{titleTypo.font?.name ?? "Default"} · {titleTypo.sizePt ?? titleBounds.defaultPt} pt</span>}
        defaultOpen={false}
      >
        <TypographyPanel stub={stub} onChange={onChange} field={selTypoField} />
      </DeskPanel>

      <DeskPanel
        title="Facts"
        meta={
          <span className={`${styles.num} ${styles.plain}`}>
            {includedExtraFacts(stub).length} extra facts selected{openCount(stub) ? ` · ${openCount(stub)} to answer` : ""}
          </span>
        }
      >
        <FactsReview stub={stub} onChange={onChange} onToggleFact={onToggleFact} />
      </DeskPanel>

      <DeskPanel
        title="Versions"
        meta={
          <span className={`${styles.num} ${styles.plain}`}>
            {stub.versions.filter((v) => !v.id.startsWith("preview-")).length} made
            {selectionConflict ? " · Conflict" : ""}
          </span>
        }
        defaultOpen={false}
        open={versionsOpen}
        onOpenChange={onVersionsOpenChange}
      >
        <VersionsPanel
          stub={stub}
          onChange={onChange}
          layout="side"
          generation={generation}
          selectionConflict={selectionConflict}
          onAdoptConflict={onAdoptConflict}
          onKeepConflict={onKeepConflict}
        />
      </DeskPanel>

      <DeskPanel
        title="Size & dimensions"
        meta={<span className={`${styles.num} ${styles.plain}`}>{inspectStubSize(stub).spec ? `${inspectStubSize(stub).spec!.widthIn} × ${inspectStubSize(stub).spec!.heightIn} in` : "Default"}</span>}
        defaultOpen={false}
      >
        <SizePicker stub={stub} onChange={onChange} />
      </DeskPanel>

      <DeskPanel
        title="Own assets"
        meta={<span className={`${styles.num} ${styles.plain}`}>{(stub.ownAssets ?? []).filter((a) => a.status === "active").length} active</span>}
        defaultOpen={false}
      >
        <OwnAssetPanel stub={stub} onChange={onChange} scope="personal_stub" />
      </DeskPanel>

      <DeskPanel title="Material & finish" meta={<span className={styles.num}>{stub.material} · {stub.finish}</span>}>
        <MaterialPicker stub={stub} onChange={onChange} />
      </DeskPanel>

      <DeskPanel title="Memories" defaultOpen={false}>
        <Memories stub={stub} onChange={onChange} />
      </DeskPanel>
    </>
  );
}
