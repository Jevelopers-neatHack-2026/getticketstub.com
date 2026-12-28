import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as attempts from "../src/app/gift/[id]/gift-attempt.ts";
import * as capabilities from "../src/customer/pages/capabilities.ts";

import "./analytics-hooks.mjs";
const commerce = await import("../src/customer/pages/commerce.ts");
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else delete globalThis.localStorage;
});

const source = readFileSync(new URL("../src/app/gift/[id]/GiftClient.tsx", import.meta.url), "utf8");
const client = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Render the real form with a small hook host, keeping the production gate and gift preparation.
async function submit(mode, finish, delivery, { beforeMount, duringShare, refuse = false } = {}) {
  const calls = [], cells = [];
  const line = { id: "item", stubId: "stub", seats: [{ name: "Guest", claimed: false }] };
  beforeMount?.(line);
  let cart = JSON.stringify([line]);
  globalThis.localStorage = {
    getItem: () => cart,
    setItem: (_, value) => {
      calls.push("seat");
      if (refuse) throw Error("storage refused");
      cart = value;
    },
  };
  let index, pending;
  const noop = () => {};
  const jsx = (type, props) => ({ type, props });
  const primitives = new Proxy({}, { get: (_, key) => key === "ui" ? {} : key });
  const modules = {
    react: {
      useState(initial) {
        const i = index++;
        if (!(i in cells)) cells[i] = initial;
        return [cells[i], value => { cells[i] = value; }];
      },
      useRef(value) { return cells[index++] ??= { current: value }; },
      useEffect: noop, useId: () => "note",
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "./gift-attempt": attempts,
    "@/customer/pages/capabilities": { ...capabilities, runtimeMode: () => mode },
    "@/customer/pages/useMounted": { useMounted: () => true, randomId: () => "copy" },
    "@/customer/studio/store": { getStub: id => ({ id, finish, event: { title: "Show" } }) },
    "@/customer/studio/types": { formatMoney: String },
    "@/customer/studio/feedback": { haptic: noop },
    "@/customer/flows/events": { flow: noop },
    "@/customer/feedback-messages/progress": { useProgress: () => ({ reset: noop, run: fn => (pending = fn()) }) },
    "@/customer/account/share": { sharePath: async () => { calls.push("share"); duringShare?.(line); cart = JSON.stringify([line]); return "/s/abc"; } },
    "@/customer/account/api": { api: { createGift: async (_id, _to, note) => {
      calls.push("gift:" + note);
      return { giftToken: "token", sharePath: "/g/token?gift=1" };
    } } },
    "@/customer/account/orders": { reportOrder: noop },
    "@/customer/pages/commerce": {
      ...commerce,
      materialPrice: () => 100,
      addOrderStored: () => { calls.push("print"); return { stored: true }; },
    },
  };
  const exports = {};
  vm.runInNewContext(client, { exports, require: name => modules[name] ?? primitives });
  function render() {
    index = 0;
    const fields = {};
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      fields[node.type] = node.props;
      if (node.props.role === "alert") fields.alert = node.props.children;
      if (node.props.children === "Try saving again") fields.retry = node.props.onClick;
      visit(node.props.children);
    }
    visit(exports.default({ id: "stub", forName: "A", cartItem: "item", seatIndex: 0 }));
    return fields;
  }
  render(); // Mount and load the stub.
  const form = render();
  form.PunchTabs.onChange(delivery);
  form.textarea.onChange({ target: { value: "hello" } });
  render().form.onSubmit({ preventDefault: noop });
  await pending;
  // Let the VM finish the async submit handler after progress.run resolves.
  await new Promise(setImmediate);
  return {
    calls, error: render().Field?.hint, render,
    async retryAfter(change) {
      change(line);
      cart = JSON.stringify([line]);
      refuse = false;
      render().retry();
      await pending;
      await new Promise(setImmediate);
    },
  };
}

for (const [mode, finish] of [["demo", "holo"], ["live", "foil"], ["live", "holo"]]) {
  test(`${mode} ${finish} print is blocked before sharing a gift or note`, async () => {
    const { calls, error } = await submit(mode, finish, "print");
    assert.deepEqual(calls, []);
    assert.match(error, /Printed gifts aren't orderable/);
  });
}

test("demo foil can prepare a print and save the seat", async () => {
  assert.deepEqual((await submit("demo", "foil", "print")).calls, ["share", "gift:hello", "print", "seat"]);
});

test("Holo can still be sent by link", async () => {
  assert.deepEqual((await submit("demo", "holo", "link")).calls, ["share", "gift:hello", "seat"]);
});

function drop(line) {
  line.seats[0].decision = "drop";
}

function assertConflict(form) {
  const fields = form.render();
  assert.match(fields.alert, /cart seat changed/);
  assert.equal(fields.CopyField.path, "/g/token?gift=1");
  assert.equal(fields.retry, undefined);
}

test("a drop during preparation stays unbillable and the prepared link remains available", async () => {
  const form = await submit("demo", "foil", "link", { duringShare: drop });
  assert.deepEqual(form.calls, ["share", "gift:hello"]);
  assert.equal(commerce.billableSeats(commerce.loadCart()[0]), 0);
  assertConflict(form);
});

test("a drop before storage retry cannot be reversed by the gift", async () => {
  const form = await submit("demo", "foil", "print", { refuse: true });
  await form.retryAfter(drop);
  assert.deepEqual(form.calls, ["share", "gift:hello", "print", "seat"]);
  assert.equal(commerce.billableSeats(commerce.loadCart()[0]), 0);
  assertConflict(form);
});

test("retry compares the original line even when the replacement seat is open", async () => {
  const form = await submit("demo", "foil", "link", { refuse: true });
  await form.retryAfter(line => { line.seats[0].name = "Replacement"; });
  assert.deepEqual(form.calls, ["share", "gift:hello", "seat"]);
  assertConflict(form);
});

test("an already claimed seat or a different stub cannot be gifted through a stale cart URL", async () => {
  for (const beforeMount of [
    line => { line.seats[0].claimed = true; },
    line => { line.stubId = "other"; },
    drop,
  ]) {
    const form = await submit("demo", "foil", "link", { beforeMount });
    assert.deepEqual(form.calls, ["share", "gift:hello"]);
    assertConflict(form);
  }
});

test("replacing the cart line with identical seats still conflicts", async () => {
  const form = await submit("demo", "foil", "link", {
    duringShare: line => { line.addedAt = "2026-10-25T00:00:00.000Z"; },
  });
  assert.deepEqual(form.calls, ["share", "gift:hello"]);
  assertConflict(form);
});
