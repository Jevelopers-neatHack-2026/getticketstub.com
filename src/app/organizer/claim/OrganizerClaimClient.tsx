"use client";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import d from "@/customer/desk/Desk.module.css";
import { Field, MarkLegend, PunchTabs, Rule, Stamp, TearLink } from "@/customer/desk/Desk";
import { StubView } from "@/customer/studio/stub/StubView";
import { FIELD_LABELS } from "@/customer/studio/stub/fonts";
import { TypographyPanel } from "@/customer/studio/editor/TypographyPanel";
import { haptic, play } from "@/customer/studio/feedback";
import { encodeStub, upsertStub } from "@/customer/studio/store";
import { withGuestName, type Edition, type TypographySettings } from "@/customer/studio/types";
import { PageShell, FriendlyError, OnDesk, ui } from "@/customer/pages/ui";
import { decodeDesign, designEvent, designStub } from "@/customer/pages/organizer";
import { photoToDataUrl } from "@/customer/pages/storyImage";
import { useMounted } from "@/customer/pages/useMounted";
import { Padlock } from "../LockSwitch";
import { flow } from "@/customer/flows/events";
import s from "./orgclaim.module.css";

const EDITION_LABEL: Record<Edition, string> = {
  researched: "Researched",
  letterpress: "Letterpress",
  risograph: "Risograph",
  minimal: "Minimal",
  classic: "Classic",
};

export default function OrganizerClaimClient({ token }: { token?: string }) {
  const router = useRouter();
  const mounted = useMounted();
  const noteId = useId();
  const photoId = useId();
  const design = useMemo(() => (mounted ? decodeDesign(token) : null), [mounted, token]);
  const [name, setName] = useState("");
  const [edition, setEdition] = useState<Edition | null>(null);
  const [typography, setTypography] = useState<TypographySettings | undefined>(undefined);
  const [showTypo, setShowTypo] = useState(false);
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [claiming, setClaiming] = useState(false);
  const claimInProgress = useRef(false);
  const claimId = useRef<string | null>(null);

  const chosen = edition ?? design?.allowed[0] ?? "researched";
  const preview = useMemo(() => {
    if (!design) return null;
    const base = withGuestName(designStub(design, { id: "claim-preview", edition: chosen }), name.trim() || "Your name");
    return typography ? { ...base, personal: { ...base.personal, typography } } : base;
  }, [design, name, chosen, typography]);

  // Whether the organizer's link opened, once it is read (never the design it carries).
  const viewed = useRef(false);
  useEffect(() => {
    if (!mounted || viewed.current) return;
    viewed.current = true;
    flow("claim_view", { flow: "organizer", result: design ? "valid" : "invalid" });
  }, [mounted, design]);

  if (!mounted) return <PageShell>{null}</PageShell>;
  if (!design || !preview) {
    return (
      <PageShell>
        <FriendlyError title="We couldn't open this claim link." body="The link may be cut short. Ask the organizer to send it again." />
      </PageShell>
    );
  }

  const ev = designEvent(design);

  function claim() {
    if (claimInProgress.current) return;
    const n = name.trim();
    if (!n) {
      flow("claim_invalid", { flow: "organizer", reason: "name_missing" });
      setError("Add your name so it prints on your stub.");
      return;
    }
    claimInProgress.current = true;
    setClaiming(true);
    setStorageError("");
    const st = withGuestName(designStub(design!, { edition: chosen }), n);
    claimId.current ??= Math.random().toString(36).slice(2, 10);
    st.id = claimId.current;
    st.torn = true;
    st.wallAngle = Math.round((Math.random() * 8 - 4) * 10) / 10;
    st.personal = { ...st.personal, ...(typography ? { typography } : {}), note: note.trim() || undefined };
    st.photos = photo ? [photo] : [];
    // the attendee's stub is on this device's wall: a local claim, not an account or identity
    if (!upsertStub(st)) {
      flow("claim_complete", { flow: "organizer", result: "error", storage: "failed" });
      setStorageError("We couldn't save your stub on this device. Check your device storage and try again.");
      claimInProgress.current = false;
      setClaiming(false);
      return;
    }
    flow("claim_complete", { flow: "organizer", result: "claimed", storage: "ok" });
    haptic([20]);
    router.push(`/s/${encodeStub(st)}`);
  }

  const lockedTypoFields = design.locks.typographyFields ?? design.typography?.lockedFields ?? [];
  const locked = [
    design.locks.logo ? "Logo" : null,
    design.locks.title ? "Title" : null,
    lockedTypoFields.length ? `Typography (${lockedTypoFields.map((f) => FIELD_LABELS[f]).join(", ")})` : null,
  ].filter(Boolean) as string[];

  return (
    <PageShell right={design.organizer ? <span className="desk-label">{design.organizer}</span> : undefined}>
      <div className={s.layout}>
        <div className={s.desk}>
          <OnDesk>
            <StubView stub={preview} size="md" tilt />
          </OnDesk>
          {locked.length ? (
            <ul className={s.locked} aria-label="Set by the organizer">
              {design.locks.logo ? (
                <li>
                  <Padlock locked />
                  Logo set by the organizer
                </li>
              ) : null}
              {design.locks.title ? (
                <li>
                  <Padlock locked />
                  Title: {ev.title}
                </li>
              ) : null}
              {lockedTypoFields.length ? (
                <li>
                  <Padlock locked />
                  Locked fonts & sizes: {lockedTypoFields.map((f) => FIELD_LABELS[f]).join(", ")}
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>

        <form
          className={s.form}
          onSubmit={(e) => {
            e.preventDefault();
            claim();
          }}
        >
          <header className={s.head}>
            <p className="desk-label">{design.organizer ? `From ${design.organizer}` : "Your event stub"}</p>
            <h1 className={s.title}>Claim your stub.</h1>
            <p className={s.lede}>{ev.title}</p>
          </header>

          <Field
            id="claim-name"
            label="Name on your stub"
            placeholder="Your name"
            value={name}
            maxLength={32}
            autoComplete="name"
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
            aria-invalid={!!error}
            hint={error || undefined}
          />

          {design.allowed.length > 1 ? (
            <div className={s.group}>
              <span className="desk-label">Style</span>
              <PunchTabs label="Style" options={design.allowed.map((ed) => ({ value: ed, label: EDITION_LABEL[ed] }))} value={chosen} onChange={(ed) => setEdition(ed)} />
            </div>
          ) : null}

          <div className={s.group}>
            <TearLink type="button" aria-expanded={showTypo} onClick={() => setShowTypo((v) => !v)}>
              {showTypo ? "Hide typography controls" : "Customize unlocked typography"}
            </TearLink>
            {showTypo ? (
              <TypographyPanel
                stub={preview}
                onChange={(next) => setTypography(next.personal.typography)}
              />
            ) : null}
          </div>

          <Rule kind="perf" />

          <div className={s.group}>
            <span className="desk-label">Photo, if you like</span>
            <div className={ui.row}>
              <label className={`${d.paper} ${s.filePick}`}>
                {photo ? "Change photo" : "Add a photo"}
                <input
                  id={photoId}
                  type="file"
                  accept="image/*"
                  onChange={async (e) => {
                    const f = e.currentTarget.files?.[0];
                    if (f) {
                      const url = await photoToDataUrl(f);
                      // whether a photo could be read, never the photo or its file name
                      flow("photo_add", { via: "organizer_claim", result: url ? "success" : "error", photo_count: url ? 1 : 0 });
                      setPhoto(url);
                      play("drop");
                    }
                  }}
                />
              </label>
              {photo ? (
                <>
                  <span className={s.thumbFrame}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={photo} alt="Your photo" className={s.thumb} />
                  </span>
                  <TearLink type="button" onClick={() => setPhoto(null)}>
                    Remove
                  </TearLink>
                </>
              ) : null}
            </div>
          </div>

          <div className={s.group}>
            <label htmlFor={noteId} className="desk-label">
              Note on the back, if you like
            </label>
            <textarea id={noteId} className={`${ui.input} ${s.note}`} value={note} maxLength={200} placeholder="Who you were with, what you remember." onChange={(e) => setNote(e.target.value)} />
          </div>

          {storageError ? <p role="alert" className={ui.status}>{storageError}</p> : null}
          <Stamp type="submit" block disabled={claiming}>
            Claim my stub
          </Stamp>
          <p className={ui.status}>This claim link is a simulated demo. The stub is saved on this device only.</p>
          <MarkLegend marks={["simulated"]} />
        </form>
      </div>
    </PageShell>
  );
}
