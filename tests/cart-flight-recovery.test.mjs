import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const compile = (path) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const jsx = (type, props) => ({ type, props });
const rect = { left: 0, top: 0, width: 20, height: 20 };
const item = (id) => ({ id, stubId: id, seats: [{}], unitMinor: 100, material: "digital", finish: "matte", size: "file" });

// Run the production store and components in a small hook/DOM host with controlled animation and timers.
function host() {
  let rows = [], refuse = false, reduced = false, hasButton = true, animationAvailable = true, now = 0, timerId = 0;
  const events = [], handlers = new Map(), timers = new Map(), animations = [];
  const window = {
    localStorage: { getItem: () => JSON.stringify(rows) },
    matchMedia: () => ({ matches: reduced }),
    addEventListener(name, fn) { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(fn); },
    removeEventListener(name, fn) { handlers.get(name)?.delete(fn); },
    dispatchEvent(event) { for (const fn of handlers.get(event.type) ?? []) fn(event); return true; },
  };
  const document = { querySelector: () => hasButton ? { getBoundingClientRect: () => rect } : null };
  const setTimeout = (fn, delay) => { const id = ++timerId; timers.set(id, { fn, at: now + delay }); return id; };
  const clearTimeout = (id) => timers.delete(id);
  let current;
  const react = {
    useMemo: (fn) => fn(), useSyncExternalStore: (_sub, get) => get(),
    useState(initial) { const h = current, i = h.index++; if (!(i in h.cells)) h.cells[i] = typeof initial === "function" ? initial() : initial; return [h.cells[i], (v) => { h.cells[i] = typeof v === "function" ? v(h.cells[i]) : v; }]; },
    useRef(initial) { const h = current, i = h.index++; return h.cells[i] ??= { current: initial }; },
    useEffect(fn) { current.effects.push(fn); }, useLayoutEffect(fn) { current.effects.push(fn); },
  };
  const commerce = { CART_KEY: "cart", CART_EVENT: "cart-event", addToCart(line) {
    if (refuse) return false;
    const index = rows.findIndex((row) => row.id === line.id);
    if (index < 0) rows.push(line); else rows[index] = line;
    window.dispatchEvent({ type: "cart-event" }); return true;
  } };
  const modules = { react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "@/customer/pages/commerce": commerce,
    "@/customer/flows/events": { flow: (name) => events.push(name), major: (n) => n / 100, variantId: () => "variant" },
    "@/customer/nav/icons": { CartIcon() {} }, "@/customer/studio/feedback": { haptic() {}, play() {} },
    "@/customer/studio/stub/StubView": { StubView() {} }, "@/customer/pages/useMounted": { useMounted: () => true },
    "./CartButton.module.css": { default: {} },
  };
  const load = (path) => { const exports = {}; vm.runInNewContext(compile(path), { exports, require: (name) => modules[name], window, document, setTimeout, clearTimeout, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } } }); return exports; };
  const store = load("../src/customer/cart/cartStore.ts"); modules["./cartStore"] = store;
  const { CartButton } = load("../src/customer/cart/CartButton.tsx");
  const makeHook = () => ({ cells: [], index: 0, effects: [], cleanup: [] });
  const button = makeHook();
  function render(h, component, props) { current = h; h.index = 0; h.effects = []; const tree = component(props); current = null; return tree; }
  function flush(h) { for (const fn of h.effects) { const cleanup = fn(); if (cleanup) h.cleanup.push(cleanup); } h.effects = []; }
  function mountButton() { render(button, CartButton); flush(button); }
  function flights() { return render(button, CartButton).props.children[1]; }
  function mountFlight(node) {
    const h = makeHook(); const tree = render(h, node.type, node.props);
    const el = { getBoundingClientRect: () => rect };
    if (animationAvailable) el.animate = () => { const anim = { cancel() { this.oncancel?.(); } }; animations.push(anim); return anim; };
    tree.props.ref.current = el; flush(h); return () => h.cleanup.forEach((fn) => fn());
  }
  return { store, events, animations, mountButton, flights, mountFlight,
    add(id) { return store.addToCartAndFly(item(id), { id }, { getBoundingClientRect: () => rect }); },
    count() { return Number(render(button, CartButton).props.children[0].props["aria-label"].match(/Cart, (\d+)/)[1]); }, stored() { return rows.length; },
    refuse(v) { refuse = v; }, reduce(v) { reduced = v; }, buttonPresent(v) { hasButton = v; }, noAnimation() { animationAvailable = false; },
    unmount() { button.cleanup.forEach((fn) => fn()); },
    advance(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); } },
  };
}

test("overlapping flights release independently, even after interruption and late finish", () => {
  const h = host(); h.mountButton(); h.add("one"); h.add("two");
  assert.equal(h.count(), 0); assert.equal(h.stored(), 2);
  const flights = h.flights(); const unmount = h.mountFlight(flights[0]); h.mountFlight(flights[1]);
  const late = h.animations[0].onfinish; unmount();
  assert.equal(h.count(), 1); late(); assert.equal(h.count(), 1);
  h.animations[1].onfinish(); assert.equal(h.count(), h.stored());
  assert.equal(h.events.filter((event) => event === "add_to_cart").length, 2);
});

test("refused add does not fly or emit add analytics", () => {
  const h = host(); h.mountButton(); h.refuse(true);
  assert.equal(h.add("refused"), false); assert.equal(h.flights().length, 0);
  assert.equal(h.count(), h.stored()); assert.equal(h.events.length, 0);
});

test("route change before landing releases the count", () => {
  const h = host(); h.mountButton(); h.add("one");
  const unmount = h.mountFlight(h.flights()[0]); unmount(); h.unmount();
  assert.equal(h.count(), h.stored()); assert.equal(h.events.length, 1);
});

test("missing listener and unavailable animation recover; replacements and reduced motion do not hold", () => {
  const h = host(); h.add("one"); assert.equal(h.count(), 0); h.advance(2000); assert.equal(h.count(), h.stored());
  h.mountButton(); h.noAnimation(); h.add("two"); h.mountFlight(h.flights()[0]); assert.equal(h.count(), h.stored());
  h.add("two"); assert.equal(h.count(), h.stored());
  h.reduce(true); h.add("three"); assert.equal(h.count(), h.stored()); assert.equal(h.events.length, 4);
});

test("browser cancellation releases only its own hold before a late finish", () => {
  const h = host(); h.mountButton(); h.add("one"); h.add("two");
  const flights = h.flights(); h.mountFlight(flights[0]); h.mountFlight(flights[1]);
  const late = h.animations[0].onfinish; h.animations[0].oncancel();
  assert.equal(h.count(), 1); late(); assert.equal(h.count(), 1);
  h.animations[1].onfinish(); assert.equal(h.count(), h.stored()); assert.equal(h.events.length, 2);
});
