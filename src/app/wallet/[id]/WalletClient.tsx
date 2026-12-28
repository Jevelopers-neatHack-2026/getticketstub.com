"use client";
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import {
  api,
  ApiError,
  type GoogleWalletSaveReply,
  type WalletOverviewReply,
  type WalletPassSummary,
} from "@/customer/account/api";
import { MarkLegend, PaperButton, PunchTabs, SourceMark, Stamp, Stamped } from "@/customer/desk/Desk";
import { messageFor } from "@/customer/feedback-messages/messages";
import { flow } from "@/customer/flows/events";
import { absoluteUrl, formatDate, memoryPath } from "@/customer/pages/share";
import { EmptyState, PageShell, PaperLink, QrPlaceholder, StampLink, ui } from "@/customer/pages/ui";
import { useMounted } from "@/customer/pages/useMounted";
import { haptic } from "@/customer/studio/feedback";
import { getStub } from "@/customer/studio/store";
import { currentVersion, type Stub } from "@/customer/studio/types";
import { handoffReducer, initialHandoff, visibleHandoff } from "./handoff-state";
import { initialRevocations, revocationReducer, visibleRevocation } from "./revocation-state";
import { createOverviewReader } from "./overview-reader";
import s from "./wallet.module.css";

type Provider = "apple" | "google";

type OutcomeState =
  | { kind: "simulated"; provider: Provider; reason: "unconfigured" | "demo_restricted" | "signed_out" }
  | { kind: "apple_ready"; action: string; filename: string }
  | { kind: "google_ready"; reply: GoogleWalletSaveReply; userChoice: "pending" | "saved" | "cancelled" }
  | { kind: "error"; code: string; message: string; needsApproval?: boolean; needsSignIn?: boolean }
  | null;

const PROVIDERS = [
  { value: "apple" as const, label: "Apple Wallet" },
  { value: "google" as const, label: "Google Wallet" },
];

const KEEPSAKE_NOTICE = "Commemorative keepsake — not valid for admission.";

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function WalletClient({ id }: { id: string }) {
  const mounted = useMounted();
  const [stub, setStub] = useState<Stub | null | undefined>(undefined);
  const [provider, setProvider] = useState<Provider>("apple");
  const [includeMemoryQr, setIncludeMemoryQr] = useState(false);
  const [overviewRecord, setOverviewRecord] = useState<{ stubId: string; value: WalletOverviewReply | null } | null>(null);
  const overview = overviewRecord?.stubId === id ? overviewRecord.value : null;
  const [loadedId, setLoadedId] = useState(id);
  const [outcome, setOutcome] = useState<OutcomeState>(null);
  const [busy, setBusy] = useState(false);
  const [revocations, dispatchRevocation] = useReducer(revocationReducer, initialRevocations);
  const { pending: revoking, note: revokeNote } = visibleRevocation(revocations, { stubId: id, provider });
  const [handoffState, dispatchHandoff] = useReducer(handoffReducer, initialHandoff);
  const handoffRequest = useRef(0);
  const [overviewReader] = useState(() => createOverviewReader(api.walletOverview, (stubId, value) => {
    setOverviewRecord({ stubId, value });
  }));

  useLayoutEffect(() => {
    overviewReader.select(id);
    return () => overviewReader.select(null);
  }, [id, overviewReader]);

  if (mounted && (stub === undefined || loadedId !== id)) {
    setLoadedId(id);
    setStub(getStub(id) ?? null);
  }

  const refreshOverview = useCallback((stubId: string) => overviewReader.read(stubId), [overviewReader]);

  useEffect(() => {
    if (!mounted || !stub || stub.id !== id) return;
    void refreshOverview(stub.id);
    return () => overviewReader.invalidate();
  }, [mounted, stub, id, refreshOverview, overviewReader]);

  const invalidateHandoff = useCallback(() => {
    dispatchHandoff({ type: "invalidate", request: ++handoffRequest.current });
  }, []);

  const mintHandoff = useCallback(async (stubId: string, selected: Provider) => {
    const request = ++handoffRequest.current;
    dispatchHandoff({ type: "start", selection: { stubId, provider: selected }, request });
    try {
      const reply = await api.createWalletHandoff(stubId, selected);
      dispatchHandoff({ type: "success", request, reply });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "unknown";
      dispatchHandoff({ type: "failure", request, error: messageFor(code).message });
    }
  }, []);

  const selectedPassRevoked = overview?.passes.some((p) => p.provider === provider && p.status === "revoked") ?? false;
  const eligible = Boolean(mounted && stub && stub.id === id && overview?.signedIn && !selectedPassRevoked && !revoking);
  const { reply: handoff, error: handoffError, pending: handoffBusy } = visibleHandoff(
    handoffState, { stubId: id, provider }, eligible,
  );

  useEffect(() => {
    if (!eligible || !stub) return;
    void mintHandoff(stub.id, provider);
    return () => invalidateHandoff();
  }, [eligible, stub, provider, mintHandoff, invalidateHandoff]);

  if (!mounted || stub === undefined) return <PageShell back={{ href: "/wall", label: "Wall" }}>{null}</PageShell>;
  if (stub === null) {
    return (
      <PageShell back={{ href: "/wall", label: "Wall" }}>
        <EmptyState kind="stub" title="This stub isn't on this device." body="A wallet pass is made from a stub you own here. Open your wall and pick the one to keep in your pocket.">
          <StampLink href="/wall">Open your wall</StampLink>
        </EmptyState>
      </PageShell>
    );
  }

  const e = stub.event;
  const art = currentVersion(stub)?.art;
  const memUrl = absoluteUrl(memoryPath(stub));
  const place = [e.venue, e.city].filter(Boolean).join(", ");
  const providerLabel = PROVIDERS.find((p) => p.value === provider)?.label ?? "Wallet";
  const providerStatus = overview?.capabilities[provider];
  const providerCap = providerStatus?.capability ?? "unconfigured";
  const activePass: WalletPassSummary | undefined = overview?.passes.find((p) => p.provider === provider);
  const canAttemptLive = providerCap === "live" || providerCap === "demo";

  const handleAdd = async () => {
    haptic([20]);
    dispatchRevocation({ type: "clear", selection: { stubId: stub.id, provider } });

    if (!canAttemptLive) {
      flow("wallet_select", { provider, capability: "simulated" });
      const reason = providerCap === "demo_restricted" ? "demo_restricted" : "unconfigured";
      setOutcome({ kind: "simulated", provider, reason });
      return;
    }

    if (!overview?.signedIn) {
      setOutcome({
        kind: "error",
        code: "unauthorized",
        message: messageFor("unauthorized").message,
        needsSignIn: true,
      });
      return;
    }

    if (!overview.approved) {
      setOutcome({
        kind: "error",
        code: "approval_required",
        message: messageFor("approval_required").message,
        needsApproval: true,
      });
      return;
    }

    setBusy(true);
    try {
      if (provider === "apple") {
        const { blob, filename, action } = await api.downloadApplePkpass(stub.id, includeMemoryQr);
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        setOutcome({ kind: "apple_ready", action, filename });
      } else {
        const reply = await api.issueGoogleWallet(stub.id, includeMemoryQr);
        window.open(reply.saveUrl, "_blank", "noopener,noreferrer");
        setOutcome({ kind: "google_ready", reply, userChoice: "pending" });
      }
      await refreshOverview(stub.id);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "unknown";
      setOutcome({
        kind: "error",
        code,
        message: messageFor(code).message,
        needsApproval: code === "approval_required" || code === "approval_invalid",
        needsSignIn: code === "unauthorized",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async () => {
    const selection = { stubId: stub.id, provider };
    invalidateHandoff();
    dispatchRevocation({ type: "start", selection });
    let note: string;
    try {
      await api.revokeWalletPass(selection.stubId, selection.provider);
      note = "Server pass record marked revoked. Copies already saved in Wallet stay on your device until you remove them there.";
      await refreshOverview(selection.stubId);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "unknown";
      note = messageFor(code).message;
    }
    dispatchRevocation({ type: "finish", selection, note });
  };

  return (
    <PageShell back={{ href: memoryPath(stub), label: "Back to your stub" }}>
      <div className={s.layout}>
        <section className={s.main} aria-labelledby="w-h">
          <header className={s.head}>
            <p className="desk-label">{e.title}</p>
            <h1 id="w-h" className={s.title}>
              Keep it in your pocket.
            </h1>
            <p className={ui.lede}>
              A commemorative keepsake pass for {providerLabel}. Reissue here after approved edits.
            </p>
          </header>

          <div className={s.pass} aria-label={`Wallet pass for ${e.title}`} role="group">
            <div className={s.passTop}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/favicon.svg" alt="" width={22} height={22} />
              <span className={s.passBrand}>TicketStub</span>
              {e.dateISO ? <span className={s.passDate}>{formatDate(e.dateISO)}</span> : null}
            </div>
            <div className={s.strip} style={art?.kind === "image" && art.src ? { backgroundImage: `url(${art.src})` } : undefined} aria-hidden="true" />
            <div className={s.passBody}>
              <div>
                <p className={s.passLabel}>Event</p>
                <p className={s.passTitle}>{e.title}</p>
              </div>
              {place || e.seat ? (
                <div className={s.passRow}>
                  {place ? (
                    <div>
                      <p className={s.passLabel}>Venue</p>
                      <p className={s.passValue}>{place}</p>
                    </div>
                  ) : null}
                  {e.seat ? (
                    <div>
                      <p className={s.passLabel}>Seat</p>
                      <p className={s.passValue}>{e.seat}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {includeMemoryQr ? (
                <>
                  <div className={s.perf} aria-hidden />
                  <div className={s.passQr}>
                    <QrPlaceholder value={memUrl} caption="Opens your shared memory page" />
                  </div>
                </>
              ) : null}
              <p className={s.disclaimer}>{KEEPSAKE_NOTICE}</p>
            </div>
          </div>

          <label className={s.optionRow}>
            <input
              type="checkbox"
              checked={includeMemoryQr}
              onChange={(ev) => setIncludeMemoryQr(ev.target.checked)}
            />
            <span>
              Include optional memory-page QR (links only to your shared memory page — never an admission barcode; revoking your share stops the link).
            </span>
          </label>

          <div className={s.buttons}>
            <PunchTabs
              label="Wallet"
              options={PROVIDERS}
              value={provider}
              onChange={(v) => {
                if (v !== provider) flow("wallet_option", { provider: v });
                if (v !== provider) invalidateHandoff();
                setProvider(v);
                setOutcome(null);
              }}
            />
            <Stamp block disabled={busy} onClick={() => void handleAdd()}>
              {busy ? "Preparing pass…" : `Add to ${providerLabel}`}
            </Stamp>
          </div>

          <div data-announce>
            {outcome?.kind === "simulated" ? (
              <div className={ui.card}>
                <div>
                  <Stamped key={outcome.provider}>
                    {outcome.reason === "demo_restricted" ? "Tester preview" : "Simulated"}
                  </Stamped>
                </div>
                <p>
                  {outcome.reason === "demo_restricted"
                    ? "Google Wallet demo saves are limited to invited tester accounts on this preview. No pass was issued."
                    : `In the live app we'd issue a signed ${outcome.provider === "apple" ? "Apple Wallet" : "Google Wallet"} keepsake pass with this design. No pass was issued in this preview.`}
                  <SourceMark p="simulated" />
                </p>
              </div>
            ) : null}

            {outcome?.kind === "apple_ready" ? (
              <div className={ui.card}>
                <div>
                  <Stamped key="apple-ready">{outcome.action === "reissued" ? "Reissued" : "Ready"}</Stamped>
                </div>
                <p>
                  Downloaded <code>{outcome.filename}</code>. Open it in Safari or Apple Wallet on iPhone to save it — downloading a pass doesn&apos;t confirm it was installed.
                </p>
                <div className={s.actionsRow}>
                  <PaperButton type="button" onClick={() => void handleAdd()}>
                    Download again
                  </PaperButton>
                </div>
              </div>
            ) : null}

            {outcome?.kind === "google_ready" ? (
              <div className={ui.card}>
                <div>
                  <Stamped key={`g-${outcome.userChoice}`}>
                    {outcome.userChoice === "saved" ? "Marked saved" : outcome.userChoice === "cancelled" ? "Cancelled" : "Link opened"}
                  </Stamped>
                </div>
                <p>
                  {outcome.userChoice === "saved"
                    ? "Check Google Wallet on Android to reopen your keepsake pass."
                    : outcome.userChoice === "cancelled"
                      ? "No problem — nothing was added. You can retry whenever you're ready."
                      : "We opened Google Wallet in a new tab. Opening the save link doesn't prove the pass was added."}
                </p>
                <div className={s.actionsRow}>
                  <a className={ui.muted} href={outcome.reply.saveUrl} target="_blank" rel="noopener noreferrer">
                    Open Google Wallet link
                  </a>
                  <PaperButton type="button" onClick={() => setOutcome({ ...outcome, userChoice: "saved" })}>
                    I saved it
                  </PaperButton>
                  <PaperButton type="button" onClick={() => setOutcome({ ...outcome, userChoice: "cancelled" })}>
                    I cancelled
                  </PaperButton>
                </div>
              </div>
            ) : null}

            {outcome?.kind === "error" ? (
              <div className={ui.card}>
                <div>
                  <Stamped key={`err-${outcome.code}`}>Not issued</Stamped>
                </div>
                <p>{outcome.message}</p>
                <div className={s.actionsRow}>
                  {outcome.needsApproval ? <PaperLink href={`/studio/${encodeURIComponent(stub.id)}`}>Open studio to approve</PaperLink> : null}
                  {outcome.needsSignIn ? <PaperLink href={`/account?returnTo=${encodeURIComponent(`/wallet/${stub.id}`)}`}>Sign in</PaperLink> : null}
                  <PaperButton type="button" onClick={() => void handleAdd()}>
                    Try again
                  </PaperButton>
                </div>
              </div>
            ) : null}
          </div>

          {activePass ? (
            <div className={ui.card}>
              <p className="desk-label">Saved pass identity</p>
              <div className={s.metaList}>
                <span>
                  Status: <strong>{activePass.status}</strong>
                  {activePass.needsReissue ? " · Approved stub edited since last issue (reissue to update)" : ""}
                </span>
                <span>
                  Serial / Object ID: <code>{activePass.serialNumber}</code>
                </span>
                <span>Reissues: {activePass.reissueCount}</span>
                {activePass.status === "active" ? (
                  <div className={s.actionsRow}>
                    <PaperButton type="button" disabled={revoking} onClick={() => void handleRevoke()}>
                      {revoking ? "Revoking…" : "Revoke pass record"}
                    </PaperButton>
                  </div>
                ) : (
                  <span>Revoked records block future handoffs; copies already saved on phones stay in Wallet until deleted on the device.</span>
                )}
                {revokeNote ? <span>{revokeNote}</span> : null}
              </div>
            </div>
          ) : null}

          <MarkLegend marks={["simulated"]} />
        </section>

        <aside className={s.phone} aria-labelledby="phone-h">
          <h2 id="phone-h" className={s.phoneTitle}>
            Send to your phone
          </h2>
          {revoking ? (
            <p className={ui.muted}>Revoking pass record…</p>
          ) : selectedPassRevoked ? (
            <p className={ui.muted}>
              Phone handoffs are blocked because this {providerLabel} pass record was revoked. Issue a new pass to enable phone handoffs again.
            </p>
          ) : handoff ? (
            <>
              <QrPlaceholder value={absoluteUrl(handoff.path)} caption="Opaque scoped phone handoff QR" />
              <p className={ui.muted}>
                Scan on your phone before {formatTime(handoff.expiresAt)}. Works without desktop browser storage.
              </p>
              <PaperButton type="button" disabled={handoffBusy} onClick={() => void mintHandoff(stub.id, provider)}>
                {handoffBusy ? "Refreshing…" : "Refresh phone link"}
              </PaperButton>
            </>
          ) : (
            <>
              <p className={ui.muted}>
                {handoffError ??
                  (overview?.signedIn
                    ? "Preparing a short-lived phone link…"
                    : "Sign in and save your wall to create an opaque phone handoff QR — phones can't read stubs stored only in this browser.")}
              </p>
              {overview?.signedIn ? (
                <PaperButton type="button" disabled={handoffBusy} onClick={() => void mintHandoff(stub.id, provider)}>
                  {handoffBusy ? "Creating…" : "Create phone link"}
                </PaperButton>
              ) : (
                <PaperLink href={`/account?returnTo=${encodeURIComponent(`/wallet/${stub.id}`)}`}>Sign in</PaperLink>
              )}
              <SourceMark p="simulated" />
            </>
          )}
        </aside>
      </div>
    </PageShell>
  );
}
