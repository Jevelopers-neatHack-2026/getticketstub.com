// GT-09 observability verification: taxonomy, deduplication, redaction, correlation IDs,
// access-denied / deleted-project parity, and /account project history UI rendering.
// Run through `npm run verify:product -- --suite observability --mode fixture --evidence-dir <dir>`.
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const BASE = (process.argv[2] ?? process.env.SMOKE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const DB = process.env.TICKETSTUB_DB ?? "./data/ticketstub.sqlite";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const run = randomBytes(4).toString("hex");

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
}

function client() {
  const jar = new Map();
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const api = async (method, path, body, headers = {}) => {
    const reqHeaders = { "x-real-ip": ip, origin: BASE, ...headers };
    if (body !== undefined) reqHeaders["content-type"] = "application/json";
    if (jar.size) reqHeaders.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(BASE + path, {
      method,
      headers: reqHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";");
      const [k, v] = pair.split("=");
      if (/max-age=0/i.test(attrs.join(";")) || v === "") jar.delete(k.trim());
      else jar.set(k.trim(), v);
    }
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text, headers: res.headers };
  };
  const signIn = async (email) => {
    const r = await api("POST", "/api/auth/link", { email, returnTo: "/account", reason: "save" });
    if (!r.json?.devLink) throw new Error(`no devLink for ${email} (${r.status})`);
    const token = new URL(r.json.devLink).searchParams.get("token");
    return api("POST", "/api/auth/confirm", { token });
  };
  return { api, signIn };
}

const stub = (id, title, updatedAt) => ({
  id,
  createdAt: new Date().toISOString(),
  event: { type: "concert", title, facts: [] },
  versions: [{ id: `${id}-v1`, edition: "classic", art: { kind: "procedural", seed: 1, provenance: "simulated" }, createdAt: new Date().toISOString() }],
  currentVersionId: `${id}-v1`,
  personal: { titleFont: 0, titleColor: "#000", foilTitle: false, hiddenFields: [], friends: [] },
  material: "card",
  finish: "matte",
  torn: true,
  wallAngle: 0,
  photos: [],
  updatedAt,
});

async function main() {
  const evs = await import(pathToFileURL(join(ROOT, "src", "server", "events.ts")).href);
  const { EVENT_SCHEMA, EVENT_TAXONOMY_VERSION, EVENT_TYPES, sanitizeEvent, sanitizeDedupKey, pushRing, ringEvents, refOf } = evs;

  // 1. Versioned taxonomy + Node 22 plain import + ring dedup
  const requiredTypes = [
    "intake_validated", "intake_submitted", "intake_rejected",
    "research_started", "research_reviewed", "fact_corrected",
    "art_requested", "art_regenerated", "art_applied", "art_ready", "art_failed", "art_limit",
    "version_selected", "approval_issued", "approval_revoked", "approval_invalidated",
    "artifact_downloaded", "handoff_completed",
    "wallet_pass_prepared", "wallet_pass_revoked", "wallet_handoff_created",
  ];
  check("taxonomy: versioned schema and all GT-09.1 event types exist", EVENT_SCHEMA === "ticketstub.event/1" && typeof EVENT_TAXONOMY_VERSION === "string" && requiredTypes.every((t) => EVENT_TYPES.includes(t)));

  const secret = "sk_live_secret_0123456789abcdef0123456789";
  const barcode = "BARCODE-0123456789ABCDEF0123456789";
  const privUrl = "https://private.example/ticket?token=secret999";
  const sanitized = sanitizeEvent({
    type: "artifact_downloaded",
    fields: { side: "front", context: "editor", method: "download", durationMs: 42, code: secret, prompt: barcode, url: privUrl },
  });
  check("sanitizer: preserves valid timing/stage fields and drops secret-like/URL/unknown fields", !!sanitized && sanitized.fields.durationMs === 42 && sanitized.fields.side === "front" && !("code" in sanitized.fields) && !JSON.stringify(sanitized).includes(secret) && !JSON.stringify(sanitized).includes(barcode) && !JSON.stringify(sanitized).includes(privUrl));

  const ringKey = sanitizeDedupKey(`ring-key-${run}`, { tenantRef: refOf("t1"), projectRef: refOf("p1"), type: "art_applied" });
  const evA = sanitizeEvent({ type: "art_applied", projectRef: refOf("p1"), fields: { version: refOf("v1"), via: "manual", versions: 2 } });
  check("ring: deduplicates identical dedupKey while keeping first accepted event", pushRing(evA, refOf("t1"), ringKey) === true && pushRing(evA, refOf("t1"), ringKey) === false && ringEvents().filter((e) => e.dedupKey === ringKey).length === 1);

  // 2. Live fixture server replay with secrets, failures, retries & dedup
  const A = client();
  const B = client();
  const emailA = `obs-a-${run}@example.com`;
  const emailB = `obs-b-${run}@example.com`;
  await A.signIn(emailA);
  await B.signIn(emailB);

  const sidA = `obs-stub-a-${run}`;
  const sidB = `obs-stub-b-${run}`;
  const t = Date.now() - 60_000;
  await A.api("POST", "/api/wall/sync", { stubs: [stub(sidA, `Show ${barcode}`, t)], deleted: [] });
  await B.api("POST", "/api/wall/sync", { stubs: [stub(sidB, "Other Show", t)], deleted: [] });

  // Intake validation + rejection + research
  const badIntake = await A.api("POST", "/api/research", { url: privUrl }, { "x-request-id": `obs-${run}-bad` });
  const goodSearch = await A.api("POST", "/api/research", { query: "neathack" }, { "x-request-id": `obs-${run}-search` });
  check("intake: validation rejection and search submission both answer cleanly", badIntake.status === 422 && goodSearch.status === 200);

  // Client events + retry deduplication + secret stripping
  const dedupKey = `apply-${run}-v2`;
  const firstApply = await A.api("POST", "/api/events", {
    type: "art_applied",
    project: sidA,
    idempotencyKey: dedupKey,
    fields: { version: `v2-${barcode}`, via: "manual", versions: 2, durationMs: 185, secret, url: privUrl, email: emailA },
  }, { "x-request-id": `obs-${run}-apply` });
  const retryApply = await A.api("POST", "/api/events", {
    type: "art_applied",
    project: sidA,
    idempotencyKey: dedupKey,
    fields: { version: `v2-${barcode}`, via: "manual", versions: 2, durationMs: 185 },
  }, { "x-request-id": `obs-${run}-apply-retry` });
  const otherTenantSameKey = await B.api("POST", "/api/events", {
    type: "art_applied",
    project: sidB,
    idempotencyKey: dedupKey,
    fields: { version: "v2", via: "manual", versions: 2 },
  });
  const badKey = await A.api("POST", "/api/events", {
    type: "art_applied",
    project: sidA,
    idempotencyKey: "bad key with spaces!",
    fields: { version: "v2" },
  });
  check("dedup: accepted action returns deduplicated=false first, true on retry, and is tenant/project scoped", firstApply.status === 200 && firstApply.json?.deduplicated === false && retryApply.status === 200 && retryApply.json?.deduplicated === true && otherTenantSameKey.status === 200 && otherTenantSameKey.json?.deduplicated === false && badKey.status === 400);

  // Additional taxonomy events: research_reviewed, art_regenerated, approval_invalidated, artifact_downloaded
  const rr = await A.api("POST", "/api/events", { type: "research_reviewed", project: sidA, fields: { facts: 4, kept: 3, corrected: 1, durationMs: 90 } });
  const rg = await A.api("POST", "/api/events", { type: "art_regenerated", project: sidA, fields: { via: "sheet", fallback: false, versions: 2, durationMs: 210 } });
  const ai = await A.api("POST", "/api/events", { type: "approval_invalidated", project: sidA, fields: { purpose: "print.compose", approval: `apr_${run}`, stale: true, expired: false } });
  const dl = await A.api("POST", "/api/events", { type: "artifact_downloaded", project: sidA, fields: { side: "front", context: "editor", method: "download", durationMs: 65 } });
  check("taxonomy: browser-reported review, regenerate, approval invalidation, and download events record cleanly", [rr, rg, ai, dl].every((r) => r.status === 200 && r.json?.ok === true));

  // Order retry deduplication via attemptId
  const attemptId = `att_${run}_0123456789abcdef`;
  const ordPayload = { order: { stubIds: [sidA], lines: [{ title: `Show ${barcode}`, material: "digital", finish: "matte", size: "file", totalMinor: 900 }], totalMinor: 900, method: "card" }, attemptId };
  const o1 = await A.api("POST", "/api/orders", ordPayload);
  const o2 = await A.api("POST", "/api/orders", ordPayload);
  check("orders: retry with same attemptId returns same order and deduplicates order_placed event", o1.status === 200 && o2.status === 200 && o1.json?.order?.id === o2.json?.order?.id);

  // Read history & verify no duplicates, no leaks, and access parity
  const histA = await A.api("GET", `/api/events?project=stub:${sidA}`);
  const applyEvents = (histA.json?.events ?? []).filter((e) => e.type === "art_applied");
  const seenTypes = new Set((histA.json?.events ?? []).map((e) => e.type));
  check("history: owner reads deduplicated art_applied and full new taxonomy", histA.status === 200 && applyEvents.length === 1 && ["art_applied", "research_reviewed", "art_regenerated", "approval_invalidated", "artifact_downloaded"].every((t) => seenTypes.has(t)));
  check("redaction: secrets, barcodes, private URLs, emails, and internal dedupKey never appear in /api/events", ![secret, barcode, privUrl, emailA, "dedupKey", dedupKey, `v2-${barcode}`].some((bad) => histA.text.includes(bad)));

  // Cross-account & correlation-ID authority check
  const deniedWithCorr = await B.api("GET", `/api/events?project=stub:${sidA}`, undefined, { "x-request-id": `obs-${run}-apply` });
  const missingProj = await B.api("GET", `/api/events?project=stub:missing-${run}`);
  check("acl: correlation id grants no access; foreign and missing project return identical 404", deniedWithCorr.status === 404 && missingProj.status === 404 && deniedWithCorr.text === missingProj.text);

  // Account deletion removes project ownership -> 404 parity
  await A.api("DELETE", "/api/account", { confirm: emailA });
  const afterDelete = await A.api("GET", `/api/events?project=stub:${sidA}`);
  check("deleted: deleted account's project history is inaccessible (404)", afterDelete.status === 404);

  // Account page renders cleanly with noindex and no secrets
  const acctPage = await B.api("GET", "/account");
  check("ui: /account renders 200 with noindex and zero leaked secrets", acctPage.status === 200 && /noindex/i.test(acctPage.text) && ![secret, barcode, privUrl, emailA].some((bad) => acctPage.text.includes(bad)));

  // Database check: only 1 order_placed for that attemptId's order
  try {
    const db = new DatabaseSync(DB, { readOnly: true });
    const ordRef = refOf(o1.json.order.id);
    const placedRows = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'order_placed' AND json_extract(fields, '$.order') = ?").get(ordRef);
    db.close();
    check("db: single order_placed event row recorded for retried attemptId", Number(placedRows?.n) === 1);
  } catch (e) {
    check("db: inspect events table", false, e.message);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("check-observability crashed:", e);
  process.exit(2);
});
