import test from "node:test";
import assert from "node:assert/strict";
import { loadServerModule } from "./lib/load-server.mjs";

const { createOverviewReader } = await loadServerModule("src/app/wallet/[id]/overview-reader.ts");

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function harness() {
  const requests = [];
  const published = [];
  const handoffs = [];
  const reader = createOverviewReader((id) => {
    const request = deferred();
    requests.push({ id, ...request });
    return request.promise;
  }, (id, overview) => {
    published.push({ id, overview });
    if (overview?.signedIn && !overview.passes.some((pass) => pass.provider === "google" && pass.status === "revoked")) {
      handoffs.push(id);
    }
  });
  return { reader, requests, published, handoffs };
}

const overview = (googleStatus) => ({ signedIn: true, passes: [
  { provider: "apple", status: "revoked" }, { provider: "google", status: googleStatus },
] });

test("newer revocation overview wins over a delayed earlier refresh", async () => {
  const { reader, requests, published, handoffs } = harness();
  reader.select("one");
  const appleRefresh = reader.read("one");
  const googleRefresh = reader.read("one");
  requests[1].resolve(overview("revoked"));
  await googleRefresh;
  requests[0].resolve(overview("active"));
  await appleRefresh;
  assert.deepEqual(published, [{ id: "one", overview: overview("revoked") }]);
  assert.deepEqual(handoffs, []);
});

test("initial reads and refreshes share ordering and stale failures cannot clear a newer result", async () => {
  const { reader, requests, published } = harness();
  reader.select("one");
  const initial = reader.read("one");
  const refresh = reader.read("one");
  requests[1].resolve(overview("revoked"));
  await refresh;
  requests[0].reject(new Error("late failure"));
  await initial;
  assert.deepEqual(published, [{ id: "one", overview: overview("revoked") }]);
  const current = reader.read("one");
  requests[2].reject(new Error("current failure"));
  await current;
  assert.equal(published.at(-1).overview, null);
});

test("a previous stub cannot publish or start a refresh after selection changes", async () => {
  const { reader, requests, published } = harness();
  reader.select("one");
  const old = reader.read("one");
  reader.select("two");
  const current = reader.read("two");
  await reader.read("one");
  assert.equal(requests.length, 2);
  requests[1].resolve(overview("revoked"));
  await current;
  requests[0].resolve(overview("active"));
  await old;
  assert.deepEqual(published, [{ id: "two", overview: overview("revoked") }]);
  const unmounted = reader.read("two");
  reader.select(null);
  await reader.read("two");
  assert.equal(requests.length, 3);
  requests[2].reject(new Error("after cleanup"));
  await unmounted;
  assert.equal(published.length, 1);
});

const { initialRevocations, revocationReducer, selectedPassState } =
  await loadServerModule("src/app/wallet/[id]/revocation-state.ts");

for (const provider of ["apple", "google"]) {
  test(`finishing a discarded ${provider} refresh cannot restart handoffs`, async () => {
    const first = { stubId: "one", provider };
    const second = { stubId: "one", provider: provider === "apple" ? "google" : "apple" };
    const requests = [];
    let current = { signedIn: true, passes: [first, second].map(({ provider }) => ({ provider, status: "active" })) };
    let state = initialRevocations;
    const dispatch = (action) => { state = revocationReducer(state, action); };
    const reader = createOverviewReader(() => {
      const request = deferred();
      requests.push(request);
      return request.promise;
    }, (stubId, value) => {
      current = value;
      if (value) dispatch({ type: "overview", stubId, passes: value.passes });
    });
    reader.select("one");
    const selected = () => selectedPassState(state, first, current);
    assert.equal(selected().eligible, true);
    dispatch({ type: "start", selection: first });
    dispatch({ type: "start", selection: second });
    async function succeed(selection) {
      dispatch({ type: "confirmed", selection });
      await reader.read(selection.stubId);
      dispatch({ type: "finish", selection, note: "revoked" });
    }
    const older = succeed(first);
    const newer = succeed(second);
    assert.equal(selected().status, "revoked");
    assert.equal(selected().pending, true);
    requests[0].resolve(overview("revoked"));
    await older;
    assert.equal(selected().pending, false);
    assert.equal(selected().status, "revoked");
    assert.equal(selected().eligible, false);
    dispatch({ type: "clear", selection: first });
    assert.equal(selected().eligible, false);
    dispatch({ type: "overview", stubId: "two", passes: current.passes });
    assert.equal(selected().eligible, false);
    requests[1].resolve({ signedIn: true, passes: [] });
    await newer;
    assert.equal(selected().eligible, false);
    const reissue = reader.read("one");
    requests[2].resolve({ signedIn: true, passes: [{ provider, status: "active" }] });
    await reissue;
    assert.equal(selected().eligible, true);
    assert.equal(selectedPassState(state, second, current).status, "revoked");
  });
}
