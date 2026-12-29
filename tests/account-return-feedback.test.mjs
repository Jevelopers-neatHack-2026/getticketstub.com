import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import ts from "typescript";

const compile = file => ts.transpileModule(readFileSync(new URL(`../src/customer/account/${file}`, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const code = compile("AccountRoot.tsx");
const organizerCode = compile("organizerSignIn.ts");
const clientCode = compile("../../app/organizer/OrganizerClient.tsx");
const publicationCode = compile("../../app/organizer/useClaimPublication.ts");
const sheetCode = compile("SignInSheet.tsx");
const signinCode = compile("signin.ts");
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
function fixture(query = "?signedIn=1", pathname = "/wall", clientStorage, clock = Date, tabStorage = new Map()) {
  const cells = [], effects = [], events = [], opens = [], accepted = [], listeners = new Map();
  let refreshCalls = 0, refreshFailures = 0, resumes = 0, index = 0, state = { status: "loading" }, savingOff = false, syncCalls = 0;
  let session, publishFailure, progressError, publishWait, linkWait, refreshWait, pendingRefresh, refreshFails = false;
  const refresh = deferred(), sync = deferred(), exports = {};
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const react = {
    useSyncExternalStore: (_, snapshot) => snapshot(),
    useMemo(fn, deps) {
      const i = index++, old = cells[i];
      if (!old || deps.some((v, j) => v !== old.deps[j])) cells[i] = { deps, value: fn() };
      return cells[i].value;
    },
    useId: () => "id",
    useState(init) { const i = index++; if (!(i in cells)) cells[i] = typeof init === "function" ? init() : init; return [cells[i], value => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(value) { const i = index++; return cells[i] ??= { current: value }; },
    useEffect(fn, deps) { const i = index++, old = cells[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
  };
  react.useLayoutEffect = react.useEffect;
  const location = new URL(`https://example.test${pathname}${query}#x`);
  const window = { location, history: { replaceState(_state, _title, url) { location.href = new URL(url, location.href).href; } }, addEventListener(k, fn) { listeners.set(k, fn); }, removeEventListener(k) { listeners.delete(k); } };
  const modules = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "@/customer/desk/Desk": { Stamped: "stamp", TearLink: "button" },
    "@/customer/studio/types": { MATERIALS: [{ id: "print" }], EDITIONS: [], formatMoney: String, withGuestName: stub => stub },
    "@/customer/studio/feedback": { haptic() {}, play() {} },
    "@/customer/feedback-messages/messages": { messageFor: () => ({ message: "Link expired.", action: { label: "Send a fresh link" } }) },
    "./SignInSheet": { SignInSheet: "sheet" }, "./WallRecovery": { WallRecovery: "recovery" },
    "./sync": { syncNow: () => { syncCalls++; const accountId = state.status === "in" ? state.account.id : null; return sync.promise.then(result => ({ ...result, accountId: result.accountId ?? accountId })); }, startSync: () => () => {}, WALL_SYNC_RESULT: "sync" },
    "./useAccount": {
      useAccount: () => ({ status: state.status, account: state.account ?? null, savingOff }),
      getAccountState: () => state,
      accountRefreshFailures: () => refreshFailures,
      pendingAccountRefresh: () => pendingRefresh,
      refreshAccount: () => {
        refreshCalls++;
        if (refreshFails) { refreshFailures++; return Promise.resolve(false); }
        if (refreshWait) {
          pendingRefresh = refreshWait.promise.then(value => { state = value; return true; }).catch(() => { refreshFailures++; return false; })
            .finally(() => { pendingRefresh = undefined; });
          return pendingRefresh;
        }
        if (session) return Promise.resolve().then(() => { state = session; return true; });
        return refresh.promise.then(() => true);
      },
    },
    "./saving": { isSavingOff: () => savingOff, SAVING_OFF_LINE: "Saving is off on this preview. Your stubs stay on this device." },
    "@/customer/flows/events": { storageFailure() {}, errorCode: () => "offline", flow(name, data) {
      if (name === "sign_in_return") events.push([name, data.result]);
      if (name === "organizer_publish" && data.result === "server") accepted.push(data);
    } }, "./account.module.css": { default: {} },
  };
  const signin = {};
  vm.runInNewContext(signinCode, { exports: signin, require: name => modules[name], window, URL, URLSearchParams });
  modules["./signin"] = {
    ...signin,
    openSignIn(arg) { opens.push(arg); signin.openSignIn(arg); },
    markPayResumed() { resumes++; signin.markPayResumed(); },
  };
  const sheet = {}, links = [];
  const lostResponse = new Error("offline");
  let loseResponse = false;
  modules["./api"] = {
    ApiError: class extends Error {},
    EMAIL_RE: /.+@.+/,
    api: {
      async link(email, reason, returnTo) {
        links.push({ email, reason, returnTo });
        if (loseResponse) throw lostResponse;
        if (linkWait) return linkWait.promise;
        return { ok: true };
      },
    },
  };
  modules["./saving"].useSavingOff = () => savingOff;
  modules["@/customer/feedback-messages/progress"] = { useProgress: () => {
    const generation = react.useRef(0);
    return {
      run: async fn => { const mine = ++generation.current; try { const value = await fn(); return mine === generation.current ? value : undefined; } catch (e) { if (mine !== generation.current) return; if (e === publishFailure || e?.code === "signin_baseline_unavailable") { progressError = e.code; return; } if (e !== lostResponse && e?.code !== "signin_link_unconfirmed") throw e; } },
      reset() { generation.current++; progressError = undefined; }, state: progressError ? { phase: "failed", code: progressError } : { phase: "idle" },
    };
  } };
  const sheetBody = () => {
    index = sheetStart;
    let body = sheet.SignInSheet({ request: signin.useSignInRequest() }).props.children;
    while (typeof body?.type === "function") body = body.type(body.props);
    return body;
  };
  const storage = clientStorage ?? new Map(), organizer = {};
  const localStorage = {
    get length() { return storage.size; },
    key: index => [...storage.keys()][index] ?? null,
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  const sessionStorage = { getItem: key => tabStorage.get(key) ?? null, setItem: (key, value) => tabStorage.set(key, value), removeItem: key => tabStorage.delete(key) };
  const document = { addEventListener: window.addEventListener, removeEventListener: window.removeEventListener };
  vm.runInNewContext(organizerCode, { exports: organizer, document, require: name => modules[name], localStorage, sessionStorage, window, URL, Date: clock, crypto: { randomUUID } });
  modules["./organizerSignIn"] = organizer;
  vm.runInNewContext(sheetCode, { exports: sheet, window, URL, require: name => modules[name] ?? { default: {} } });
  const client = {}, publications = [];
  if (clientStorage) {
    const defaults = () => ({ setId: "same", locks: {}, allowed: [] });
    const publication = {};
    const roster = (rows, map) => rows.map((row, i) => ({
      rowId: String(i), name: row[map.name], seat: row[map.seat], quantity: 1, included: true, address: {}, fieldSources: {},
    }));
    Object.assign(modules, {
      "@/customer/account/organizerSignIn": organizer,
      "@/customer/account/signin": modules["./signin"],
      "./useClaimPublication": publication,
      "@/customer/account/useAccount": modules["./useAccount"],
      "@/customer/account/api": { api: { async publishEvent(...args) { publications.push(args); if (publishFailure) throw publishFailure; if (publishWait) return publishWait.promise; return { claims: args[2] }; } } },
      "@/customer/pages/useMounted": { useMounted: () => true },
      "@/customer/pages/ui": { ui: {} },
      "@/customer/pages/organizer": {
        defaultDesign: defaults, reportOpeningStep(seen) { seen.current = true; }, reportStepMove() {}, designStub: defaults, encodeDesign: () => "",
        buildBulkOrderQuote: () => ({ shipments: [], rowErrors: [] }), parseCsv: () => claimDraft.list, autoMatch: () => claimDraft.map,
        autoMatchBulkColumns: defaults, extractRosterParticipants: roster, csvSummary: defaults, mappedCounts: defaults,
        initialRosterMapping: (_, rows) => ({ map: claimDraft.map, bulkMap: claimDraft.map, participants: roster(rows, claimDraft.map) }),
      },
      "@/customer/pages/roster-preview": {
        projectRoster: rows => rows.filter(row => row.included).map(row => ({ ...row, id: row.rowId })),
        previewIndex: () => -1, claimGuestError: () => null, batchRowLabel: () => "",
      },
      "@/customer/pages/organizer-run": {
        createRunTracker: () => ({ invalidate() {} }), runPlayback: () => null,
      },
      "@/customer/pages/commerce": { FINISHES: [], finishPrices: defaults, finishMarks: defaults, sizesFor: () => [], defaultSize: () => "", quote: defaults, gateFor: defaults },
      "@/customer/pages/capabilities": { statusMark: () => null, SIZE_COPY: { "": {} } },
      "@/customer/pages/ticket-stickers": { evaluateTicketStickerAvailability: defaults, estimateUnverifiedStickerUnits: defaults, comparePaperVsStickerQuotes: defaults },
      "@/customer/studio/stub/fonts": { checkBatchTypography: () => ({ ok: true }) },
      "@/customer/studio/assets/assets": { validateBatchOwnAssets: () => ({ ok: true, warnings: [] }), validateOwnAssetsForOutput: () => ({ ok: true }) },
    });
    modules["@/customer/desk/Desk"].Stamp = "button";
    modules["@/customer/desk/Desk"].PaperButton = "button";
    vm.runInNewContext(publicationCode, { exports: publication, require: name => modules[name] });
    vm.runInNewContext(clientCode, { exports: client, require: name => modules[name] ?? { default: {} } });
  }
  let draft, pendingPublish = false;
  vm.runInNewContext(code, { exports, require: name => modules[name], window, document, URLSearchParams, setTimeout: () => 1, clearTimeout() {}, setInterval: fn => listeners.set("poll", fn), clearInterval: () => listeners.delete("poll") });
  let sheetStart = 0;
  const render = () => {
    index = 0;
    const tree = exports.AccountRoot();
    if (clientStorage) tree.props.children.push(client.default());
    if (draft) organizer.useOrganizerSignIn(draft, pendingPublish, () => {});
    sheetStart = index;
    effects.splice(0).forEach(fn => fn());
    return tree;
  };
  const all = node => node == null || typeof node !== "object" ? [] : [node, ...[].concat(node.props?.children ?? []).flatMap(all)];
  const text = () => JSON.stringify(render());
  return {
    setSession(value) { session = value; },
    failRefresh(value) { refreshFails = value; },
    failPublish(value) { publishFailure = value; },
    delayPublish(value) { publishWait = value; },
    delayRefresh(value) { refreshWait = value; },
    delayLink(value) { linkWait = value; },
    sheetText: () => JSON.stringify(sheetBody()),
    retrySheet() { all(sheetBody()).find(n => n.props.onRetry).props.onRetry(); },
    get linkCount() { return links.length; },
    beginLink(email, lost = false) {
      render();
      loseResponse = lost;
      all(sheetBody()).find(n => n.props.id === "signin-email").props.onChange({ target: { value: email } });
      sheetBody().props.onSubmit({ preventDefault() {} });
      render();
      return links.at(-1)?.returnTo;
    },
    async sendLink(email, lost = false) {
      const link = this.beginLink(email, lost);
      await flush();
      render();
      return link ?? links.at(-1)?.returnTo;
    },
    changeEmail() { all(sheetBody()).find(n => n.props.children === "Use a different email").props.onClick(); render(); },
    signin, listeners, publications, accepted, controls: () => all(render()), get refreshCalls() { return refreshCalls; }, get resumes() { return resumes; },
    organizer, storage, tabStorage, goReturn: (url = opens.at(-1).returnTo) => { location.href = new URL(url, location.href).href; }, setDraft: (value, pending = false) => { draft = value; pendingPublish = pending; }, render, text, refresh, sync, events, opens, get syncCalls() { return syncCalls; }, setState: v => { state = v; }, setOff: v => { savingOff = v; }, cleanup: () => cells.forEach(c => c?.cleanup?.()), buttons: () => all(render()).filter(n => n.type === "button") };
}
const account = (id, email = "example@example.test", sessionMarker = id) => ({ status: "in", account: { id, email, sessionMarker } });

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
  design: { setId: "same", title: "Original", locks: {}, allowed: [] }, publish: "claim",
  fileName: "guests.csv", material: "print", finish: "foil", sizePick: null,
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
    const id = randomUUID();
    f.storage.set(`ticketstub.organizer.draft.v2.${id}`, JSON.stringify({ ...draft, at: Date.now() }));
    f.goReturn(`/organizer?publishDraft=${id}`);
    assert.equal(f.organizer.takeDraft(), null);
    assert.equal(f.storage.size, 0);
  }
});

test("organizer retry saves the edited draft again for the next publish return", async () => {
  const f = fixture("?signedIn=1", "/organizer");
  f.organizer.signInToPublish(claimDraft);
  f.goReturn(f.opens.at(-1).returnTo + "&signedIn=1");
  const restored = f.organizer.takeDraft();
  assert.equal(f.organizer.takeDraft(), null);
  f.setDraft(restored, true);
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  const edits = { design: { ...claimDraft.design, title: "Updated" }, list: { ...claimDraft.list, rows: [["Guest", "B2"]] } };
  f.setDraft({ ...restored, ...edits }, true);
  f.buttons()[0].props.onClick();
  assert.equal(f.opens[1].reason, "claim");
  assert.match(f.opens[1].returnTo, /^\/organizer\?publishDraft=/);
  f.goReturn();
  const next = f.organizer.takeDraft();
  assert.equal(next.publish, "claim");
  assert.deepEqual(JSON.parse(JSON.stringify(next.design)), edits.design);
  assert.deepEqual(JSON.parse(JSON.stringify(next.list)), edits.list);
  assert.equal(f.organizer.takeDraft(), null);
  assert.equal(f.syncCalls, 0);
});

test("anonymous sharing cancels named publication through banner retry and a second return", async () => {
  for (const saveAgain of [false, true]) {
    const storage = new Map();
    const f = fixture("?signedIn=1", "/organizer", storage);
    f.organizer.signInToPublish({ ...claimDraft, design: { setId: "set", locks: {}, allowed: [] } });
    f.goReturn(f.opens.at(-1).returnTo + "&signedIn=1");
    f.signin.closeSignIn();
    f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
    const click = label => f.buttons().find(b => b.props.children === label).props.onClick();
    if (saveAgain) {
      click("Sign in to publish");
      f.signin.closeSignIn();
      assert.equal(storage.size, 1);
    }
    click("Share one link without guest names");
    const other = fixture("", "/organizer", storage);
    other.organizer.signInToPublish({ ...claimDraft, design: { setId: "other", locks: {}, allowed: [] } });
    const otherReturn = other.opens.at(-1).returnTo;
    click("Sign in");
    assert.equal(f.opens.at(-1).returnTo, "/organizer");
    const next = fixture("?signedIn=1", "/organizer", storage);
    next.render(); next.setState(account("a")); next.refresh.resolve(); await flush(); next.render();
    assert.equal(next.publications.length, 0);
    assert.equal(storage.size, 1);
    other.goReturn(otherReturn);
    assert.equal(other.organizer.takeDraft().design.setId, "other");
    f.setState(account("a")); f.render();
    assert.equal(f.publications.length, 0);
  }
});

const namedDraft = { ...claimDraft, design: { setId: "same", locks: {}, allowed: [] } };

for (const choice of ["anonymous sharing", "print"]) {
  test(`${choice} cancels both sign-in attempts and preserves the same set in another tab`, async () => {
    const storage = new Map();
    const f = fixture("", "/organizer", storage);
    f.organizer.signInToPublish(namedDraft);
    f.goReturn();
    f.signin.closeSignIn();
    f.render();
    f.setState({ status: "out" });
    const other = fixture("", "/organizer", storage);
    other.organizer.signInToPublish(namedDraft);
    const returns = [];
    for (let i = 0; i < 2; i++) {
      f.buttons().find(b => b.props.children === "Sign in to publish").props.onClick();
      returns.push(await f.sendLink("example@example.test"));
      f.signin.closeSignIn();
    }
    assert.notEqual(returns[0], returns[1]);
    if (choice === "print") f.controls().find(c => c.props.label === "How to publish").props.onChange("print");
    else f.buttons().find(b => b.props.children === "Share one link without guest names").props.onClick();
    for (const url of returns) {
      const next = fixture("", "/organizer", storage);
      next.goReturn(url + "&signedIn=1");
      next.render(); next.setState(account("a")); next.refresh.resolve(); await flush(); next.render();
      assert.equal(next.publications.length, 0);
    }
    other.goReturn();
    assert.equal(other.organizer.takeDraft()?.design.setId, "same");
    assert.equal(storage.size, 0);
  });
}

test("reopening sign-in retires the earlier URL before the new one returns", () => {
  const f = fixture();
  f.organizer.signInToPublish(namedDraft);
  f.organizer.signInToPublish({ ...namedDraft, fileName: "edited.csv" });
  assert.equal(f.storage.size, 1);
  f.goReturn(f.opens[0].returnTo);
  assert.equal(f.organizer.takeDraft(), null);
  f.goReturn();
  assert.equal(f.organizer.takeDraft()?.fileName, "edited.csv");
});

test("a failed replacement cannot restore the superseded guest list", () => {
  const f = fixture();
  f.organizer.signInToPublish(namedDraft);
  f.storage.set = () => { throw new Error("quota"); };
  f.organizer.signInToPublish({ ...namedDraft, fileName: "edited.csv" });
  assert.equal(f.opens[1].returnTo, "/organizer");
  assert.match(f.opens[1].lede, /couldn't save/i);
  f.goReturn(f.opens[0].returnTo);
  assert.equal(f.organizer.takeDraft(), null);
});

const legacyKey = "ticketstub.organizer.draft.v1";
const legacyDraft = at => JSON.stringify({
  ...namedDraft, at,
  design: { ...namedDraft.design, v: 1, title: "Before deployment", organizer: "", edition: "classic",
    allowed: ["classic", "minimal"], locks: { logo: true, title: true } },
});

test("a pre-deployment link offers one-time guest list recovery and requires explicit publication", async () => {
  const storage = new Map([[legacyKey, legacyDraft(Date.now() - 29 * 60_000)]]);
  const f = fixture("?signedIn=1", "/organizer", storage);
  f.render(); f.setState(account("a")); f.refresh.resolve(); await flush(); f.render();
  const button = label => f.buttons().find(b => b.props.children === label);
  assert.ok(button("Add your guest list"));
  assert.ok(storage.has(legacyKey));
  assert.equal(f.publications.length, 0);
  button("Restore guest list").props.onClick();
  f.render(); await flush();
  assert.equal(storage.has(legacyKey), false);
  assert.equal(button("Restore guest list"), undefined);
  assert.equal(f.publications.length, 0);
  button("Publish 1 guest link").props.onClick();
  await flush();
  assert.equal(f.publications.length, 1);
  assert.equal(f.publications[0][0], "Before deployment");
  assert.deepEqual(JSON.parse(JSON.stringify(f.publications[0][2])), [{ name: "Guest", seat: "A1" }]);
});

test("a new sign-in saves and restores only its own draft alongside a valid legacy draft", async () => {
  const raw = legacyDraft(Date.now());
  const storage = new Map([[legacyKey, raw]]);
  const f = fixture("", "/organizer", storage);
  f.organizer.signInToPublish({ ...namedDraft, design: { ...namedDraft.design, title: "New event" } });
  assert.equal(storage.get(legacyKey), raw);
  const next = fixture("", "/organizer", storage);
  next.goReturn(await f.sendLink("example@example.test"));
  next.setState(account("a")); next.render(); next.render(); await flush();
  assert.equal(next.publications.length, 1);
  assert.equal(next.publications[0][0], "New event");
  assert.equal(storage.get(legacyKey), raw);
  assert.doesNotMatch(next.text(), /Restore guest list/);
});

test("a stale recovery offer cannot consume another tab's newer legacy draft", () => {
  const now = Date.now();
  const storage = new Map([[legacyKey, legacyDraft(now - 1000)]]);
  const f = fixture("", "/organizer", storage);
  f.render();
  const restore = f.buttons().find(b => b.props.children === "Restore guest list");
  assert.ok(restore);
  const replacement = legacyDraft(now);
  storage.set(legacyKey, replacement);
  restore.props.onClick();
  assert.equal(storage.get(legacyKey), replacement);
  assert.doesNotMatch(f.text(), /Sign in to publish/);
});

test("expired or malformed legacy drafts are removed and an open recovery offer respects expiry", () => {
  let now = Date.now();
  for (const raw of [
    legacyDraft(now - 30 * 60_000), "{", JSON.stringify(namedDraft), legacyDraft(now + 1),
    JSON.stringify({ ...namedDraft, at: now, design: {} }),
    JSON.stringify({ ...namedDraft, at: now, material: "unknown" }),
  ]) {
    const storage = new Map([[legacyKey, raw]]);
    const f = fixture("", "/organizer", storage, { now: () => now });
    f.render();
    assert.doesNotMatch(f.text(), /Restore guest list/);
    assert.equal(storage.has(legacyKey), false);
  }
  const storage = new Map([[legacyKey, legacyDraft(now)]]);
  const f = fixture("", "/organizer", storage, { now: () => now });
  f.render();
  const restore = f.buttons().find(b => b.props.children === "Restore guest list");
  assert.ok(restore);
  now += 30 * 60_000;
  restore.props.onClick();
  assert.equal(storage.has(legacyKey), false);
  assert.doesNotMatch(f.text(), /Restore guest list|Sign in to publish/);
});

for (const action of ["entry", "save"]) {
  test(`organizer ${action} prunes expired drafts and malformed data from both versions`, () => {
    const storage = new Map([["unrelated", "keep"]]);
    let now = Date.now();
    const tab = () => fixture("", "/organizer", storage, { now: () => now });
    tab().organizer.signInToPublish(namedDraft);
    now += 60_000;
    const live = tab();
    live.organizer.signInToPublish(namedDraft);
    now += 29 * 60_000;
    storage.set("ticketstub.organizer.draft.v1", JSON.stringify(namedDraft));
    storage.set("ticketstub.organizer.draft.v2." + randomUUID(), "{");
    const next = tab();
    if (action === "entry") next.render();
    else next.organizer.signInToPublish(namedDraft);
    assert.equal(storage.size, action === "entry" ? 2 : 3);
    assert.equal(storage.get("unrelated"), "keep");
    live.goReturn();
    assert.equal(live.organizer.takeDraft()?.design.setId, "same");
  });
}

test("a full draft store preserves active links and lets an existing tab replace its draft", () => {
  const storage = new Map();
  const tabs = Array.from({ length: 9 }, () => fixture("", "/organizer", storage));
  for (const tab of tabs) tab.organizer.signInToPublish(namedDraft);
  assert.equal(storage.size, 8);
  assert.equal(tabs[8].opens[0].returnTo, "/organizer");
  assert.match(tabs[8].opens[0].lede, /couldn't save/i);
  tabs[0].organizer.signInToPublish(namedDraft);
  for (const tab of tabs.slice(0, 8)) {
    tab.goReturn();
    assert.ok(tab.organizer.takeDraft());
  }
  assert.equal(storage.size, 0);
});

function startPublish(storage) {
  const f = fixture("", "/organizer", storage);
  f.setState({ status: "out" });
  const click = label => f.buttons().find(b => b.props.children === label).props.onClick();
  f.controls().find(c => c.props.id === "org-title").props.onChange({ target: { value: "In memory" } });
  click("Add your guest list");
  click("Use a sample list");
  click("Check the stubs");
  click("Publish");
  f.controls().find(c => c.props.label === "How to publish").props.onChange("claim");
  click("Sign in to publish");
  f.render();
  return f;
}

for (const failure of ["draft limit", "write error"]) {
  test(`original tab can publish its unsaved list after sign-in in another tab (${failure})`, async () => {
    const storage = new Map();
    if (failure === "draft limit") {
      for (let i = 0; i < 8; i++) fixture("", "/organizer", storage).organizer.signInToPublish(namedDraft);
    } else {
      storage.set = () => { throw new Error("quota"); };
    }
    const f = startPublish(storage);
    assert.equal(f.opens[0].returnTo, "/organizer");
    assert.match(f.opens[0].lede, /couldn't save/i);
    assert.equal(f.listeners.has("focus"), false);
    await f.sendLink("guest@example.test");
    assert.ok(f.listeners.has("focus"));
    f.listeners.get("focus")();
    f.refresh.resolve(); await flush(); f.render();
    assert.equal(f.refreshCalls, 1);
    assert.ok(f.signin.useSignInRequest());
    assert.equal(f.publications.length, 0);
    if (failure === "write error") {
      f.signin.closeSignIn(); f.render();
    }
    const other = fixture("?signedIn=1", "/organizer", storage);
    other.render(); other.setState(account("a")); other.refresh.resolve(); await flush(); other.render();
    assert.equal(other.publications.length, 0);
    f.setSession(account("a", "guest@example.test"));
    f.listeners.get("focus")();
    assert.equal(f.refreshCalls, 2);
    await flush(); f.render();
    assert.equal(f.signin.useSignInRequest(), null);
    assert.equal(f.listeners.has("focus"), true);
    assert.equal(f.listeners.has("visibilitychange"), true);
    assert.equal(f.resumes, 0);
    assert.equal(f.publications.length, 0);
    f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
    await flush();
    assert.equal(f.opens.length, 1);
    assert.equal(f.publications.length, 1);
    assert.equal(f.publications[0][0], "In memory");
    assert.deepEqual(JSON.parse(JSON.stringify(f.publications[0][2])), [{ name: "Guest", seat: "A1" }]);
    assert.match(f.text(), /Published/);
  });
}

test("a saved retry transfers publication to the latest link and disarms the original tab", async () => {
  const storage = new Map();
  const f = fixture("", "/organizer", storage);
  f.organizer.signInToPublish(namedDraft);
  f.goReturn(f.opens[0].returnTo + "&signedIn=1");
  f.signin.closeSignIn();
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  const click = label => f.buttons().find(b => b.props.children === label).props.onClick();
  click("Sign in to publish");
  f.signin.closeSignIn();
  click("Sign in");
  const link = await f.sendLink("example@example.test");
  assert.match(link, /publishDraft=/);
  assert.equal(storage.size, 1);
  f.setState(account("b")); f.render(); await flush();
  assert.equal(f.publications.length, 0);
  const next = fixture("", "/organizer", storage);
  next.goReturn(link);
  next.setState(account("a")); next.render(); next.render(); await flush();
  assert.equal(next.publications.length, 1);
  assert.equal(storage.size, 0);
});

test("publishing manually retires the saved request so its link cannot publish twice", async () => {
  const storage = new Map();
  const f = startPublish(storage);
  assert.equal(storage.size, 1);
  f.signin.closeSignIn();
  f.setState(account("a"));
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  assert.equal(f.publications.length, 1);
  f.goReturn();
  assert.equal(f.organizer.takeDraft(), null);
});

for (const dismiss of [false, true]) {
  test(`a failed restored-draft retry waits for the requested account and a click (dismissed: ${dismiss})`, async () => {
    const storage = new Map();
    const f = fixture("", "/organizer", storage);
    f.organizer.signInToPublish(namedDraft);
    f.goReturn(f.opens[0].returnTo + "&signedIn=1");
    f.signin.closeSignIn();
    f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
    storage.set = () => { throw new Error("quota"); };
    const button = label => f.buttons().find(b => b.props.children === label);
    button(dismiss ? "Sign in" : "Sign in to publish").props.onClick();
    assert.equal(f.opens.at(-1).unsavedPublish, true);
    await f.sendLink("Guest@Example.test");
    if (dismiss) { f.signin.closeSignIn(); f.render(); }
    f.setSession(account("b", "other@example.test"));
    f.listeners.get("focus")();
    await flush(); f.render(); await flush();
    assert.equal(f.publications.length, 0);
    assert.equal(!!f.signin.useSignInRequest(), !dismiss);
    assert.ok(f.listeners.has("focus"));
    assert.equal(button("Publish 1 guest link"), undefined);
    f.setSession(account("a", "guest@example.test"));
    f.listeners.get("visibilitychange")();
    await flush(); f.render(); await flush();
    assert.equal(f.signin.useSignInRequest(), null);
    assert.equal(f.listeners.has("focus"), true);
    assert.equal(f.publications.length, 0);
    if (dismiss) {
      f.setState(account("b", "other@example.test"));
      assert.equal(button("Publish 1 guest link"), undefined);
      f.setState(account("a", "guest@example.test"));
    }
    button("Publish 1 guest link").props.onClick();
    await flush();
    assert.equal(f.publications.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(f.publications[0][2])), [{ name: "Guest", seat: "A1" }]);
  });
}

test("only an unsaved publish asks the organizer to return and opens sandbox sign-in in another tab", async () => {
  for (const unsaved of [true, false]) {
    const storage = new Map();
    if (unsaved) storage.set = () => { throw new Error("quota"); };
    const f = startPublish(storage);
    const delivery = deferred();
    f.delayLink(delivery);
    f.beginLink("guest@example.test");
    delivery.resolve({ ok: true, sandbox: true, devLink: "/signin/confirm?token=sandbox" });
    await flush(); f.render();
    const sheet = f.sheetText();
    assert.equal(sheet.includes("return here to publish"), unsaved);
    assert.equal(sheet.includes('"target":"_blank"'), unsaved);
    assert.equal(f.listeners.has("focus"), unsaved);
    f.cleanup();
    assert.equal(f.listeners.has("focus"), false);
    assert.equal(f.listeners.has("visibilitychange"), false);
  }
});

test("a stale account from a failed publish cannot close the unsaved sign-in sheet", async () => {
  const storage = new Map();
  storage.set = () => { throw new Error("quota"); };
  const f = startPublish(storage);
  f.signin.closeSignIn();
  f.setState(account("old", "guest@example.test"));
  f.controls().find(c => c.props.onSignIn).props.onSignIn();
  await f.sendLink("guest@example.test");
  assert.ok(f.signin.useSignInRequest());
  f.setSession(account("new", "guest@example.test"));
  f.listeners.get("focus")();
  await flush(); f.render();
  assert.equal(f.signin.useSignInRequest(), null);
  assert.equal(f.publications.length, 0);
});

test("switching to print after closing the sheet stops unsaved publish recovery", async () => {
  const storage = new Map();
  storage.set = () => { throw new Error("quota"); };
  const f = startPublish(storage);
  await f.sendLink("guest@example.test");
  f.signin.closeSignIn(); f.render();
  f.listeners.get("visibilitychange")();
  assert.equal(f.refreshCalls, 1);
  f.controls().find(c => c.props.label === "How to publish").props.onChange("print");
  f.render();
  assert.equal(f.listeners.has("focus"), false);
  assert.equal(f.listeners.has("visibilitychange"), false);
});

test("switching to print drops the saved guest link retry only for the same set", () => {
  for (const id of ["same", "different"]) {
    const f = fixture("?signedIn=1", "/organizer", new Map());
    const draft = { ...claimDraft, design: { setId: "same", locks: {}, allowed: [] } };
    f.organizer.signInToPublish(draft);
    f.goReturn();
    f.render();
    const tabs = f.controls().find(c => c.props.label === "How to publish");
    f.organizer.signInToPublish({ ...draft, design: { ...draft.design, setId: id } });
    tabs.props.onChange("print");
    f.goReturn();
    assert.equal(f.organizer.takeDraft()?.design.setId, id === "same" ? undefined : id);
  }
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

test("sent cart retry refreshes on focus and resumes pay once the account signs in", async () => {
  const f = fixture("?resume=pay&signedIn=1", "/cart");
  f.render(); f.setState({ status: "out" }); f.refresh.resolve(); await flush();
  f.buttons()[0].props.onClick(); f.render();
  assert.equal(f.listeners.has("focus"), false);
  f.signin.updateSignIn({ sent: { email: "guest@example.test", priorSession: null } }); f.render();
  assert.match(f.sheetText(), /finish paying/);
  f.listeners.get("poll")();
  await flush();
  assert.equal(f.refreshCalls, 2);
  f.setSession(account("a", "guest@example.test"));
  f.listeners.get("focus")();
  await flush();
  assert.equal(f.refreshCalls, 3);
  f.render();
  assert.equal(f.signin.useSignInRequest(), null);
  assert.equal(f.resumes, 1);
  assert.equal(f.listeners.has("poll"), false);
  assert.equal(f.listeners.has("focus"), false);
});

test("checkout waits for a fresh matching session after the link was sent", async () => {
  const f = fixture("", "/cart");
  f.setState(account("a", "a@example.test", "old"));
  f.setSession(account("a", "a@example.test", "old"));
  f.refresh.resolve();
  f.signin.openSignIn({ reason: "checkout", onGuest() {} });
  await f.sendLink(" B@example.test ");
  assert.ok(f.signin.useSignInRequest()?.sent);
  assert.equal(f.resumes, 0);
  f.listeners.get("poll")(); await flush();
  assert.ok(f.signin.useSignInRequest());
  f.setSession(account("c", "c@example.test", "other"));
  f.listeners.get("focus")(); await flush();
  assert.ok(f.signin.useSignInRequest());
  f.setSession(account("b", "b@example.test", "new"));
  f.listeners.get("focus")(); await flush();
  assert.equal(f.signin.useSignInRequest(), null);
  assert.equal(f.resumes, 1);
});

test("checkout recognizes a new session for the same account and ignores a dismissed request", async () => {
  const f = fixture("", "/cart");
  f.setState(account("a", "a@example.test", "old"));
  f.setSession(account("a", "a@example.test", "old"));
  f.refresh.resolve();
  f.signin.openSignIn({ reason: "checkout", onGuest() {} });
  await f.sendLink("a@example.test");
  f.listeners.get("poll")(); await flush();
  assert.ok(f.signin.useSignInRequest());
  const wait = deferred(); f.delayRefresh(wait);
  f.listeners.get("focus")(); await flush();
  f.signin.closeSignIn();
  f.signin.openSignIn({ reason: "save" });
  wait.resolve(account("a", "a@example.test", "new")); await flush();
  assert.equal(f.resumes, 0);
  assert.equal(f.signin.useSignInRequest().reason, "save");
  f.delayRefresh(undefined);
  f.setSession(account("a", "a@example.test", "old"));
  f.signin.openSignIn({ reason: "checkout", onGuest() {} });
  await f.sendLink("a@example.test");
  f.setSession(account("a", "a@example.test", "new"));
  f.listeners.get("poll")(); await flush();
  assert.equal(f.resumes, 1);
});

test("checkout retries a failed baseline before sending and resumes only for a new session", async () => {
  const f = fixture("", "/cart");
  f.setState(account("a", "a@example.test", "old"));
  f.setSession(account("a", "a@example.test", "old"));
  f.refresh.resolve();
  f.failRefresh(true);
  f.signin.openSignIn({ reason: "checkout", onGuest() {} });
  await f.sendLink("a@example.test");
  assert.equal(f.linkCount, 0);
  assert.equal(f.signin.useSignInRequest()?.sent, undefined);
  assert.match(f.sheetText(), /signin_baseline_unavailable/);
  f.failRefresh(false);
  f.retrySheet(); await flush(); f.render();
  assert.equal(f.linkCount, 1);
  assert.equal(f.signin.useSignInRequest()?.sent?.priorSession, "old");
  f.listeners.get("poll")(); await flush();
  assert.ok(f.signin.useSignInRequest());
  assert.equal(f.resumes, 0);
  f.setSession(account("a", "a@example.test", "new"));
  f.listeners.get("poll")(); await flush();
  assert.equal(f.signin.useSignInRequest(), null);
  assert.equal(f.resumes, 1);
});

test("a closed pay sheet cannot resume payment on a later wall sign-in", () => {
  const f = fixture("", "/cart");
  const sent = { email: "guest@example.test" };
  f.setState({ status: "out" });
  f.signin.openSignIn({ reason: "checkout", sent, onGuest() {} });
  f.render();
  assert.equal(f.listeners.has("focus"), true);
  f.signin.closeSignIn(); f.render();
  f.signin.openSignIn({ reason: "checkout", returnTo: "/wall", sent }); f.render();
  assert.equal(f.listeners.has("focus"), false);
  f.setState(account("a")); f.render();
  assert.equal(f.resumes, 0);
  assert.equal(f.signin.useSignInRequest().returnTo, "/wall");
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


test("a plain organizer retry leaves another tab's publication untouched through sign-in", async () => {
  const storage = new Map();
  const a = fixture("?signedIn=1", "/organizer", storage);
  a.render(); a.setState({ status: "out" }); a.refresh.resolve(); await flush();
  const b = fixture("", "/organizer", storage);
  b.organizer.signInToPublish({ ...claimDraft, design: { setId: "other", locks: {}, allowed: [] } });
  const bReturn = b.opens.at(-1).returnTo;
  a.buttons().find(button => button.props.children === "Sign in").props.onClick();
  assert.equal(a.opens.at(-1).returnTo, "/organizer");
  const returned = fixture("?signedIn=1", "/organizer", storage);
  returned.render(); returned.setState(account("a")); returned.refresh.resolve(); await flush(); returned.render();
  assert.equal(returned.publications.length, 0);
  assert.equal(storage.size, 1);
  b.goReturn(bReturn);
  assert.equal(b.organizer.takeDraft().design.setId, "other");
});

test("stale sync events cannot show or clear local feedback after an account switch", async () => {
  const f = fixture(); f.render(); f.setState(account("a")); f.render(); f.refresh.resolve(); await flush();
  f.setState(account("b")); f.render();
  const emit = detail => f.listeners.get("sync")({ detail });
  emit({ accountId: "a", ok: false, count: 1, localPersistenceFailed: true, remoteAcknowledged: true });
  f.sync.resolve({ ok: false, count: 1, localPersistenceFailed: true, remoteAcknowledged: true }); await flush();
  assert.doesNotMatch(f.text(), /server acknowledged/);
  emit({ accountId: "b", ok: false, count: 1, localReadFailed: true });
  assert.match(f.text(), /could not be read/);
  emit({ accountId: "a", ok: true, count: 1 });
  assert.match(f.text(), /could not be read/);
  emit({ accountId: "b", ok: true, count: 1 });
  assert.doesNotMatch(f.text(), /could not be read/);
});

test("sync event identifies the account that started an acknowledged local failure", async () => {
  const response = deferred(), seen = [], syncExports = {};
  let state = account("a");
  const snapshot = { status: "known", stubs: [], deleted: [], meta: { localRevision: 0, incarnations: {} }, raw: {} };
  const dependencies = {
    "@/customer/studio/store": {
      withCrossTabWallLock: fn => fn(), recoverWallMutation: () => true,
      readWallSyncSnapshot: () => snapshot, readableWall: Array.isArray,
      commitWallSync: () => ({ ok: false, casMismatch: false }),
    },
    "@/customer/studio/wall-merge": {},
    "./api": { api: { sync: () => response.promise }, SyncConflictError: class extends Error {} },
    "./saving": { isSavingOff: () => false },
    "./useAccount": { getAccountState: () => state },
    "@/customer/flows/events": { flow() {}, errorCode: () => "unavailable" },
  };
  const window = { dispatchEvent: event => seen.push(event) };
  class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } }
  vm.runInNewContext(compile("sync.ts"), { exports: syncExports, require: name => dependencies[name], window, CustomEvent, AbortController, setTimeout, clearTimeout });
  const pending = syncExports.syncNow();
  state = account("b");
  response.resolve({ stubs: [], deleted: [] });
  const result = await pending;
  assert.equal(result.localPersistenceFailed, true);
  assert.equal(result.remoteAcknowledged, true);
  assert.equal(seen.at(-1).type, syncExports.WALL_SYNC_RESULT);
  assert.equal(seen.at(-1).detail.accountId, "a");
  assert.equal(seen.at(-1).detail.localPersistenceFailed, true);
});


test("a return sync cannot use an older account's overlapping result", async () => {
  const f = fixture(); f.render(); f.setState(account("b")); f.refresh.resolve(); await flush();
  f.sync.resolve({ ok: true, count: 3, accountId: "a" }); await flush();
  assert.doesNotMatch(f.text(), /Saved|3 stubs/);
});


test("confirmed unsaved recovery refreshes again after another tab changes the session", async () => {
  const storage = new Map();
  storage.set = () => { throw new Error("quota"); };
  const f = startPublish(storage);
  await f.sendLink("guest@example.test");
  f.setSession(account("a", "guest@example.test"));
  f.listeners.get("focus")(); await flush(); f.render();
  assert.ok(f.buttons().find(b => b.props.children === "Publish 1 guest link"));
  f.setSession(account("b", "other@example.test"));
  f.listeners.get("focus")(); await flush(); f.render();
  assert.equal(f.buttons().find(b => b.props.children === "Publish 1 guest link"), undefined);
  assert.equal(f.publications.length, 0);
});

test("dismissed unsent draft survives reload only in its own tab and restores for review", async () => {
  const storage = new Map();
  const first = startPublish(storage);
  first.signin.closeSignIn();
  const other = fixture("", "/organizer", storage);
  other.render();
  assert.equal(other.buttons().find(b => b.props.children === "Restore guest list"), undefined);
  const reloaded = fixture("", "/organizer", storage, Date, first.tabStorage);
  reloaded.setState(account("a")); reloaded.render();
  const restore = reloaded.buttons().find(b => b.props.children === "Restore guest list");
  assert.ok(restore);
  restore.props.onClick(); reloaded.render(); await flush();
  assert.equal(reloaded.publications.length, 0);
  reloaded.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  assert.equal(reloaded.publications[0][0], "In memory");
  assert.equal(reloaded.publications[0][3], "a");
});

for (const first of ["old", "new"]) {
  test(`changing the publish email only lets the replacement publish (${first} link first)`, async () => {
    const storage = new Map();
    const f = startPublish(storage);
    const oldLink = await f.sendLink("old@example.test");
    f.changeEmail();
    const newLink = await f.sendLink("New@Example.test");
    const links = { old: oldLink, new: newLink };
    for (const id of first === "old" ? ["old", "new"] : ["new", "old"]) {
      const tab = fixture("", "/organizer", storage);
      tab.goReturn(links[id] + "&signedIn=1");
      tab.render(); tab.setState(account(id, id + "@example.test")); tab.refresh.resolve(); await flush(); tab.render();
      assert.deepEqual(tab.publications.map(args => args[3]), id === "new" ? ["new"] : []);
    }
    assert.notEqual(oldLink, newLink);
    assert.equal(storage.size, 0);
  });
}

test("the replacement link cannot automatically publish under a different session", async () => {
  const storage = new Map();
  const f = startPublish(storage);
  await f.sendLink("old@example.test");
  f.changeEmail();
  const link = await f.sendLink("new@example.test");
  const tab = fixture("", "/organizer", storage);
  tab.goReturn(link + "&signedIn=1");
  tab.render(); tab.setState(account("old", "old@example.test")); tab.refresh.resolve(); await flush(); tab.render();
  assert.equal(tab.publications.length, 0);
  assert.ok(tab.buttons().some(b => b.props.children === "Sign in to publish"));
});

async function returnGuestDraft() {
  const f = startPublish(new Map());
  const tab = fixture("", "/organizer", f.storage);
  tab.goReturn(await f.sendLink("Guest@Example.test"));
  return tab;
}

test("dismissing a sign-in retry keeps the intended account and requires a click even when it returns", async () => {
  const tab = await returnGuestDraft();
  tab.setState(account("b", "other@example.test"));
  tab.render();
  const button = label => tab.buttons().find(b => b.props.children === label);
  button("Sign in to publish").props.onClick();
  tab.signin.closeSignIn();
  assert.equal(button("Publish 1 guest link"), undefined);
  button("Sign in to publish").props.onClick();
  assert.equal(tab.publications.length, 0);
  tab.signin.closeSignIn();
  tab.setState(account("a", "guest@example.test"));
  tab.render(); await flush();
  assert.equal(tab.publications.length, 0);
  button("Publish 1 guest link").props.onClick();
  await flush();
  assert.deepEqual(tab.publications.map(args => args[3]), ["a"]);
});

test("a dismissed retry still checks the intended email after a reload", async () => {
  const tab = await returnGuestDraft();
  tab.setState(account("b"));
  tab.render();
  tab.buttons().find(b => b.props.children === "Sign in to publish").props.onClick();
  tab.signin.closeSignIn();
  const reload = fixture("", "/organizer", tab.storage, Date, tab.tabStorage);
  reload.setState(account("b")); reload.render();
  reload.buttons().find(b => b.props.children === "Restore guest list").props.onClick();
  assert.ok(reload.buttons().some(b => b.props.children === "Sign in to publish"));
  assert.equal(reload.publications.length, 0);
});

test("replacing a guest list cancels the previous list's automatic publication", async () => {
  const tab = await returnGuestDraft();
  tab.setState(account("b")); tab.render();
  const click = label => tab.buttons().find(b => b.props.children === label).props.onClick();
  click("Back");
  click("Back");
  click("Use a sample list");
  tab.setState(account("a", "guest@example.test"));
  tab.render(); await flush();
  assert.equal(tab.publications.length, 0);
  tab.setState(account("b"));
  click("Check the stubs");
  click("Publish");
  click("Publish 1 guest link");
  await flush();
  assert.deepEqual(tab.publications.map(args => args[3]), ["b"]);
});

test("a failed automatic publish still checks the intended account on retry", async () => {
  const tab = await returnGuestDraft();
  tab.failPublish({ code: "offline" });
  tab.setState(account("a", "guest@example.test"));
  tab.render(); tab.render(); await flush();
  assert.deepEqual(tab.publications.map(args => args[3]), ["a"]);
  tab.setState(account("b"));
  tab.controls().find(c => c.props.state?.code === "offline").props.onRetry();
  await flush();
  assert.deepEqual(tab.publications.map(args => args[3]), ["a"]);
  assert.equal(tab.signin.useSignInRequest()?.reason, "claim");
});

test("the original tab follows the last requested email across dismissal and mode changes", async () => {
  const f = startPublish(new Map());
  await f.sendLink("guest@example.test");
  f.changeEmail();
  f.signin.closeSignIn();
  f.setState(account("b", "other@example.test"));
  const button = label => f.buttons().find(b => b.props.children === label);
  const select = mode => f.controls().find(c => c.props.label === "How to publish").props.onChange(mode);
  select("print");
  select("claim");
  assert.equal(button("Publish 1 guest link"), undefined);
  button("Sign in to publish").props.onClick();
  await f.sendLink("other@example.test");
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  assert.equal(button("Publish 1 guest link"), undefined);
  f.setState(account("b", "other@example.test"));
  button("Publish 1 guest link").props.onClick();
  await flush();
  assert.deepEqual(f.publications.map(args => args[3]), ["b"]);
});

test("changing email retires the old link immediately and keeps the unsent replacement recoverable", async () => {
  const f = startPublish(new Map());
  const oldLink = await f.sendLink("old@example.test");
  assert.ok(f.organizer.recoverableDraft());
  f.changeEmail();
  f.signin.closeSignIn();
  const old = fixture("", "/organizer", f.storage);
  old.goReturn(oldLink);
  assert.equal(old.organizer.takeDraft(), null);
  assert.ok(f.organizer.recoverableDraft());
  const reload = fixture("", "/organizer", f.storage, Date, f.tabStorage);
  reload.setState(account("b")); reload.render();
  reload.buttons().find(b => b.props.children === "Restore guest list").props.onClick();
  assert.ok(reload.buttons().some(b => b.props.children === "Sign in to publish"));
});

test("the unsent replacement URL keeps the destination without permission to auto-publish", async () => {
  const tab = await returnGuestDraft();
  tab.setState(account("b")); tab.render();
  tab.buttons().find(b => b.props.children === "Sign in to publish").props.onClick();
  const next = fixture("", "/organizer", tab.storage);
  next.goReturn(tab.opens.at(-1).returnTo);
  next.setState(account("a", "guest@example.test"));
  next.render(); next.render(); await flush();
  assert.equal(next.publications.length, 0);
  assert.ok(next.buttons().some(b => b.props.children === "Publish 1 guest link"));
  next.setState(account("b"));
  assert.ok(next.buttons().some(b => b.props.children === "Sign in to publish"));
});

test("a saved retry replaces an earlier unsaved destination in the original tab", async () => {
  const storage = new Map();
  storage.set = () => { throw new Error("quota"); };
  const f = startPublish(storage);
  await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  delete storage.set;
  f.buttons().find(b => b.props.children === "Sign in to publish").props.onClick();
  assert.match(await f.sendLink("other@example.test"), /publishDraft=/);
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  assert.equal(f.buttons().some(b => b.props.children === "Publish 1 guest link"), false);
  f.setState(account("b", "other@example.test"));
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  assert.deepEqual(f.publications.map(args => args[3]), ["b"]);
});

test("a wall sign-in after dismissing publish preserves guest list recovery on reload", async () => {
  const f = startPublish(new Map());
  f.signin.closeSignIn(); f.render();
  f.signin.openSignIn({ reason: "save" });
  await f.sendLink("wall@example.test");
  const reload = fixture("", "/organizer", f.storage, Date, f.tabStorage);
  reload.render();
  const restore = reload.buttons().find(b => b.props.children === "Restore guest list");
  assert.ok(restore);
  restore.props.onClick();
  assert.ok(reload.buttons().some(b => b.props.children === "Sign in to publish"));
  assert.equal(reload.publications.length, 0);
});

test("sending a different organizer request cannot clear this tab's draft", async () => {
  const f = startPublish(new Map());
  f.signin.closeSignIn(); f.render();
  f.signin.openSignIn({ reason: "claim", returnTo: `/organizer?publishDraft=${randomUUID()}`, sent: { email: "other@example.test" } });
  f.render();
  assert.ok(f.organizer.recoverableDraft());
});

test("retrying after a lost email response retires the possibly delivered link", async () => {
  const f = startPublish(new Map());
  const oldLink = await f.sendLink("old@example.test", true);
  const replacement = await f.sendLink("new@example.test");
  f.goReturn(oldLink);
  assert.equal(f.organizer.takeDraft(), null);
  f.goReturn(replacement);
  assert.equal(f.organizer.takeDraft().expectedEmail, "new@example.test");
});

test("a failed save on email change retires the old link and uses in-tab recovery", async () => {
  const f = startPublish(new Map());
  const oldLink = await f.sendLink("old@example.test");
  f.storage.set = () => { throw new Error("quota"); };
  f.changeEmail();
  assert.match(f.sheetText(), /couldn't save/);
  assert.equal(await f.sendLink("new@example.test"), "/organizer");
  assert.match(f.sheetText(), /return here to publish/);
  f.goReturn(oldLink);
  assert.equal(f.organizer.takeDraft(), null);
});

test("an older draft with no requested email restores without automatic publication", async () => {
  const f = startPublish(new Map());
  const tab = fixture("", "/organizer", f.storage);
  tab.goReturn(f.opens[0].returnTo);
  tab.setState(account("a")); tab.render(); tab.render(); await flush();
  assert.equal(tab.publications.length, 0);
  assert.ok(tab.buttons().some(b => b.props.children === "Publish 1 guest link"));
});


test("account change feedback signs in again with the guest list intact", async () => {
  const f = startPublish(new Map());
  f.signin.closeSignIn(); f.setState(account("a"));
  f.failPublish({ code: "account_changed", status: 409 });
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  const note = f.controls().find(c => c.props.state?.code === "account_changed");
  assert.ok(note);
  const messages = {}, progress = {};
  const jsx = (type, props) => ({ type, props });
  vm.runInNewContext(compile("../feedback-messages/messages.ts"), { exports: messages });
  vm.runInNewContext(compile("../feedback-messages/progress.tsx"), { exports: progress, require: name => ({
    react: {}, "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/customer/a11y/announce": { useAnnounce() {} },
    "@/customer/desk/Desk": { TearLink: "button", PaperButton: "button" },
    "./messages": messages, "./feedback.module.css": { default: {} },
  })[name] });
  const feedback = progress.ProgressNote(note.props);
  const rendered = progress.FeedbackNote(feedback.props);
  const action = rendered.props.children.find(c => c?.type === "button");
  assert.equal(action?.props.children, "Sign in");
  action.props.onClick();
  assert.equal(f.opens.at(-1).reason, "claim");
  f.goReturn();
  const draft = f.organizer.takeDraft();
  assert.equal(draft.design.title, "In memory");
  assert.deepEqual(JSON.parse(JSON.stringify(draft.list.rows)), [["Guest", "A1"]]);
});

test("sent draft survives reload after the link expires and restore retires the link", async () => {
  const start = 2_000_000;
  let now = start;
  class Clock extends Date { static now() { return now; } }
  const storage = new Map(), tabStorage = new Map();
  const f = fixture("", "/organizer", storage, Clock, tabStorage);
  f.organizer.signInToPublish(claimDraft);
  const link = await f.sendLink("guest@example.test");
  now += 16 * 60_000;
  const reload = fixture("", "/organizer", storage, Clock, tabStorage);
  reload.setState(account("b", "other@example.test")); reload.render();
  const restore = reload.buttons().find(b => b.props.children === "Restore guest list");
  assert.ok(restore);
  restore.props.onClick(); reload.render(); await flush();
  assert.equal(reload.publications.length, 0);
  const expired = fixture("", "/organizer", storage, Clock);
  expired.goReturn(link);
  assert.equal(expired.organizer.takeDraft(), null);
  assert.equal(reload.buttons().some(b => b.props.children === "Publish 1 guest link"), false);
  assert.ok(reload.buttons().some(b => b.props.children === "Sign in to publish"));
  reload.setState(account("a", "guest@example.test"));
  reload.render(); await flush();
  assert.equal(reload.publications.length, 0);
  reload.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  assert.equal(reload.publications[0][3], "a");
  assert.deepEqual(JSON.parse(JSON.stringify(reload.publications[0][2])), [{ name: "Guest", seat: "A1" }]);
});


test("failed email binding removes the unbound draft and tab recovery reference", async () => {
  const storage = new Map(), tab = new Map();
  const f = fixture("", "/organizer", storage, Date, tab);
  f.organizer.signInToPublish(claimDraft);
  assert.equal(storage.size, 1);
  storage.set = () => { throw new Error("quota"); };
  const link = await f.sendLink("a@example.test");
  assert.equal(link, "/organizer");
  assert.equal(storage.size, 0);
  assert.equal(tab.size, 0);
  const reload = fixture("", "/organizer", storage, Date, tab);
  reload.setState(account("b", "b@example.test")); reload.render();
  assert.equal(reload.buttons().some(b => b.props.children === "Restore guest list"), false);
  assert.equal(reload.publications.length, 0);
});

for (const replace of [true, false]) {
  test(`late publication cannot affect a newer sign-in (replace list: ${replace})`, async () => {
    const storage = new Map(), f = startPublish(storage), response = deferred();
    f.signin.closeSignIn(); f.setState(account("a"));
    f.delayPublish(response);
    f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
    assert.equal(f.publications.length, 1);
    if (replace) {
      f.buttons().find(b => b.props.children === "Back").props.onClick();
      f.buttons().find(b => b.props.children === "Back").props.onClick();
      f.buttons().find(b => b.props.children === "Use a sample list").props.onClick();
      f.buttons().find(b => b.props.children === "Check the stubs").props.onClick();
      f.buttons().find(b => b.props.children === "Publish").props.onClick();
    }
    f.setState({ status: "out" });
    f.buttons().find(b => b.props.children === "Sign in to publish").props.onClick();
    const newLink = f.opens.at(-1).returnTo;
    assert.match(newLink, /publishDraft=/);
    response.resolve({ claims: [{ name: "Old", token: "old" }] });
    await flush();
    assert.doesNotMatch(f.text(), /Published/);
    f.goReturn(newLink);
    assert.ok(f.organizer.takeDraft());
  });
}


test("replacing a list alone invalidates a pending publication", async () => {
  const f = startPublish(new Map()), response = deferred();
  f.signin.closeSignIn(); f.setState(account("a")); f.delayPublish(response);
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  f.buttons().find(b => b.props.children === "Back").props.onClick();
  f.buttons().find(b => b.props.children === "Back").props.onClick();
  f.buttons().find(b => b.props.children === "Use a sample list").props.onClick();
  response.resolve({ claims: [{ name: "Old", token: "old" }] });
  await flush();
  f.buttons().find(b => b.props.children === "Check the stubs").props.onClick();
  f.buttons().find(b => b.props.children === "Publish").props.onClick();
  assert.doesNotMatch(f.text(), /Published/);
});

test("retiring a captured draft leaves a newer same-set request intact", () => {
  const f = fixture("", "/organizer", new Map());
  f.organizer.signInToPublish(claimDraft);
  const old = f.organizer.recoverableDraft().key;
  f.organizer.signInToPublish(claimDraft);
  const next = f.opens.at(-1).returnTo;
  f.organizer.discardPublishDraft("same", old);
  f.goReturn(next);
  assert.ok(f.organizer.takeDraft());
});

for (const alreadyPublished of [false, true]) {
  test(`switching accounts hides the initiating account's links (already published: ${alreadyPublished})`, async () => {
    const storage = new Map(), response = deferred();
    storage.set = () => { throw new Error("quota"); };
    const f = startPublish(storage);
    await f.sendLink("guest@example.test");
    f.setSession(account("a", "guest@example.test"));
    f.listeners.get("focus")();
    await flush(); f.render();

    f.delayPublish(response);
    f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
    f.render();
    const result = { claims: [{ name: "Private guest", token: "private-claim-link" }] };
    if (alreadyPublished) {
      response.resolve(result);
      await flush();
      assert.match(f.text(), /private-claim-link/);
    }
    f.setSession(account("b", "other@example.test"));
    f.listeners.get("focus")();
    await flush();
    if (!alreadyPublished) {
      response.resolve(result);
      await flush();
      assert.equal(f.accepted.length, 0);
    }
    assert.doesNotMatch(f.text(), /Published|Private guest|private-claim-link/);
    f.setState(account("a", "guest@example.test"));
    assert.doesNotMatch(f.text(), /Published|private-claim-link/);
    assert.deepEqual(f.publications.map(args => args[3]), ["a"]);
  });
}

for (const lost of [false, true]) {
  test(`unsaved submission survives ${lost ? "a lost reply" : "dismissal during delivery"} and requires a fresh matching account`, async () => {
    const storage = new Map(), delivery = deferred();
    storage.set = () => { throw new Error("quota"); };
    const f = startPublish(storage);
    f.setState(account("cached", "guest@example.test"));
    f.refresh.resolve();
    if (!lost) f.delayLink(delivery);
    assert.equal(f.beginLink("guest@example.test", lost), "/organizer");
    assert.ok(f.listeners.has("focus"));
    if (!lost) f.signin.closeSignIn();
    await flush(); f.render();
    assert.equal(f.signin.useSignInRequest()?.sent, undefined);
    f.listeners.get("focus")();
    await flush();
    assert.equal(f.buttons().some(b => b.props.children === "Publish 1 guest link"), false);

    if (!lost) delivery.resolve({ ok: true });
    f.setSession(account("other", "other@example.test"));
    f.listeners.get("visibilitychange")();
    await flush();
    assert.equal(f.buttons().some(b => b.props.children === "Publish 1 guest link"), false);
    f.setSession(account("guest", "guest@example.test"));
    f.listeners.get("focus")();
    await flush(); f.render();
    assert.equal(f.signin.useSignInRequest(), null);
    assert.equal(f.publications.length, 0);
    f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
    await flush();
    assert.deepEqual(f.publications.map(args => args[3]), ["guest"]);
  });
}

for (const failed of [false, true]) {
  test(`a sent link cannot publish while a manual POST is pending (failure: ${failed})`, async () => {
    const storage = new Map(), response = deferred();
    const f = startPublish(storage);
    const link = await f.sendLink("guest@example.test");
    f.signin.closeSignIn();
    f.setState(account("a", "guest@example.test"));
    f.delayPublish(response);
    f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
    assert.equal(f.publications.length, 1);

    const returned = fixture("", "/organizer", storage);
    returned.goReturn(link);
    returned.setState(account("a", "guest@example.test"));
    returned.render(); returned.render(); await flush();
    assert.equal(returned.publications.length, 0);
    assert.ok(f.organizer.recoverableDraft());

    if (failed) {
      const offline = { code: "offline" };
      f.failPublish(offline);
      response.reject(offline);
      await flush();
      const reload = fixture("", "/organizer", storage, Date, f.tabStorage);
      reload.setState(account("a", "guest@example.test"));
      reload.render();
      reload.buttons().find(b => b.props.children === "Restore guest list").props.onClick();
      await flush();
      assert.equal(reload.publications.length, 0);
      assert.ok(reload.buttons().some(b => b.props.children === "Publish 1 guest link"));
    } else {
      response.resolve({ claims: [{ name: "Guest", token: "only-link" }] });
      await flush();
      assert.equal(f.organizer.recoverableDraft(), null);
      assert.match(f.text(), /only-link/);
    }
  });
}

test("a saved draft edit requires manual review when the emailed link is opened", async () => {
  const f = startPublish(new Map());
  const link = await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  for (let step = 0; step < 3; step++) f.buttons().find(b => b.props.children === "Back").props.onClick();
  f.controls().find(c => c.props.id === "org-title").props.onChange({ target: { value: "Edited title" } });
  f.render();
  const returned = fixture("", "/organizer", f.storage);
  returned.goReturn(link);
  returned.setState(account("a", "guest@example.test"));
  returned.render(); returned.render(); await flush();
  assert.equal(returned.publications.length, 0);
  returned.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  assert.equal(returned.publications[0][0], "Edited title");
});

test("manual publication waits when the saved link cannot be disarmed", async () => {
  const storage = new Map(), f = startPublish(storage);
  const link = await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  storage.set = () => { throw new Error("storage blocked"); };
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  assert.equal(f.publications.length, 0);
  assert.match(f.text(), /couldn't update your saved draft/);
  delete storage.set;
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  await flush();
  assert.equal(f.publications.length, 1);
  f.goReturn(link);
  assert.equal(f.organizer.takeDraft(), null);
});

test("a successful POST retires only the draft it published", async () => {
  const f = startPublish(new Map()), response = deferred();
  await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  f.delayPublish(response);
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();

  for (let step = 0; step < 3; step++) f.buttons().find(b => b.props.children === "Back").props.onClick();
  f.controls().find(c => c.props.id === "org-title").props.onChange({ target: { value: "New draft edit" } });
  f.render();
  response.resolve({ claims: [{ name: "Guest", token: "old-link" }] });
  await flush();

  assert.doesNotMatch(f.text(), /old-link/);
  const draft = f.organizer.takeRecoverableDraft(f.organizer.recoverableDraft());
  assert.equal(draft.design.title, "New draft edit");
  assert.equal(draft.manualOnly, true);
});

test("publication feedback waits for an account refresh already in progress", async () => {
  const f = startPublish(new Map()), publish = deferred(), refresh = deferred();
  await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  f.delayPublish(publish);
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  f.render();

  f.delayRefresh(refresh);
  f.listeners.get("focus")();
  publish.resolve({ claims: [{ name: "Private guest", token: "private-claim-link" }] });
  await flush();
  assert.doesNotMatch(f.text(), /Published|private-claim-link/);
  refresh.resolve(account("b", "other@example.test"));
  await flush();
  assert.doesNotMatch(f.text(), /Published|private-claim-link/);
  assert.equal(f.accepted.length, 0);
});

test("a successful publication survives a failed account check without another POST", async () => {
  const f = startPublish(new Map()), publish = deferred(), refresh = deferred();
  await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  f.delayPublish(publish);
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  f.render();
  f.delayRefresh(refresh);
  f.listeners.get("focus")();
  publish.resolve({ claims: [{ name: "Private guest", token: "private-claim-link" }] });
  await flush();
  refresh.reject(new Error("offline"));
  await flush();
  assert.match(f.text(), /guest links were created/i);
  assert.doesNotMatch(f.text(), /private-claim-link/);
  assert.ok(f.organizer.recoverableDraft());
  assert.equal(f.buttons().find(b => b.props.children === "Publish 1 guest link").props.disabled, true);
  f.delayRefresh(null);
  f.failRefresh(true);
  f.buttons().find(b => b.props.children === "Retry account check").props.onClick();
  await flush();
  assert.match(f.text(), /guest links were created/i);
  assert.equal(f.publications.length, 1);
  f.failRefresh(false);
  f.setSession(account("a", "guest@example.test"));
  f.buttons().find(b => b.props.children === "Retry account check").props.onClick();
  await flush();
  assert.match(f.text(), /private-claim-link/);
  assert.equal(f.publications.length, 1);
  assert.equal(f.accepted.length, 1);
  assert.equal(f.organizer.recoverableDraft(), null);
});

test("a retained publication is not revealed after verification finds another account", async () => {
  const f = startPublish(new Map()), publish = deferred(), refresh = deferred();
  await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  f.delayPublish(publish);
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  f.render();
  f.delayRefresh(refresh);
  f.listeners.get("focus")();
  publish.resolve({ claims: [{ name: "Private guest", token: "private-claim-link" }] });
  await flush();
  refresh.reject(new Error("offline"));
  await flush();
  assert.match(f.text(), /guest links were created/i);
  f.delayRefresh(null);
  f.setSession(account("b", "other@example.test"));
  f.buttons().find(b => b.props.children === "Retry account check").props.onClick();
  await flush();
  assert.doesNotMatch(f.text(), /private-claim-link/);
  assert.equal(f.accepted.length, 0);
  assert.equal(f.publications.length, 1);
  assert.ok(f.organizer.recoverableDraft());
});

test("a refresh that fails before the POST completes still requires verification", async () => {
  const f = startPublish(new Map()), publish = deferred(), refresh = deferred();
  await f.sendLink("guest@example.test");
  f.signin.closeSignIn();
  f.setState(account("a", "guest@example.test"));
  f.delayPublish(publish);
  f.buttons().find(b => b.props.children === "Publish 1 guest link").props.onClick();
  f.render();
  f.delayRefresh(refresh);
  f.listeners.get("focus")();
  refresh.reject(new Error("offline"));
  await flush();
  publish.resolve({ claims: [{ name: "Private guest", token: "private-claim-link" }] });
  await flush();
  assert.match(f.text(), /guest links were created/i);
  assert.doesNotMatch(f.text(), /private-claim-link/);
  assert.ok(f.organizer.recoverableDraft());
  assert.equal(f.publications.length, 1);
});


test("saving-off sync preserves anonymous results and tags signed-in results", async () => {
  let state = { status: "out" };
  const syncExports = {};
  const dependencies = {
    "@/customer/studio/store": { readWall: () => ({ status: "known", stubs: [1] }) },
    "@/customer/studio/wall-merge": {},
    "./api": {},
    "./saving": { isSavingOff: () => true },
    "./useAccount": { getAccountState: () => state },
    "@/customer/flows/events": {},
  };
  vm.runInNewContext(compile("sync.ts"), { exports: syncExports, require: name => dependencies[name] });
  const anonymous = await syncExports.syncNow();
  assert.equal(anonymous.ok, true);
  assert.equal(anonymous.count, 1);
  assert.equal(Object.hasOwn(anonymous, "accountId"), false);
  state = account("a");
  assert.equal((await syncExports.syncNow()).accountId, "a");
});
