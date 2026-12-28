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
