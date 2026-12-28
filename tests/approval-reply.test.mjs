import assert from "node:assert/strict";
import { after, test } from "node:test";
import "./analytics-hooks.mjs";
const { api, ApiError } = await import("../src/customer/account/api.ts");
const { isSavingOff } = await import("../src/customer/account/saving.ts");

const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; });
const composition = { edition: "classic", material: "print", finish: "matte", size: "classic" };
const row = () => ({ approval: { id: "apr_123", purpose: "print.compose", issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", project: { kind: "stub", id: "s1" }, binding: { versionId: "v1", composition } }, status: "active", revokedAt: null, summary: null, drift: null });
const respond = (body, status = 200) => { globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); };
const safeFailure = async (action, code = "unavailable") => assert.rejects(action, e => e instanceof ApiError && e.code === code && !JSON.stringify(e).includes("secret-token") && !e.message.includes("secret-token"));

test("history validates every readable row and accepts nullable historical data", async () => {
  respond({ approvals: [] });
  assert.deepEqual(await api.approvals("s1"), []);
  respond({ approvals: [row(), { ...row(), status: "stale", summary: null, drift: { version: true, art: false, design: false, facts: true, composition: false } }] });
  assert.equal((await api.approvals("s1")).length, 2);
  respond({ approvals: [{ ...row(), summary: { printed: [{ key: "a" }] } }] });
  assert.equal((await api.approvals("s1"))[0].summary, null);
  for (const bad of [{}, { approvals: {} }, { approvals: [row(), {}] }, { approvals: [row(), { ...row(), approval: { ...row().approval, binding: {} } }] }, { approvals: [{ ...row(), drift: {} }] }, { approvals: [{ ...row(), approval: { ...row().approval, binding: { versionId: "v1", composition: { ...composition, size: null } } } }] }]) {
    respond(bad);
    await safeFailure(() => api.approvals("s1"));
  }
});

test("approval requires the selected active print record for this project, whether new or reused", async () => {
  for (const created of [true, false]) {
    respond({ ...row(), created });
    assert.equal((await api.approve("s1", "v1")).created, created);
  }
  for (const bad of [{}, { ...row(), created: "yes" }, { ...row(), created: true, status: "stale" }, { ...row(), created: true, approval: { ...row().approval, purpose: "artifact.download" } }, { ...row(), created: true, approval: { ...row().approval, project: { kind: "stub", id: "other" } } }, { ...row(), created: true, approval: { ...row().approval, binding: { versionId: "other", composition } } }]) {
    respond({ ...bad, token: "secret-token" });
    await safeFailure(() => api.approve("s1", "v1"));
  }
});

test("conflicts and saving-off remain recoverable without reflecting response data", async () => {
  respond({ error: { code: "approval_conflict", message: "secret-token" } }, 409);
  await safeFailure(() => api.approve("s1", "v1"), "approval_conflict");
  respond({ error: { code: "storage_unavailable", message: "secret-token" } }, 503);
  await safeFailure(() => api.approvals("s1"), "storage_unavailable");
  assert.equal(isSavingOff(), true);
  respond({ error: { code: "secret-token", message: "secret-token" } }, 500);
  await safeFailure(() => api.approve("s1", "v1"));
});


test("history and issue reject active approvals that are revoked or drifting", async () => {
  const noDrift = { version: false, art: false, design: false, facts: false, composition: false };
  const contradictions = [
    { ...row(), revokedAt: "2026-02-01T00:00:00.000Z" },
    ...Object.keys(noDrift).map(key => ({ ...row(), drift: { ...noDrift, [key]: true } })),
  ];
  for (const bad of contradictions) {
    respond({ approvals: [bad] });
    await safeFailure(() => api.approvals("s1"));
    respond({ ...bad, created: true });
    await safeFailure(() => api.approve("s1", "v1"));
  }
  respond({ approvals: [{ ...row(), drift: noDrift }, { ...row(), status: "revoked", revokedAt: "2026-02-01T00:00:00.000Z" }] });
  assert.equal((await api.approvals("s1")).length, 2);
  respond({ ...row(), drift: noDrift, created: true });
  assert.equal((await api.approve("s1", "v1")).created, true);
});

test("history and issue reject unreadable approval timestamps", async () => {
  const invalid = ["", "now", "not-a-date"];
  for (const date of invalid) {
    for (const field of ["issuedAt", "expiresAt", "revokedAt"]) {
      const bad = field === "revokedAt"
        ? { ...row(), revokedAt: date }
        : { ...row(), approval: { ...row().approval, [field]: date } };
      respond({ approvals: [bad] });
      await safeFailure(() => api.approvals("s1"));
      respond({ ...bad, created: true });
      await safeFailure(() => api.approve("s1", "v1"));
    }
  }
  respond({ approvals: [{ ...row(), status: "revoked", revokedAt: "not-a-date" }] });
  await safeFailure(() => api.approvals("s1"));
});
