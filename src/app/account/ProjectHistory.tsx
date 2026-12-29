"use client";
import { useEffect, useMemo, useState } from "react";
import { api, type ProjectEventRecord, type ProjectEventsReply } from "@/customer/account/api";
import { MarkLegend, PaperButton, SourceMark } from "@/customer/desk/Desk";
import { codeOf, messageFor } from "@/customer/feedback-messages/messages";
import { FeedbackNote } from "@/customer/feedback-messages/progress";
import { useStaff } from "@/customer/nav/useStaff";
import type { Order } from "@/customer/pages/commerce";
import { PaperLink } from "@/customer/pages/ui";
import { loadWall } from "@/customer/studio/store";
import s from "./account.module.css";
import { isProjectEventsReply, projectReference } from "./project-history-reply";

interface ProjectOption {
  selector: string;
  label: string;
}

const EVENT_LABELS: Record<string, string> = {
  intake_validated: "Intake validated",
  intake_submitted: "Intake submitted",
  intake_rejected: "Intake blocked",
  research_started: "Research started",
  research_reviewed: "Facts reviewed",
  fact_corrected: "Fact corrected",
  art_requested: "Art requested",
  art_regenerated: "Art regenerated",
  art_applied: "Art applied",
  art_ready: "Art ready",
  art_failed: "Art unavailable",
  art_limit: "Daily art limit reached",
  agent_plan: "Agent planned edits",
  agent_action: "Agent action",
  version_selected: "Version selected",
  share_created: "Share link created",
  share_revoked: "Share link revoked",
  approval_issued: "Print approval issued",
  approval_revoked: "Print approval revoked",
  approval_invalidated: "Approval invalidated",
  artifact_downloaded: "Stub downloaded",
  handoff_completed: "Handoff recorded",
  order_authorized: "Order authorized",
  authorization_claimed: "Authorization claimed",
  authorization_revoked: "Authorization revoked",
  authorization_refused: "Authorization refused",
  gift_created: "Gift message created",
  order_placed: "Order placed",
  order_blocked: "Order blocked",
  checkout_started: "Checkout started",
  order_paid: "Order paid",
  payment_needs_review: "Payment needs review",
  signin_link_sent: "Sign-in link sent",
  signed_in: "Signed in",
  claim_redeemed: "Claim redeemed",
  wallet_pass_prepared: "Wallet pass prepared",
  wallet_pass_revoked: "Wallet pass revoked",
  wallet_handoff_created: "Wallet phone handoff created",
  storage_unavailable: "Storage unavailable",
};

const REF_KEYS = new Set(["fact", "version", "share", "approval", "authorization", "order", "pass"]);

function normalizeProjectSelector(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:stub|event):[\w.:-]{1,128}$/.test(trimmed)) return trimmed;
  if (/^[\w.:-]{1,128}$/.test(trimmed)) return `stub:${trimmed}`;
  return trimmed;
}

function eventTitle({ type, fields }: ProjectEventRecord): string {
  if (type === "artifact_downloaded" && fields.method === "failed") return "Stub download failed";
  return Object.hasOwn(EVENT_LABELS, type) ? EVENT_LABELS[type] : type.replaceAll("_", " ");
}

function formatTime(epochMs: number): string {
  const d = new Date(epochMs);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function formatFields(fields: ProjectEventRecord["fields"]): string[] {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (k === "durationMs" && typeof v === "number") {
      parts.push(`${v} ms`);
    } else if (REF_KEYS.has(k) && typeof v === "string") {
      parts.push(`${k} #${v.slice(0, 8)} (hashed)`);
    } else if (typeof v === "boolean") {
      if (v) parts.push(k);
    } else {
      parts.push(`${k}: ${String(v)}`);
    }
  }
  return parts;
}

export function ProjectHistory({ orders, initialProject }: { orders: Order[] | null | "error"; initialProject: string | null }) {
  const isStaff = useStaff();
  const [remoteStubs, setRemoteStubs] = useState<{ id: string; title: string }[]>([]);
  const [selected, setSelected] = useState<string>(() => normalizeProjectSelector(initialProject) ?? "");
  const [refreshTick, setRefreshTick] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    value:
      | { status: "ready"; reply: ProjectEventsReply }
      | { status: "denied" }
      | { status: "error"; code: string };
  } | null>(null);

  useEffect(() => {
    let live = true;
    api
      .sync([], [])
      .then((res) => {
        if (!live) return;
        setRemoteStubs(res.stubs.map((st) => ({ id: st.id, title: st.event.title || "Untitled stub" })));
      })
      .catch(() => {
        /* local wall and order stubIds still populate projects */
      });
    return () => {
      live = false;
    };
  }, [refreshTick]);

  const options = useMemo<ProjectOption[]>(() => {
    const map = new Map<string, string>();
    for (const st of loadWall()) {
      map.set(`stub:${st.id}`, st.event.title || st.id);
    }
    for (const st of remoteStubs) {
      if (!map.has(`stub:${st.id}`)) map.set(`stub:${st.id}`, st.title);
    }
    if (Array.isArray(orders)) {
      for (const o of orders) {
        const title = o.lines[0]?.title;
        for (const id of o.stubIds) {
          if (!map.has(`stub:${id}`)) map.set(`stub:${id}`, title ? `${title} (${id.slice(0, 8)})` : id);
        }
      }
    }
    const initial = normalizeProjectSelector(initialProject);
    if (initial && !map.has(initial)) {
      map.set(initial, initial.replace(/^(?:stub|event):/, ""));
    }
    return [...map.entries()].map(([selector, label]) => ({ selector, label }));
  }, [remoteStubs, orders, initialProject]);

  const activeSelector = selected && options.some((o) => o.selector === selected) ? selected : options[0]?.selector ?? "";
  const requestKey = activeSelector ? `${activeSelector}#${refreshTick}` : "";

  useEffect(() => {
    if (!activeSelector) return;
    let live = true;
    const key = `${activeSelector}#${refreshTick}`;
    api
      .projectEvents(activeSelector)
      .then(async (reply) => {
        const project = await projectReference(activeSelector);
        if (!live) return;
        setResult({
          key,
          value: project && isProjectEventsReply(reply, project)
            ? { status: "ready", reply }
            : { status: "error", code: "unavailable" },
        });
      })
      .catch((e) => {
        if (!live) return;
        const code = codeOf(e);
        setResult({ key, value: code === "not_found" ? { status: "denied" } : { status: "error", code } });
      });
    return () => {
      live = false;
    };
  }, [activeSelector, refreshTick]);

  const state = !activeSelector
    ? { status: "idle" as const }
    : result && result.key === requestKey
      ? result.value
      : { status: "loading" as const };

  return (
    <section id="acct-history" className={s.block} aria-labelledby="acct-history-h">
      <div className={s.historyHead}>
        <h2 id="acct-history-h" className="desk-label">
          Project history &amp; evidence
        </h2>
        <div className={s.historyTools}>
          <PaperButton type="button" onClick={() => setRefreshTick((n) => n + 1)}>
            Refresh
          </PaperButton>
          {isStaff ? <PaperLink href="/admin">Admin evidence</PaperLink> : null}
        </div>
      </div>

      <p className={s.muted}>
        Sanitized activity log (16-hex hashed references, 90-day retention). Provider traces and sponsor artifacts stay owned by their respective systems.
      </p>
      <p className={s.costNote} data-cost-projection="not_applicable">
        Cost-read projection: <strong>Not applicable</strong> — authoritative financial ledger totals are never calculated in customer history.
      </p>

      {options.length > 0 ? (
        <div className={s.projectPicker}>
          <label htmlFor="acct-project" className="desk-label">
            Project
          </label>
          <select
            id="acct-project"
            className={s.projectSelect}
            value={activeSelector}
            onChange={(e) => setSelected(e.target.value)}
          >
            {options.map((o) => (
              <option key={o.selector} value={o.selector}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className={s.muted} data-history-state="empty">
          No saved projects yet. Once you save a stub to your wall, its sanitized activity lands here.
        </p>
      )}

      {state.status === "loading" ? (
        <p className={s.muted} data-history-state="loading">
          Checking project history…
        </p>
      ) : state.status === "denied" ? (
        <div className={s.historyNotice} data-history-state="denied" role="status">
          <p className={s.lede}>Access denied or unavailable.</p>
          <p className={s.muted}>
            History for that project isn&apos;t accessible to this account, or no longer exists. Correlation references never grant access.
          </p>
        </div>
      ) : state.status === "error" ? (
        <div data-history-state="unavailable">
          <FeedbackNote code={state.code} onRetry={() => setRefreshTick((n) => n + 1)} />
        </div>
      ) : state.status === "ready" ? (
        state.reply.events.length === 0 ? (
          <p className={s.muted} data-history-state="empty">
            No recorded activity for this project yet (ref #{state.reply.project.ref.slice(0, 8)}).
          </p>
        ) : (
          <div className={s.historyWrap} data-history-state="ready">
            <p className={s.muted}>
              Showing {state.reply.events.length} sanitized event{state.reply.events.length === 1 ? "" : "s"} · project ref #{state.reply.project.ref.slice(0, 8)}
            </p>
            <ul className={s.historyList}>
              {state.reply.events.map((ev, i) => {
                const details = formatFields(ev.fields);
                const code = typeof ev.fields.code === "string" ? ev.fields.code : null;
                return (
                  <li key={`${ev.requestId}-${ev.type}-${ev.at}-${i}`} className={s.historyItem}>
                    <div className={s.historyRow}>
                      <span className={s.historyType}>
                        {eventTitle(ev)}
                        <SourceMark p={ev.mode === "live" ? "live" : "sandbox"} />
                      </span>
                      <span className={`${s.muted} ${s.num}`}>{formatTime(ev.at)}</span>
                    </div>
                    <p className={s.historyMeta}>
                      <span className={s.num}>Ref {ev.requestId}</span> · {ev.mode} · {ev.actor} · redacted
                    </p>
                    {details.length > 0 ? <p className={s.historyFields}>{details.join(" · ")}</p> : null}
                    {code ? <p className={s.historyGuidance}>{messageFor(code).message}</p> : null}
                  </li>
                );
              })}
            </ul>
            <MarkLegend marks={["sandbox", "live"]} />
          </div>
        )
      ) : null}
    </section>
  );
}
