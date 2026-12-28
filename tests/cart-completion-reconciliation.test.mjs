import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import "./analytics-hooks.mjs";
const commerce = await import("../src/customer/pages/commerce.ts");
const capabilities = await import("../src/customer/pages/capabilities.ts");

// Execute the complete production component and its callbacks with a small hook host.
// UI primitives, storage and transport are synthetic; arithmetic and capability gates are real.
// No browser, payment provider or hosted acceptance is implied.
const compile = (path) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const jsx = (type, props) => ({ type, props });
const primitives = new Proxy({}, { get: (_, name) => name === "ui" ? {} : name });
const seat = (decision) => ({ name: "Guest", claimed: false, ...(decision ? { decision } : {}) });
const item = (id, material = "digital", seats = [seat()]) => ({
  id, stubId: id, title: id, material, finish: "matte", size: material === "digital" ? "file" : "classic",
  unitMinor: material === "digital" ? 900 : 4900, seats, capabilityVersion: capabilities.CAPABILITY_VERSION,
  quoteId: `quote-${id}`, addedAt: "2026-10-25T00:00:00Z",
});
function host(initialItems, { signedIn = true, mode = "demo", mini = false } = {}) {
  let stored = structuredClone(initialItems), index = 0, dirty = false, pendingGuest;
  const wall = new Map(initialItems.map((i) => [i.stubId, { id: i.stubId, material: i.material, finish: i.finish, design: "original", torn: false }]));
  const cells = [], effects = [], listeners = new Map(), orders = [], torn = [], events = [], signIns = [], navigations = [];
  const react = {
    useState(initial) {
      const i = index++;
      if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], (next) => { cells[i] = typeof next === "function" ? next(cells[i]) : next; dirty = true; }];
    },
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useMemo(fn) { return fn(); },
    useEffect(fn, deps) {
      const i = index++, previous = cells[i];
      if (!previous || !deps || deps.some((v, j) => previous.deps?.[j] !== v)) {
        effects.push(() => { previous?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; });
      }
    },
  };
  const receipt = { email: "guest@example.invalid", signedIn, problem: "" };
  const modules = {
    react,
    "next/navigation": { usePathname: () => "/", useRouter: () => ({ push: (path) => navigations.push(path) }) },
    "./cartStore": { useMiniCartOpen: () => true, useCartItems: () => stored, closeMiniCart() {} },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@/customer/pages/commerce": { ...commerce, loadCart: () => stored, saveCart: (items) => { stored = items; return true; } },
    "@/customer/pages/capabilities": { ...capabilities, runtimeMode: () => mode },
    "@/customer/studio/types": { formatMoney: (minor) => `$${(minor / 100).toFixed(2)}` },
    "@/customer/studio/store": { getStub: (id) => structuredClone(wall.get(id)), upsertStub: (stub) => { torn.push(stub.id); wall.set(stub.id, structuredClone(stub)); } },
    "@/customer/studio/feedback": { haptic() {}, play() {} },
    "@/customer/pages/useMounted": { useMounted: () => true },
    "@/customer/account/Receipt": { ...primitives, useReceiptEmail: () => receipt,
      askToSignIn: (_, continuation) => { signIns.push(continuation); if (signedIn) return false; pendingGuest = continuation; return true; } },
    "@/customer/account/useOrderFlow": { useOrderFlow: () => ({ placed: null, progress: {}, retry() {},
      place: (draft, after) => orders.push({ draft, after }) }) },
    "@/customer/flows/events": { flow: (name, data) => events.push({ name, data }), major: (n) => n / 100, variantId: (...v) => v.join("_") },
  };
  const exported = {};
  vm.runInNewContext(compile(mini ? "../src/customer/cart/MiniCart.tsx" : "../src/app/cart/CartClient.tsx"), {
    exports: exported,
    require: (name) => modules[name] ?? (name.endsWith(".css") ? { default: {} } : primitives),
    window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
    document: { getElementById: () => ({ focus() {} }), querySelector: () => ({ focus() {} }) },
  });
  function render() {
    let tree;
    do { dirty = false; index = 0; tree = mini ? exported.MiniCart() : exported.default(); effects.splice(0).forEach((fn) => fn()); } while (dirty);
    return tree;
  }
  return { render, orders, torn, events, signIns, navigations, wall, cart: () => structuredClone(stored),
    update(items) { stored = items; listeners.get(commerce.CART_EVENT)?.(); return render(); },
    continueAsGuest() { pendingGuest?.(); },
  };
}
function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (!node || typeof node !== "object") return [];
  return [node, ...descendants(node.props?.children)];
}
const find = (tree, type) => descendants(tree).find((node) => node.type === type);

test("completion reconciles current cart and wall after second-tab changes", () => {
  const a = item("a"), edited = item("edited"), replaced = item("replaced"), deleted = item("deleted");
  const dropped = item("dropped", "digital", [seat("drop")]);
  const env = host([a, edited, replaced, deleted, dropped]);
  find(env.render(), "Stamp").props.onClick();
  const { draft, after } = env.orders[0];
  assert.equal(draft.totalMinor, 3600);
  const newSameStub = { ...item("new-line"), stubId: "a" };
  const changed = { ...edited, seats: [seat("gift")] };
  const replacement = { ...replaced, id: "replacement" };
  const added = item("added");
  env.update([a, changed, replacement, newSameStub, added, dropped]);
  env.wall.set("a", { ...env.wall.get("a"), design: "new design", material: "card" });
  env.wall.delete("deleted");
  after();
  assert.deepEqual(env.cart(), [changed, replacement, newSameStub, added, dropped]);
  assert.deepEqual(env.wall.get("a"), { id: "a", material: "card", finish: "matte", design: "new design", torn: true });
  assert.equal(env.wall.has("deleted"), false);
  assert.equal(env.wall.get("dropped").torn, false);
  assert.equal(env.wall.get("added"), undefined);
  assert.equal(draft.totalMinor, 3600);
  const writes = env.torn.length;
  after();
  assert.equal(env.torn.length, writes);
  assert.deepEqual(env.cart(), [changed, replacement, newSameStub, added, dropped]);
});

test("ordinary completion removes purchased lines and preserves dropped lines", () => {
  const a = item("a"), dropped = item("dropped", "digital", [seat("drop")]);
  const env = host([a, dropped]);
  find(env.render(), "Stamp").props.onClick();
  env.orders[0].after();
  assert.deepEqual(env.cart(), [dropped]);
  assert.equal(env.wall.get("a").torn, true);
  assert.equal(env.wall.get("dropped").torn, false);
});

test("a failed placement has no completion side effects", () => {
  const a = item("a");
  const env = host([a]);
  find(env.render(), "Stamp").props.onClick();
  // A failed placement does not invoke the accepted-completion callback.
  assert.deepEqual(env.cart(), [a]);
  assert.equal(env.wall.get("a").torn, false);
  assert.deepEqual(env.torn, []);
});
