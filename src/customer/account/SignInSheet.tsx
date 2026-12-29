"use client";
// The one way in: an email, a link. The sheet is a PaperSheet with a Field and a Stamp; once the link is
// sent it shows the address, and (only when the server says it is sandboxed) a clearly labelled link to open.
import Link from "next/link";
import { useState } from "react";
import { Field, MarkLegend, PaperSheet, Rule, SourceMark, Stamp, TearLink } from "@/customer/desk/Desk";
import d from "@/customer/desk/Desk.module.css";
import { LeavesMark } from "@/customer/pages/ui";
import { ProgressNote, useProgress } from "@/customer/feedback-messages/progress";
import { play } from "@/customer/studio/feedback";
import { ApiError, EMAIL_RE, api, type LinkReason } from "./api";
import { preparePublishLink } from "./organizerSignIn";
import { SAVING_OFF_LINE, useSavingOff } from "./saving";
import { closeSignIn, isPaySignIn, updateSignIn, type SignInRequest } from "./signin";
import { getAccountState, pendingAccountRefresh, refreshAccount } from "./useAccount";
import { errorCode, flow } from "@/customer/flows/events";
import s from "./account.module.css";

const COPY: Record<LinkReason, { title: string; lede: string }> = {
  save: { title: "Save to your wall", lede: "We'll email you a link, so your stubs follow you to any phone or laptop." },
  checkout: { title: "Save to your wall", lede: "We'll email you a link, so your order and your stubs follow you to any phone or laptop." },
  claim: { title: "Save this stub", lede: "We'll email you a link, so the stub you claim follows you to any phone or laptop." },
};

export function SignInSheet({ request }: { request: SignInRequest | null }) {
  const off = useSavingOff();
  return (
    <PaperSheet open={!!request} onClose={closeSignIn} title={request ? (off ? "Saving is off" : request.sent ? (request.sent.devLink ? "Open your link" : "Check your email") : (request.title ?? COPY[request.reason].title)) : ""}>
      {request ? <Body key={request.instance} request={request} /> : null}
    </PaperSheet>
  );
}

function Body({ request }: { request: SignInRequest }) {
  const off = useSavingOff();
  if (off) {
    // No writable storage on this preview: say so calmly, offer nothing to fill in.
    return (
      <div className={s.body}>
        <p className={s.lede} data-announce>
          {SAVING_OFF_LINE}
        </p>
        <TearLink type="button" onClick={closeSignIn}>
          Close
        </TearLink>
      </div>
    );
  }
  return <Form request={request} />;
}

function isConfirmationLink(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value, window.location.href);
    if (url.origin !== window.location.origin || url.pathname !== "/signin/confirm") return false;
    // ConfirmPage reads the first token, and lookupLink limits its decoded length.
    const token = url.searchParams.get("token");
    return !!token?.trim() && token.length <= 200;
  } catch {
    return false;
  }
}

function Form({ request }: { request: SignInRequest }) {
  const copy = { ...COPY[request.reason], ...(request.lede ? { lede: request.lede } : {}) };
  const [email, setEmail] = useState(request.email ?? "");
  const [error, setError] = useState("");
  const progress = useProgress();
  const sent = request.sent;
  const guest = request.onGuest ? (
    <TearLink
      type="button"
      onClick={() => {
        flow("signin_choice", { choice: "guest", reason: request.reason });
        play("tap", { emphasis: "subtle" });
        closeSignIn();
        request.onGuest?.();
      }}
    >
      Continue as guest
    </TearLink>
  ) : null;

  async function send() {
    const to = email.trim();
    if (!EMAIL_RE.test(to)) {
      flow("sign_in_link", { reason: request.reason, result: "invalid" });
      setError("That email doesn't look right. Check it and try again.");
      document.getElementById("signin-email")?.focus();
      return;
    }
    setError("");
    // a link sent is not a sign-in: the session only exists once the emailed link is opened
    const prepared = preparePublishLink(request, to);
    if (prepared !== request && !updateSignIn(prepared, request.instance)) return;
    let priorSession: string | null | undefined;
    const res = await progress.run(async () => {
      try {
        if (isPaySignIn(prepared)) {
          // Do not use an older in-flight read as the baseline for this submission.
          try {
            await pendingAccountRefresh();
            if (await refreshAccount()) {
              const current = getAccountState();
              priorSession = current.status === "out" ? null : current.status === "in" ? current.account.sessionMarker : undefined;
            }
          } catch {
            // A failed baseline cannot safely identify a new session on return.
          }
          if (priorSession === undefined) throw { code: "signin_baseline_unavailable" };
        }
        const r = await api.link(to, prepared.reason, prepared.returnTo);
        if (!r || r.ok !== true || (r.sandbox !== undefined && r.sandbox !== true) ||
            (r.devLink !== undefined && !isConfirmationLink(r.devLink)) ||
            (r.sandbox === true && !r.devLink)) {
          throw { code: "signin_link_unconfirmed" };
        }
        flow("sign_in_link", { reason: request.reason, result: r.sandbox || r.devLink ? "sandbox" : "sent" });
        return r;
      } catch (e: unknown) {
        // The client rejects unreadable or non-object bodies before we can validate them.
        const failure = e instanceof ApiError && e.status >= 200 && e.status < 300
          ? { code: "signin_link_unconfirmed" }
          : e;
        flow("sign_in_link", { reason: request.reason, result: "error", error_code: errorCode(failure) });
        throw failure;
      }
    });
    if (res) {
      if (updateSignIn({ sent: { email: to, devLink: res.devLink, priorSession } }, request.instance)) {
        play("success", { emphasis: "subtle" });
        progress.reset();
      }
    }
  }

  if (sent) {
    const instructions = request.unsavedPublish
      ? "Keep this tab open. Open the link in another tab in this browser, then return here to publish."
      : isPaySignIn(request) ? "Open it on this device to come back here and finish paying."
      : request.returnTo?.startsWith("/organizer") ? "Open it on this device to return to your guest links." : "Open it on this device to save your wall.";
    return (
      <div className={s.body}>
        <p className={s.lede} data-announce>
          {sent.devLink ? <>Nothing was emailed to <strong className={s.addr}>{sent.email}</strong>. {request.unsavedPublish ? instructions : "Use the link below on this device."}</> : <>We sent a link to <strong className={s.addr}>{sent.email}</strong>. {instructions}</>} It works once and lasts 15 minutes.
        </p>
        {sent.devLink ? (
          <div className={s.sandbox}>
            <p className={s.sandboxNote}>
              <span className="desk-label">Sandbox mail</span>
              <SourceMark p="sandbox" />
            </p>
            <p className={s.small}>No mail service is connected here, so nothing was emailed. Use this button instead of the inbox.</p>
            {/* a full navigation: the link signs you in on the server, then sends you on */}
            <a href={sent.devLink} target={request.unsavedPublish ? "_blank" : undefined} rel="noopener" className={`${d.paper} ${s.open}`} onClick={() => play("tap", { emphasis: "subtle" })}>
              Open the link
              <LeavesMark />
            </a>
            <MarkLegend marks={["sandbox"]} />
          </div>
        ) : null}
        <Rule kind="perf" />
        <div className={s.row}>
          <TearLink
            type="button"
            onClick={() => {
              updateSignIn({ ...preparePublishLink(request), sent: undefined, email: sent.email }, request.instance);
              setError("");
              progress.reset();
            }}
          >
            Use a different email
          </TearLink>
          <TearLink type="button" onClick={closeSignIn}>
            Close
          </TearLink>
        </div>
        {guest}
      </div>
    );
  }

  return (
    <form
      className={s.body}
      onSubmit={(ev) => {
        ev.preventDefault();
        void send();
      }}
      noValidate
    >
      <p className={s.lede}>{copy.lede}</p>
      <Field
        id="signin-email"
        type="email"
        label="Your email"
        hint="No password. The link works once."
        error={error || undefined}
        required
        value={email}
        autoComplete="email"
        inputMode="email"
        autoFocus
        onChange={(ev) => {
          setEmail(ev.target.value);
          setError("");
          if (progress.state.phase === "failed") progress.reset();
        }}
      />
      <ProgressNote state={progress.state} labels={{ sending: "Sending your link" }} onRetry={() => void send()} />
      <Stamp type="submit" block disabled={progress.busy}>
        {progress.busy ? "Sending" : "Email me a link"}
      </Stamp>
      {guest ?? (
        <TearLink
          type="button"
          onClick={() => {
            flow("signin_choice", { choice: "skip", reason: request.reason });
            closeSignIn();
          }}
        >
          Not now
        </TearLink>
      )}
      <p className={s.small}>
        We keep your email to sign you in. Read the{" "}
        <Link href="/privacy" className={s.plain} onClick={closeSignIn}>
          privacy note
        </Link>{" "}
        and the{" "}
        <Link href="/terms" className={s.plain} onClick={closeSignIn}>
          terms
        </Link>
        .
      </p>
    </form>
  );
}
