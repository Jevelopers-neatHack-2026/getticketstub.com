import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const code = ts.transpileModule(readFileSync(new URL("../src/customer/account/useAccount.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function setup() {
  const reads = [], exits = [], events = [], snapshots = [];
  const api = {
    me() { const d = deferred(); reads.push(d); return d.promise; },
    signOut() { const d = deferred(); exits.push(d); return d.promise; },
  };
  const exports = {};
  vm.runInNewContext(code, { exports, require(name) {
    if (name === "react") return {
      useCallback: (fn) => fn,
      useSyncExternalStore(subscribe, snapshot, server) {
        assert.equal(server().status, "loading");
        subscribe(() => snapshots.push(snapshot().status));
        return snapshot();
      },
    };
    if (name === "./api") return { api };
    if (name === "./saving") return { useSavingOff: () => false };
    if (name === "@/customer/flows/events") return { flow: (name, data) => events.push([name, data.result]) };
    throw new Error(`Unexpected import: ${name}`);
  } });
  return { store: exports, reads, exits, events, snapshots };
}

const account = { id: "a", email: "a@example.test" };

function verifierFor(store) {
  const mountCode = ts.transpileModule(readFileSync(new URL("../src/customer/studio/webmcp/WebMcpMount.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let verify;
  const exports = {};
  vm.runInNewContext(mountCode, { exports, AbortController, require(name) {
    if (name === "next/navigation") return { usePathname: () => "/" };
    if (name === "react") return { useEffect: (fn) => fn() };
    if (name === "@/customer/account/useAccount") return store;
    if (name === "./config") return { isWebMcpConfig: () => true };
    if (name === "./context") return { useWebMcpBridge: () => ({}) };
    if (name === "./tools") return {
      detectModelContext: () => ({}),
      mountWebMcpTools: (_surface, context) => { verify = context.verifySession; },
    };
    throw new Error(`Unexpected import: ${name}`);
  } });
  exports.WebMcpMount({ config: { enabled: true } });
  return verify;
}

test("session verification rejects a refresh invalidated by pending sign-out", async () => {
  const { store, reads, exits } = setup();
  const initial = store.refreshAccount();
  reads[0].resolve(account);
  await initial;
  const verify = verifierFor(store);
  // useAccount subscribes on mount, so settle its initial background read first.
  reads[1].resolve(account);
  await store.refreshAccount();
  const checking = verify();
  const exiting = store.signOut();
  reads[2].resolve(null);
  assert.equal(await checking, false);
  assert.equal(store.getAccountState().account, account);
  exits[0].resolve();
  await exiting;
});

test("refresh reports invalidation to every coalesced reader, including failures", async () => {
  for (const fails of [false, true]) {
    const { store, reads, exits } = setup();
    const old = store.refreshAccount();
    const shared = store.refreshAccount();
    const exiting = store.signOut();
    if (fails) reads[0].reject(new Error("offline")); else reads[0].resolve(account);
    assert.equal(await old, false);
    assert.equal(await shared, false);
    const during = store.refreshAccount();
    assert.equal(await during, false);
    assert.equal(reads.length, 1);
    exits[0].resolve();
    await exiting;
    const fresh = store.refreshAccount();
    reads[1].resolve(account);
    assert.equal(await fresh, true);
  }
});

test("initial loading and concurrent reads coalesce, including failure", async () => {
  const { store, reads, snapshots } = setup();
  assert.equal(store.useAccount().status, "loading");
  const first = store.refreshAccount();
  assert.equal(first, store.refreshAccount());
  assert.equal(reads.length, 1);
  reads[0].reject(new Error("offline"));
  assert.equal(await first, false);
  assert.equal(store.getAccountState().status, "out");
  assert.deepEqual(snapshots, ["out"]);
});

for (const offline of [false, true]) {
  for (const settleBeforeExit of [false, true]) {
    test(`obsolete replies cannot restore account ${settleBeforeExit ? "during" : "after"} ${offline ? "offline" : "successful"} sign-out`, async () => {
      const { store, reads, exits, events, snapshots } = setup();
      store.useAccount();
      const old = store.refreshAccount();
      const exiting = store.signOut();
      if (settleBeforeExit) { reads[0].resolve(account); await old; assert.equal(store.getAccountState().status, "loading"); }
      if (offline) exits[0].reject(new Error("offline")); else exits[0].resolve();
      await exiting;
      if (!settleBeforeExit) { reads[0].resolve(account); await old; }
      assert.equal(store.getAccountState().status, "out");
      assert.deepEqual(snapshots, ["out"]);
      assert.deepEqual(events, [["sign_out", offline ? "offline" : "done"]]);
      const fresh = store.refreshAccount();
      assert.equal(reads.length, 2);
      reads[1].resolve(account);
      await fresh;
      assert.equal(store.getAccountState().account, account);
    });
  }
}

test("pending sign-out rejects verification and reads before it finishes", async () => {
  for (const initialStatus of ["loading", "out", "in"]) {
    const { store, reads, exits } = setup();
    if (initialStatus !== "loading") {
      const initial = store.refreshAccount();
      reads[0].resolve(initialStatus === "in" ? account : null);
      await initial;
    }
    let verify;
    if (initialStatus === "in") {
      verify = verifierFor(store);
      reads.at(-1).resolve(account);
      await store.refreshAccount();
    }
    const count = reads.length;
    const exiting = store.signOut();
    const during = store.refreshAccount();
    if (reads.length > count) reads.at(-1).resolve(account);
    assert.equal(await during, false);
    if (verify) assert.equal(await verify(), false);
    assert.equal(reads.length, count);
    assert.equal(store.getAccountState().status, initialStatus);
    exits[0].resolve();
    await exiting;
    assert.equal(store.getAccountState().status, "out");
  }
});

test("reads stay blocked until all overlapping sign-outs finish", async () => {
  for (const firstOffline of [false, true]) {
    const { store, reads, exits } = setup();
    const first = store.signOut();
    const second = store.signOut();
    if (firstOffline) exits[0].reject(new Error("offline")); else exits[0].resolve();
    await first;
    const during = store.refreshAccount();
    if (reads.length) reads[0].resolve(account);
    assert.equal(await during, false);
    assert.equal(reads.length, 0);
    assert.equal(store.getAccountState().status, "out");
    exits[1].resolve();
    await second;
    const fresh = store.refreshAccount();
    reads[0].resolve(account);
    assert.equal(await fresh, true);
    assert.equal(store.getAccountState().account, account);
  }
});

test("a stale failure after sign-out cannot detach the next refresh", async () => {
  const { store, reads, exits } = setup();
  store.useAccount();
  const old = store.refreshAccount();
  const exiting = store.signOut();
  exits[0].resolve();
  await exiting;
  const fresh = store.refreshAccount();
  reads[0].reject(new Error("stale"));
  await old;
  assert.equal(store.getAccountState().status, "out");
  assert.equal(store.refreshAccount(), fresh);
  assert.equal(reads.length, 2);
  reads[1].resolve(account);
  await fresh;
  assert.equal(store.getAccountState().account, account);
});

test("an offline account refresh retains the cached account without confirming it", async () => {
  const { store, reads } = setup();
  const initial = store.refreshAccount();
  reads[0].resolve(account);
  assert.equal(await initial, true);
  assert.equal(store.accountRefreshFailures(), 0);
  const offline = store.refreshAccount();
  reads[1].reject(new Error("offline"));
  assert.equal(await offline, false);
  assert.equal(store.accountRefreshFailures(), 1);
  assert.equal(store.getAccountState().account, account);
  const retry = store.refreshAccount();
  reads[2].resolve(account);
  assert.equal(await retry, true);
  assert.equal(store.accountRefreshFailures(), 1);
});
