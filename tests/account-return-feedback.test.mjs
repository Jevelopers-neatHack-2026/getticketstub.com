import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/customer/account/${file}`, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const code = compile("AccountRoot.tsx");
const organizerCode = compile("organizerSignIn.ts");
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function fixture(query = "?signedIn=1", pathname = "/wall") {
  const cells = [], effects = [], events = [], opens = [], listeners = new Map();
  let index = 0, state = { status: "loading" }, savingOff = false, syncCalls = 0;
  const refresh = deferred(), sync = deferred(), exports = {};
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const react = {
    useState(init) { const i = index++; if (!(i in cells)) cells[i] = typeof init === "function" ? init() : init; return [cells[i], value => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(value) { const i = index++; return cells[i] ??= { current: value }; },
    useEffect(fn, deps) { const i = index++, old = cells[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
  };
  const location = new URL(`https://example.test${pathname}${query}#x`);
  const window = { location, history: { replaceState(_state, _title, url) { location.href = new URL(url, location.href).href; } }, addEventListener(k, fn) { listeners.set(k, fn); }, removeEventListener(k) { listeners.delete(k); } };
  const modules = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "@/customer/desk/Desk": { Stamped: "stamp", TearLink: "button" },
    "@/customer/studio/feedback": { haptic() {} },
    "@/customer/feedback-messages/messages": { messageFor: () => ({ message: "Link expired.", action: { label: "Send a fresh link" } }) },
    "./SignInSheet": { SignInSheet: "sheet" }, "./WallRecovery": { WallRecovery: "recovery" },
    "./signin": { useSignInRequest: () => null, closeSignIn() {}, markPayResumed() {}, payReturnTo: () => { const u = new URL(location.href); u.searchParams.set("resume", "pay"); return `${u.pathname}${u.search}`; }, openSignIn: arg => opens.push(arg) },
    "./sync": { syncNow: () => { syncCalls++; return sync.promise; }, startSync: () => () => {}, WALL_SYNC_RESULT: "sync" },
    "./useAccount": { useAccount: () => ({ status: state.status, savingOff }), getAccountState: () => state, refreshAccount: () => refresh.promise },
    "./saving": { isSavingOff: () => savingOff, SAVING_OFF_LINE: "Saving is off on this preview. Your stubs stay on this device." },
    "@/customer/flows/events": { flow: (name, data) => events.push([name, data.result]) }, "./account.module.css": { default: {} },
  };
  const storage = new Map(), organizer = {};
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  vm.runInNewContext(organizerCode, { exports: organizer, require: name => modules[name], localStorage });
  modules["./organizerSignIn"] = organizer;
  let draft, pendingPublish = false;
  vm.runInNewContext(code, { exports, require: name => modules[name], window, document: { addEventListener() {}, removeEventListener() {} }, URLSearchParams, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {} });
  const render = () => {
    index = 0;
    const tree = exports.AccountRoot();
    if (draft) organizer.useOrganizerSignIn(draft, pendingPublish);
    effects.splice(0).forEach(fn => fn());
    return tree;
  };
  const all = node => node == null || typeof node !== "object" ? [] : [node, ...[].concat(node.props?.children ?? []).flatMap(all)];
  const text = () => JSON.stringify(render());
  return { organizer, storage, setDraft: (value, pending = false) => { draft = value; pendingPublish = pending; }, render, text, refresh, sync, events, opens, get syncCalls() { return syncCalls; }, setState: v => { state = v; }, setOff: v => { savingOff = v; }, cleanup: () => cells.forEach(c => c?.cleanup?.()), buttons: () => all(render()).filter(n => n.type === "button") };
}
const account = id => ({ status: "in", account: { id, email: "example@example.test" } });

test("unconfirmed return offers a fresh sign-in and never starts return sync", async () => {
  const f = fixture(); f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  assert.equal(f.syncCalls, 0); assert.match(f.text(), /sign in/i); assert.doesNotMatch(f.text(), /Saved|You're signed in/);
  f.buttons()[0].props.onClick(); assert.equal(f.opens[0].reason, "save");
  assert.deepEqual(f.events.map(e => [...e]), [["sign_in_return", "not_signed_in"]]);
});


test("signed-out return with saving disabled shows local-only feedback", async () => {
  const f = fixture(); f.render(); f.setState({ status: "out" }); f.setOff(true); f.refresh.resolve(); await flush();
  assert.match(f.text(), /Saving is off/); assert.doesNotMatch(f.text(), /sign in again/i);
  assert.equal(f.buttons().length, 0); assert.equal(f.syncCalls, 0);
});

test("account retry returns to the account page", async () => {
  const f = fixture("?signedIn=1", "/account");
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  f.buttons()[0].props.onClick();
  assert.deepEqual({ ...f.opens[0] }, { reason: "save", returnTo: "/account" });
});

const claimDraft = {
  design: { title: "Original" }, publish: "claim",
  list: { headers: ["Guest", "Seat"], rows: [["Guest", "A1"]] },
  map: { name: 0, seat: 1, extra: -1 },
};

test("organizer retry without a restored request leaves the wizard at Design", async () => {
  const f = fixture("?signedIn=1", "/organizer");
  assert.equal(f.organizer.takeDraft(), null);
  f.setDraft({ ...claimDraft, publish: "print", list: null });
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  f.buttons()[0].props.onClick();
  assert.equal(f.opens[0].returnTo, "/organizer");
  assert.equal(f.storage.size, 0);
  assert.equal(f.organizer.takeDraft(), null);
});

test("selecting guest links without requesting publication does not schedule a publish on retry", async () => {
  const f = fixture("?signedIn=1", "/organizer/");
  f.setDraft(claimDraft);
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  f.buttons()[0].props.onClick();
  assert.equal(f.opens[0].returnTo, "/organizer");
  assert.equal(f.organizer.takeDraft(), null);
});

test("only guest link requests with mapped names can be saved or restored", () => {
  const f = fixture();
  for (const change of [
    { publish: "print" }, { list: null }, { list: { rows: [] } },
    { map: { name: 2 } }, { list: { rows: [[" ", "A1"]] } },
  ]) {
    const draft = { ...claimDraft, ...change };
    f.organizer.signInToPublish(draft);
    assert.equal(f.storage.size, 0);
    f.storage.set("ticketstub.organizer.draft.v1", JSON.stringify({ ...draft, at: Date.now() }));
    assert.equal(f.organizer.takeDraft(), null);
    assert.equal(f.storage.size, 0);
  }
});

test("organizer retry saves the edited draft again for the next publish return", async () => {
  const f = fixture("?signedIn=1", "/organizer");
  f.organizer.signInToPublish(claimDraft);
  const restored = f.organizer.takeDraft();
  assert.equal(f.organizer.takeDraft(), null);
  f.setDraft(restored, true);
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  const edits = { design: { title: "Updated" }, list: { ...claimDraft.list, rows: [["Guest", "B2"]] } };
  f.setDraft({ ...restored, ...edits }, true);
  f.buttons()[0].props.onClick();
  assert.equal(f.opens[1].reason, "claim");
  assert.equal(f.opens[1].returnTo, "/organizer");
  const next = f.organizer.takeDraft();
  assert.equal(next.publish, "claim");
  assert.deepEqual(JSON.parse(JSON.stringify(next.design)), edits.design);
  assert.deepEqual(JSON.parse(JSON.stringify(next.list)), edits.list);
  assert.equal(f.organizer.takeDraft(), null);
  assert.equal(f.syncCalls, 0);
});

test("saving becoming unavailable replaces an outstanding retry with local-only feedback", async () => {
  const f = fixture();
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  assert.match(f.text(), /couldn't confirm/);
  f.setOff(true);
  assert.match(f.text(), /Saving is off/);
  assert.doesNotMatch(f.text(), /couldn't confirm/);
  assert.equal(f.buttons().length, 0);
  assert.equal(f.syncCalls, 0);
});

test("unconfirmed checkout retry preserves the pay destination without sign-in hints", async () => {
  const f = fixture("?resume=pay&signedIn=1&item=123", "/checkout"); f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  f.buttons()[0].props.onClick();
  assert.equal(f.opens[0].reason, "checkout");
  assert.equal(f.opens[0].returnTo, "/checkout?resume=pay&item=123");
  assert.equal(f.syncCalls, 0);
});

test("unconfirmed claim retries preserve guest and set destinations without sign-in hints", async () => {
  for (const path of ["/claim/g/example", "/claim/summer-set"]) {
    const f = fixture("?signedIn=1&signin=expired&source=email", path); f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
    f.buttons()[0].props.onClick();
    assert.equal(f.opens[0].reason, "claim");
    assert.equal(f.opens[0].returnTo, `${path}?source=email`);
    assert.equal(f.syncCalls, 0);
  }
});

test("sign-in confirmed later clears the unconfirmed banner", async () => {
  const f = fixture("?resume=pay&signedIn=1", "/checkout"); f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  assert.match(f.text(), /couldn't confirm your sign-in/);
  f.setState(account("a")); f.render(); await flush();
  assert.doesNotMatch(f.text(), /couldn't confirm your sign-in/);
  assert.equal(f.buttons().length, 0);
});

test("failed refresh without a confirmed account recovers safely", async () => {
  const f = fixture(); f.render(); f.setState({ status: "out" }); f.refresh.reject(new Error("offline")); await flush();
  assert.equal(f.syncCalls, 0); assert.match(f.text(), /sign in/i);
});

test("disabled saving never claims a server save", async () => {
  const f = fixture(); f.render(); f.setState(account("a")); f.setOff(true); f.refresh.resolve(); await flush();
  if (f.syncCalls) { f.sync.resolve({ ok: true, count: 2 }); await flush(); }
  assert.match(f.text(), /Saving is off/); assert.doesNotMatch(f.text(), /Saved\./);
});

test("confirmed account and successful sync show saved", async () => {
  const f = fixture(); f.render(); f.setState(account("a")); f.refresh.resolve(); await flush(); assert.equal(f.syncCalls, 1);
  f.sync.resolve({ ok: true, count: 2, remoteAcknowledged: true }); await flush();
  assert.match(f.text(), /2 stubs on your wall/); assert.deepEqual(f.events.map(e => [...e]), [["sign_in_return", "signed_in"]]);
});

test("late sync result after account change or cleanup is suppressed", async () => {
  for (const end of ["change", "cleanup"]) {
    const f = fixture(); f.render(); f.setState(account("a")); f.refresh.resolve(); await flush();
    if (end === "change") f.setState(account("b")); else f.cleanup();
    f.sync.resolve({ ok: true, count: 1 }); await flush(); assert.doesNotMatch(f.text(), /Saved|stub on your wall/);
  }
});

test("expired link offers a fresh link and suppresses post-cleanup banner", async () => {
  const f = fixture("?signin=expired"); f.render(); await flush(); assert.match(f.text(), /Link expired/); f.buttons()[0].props.onClick(); assert.equal(f.opens[0].reason, "save");
  assert.equal(f.syncCalls, 0); assert.deepEqual(f.events.map(e => [...e]), [["sign_in_return", "expired"]]);
  const g = fixture("?signin=expired"); g.render(); g.cleanup(); await flush(); assert.doesNotMatch(g.text(), /Link expired/);
});

test("saving disabled during sync takes precedence over a successful local result", async () => {
  const f = fixture(); f.render(); f.setState(account("a")); f.refresh.resolve(); await flush();
  f.setOff(true); f.sync.resolve({ ok: true, count: 3 }); await flush();
  assert.match(f.text(), /Saving is off/); assert.doesNotMatch(f.text(), /Saved\./);
});

test("cleanup before refresh prevents return sync and banner", async () => {
  const f = fixture(); f.render(); f.cleanup(); f.setState(account("a")); f.refresh.resolve(); await flush();
  assert.equal(f.syncCalls, 0); assert.doesNotMatch(f.text(), /Saved|sign in again/);
});

test("sync failure and local persistence failure retain distinct feedback", async () => {
  for (const [result, pattern] of [[{ ok: false, count: 0 }, /reach the server/], [{ ok: false, count: 1, localPersistenceFailed: true, remoteAcknowledged: true }, /browser could not safely update/]]) {
    const f = fixture(); f.render(); f.setState(account("a")); f.refresh.resolve(); await flush(); f.sync.resolve(result); await flush();
    assert.match(f.text(), pattern);
  }
});
