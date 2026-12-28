import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { APPROVAL_SCHEMA, NOT_AUTHORIZED, bindStub, sha256Hex, signApproval } from "../src/server/approval-token.ts";
import {
  CONSUMER_SKEW_MS,
  ORDER_AUTH_AUDIENCE,
  ORDER_AUTH_FAILURES,
  ORDER_AUTH_NOT_AUTHORIZED,
  ORDER_AUTH_SCHEMA,
  actionIdOf,
  commandHash,
  consumerSignature,
  hashJson,
  orderAuthIdOf,
  signOrderAuthorization,
  termDiffs,
  verifyConsumerSignature,
  verifyOrderAuthorization,
} from "../src/server/order-auth-token.ts";
import { VARIANTS, authorizationGate, variantFor } from "../src/customer/pages/capabilities.ts";
import { verifyOrderAuthorization as referenceVerify } from "../fixtures/order-authorization/verify.mjs";

const KEY = "unit-test-key-not-a-secret-0000000000000000";
const SIGNER = { kid: "order-auth-g1", key: KEY };
const KEYS = { "order-auth-g1": KEY };
const NOW = Date.parse("2026-10-10T12:00:00.000Z");
const h = (s) => sha256Hex(s);
const terms = () => ({
  orderRef: "ord_unit_0001",
  sku: null,
  options: { variantId: "print.classic.matte", material: "print", finish: "matte", size: "classic", quantity: 1 },
  quote: { id: "qt_unit_1", amountMinor: 5500, currency: "USD" },
  destination: { ref: "dst_unit_0001", digest: h("dest") },
  design: { versionId: "v1", designHash: h("d"), artHash: h("a"), factsHash: h("f"), compositionHash: h("c") },
  approvalId: "apr_unit_1",
  capabilityVersion: "2026-10-11.1",
});
const record = (over = {}, t = terms(), provider = "sandbox") => ({
  schema: ORDER_AUTH_SCHEMA, id: "oau_unit_1", issuer: "ticketstub", audience: ORDER_AUTH_AUDIENCE, tenant: { id: "t1" }, project: { kind: "stub", id: "s1" }, actor: { kind: "account", id: "t1" },
  action: "fulfillment.submit", provider, actionId: actionIdOf("t1", { kind: "stub", id: "s1" }, "fulfillment.submit", t.orderRef), command: { name: "submit_order", hash: commandHash("fulfillment.submit", provider, t) },
  terms: t, approval: { id: t.approvalId, purpose: "print.compose" }, idempotencyKey: "issue_unit_0001", membershipRevision: 2, notAuthorizes: ORDER_AUTH_NOT_AUTHORIZED,
  environment: "development", mode: "sandbox", issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 15 * 60_000).toISOString(), ...over,
});
const expect = (over = {}) => ({ tenant: "t1", project: { kind: "stub", id: "s1" }, action: "fulfillment.submit", provider: "sandbox", terms: terms(), ...over });
const live = { known: true, revoked: false, superseded: false, approval: "active", membershipRevision: 2, capabilityVersion: "2026-10-11.1", orderable: true, claim: null };
const token = signOrderAuthorization(record(), SIGNER);
const reason = (tok, e = expect(), state = live, intent = "verify", now = NOW + 60_000) => {
  const r = verifyOrderAuthorization(tok, KEYS, e, now, state, intent);
  return r.ok ? "ok" : r.reason;
};

test("the action id is stable across renewals of one order and differs per order, tenant and project", () => {
  const p = { kind: "stub", id: "s1" };
  const a = actionIdOf("t1", p, "fulfillment.submit", "ord_1");
  assert.equal(a, actionIdOf("t1", p, "fulfillment.submit", "ord_1"));
  assert.notEqual(a, actionIdOf("t1", p, "fulfillment.submit", "ord_2"));
  assert.notEqual(a, actionIdOf("t2", p, "fulfillment.submit", "ord_1"));
  assert.notEqual(a, actionIdOf("t1", { kind: "stub", id: "s2" }, "fulfillment.submit", "ord_1"));
  assert.match(a, /^act_[a-f0-9]{32}$/);
  // a renewal with a new amount and destination keeps the action, but not the command
  const t2 = { ...terms(), quote: { id: "qt_unit_1", amountMinor: 6000, currency: "USD" }, destination: { ref: "dst_other_01", digest: h("other") } };
  assert.equal(actionIdOf("t1", p, "fulfillment.submit", t2.orderRef), actionIdOf("t1", p, "fulfillment.submit", terms().orderRef));
  assert.notEqual(commandHash("fulfillment.submit", "sandbox", t2), commandHash("fulfillment.submit", "sandbox", terms()));
});

test("the command hash covers the action, the provider and every term", () => {
  const base = commandHash("fulfillment.submit", "sandbox", terms());
  const changes = [
    (t) => (t.orderRef = "ord_other_01"), (t) => (t.sku = "SKU-1"), (t) => (t.options.quantity = 2), (t) => (t.options.size = "stamp"), (t) => (t.quote.amountMinor += 1),
    (t) => (t.quote.currency = "EUR"), (t) => (t.quote.id = "qt_x"), (t) => (t.destination.ref = "dst_x_0001"), (t) => (t.destination.digest = h("x")), (t) => (t.design.artHash = h("y")),
    (t) => (t.design.versionId = "v2"), (t) => (t.approvalId = "apr_x"), (t) => (t.capabilityVersion = "x"),
  ];
  for (const fn of changes) {
    const t = terms();
    fn(t);
    assert.notEqual(commandHash("fulfillment.submit", "sandbox", t), base);
  }
  assert.notEqual(commandHash("fulfillment.submit", "prodigi", terms()), base);
  assert.notEqual(commandHash("fulfillment.cancel", "sandbox", terms()), base);
  assert.equal(hashJson({ b: 1, a: 2 }), hashJson({ a: 2, b: 1 }));
});

test("term differences are named by path and never carry values", () => {
  const t = terms();
  t.quote.amountMinor = 1;
  t.design.artHash = h("secret-looking-value");
  const d = termDiffs(t, terms());
  assert.deepEqual(d.sort(), ["design.artHash", "quote.amountMinor"]);
  assert.ok(!JSON.stringify(d).includes("secret-looking-value"));
  assert.deepEqual(termDiffs(terms(), terms()), []);
  assert.deepEqual(termDiffs({ a: 1 }, { b: 1 }).sort(), ["a", "b"]);
});

test("the verifier checks in order: shape, forged, version, scope, terms, revoked, expired, approval, stale, gate, claim", () => {
  assert.equal(reason(token), "ok");
  assert.equal(reason("nope"), "unknown");
  assert.equal(reason(token.slice(0, -3) + "AAA"), "forged");
  assert.equal(reason(signOrderAuthorization(record(), { kid: "order-auth-g1", key: "another-key-0000000000000000000000000" })), "forged");
  assert.equal(reason(signOrderAuthorization(record({ schema: "ticketstub.order-authorization/2" }), SIGNER)), "unsupported_version");
  assert.equal(reason(signOrderAuthorization(record({ audience: "other" }), SIGNER)), "unknown");
  assert.equal(reason(token, expect({ tenant: "t2" })), "wrong_scope");
  assert.equal(reason(token, expect({ project: { kind: "stub", id: "s2" } })), "wrong_scope");
  assert.equal(reason(token, expect({ provider: "prodigi" })), "wrong_scope");
  assert.equal(reason(token, expect({ action: "fulfillment.cancel" })), "wrong_scope");
  const t = terms();
  t.quote.amountMinor = 5501;
  assert.equal(reason(token, expect({ terms: t })), "changed_terms");
  // scope beats terms; terms beat revoked; revoked beats expired; expired beats the approval; the approval beats stale; stale beats the gate
  assert.equal(reason(token, expect({ tenant: "t2", terms: t }), { ...live, revoked: true }), "wrong_scope");
  assert.equal(reason(token, expect({ terms: t }), { ...live, revoked: true }), "changed_terms");
  assert.equal(reason(token, expect(), { ...live, revoked: true }, "verify", NOW + 20 * 60_000), "revoked");
  assert.equal(reason(token, expect(), { ...live, approval: "revoked" }, "verify", NOW + 20 * 60_000), "expired");
  assert.equal(reason(token, expect(), { ...live, approval: "stale", superseded: true }), "stale_approval");
  assert.equal(reason(token, expect(), { ...live, superseded: true, orderable: false }), "stale");
  assert.equal(reason(token, expect(), { ...live, membershipRevision: 3 }), "stale");
  assert.equal(reason(token, expect(), { ...live, capabilityVersion: "next" }), "stale");
  assert.equal(reason(token, expect(), { ...live, orderable: false }), "not_orderable");
  assert.equal(reason(token, expect(), { ...live, known: false }), "unknown");
});

test("claims: verify refuses any claim, claim allows only the same key, revalidate needs the committed reference", () => {
  const mine = { ...live, claim: { reference: "clm_1", keyMatches: true } };
  const other = { ...live, claim: { reference: "clm_1", keyMatches: false } };
  assert.equal(reason(token, expect(), mine, "verify"), "already_claimed");
  assert.equal(reason(token, expect(), mine, "claim"), "ok");
  assert.equal(reason(token, expect(), other, "claim"), "already_claimed");
  assert.equal(reason(token, expect({ claimReference: "clm_1" }), mine, "revalidate"), "ok");
  assert.equal(reason(token, expect({ claimReference: "clm_2" }), mine, "revalidate"), "not_claimed");
  assert.equal(reason(token, expect({ claimReference: "clm_1" }), live, "revalidate"), "not_claimed");
  // authority lapses after the claim: every dispatch-time check still applies
  assert.equal(reason(token, expect({ claimReference: "clm_1" }), { ...mine, revoked: true }, "revalidate"), "revoked");
  assert.equal(reason(token, expect({ claimReference: "clm_1" }), { ...mine, approval: "revoked" }, "revalidate"), "stale_approval");
  assert.equal(reason(token, expect({ claimReference: "clm_1" }), mine, "revalidate", NOW + 16 * 60_000), "expired");
  assert.equal(reason(token, expect(), mine, "claim", NOW + 16 * 60_000), "expired");
});

test("the reference verifier in fixtures agrees with the server verifier on every state it can be put in", () => {
  const states = [live, { ...live, revoked: true }, { ...live, approval: "stale" }, { ...live, superseded: true }, { ...live, orderable: false }, { ...live, known: false }, { ...live, claim: { reference: "clm_1", keyMatches: true } }, { ...live, claim: { reference: "clm_1", keyMatches: false } }];
  const t = terms();
  t.options.quantity = 9;
  for (const state of states) {
    for (const intent of ["verify", "claim", "revalidate"]) {
      for (const [tok, e] of [[token, expect({ claimReference: "clm_1" })], [token, expect({ terms: t })], ["nope", expect()]]) {
        for (const at of [NOW + 60_000, NOW + 20 * 60_000]) {
          const a = verifyOrderAuthorization(tok, KEYS, e, at, state, intent);
          const b = referenceVerify(tok, KEYS, e, { now: at, state, intent });
          assert.equal(a.ok, b.ok);
          if (!a.ok) assert.deepEqual([a.reason, a.fields], [b.reason, b.fields]);
        }
      }
    }
  }
});

test("an approval token is never an authorization, and an authorization is never an approval", () => {
  const stub = {
    event: { title: "T" }, versions: [{ id: "v1", edition: "classic", art: { kind: "procedural", seed: 1 } }], currentVersionId: "v1",
    personal: { titleFont: 0, titleColor: "#000", foilTitle: false, hiddenFields: [] }, material: "print", finish: "matte",
  };
  const binding = bindStub(stub, "classic", { hash: h("art"), source: "ref" });
  const approval = signApproval(
    { schema: APPROVAL_SCHEMA, id: "apr_unit_1", issuer: "ticketstub", tenant: { id: "t1" }, project: { kind: "stub", id: "s1" }, purpose: "print.compose", actor: { kind: "account", id: "t1" }, binding, membershipRevision: 2, notAuthorizes: NOT_AUTHORIZED, environment: "development", mode: "sandbox", issuedAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 3600_000).toISOString() },
    SIGNER,
  );
  assert.equal(reason(approval), "unknown"); // same key and kid, same shape of token, different type: never accepted
  assert.equal(orderAuthIdOf(approval), null);
  assert.equal(orderAuthIdOf(token), "oau_unit_1");
  assert.ok(ORDER_AUTH_NOT_AUTHORIZED.includes("payment") && ORDER_AUTH_NOT_AUTHORIZED.includes("destination_change"));
});

test("every failure reason is reachable and listed", () => {
  const reached = new Set();
  const add = (r) => r !== "ok" && reached.add(r);
  add(reason("nope")); add(reason(token.slice(0, -3) + "AAA")); add(reason(signOrderAuthorization(record({ schema: "x/2" }), SIGNER))); add(reason(token, expect({ tenant: "t9" })));
  add(reason(token, expect({ terms: { ...terms(), sku: "S" } }))); add(reason(token, expect(), { ...live, revoked: true })); add(reason(token, expect(), live, "verify", NOW + 99 * 60_000));
  add(reason(token, expect(), { ...live, approval: "revoked" })); add(reason(token, expect(), { ...live, superseded: true })); add(reason(token, expect(), { ...live, orderable: false }));
  add(reason(token, expect(), { ...live, claim: { reference: "c", keyMatches: true } })); add(reason(token, expect({ claimReference: "c" }), live, "revalidate"));
  add(reason(token, expect(), live, "verify", Number.NaN));
  // idempotency_conflict is the issuer's: one key bound to two authorizations. It is not a property of one token.
  const issuerOnly = new Set(["idempotency_conflict"]);
  assert.deepEqual(ORDER_AUTH_FAILURES.filter((r) => !reached.has(r) && !issuerOnly.has(r)), []);
});

test("a clock that is not a finite number above zero is invalid_clock, before anything else is judged", () => {
  for (const now of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0, String(NOW), null, {}, [NOW]]) {
    assert.equal(reason(token, expect(), live, "verify", now), "invalid_clock");
    assert.equal(referenceVerify(token, KEY, expect(), { now, state: live }).reason, "invalid_clock");
  }
  assert.equal(reason("junk", expect(), undefined, "verify", Number.NaN), "invalid_clock");
  // The defect this closes: an expired authorization must not verify when the clock is bad.
  assert.equal(reason(token, expect(), live, "verify", NOW + 99 * 60_000), "expired");
});

test("consumer request signing: method, path, body and time are all covered", () => {
  const key = "consumer-test-key-not-a-secret-00000000000";
  const body = JSON.stringify({ a: 1 });
  const ts = NOW;
  const sig = consumerSignature(key, ts, "POST", "/api/order-authorizations/claim", body);
  const ok = (over = {}) => verifyConsumerSignature(key, { timestamp: String(ts), signature: sig, ...over }, "POST", "/api/order-authorizations/claim", body, NOW + 1000);
  assert.equal(ok(), true);
  assert.equal(verifyConsumerSignature(key, { timestamp: String(ts), signature: sig }, "POST", "/api/order-authorizations/verify", body, NOW), false);
  assert.equal(verifyConsumerSignature(key, { timestamp: String(ts), signature: sig }, "GET", "/api/order-authorizations/claim", body, NOW), false);
  assert.equal(verifyConsumerSignature(key, { timestamp: String(ts), signature: sig }, "POST", "/api/order-authorizations/claim", `${body} `, NOW), false);
  assert.equal(verifyConsumerSignature("another-consumer-key-0000000000000000", { timestamp: String(ts), signature: sig }, "POST", "/api/order-authorizations/claim", body, NOW), false);
  assert.equal(verifyConsumerSignature(key, { timestamp: String(ts), signature: sig }, "POST", "/api/order-authorizations/claim", body, NOW + CONSUMER_SKEW_MS + 1), false);
  assert.equal(verifyConsumerSignature(key, { timestamp: String(ts), signature: sig }, "POST", "/api/order-authorizations/claim", body, NOW - CONSUMER_SKEW_MS - 1), false);
  assert.equal(ok({ timestamp: String(ts + 1) }), false);
  assert.equal(ok({ timestamp: null }), false);
  assert.equal(ok({ signature: null }), false);
  assert.equal(ok({ signature: "zz".repeat(32) }), false);
  assert.equal(ok({ signature: sig.slice(0, 62) }), false);
});

test("the authorization gate: preview never passes in live, unavailable never passes, sandbox only outside live, no SKU means no real provider", () => {
  const digitalMatte = variantFor("digital", "file", "matte");
  const printMatte = variantFor("print", "classic", "matte");
  const printHolo = variantFor("print", "classic", "holo");
  assert.equal(digitalMatte.status, "orderable");
  assert.equal(printMatte.status, "preview");
  assert.equal(printHolo.status, "unavailable");
  assert.deepEqual(authorizationGate(digitalMatte, "sandbox", "demo"), { ok: true, sku: null });
  assert.deepEqual(authorizationGate(printMatte, "sandbox", "demo"), { ok: true, sku: null }); // a sandbox fixture, never a real order
  assert.equal(authorizationGate(printMatte, "sandbox", "live").ok, false);
  assert.equal(authorizationGate(printHolo, "sandbox", "demo").ok, false);
  assert.equal(authorizationGate(undefined, "sandbox", "demo").ok, false);
  for (const v of VARIANTS) {
    for (const mode of ["demo", "live"]) assert.equal(authorizationGate(v, "prodigi", mode).ok, false, `${v.id} must not be authorizable for prodigi while no SKU is confirmed`);
    assert.equal(authorizationGate(v, "sandbox", "live").ok, false, `${v.id}: nothing is issuable in live mode yet`);
  }
  // once a variant is confirmed (a SKU, a supplier, status orderable), a live authorization for that supplier becomes possible, for that supplier only
  const confirmed = { ...digitalMatte, supplier: "Prodigi", sku: "GLOBAL-FOO-1", status: "orderable" };
  assert.deepEqual(authorizationGate(confirmed, "prodigi", "live"), { ok: true, sku: "GLOBAL-FOO-1" });
  assert.equal(authorizationGate(confirmed, "prodigi", "demo").ok, false);
  assert.equal(authorizationGate(confirmed, "sandbox", "live").ok, false);
  assert.equal(authorizationGate({ ...confirmed, supplier: "SomeoneElse" }, "prodigi", "live").ok, false);
});

// readConsumerJson lives in a server module (server-only, "@/" aliases, TypeScript parameter properties), so this loads the real
// source under plain Node with a resolve/load hook: no mocks, only module resolution and type stripping.
async function loadReader() {
  const { register } = await import("node:module");
  const hook = `
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = ${JSON.stringify(`${process.cwd()}/src/`)};
export async function load(url, ctx, next) {
  if (url.startsWith("file:") && url.endsWith(".ts")) return { format: "module", source: (await import("node:module")).stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8"), { mode: "transform" }), shortCircuit: true };
  return next(url, ctx);
}
export async function resolve(spec, ctx, next) {
  if (spec === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
  if (spec === "next/server") return next("next/server.js", ctx);
  let p = null;
  if (spec.startsWith("@/")) p = root + spec.slice(2);
  else if (spec.startsWith(".") && ctx.parentURL?.startsWith("file:")) p = fileURLToPath(new URL(spec, ctx.parentURL));
  if (p) for (const c of [p + ".ts", p + ".tsx", p + "/index.ts"]) if (existsSync(c)) return next(pathToFileURL(c).href, ctx);
  return next(spec, ctx);
}`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
  return import("../src/server/order-authorization.ts");
}

test("readConsumerJson bounds the body in UTF-8 bytes before parsing or verifying the signature, and keeps the signed raw text", async () => {
  const { readConsumerJson } = await loadReader();
  const key = "consumer-reader-key-not-a-secret-0000000000";
  const saved = { k: process.env.ORDER_AUTH_CONSUMER_KEY, c: process.env.CONTEXT_SECRET };
  process.env.ORDER_AUTH_CONSUMER_KEY = key;
  delete process.env.CONTEXT_SECRET;
  const path = "/api/order-authorizations/verify";
  const enc = new TextEncoder();
  // `chunks` of bytes with no Content-Length (a stream body), unless `headers` supplies one.
  const stream = (bytes, size = 1024) => {
    let i = 0;
    const s = { pulled: 0 };
    const body = new ReadableStream({
      pull(c) {
        if (i >= bytes.length) return c.close();
        s.pulled += 1;
        c.enqueue(bytes.slice(i, (i += size)));
      },
    });
    return { body, s };
  };
  const call = (text, max, { sign = true, headers = {}, chunked = false } = {}) => {
    const bytes = enc.encode(text);
    const ts = Date.now();
    const h = { ...(sign ? { "x-ticketstub-consumer-timestamp": String(ts), "x-ticketstub-consumer-signature": consumerSignature(key, ts, "POST", path, text) } : {}), ...headers };
    const init = chunked ? { ...(() => { const { body } = stream(bytes, 7); return { body }; })(), duplex: "half" } : { body: bytes };
    return readConsumerJson(new Request(`http://localhost${path}`, { method: "POST", headers: h, ...init }), max);
  };
  const tooLarge = (e) => e?.status === 413 && e.code === "too_large" && e.message === "That's too much to send in one go.";
  const padded = (bytes, ch = "a") => {
    const base = '{"a":""}'.length;
    const n = bytes - base;
    return `{"a":"${ch.repeat(n)}"}`;
  };
  try {
    // exact boundary: accepted, and the parsed value comes from the signed text
    const exact = padded(200);
    assert.equal(enc.encode(exact).length, 200);
    assert.deepEqual(await call(exact, 200), JSON.parse(exact));
    assert.deepEqual(await call(exact, 200, { chunked: true }), JSON.parse(exact), "absent Content-Length, streamed in small chunks");
    // one byte over: 413, with and without a Content-Length header
    await assert.rejects(call(padded(201), 200), tooLarge);
    await assert.rejects(call(padded(201), 200, { chunked: true }), tooLarge);
    // multibyte: the string is short in UTF-16 units but over the cap in bytes (2-, 3- and 4-byte characters)
    for (const ch of ["é", "€", "😀"]) {
      const per = enc.encode(ch).length;
      const text = `{"a":"${ch.repeat(Math.floor(192 / per))}"}`;
      assert.ok(enc.encode(text).length <= 200 && enc.encode(text).length > 200 - per, `${ch}: fills the cap in bytes without passing it`);
      const over = `{"a":"${ch.repeat(Math.floor(200 / per) + 1)}"}`;
      assert.ok(over.length <= 200 && enc.encode(over).length > 200, `${ch}: short as a JS string, long in bytes`);
      await assert.rejects(call(over, 200), tooLarge);
      await assert.rejects(call(over, 200, { chunked: true }), tooLarge);
      assert.deepEqual(await call(text, 200), JSON.parse(text), "multibyte body within the cap still verifies against its raw text");
      assert.deepEqual(await call(text, 200, { chunked: true }), JSON.parse(text));
    }
    // an understated Content-Length can't widen the cap
    await assert.rejects(call(padded(500), 200, { headers: { "content-length": "10" }, chunked: true }), tooLarge);
    // an overstated one is refused up front
    await assert.rejects(call(padded(50), 200, { headers: { "content-length": "201" } }), tooLarge);
    // the size check comes before the signature check: an unsigned oversized body is 413, not 401
    await assert.rejects(call(padded(201), 200, { sign: false }), tooLarge);
    // overflow stops reading: a long stream is cancelled after the cap, not drained
    const long = stream(enc.encode("x".repeat(1_000_000)), 100);
    await assert.rejects(readConsumerJson(new Request(`http://localhost${path}`, { method: "POST", body: long.body, duplex: "half", headers: { "x-ticketstub-consumer-timestamp": "1", "x-ticketstub-consumer-signature": "00" } }), 200), tooLarge);
    assert.ok(long.s.pulled < 20, `stream was cancelled early (pulled ${long.s.pulled} chunks)`);
    // within the cap the existing semantics hold: unsigned 401, tampered text 401, unparseable 400, empty 400
    await assert.rejects(call(padded(100), 200, { sign: false }), (e) => e.status === 401 && e.code === "consumer_unauthorized");
    await assert.rejects(call("not json", 200), (e) => e.status === 400 && e.code === "bad_json");
    await assert.rejects(call("", 200), (e) => e.status === 400 && e.code === "bad_json");
    const ts = Date.now();
    await assert.rejects(
      readConsumerJson(new Request(`http://localhost${path}`, { method: "POST", body: padded(100, "b"), headers: { "x-ticketstub-consumer-timestamp": String(ts), "x-ticketstub-consumer-signature": consumerSignature(key, ts, "POST", path, padded(100)) } }), 200),
      (e) => e.status === 401,
    );
  } finally {
    if (saved.k === undefined) delete process.env.ORDER_AUTH_CONSUMER_KEY; else process.env.ORDER_AUTH_CONSUMER_KEY = saved.k;
    if (saved.c !== undefined) process.env.CONTEXT_SECRET = saved.c;
  }
});

// ---- ORDER_AUTH_SIGNING_KEYS (integration-evals decision 0003 K4): the real env binding, loaded through the same hook.
const b64k = () => randomBytes(32).toString("base64url");
const keyset = (...keys) => JSON.stringify({ v: 1, keys });
const entry = (kid, key, over = {}) => ({ kid, state: "active", activatedAt: new Date(Date.now() - 3600_000).toISOString(), key, ...over });
async function withEnv(env, fn) {
  const names = ["TICKETSTUB_RUNTIME_MODE", "ORDER_AUTH_SIGNING_KEYS", "APPROVAL_SIGNING_KEYS", "CONTEXT_SECRET", "ORDER_AUTH_CONSUMER_KEY"];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  for (const n of names) if (env[n] === undefined) delete process.env[n]; else process.env[n] = env[n];
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try {
    await loadReader(); // registers the hook
    return await fn(await import("../src/server/signing-keys.ts"), errors);
  } finally {
    console.error = origError;
    for (const n of names) if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n];
  }
}

test("order authorizations sign with the active ORDER_AUTH_SIGNING_KEYS kid; a retired key verifies for 15 minutes, an unknown kid never", async () => {
  const [k1, k2] = [b64k(), b64k()];
  const now = Date.now();
  const set = keyset(entry("order-auth-g2", k2, { activatedAt: new Date(now - 60_000).toISOString() }), entry("order-auth-g1", k1, { state: "retired", activatedAt: new Date(now - 90 * 86400_000).toISOString(), retiredAt: new Date(now - 60_000).toISOString() }));
  await withEnv({ TICKETSTUB_RUNTIME_MODE: "live", ORDER_AUTH_SIGNING_KEYS: set }, async ({ orderAuthKeyring, requireOrderAuthKeyring }) => {
    const kr = requireOrderAuthKeyring();
    assert.equal(kr.mode, "live");
    assert.equal(kr.signer().kid, "order-auth-g2");
    const keys = (kid) => orderAuthKeyring().lookup(kid, now);
    const fresh = signOrderAuthorization(record(), kr.signer());
    assert.equal(JSON.parse(Buffer.from(fresh.split(".")[0], "base64url").toString()).kid, "order-auth-g2");
    assert.equal(verifyOrderAuthorization(fresh, keys, expect(), NOW + 60_000).ok, true);
    const old = signOrderAuthorization(record(), { kid: "order-auth-g1", key: Buffer.from(k1, "base64url") });
    assert.equal(verifyOrderAuthorization(old, keys, expect(), NOW + 60_000).ok, true, "the retired key still verifies inside retention");
    const end = now - 60_000 + 15 * 60_000 + 5 * 60_000; // retiredAt + 15 min TTL + 5 min skew
    assert.ok(kr.lookup("order-auth-g1", end - 1));
    assert.equal(kr.lookup("order-auth-g1", end), null, "past retention the retired key verifies nothing");
    assert.equal(verifyOrderAuthorization(signOrderAuthorization(record(), { kid: "order-auth-g7", key: Buffer.from(k2, "base64url") }), keys, expect(), NOW + 60_000).reason, "forged", "unknown kid");
  });
});

test("no key confusion: CONTEXT_SECRET, the approval keys and the consumer key never sign or verify an order authorization", async () => {
  const ctx = randomBytes(32).toString("base64url");
  const consumer = randomBytes(32).toString("base64url");
  const k = b64k();
  const ak = b64k();
  const base = { TICKETSTUB_RUNTIME_MODE: "live", CONTEXT_SECRET: ctx, ORDER_AUTH_CONSUMER_KEY: consumer, APPROVAL_SIGNING_KEYS: keyset(entry("approval-g1", ak)) };
  await withEnv({ ...base, ORDER_AUTH_SIGNING_KEYS: keyset(entry("order-auth-g1", k)) }, async ({ orderAuthKeyring, approvalKeyring }) => {
    const kr = orderAuthKeyring();
    const keys = (kid) => kr.lookup(kid);
    for (const wrong of [ctx, Buffer.from(ak, "base64url"), consumer]) assert.equal(verifyOrderAuthorization(signOrderAuthorization(record(), { kid: "order-auth-g1", key: wrong }), keys, expect(), NOW + 60_000).reason, "forged");
    // An approval signed under the approval keyring never reads as an order authorization, and vice versa.
    assert.equal(verifyOrderAuthorization(signOrderAuthorization(record(), kr.signer()), (kid) => approvalKeyring().lookup(kid), expect(), NOW + 60_000).reason, "forged");
  });
  // A key set that reuses another secret's bytes is refused outright (fail closed), whichever secret it copies.
  for (const reused of [Buffer.from(ctx).toString("base64url"), Buffer.from(consumer).toString("base64url"), ak]) {
    await withEnv({ ...base, ORDER_AUTH_SIGNING_KEYS: keyset(entry("order-auth-g1", reused)) }, async ({ orderAuthKeyring, requireOrderAuthKeyring }, errors) => {
      assert.equal(orderAuthKeyring(), null);
      assert.throws(() => requireOrderAuthKeyring(), (e) => e.status === 503 && e.code === "signing_unavailable");
      assert.ok(errors.every((line) => !line.includes(reused) && !line.includes(ctx)));
    });
  }
});

test("ORDER_AUTH_SIGNING_KEYS fails closed in live mode when unset or invalid, and falls back to a per-process key elsewhere", async () => {
  for (const raw of [undefined, "", "{nope", keyset(entry("order-auth-g1", "c2hvcnQ"))]) {
    await withEnv({ TICKETSTUB_RUNTIME_MODE: "live", ORDER_AUTH_SIGNING_KEYS: raw }, async ({ orderAuthKeyring, requireOrderAuthKeyring }, errors) => {
      assert.equal(orderAuthKeyring(), null);
      assert.throws(() => requireOrderAuthKeyring(), (e) => e.status === 503 && e.code === "signing_unavailable" && !/c2hvcnQ/.test(e.message));
      assert.ok(errors.every((line) => /^\[signing-keys\] ORDER_AUTH_SIGNING_KEYS unavailable: [a-z_]+$/.test(line)), errors.join("\n"));
    });
  }
  await withEnv({}, async ({ orderAuthKeyring, approvalKeyring }) => {
    const a = orderAuthKeyring();
    assert.equal(a.mode, "sandbox");
    assert.equal(a.signer().kid, "sandbox");
    assert.ok(a.signer().key.equals(orderAuthKeyring().signer().key), "the fallback key is stable for the process");
    assert.ok(!a.signer().key.equals(approvalKeyring().signer().key), "each class has its own fallback key");
  });
  // Invalid outside live mode is still refused: a misconfigured secret is never silently replaced.
  await withEnv({ ORDER_AUTH_SIGNING_KEYS: "{nope" }, async ({ orderAuthKeyring }) => assert.equal(orderAuthKeyring(), null));
});

// ---- Review fixes (#76 review M1, L3, N2)
import { withSigningEnv } from "./lib/load-server.mjs";

test("M1: the same string pasted into ORDER_AUTH_SIGNING_KEYS and CONTEXT_SECRET, ORDER_AUTH_CONSUMER_KEY or APPROVAL_SIGNING_KEYS is refused", async () => {
  const s = b64k();
  for (const [label, env] of [
    ["CONTEXT_SECRET", { CONTEXT_SECRET: s }],
    ["ORDER_AUTH_CONSUMER_KEY", { ORDER_AUTH_CONSUMER_KEY: s }],
    ["APPROVAL_SIGNING_KEYS", { APPROVAL_SIGNING_KEYS: keyset(entry("approval-g1", s)) }],
  ]) {
    await withSigningEnv({ TICKETSTUB_RUNTIME_MODE: "live", ORDER_AUTH_SIGNING_KEYS: keyset(entry("order-auth-g1", s)), ...env }, async ({ orderAuthKeyring, approvalKeyring }, lines) => {
      assert.equal(orderAuthKeyring(), null, `${label} reused as an order-authorization key must be refused`);
      if (label === "APPROVAL_SIGNING_KEYS") assert.equal(approvalKeyring(), null, "and the approval set refuses the order key in turn");
      assert.ok(lines.every((l) => !l.includes(s)));
    });
  }
  await withSigningEnv({ TICKETSTUB_RUNTIME_MODE: "live", ORDER_AUTH_SIGNING_KEYS: keyset(entry("order-auth-g1", b64k())), APPROVAL_SIGNING_KEYS: keyset(entry("approval-g1", b64k())), CONTEXT_SECRET: b64k(), ORDER_AUTH_CONSUMER_KEY: b64k() }, async ({ orderAuthKeyring, approvalKeyring }) => {
    assert.equal(orderAuthKeyring()?.mode, "live");
    assert.equal(approvalKeyring()?.mode, "live");
  });
});

test("L3: a production build outside live runtime warns once when it falls back to a per-process order-authorization key", async () => {
  await withSigningEnv({ NODE_ENV: "production" }, async ({ orderAuthKeyring }, lines) => {
    assert.equal(orderAuthKeyring().signer().kid, "sandbox");
    orderAuthKeyring();
    assert.equal(lines.filter((l) => l.includes("ORDER_AUTH_SIGNING_KEYS") && /not "live" in a production build/.test(l)).length, 1, lines.join("\n"));
  });
});

test("N2: a retired order-authorization key refuses signing after its retirement plus skew", async () => {
  const [k1, k2] = [b64k(), b64k()];
  const retiredAt = NOW - 60_000;
  const set = keyset(entry("order-auth-g2", k2, { activatedAt: new Date(retiredAt).toISOString() }), entry("order-auth-g1", k1, { state: "retired", activatedAt: new Date(NOW - 86400_000).toISOString(), retiredAt: new Date(retiredAt).toISOString() }));
  await withSigningEnv({ TICKETSTUB_RUNTIME_MODE: "live", ORDER_AUTH_SIGNING_KEYS: set }, async ({ orderAuthKeyring }) => {
    const kr = orderAuthKeyring();
    const keys = (kid, issuedAt) => kr.lookup(kid, NOW + 60_000, issuedAt);
    const old = { kid: "order-auth-g1", key: Buffer.from(k1, "base64url") };
    const at = (issued) => signOrderAuthorization(record({ issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + 15 * 60_000).toISOString() }), old, issued);
    assert.equal(verifyOrderAuthorization(at(retiredAt - 60_000), keys, expect(), NOW + 60_000).ok, true, "issued before retirement");
    assert.equal(verifyOrderAuthorization(at(retiredAt + 5 * 60_000), keys, expect(), NOW + 60_000).ok, true, "inside the skew");
    assert.equal(verifyOrderAuthorization(at(retiredAt + 5 * 60_000 + 1), keys, expect(), NOW + 60_000).reason, "forged", "issued after retirement");
  });
});

test("re-review nit: ORDER_AUTH_CONSUMER_KEY equal to CONTEXT_SECRET, as the same string or either's base64url, turns the consumer port off", async () => {
  const { readConsumerJson } = await loadReader();
  const { secretsCollide } = await import("../src/server/keyring.ts");
  const s = b64k();
  assert.equal(secretsCollide(s, s), true);
  assert.equal(secretsCollide(s, Buffer.from(s).toString("base64url")), true);
  assert.equal(secretsCollide(Buffer.from(s).toString("base64url"), s), true);
  assert.equal(secretsCollide(s, b64k()), false);
  const req = () => new Request("http://localhost/api/order-authorizations/verify", { method: "POST", body: "{}" });
  const saved = { k: process.env.ORDER_AUTH_CONSUMER_KEY, c: process.env.CONTEXT_SECRET };
  try {
    for (const [consumer, ctx] of [[s, s], [s, Buffer.from(s).toString("base64url")], [Buffer.from(s).toString("base64url"), s]]) {
      process.env.ORDER_AUTH_CONSUMER_KEY = consumer;
      process.env.CONTEXT_SECRET = ctx;
      await assert.rejects(readConsumerJson(req(), 1000), (e) => e.status === 503 && e.code === "consumer_unavailable");
    }
    process.env.ORDER_AUTH_CONSUMER_KEY = s;
    process.env.CONTEXT_SECRET = b64k();
    await assert.rejects(readConsumerJson(req(), 1000), (e) => e.status === 401, "a distinct pair reaches signature checking");
  } finally {
    if (saved.k === undefined) delete process.env.ORDER_AUTH_CONSUMER_KEY; else process.env.ORDER_AUTH_CONSUMER_KEY = saved.k;
    if (saved.c === undefined) delete process.env.CONTEXT_SECRET; else process.env.CONTEXT_SECRET = saved.c;
  }
});

// ---- GT-07.4 / GT-07.5 client/flow authorization binding, denial refusal & digital vs physical handoff UX

import vm from "node:vm";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import "./analytics-hooks.mjs";

const commerce = await import("../src/customer/pages/commerce.ts");
const capabilities = await import("../src/customer/pages/capabilities.ts");
const fx = await import("../src/customer/studio/facts/corrections.ts");
const types = await import("../src/customer/studio/types.ts");
const { PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");
const messages = await import("../src/customer/feedback-messages/messages.ts");

function createUiHookHost() {
  let index = 0;
  let dirty = false;
  const cells = [];
  const effects = [];
  const react = {
    useState(initial) {
      const i = index++;
      if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], (next) => { cells[i] = typeof next === "function" ? next(cells[i]) : next; dirty = true; }];
    },
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) {
      const i = index++;
      const prev = cells[i];
      if (!prev || !deps || deps.some((v, j) => prev.deps?.[j] !== v)) {
        effects.push(() => { prev?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; });
      }
    },
  };
  const renderWith = (fn) => {
    let tree;
    do {
      dirty = false;
      index = 0;
      tree = fn();
      effects.splice(0).forEach((eff) => eff());
    } while (dirty);
    return tree;
  };
  return { react, renderWith };
}

function uiDescendants(node) {
  if (Array.isArray(node)) return node.flatMap(uiDescendants);
  if (!node || typeof node !== "object") return [];
  return [node, ...uiDescendants(node.props?.children)];
}

function nodeText(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (node && typeof node === "object" && node.props) return nodeText(node.props.children);
  return "";
}

test("commerce helpers: sha256HexUtf8, buildOrderDestination, handoffSummaryFor and boundAuthorizationMatches", () => {
  for (const sample of ["", "hello", "ticketstub:handoff:digital_delivery:stub-1", "Café €10 🎟️"]) {
    assert.equal(commerce.sha256HexUtf8(sample), createHash("sha256").update(sample, "utf8").digest("hex"));
  }

  const digDest = commerce.buildOrderDestination("stub 1/a", "digital", "matte", "file");
  const phyDest = commerce.buildOrderDestination("stub 1/a", "print", "matte", "classic");
  assert.match(digDest.ref, /^dst_dig_[\w.:-]{1,120}$/);
  assert.match(phyDest.ref, /^dst_phy_[\w.:-]{1,120}$/);
  assert.match(digDest.digest, /^[a-f0-9]{64}$/);
  assert.match(phyDest.digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digDest.digest, phyDest.digest);

  const digHandoff = commerce.handoffSummaryFor("digital", { destinationRef: digDest.ref, destinationDigest: digDest.digest });
  const phyHandoff = commerce.handoffSummaryFor("print", { destinationRef: phyDest.ref, destinationDigest: phyDest.digest });
  assert.equal(digHandoff.channel, "digital_delivery");
  assert.equal(digHandoff.provider, "direct_digital");
  assert.match(digHandoff.summary, /no physical shipment/i);
  assert.equal(phyHandoff.channel, "physical_fulfillment");
  assert.equal(phyHandoff.provider, "sandbox");
  assert.match(phyHandoff.summary, /Physical print fulfillment/i);

  const now = Date.parse("2026-10-12T12:00:00.000Z");
  const bound = {
    authorizationId: "oau_1",
    actionId: "act_1",
    orderRef: "ord_12345678",
    provider: "sandbox",
    token: "tok.1.2",
    issuedAt: new Date(now - 10_000).toISOString(),
    expiresAt: new Date(now + 600_000).toISOString(),
    stubId: "stub-1",
    versionId: "v1",
    material: "print",
    finish: "matte",
    size: "classic",
    quantity: 1,
    quoteId: capabilities.quoteIdFor("print", "matte", "classic", 1),
    amountMinor: 5500,
    currency: "USD",
    capabilityVersion: capabilities.CAPABILITY_VERSION,
    destination: phyDest,
    designGrantId: "apr_1",
  };
  const baseExpect = {
    stubId: "stub-1",
    versionId: "v1",
    material: "print",
    finish: "matte",
    size: "classic",
    quantity: 1,
    quoteId: bound.quoteId,
    amountMinor: 5500,
    currency: "USD",
    capabilityVersion: capabilities.CAPABILITY_VERSION,
    provider: "sandbox",
    destination: phyDest,
    designGrantId: "apr_1",
    nowMs: now,
  };
  assert.equal(commerce.boundAuthorizationMatches(bound, baseExpect), true);
  assert.equal(commerce.boundAuthorizationMatches(bound, { ...baseExpect, nowMs: Date.parse(bound.expiresAt) }), false);
  assert.equal(commerce.boundAuthorizationMatches(bound, { ...baseExpect, finish: "foil" }), false);
  assert.equal(commerce.boundAuthorizationMatches(bound, { ...baseExpect, amountMinor: 5501 }), false);
  assert.equal(commerce.boundAuthorizationMatches(bound, { ...baseExpect, versionId: "v2" }), false);
  assert.equal(commerce.boundAuthorizationMatches(bound, { ...baseExpect, designGrantId: "apr_other" }), false);
  assert.equal(commerce.boundAuthorizationMatches(bound, { ...baseExpect, capabilityVersion: "old" }), false);
});

function loadOrderFlowWith(reactHost, { fetchImpl, storageMap = new Map() } = {}) {
  const jsx = (type, props) => ({ type, props });
  const transpile = (rel) =>
    ts.transpileModule(readFileSync(new URL(rel, import.meta.url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;

  const savingMod = { SAVING_OFF_CODE: "storage_unavailable", isSavingOff: () => false, markSavingOff() {} };
  const apiMod = {
    ApiError: class ApiError extends Error {
      constructor(code, message, status = 0) {
        super(message);
        this.code = code;
        this.status = status;
      }
    },
  };
  const progressExports = {};
  vm.runInNewContext(transpile("../src/customer/feedback-messages/progress.tsx"), {
    exports: progressExports,
    require: (name) => {
      if (name === "react") return reactHost.react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "./messages") return messages;
      if (name === "@/customer/a11y/announce") return { useAnnounce() {} };
      if (name === "@/customer/desk/Desk") return { PaperButton: "PaperButton", TearLink: "TearLink" };
      if (name.endsWith(".css")) return { default: {} };
      return {};
    },
    setTimeout,
    clearTimeout,
  });

  const ordersExports = {};
  vm.runInNewContext(transpile("../src/customer/account/orders.ts"), {
    exports: ordersExports,
    require: (name) => {
      if (name === "@/customer/pages/commerce") return commerce;
      if (name === "@/customer/pages/capabilities") return capabilities;
      if (name === "@/customer/feedback-messages/messages") return messages;
      if (name === "@/customer/flows/events") return { count: (n) => n, errorCode: (e) => e?.code ?? "unknown", flow() {}, major: (n) => n / 100 };
      if (name === "./api") return { api: { order: async () => { throw new Error("unexpected legacy api.order call"); } } };
      if (name === "./saving") return savingMod;
      return {};
    },
    crypto,
    window: { location: { assign() {} } },
  });

  const flowExports = {};
  vm.runInNewContext(transpile("../src/customer/account/useOrderFlow.ts"), {
    exports: flowExports,
    require: (name) => {
      if (name === "react") return reactHost.react;
      if (name === "@/customer/feedback-messages/messages") return messages;
      if (name === "@/customer/feedback-messages/progress") return progressExports;
      if (name === "@/customer/pages/commerce") return commerce;
      if (name === "@/customer/pages/capabilities") return capabilities;
      if (name === "@/customer/flows/events") return { count: (n) => n, errorCode: (e) => e?.code ?? "unknown", flow() {} };
      if (name === "./api") return apiMod;
      if (name === "./orders") return ordersExports;
      if (name === "./saving") return savingMod;
      return {};
    },
    fetch: fetchImpl,
    localStorage: {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, v),
      removeItem: (k) => storageMap.delete(k),
    },
    crypto,
  });
  return flowExports;
}

test("useOrderFlow executes /api/order-authorizations before /api/orders and refuses order placement on denial", async () => {
  const host = createUiHookHost();
  const calls = [];
  const storageMap = new Map();
  let denyAuth = false;
  let dropOrderOnce = false;
  const dest = commerce.buildOrderDestination("stub-flow-1", "print", "matte", "classic");
  const q = commerce.quote("print", "matte", "classic");

  const flowMod = loadOrderFlowWith(host, {
    storageMap,
    fetchImpl: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init.method ?? "GET", body });
      if (url === "/api/order-authorizations") {
        if (denyAuth) {
          return new Response(JSON.stringify({ error: { code: "approval_invalid", message: "That approval doesn't cover this order." } }), { status: 409 });
        }
        return new Response(
          JSON.stringify({
            status: "active",
            created: true,
            token: "tok.auth.sig",
            authorization: {
              id: "oau_flow_1",
              actionId: "act_flow_1",
              project: { kind: "stub", id: "stub-flow-1" },
              provider: "sandbox",
              issuedAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
              terms: {
                orderRef: body.orderRef,
                sku: null,
                options: { variantId: "print.classic.matte", material: "print", finish: "matte", size: "classic", quantity: 1 },
                quote: body.quote,
                destination: body.destination,
                design: { versionId: "v1" },
                approvalId: body.approvalId,
                capabilityVersion: q.capabilityVersion,
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/orders") {
        if (dropOrderOnce) {
          dropOrderOnce = false;
          throw new TypeError("network drop");
        }
        return new Response(JSON.stringify({ order: { ...body.order, id: "ord_srv_1", mode: "sandbox", createdAt: new Date().toISOString() } }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  });

  // 1. Denied authorization -> zero /api/orders calls and zero local orders stored.
  denyAuth = true;
  const deniedEvents = [];
  let hook = host.renderWith(() => flowMod.useOrderFlow());
  const draft = {
    stubIds: ["stub-flow-1"],
    lines: [{ title: "Show", material: "print", finish: "matte", size: "classic", totalMinor: q.totalMinor, variantStatus: q.variantStatus }],
    capabilityVersion: q.capabilityVersion,
    totalMinor: q.totalMinor,
    currency: "USD",
    quoteId: q.quoteId,
    method: "card",
    email: "owner@example.test",
    handoff: commerce.handoffSummaryFor("print", { destinationRef: dest.ref, destinationDigest: dest.digest }),
  };
  const authOpts = {
    requireAuthorization: true,
    isCurrent: () => true,
    stubId: "stub-flow-1",
    approvalId: "apr_flow_1",
    expectedVersionId: "v1",
    material: "print",
    finish: "matte",
    size: "classic",
    quantity: 1,
    provider: "sandbox",
    quote: { id: q.quoteId, amountMinor: q.totalMinor, currency: "USD" },
    destination: dest,
    capabilityVersion: q.capabilityVersion,
    onDenied: (code, msg) => deniedEvents.push({ code, msg }),
  };
  hook.place(draft, () => { throw new Error("onPlaced must not fire on denial"); }, authOpts);
  await new Promise((r) => setTimeout(r, 20));
  hook = host.renderWith(() => flowMod.useOrderFlow());
  assert.deepEqual(calls.map((c) => c.url), ["/api/order-authorizations"]);
  assert.equal(calls[0].body.confirm, true);
  assert.equal(storageMap.get(commerce.ORDERS_KEY), undefined, "refused authorization must store zero local orders");
  assert.equal(deniedEvents.length, 1);
  assert.equal(deniedEvents[0].code, "approval_invalid");
  assert.equal(hook.placed, null);

  // 2. Approved authorization + dropped /api/orders -> retry reuses same attemptId and same orderAuthorization.
  calls.length = 0;
  denyAuth = false;
  dropOrderOnce = true;
  let placedCount = 0;
  hook.place(draft, () => { placedCount++; }, authOpts);
  await new Promise((r) => setTimeout(r, 25));
  hook = host.renderWith(() => flowMod.useOrderFlow());
  assert.deepEqual(calls.map((c) => c.url), ["/api/order-authorizations", "/api/orders"]);
  assert.equal(calls[1].body.orderAuthorization.authorizationId, "oau_flow_1");
  assert.equal(calls[1].body.order.handoff.authorizationId, "oau_flow_1");
  assert.equal(hook.placed.code, "network");
  assert.equal(typeof hook.retry, "function");

  hook.retry();
  await new Promise((r) => setTimeout(r, 25));
  hook = host.renderWith(() => flowMod.useOrderFlow());
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, "/api/orders");
  assert.equal(calls[2].body.attemptId, calls[1].body.attemptId);
  assert.equal(calls[2].body.orderAuthorization.authorizationId, "oau_flow_1");
  assert.equal(hook.placed.code, undefined);
  assert.equal(placedCount, 1);

  // 3. Approved authorization -> /api/orders drops once -> retry hits 403 authorization_invalid ->
  // must clear held/placed & retry, drop local copy, invoke onDenied, and NEVER fall back to resendOrder without authorization.
  calls.length = 0;
  deniedEvents.length = 0;
  dropOrderOnce = true;
  let rejectOrderAuth = false;
  const flowMod2 = loadOrderFlowWith(host, {
    storageMap,
    fetchImpl: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init.method ?? "GET", body });
      if (url === "/api/order-authorizations") {
        return new Response(
          JSON.stringify({
            status: "active",
            created: true,
            token: "tok.auth.sig2",
            authorization: {
              id: "oau_flow_2",
              actionId: "act_flow_2",
              project: { kind: "stub", id: "stub-flow-1" },
              provider: "sandbox",
              issuedAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
              terms: {
                orderRef: body.orderRef,
                sku: null,
                options: { variantId: "print.classic.matte", material: "print", finish: "matte", size: "classic", quantity: 1 },
                quote: body.quote,
                destination: body.destination,
                design: { versionId: "v1" },
                approvalId: body.approvalId,
                capabilityVersion: q.capabilityVersion,
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url === "/api/orders") {
        if (dropOrderOnce) {
          dropOrderOnce = false;
          throw new TypeError("network drop");
        }
        if (rejectOrderAuth) {
          return new Response(JSON.stringify({ error: { code: "authorization_invalid", message: "That order confirmation doesn't cover this purchase any more." } }), { status: 403 });
        }
        return new Response(JSON.stringify({ order: { ...body.order, id: "ord_srv_2", mode: "sandbox", createdAt: new Date().toISOString() } }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  });
  let hook2 = host.renderWith(() => flowMod2.useOrderFlow());
  storageMap.delete(commerce.ORDERS_KEY);
  hook2.place(draft, () => { throw new Error("onPlaced must not fire on retry denial"); }, authOpts);
  await new Promise((r) => setTimeout(r, 25));
  hook2 = host.renderWith(() => flowMod2.useOrderFlow());
  assert.equal(hook2.placed.code, "network");
  assert.equal(typeof hook2.retry, "function");

  rejectOrderAuth = true;
  hook2.retry();
  await new Promise((r) => setTimeout(r, 25));
  hook2 = host.renderWith(() => flowMod2.useOrderFlow());
  assert.equal(hook2.placed, null, "hard authorization denial on retry must clear placed");
  assert.equal(hook2.retry, undefined, "hard authorization denial on retry must clear retry (never fall back to resendOrder)");
  assert.equal(deniedEvents.length, 1);
  assert.equal(deniedEvents[0].code, "authorization_invalid");
  assert.deepEqual(JSON.parse(storageMap.get(commerce.ORDERS_KEY) ?? "[]"), [], "hard denial on retry must drop local order");
  assert.equal(calls.filter((c) => c.url === "/api/orders").length, 2, "must not submit a third unauthorized order");
});

test("CheckoutClient shows digital vs physical handoff, binds order confirmation, invalidates on term/expiry changes, and blocks stale approvals", async () => {
  const pale = newStub(structuredClone(PALE_HOURS), "pale-oa");
  pale.material = "print";
  pale.finish = "matte";
  const paleDefaultSize = commerce.defaultSize(pale);
  const currentStub = pale;
  const host = createUiHookHost();
  const jsx = (type, props) => ({ type, props });
  const primitives = new Proxy({}, { get: (_, name) => (name === "ui" ? { status: "status", err: "err", muted: "muted" } : name) });

  const standingReplies = {
    approvals: [
      {
        approval: {
          id: "apr_pale_active",
          purpose: "print.compose",
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          binding: {
            versionId: pale.currentVersionId,
            composition: {
              edition: types.currentVersion(pale).edition,
              material: "print",
              finish: "matte",
              size: paleDefaultSize,
            },
          },
        },
        status: "active",
        revokedAt: null,
        summary: null,
        drift: null,
      },
    ],
    authorizations: [],
  };

  const calls = [];
  const ordersPlaced = [];
  const issuedByKey = new Map();
  let authCounter = 0;
  const flowMod = loadOrderFlowWith(host, {
    fetchImpl: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init.method ?? "GET", body });
      if (url.startsWith("/api/approvals")) return new Response(JSON.stringify({ approvals: standingReplies.approvals }), { status: 200 });
      if (url.startsWith("/api/order-authorizations/revoke")) {
        for (const rec of issuedByKey.values()) {
          if (rec.authorization.id === body.authorizationId) rec.status = "revoked";
        }
        return new Response(JSON.stringify({ ok: true, revoked: true, already: false }), { status: 200 });
      }
      if (url.startsWith("/api/order-authorizations?")) return new Response(JSON.stringify({ authorizations: standingReplies.authorizations }), { status: 200 });
      if (url === "/api/order-authorizations") {
        // Real server behavior: same idempotencyKey returns the existing row (including revoked!), never a fresh active row.
        if (issuedByKey.has(body.idempotencyKey)) {
          return new Response(JSON.stringify({ ...issuedByKey.get(body.idempotencyKey), created: false }), { status: 200 });
        }
        const id = `oau_ui_${++authCounter}`;
        const row = {
          status: "active",
          token: `tok.ui.${authCounter}`,
          authorization: {
            id,
            actionId: `act_ui_${authCounter}`,
            project: { kind: "stub", id: pale.id },
            provider: "sandbox",
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
            terms: {
              orderRef: body.orderRef,
              sku: null,
              options: { variantId: `${currentStub.material}.${paleDefaultSize}.matte`, material: currentStub.material, finish: currentStub.finish, size: paleDefaultSize, quantity: 1 },
              quote: body.quote,
              destination: body.destination,
              design: { versionId: body.expectedVersionId },
              approvalId: body.approvalId,
              capabilityVersion: capabilities.CAPABILITY_VERSION,
            },
          },
        };
        issuedByKey.set(body.idempotencyKey, row);
        return new Response(JSON.stringify({ ...row, created: true }), { status: 200 });
      }
      if (url === "/api/orders") {
        ordersPlaced.push(body);
        return new Response(JSON.stringify({ order: { ...body.order, id: "ord_ui_1", mode: "sandbox", createdAt: new Date().toISOString() } }), { status: 200 });
      }
      throw new Error(`Unexpected url ${url}`);
    },
  });

  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const [url, init = {}] = args;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method ?? "GET", body });
    if (String(url).startsWith("/api/approvals")) return new Response(JSON.stringify({ approvals: standingReplies.approvals }), { status: 200 });
    if (String(url).startsWith("/api/order-authorizations?")) return new Response(JSON.stringify({ authorizations: standingReplies.authorizations }), { status: 200 });
    if (String(url).startsWith("/api/order-authorizations/revoke")) {
      for (const rec of issuedByKey.values()) {
        if (rec.authorization.id === body.authorizationId) rec.status = "revoked";
      }
      return new Response(JSON.stringify({ ok: true, revoked: true, already: false }), { status: 200 });
    }
    throw new Error(`Unexpected global fetch ${url}`);
  };
  try {
    let fakeNow = Date.now();
    const exported = {};
    const modules = {
      react: host.react,
      "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
      "@/customer/desk/Desk": primitives,
      "@/customer/studio/stub/StubView": primitives,
      "@/customer/studio/editor/MaterialFrame": primitives,
      "@/customer/studio/editor/MaterialPicker": {
        ...primitives,
        pickMaterial: (s, m) => ({ ...s, material: m }),
        pickFinish: (s, f) => ({ ...s, finish: f }),
      },
      "@/customer/studio/feedback": { haptic() {}, play() {} },
      "@/customer/studio/store": { getStub: () => currentStub, upsertStub: () => true },
      "@/customer/studio/types": types,
      "@/customer/pages/ui": primitives,
      "@/customer/pages/share": { formatDate: (d) => d ?? "" },
      "@/customer/account/Receipt": { ...primitives, useReceiptEmail: () => ({ email: "owner@example.test", signedIn: true, savingOff: false, problem: "" }), askToSignIn: () => false },
      "@/customer/account/useOrderFlow": flowMod,
      "@/customer/pages/commerce": commerce,
      "@/customer/pages/capabilities": capabilities,
      "@/customer/cart/cartStore": { addToCartAndFly() {} },
      "@/customer/pages/useMounted": { useMounted: () => true, nowMs: () => fakeNow },
      "@/customer/flows/events": { flow() {}, major: (n) => n / 100, variantId: (...v) => v.join("_") },
      "@/customer/studio/facts/corrections": fx,
    };
    vm.runInNewContext(
      ts.transpileModule(readFileSync(new URL("../src/app/checkout/[id]/CheckoutClient.tsx", import.meta.url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
      {
        exports: exported,
        require: (name) => (name.endsWith(".css") ? { default: {} } : modules[name] ?? primitives),
        window: { setInterval, clearInterval },
        document: { getElementById: () => ({ focus() {} }) },
        fetch: globalThis.fetch,
        Date: Object.assign(function (...a) { return a.length ? new Date(...a) : new Date(fakeNow); }, { parse: Date.parse, UTC: Date.UTC, now: () => fakeNow }),
        setInterval: () => 0,
        clearInterval: () => {},
      },
    );

    let tree = host.renderWith(() => exported.default({ id: pale.id }));
    await new Promise((r) => setTimeout(r, 15));
    tree = host.renderWith(() => exported.default({ id: pale.id }));

    // Physical handoff panel & explicit confirmation button are rendered.
    const panel = uiDescendants(tree).find((n) => n.props?.["data-handoff"]);
    assert.equal(panel.props["data-handoff"], "physical_fulfillment");
    assert.match(nodeText(panel), /Physical print handoff/);
    assert.match(nodeText(panel), /Destination ref dst_phy_/);

    const confirmBtn = uiDescendants(tree).find((n) => n.type === "PaperButton" && nodeText(n.props.children).includes("Confirm & authorize order"));
    assert.ok(confirmBtn, "expected explicit Confirm & authorize order control");
    await confirmBtn.props.onClick();
    tree = host.renderWith(() => exported.default({ id: pale.id }));
    assert.ok(uiDescendants(tree).find((n) => n.props?.["data-order-auth-status"] === "active"), "expected active authorization badge");

    // Revoking active confirmation clears it and disables Pay until confirmed again.
    const revokeBtn = uiDescendants(tree).find((n) => n.type === "TearLink" && nodeText(n.props.children).includes("Revoke confirmation"));
    assert.ok(revokeBtn, "expected Revoke confirmation control");
    await revokeBtn.props.onClick();
    tree = host.renderWith(() => exported.default({ id: pale.id }));
    assert.equal(uiDescendants(tree).find((n) => n.props?.["data-order-auth-status"] === "active"), undefined);
    assert.equal(uiDescendants(tree).find((n) => n.type === "Stamp").props.disabled, true, "revoked confirmation must disable Pay");

    // Re-confirm, then change material -> invalidates authorization AND marks approval mismatched (no silent resubmission, Pay blocked).
    const reconfirmBtn = uiDescendants(tree).find((n) => n.type === "PaperButton" && nodeText(n.props.children).includes("Confirm & authorize order"));
    await reconfirmBtn.props.onClick();
    tree = host.renderWith(() => exported.default({ id: pale.id }));
    const materialTabs = uiDescendants(tree).find((n) => n.type === "PunchTabs" && n.props.label === "Material");
    materialTabs.props.onChange("digital");
    tree = host.renderWith(() => exported.default({ id: pale.id }));
    const digPanel = uiDescendants(tree).find((n) => n.props?.["data-handoff"]);
    assert.equal(digPanel.props["data-handoff"], "digital_delivery");
    assert.match(nodeText(digPanel), /Digital delivery handoff/);
    assert.match(nodeText(digPanel), /Order confirmation cleared because the material changed/);
    assert.equal(uiDescendants(tree).find((n) => n.props?.["data-order-auth-status"] === "blocked") !== undefined, true);
    const blockedPay = uiDescendants(tree).find((n) => n.type === "Stamp");
    assert.equal(blockedPay.props.disabled, true);
    blockedPay.props.onClick();
    assert.equal(ordersPlaced.length, 0, "mismatched/invalidated approval must place zero orders");

    // Switch back to print matte -> active approval matches again, re-confirm (with a fresh idempotencyKey), then Pay places authorized order.
    materialTabs.props.onChange("print");
    tree = host.renderWith(() => exported.default({ id: pale.id }));
    const confirmBtn2 = uiDescendants(tree).find((n) => n.type === "PaperButton" && nodeText(n.props.children).includes("Confirm & authorize order"));
    await confirmBtn2.props.onClick();
    tree = host.renderWith(() => exported.default({ id: pale.id }));
    const readyPay = uiDescendants(tree).find((n) => n.type === "Stamp");
    assert.equal(readyPay.props.disabled, false);
    readyPay.props.onClick();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(ordersPlaced.length, 1);
    assert.equal(ordersPlaced[0].orderAuthorization.authorizationId, "oau_ui_3");
    assert.equal(ordersPlaced[0].order.handoff.channel, "physical_fulfillment");
    const authCalls = calls.filter((c) => c.url === "/api/order-authorizations");
    assert.equal(new Set(authCalls.map((c) => c.body.idempotencyKey)).size, 3, "each re-confirmation must use a fresh idempotencyKey");
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test("CheckoutClient live-mode digital checkout with active print.compose approval skips sandbox authorization and places digital order", async () => {
  const dig = newStub(structuredClone(PALE_HOURS), "pale-live-dig");
  dig.material = "digital";
  dig.finish = "matte";
  const host = createUiHookHost();
  const jsx = (type, props) => ({ type, props });
  const primitives = new Proxy({}, { get: (_, name) => (name === "ui" ? { status: "status", err: "err", muted: "muted" } : name) });

  const approvals = [
    {
      approval: {
        id: "apr_live_dig",
        purpose: "print.compose",
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        binding: {
          versionId: dig.currentVersionId,
          composition: { edition: types.currentVersion(dig).edition, material: "digital", finish: "matte", size: "file" },
        },
      },
      status: "active",
      revokedAt: null,
      summary: null,
      drift: null,
    },
  ];
  const calls = [];
  const ordersPlaced = [];
  const flowMod = loadOrderFlowWith(host, {
    fetchImpl: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init.method ?? "GET", body });
      if (url.startsWith("/api/approvals")) return new Response(JSON.stringify({ approvals }), { status: 200 });
      if (url.startsWith("/api/order-authorizations?")) return new Response(JSON.stringify({ authorizations: [] }), { status: 200 });
      if (url === "/api/order-authorizations") throw new Error("live-mode digital checkout must not request sandbox order-authorization");
      throw new Error(`Unexpected flowMod fetch ${url}`);
    },
  });
  const liveFlow = {
    ...flowMod,
    useOrderFlow: () => ({
      placed: null,
      progress: {},
      authorizing: false,
      place: (draft, _onPlaced, authOpts) => {
        assert.equal(authOpts, undefined, "live-mode digital checkout must not require sandbox authorization");
        ordersPlaced.push(draft);
      },
      authorize: async () => { throw new Error("live-mode digital must not call authorize"); },
      resetAttempt() {},
      retry() {},
    }),
  };

  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push({ url });
    if (String(url).startsWith("/api/approvals")) return new Response(JSON.stringify({ approvals }), { status: 200 });
    if (String(url).startsWith("/api/order-authorizations?")) return new Response(JSON.stringify({ authorizations: [] }), { status: 200 });
    throw new Error(`Unexpected global fetch ${url}`);
  };
  try {
    const now = Date.now();
    const exported = {};
    const modules = {
      react: host.react,
      "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
      "@/customer/desk/Desk": primitives,
      "@/customer/studio/stub/StubView": primitives,
      "@/customer/studio/editor/MaterialFrame": primitives,
      "@/customer/studio/editor/MaterialPicker": primitives,
      "@/customer/studio/feedback": { haptic() {}, play() {} },
      "@/customer/studio/store": { getStub: () => dig, upsertStub: () => true },
      "@/customer/studio/types": types,
      "@/customer/pages/ui": primitives,
      "@/customer/pages/share": { formatDate: (d) => d ?? "" },
      "@/customer/account/Receipt": { ...primitives, useReceiptEmail: () => ({ email: "owner@example.test", signedIn: true, savingOff: false, problem: "" }), askToSignIn: () => false },
      "@/customer/account/useOrderFlow": liveFlow,
      "@/customer/pages/commerce": commerce,
      "@/customer/pages/capabilities": { ...capabilities, runtimeMode: () => "live" },
      "@/customer/cart/cartStore": { addToCartAndFly() {} },
      "@/customer/pages/useMounted": { useMounted: () => true, nowMs: () => now },
      "@/customer/flows/events": { flow() {}, major: (n) => n / 100, variantId: (...v) => v.join("_") },
      "@/customer/studio/facts/corrections": fx,
    };
    vm.runInNewContext(
      ts.transpileModule(readFileSync(new URL("../src/app/checkout/[id]/CheckoutClient.tsx", import.meta.url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
      {
        exports: exported,
        require: (name) => (name.endsWith(".css") ? { default: {} } : modules[name] ?? primitives),
        window: { setInterval, clearInterval },
        document: { getElementById: () => ({ focus() {} }) },
        fetch: globalThis.fetch,
        Date: Object.assign(function (...a) { return a.length ? new Date(...a) : new Date(now); }, { parse: Date.parse, UTC: Date.UTC, now: () => now }),
        setInterval: () => 0,
        clearInterval: () => {},
      },
    );

    let tree = host.renderWith(() => exported.default({ id: dig.id }));
    await new Promise((r) => setTimeout(r, 15));
    tree = host.renderWith(() => exported.default({ id: dig.id }));

    assert.ok(uiDescendants(tree).find((n) => n.props?.["data-order-auth-status"] === "direct_digital"), "expected live-mode direct digital notice");
    assert.equal(uiDescendants(tree).find((n) => n.type === "PaperButton" && nodeText(n.props.children).includes("Confirm & authorize order")), undefined);
    const payBtn = uiDescendants(tree).find((n) => n.type === "Stamp");
    assert.equal(payBtn.props.disabled, false);
    payBtn.props.onClick();
    assert.equal(ordersPlaced.length, 1);
    assert.equal(ordersPlaced[0].handoff.channel, "digital_delivery");
    assert.equal(ordersPlaced[0].handoff.provider, "direct_digital");
    assert.equal(calls.some((c) => c.url === "/api/order-authorizations"), false);
  } finally {
    globalThis.fetch = savedFetch;
  }
});
