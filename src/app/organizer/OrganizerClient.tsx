"use client";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FinishSwatches, Field, PaperButton, PunchTabs, Rule, MarkLegend, SandboxStrip, SourceMark, Stamp, Stamped, Tag, Tags, TearLink, type MarkKind } from "@/customer/desk/Desk";
import d from "@/customer/desk/Desk.module.css";
import { StubView } from "@/customer/studio/stub/StubView";
import { FIELD_LABELS, checkBatchTypography } from "@/customer/studio/stub/fonts";
import { TypographyPanel } from "@/customer/studio/editor/TypographyPanel";
import { validateBatchOwnAssets, validateOwnAssetsForOutput } from "@/customer/studio/assets/assets";
import { OwnAssetPanel } from "@/customer/studio/editor/OwnAssetPanel";
import { haptic, play } from "@/customer/studio/feedback";
import { VariantNote } from "@/customer/studio/editor/MaterialPicker";
import { EDITIONS, MATERIALS, formatMoney, withGuestName, type Edition, type Finish, type Material, type Stub, type TypographyField } from "@/customer/studio/types";
import { api, type OrganizerEventReply } from "@/customer/account/api";
import { goToCheckout, placeOrder, resendOrder, type Placed } from "@/customer/account/orders";
import { FeedbackNote, ProgressNote, useProgress } from "@/customer/feedback-messages/progress";
import { disarmPublishDraft, discardPublishDraft, finishPublishDraft, matchesPublishEmail, recoverableDraft, takeDraft, takeRecoverableDraft, updatePublishDraft, useOrganizerSignIn, useUnsavedPublishReturn, type DisarmedPublishDraft, type Draft, type UnsavedPublishSubmission } from "@/customer/account/organizerSignIn";
import { useSignInRequest } from "@/customer/account/signin";
import { useAccount } from "@/customer/account/useAccount";
import { absoluteUrl, copyLink } from "@/customer/pages/share";
import { errorCode, flow } from "@/customer/flows/events";
import { PageShell, CopyField, OnDesk, PaperLink, TearAnchor, ui } from "@/customer/pages/ui";
import { FINISHES, SANDBOX_LABEL, defaultSize, finishMarks, finishPrices, gateFor, quote, sizesFor, type PrintSize } from "@/customer/pages/commerce";
import { CAPABILITY_VERSION, HOLO_WORDS, SIZE_COPY, statusMark } from "@/customer/pages/capabilities";
import {
  SAMPLE_BULK_CSV,
  SAMPLE_CSV,
  SANDBOX_SHARED_ADDRESS,
  autoMatchBulkColumns,
  buildBulkOrderQuote,
  defaultDesign,
  designStub,
  encodeDesign,
  csvSummary,
  extractRosterParticipants,
  initialRosterMapping,
  patchRosterParticipant,
  remapRosterParticipants,
  mappedCounts,
  parseCsv,
  reportOpeningStep,
  reportStepMove,
  type BulkColumnMap,
  type ColumnMap,
  type DeliveryMode,
  type GuestList,
  type OrganizerDesign,
  type RosterParticipant,
  type ShippingAddress,
} from "@/customer/pages/organizer";
import {
  STICKER_PRODUCT_DISCLOSURE,
  comparePaperVsStickerQuotes,
  estimateUnverifiedStickerUnits,
  evaluateTicketStickerAvailability,
  type StickerFormat,
} from "@/customer/pages/ticket-stickers";
import { useClaimPublication } from "./useClaimPublication";
import { batchRowLabel, claimGuestError, projectRoster, previewIndex } from "@/customer/pages/roster-preview";
import { createRunTracker, runPlayback } from "@/customer/pages/organizer-run";
import { useMounted } from "@/customer/pages/useMounted";
import { LockSwitch, Padlock } from "./LockSwitch";
import { PrintRun } from "./PrintRun";
import s from "./organizer.module.css";

const DRAFT_ACCESS_WARNING = "We couldn't update your saved draft. An earlier version may still publish if you follow the sign-in link.";
const DRAFT_UNSAVED_WARNING = "We couldn't save your draft. Keep this tab open, free up browser storage and try signing in to publish again.";
const STEPS = ["Design", "Guest list", "Check", "Publish"] as const;
const MATERIAL_OPTIONS = MATERIALS.map((m) => ({ value: m.id, label: m.label, sub: formatMoney(m.priceMinor) }));
const STICKER_FORMAT_OPTIONS: { value: StickerFormat; label: string; sub: string }[] = [
  { value: "die-cut", label: "Die-cut", sub: "1 / unit" },
  { value: "sheet", label: "Sheet", sub: "Multi-up" },
  { value: "roll", label: "Roll", sub: "Dispenser" },
];

/** A size is a tab ("Classic stub") with what its number measures beneath ("2 × 5.5 in trim"), as at checkout. */
const sizeOption = (sz: PrintSize) => ({ value: sz, label: SIZE_COPY[sz].name, sub: SIZE_COPY[sz].measure });
const SAMPLE_GUEST = { name: "Priya Raman", seat: "A12" };
const PAGE = 12;
const EDITION_LABEL: Record<Edition, string> = {
  researched: "Researched",
  letterpress: "Letterpress",
  risograph: "Risograph",
  minimal: "Minimal",
  classic: "Classic",
};

type Guest = { name: string; seat?: string; extra?: string };

/** Pick which CSV column fills a part of the stub: the columns are paper tags, the chosen one is dark. */
/** One claim link per guest, each with its own copy button, and one button for the whole list. */
function GuestLinks({ claims }: { claims: OrganizerEventReply["claims"] }) {
  const [all, setAll] = useState(false);
  const [status, setStatus] = useState("");
  const shown = all ? claims : claims.slice(0, 5);
  const url = (token: string) => absoluteUrl(`/claim/g/${token}`);
  const note = async (text: string, ok: boolean) => setStatus(ok ? text : "Couldn't copy. Select the link and copy it.");
  return (
    <div className={s.links}>
      <ul className={s.linkList}>
        {shown.map((c) => (
          <li key={c.token} className={s.linkRow}>
            <span className={s.linkName}>
              {c.name}
              {c.seat ? <span className={s.linkSeat}> · {c.seat}</span> : null}
            </span>
            <TearLink type="button" aria-label={`Copy ${c.name}'s link`} onClick={async () => note(`Copied ${c.name}'s link.`, await copyLink(url(c.token), "organizer", "claim_link"))}>
              Copy link
            </TearLink>
          </li>
        ))}
      </ul>
      {claims.length > 5 && !all ? (
        <TearLink type="button" onClick={() => setAll(true)}>
          Show all {claims.length}
        </TearLink>
      ) : null}
      <PaperButton
        type="button"
        onClick={async () => note(`Copied ${claims.length} links as name, seat, link.`, await copyLink(claims.map((c) => [c.name, c.seat ?? "", url(c.token)].join(",")).join("\n"), "organizer", "claim_link"))}
      >
        Copy all {claims.length} as a list
      </PaperButton>
      <p className={ui.status} data-announce>
        {status}
      </p>
    </div>
  );
}

function ColumnTags({ label, headers, value, onChange, optional }: { label: string; headers: string[]; value: number; onChange: (v: number) => void; optional?: boolean }) {
  return (
    <div className={s.colRow}>
      <span className="desk-label">{label}</span>
      <Tags label={`${label} column`}>
        {optional ? (
          <Tag pressed={value === -1} onClick={() => onChange(-1)}>
            None
          </Tag>
        ) : null}
        {headers.map((h, i) => (
          <Tag key={i} pressed={value === i} onClick={() => onChange(i)}>
            {h || `Column ${i + 1}`}
          </Tag>
        ))}
      </Tags>
    </div>
  );
}

export default function OrganizerClient() {
  const mounted = useMounted();
  const fileId = useId();
  const [step, setStep] = useState(0);
  const [design, setDesign] = useState<OrganizerDesign>(() => defaultDesign());
  const [list, setList] = useState<GuestList | null>(null);
  const [fileName, setFileName] = useState("");
  const [map, setMap] = useState<ColumnMap>({ name: 0, seat: -1, extra: -1 });
  const [page, setPage] = useState(0);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [publish, setPublish] = useState<"print" | "claim">("print");
  const [ordered, setOrdered] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [playback, setPlayback] = useState<{ stubs: Stub[]; names: string[]; orderId: string; problem?: string } | null>(null);
  const runTracker = useRef(createRunTracker<Stub>());
  const [fileError, setFileError] = useState("");
  const [over, setOver] = useState(false);
  // Material, finish and size are chosen the way a fan chooses them at checkout, and priced by the same quote().
  const [material, setMaterial] = useState<Material>("print");
  const [finish, setFinish] = useState<Finish>("foil");
  const [sizePick, setSizePick] = useState<PrintSize | null>(null);
  const { status: acct, account, savingOff } = useAccount();
  const { publication, progress: publishProgress, invalidateClaims: resetClaims, publishGuests, publishLocal, verificationNeeded, retryVerification, watchAccount } = useClaimPublication(account?.id);
  const orderProgress = useProgress();
  const [heldOrder, setHeldOrder] = useState<Placed | null>(null);
  const [draftRef, setDraftRef] = useState<{ key: string; at: number } | null>(null);
  const [draftWarning, setDraftWarning] = useState("");
  // Cancelling automatic publication does not change the guest list's destination.
  const [expectedEmail, setExpectedEmail] = useState<string>();
  const [unsavedSubmission, setUnsavedSubmission] = useState<UnsavedPublishSubmission | null>(null);
  const [publishRequest, setPublishRequest] = useState<"auto" | "manual" | null>(null);
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>("shared");
  const [sharedAddress, setSharedAddress] = useState<ShippingAddress>(() => ({ ...SANDBOX_SHARED_ADDRESS }));
  const [participants, setParticipants] = useState<RosterParticipant[]>([]);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});
  const [bulkMap, setBulkMap] = useState<BulkColumnMap | null>(null);
  const [recoveringShipment, setRecoveringShipment] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [stickerFormat, setStickerFormat] = useState<StickerFormat>("die-cut");

  const draftFields = useMemo(
    () => ({ design, list, fileName, map, material, finish, sizePick, publish, participants, bulkMap }),
    [design, list, fileName, map, material, finish, sizePick, publish, participants, bulkMap],
  );
  const request = useSignInRequest();
  const returnConfirmed = useUnsavedPublishReturn(unsavedSubmission, watchAccount, account, request);
  const accountMatches = returnConfirmed && (!expectedEmail || matchesPublishEmail(account, expectedEmail));
  const openPublishSignIn = useOrganizerSignIn(
    { ...draftFields, expectedEmail },
    publishRequest !== null,
    (email, submission) => {
      resetClaims();
      setExpectedEmail(email);
      setPublishRequest("manual");
      if (submission !== undefined) setUnsavedSubmission(submission);
    },
  );

  // Edits to an outstanding draft require review without extending its expiry.
  const previousDraft = useRef(draftFields);
  const cancelledDraft = useRef<string | null>(null);
  useLayoutEffect(() => {
    const previous = previousDraft.current;
    previousDraft.current = draftFields;
    if (previous === draftFields) return;
    const cancelledSet = cancelledDraft.current;
    const result = cancelledSet
      ? discardPublishDraft(cancelledSet) ? "updated" : "inaccessible"
      : updatePublishDraft(draftFields);
    if (result === "updated") cancelledDraft.current = null;
    setDraftWarning(result === "inaccessible" ? DRAFT_ACCESS_WARNING : result === "not_saved" ? DRAFT_UNSAVED_WARNING : "");
  }, [draftFields]);

  const opened = useRef(false);
  function restoreDraft(d: Draft, fromLink: boolean) {
    setDesign(d.design);
    setList(d.list);
    setFileName(d.fileName);
    setMap(d.map);
    const restoredMap = d.bulkMap ?? (d.list ? { ...autoMatchBulkColumns(d.list.headers), ...d.map } : null);
    setBulkMap(restoredMap);
    const restored = d.participants ?? (d.list && restoredMap ? extractRosterParticipants(d.list.rows, restoredMap) : []);
    // Every guest inherits the design's assets. Restore blocked drafts directly to Check.
    const destination = restored.some((row) => row.included) && validateOwnAssetsForOutput(designStub(d.design)).ok ? 3 : 2;
    reportOpeningStep(opened, destination);
    setParticipants(restored);
    setMaterial(d.material);
    setFinish(d.finish);
    setSizePick(d.sizePick);
    setPublish(d.publish);
    setStep(destination);
    setExpectedEmail(d.expectedEmail);
    setPublishRequest(fromLink && destination === 3 && d.expectedEmail && !d.manualOnly ? "auto" : "manual");
  }

  // Only a request-specific link can resume automatic publication.
  useEffect(() => {
    if (opened.current) return;
    const d = takeDraft();
    /* eslint-disable react-hooks/set-state-in-effect */
    if (d) restoreDraft(d, true);
    else {
      reportOpeningStep(opened, 0);
      setDraftRef(recoverableDraft());
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const guests = useMemo(() => projectRoster(participants, design.setId), [participants, design.setId]);
  const n = guests.length;
  const claimError = claimGuestError(guests);
  const seatLabel = (g: Guest) => (g.seat ? `Seat ${g.seat}` : undefined);

  // One stub per guest: the contact sheet, the preview and the print run all draw from these.
  // Each one carries the guest's name (printed "Admit · name" on the front) and the material and finish being priced.
  const issue = (st: Stub, name: string): Stub => ({ ...withGuestName(st, name), material, finish });
  const guestStubs = useMemo(
    () => guests.map((g) => issue(designStub(design, { id: g.id, seat: seatLabel(g) }), g.name)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [guests, design, material, finish],
  );
  const batchTypography = useMemo(() => checkBatchTypography(guestStubs), [guestStubs]);
  const batchAssetCheck = useMemo(() => validateBatchOwnAssets(guestStubs), [guestStubs]);

  const batchReady = n > 0 && batchAssetCheck.ok;
  const canPublishGuests = batchReady && !claimError;

  const sampleGuest = guests[0] ?? SAMPLE_GUEST;
  const inspect = step === 2 ? previewIndex(guests, selectedRowId, page) : -1;
  const preview = useMemo(
    () => (inspect >= 0 ? guestStubs[inspect] : issue(designStub(design, { id: "org-preview", seat: seatLabel(sampleGuest) }), sampleGuest.name)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inspect, guestStubs, design, sampleGuest, material, finish],
  );
  const previewCaption = inspect >= 0 ? `${guests[inspect].name}, guest ${inspect + 1} of ${n}` : guests.length ? `Shown with ${sampleGuest.name}, your first guest.` : `Shown with a sample guest, ${sampleGuest.name}.`;

  function invalidateClaims() {
    // The account may still be loading when the restored roster is edited.
    setPublishRequest(current => current === "auto" ? "manual" : current);
    resetClaims();
  }

  function invalidateOrder() {
    runTracker.current.invalidate();
    setOrdered(null);
  }

  function patch(p: Partial<OrganizerDesign>) {
    invalidateOrder();
    invalidateClaims();
    setDesign((x) => ({ ...x, ...p }));
  }

  /** A column picked by hand: which columns are in use, never what they are called or hold. */
  function remap(next: ColumnMap) {
    flow("organizer_mapping", { result: "manual", has_seat: next.seat >= 0, has_extra: next.extra >= 0 });
    if (next.name !== map.name || next.seat !== map.seat) invalidateClaims();
    setMap(next);
    if (list && bulkMap) {
      const nextBulk: BulkColumnMap = { ...bulkMap, ...next };
      setBulkMap(nextBulk);
      setParticipants((prev) => remapRosterParticipants(prev, list.rows, map, nextBulk));
      invalidateOrder();
    }
  }

  function updateParticipant(rowId: string, patchRow: Partial<RosterParticipant>) {
    if ("name" in patchRow || "seat" in patchRow || "included" in patchRow) invalidateClaims();
    setParticipants((prev) => prev.map((p) => (p.rowId === rowId ? patchRosterParticipant(p, patchRow) : p)));
    invalidateOrder();
  }

  function updateParticipantAddress(rowId: string, patchAddr: Partial<ShippingAddress>) {
    setParticipants((prev) => prev.map((p) => (p.rowId === rowId ? { ...p, address: { ...p.address, ...patchAddr } } : p)));
    invalidateOrder();
  }

  function loadText(text: string, name: string, source: "file" | "sample") {
    const parsed = parseCsv(text);
    // counts only: never a header, a cell or the file's name
    flow("organizer_csv", { source, ...csvSummary(parsed) });
    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      setFileError("We couldn't find any guests in that file. Use a CSV with a header row, like name,seat.");
      return;
    }
    const { map: auto, bulkMap: autoBulk, participants: imported } = initialRosterMapping(parsed.headers, parsed.rows);
    flow("organizer_mapping", { result: "auto", has_seat: auto.seat >= 0, has_extra: auto.extra >= 0 });
    setFileError("");
    cancelPendingPublish();
    setExpectedEmail(undefined);
    setList(parsed);
    setFileName(name);
    setMap(auto);
    setBulkMap(autoBulk);
    setParticipants(imported);
    setQuantityDrafts({});
    setPage(0);
    setSelectedRowId(null);
    setShown(PAGE);
    invalidateOrder();
    setHeldOrder(null);
    play("drop");
    haptic(10);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch {
      flow("organizer_csv", { source: "file", result: "error" });
      setFileError("We couldn't read that file. Try saving it as CSV.");
      return;
    }
    loadText(text, file.name, "file");
  }

  function go(i: number) {
    if (i === 3 && !batchReady) i = 2;
    reportStepMove(step, i);
    if (i === 2 && list) flow("organizer_check", mappedCounts(list, map.name));
    setStep(i);
    play("select", { direction: i > step ? "forward" : "back" });
  }

  function requireReadyBatch() {
    if (!batchReady) go(2);
    return batchReady;
  }

  const canNext = step === 0 || (step === 1 && participants.length > 0) || (step === 2 && batchReady);
  const claimPath = `/organizer/claim?d=${encodeDesign(design)}`;
  const physical = material !== "digital";
  const sizes = sizesFor(material);
  const size: PrintSize = sizePick && sizes.includes(sizePick) ? sizePick : defaultSize(preview, material);
  const each = quote(material, finish, size);
  const bulkQuote = useMemo(
    () => buildBulkOrderQuote({ participants, deliveryMode, sharedAddress, material, finish }),
    [participants, deliveryMode, sharedAddress, material, finish],
  );
  const rowErrorGroups = useMemo(() => {
    const groups = new Map<string, typeof bulkQuote.rowErrors>();
    for (const error of bulkQuote.rowErrors) {
      const group = groups.get(error.rowId) ?? [];
      group.push(error);
      groups.set(error.rowId, group);
    }
    return [...groups.values()];
  }, [bulkQuote]);
  const effectiveQty = bulkQuote.totalTickets;
  const run = quote(material, finish, size, effectiveQty);
  const total = participants.length > 0 ? bulkQuote.totalMinor : run.totalMinor;
  const gate = gateFor(material, finish, size);
  const mark = statusMark(run.variantStatus);
  const materialLabel = MATERIALS.find((m) => m.id === material)?.label ?? material;
  const finishLabel = FINISHES.find((f) => f.id === finish)?.label ?? finish;
  const verb = physical ? "Print" : "Send";
  const canPlaceBulk = batchReady && gate.ok && !orderProgress.busy && bulkQuote.valid;
  const stickerAvailability = useMemo(
    () => evaluateTicketStickerAvailability({ format: stickerFormat }),
    [stickerFormat],
  );
  const stickerEstimate = useMemo(
    () => estimateUnverifiedStickerUnits({ format: stickerFormat, stickerCount: effectiveQty }),
    [stickerFormat, effectiveQty],
  );
  const stickerComparison = useMemo(
    () => comparePaperVsStickerQuotes({ paperQuote: null, stickerQuote: null }),
    [],
  );
  const legendMarks: MarkKind[] = [
    ...new Set<MarkKind>(["estimated", ...(mark ? [mark] : []), ...(!stickerAvailability.enabled ? (["blocked"] as const) : [])]),
  ];

  /** The order is real only once the server (or, with saving off, this device) has it; a refusal leaves it on this device and says so. */
  function settleOrder(p: Placed | undefined) {
    if (!p || goToCheckout(p)) return;
    setHeldOrder(p);
    setOrdered(p.order.id);
    setRecoveryError(null);
  }
  function retryOrder() {
    if (!requireReadyBatch() || !heldOrder || !playback) return;
    const revision = runTracker.current.revision();
    void orderProgress.run(() => resendOrder(heldOrder)).then((p) => {
      if (!p || !runTracker.current.isCurrent(revision)) return;
      settleOrder(p);
      setPlayback(runPlayback(playback, { id: p.order.id, problem: p.code }));
    });
  }

  async function retryShipment(shipmentId: string) {
    if (!heldOrder || recoveringShipment) return;
    setRecoveringShipment(shipmentId);
    setRecoveryError(null);
    try {
      if (acct === "in" && !savingOff && !heldOrder.code) {
        const res = await api.recoverOrderShipment(heldOrder.order.id, shipmentId);
        setHeldOrder({ ...heldOrder, order: res.order });
      } else if (heldOrder.order.bulk) {
        setHeldOrder({
          ...heldOrder,
          order: {
            ...heldOrder.order,
            bulk: {
              ...heldOrder.order.bulk,
              shipments: heldOrder.order.bulk.shipments.map((sh) =>
                sh.shipmentId === shipmentId && sh.status === "failed"
                  ? { ...sh, status: "sandbox_mock", lastError: undefined, mockTrackingCode: `SBX-LOCAL-${shipmentId.slice(-4).toUpperCase()}` }
                  : sh,
              ),
            },
          },
        });
      }
    } catch {
      setRecoveryError("We couldn't retry that shipment yet. Try again in a moment.");
    } finally {
      setRecoveringShipment(null);
    }
  }

  function startRun() {
    if (!requireReadyBatch() || !canPlaceBulk) return;
    if (!ordered) {
      const submitted = runTracker.current.capture(guestStubs, guests.map((g) => g.name));
      const hasBulk = bulkQuote.valid && bulkQuote.shipments.length > 0;
      const orderProduction = hasBulk ? bulkQuote.productionMinor : run.itemMinor + run.finishMinor;
      const orderTotal = hasBulk ? bulkQuote.totalMinor : total;
      const bulkPayload = hasBulk
        ? {
            deliveryMode: bulkQuote.deliveryMode,
            totalParticipants: bulkQuote.includedCount,
            excludedParticipants: bulkQuote.excludedCount,
            totalTickets: bulkQuote.totalTickets,
            productionMinor: bulkQuote.productionMinor,
            shippingMinor: bulkQuote.shippingMinor,
            totalMinor: bulkQuote.totalMinor,
            shipments: bulkQuote.shipments.map((sh) => ({
              shipmentId: sh.shipmentId,
              participantRowIds: sh.participantRowIds,
              recipientLabel: sh.recipientLabel,
              destination: sh.destination,
              ticketCount: sh.ticketCount,
              parcelCount: sh.parcelCount,
              productionMinor: sh.productionMinor,
              shippingMinor: sh.shippingMinor,
              totalMinor: sh.totalMinor,
              estimateLabel: sh.estimateLabel,
              status: "sandbox_mock" as const,
            })),
          }
        : undefined;
      void orderProgress.run(() => placeOrder({
        stubIds: guests.map((g) => g.id),
        lines: [{ title: `${design.title} · ${effectiveQty} guest stubs`, material, finish, size, totalMinor: bulkPayload ? orderProduction : orderTotal, variantStatus: run.variantStatus }],
        capabilityVersion: run.capabilityVersion,
        totalMinor: orderTotal,
        quoteId: run.quoteId,
        method: "organizer-print",
        email: account?.email,
        ...(bulkPayload ? { bulk: bulkPayload } : {}),
      })).then((p) => {
        if (!p) return;
        const completed = runTracker.current.complete(submitted, { id: p.order.id, problem: p.code });
        if (completed.current) settleOrder(p);
        setPlayback(completed.playback);
        setRunning(true);
      });
    } else {
      setRunning(true);
    }
  }

  function cancelPendingPublish() {
    resetClaims();
    setUnsavedSubmission(null);
    setPublishRequest(null);
    const retired = discardPublishDraft(design.setId);
    cancelledDraft.current = retired ? null : design.setId;
    setDraftWarning(retired ? "" : DRAFT_ACCESS_WARNING);
  }

  function shareLocalLink() {
    if (!requireReadyBatch()) return;
    cancelPendingPublish();
    flow("organizer_publish", { mode: "links", result: "local", guest_count: n });
    publishLocal();
  }

  function signInToPublish() {
    if (!requireReadyBatch() || claimError) return;
    if (!openPublishSignIn().unsavedPublish) {
      cancelledDraft.current = null;
      setDraftWarning("");
    }
  }

  /** Publishing keeps the guest links on the server, so it needs an account. */
  async function publishClaims() {
    if (verificationNeeded) return;
    if (!requireReadyBatch() || claimError || savingOff) return;
    if (acct !== "in" || !account || !accountMatches) return signInToPublish();
    let capturedDraft: DisarmedPublishDraft | null;
    try {
      capturedDraft = disarmPublishDraft(design.setId);
      setDraftWarning("");
    } catch {
      setDraftWarning(DRAFT_ACCESS_WARNING);
      return;
    }
    const base = { ...designStub(design, { id: `${design.setId}-base` }), material, finish };
    await publishGuests(account.id, () =>
      api
        .publishEvent(
          design.title,
          base,
          guests.map((g) => ({ name: g.name, seat: g.seat })),
          account.id,
        )
        .catch((e: unknown) => {
          flow("organizer_publish", { mode: "links", result: "error", guest_count: n, error_code: errorCode(e) });
          throw e;
        }), (res) => {
      finishPublishDraft(design.setId, capturedDraft);
      // guest links kept on the server: prepared, not delivered (the organizer hands them out)
      flow("organizer_publish", { mode: "links", result: "server", guest_count: res.claims.length });
      setPublishRequest(null);
      play("success");
      haptic([18, 40, 28]);
    },
    );
  }

  // Only an unchanged, explicitly authorized draft can publish on return.
  useEffect(() => {
    if (publishRequest !== "auto" || !accountMatches || acct !== "in" || publish !== "claim" || !canPublishGuests || savingOff) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPublishRequest("manual");
    void publishClaims();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishRequest, accountMatches, acct, publish, canPublishGuests, savingOff]);

  const stepNav = (
    <nav aria-label="Steps" className={s.steps}>
      <ol>
        {STEPS.map((label, i) => {
          const locked = (i === 2 && participants.length === 0) || (i === 3 && n === 0);
          return (
            <li key={label} data-state={i < step ? "done" : i === step ? "now" : "next"}>
              <button type="button" className={s.stepBtn} aria-current={step === i ? "step" : undefined} disabled={locked} onClick={() => i !== step && go(i)}>
                <span className={s.stepNo}>{i < step ? <Tick /> : i + 1}</span>
                <span className={s.stepLabel}>{label}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );

  return (
    <PageShell title="Organizer">
      <header className={s.intro}>
        <h1 className={s.title}>
          <span className={s.line}>Upload your guest list.</span> <span className={s.line}>Every guest gets their own stub.</span>
        </h1>
        <p className={ui.lede}>Design one stub, drop in the guest list, then print every guest&apos;s or share a link they claim from.</p>
      </header>

      {stepNav}

      <div className={s.layout} data-step={step}>
        <section className={s.panel} aria-labelledby="step-h">
          <h2 id="step-h" className={s.stepTitle}>
            <span className={s.stepTitleNo}>{step + 1}</span>
            {STEPS[step]}
          </h2>
          {draftWarning ? <p className={ui.err} role="alert">{draftWarning}</p> : null}

          {step === 0 ? (
            <div className={s.body}>
              {draftRef !== null && !list ? (
                <div className={s.group}>
                  <p className={ui.muted}>A guest list was saved in this browser. Restore it to review the design and guests before publishing.</p>
                  <PaperButton type="button" onClick={() => {
                    const draft = takeRecoverableDraft(draftRef);
                    setDraftRef(null);
                    if (draft) restoreDraft(draft, false);
                  }}>
                    Restore guest list
                  </PaperButton>
                </div>
              ) : null}
              <Field id="org-name" label="Organizer name" value={design.organizer} maxLength={40} onChange={(e) => patch({ organizer: e.target.value })} placeholder="Your organization" />
              <Field id="org-title" label="Event title" value={design.title} maxLength={48} onChange={(e) => patch({ title: e.target.value })} />

              <div className={s.group}>
                <span className="desk-label" id="ed-l">
                  Style
                </span>
                <Tags label="Style">
                  {EDITIONS.map((ed) => (
                    <Tag
                      key={ed}
                      pressed={design.edition === ed}
                      onClick={() => {
                        if (design.edition !== ed) flow("organizer_design", { change: "edition", edition: ed });
                        const second = design.allowed[1] === ed ? design.allowed[0] : design.allowed[1];
                        patch({ edition: ed, allowed: [ed, second === ed ? (ed === "minimal" ? "classic" : "minimal") : second] });
                      }}
                    >
                      {EDITION_LABEL[ed]}
                    </Tag>
                  ))}
                </Tags>
              </div>

              <div className={s.group}>
                <span className="desk-label">Guests can also pick</span>
                <Tags label="Second style guests can pick">
                  {EDITIONS.filter((e) => e !== design.edition).map((ed) => (
                    <Tag
                      key={ed}
                      pressed={design.allowed[1] === ed}
                      onClick={() => {
                        if (design.allowed[1] !== ed) flow("organizer_design", { change: "allowed", edition: ed });
                        patch({ allowed: [design.edition, ed] });
                      }}
                    >
                      {EDITION_LABEL[ed]}
                    </Tag>
                  ))}
                </Tags>
              </div>

              <Rule kind="perf" />

              <div className={s.locks}>
                <LockSwitch
                  locked={design.locks.logo}
                  onChange={(v) => {
                    flow("organizer_design", { change: "lock_logo", value: v });
                    patch({ locks: { ...design.locks, logo: v } });
                  }} hint={design.locks.logo ? "Guests can't change it" : "Guests can change it"}>
                  Lock the logo
                </LockSwitch>
                <LockSwitch
                  locked={design.locks.title}
                  onChange={(v) => {
                    flow("organizer_design", { change: "lock_title", value: v });
                    patch({ locks: { ...design.locks, title: v } });
                  }} hint={design.locks.title ? "Guests can't change it" : "Guests can change it"}>
                  Lock the title
                </LockSwitch>
              </div>

              <Rule kind="perf" />

              <div className={s.group}>
                <span className="desk-label">Typography defaults & locks</span>
                <TypographyPanel
                  stub={preview}
                  hideProof
                  onChange={(next) => patch({ typography: next.personal.typography })}
                  onToggleLock={(field: TypographyField, locked: boolean) => {
                    const current = new Set(design.locks.typographyFields ?? design.typography?.lockedFields ?? []);
                    if (locked) current.add(field);
                    else current.delete(field);
                    const lockedFields = [...current];
                    patch({
                      locks: { ...design.locks, typographyFields: lockedFields },
                      typography: design.typography
                        ? { ...design.typography, lockedFields }
                        : { catalogVersion: "2026-10-12.1", fields: {}, lockedFields },
                    });
                  }}
                />
              </div>

              <Rule kind="perf" />

              <div className={s.group}>
                <span className="desk-label">Logo, artwork & background assets</span>
                <OwnAssetPanel
                  stub={preview}
                  scope="organizer_event"
                  onChange={(next) => patch({ ownAssets: next.ownAssets, assetOverlay: next.personal.assetOverlay })}
                />
              </div>
            </div>
          ) : null}

          {step === 1 ? (
            <div className={s.body}>
              <div
                className={s.tray}
                data-over={over ? "" : undefined}
                data-filled={list ? "" : undefined}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(true);
                }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(false);
                  void onFile(e.dataTransfer.files?.[0]);
                }}
              >
                <div className={s.trayBack} aria-hidden>
                  <span className={s.trayPaper}>
                    <span className={s.trayLines} />
                    <span className={s.trayTag}>CSV</span>
                  </span>
                </div>
                <div className={s.trayLip}>
                  {list ? (
                    <p className={s.trayName} data-announce>
                      <Stamped key={fileName}>Loaded</Stamped>
                      <span>
                        {fileName} · <span className={ui.num}>{n}</span> {n === 1 ? "guest" : "guests"}
                      </span>
                    </p>
                  ) : (
                    <p className={s.trayHint}>{over ? "Let go to drop it in the tray." : "Drop your guest list here."}</p>
                  )}
                </div>
              </div>
              <div className={s.trayActions}>
                <label className={`${d.paper} ${s.filePick}`}>
                  Choose a CSV file
                  <input id={fileId} type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.currentTarget.files?.[0])} />
                </label>
                <TearLink type="button" onClick={() => loadText(SAMPLE_CSV, "sample-guests.csv", "sample")}>
                  Use a sample list
                </TearLink>
                <TearLink type="button" onClick={() => loadText(SAMPLE_BULK_CSV, "sample-bulk-guests.csv", "sample")}>
                  Sample with addresses
                </TearLink>
              </div>
              <p className={ui.status}>A header row, then one guest per line. We read it on this device; nothing is uploaded.</p>
              {fileError ? (
                <p className={ui.err} data-announce>
                  {fileError}
                </p>
              ) : null}

              {list ? (
                <>
                  <Rule kind="perf" />
                  <div className={s.match}>
                    <p className={ui.muted}>Match your columns to the stub. The dark tag is the one in use.</p>
                    <ColumnTags label="Name" headers={list.headers} value={map.name} onChange={(v) => remap({ ...map, name: v })} />
                    <ColumnTags label="Seat" headers={list.headers} value={map.seat} onChange={(v) => remap({ ...map, seat: v })} optional />
                    <ColumnTags label="Extra" headers={list.headers} value={map.extra} onChange={(v) => remap({ ...map, extra: v })} optional />
                  </div>
                  <div>
                    <p className="desk-label">First guests</p>
                    <ul className={s.firstGuests}>
                      {guests.slice(0, 3).map((g, i) => (
                        <li key={i}>
                          <span className={s.gName}>{g.name}</span>
                          <span className={s.gMeta}>{[g.seat, g.extra].filter(Boolean).join(" · ") || "No seat"}</span>
                        </li>
                      ))}
                    </ul>
                    {n > 3 ? <p className={ui.status}>And {n - 3} more.</p> : null}
                  </div>
                </>
              ) : null}
            </div>
          ) : null}

          {step === 2 && participants.length > 0 ? (
            <div className={s.body}>
              <p className={ui.muted}>Every guest&apos;s stub, laid out. Tap one to look closer before you publish.</p>
              {!batchTypography.ok ? (
                <div className={ui.err} role="status" data-announce>
                  <p>
                    Typography check found {batchTypography.findings.length} issue(s) across personalized stubs:
                  </p>
                  <ul>
                    {batchTypography.findings.slice(0, 8).map((f, idx) => (
                      <li key={`${f.rowIndex}-${f.field}-${idx}`}>
                        {batchRowLabel(guests, f)} · {FIELD_LABELS[f.field]}: {f.message} {f.suggestion}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className={ui.status} role="status">
                  Typography check passed across all {n} guest stubs.
                </p>
              )}
              {!batchAssetCheck.ok ? (
                <div className={ui.err} role="status" data-announce>
                  <p>Uploaded asset check blocked {batchAssetCheck.blocked.length} stub reference(s):</p>
                  <ul>
                    {batchAssetCheck.blocked.slice(0, 6).map((b, idx) => (
                      <li key={`${b.rowIndex}-${b.assetId}-${idx}`}>
                        {batchRowLabel(guests, b)}: {b.message} {b.suggestion}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : batchAssetCheck.warnings.length > 0 ? (
                <p className={ui.status} role="status">
                  {batchAssetCheck.warnings[0].message} {batchAssetCheck.warnings[0].suggestion}
                </p>
              ) : null}
              <div className={s.contact} role="group" aria-label="Contact sheet of every guest's stub">
                <p className={`desk-label ${s.contactHead}`}>
                  <span>Contact sheet</span>
                  <span className={ui.num}>
                    {n} {n === 1 ? "stub" : "stubs"}
                  </span>
                </p>
                <ul className={s.grid}>
                  {guestStubs.slice(0, shown).map((st, i) => (
                    <li key={st.id} style={{ ["--i" as string]: Math.min(i, 12) }}>
                      <button type="button" className={s.cell} aria-pressed={i === inspect} onClick={() => {
                          // which position on the sheet, never whose stub
                          if (i !== inspect) flow("organizer_contact_select", { action: "inspect", rank: i + 1, shown_count: Math.min(shown, n), row_count: n });
                          setPage(i);
                          setSelectedRowId(guests[i].rowId);
                          play("select", { emphasis: "subtle" });
                        }}>
                        <StubView stub={st} size="sm" />
                        <span className={s.gName}>{guests[i].name}</span>
                        {guests[i].seat ? <span className={s.gMeta}>Seat {guests[i].seat}</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
                {shown < n ? (
                  <PaperButton
                    type="button"
                    onClick={() => {
                      flow("organizer_contact_select", { action: "show_more", shown_count: Math.min(shown + PAGE * 2, n), row_count: n });
                      setShown((v) => v + PAGE * 2);
                    }}
                  >
                    Show {Math.min(PAGE * 2, n - shown)} more
                  </PaperButton>
                ) : null}
              </div>

              {participants.length > 0 ? (
                <div className={s.rosterBox}>
                  <Rule kind="perf" />
                  <p className="desk-label">Roster quantities &amp; delivery rows</p>
                  <p className={ui.status}>Distinct rows stay separate even when guests share names or addresses. Invalid rows can be fixed or explicitly excluded.</p>
                  <ul className={s.rosterList}>
                    {participants.map((p, index) => {
                      const rowErrors = bulkQuote.rowErrors.filter((er) => er.rowId === p.rowId);
                      const nameError = rowErrors.find((er) => er.fields.includes("name"));
                      const quantityError = rowErrors.find((er) => er.fields.includes("quantity"));
                      const addressError = rowErrors.find((er) => er.fields.some((field) => field !== "name" && field !== "quantity"));
                      return (
                        <li key={p.rowId} className={s.rosterRow} data-excluded={!p.included ? "" : undefined}>
                          <div className={s.rosterRowHead}>
                            <span className={ui.status}>Row {index + 1}</span>
                            <div>
                              <input
                                id={`roster-name-${p.rowId}`}
                                aria-label={`Participant name for ${p.rowId}`}
                                aria-invalid={!!nameError}
                                aria-describedby={nameError ? `roster-name-error-${p.rowId}` : undefined}
                                className={s.inlineInput}
                                value={p.name}
                                onChange={(e) => updateParticipant(p.rowId, { name: e.target.value })}
                                placeholder="Guest name"
                              />
                              {nameError ? <p className={ui.err} id={`roster-name-error-${p.rowId}`}>{nameError.message}</p> : null}
                            </div>
                            <input
                              aria-label={`Seat for ${p.rowId}`}
                              className={s.inlineInput}
                              value={p.seat ?? ""}
                              onChange={(e) => updateParticipant(p.rowId, { seat: e.target.value })}
                              placeholder="Seat"
                            />
                            <label className={s.qtyWrap}>
                              <span className={ui.status}>Qty</span>
                              <input
                                type="number"
                                min={1}
                                max={50}
                                step="any"
                                aria-label={`Quantity for ${p.name || p.rowId}`}
                                aria-invalid={!!quantityError}
                                aria-describedby={quantityError ? `roster-quantity-error-${p.rowId}` : undefined}
                                className={s.qtyInput}
                                value={quantityDrafts[p.rowId] ?? p.quantity}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setQuantityDrafts((drafts) => ({ ...drafts, [p.rowId]: raw }));
                                  updateParticipant(p.rowId, { quantity: raw === "" ? 0 : Number(raw) });
                                }}
                              />
                              {quantityError ? <p className={ui.err} id={`roster-quantity-error-${p.rowId}`}>{quantityError.message}</p> : null}
                            </label>
                            <PaperButton type="button" onClick={() => updateParticipant(p.rowId, { included: !p.included })}>
                              {p.included ? "Exclude" : "Include"}
                            </PaperButton>
                          </div>
                          {p.included ? (
                            <div className={s.addrMiniGrid}>
                              <input
                                aria-label={`Street for ${p.name || p.rowId}`}
                                className={s.inlineInput}
                                value={p.address.line1}
                                onChange={(e) => updateParticipantAddress(p.rowId, { line1: e.target.value })}
                                placeholder="Street address"
                              />
                              <input
                                aria-label={`City for ${p.name || p.rowId}`}
                                className={s.inlineInput}
                                value={p.address.city}
                                onChange={(e) => updateParticipantAddress(p.rowId, { city: e.target.value })}
                                placeholder="City"
                              />
                              <input
                                aria-label={`Region for ${p.name || p.rowId}`}
                                className={s.inlineInput}
                                value={p.address.region}
                                onChange={(e) => updateParticipantAddress(p.rowId, { region: e.target.value })}
                                placeholder="State / Region"
                              />
                              <input
                                aria-label={`Postal code for ${p.name || p.rowId}`}
                                className={s.inlineInput}
                                value={p.address.postalCode}
                                onChange={(e) => updateParticipantAddress(p.rowId, { postalCode: e.target.value })}
                                placeholder="Postal"
                              />
                              <input
                                aria-label={`Country for ${p.name || p.rowId}`}
                                className={s.inlineInput}
                                value={p.address.country}
                                onChange={(e) => updateParticipantAddress(p.rowId, { country: e.target.value })}
                                placeholder="Country (US, CA, GB...)"
                              />
                            </div>
                          ) : (
                            <p className={ui.status}>Excluded from this batch.</p>
                          )}
                          {addressError && deliveryMode === "participant" ? (
                            <p className={ui.err}>{addressError.message}</p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {step === 3 ? (
            <div className={s.body}>
              <SandboxStrip>{SANDBOX_LABEL}</SandboxStrip>
              <PunchTabs
                label="How to publish"
                options={[
                  { value: "print" as const, label: `${verb} all ${effectiveQty}`, sub: `${formatMoney(each.itemMinor + each.finishMinor)} each` },
                  { value: "claim" as const, label: "Claim link", sub: "Free" },
                ]}
                value={publish}
                onChange={(mode) => {
                  if (mode === "print") cancelPendingPublish();
                  setPublish(mode);
                }}
              />

              {publish === "print" ? (
                <div className={s.publish}>
                  <p className={ui.muted}>
                    {physical ? "We print every guest's stub with their name and seat, one after another." : "Every guest gets their stub on screen and as a wallet pass, with their name and seat."}
                  </p>

                  <div className={s.group}>
                    <span className="desk-label">Material</span>
                    <PunchTabs
                      label="Material"
                      options={MATERIAL_OPTIONS}
                      value={material}
                      onChange={(m: Material) => {
                        if (m !== material) invalidateClaims();
                        setMaterial(m);
                        invalidateOrder();
                      }}
                    />
                  </div>
                  <div className={s.group}>
                    <span className="desk-label">Finish</span>
                    <FinishSwatches
                      value={finish}
                      prices={finishPrices(material)}
                      marks={finishMarks(material, size)}
                      onChange={(f) => {
                        if (f !== finish) invalidateClaims();
                        setFinish(f);
                        invalidateOrder();
                      }}
                    />
                    <VariantNote material={material} finish={finish} size={size} withSize={false} />
                  </div>
                  {sizes.length > 1 ? (
                    <div className={s.group}>
                      <span className="desk-label">Size</span>
                      <PunchTabs label="Size" options={sizes.map(sizeOption)} value={size} onChange={(v) => (setSizePick(v), invalidateOrder())} />
                    </div>
                  ) : null}
                  <p className={ui.status}>{SIZE_COPY[size].caption}</p>

                  {physical ? (
                    <div className={s.group}>
                      <span className="desk-label">Delivery mode</span>
                      <PunchTabs
                        label="Delivery mode"
                        options={[
                          { value: "shared" as const, label: "One shared address", sub: "1 destination" },
                          { value: "participant" as const, label: "Each participant", sub: `${bulkQuote.includedCount} rows` },
                        ]}
                        value={deliveryMode}
                        onChange={(mode) => {
                          setDeliveryMode(mode);
                          invalidateOrder();
                        }}
                      />
                      {deliveryMode === "shared" ? (
                        <div className={s.addrCard}>
                          <p className={ui.status}>
                            Sandbox shared destination <SourceMark p="simulated" /> — edit or clear to test validation.
                          </p>
                          <div className={s.addrMiniGrid}>
                            <input
                              aria-label="Shared recipient"
                              className={s.inlineInput}
                              value={sharedAddress.recipient ?? ""}
                              onChange={(e) => (setSharedAddress((a) => ({ ...a, recipient: e.target.value })), invalidateOrder())}
                              placeholder="Recipient / Attn"
                            />
                            <input
                              aria-label="Shared street"
                              className={s.inlineInput}
                              value={sharedAddress.line1}
                              onChange={(e) => (setSharedAddress((a) => ({ ...a, line1: e.target.value })), invalidateOrder())}
                              placeholder="Street address"
                            />
                            <input
                              aria-label="Shared city"
                              className={s.inlineInput}
                              value={sharedAddress.city}
                              onChange={(e) => (setSharedAddress((a) => ({ ...a, city: e.target.value })), invalidateOrder())}
                              placeholder="City"
                            />
                            <input
                              aria-label="Shared region"
                              className={s.inlineInput}
                              value={sharedAddress.region}
                              onChange={(e) => (setSharedAddress((a) => ({ ...a, region: e.target.value })), invalidateOrder())}
                              placeholder="State / Region"
                            />
                            <input
                              aria-label="Shared postal code"
                              className={s.inlineInput}
                              value={sharedAddress.postalCode}
                              onChange={(e) => (setSharedAddress((a) => ({ ...a, postalCode: e.target.value })), invalidateOrder())}
                              placeholder="Postal code"
                            />
                            <input
                              aria-label="Shared country"
                              className={s.inlineInput}
                              value={sharedAddress.country}
                              onChange={(e) => (setSharedAddress((a) => ({ ...a, country: e.target.value })), invalidateOrder())}
                              placeholder="Country (US, CA, GB...)"
                            />
                          </div>
                          {bulkQuote.sharedAddressError && !bulkQuote.sharedAddressError.ok ? (
                            <p className={ui.err} data-announce>
                              {bulkQuote.sharedAddressError.message}
                            </p>
                          ) : null}
                        </div>
                      ) : rowErrorGroups.length > 0 ? (
                        <div className={s.addrCard} data-announce>
                          <p className={ui.err}>
                            {rowErrorGroups.length} {rowErrorGroups.length === 1 ? "row needs" : "rows need"} corrections or exclusion before placing this order.
                          </p>
                          <ul className={s.errorRows}>
                            {rowErrorGroups.map((errors) => (
                              <li key={errors[0].rowId} className={s.errorRowItem}>
                                <span>
                                  <strong>{errors[0].name || "(missing name)"}</strong>: {errors.map((error) => error.message).join(" ")}
                                </span>
                                <div className={s.rowFixes}>
                                  <TearLink type="button" onClick={() => go(2)}>
                                    Edit row
                                  </TearLink>
                                  <TearLink type="button" onClick={() => updateParticipant(errors[0].rowId, { included: false })}>
                                    Exclude
                                  </TearLink>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : (
                        <p className={ui.status}>
                          All {bulkQuote.includedCount} included participants have valid {deliveryMode === "participant" ? "per-recipient" : "shared"} destinations.
                        </p>
                      )}
                      {bulkQuote.batchError ? (
                        <p className={ui.err} data-announce>
                          {bulkQuote.batchError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <Rule kind="perf" />
                  <dl className={s.receipt}>
                    <div className={s.runLine}>
                      <dt>
                        {effectiveQty} × {materialLabel}, per stub
                      </dt>
                      <dd>{formatMoney(bulkQuote.shipments.length ? bulkQuote.productionMinor : run.itemMinor)}</dd>
                    </div>
                    {!bulkQuote.shipments.length ? (
                      <div className={s.runLine}>
                        <dt>{finish === "holo" && physical ? HOLO_WORDS : `${effectiveQty} × ${finishLabel} finish`}</dt>
                        <dd>{finish === "holo" && physical ? "Not printed" : run.finishMinor ? formatMoney(run.finishMinor) : "Included"}</dd>
                      </div>
                    ) : null}
                    {physical ? (
                      <div className={s.runLine}>
                        <dt>
                          Mock shipping ({bulkQuote.shipments.length} {bulkQuote.shipments.length === 1 ? "shipment" : "shipments"})
                        </dt>
                        <dd>
                          {formatMoney(bulkQuote.shipments.length ? bulkQuote.shippingMinor : run.shippingMinor)}
                          <SourceMark p="estimated" />
                        </dd>
                      </div>
                    ) : null}
                    <div className={s.runLine}>
                      <dt>Taxes &amp; duties</dt>
                      <dd>{bulkQuote.taxesNote}</dd>
                    </div>
                    <div className={`${s.runLine} ${s.runTotal}`}>
                      <dt>
                        Total for {effectiveQty} {effectiveQty === 1 ? "stub" : "stubs"}
                      </dt>
                      <dd>{formatMoney(total)}</dd>
                    </div>
                  </dl>
                  {bulkQuote.shipments.length > 0 ? (
                    <div className={s.shipmentList}>
                      <p className="desk-label">Shipment breakdown (mock)</p>
                      <ul>
                        {bulkQuote.shipments.map((sh) => (
                          <li key={sh.shipmentId} className={s.shipmentRow}>
                            <div>
                              <strong>{sh.recipientLabel}</strong> · {sh.ticketCount} {sh.ticketCount === 1 ? "stub" : "stubs"}
                              {sh.parcelCount > 1 ? ` · ${sh.parcelCount} parcels (${sh.parcelBreakdown.join(" + ")})` : ""}
                              <div className={ui.status}>
                                {sh.destination.city}
                                {sh.destination.region ? `, ${sh.destination.region}` : ""} · {sh.destination.country} · {sh.estimateLabel}
                              </div>
                            </div>
                            <span className={ui.num}>{formatMoney(sh.totalMinor)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <p className={ui.status}>Prices are sandbox fixtures, not printer quotes · capability map {CAPABILITY_VERSION}.</p>
                  {gate.ok ? null : (
                    <p className={ui.err} data-announce>
                      {gate.message}
                    </p>
                  )}
                  <div className={s.addrCard} role="region" aria-label="Adhesive ticket stickers status and estimator">
                    <p className="desk-label">
                      Adhesive ticket stickers · {stickerAvailability.status}{" "}
                      <SourceMark p={stickerAvailability.enabled ? "sandbox" : "blocked"} />
                    </p>
                    <PunchTabs
                      label="Sticker format"
                      options={STICKER_FORMAT_OPTIONS}
                      value={stickerFormat}
                      onChange={setStickerFormat}
                    />
                    <p className={stickerAvailability.enabled ? ui.status : ui.err}>
                      {stickerAvailability.enabled ? stickerAvailability.disclosure : stickerAvailability.message}
                    </p>
                    <p className={ui.status}>
                      {stickerEstimate.summary}. {stickerEstimate.note}
                    </p>
                    <p className={ui.status}>{stickerComparison.message}</p>
                    <p className={ui.status}>{STICKER_PRODUCT_DISCLOSURE}</p>
                    {finish === "holo" ? (
                      <p className={ui.status}>Screen-only finish &quot;holo&quot; is not printable on adhesive stickers.</p>
                    ) : null}
                  </div>
                  <MarkLegend marks={legendMarks} />
                  {ordered ? (
                    <div className={s.done} data-announce>
                      <Stamped>{heldOrder?.code ? "Saved here" : "Ordered"}</Stamped>
                      <p className={ui.muted}>
                        Sandbox order <span className={ui.num}>{ordered}</span>
                        <SourceMark p="sandbox" />. No real charge, and nothing went to a printer.
                      </p>
                      {heldOrder?.order.bulk ? (
                        <div className={s.shipmentList}>
                          <p className="desk-label">
                            Batch shipments ({heldOrder.order.bulk.shipments.length}) · {heldOrder.order.bulk.deliveryMode}
                          </p>
                          <ul>
                            {heldOrder.order.bulk.shipments.map((sh) => (
                              <li key={sh.shipmentId} className={s.shipmentRow}>
                                <div>
                                  <strong>{sh.recipientLabel}</strong> · {sh.ticketCount} {sh.ticketCount === 1 ? "stub" : "stubs"} ·{" "}
                                  <span className={ui.num}>{sh.status}</span>
                                  {sh.mockTrackingCode ? ` · ${sh.mockTrackingCode}` : ""}
                                  {sh.lastError ? <div className={ui.err}>{sh.lastError}</div> : null}
                                </div>
                                {sh.status === "failed" ? (
                                  <PaperButton
                                    type="button"
                                    disabled={recoveringShipment === sh.shipmentId}
                                    onClick={() => void retryShipment(sh.shipmentId)}
                                  >
                                    {recoveringShipment === sh.shipmentId ? "Retrying…" : "Retry shipment"}
                                  </PaperButton>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                          {recoveryError ? <p className={ui.err}>{recoveryError}</p> : null}
                        </div>
                      ) : null}
                      {heldOrder?.code ? (
                        <>
                          <p className={ui.muted}>This order is saved on this device only. The server didn&apos;t take it.</p>
                          <FeedbackNote code={heldOrder.code} onRetry={retryOrder} />
                        </>
                      ) : null}
                      <TearLink type="button" onClick={() => setRunning(true)}>
                        Watch the run again
                      </TearLink>
                    </div>
                  ) : (
                    <>
                      <ProgressNote state={orderProgress.state} labels={{ sending: "Placing the sandbox order" }} />
                      <Stamp block price={formatMoney(total)} onClick={startRun} disabled={!canPlaceBulk}>
                        {orderProgress.busy ? "Placing" : `${verb} all ${effectiveQty}`}
                      </Stamp>
                    </>
                  )}
                </div>
              ) : (
                <div className={s.publish}>
                  <p className={ui.muted}>Each guest gets their own link. It signs them in with their email and puts their named stub on their wall. Links last 30 days.</p>
                  {publication && publication !== "local" ? (
                    <div className={s.done}>
                      <Stamped say>Published</Stamped>
                      <GuestLinks claims={publication.claims} />
                    </div>
                  ) : publication === "local" ? (
                    <div className={s.done}>
                      <Stamped say>Published</Stamped>
                      <CopyField path={claimPath} label="Guest claim link" context="organizer" content="claim_link" />
                      <PaperLink href={claimPath}>Preview the guest page</PaperLink>
                    </div>
                  ) : (
                    <>
                      {claimError ? <p className={ui.err}>{claimError}</p> : null}
                      {verificationNeeded ? <div role="alert"><p>Your guest links were created, but we couldn&apos;t verify your account. Keep this tab open and retry the account check to see them.</p><TearLink type="button" onClick={() => void retryVerification()}>Retry account check</TearLink></div> : null}
                      <Stamp block disabled={verificationNeeded || publishProgress.busy || !canPublishGuests || savingOff} onClick={() => void publishClaims()}>
                        {publishProgress.busy ? "Publishing" : savingOff ? "Saving is off on this preview" : acct === "in" && accountMatches ? `Publish ${n} guest ${n === 1 ? "link" : "links"}` : "Sign in to publish"}
                      </Stamp>
                      <ProgressNote
                        state={publishProgress.state}
                        labels={{ sending: "Publishing your guest links" }}
                        onRetry={() => void publishClaims()}
                        onSignIn={signInToPublish}
                      />
                      <TearLink type="button" onClick={shareLocalLink}>
                        Share one link without guest names
                      </TearLink>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : null}

          <div className={s.nav}>
            {step > 0 ? (
              <TearLink type="button" onClick={() => go(step - 1)}>
                Back
              </TearLink>
            ) : (
              <TearAnchor href="/">Leave the organizer</TearAnchor>
            )}
            {step < 3 ? (
              <Stamp disabled={!canNext} onClick={() => go(step + 1)}>
                {step === 0 ? "Add your guest list" : step === 1 ? "Check the stubs" : "Publish"}
              </Stamp>
            ) : null}
          </div>
        </section>

        <aside className={s.previewCol} aria-label="Stub preview">
          {mounted && (!list || n > 0) ? (
            <OnDesk>
              <StubView stub={preview} size="lg" tilt />
            </OnDesk>
          ) : null}
          <p className={s.caption}>{list && n === 0 ? "No participants included. Include a row to preview its stub." : previewCaption}</p>
          <ul className={s.lockList}>
            <li>
              <Padlock locked={design.locks.logo} />
              Logo {design.locks.logo ? "locked" : "open"}
            </li>
            <li>
              <Padlock locked={design.locks.title} />
              Title {design.locks.title ? "locked" : "open"}
            </li>
          </ul>
          <p className={s.styles}>
            Styles: {design.allowed.map((e) => EDITION_LABEL[e]).join(" or ")}
          </p>
        </aside>
      </div>

      {running && playback ? (
        <PrintRun
          stubs={playback.stubs}
          names={playback.names}
          orderId={playback.orderId}
          problem={playback.problem}
          onClose={() => setRunning(false)}
          onClaim={() => {
            setRunning(false);
            setPublish("claim");
          }}
        />
      ) : null}
    </PageShell>
  );
}

function Tick() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3.5 8.5 3 3 6-7" />
    </svg>
  );
}
