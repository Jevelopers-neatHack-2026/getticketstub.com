import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { readApprovalHistory, readApprovalResult } = await import("../src/customer/account/approval-reply.ts");
const composition = { edition: "classic", material: "print", finish: "matte", size: "classic" };
const start = Date.parse("2026-10-10T12:00:00Z");
let now;
function active(id, remaining) {
  return {
    approval: {
      id, purpose: "print.compose", project: { kind: "stub", id: "s1" },
      binding: { versionId: "v1", composition },
      issuedAt: new Date(start - 60_000).toISOString(),
      expiresAt: new Date(start + remaining).toISOString(),
    },
    status: "active", revokedAt: null, summary: null, drift: null,
  };
}

// Route dependencies simulate time spent reading history or recording a reuse.
export function listApprovals() {
  const rows = [active("apr_new", 60_000), active("apr_old", 20)];
  now += 50;
  return rows;
}
export const issueApproval = () => ({ view: active("apr_old", 20), created: false });
export function recordEvent() { now += 20; }
export const getRequestContext = () => ({ tenant: { id: "t1" } });
export function requireCapability() {}
export function requireStorage() {}

const fixtures = new Set(["@/server/approval", "@/server/context", "@/server/event-log", "@/server/index"]);
registerHooks({
  resolve(specifier, context, next) {
    if (fixtures.has(specifier)) return { url: import.meta.url, shortCircuit: true };
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    return next(specifier, context);
  },
});

test("GET keeps the other active approval readable when one expires during the list read", async t => {
  const { GET } = await import("../src/app/api/approvals/route.ts");
  now = start;
  t.mock.method(Date, "now", () => now);
  const response = await GET(new Request("https://ticketstub.example/api/approvals?project=stub:s1"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.serverTimeMs, start + 50);
  const history = readApprovalHistory(body, "s1");
  assert.deepEqual(history?.map(row => [row.approval.id, row.status]), [["apr_new", "active"], ["apr_old", "expired"]]);
});

test("POST timestamps reuse after event recording so review rejects expiry at the response boundary", async t => {
  const { POST } = await import("../src/app/api/approvals/route.ts");
  now = start;
  t.mock.method(Date, "now", () => now);
  const origin = "https://ticketstub.example";
  const previous = process.env.APP_URL;
  process.env.APP_URL = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previous;
  });
  const response = await POST(new Request(origin + "/api/approvals", {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ stubId: "s1", purpose: "print.compose", expectedVersionId: "v1" }),
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.serverTimeMs, start + 20);
  assert.equal(readApprovalResult(body, "s1", "v1", composition), null);
});
