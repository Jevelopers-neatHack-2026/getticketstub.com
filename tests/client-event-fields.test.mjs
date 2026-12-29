import assert from "node:assert/strict";
import { after, test } from "node:test";
import { reportEvent } from "../src/customer/feedback-messages/report.ts";
import { CLIENT_EVENT_TYPES, EVENT_SPEC, refOf, sanitizeFields } from "../src/server/events.ts";

const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; });
const secret = "Private user text https://example.test/?secret=123";
const cases = {
  version_selected: { version: "version-1", versions: 0 },
  fact_corrected: { fact: "fact-1", versions: 3 },
  research_reviewed: { facts: 0, kept: 2, corrected: 1, durationMs: 1000000000 },
  art_regenerated: { via: "retry", fallback: false, versions: 0, durationMs: 3 },
  art_applied: { version: "version-1", via: "manual", versions: 1, durationMs: 0 },
  approval_invalidated: { purpose: "print.compose", approval: "approval-1", stale: false, expired: true },
  artifact_downloaded: { side: "story", context: "lamp", method: "share", code: "not_ready", durationMs: 0 },
};

function capture() {
  const calls = [];
  globalThis.fetch = (url, options) => { calls.push({ url, options }); return Promise.resolve(new Response()); };
  return calls;
}

test("each client event sends only its declared valid fields", () => {
  assert.deepEqual(Object.keys(cases).sort(), [...CLIENT_EVENT_TYPES].sort());
  const calls = capture();
  for (const [type, fields] of Object.entries(cases)) {
    const other = Object.fromEntries(Object.keys(cases).flatMap((event) => Object.keys(EVENT_SPEC[event])).map((key) => [key, secret]));
    reportEvent(type, { ...other, extra: { secret }, ...fields }, "stub-1", { idempotencyKey: "attempt-123" });
  }
  for (const [index, [type, fields]] of Object.entries(cases).entries()) {
    const { url, options } = calls[index];
    assert.equal(url, "/api/events");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
    assert.deepEqual(options.headers, { "content-type": "application/json" });
    assert.equal(options.keepalive, true);
    assert.ok(!options.body.includes(secret));
    assert.deepEqual(JSON.parse(options.body), { type, project: "stub-1", fields, idempotencyKey: "attempt-123" });
    const hashed = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, ["fact", "version", "approval"].includes(key) ? refOf(value) : value]));
    assert.deepEqual(sanitizeFields(type, hashed), hashed);
  }
});

test("invalid values, nested data and fields for other events never reach the body", () => {
  const calls = capture();
  const invalids = [secret, { text: secret }, [secret], null, -1, 1.5, 1000000001, Infinity, NaN];
  for (const value of invalids) {
    reportEvent("artifact_downloaded", { side: value, context: value, method: value, code: value, durationMs: value, version: "v1", extra: { secret } });
    reportEvent("art_regenerated", { via: value, fallback: value, versions: value, durationMs: value });
    reportEvent("fact_corrected", { fact: value, versions: value });
  }
  reportEvent("art_applied", { via: "retry", version: "bad id", versions: 1 });
  reportEvent("art_regenerated", { via: "manual", fallback: false });
  reportEvent("artifact_downloaded", { code: "a".repeat(24), side: "front", context: "editor", method: "download" });
  for (const { options } of calls.slice(0, invalids.length * 3)) {
    assert.deepEqual(JSON.parse(options.body).fields, {});
    assert.ok(!options.body.includes(secret));
  }
  assert.deepEqual(JSON.parse(calls.at(-3).options.body).fields, { versions: 1 });
  assert.deepEqual(JSON.parse(calls.at(-2).options.body).fields, { fallback: false });
  assert.deepEqual(JSON.parse(calls.at(-1).options.body).fields, { side: "front", context: "editor", method: "download" });
  assert.equal("project" in JSON.parse(calls[0].options.body), false);
  assert.equal("idempotencyKey" in JSON.parse(calls[0].options.body), false);
});

test("reporting ignores synchronous throws and asynchronous rejections", async () => {
  globalThis.fetch = () => { throw new Error("offline"); };
  assert.doesNotThrow(() => reportEvent("version_selected", { versions: 0 }));
  globalThis.fetch = () => Promise.reject(new Error("offline"));
  assert.doesNotThrow(() => reportEvent("version_selected", { versions: 0 }));
  await new Promise((resolve) => setImmediate(resolve));
});

test("all declared enum choices and valid flag values survive projection", () => {
  const calls = capture();
  for (const type of CLIENT_EVENT_TYPES) {
    for (const [key, kind] of Object.entries(EVENT_SPEC[type])) {
      for (const value of Array.isArray(kind) ? kind : kind === "flag" ? [true, false] : []) {
        reportEvent(type, { [key]: value });
        assert.deepEqual(JSON.parse(calls.at(-1).options.body).fields, { [key]: value });
      }
    }
  }
});
