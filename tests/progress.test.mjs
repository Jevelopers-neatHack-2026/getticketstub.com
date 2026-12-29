import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// useProgress lifecycle, under the real React hooks (react-dom/client on a bare container: the harness renders no
// DOM nodes). The screen pieces progress.tsx imports for its components (CSS module, Desk, announce) are stubbed;
// the hook under test is the real source. Only timeout APIs are mocked, per test: slow/unknown transitions
// advance inside React act(), never by sleeping with a load-dependent wall-clock margin (Refs #88).

const src = new URL("../src/", import.meta.url);
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const tsFile = (url) => [".ts", ".tsx"].map((e) => new URL(`${url.href}${e}`)).find((u) => existsSync(fileURLToPath(u)));

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".module.css")) return stub("export default new Proxy({}, { get: (_, k) => String(k) });");
    if (specifier === "@/customer/a11y/announce") return stub("export const useAnnounce = () => {};");
    if (specifier === "@/customer/desk/Desk") return stub("export const PaperButton = () => null; export const TearLink = () => null;");
    if (specifier.startsWith("@/")) {
      const u = tsFile(new URL(specifier.slice(2), src));
      if (u) return { url: u.href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      const u = tsFile(new URL(specifier, context.parentURL));
      if (u) return { url: u.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && /\.tsx?$/.test(new URL(url).pathname)) {
      return {
        format: "module", shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
          fileName: fileURLToPath(url),
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// the few window members react-dom touches when it commits to a container with no real DOM behind it
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { useProgress } = await import("@/customer/feedback-messages/progress");
const { act, createElement: h } = React;

const SLOW = 15;
const UNKNOWN = 40;
/** A promise settled by hand: the stand-in for one in-flight request. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

const roots = [];
/** Mounts a component that exposes the latest hook value as `.current`. */
function mount(useValue = useProgress) {
  const out = { current: null };
  function Probe() {
    out.current = useValue({ slowMs: SLOW, unknownMs: UNKNOWN });
    return null;
  }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container);
  roots.push(root);
  return { out, root, render: () => act(() => root.render(h(Probe))), unmount: () => act(() => root.unmount()) };
}
/** Starts a run and records what the caller receives, so a test can tell "not yet" from "undefined". */
function start(out, fn) {
  const seen = { settled: false, value: "unset" };
  let p;
  act(() => {
    p = out.current.run(fn).then((v) => ((seen.settled = true), (seen.value = v)));
  });
  return { seen, done: p };
}
const settle = async (fn) => { await act(async () => { await fn(); }); };

const advance = async (t, ms) => { await settle(() => t.mock.timers.tick(ms)); };

beforeEach((t) => {
  // MockTimers also replaces clearTimeout. React's own asynchronous act scheduling remains real.
  t.mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(async (t) => {
  try {
    for (const r of roots.splice(0)) await act(() => { try { r.unmount(); } catch {} });
  } finally {
    // Keep the fake clock active until unmount has cleared the hook's timers, including on assertion failure.
    t.mock.timers.reset();
  }
});

test("a single run resolves with its value and ends done", async () => {
  const m = mount();
  await m.render();
  const d = deferred();
  const r = start(m.out, () => d.promise);
  assert.equal(m.out.current.state.phase, "sending");
  assert.equal(m.out.current.busy, true);
  await settle(async () => { d.resolve("ok"); await r.done; });
  assert.equal(r.seen.value, "ok");
  assert.equal(m.out.current.state.phase, "done");
});

test("a failure keeps its typed code and resolves undefined", async () => {
  const m = mount();
  await m.render();
  const d = deferred();
  const r = start(m.out, () => d.promise);
  await settle(async () => { d.reject({ code: "signin_expired" }); await r.done; });
  assert.equal(r.seen.value, undefined);
  assert.deepEqual(m.out.current.state, { phase: "failed", code: "signin_expired" });
});

test("a superseded run's successful value is suppressed; the newer run wins", async () => {
  const m = mount();
  await m.render();
  const first = deferred();
  const second = deferred();
  const a = start(m.out, () => first.promise);
  const b = start(m.out, () => second.promise);
  await settle(async () => { first.resolve("old"); await a.done; });
  assert.equal(a.seen.value, undefined, "the old run must not hand its value to the caller");
  assert.equal(m.out.current.state.phase, "sending", "and must not move the state");
  await settle(async () => { second.resolve("new"); await b.done; });
  assert.equal(b.seen.value, "new");
  assert.equal(m.out.current.state.phase, "done");
});

test("a superseded run's failure neither moves the state nor throws", async () => {
  const m = mount();
  await m.render();
  const first = deferred();
  const second = deferred();
  const a = start(m.out, () => first.promise);
  const b = start(m.out, () => second.promise);
  await settle(async () => { first.reject({ code: "network" }); await a.done; });
  assert.equal(a.seen.value, undefined);
  assert.equal(m.out.current.state.phase, "sending");
  await settle(async () => { second.resolve(1); await b.done; });
  assert.equal(m.out.current.state.phase, "done");
});

test("reset suppresses the in-flight run's value and returns to idle", async (t) => {
  const m = mount();
  await m.render();
  const d = deferred();
  const r = start(m.out, () => d.promise);
  await act(() => m.out.current.reset());
  await advance(t, UNKNOWN + 20);
  assert.equal(m.out.current.state.phase, "idle");
  await settle(async () => { d.resolve("late"); await r.done; });
  assert.equal(r.seen.value, undefined);
  assert.equal(m.out.current.state.phase, "idle");
});

test("unmount invalidates the in-flight run: its value is suppressed and no timer fires", async (t) => {
  const m = mount();
  await m.render();
  const d = deferred();
  const r = start(m.out, () => d.promise);
  await m.unmount();
  d.resolve("after-unmount");
  await r.done;
  assert.equal(r.seen.value, undefined, "an unmounted screen's caller must not act on the answer");
  await advance(t, UNKNOWN + 20); // timers were cleared: nothing throws or updates
});

test("a late success after the unknown timeout is still returned and moves to done", async (t) => {
  const m = mount();
  await m.render();
  const d = deferred();
  const r = start(m.out, () => d.promise);
  await advance(t, SLOW - 1);
  assert.equal(m.out.current.state.phase, "sending");
  await advance(t, 1);
  assert.equal(m.out.current.state.phase, "slow");
  assert.equal(m.out.current.busy, true);
  await advance(t, UNKNOWN - SLOW - 1);
  assert.equal(m.out.current.state.phase, "slow");
  await advance(t, 1);
  assert.deepEqual(m.out.current.state, { phase: "unknown", code: "timeout" });
  assert.equal(m.out.current.busy, false);
  assert.equal(r.seen.settled, false, "unknown is not a fabricated request result");
  await settle(async () => { d.resolve("it did go through"); await r.done; });
  assert.equal(r.seen.value, "it did go through");
  assert.equal(m.out.current.state.phase, "done");
});

test("a late failure after the unknown timeout moves to failed with its code", async (t) => {
  const m = mount();
  await m.render();
  const d = deferred();
  const r = start(m.out, () => d.promise);
  await advance(t, UNKNOWN);
  assert.equal(m.out.current.state.phase, "unknown");
  await settle(async () => { d.reject({ code: "network" }); await r.done; });
  assert.equal(r.seen.value, undefined);
  assert.equal(m.out.current.state.phase, "failed");
});

test("the timers belong to the current run only", async (t) => {
  const m = mount();
  await m.render();
  const first = deferred();
  const second = deferred();
  const offset = Math.floor(SLOW / 2);
  const a = start(m.out, () => first.promise);
  await advance(t, offset);
  const b = start(m.out, () => second.promise);

  await advance(t, SLOW - offset); // old run's slow deadline, before the current run's deadline
  assert.equal(m.out.current.state.phase, "sending", "the old slow timer must not advance the new run");
  await settle(async () => { first.resolve("old"); await a.done; });
  assert.equal(a.seen.value, undefined);
  assert.equal(m.out.current.state.phase, "sending", "stale completion must not move state or clear the new timers");

  await advance(t, offset - 1);
  assert.equal(m.out.current.state.phase, "sending", "the current slow timer must not fire early");
  await advance(t, 1);
  assert.equal(m.out.current.state.phase, "slow", "the current slow timer must still fire on time");

  await advance(t, UNKNOWN - SLOW - offset); // old run's unknown deadline
  assert.equal(m.out.current.state.phase, "slow", "the old unknown timer must not advance the new run");
  await advance(t, offset - 1);
  assert.equal(m.out.current.state.phase, "slow", "the current unknown timer must not fire early");
  await advance(t, 1);
  assert.deepEqual(m.out.current.state, { phase: "unknown", code: "timeout" });
  assert.equal(b.seen.settled, false);

  await settle(async () => { second.resolve("new"); await b.done; });
  assert.equal(b.seen.value, "new");
  assert.equal(m.out.current.state.phase, "done");
  await advance(t, UNKNOWN);
  assert.equal(m.out.current.state.phase, "done", "completed state stays final after later clock advances");
});

const organizerAccount = `
  export const session = {status: "out", account: {id: "organizer", email: "organizer@example.test"}};
  export const getAccountState = () => session, useAccount = getAccountState, refreshAccount = async () => true;
  export const pendingAccountRefresh = () => null;
  export const accountRefreshFailures = () => 0;
`;

test("editing claim inputs clears published links and ignores an earlier request after republishing", async (t) => {
  const hooks = registerHooks({ resolve(spec, context, next) {
    return spec === "@/customer/account/useAccount" ? stub(organizerAccount) : next(spec, context);
  } });
  t.after(() => hooks.deregister());
  const { session } = await import("@/customer/account/useAccount");
  session.status = "in";
  const { useClaimPublication } = await import("@/app/organizer/useClaimPublication");
  const m = mount(() => useClaimPublication(session.account.id));
  await m.render();
  const old = { claims: [{ name: "Alex", seat: "A1" }, { name: "Sam" }] };
  const edited = { claims: [{ name: "Alex", seat: "B4" }] };
  await settle(() => m.out.current.publishGuests(session.account.id, async () => old));
  assert.equal(m.out.current.publication, old);
  act(() => m.out.current.invalidateClaims());
  assert.equal(m.out.current.publication, null);

  const pending = deferred();
  let request;
  act(() => { request = m.out.current.publishGuests(session.account.id, () => pending.promise); });
  assert.equal(m.out.current.progress.busy, true);
  act(() => m.out.current.invalidateClaims());
  assert.equal(m.out.current.progress.busy, false);
  await settle(() => m.out.current.publishGuests(session.account.id, async () => edited));
  await settle(async () => { pending.resolve(old); assert.equal(await request, undefined); });
  assert.equal(m.out.current.publication, edited);
});

// Run the organizer's hooks and handlers, leaving the returned screen tree unmounted.
test("organizer sign-in restores edits and only auto-publishes an unchanged roster", async (t) => {
  const screens = {
    "@/customer/desk/Desk": "FinishSwatches Field PaperButton PunchTabs Rule MarkLegend SandboxStrip SourceMark Stamp Stamped Tag Tags TearLink",
    "@/customer/studio/stub/StubView": "StubView",
    "@/customer/studio/editor/TypographyPanel": "TypographyPanel",
    "@/customer/studio/editor/OwnAssetPanel": "OwnAssetPanel",
    "@/customer/studio/editor/MaterialPicker": "VariantNote",
    "@/customer/studio/feedback": "haptic play",
    "@/customer/account/orders": "goToCheckout placeOrder resendOrder",
    "@/customer/pages/share": "absoluteUrl copyLink",
    "@/customer/pages/ui": "PageShell CopyField OnDesk PaperLink TearAnchor ui",
    "@/customer/pages/useMounted": "useMounted",
    "./LockSwitch": "LockSwitch Padlock",
    "./PrintRun": "PrintRun",
  };
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec === "@/customer/account/signin" || spec === "./signin") return stub(`
        export const prompts = [];
        export const openSignIn = data => prompts.push(data), useSignInRequest = () => null, closeSignIn = () => {};
      `);
      if (spec === "@/customer/account/api") return stub("export const api = {};");
      if (spec === "@/customer/account/useAccount" || spec === "./useAccount") return stub(organizerAccount);
      if (spec === "@/customer/flows/events") return stub(`
        export const steps = [];
        export const flow = (event, data) => { if (event === "organizer_step") steps.push(data); };
        export const errorCode = () => null, storageFailure = () => null;
      `);
      if (screens[spec]) return stub(screens[spec].split(" ").map(name => `export const ${name} = () => null;`).join("\n"));
      return next(spec, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: Organizer } = await import("@/app/organizer/OrganizerClient");
  const { steps } = await import("@/customer/flows/events");
  const { preparePublishLink } = await import("@/customer/account/organizerSignIn");
  const { prompts } = await import("@/customer/account/signin");
  const { session } = await import("@/customer/account/useAccount");
  const { api } = await import("@/customer/account/api");
  const sent = [];
  api.publishEvent = async (_, __, guests) => {
    sent.push(guests);
    return { claims: [] };
  };
  const store = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    get length() { return store.size; },
    key: index => [...store.keys()][index],
    setItem: (key, value) => store.set(key, value), getItem: key => store.get(key) ?? null, removeItem: key => store.delete(key),
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, "localStorage", previous) : delete globalThis.localStorage);

  window.addEventListener = () => {};
  window.removeEventListener = () => {};
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: new EventTarget() });
  t.after(() => previousDocument ? Object.defineProperty(globalThis, "document", previousDocument) : delete globalThis.document);
  window.history = { replaceState: (_, __, path) => { window.location = new URL(path, window.location); } };

  let page, returnTo, key;
  async function open(status) {
    window.location = new URL(returnTo ?? "/organizer", "https://example.test");
    returnTo = undefined;
    steps.length = 0;
    session.status = status;
    page = mount(Organizer);
    await page.render();
  }
  function controls(match) {
    const found = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (match(node.props)) found.push(node.props);
      visit(node.props.children);
    }
    visit(page.out.current);
    return found;
  }
  const click = (label, index = 0) => settle(() => controls(p => p.children === label && p.onClick)[index].onClick());
  const step = label => settle(() => controls(p => p.onClick && Array.isArray(p.children) && p.children.some(c => c?.props?.children === label))[0].onClick());
  async function upload(csv) {
    const file = { name: "guests.csv", text: async () => csv };
    await settle(() => controls(p => p.type === "file")[0].onChange({ currentTarget: { files: [file] } }));
  }
  async function requestLink(sample = false, edit = false) {
    await open("out");
    await click("Add your guest list");
    if (sample) await click("Use a sample list");
    else await upload("name,seat\nAlex,A1\nSam,B2");
    if (edit) {
      await step("Check");
      await settle(() => controls(p => p.placeholder === "Seat")[0].onChange({ target: { value: "D4" } }));
    }
    await step("Publish");
    await settle(() => controls(p => p.label === "How to publish")[0].onChange("claim"));
    await click("Sign in to publish");
    assert.equal(store.size, 1);
    await settle(() => { returnTo = preparePublishLink(prompts.at(-1), session.account.email).returnTo; });
    [key] = store.keys();
  }

  // The publish screen groups multiple validation errors for one included participant.
  await open("out");
  await click("Add your guest list");
  await upload("name,quantity\nGuest,1");
  await step("Check");
  await settle(() => controls(p => p.placeholder === "Guest name")[0].onChange({ target: { value: "" } }));
  await settle(() => controls(p => p.type === "number" && p["aria-label"]?.startsWith("Quantity for"))[0].onChange({ target: { value: "0" } }));
  await step("Publish");
  await settle(() => controls(p => p.label === "Delivery mode")[0].onChange("participant"));
  const summary = () => controls(p => p["data-announce"] !== undefined && p.className === "addrCard")[0];
  const textOf = node => Array.isArray(node) ? node.map(textOf).join("") : node?.props ? textOf(node.props.children) : String(node ?? "");
  assert.match(textOf(summary().children), /1 row needs corrections or exclusion/);
  assert.match(textOf(summary().children), /Participant name is required/);
  assert.match(textOf(summary().children), /Quantity must be a whole number/);
  const errorItems = summary().children[1].props.children;
  assert.equal(errorItems.length, 1);
  assert.equal(new Set(errorItems.map(item => item.key)).size, errorItems.length);
  await settle(() => errorItems[0].props.children[1].props.children[1].props.onClick());
  assert.equal(summary(), undefined);
  await page.unmount();

  await requestLink();
  await step("Check");
  await click("Exclude", 1);
  await settle(() => controls(p => p.placeholder === "Seat")[0].onChange({ target: { value: "C3" } }));
  await page.unmount();
  await open("in");
  assert.deepEqual(sent, []);
  await click("Publish 1 guest link");
  assert.deepEqual(sent, [[{ name: "Alex", seat: "C3" }]]);
  await page.unmount();

  await requestLink();
  await page.unmount();
  await open("in");
  assert.deepEqual(sent[1], [{ name: "Alex", seat: "A1" }, { name: "Sam", seat: "B2" }]);
  assert.equal(store.size, 0);
  await page.unmount();

  // Re-including someone must not reactivate the original publish request.
  await requestLink();
  await step("Check");
  await click("Exclude");
  await click("Exclude");
  await page.unmount();
  await open("in");
  assert.deepEqual(steps, [{ step: "check", via: "restore" }]);
  await click("Include");
  await step("Publish");
  assert.equal(sent.length, 2);
  await page.unmount();

  // Account resolution can lag behind restoration in the returning tab.
  await requestLink();
  await page.unmount();
  await open("loading");
  await step("Check");
  await click("Exclude");
  session.status = "in";
  await page.render();
  assert.equal(sent.length, 2);
  await page.unmount();

  // Dismissing sign-in for the sample does not opt the next file into persistence.
  await requestLink(true);
  await step("Guest list");
  await upload("name,seat");
  assert.equal(store.size, 1);
  await upload("name,seat,address\nGuest,C1,Example");
  assert.equal(store.size, 0);
  await step("Check");
  await click("Exclude");
  await page.unmount();
  await open("out");
  assert.deepEqual(steps, [{ step: "design", via: "open" }]);
  await page.unmount();

  const accessWarning = () => controls(p => p.role === "alert" && /may still publish/.test(p.children));
  function blockStorage(method) {
    const original = globalThis.localStorage[method];
    globalThis.localStorage[method] = () => { throw new Error("storage blocked"); };
    return () => { globalThis.localStorage[method] = original; };
  }

  // A retry must check whether another tab has replaced the draft.
  await requestLink();
  await step("Guest list");
  const resume = blockStorage("removeItem");
  await upload("name,seat\nReplacement,C3");
  assert.equal(accessWarning().length, 1);
  resume();
  store.set(key, "another tab");
  await click("Use a sample list");
  assert.equal(store.get(key), "another tab");
  assert.equal(accessWarning().length, 0);
  store.clear();
  await page.unmount();

  const share = "Share one link without guest names";
  await requestLink(false, true);
  await page.unmount();
  await open("loading");
  await click(share);
  session.status = "in";
  await page.render();
  assert.equal(sent.length, 2);
  assert.equal(controls(p => p.label === "Guest claim link").length, 1);
  await page.unmount();

  await requestLink(false, true);
  await click(share);
  assert.equal(store.size, 0);
  await page.unmount();
  await open("in");
  assert.equal(sent.length, 2);
  await page.unmount();

  await requestLink();
  store.set(key, "another tab");
  await click(share);
  assert.equal(store.get(key), "another tab");
  store.clear();
  await page.unmount();

  // Recovering access must let a replacement cancel the original email request.
  for (const method of ["getItem", "removeItem"]) {
    await requestLink();
    const restore = blockStorage(method);
    if (method === "getItem") {
      await step("Check");
      await click("Exclude");
    } else {
      await click(share);
    }
    assert.equal(accessWarning().length, 1);
    assert.equal(JSON.parse(store.get(key)).manualOnly, false);
    restore();
    await step("Guest list");
    await upload("name,seat\nReplacement,C3");
    assert.equal(accessWarning().length, 0);
    assert.equal(store.size, 0);
    await page.unmount();
    await open("in");
    assert.equal(sent.length, 2);
    assert.deepEqual(steps, [{ step: "design", via: "open" }]);
    await page.unmount();
  }

  // If replacement itself fails to remove the draft, later edits can only remove it.
  await requestLink();
  await step("Guest list");
  const saved = store.get(key);
  const allowRemoval = blockStorage("removeItem");
  await upload("name,seat\nReplacement,C3");
  await upload("name,seat\nAnother,D4");
  assert.equal(accessWarning().length, 1);
  assert.equal(store.get(key), saved);
  allowRemoval();
  await step("Check");
  await click("Exclude");
  assert.equal(accessWarning().length, 0);
  assert.equal(store.size, 0);
  await page.unmount();

  // Sharing after a failed update can still retire the original email request.
  await requestLink();
  await step("Check");
  const allowRead = blockStorage("getItem");
  await click("Exclude");
  allowRead();
  await step("Publish");
  await click(share);
  assert.equal(accessWarning().length, 0);
  assert.equal(store.size, 0);
  await page.unmount();
  await open("in");
  assert.equal(sent.length, 2);
  await page.unmount();

  // A larger draft may no longer fit. Never fall back to the authorized snapshot.
  await requestLink();
  await step("Check");
  const write = globalThis.localStorage.setItem;
  const warning = () => controls(p => p.role === "alert" && /draft/i.test(p.children));
  globalThis.localStorage.setItem = () => { throw new Error("storage full"); };
  await click("Exclude");
  assert.equal(store.size, 0);
  assert.equal(warning().length, 1);
  await step("Publish");
  prompts.length = 0;
  await click("Sign in to publish");
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].unsavedPublish, true);
  assert.equal(warning().length, 1);
  globalThis.localStorage.setItem = write;
  await click("Sign in to publish");
  assert.equal(prompts.length, 2);
  assert.equal(warning().length, 0);
  assert.equal(JSON.parse([...store.values()][0]).participants[0].included, false);
  await page.unmount();

  api.publishEvent = async () => { throw { code: "signin_expired" }; };
  store.clear();
  await requestLink();
  await page.unmount();
  await open("in");
  store.clear();
  prompts.length = 0;
  globalThis.localStorage.setItem = () => { throw new Error("storage full"); };
  await settle(() => controls(p => p.onSignIn)[0].onSignIn());
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].unsavedPublish, true);
  await page.unmount();
});
