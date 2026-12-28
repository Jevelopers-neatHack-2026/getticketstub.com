"use client";
import { useEffect, useState } from "react";
import { api, ApiError, type WalletHandoffResolveReply } from "@/customer/account/api";
import { PunchTabs, SourceMark, Stamp, Stamped } from "@/customer/desk/Desk";
import { messageFor } from "@/customer/feedback-messages/messages";
import { flow } from "@/customer/flows/events";
import { formatDate } from "@/customer/pages/share";
import { EmptyState, PageShell, StampLink, ui } from "@/customer/pages/ui";
import s from "../../[id]/wallet.module.css";

const PROVIDERS = [
  { value: "apple" as const, label: "Apple Wallet" },
  { value: "google" as const, label: "Google Wallet" },
];

const KEEPSAKE_NOTICE = "Commemorative keepsake — not valid for admission.";

export default function HandoffClient({ token }: { token: string }) {
  return <HandoffSession key={token} token={token} />;
}

function HandoffSession({ token }: { token: string }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "ready"; data: WalletHandoffResolveReply } | { status: "error"; code: string; message: string }>({
    status: "loading",
  });
  const [provider, setProvider] = useState<"apple" | "google">("apple");
  const [simulated, setSimulated] = useState<"apple" | "google" | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .resolveWalletHandoff(token)
      .then((data) => {
        if (!alive) return;
        setProvider(data.provider === "google" ? "google" : "apple");
        setState({ status: "ready", data });
      })
      .catch((err) => {
        if (!alive) return;
        const code = err instanceof ApiError ? err.code : "unknown";
        setState({ status: "error", code, message: messageFor(code).message });
      });
    return () => {
      alive = false;
    };
  }, [token]);

  if (state.status === "loading") {
    return <PageShell back={{ href: "/wall", label: "Wall" }}>
        <p role="status">Loading your phone handoff…</p>
      </PageShell>;
  }

  if (state.status === "error") {
    return (
      <PageShell back={{ href: "/wall", label: "Wall" }}>
        <EmptyState
          kind="stub"
          title={state.code === "expired" ? "This phone handoff link has expired." : "We couldn't open that phone handoff link."}
          body={state.message}
        >
          <StampLink href="/wall">Open your wall</StampLink>
        </EmptyState>
      </PageShell>
    );
  }

  const { stub, capabilities } = state.data;
  const e = stub.event;
  const place = [e.venue, e.city].filter(Boolean).join(", ");
  const cap = capabilities[provider].capability;
  const providerLabel = PROVIDERS.find((p) => p.value === provider)?.label ?? "Wallet";

  return (
    <PageShell back={{ href: "/wall", label: "Wall" }}>
      <div className={s.layout}>
        <section className={s.main} aria-labelledby="wh-h">
          <header className={s.head}>
            <p className="desk-label">{e.title}</p>
            <h1 id="wh-h" className={s.title}>
              Your keepsake pass.
            </h1>
            <p className={ui.lede}>Opened from a scoped phone link without desktop browser storage.</p>
          </header>

          <div className={s.pass} aria-label={`Wallet pass for ${e.title}`} role="group">
            <div className={s.passTop}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/favicon.svg" alt="" width={22} height={22} />
              <span className={s.passBrand}>TicketStub</span>
              {e.dateISO ? <span className={s.passDate}>{formatDate(e.dateISO)}</span> : null}
            </div>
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
              <p className={s.disclaimer}>{KEEPSAKE_NOTICE}</p>
            </div>
          </div>

          <div className={s.buttons}>
            <PunchTabs
              label="Wallet"
              options={PROVIDERS}
              value={provider}
              onChange={(v) => {
                if (v !== provider) {
                  flow("wallet_option", { provider: v });
                  setSimulated(null);
                }
                setProvider(v);
              }}
            />
            <Stamp
              block
              onClick={() => {
                flow("wallet_select", { provider, capability: "simulated" });
                setSimulated(provider);
              }}
            >
              {cap === "live" || cap === "demo" ? `Open ${providerLabel} on your wall` : `Add to ${providerLabel}`}
            </Stamp>
          </div>

          <div data-announce>
            {simulated ? (
              <div className={ui.card}>
                <div>
                  <Stamped key={simulated}>{cap === "live" || cap === "demo" ? "Sign in required" : "Simulated"}</Stamped>
                </div>
                <p>
                  {cap === "live" || cap === "demo"
                    ? "Sign in on this phone to download or save the signed pass from your account."
                    : "Wallet pass signing isn't enabled on this preview. No pass was issued."}
                  <SourceMark p="simulated" />
                </p>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </PageShell>
  );
}
