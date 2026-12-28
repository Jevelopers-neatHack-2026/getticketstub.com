import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import "./analytics-hooks.mjs";

const realStore = await import("../src/customer/studio/store.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");

const source = readFileSync(new URL("../src/app/friends/[id]/FriendsClient.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const jsx = (type, props) => ({ type, props });
const nodes = (node) => Array.isArray(node) ? node.flatMap(nodes) : !node || typeof node !== "object" ? [] : [node, ...nodes(node.props?.children)];

function setup(store) {
  const cells = []; let index = 0; let dirty = false;
  let stored = { id: "stub", event: { title: "Show" }, personal: { friends: [] }, material: "print", finish: "matte" };
  let allow = true; let cartAllowed = true; let cart = []; const flights = []; const feedback = []; const events = [];
  const primitives = new Proxy({}, { get: (_, key) => key === "ui" ? {} : key });
  const modules = {
    react: { useState(initial) { const i = index++; if (!(i in cells)) cells[i] = initial; return [cells[i], (v) => { cells[i] = v; dirty = true; }]; } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@/customer/desk/Desk": primitives,
    "@/customer/studio/stub/StubView": primitives,
    "@/customer/pages/ui": primitives,
    "@/customer/studio/feedback": { play: (...a) => feedback.push(a), haptic: (...a) => feedback.push(a) },
    "@/customer/studio/store": store ?? { readStoredStub: () => ({ status: "present", stub: stored }), readWallSyncSnapshot: () => ({ status: "known", raw: { wall: JSON.stringify(stored), deleted: null, meta: null } }), upsertStub: (s) => { if (allow) stored = structuredClone(s); return allow; }, encodeStub: (s) => JSON.stringify(s) },
    "@/customer/studio/types": { formatMoney: (n) => `$${n}` },
    "@/customer/pages/commerce": { SANDBOX_LABEL: "Sandbox", defaultSize: () => "classic", quote: () => ({ itemMinor: 10, finishMinor: 2 }), cartItemFromStub: (s) => ({ stubId: s.id, seats: s.personal.friends }), loadCart: () => cart },
    "@/customer/cart/cartStore": { addToCartAndFly: (item, stub, el) => { if (cartAllowed) cart = [item]; if (el) flights.push(stub); return cartAllowed; }, flyToCart: (...a) => flights.push(a) },
    "@/customer/pages/useMounted": { useMounted: () => true },
    "@/customer/flows/events": { flow: (event, params) => events.push({ event, ...params }) },
  };
  const exported = {};
  vm.runInNewContext(compiled, { exports: exported, require: (n) => n.endsWith(".css") ? { default: {} } : modules[n] ?? primitives });
  function render() { let tree; do { dirty = false; index = 0; tree = exported.default({ id: "stub" }); } while (dirty); return nodes(tree); }
  const one = (type) => render().find((n) => n.type === type);
  const add = () => one("form").props.onSubmit({ preventDefault() {} });
  const type = (name) => one("Field").props.onChange({ target: { value: name } });
  const remove = (name) => render().find((n) => n.type === "Tag" && n.props["aria-label"] === `Remove ${name}`).props.onClick();
  const mode = (m) => one("PunchTabs").props.onChange(m);
  const cartClick = () => one("Stamp").props.onClick({ currentTarget: {} });
  return { render, one, add, type, remove, mode, cartClick, setAllow: (v) => { allow = v; }, setCartAllowed: (v) => { cartAllowed = v; }, saved: () => stored, cart: () => cart, flights, feedback, events };
}

function snapshot(h) {
  const n = h.render();
  return { tags: n.filter((x) => x.type === "Tag").map((x) => x.props.children), link: n.find((x) => x.type === "CopyField")?.props.path, mode: n.find((x) => x.type === "PunchTabs")?.props.value, price: n.find((x) => x.type === "Stamp")?.props.price };
}
function error(h) { assert.match(h.render().find((n) => n.props?.role === "alert")?.props.children ?? "", /could not|couldn't/i); }

test("refused edits preserve saved seats, mode, link and price; retries commit and renumber", () => {
  const h = setup(); h.type("Alice"); h.setAllow(false); h.add();
  assert.equal(h.one("Field").props.value, "Alice"); assert.equal(h.saved().personal.friends.length, 0); assert.equal(h.feedback.length, 0); error(h);
  h.setAllow(true); h.add(); assert.equal(h.one("Field").props.value, "");
  h.type("Bob"); const beforeAdd = snapshot(h); h.setAllow(false); h.add();
  assert.deepEqual(snapshot(h), beforeAdd); assert.equal(h.one("Field").props.value, "Bob"); error(h);
  h.setAllow(true); h.add(); h.type("Cara"); h.add();
  const before = snapshot(h); const saved = JSON.stringify(h.saved());
  h.setAllow(false); h.remove("Bob"); assert.deepEqual(snapshot(h), before); assert.equal(JSON.stringify(h.saved()), saved); error(h);
  h.setAllow(true); h.remove("Bob"); assert.deepEqual(h.saved().personal.friends.map((f) => [f.name, f.seat]), [["Alice", "Seat 2"], ["Cara", "Seat 3"]]);
  const claim = snapshot(h); h.setAllow(false); h.mode("make"); assert.deepEqual(snapshot(h), claim); assert.equal(h.saved().personal.friends[0].claimed, false); error(h);
  h.setAllow(true); h.mode("make"); assert.equal(h.one("PunchTabs").props.value, "make"); assert.ok(h.saved().personal.friends.every((f) => f.claimed));
  const made = snapshot(h); h.setAllow(false); h.mode("claim"); assert.deepEqual(snapshot(h), made); error(h);
  h.setAllow(true); h.mode("claim"); assert.ok(h.saved().personal.friends.every((f) => !f.claimed)); assert.ok(h.one("CopyField"));
  assert.ok(h.events.every((e) => e.event === "friends_update" && Object.keys(e).sort().join(",") === "action,event,friend_count,mode,storage"));
  assert.ok(!JSON.stringify(h.events).includes("Alice")); assert.ok(h.events.some((e) => e.storage === "failed"));
});

test("real store partial edit is reported as uncertain and the page hides stale actions", () => {
  const bytes = new Map();
  let failMeta = false; let failRollback = false; let wallWrites = 0;
  globalThis.window = new EventTarget();
  globalThis.localStorage = {
    getItem: (key) => bytes.get(key) ?? null,
    setItem(key, value) {
      if (key === realStore.WALL_META_KEY && failMeta || key === realStore.WALL_STORAGE_KEY && failRollback && wallWrites > 0) throw new Error("storage refused");
      bytes.set(key, String(value));
      if (key === realStore.WALL_STORAGE_KEY) wallWrites++;
    },
    removeItem(key) {
      if (key === realStore.WALL_STORAGE_KEY && failRollback && wallWrites > 0) throw new Error("storage refused");
      bytes.delete(key);
    },
  };
  const initial = newStub(structuredClone(PALE_HOURS), "stub");
  initial.personal.friends = [{ name: "Alice", seat: "Seat 2", claimed: false }];
  assert.equal(realStore.upsertStub(initial), true);
  wallWrites = 0;
  const h = setup(realStore);
  h.type("Bob");
  failMeta = failRollback = true;
  h.add();
  assert.equal(JSON.parse(bytes.get(realStore.WALL_STORAGE_KEY))[0].personal.friends.length, 2);
  assert.equal(realStore.readStoredStub("stub").stub.personal.friends.length, 2);
  assert.equal(h.one("Field").props.value, "Bob");
  assert.match(h.render().find((n) => n.props?.role === "alert").props.children, /cannot be confirmed/i);
  assert.equal(h.one("CopyField"), undefined);
  assert.equal(h.one("Stamp"), undefined);
  assert.equal(h.one("form"), undefined);
  failMeta = failRollback = false;
  const reload = setup(realStore);
  assert.equal(reload.render().filter((n) => n.type === "Tag").length, 3);
  assert.ok(reload.one("CopyField"));
  reload.type("Cara"); reload.add();
  assert.deepEqual(realStore.readStoredStub("stub").stub.personal.friends.map((f) => f.name), ["Alice", "Bob", "Cara"]);
});

test("unreadable storage is not reported as a missing stub", () => {
  const h = setup({ readStoredStub: () => ({ status: "unknown" }) });
  assert.match(h.render().find((n) => n.props?.role === "alert").props.children, /cannot be confirmed/i);
  assert.equal(h.one("EmptyState"), undefined);
});

test("refused cart write announces failure without flight; retry stores current set and flies", () => {
  const h = setup(); h.type("Alice"); h.add(); const before = snapshot(h);
  h.setCartAllowed(false); h.cartClick(); assert.deepEqual(snapshot(h), before); assert.equal(h.cart().length, 0); assert.equal(h.flights.length, 0); error(h);
  h.setCartAllowed(true); h.cartClick(); assert.equal(h.cart().length, 1); assert.equal(h.cart()[0].seats[0].name, "Alice"); assert.equal(h.flights.length, 1); assert.equal(h.flights[0][2], true); assert.equal(h.render().some((n) => n.props?.role === "alert"), false);
  h.cartClick(); assert.equal(h.flights[1][2], false);
});
