import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import "./analytics-hooks.mjs";

// Run the actual AccountRoot effects with a small hook harness, while keeping the real sync client.
const mock = `
const h = new Proxy({}, { get: (_, key) => globalThis.accountReturnHarness[key] });
export const useState = (...args) => h.useState(...args);
export const useEffect = (...args) => h.useEffect(...args);
export const useRef = (...args) => h.useRef(...args);
export const getAccountState = () => h.status === "in" ? { status: "in", account: { id: "account" } } : { status: h.status };
export const useAccount = getAccountState;
export const refreshAccount = async () => true;
export const pendingAccountRefresh = () => null;
export const signInToPublish = () => {};
export const isSavingOff = () => false;
export const SAVING_OFF_LINE = "Saving is off";
export const haptic = (...args) => h.haptics.push(args);
export const flow = () => {};
export const useSignInRequest = () => null;
export const getSignInRequest = () => null;
export const closeSignIn = () => {};
export const markPayResumed = () => {};
export const isPaySignIn = () => false;
export const payReturnTo = () => "/";
export const openSignIn = () => {};
export const Stamped = () => null;
export const TearLink = () => null;
export const SignInSheet = () => null;
export const WallRecovery = () => null;
export const messageFor = () => ({});
export default {};
`;
const mockUrl = `data:text/javascript,${encodeURIComponent(mock)}`;
registerHooks({ resolve(specifier, context, nextResolve) {
  const accountRoot = context.parentURL?.endsWith('/customer/account/AccountRoot.tsx');
  const readSyncAccount = context.parentURL?.endsWith('/customer/account/sync.ts') && specifier === './useAccount';
  if (readSyncAccount || (accountRoot && specifier !== './sync' && specifier !== 'react/jsx-runtime')) {
    return { url: mockUrl, shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });

const { AccountRoot } = await import('../src/customer/account/AccountRoot.tsx');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function harness() {
  const state = [], effects = [];
  let index = 0, pending = [];
  const h = {
    status: 'in', haptics: [], updates: [],
    useState(initial) {
      const i = index++;
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial;
      return [state[i], value => {
        const next = typeof value === 'function' ? value(state[i]) : value;
        if (next !== state[i]) h.updates.push(next);
        state[i] = next;
      }];
    },
    useRef(value) { const i = index++; return state[i] ??= { current: value }; },
    useEffect(fn, deps) {
      const i = index++, previous = effects[i];
      if (!previous || deps.some((value, n) => !Object.is(value, previous.deps[n]))) {
        pending.push(() => { previous?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; });
      }
    },
    render() { index = 0; pending = []; AccountRoot(); for (const effect of pending) effect(); },
    cleanup() { for (const effect of effects) effect?.cleanup?.(); },
  };
  return h;
}

async function scenario(signOut) {
  const h = globalThis.accountReturnHarness = harness();
  const bytes = new Map();
  globalThis.localStorage = { getItem: key => bytes.get(key) ?? null, setItem: (key, value) => bytes.set(key, String(value)), removeItem: key => bytes.delete(key) };
  globalThis.window = new EventTarget();
  window.location = { search: '?signedIn=1', pathname: '/', hash: '' };
  window.history = { replaceState() {} };
  globalThis.document = new EventTarget();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  let resolveRequest;
  globalThis.fetch = () => new Promise(resolve => { resolveRequest = resolve; });
  h.render();
  await tick(); // refresh completes and the return effect joins the pending sync
  assert.equal(typeof resolveRequest, 'function');
  if (signOut) { h.status = 'out'; h.render(); }
  resolveRequest(Response.json({}, { status: 500 }));
  await tick();
  h.cleanup();
  return h;
}

test('signing out during the return sync does not vibrate or show a sign-in notice', async () => {
  const h = await scenario(true);
  assert.deepEqual(h.haptics, []);
  assert.deepEqual(h.updates, []);
});

test('an active return sync still reports an offline failure', async () => {
  const h = await scenario(false);
  assert.equal(h.haptics.length, 1);
  assert.equal(h.updates.at(-1)?.kind, 'offline');
});
