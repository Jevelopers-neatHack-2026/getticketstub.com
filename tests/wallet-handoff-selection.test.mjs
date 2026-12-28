import test from "node:test";
import assert from "node:assert/strict";
import { loadServerModule } from "./lib/load-server.mjs";

const { handoffReducer, visibleHandoff } = await loadServerModule("src/app/wallet/[id]/handoff-state.ts");
const revocation = await loadServerModule("src/app/wallet/[id]/revocation-state.ts");
const apple = { stubId: "one", provider: "apple" };
const google = { stubId: "one", provider: "google" };
const empty = { selection: null, request: 0, reply: null, error: null, pending: false };
const start = (state, selection, request) => handoffReducer(state, { type: "start", selection, request });
const success = (state, request, path) => handoffReducer(state, { type: "success", request, reply: { path, expiresAt: "2026-01-01" } });
const failure = (state, request) => handoffReducer(state, { type: "failure", request, error: "Could not create link" });

test("switching either provider or stub immediately hides all old state", () => {
  for (const [from, to] of [[apple, google], [google, apple], [apple, { ...apple, stubId: "two" }]]) {
    let state = success(start(empty, from, 1), 1, "/old");
    assert.equal(visibleHandoff(state, to, true).reply, null);
    state = failure(start(state, from, 2), 2);
    assert.equal(visibleHandoff(state, to, true).error, null);
    state = start(state, from, 3);
    assert.equal(visibleHandoff(state, to, true).pending, false);
    assert.equal(visibleHandoff(state, from, false).pending, false);
  }
});

test("latest automatic or manual request wins regardless of completion order", () => {
  for (const firstReplyFirst of [true, false]) {
    let state = start(empty, apple, 1);
    state = start(state, apple, 2);
    if (firstReplyFirst) state = success(state, 1, "/automatic");
    state = success(state, 2, "/manual");
    if (!firstReplyFirst) state = success(state, 1, "/automatic");
    assert.equal(visibleHandoff(state, apple, true).reply.path, "/manual");
    assert.equal(visibleHandoff(state, apple, true).pending, false);
  }
  // A later automatic request must also supersede an earlier manual request.
  let state = start(empty, apple, 1);
  state = start(state, apple, 2);
  state = success(state, 2, "/automatic");
  state = success(state, 1, "/manual");
  assert.equal(state.reply.path, "/automatic");
  state = start(empty, apple, 1);
  state = start(state, apple, 2);
  state = success(state, 2, "/new");
  state = failure(state, 1);
  assert.equal(state.reply.path, "/new");
  assert.equal(state.error, null);
});

test("revocation and eligibility loss invalidate an in-flight refresh", () => {
  let state = success(start(empty, apple, 1), 1, "/old");
  state = start(state, apple, 2);
  state = handoffReducer(state, { type: "invalidate", request: 3 });
  state = success(state, 2, "/late");
  assert.equal(visibleHandoff(state, apple, true).reply, null);
  assert.equal(visibleHandoff(state, apple, false).pending, false);
  state = failure(state, 2);
  assert.equal(state.error, null);
});

test("switching away and back cannot revive a previous request", () => {
  let state = start(empty, apple, 1);
  state = handoffReducer(state, { type: "invalidate", request: 2 });
  state = start(state, google, 3);
  state = handoffReducer(state, { type: "invalidate", request: 4 });
  state = start(state, apple, 5);
  state = success(state, 1, "/stale");
  assert.equal(state.reply, null);
  assert.equal(state.pending, true);
  state = failure(state, 3);
  assert.equal(state.error, null);
  state = success(state, 5, "/current");
  assert.equal(visibleHandoff(state, apple, true).reply.path, "/current");
});

test("a current failure clears pending and can be retried", () => {
  let state = failure(start(empty, google, 1), 1);
  assert.equal(visibleHandoff(state, google, true).error, "Could not create link");
  assert.equal(state.pending, false);
  state = start(state, google, 2);
  assert.equal(state.error, null);
  state = success(state, 2, "/retry");
  assert.equal(state.reply.path, "/retry");
});

test("delayed revocations follow their stub and provider through switches and completion", () => {
  const { revocationReducer, visibleRevocation, initialRevocations } = revocation;
  let state = revocationReducer(initialRevocations, { type: "start", selection: apple });
  assert.deepEqual(visibleRevocation(state, google), { pending: false, revoked: false, note: null });
  assert.deepEqual(visibleRevocation(state, { ...apple, stubId: "two" }), { pending: false, revoked: false, note: null });
  assert.equal(visibleRevocation(state, apple).pending, true);
  state = revocationReducer(state, { type: "clear", selection: apple });
  assert.equal(visibleRevocation(state, apple).pending, true);
  state = revocationReducer(state, { type: "start", selection: google });
  state = revocationReducer(state, { type: "confirmed", selection: apple });
  state = revocationReducer(state, { type: "finish", selection: apple, note: "Apple revoked" });
  assert.deepEqual(visibleRevocation(state, google), { pending: true, revoked: false, note: null });
  assert.deepEqual(visibleRevocation(state, apple), { pending: false, revoked: true, note: "Apple revoked" });
  state = revocationReducer(state, { type: "finish", selection: google, note: "Google failed" });
  assert.deepEqual(visibleRevocation(state, apple), { pending: false, revoked: true, note: "Apple revoked" });
  assert.deepEqual(visibleRevocation(state, google), { pending: false, revoked: false, note: "Google failed" });
  state = revocationReducer(state, { type: "clear", selection: apple });
  assert.equal(visibleRevocation(state, google).note, "Google failed");
});
