"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Field, PunchTabs, Rule, SandboxStrip, Stamp, Stamped, Switch, TearLink } from "@/customer/desk/Desk";
import { StubView } from "@/customer/studio/stub/StubView";
import { haptic } from "@/customer/studio/feedback";
import { ApiError, api } from "@/customer/account/api";
import { messageForError } from "@/customer/feedback-messages/messages";
import { ProgressNote, useProgress } from "@/customer/feedback-messages/progress";
import { sharePath } from "@/customer/account/share";
import { getStub } from "@/customer/studio/store";
import { formatMoney, type Stub } from "@/customer/studio/types";
import { PageShell, CopyField, EmptyState, OnDesk, PaperLink, StampLink, TearAnchor, ui } from "@/customer/pages/ui";
import { SANDBOX_LABEL, addOrderStored, materialPrice, reviewGiftSeat, saveGiftSeat, type GiftSeat } from "@/customer/pages/commerce";
import { orderGate, runtimeMode, variantFor } from "@/customer/pages/capabilities";
import { GiftAttempt, prepareGift, type GiftFailure, type GiftInput } from "./gift-attempt";
import { reportOrder } from "@/customer/account/orders";
import { errorCode, flow } from "@/customer/flows/events";
import { useMounted, randomId } from "@/customer/pages/useMounted";
import s from "./gift.module.css";

type Delivery = "link" | "print";

export default function GiftClient({ id, forName, cartItem, seatIndex }: { id: string; forName?: string; cartItem?: string; seatIndex?: number }) {
  const mounted = useMounted();
  const noteId = useId();
  const [stub, setStub] = useState<Stub | null | undefined>(undefined);
  const [name, setName] = useState(forName ?? "");
  const [delivery, setDelivery] = useState<Delivery>("link");
  const [note, setNote] = useState("");
  const [wrap, setWrap] = useState(true);
  const [error, setError] = useState("");
  const [giftPath, setGiftPath] = useState<string | null>(null);
  const [giftToken, setGiftToken] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);
  const progress = useProgress();
  const attempt = useRef(new GiftAttempt<{ link: string; token: string | null; gift: Stub }>());
  const [submitted, setSubmitted] = useState<GiftInput | null>(null);
  const [localFailure, setLocalFailure] = useState<GiftFailure>(null);
  const [reviewed, setReviewed] = useState<GiftSeat | null>(null);
  useEffect(() => {
    const current = attempt.current;
    return () => current.invalidate();
  }, []);

  function changed() {
    attempt.current.invalidate();
    progress.reset();
  }

  if (mounted && stub === undefined) {
    setStub(getStub(id) ?? null);
    if (cartItem && seatIndex !== undefined) setReviewed(reviewGiftSeat(cartItem, id, seatIndex));
  }

  if (!mounted || stub === undefined) return <PageShell back={{ href: "/wall", label: "Wall" }}>{null}</PageShell>;
  if (stub === null) {
    return (
      <PageShell back={{ href: "/wall", label: "Wall" }}>
        <EmptyState kind="stub" title="This stub isn't on this device." body="A gift starts from a stub you made here. Open your wall and pick the one to give.">
          <StampLink href="/wall">Open your wall</StampLink>
        </EmptyState>
      </PageShell>
    );
  }

  const printPrice = materialPrice("print");
  const options = [
    { value: "link" as const, label: "By link", sub: "Free" },
    { value: "print" as const, label: "Ship a print", sub: formatMoney(printPrice) },
  ];

  async function send() {
    if (!stub) return;
    const to = name.trim();
    const message = note.trim();
    // what was chosen, never what was written: no name, no note
    const chosen = { delivery, wrap, has_message: !!message } as const;
    if (!to) {
      flow("gift_prepare", { ...chosen, result: "invalid" });
      setError("Add who it's for so their name goes on it.");
      return;
    }
    const input: GiftInput = { recipient: to, message, wrap, delivery };
    // Match addOrderStored's eligibility check in both modes before making a share.
    if (delivery === "print") {
      const gate = orderGate(variantFor("print", "classic", stub.finish), runtimeMode());
      if (!gate.ok) {
        attempt.current.invalidate();
        flow("gift_prepare", { ...chosen, result: "blocked", error_code: "variant_not_orderable" });
        setError("Printed gifts aren't orderable yet. Send it as a link instead.");
        return;
      }
    }
    const made = await progress.run(() => attempt.current.run(input, {
      prepare: async (values) => {
        const gift: Stub = { ...stub, id: `${stub.id}-g${randomId(4)}`, setId: stub.setId ?? stub.id, photos: [] };
        try {
          return await prepareGift(gift, values, {
            share: sharePath,
            create: (copy, recipient, message) => api.createGift(copy.id, recipient, message),
            serverResult: (error) => {
              if (error === undefined) flow("server_save", { kind: "gift", result: "saved" });
              else flow("server_save", { kind: "gift", result: "failed", error_code: errorCode(error) });
            },
            offline: () => new ApiError("unavailable", "offline"),
          });
        } catch (e) {
          flow("gift_prepare", { ...chosen, result: "error", error_code: errorCode(e) });
          throw e;
        }
      },
      print: ({ gift }) => {
        const draft = { stubIds: [gift.id], lines: [{ title: `Gift for ${to}: ${stub.event.title}`, material: "print" as const, finish: stub.finish, size: "classic" as const, totalMinor: printPrice }], totalMinor: printPrice, method: "gift-print" as const };
        const stored = addOrderStored(draft).stored;
        reportOrder(draft, "local", stored);
        return stored;
      },
      seat: () => {
        if (!cartItem || seatIndex === undefined) return true;
        if (!reviewed || reviewed.item.id !== cartItem || reviewed.item.stubId !== id || reviewed.index !== seatIndex) return "conflict";
        const stored = saveGiftSeat(reviewed, to);
        if (stored === true) flow("seat_decision", { decision: "gift" });
        return stored;
      },
    }));
    if (!made) return;
    if (made.newlyPrepared) flow("gift_prepare", { ...chosen, result: "prepared", storage: made.token ? "server" : "local" });
    progress.reset();
    setSubmitted(input);
    setLocalFailure(made.failed);
    setGiftToken(made.token);
    setRevoked(false);
    setGiftPath(made.link);
    setError("");
    haptic([18, 40, 28]);
  }

  const backHref = cartItem ? "/cart" : "/wall";

  return (
    <PageShell back={{ href: backHref, label: cartItem ? "Cart" : "Wall" }} narrow>
      <SandboxStrip>{SANDBOX_LABEL}</SandboxStrip>
      <div className={s.wrap}>
        <header className={s.head}>
          <p className="desk-label">{stub.event.title}</p>
          <h1 className={s.title}>{giftPath ? `Your gift for ${submitted?.recipient} is ready.` : "Give it to someone."}</h1>
        </header>

        <OnDesk>
          <StubView stub={stub} size="sm" tilt />
        </OnDesk>

        {giftPath ? (
          <section className={ui.card} aria-labelledby="sent-h">
            <div>
              <Stamped>Sent</Stamped>
            </div>
            <h2 id="sent-h" className={ui.h3} data-announce>
              Send them this link.
            </h2>
            <p className={ui.muted}>
              {submitted?.wrap ? "They tear it open to see the stub." : "They'll see the stub as soon as they open it."}
              {submitted?.delivery === "print" && localFailure !== "print" ? " The print ships in the sandbox; no real order was placed." : ""}
            </p>
            {localFailure === "conflict" && !revoked ? (
              <p className={ui.status} role="alert">
                The cart seat changed or is no longer available. Your gift link is ready. Return to your cart to review the seat.
              </p>
            ) : localFailure && !revoked ? (
              <div className={ui.status} role="alert">
                <p>{localFailure === "print" ? "The sandbox print could not be saved on this device." : "The cart seat could not be saved on this device."} Your gift link is ready. Try saving again.</p>
                <TearLink type="button" onClick={() => void send()} disabled={progress.busy}>Try saving again</TearLink>
              </div>
            ) : null}
            {revoked ? (
              <p className={ui.status} data-announce>
                Gift link stopped. The message is deleted and the link no longer works.
              </p>
            ) : (
              <>
                <CopyField path={giftPath} label="Gift link" context="gift" content="gift" />
                {giftToken ? (
                  <TearLink
                    type="button"
                    onClick={async () => {
                      try {
                        await api.revokeGift(giftToken);
                        flow("gift_revoke", { result: "saved" });
                        setRevoked(true);
                      } catch (e) {
                        flow("gift_revoke", { result: "error", error_code: errorCode(e) });
                        setError(messageForError(e).message);
                      }
                    }}
                  >
                    Stop this gift link
                  </TearLink>
                ) : null}
                {error ? <p className={ui.status}>{error}</p> : null}
              </>
            )}
            <div className={ui.row}>
              {revoked ? null : <PaperLink href={giftPath}>Preview the gift</PaperLink>}
              <TearAnchor href={backHref}>{cartItem ? "Back to your cart" : "Back to your wall"}</TearAnchor>
            </div>
          </section>
        ) : (
          <form
            className={s.form}
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <Field
              id="gift-for"
              label="Who is it for?"
              placeholder="Their name"
              value={name}
              maxLength={32}
              onChange={(e) => {
                changed();
                setName(e.target.value);
                setError("");
              }}
              aria-invalid={!!error}
              hint={error || undefined}
            />

            <div className={s.group}>
              <span className="desk-label">Delivery</span>
              <PunchTabs
                label="Delivery"
                options={options}
                value={delivery}
                onChange={(v) => {
                  if (v !== delivery) flow("gift_option", { option: "delivery", delivery: v, wrap });
                  if (v !== delivery) changed();
                  setDelivery(v);
                }}
              />
              <p className={ui.status}>{delivery === "link" ? "They open it on their phone." : "Classic stub, 2 × 5.5 in, shipped to them. They get the link too."}</p>
            </div>

            <div className={s.group}>
              <label htmlFor={noteId} className="desk-label">
                Gift note, if you like
              </label>
              <textarea id={noteId} className={`${ui.input} ${s.note}`} value={note} maxLength={280} placeholder="Said what, to whom, about which night." onChange={(e) => { changed(); setNote(e.target.value); }} />
              <p className={ui.status}>Only the person you send this link to sees your message.</p>
            </div>

            <Rule kind="perf" />

            <Switch
              checked={wrap}
              onChange={(v) => {
                flow("gift_option", { option: "wrap", delivery, wrap: v });
                if (v !== wrap) changed();
                setWrap(v);
              }}
              hint="They tear it open to see the stub."
            >
              Wrap it
            </Switch>

            <ProgressNote state={progress.state} labels={{ sending: "Making your gift link" }} onRetry={() => void send()} />
            <Stamp type="submit" block disabled={progress.busy}>
              {progress.busy ? "Sending" : "Send the gift"}
            </Stamp>
          </form>
        )}
      </div>
    </PageShell>
  );
}
