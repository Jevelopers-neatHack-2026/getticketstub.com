import assert from "node:assert/strict";
import { after, test } from "node:test";
import "./analytics-hooks.mjs";
const { api, ApiError } = await import("../src/customer/account/api.ts");
const { isSavingOff } = await import("../src/customer/account/saving.ts");
const { messageFor } = await import("../src/customer/feedback-messages/messages.ts");

const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; });
const composition = { edition: "classic", material: "print", finish: "matte", size: "classic" };
const at = offset => new Date(Date.now() + offset).toISOString();
const row = () => ({ approval: { id: "apr_123", purpose: "print.compose", issuedAt: at(-60_000), expiresAt: at(60_000), project: { kind: "stub", id: "s1" }, binding: { versionId: "v1", composition } }, status: "active", revokedAt: null, summary: null, drift: null });
const respond = (body, status = 200) => { globalThis.fetch = async () => new Response(JSON.stringify({ serverTimeMs: Date.now(), ...body }), { status, headers: { "content-type": "application/json" } }); };
const safeFailure = async (action, code = "unavailable") => assert.rejects(action, e => e instanceof ApiError && e.code === code && !JSON.stringify(e).includes("secret-token") && !e.message.includes("secret-token"));
const expectUnconfirmed = () => safeFailure(() => api.approve("s1", "v1", composition), "approval_unconfirmed");

test("history and new or reused approvals require bounded base64url approval IDs", async () => {
  for (const id of ["", "apr_", "123", "APR_123", "apr_a+b", "apr_a/b", "apr_a=", "apr_a\n", `apr_${"a".repeat(61)}`]) {
    const record = row();
    record.approval.id = id;
    respond({ approvals: [row(), record] });
    await safeFailure(() => api.approvals("s1"));
    for (const created of [true, false]) {
      respond({ ...record, created });
      await expectUnconfirmed();
    }
  }
  for (const id of ["apr_a", `apr_${"a".repeat(58)}-_`]) {
    const record = row();
    record.approval.id = id;
    respond({ approvals: [record] });
    assert.equal((await api.approvals("s1"))[0].approval.id, id);
    for (const created of [true, false]) {
      respond({ ...record, created });
      assert.equal((await api.approve("s1", "v1", composition)).approval.id, id);
    }
  }
});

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
    assert.equal((await api.approve("s1", "v1", composition)).created, created);
  }
  for (const bad of [{}, { ...row(), created: "yes" }, { ...row(), created: true, status: "stale" }, { ...row(), created: true, approval: { ...row().approval, purpose: "artifact.download" } }, { ...row(), created: true, approval: { ...row().approval, project: { kind: "stub", id: "other" } } }, { ...row(), created: true, approval: { ...row().approval, binding: { versionId: "other", composition } } }]) {
    respond({ ...bad, token: "secret-token" });
    await expectUnconfirmed();
  }
});

test("history rejects empty composition values", async () => {
  for (const field of Object.keys(composition)) {
    const record = row();
    record.approval.binding.composition = { ...composition, [field]: "" };
    respond({ approvals: [record] });
    await safeFailure(() => api.approvals("s1"));
  }
});

test("new and reused approvals must match the composition shown at review", async () => {
  for (const created of [true, false]) {
    for (const change of [{ size: "" }, { size: "file" }, { size: "stamp" }, { edition: "minimal" }, { material: "digital" }, { finish: "foil" }]) {
      const record = row();
      record.approval.binding.composition = { ...composition, ...change };
      respond({ ...record, created });
      await expectUnconfirmed();
    }
  }
});

test("a 200 approval for a different material directs the owner to check the saved version", async () => {
  const record = row();
  record.approval.binding.composition = { ...composition, material: "framed" };
  respond({ ...record, created: true });
  await assert.rejects(() => api.approve("s1", "v1", composition), e => {
    assert.ok(e instanceof ApiError);
    assert.equal(messageFor(e.code).message, "We couldn't confirm your print approval. Check the saved version before approving again.");
    assert.equal(e.code, "approval_unconfirmed");
    assert.equal(e.status, 200);
    return true;
  });
});

test("unreadable successful approval replies also leave approval unconfirmed", async () => {
  for (const body of ["", "null", "false", "secret-token"]) {
    globalThis.fetch = async () => new Response(body, { status: 200 });
    await expectUnconfirmed();
  }
});

test("a failed approval connection keeps the network code", async () => {
  globalThis.fetch = async () => { throw new Error("secret-token"); };
  await safeFailure(() => api.approve("s1", "v1", composition), "network");
});

test("history and new or reused approvals use server time even on slow or fast devices", async t => {
  const serverTimeMs = Date.now();
  const record = row();
  record.approval.issuedAt = new Date(serverTimeMs).toISOString();
  let deviceTime;
  t.mock.method(Date, "now", () => deviceTime);
  for (const offset of [-60_001, 3_600_000]) {
    deviceTime = serverTimeMs + offset;
    respond({ serverTimeMs, approvals: [record] });
    assert.deepEqual(await api.approvals("s1"), [record]);
    for (const created of [true, false]) {
      respond({ serverTimeMs, ...record, created });
      assert.equal((await api.approve("s1", "v1", composition)).created, created);
    }
  }
});

test("approval replies require a valid server timestamp", async () => {
  for (const serverTimeMs of [undefined, null, "now", Date.now() + 0.5]) {
    respond({ serverTimeMs, approvals: [row()] });
    await safeFailure(() => api.approvals("s1"));
    respond({ serverTimeMs, ...row(), created: true });
    await expectUnconfirmed();
  }
});

for (const serverTimeMs of [0, -1]) {
  test(`history and new or reused approvals reject server time ${serverTimeMs} within the approval period`, async () => {
    const record = row();
    record.approval.issuedAt = new Date(serverTimeMs).toISOString();
    record.approval.expiresAt = new Date(serverTimeMs + 7 * 86_400_000).toISOString();
    respond({ serverTimeMs, approvals: [record] });
    await safeFailure(() => api.approvals("s1"));
    for (const created of [true, false]) {
      respond({ serverTimeMs, ...record, created });
      await expectUnconfirmed();
    }
  });
}

test("active approvals allow only one minute of issuance skew relative to server time", async t => {
  const serverTimeMs = Date.now();
  const day = 86_400_000;
  t.mock.method(Date, "now", () => serverTimeMs + day);
  for (const issued of [60_000, 60_001, 30 * day]) {
    const record = row();
    record.approval.issuedAt = new Date(serverTimeMs + issued).toISOString();
    record.approval.expiresAt = new Date(serverTimeMs + issued + 7 * day).toISOString();
    respond({ serverTimeMs, approvals: [record] });
    if (issued === 60_000) assert.deepEqual(await api.approvals("s1"), [record]);
    else await safeFailure(() => api.approvals("s1"));
    for (const created of [true, false]) {
      respond({ serverTimeMs, ...record, created });
      if (issued === 60_000) assert.equal((await api.approve("s1", "v1", composition)).created, created);
      else await expectUnconfirmed();
    }
  }
});

test("conflicts and saving-off remain recoverable without reflecting response data", async () => {
  respond({ error: { code: "approval_conflict", message: "secret-token" } }, 409);
  await safeFailure(() => api.approve("s1", "v1", composition), "approval_conflict");
  respond({ error: { code: "storage_unavailable", message: "secret-token" } }, 503);
  await safeFailure(() => api.approvals("s1"), "storage_unavailable");
  assert.equal(isSavingOff(), true);
  respond({ error: { code: "secret-token", message: "secret-token" } }, 500);
  await safeFailure(() => api.approve("s1", "v1", composition), "unknown");
});

test("approval HTTP errors preserve origin guidance and hide unrecognized server details", async () => {
  for (const action of [() => api.approve("s1", "v1", composition), () => api.approvals("s1")]) {
    for (const [code, expected] of [["bad_origin", "bad_origin"], ["secret-token", "unknown"], [undefined, "unknown"]]) {
      respond({ error: { code, message: "secret-token" } }, 403);
      await assert.rejects(action, e => {
        assert.ok(e instanceof ApiError);
        assert.equal(e.code, expected);
        assert.equal(e.status, 403);
        assert.equal(e.message, "Something went wrong.");
        assert.ok(!JSON.stringify(e).includes("secret-token"));
        assert.equal(messageFor(e.code).code, expected);
        if (expected === "bad_origin") assert.match(messageFor(e.code).message, /Open TicketStub directly/);
        return true;
      });
    }
  }
});


test("history and issue reject active approvals that are revoked or drifting", async () => {
  const noDrift = { version: false, art: false, design: false, facts: false, composition: false };
  const contradictions = [
    { ...row(), revokedAt: at(-1_000) },
    ...Object.keys(noDrift).map(key => ({ ...row(), drift: { ...noDrift, [key]: true } })),
  ];
  for (const bad of contradictions) {
    respond({ approvals: [bad] });
    await safeFailure(() => api.approvals("s1"));
    respond({ ...bad, created: true });
    await expectUnconfirmed();
  }
  respond({ approvals: [{ ...row(), drift: noDrift }, { ...row(), status: "revoked", revokedAt: at(-1_000) }] });
  assert.equal((await api.approvals("s1")).length, 2);
  respond({ ...row(), drift: noDrift, created: true });
  assert.equal((await api.approve("s1", "v1", composition)).created, true);
});

for (const endpoint of ["history", "issue"]) {
  test(endpoint + " requires active approvals to expire after both now and issuance", async t => {
    const serverTimeMs = Date.now();
    t.mock.method(Date, "now", () => serverTimeMs - 10_000);
    for (const [issued, expires] of [[-2, -1], [-1, 0], [1, 1], [2, 1]]) {
      const record = row();
      record.approval.issuedAt = new Date(serverTimeMs + issued).toISOString();
      record.approval.expiresAt = new Date(serverTimeMs + expires).toISOString();
      if (endpoint === "history") {
        respond({ serverTimeMs, approvals: [row(), record] });
        await safeFailure(() => api.approvals("s1"));
      } else {
        for (const created of [true, false]) {
          respond({ serverTimeMs, ...record, created });
          await expectUnconfirmed();
        }
      }
    }
  });
}

test("history keeps past approvals marked expired", async () => {
  const record = row();
  record.approval.expiresAt = at(-1_000);
  record.status = "expired";
  respond({ approvals: [record] });
  assert.deepEqual(await api.approvals("s1"), [record]);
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
      await expectUnconfirmed();
    }
  }
  respond({ approvals: [{ ...row(), status: "revoked", revokedAt: "not-a-date" }] });
  await safeFailure(() => api.approvals("s1"));
});
