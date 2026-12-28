import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as attempts from "../src/app/gift/[id]/gift-attempt.ts";
import * as capabilities from "../src/customer/pages/capabilities.ts";

const source = readFileSync(new URL("../src/app/gift/[id]/GiftClient.tsx", import.meta.url), "utf8");
const client = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Render the real form with a small hook host, keeping the production gate and gift preparation.
async function submit(mode, finish, delivery) {
  const calls = [], cells = [];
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
    "@/customer/account/share": { sharePath: async () => { calls.push("share"); return "/s/abc"; } },
    "@/customer/account/api": { api: { createGift: async (_id, _to, note) => {
      calls.push("gift:" + note);
      return { giftToken: "token", sharePath: "/g/token?gift=1" };
    } } },
    "@/customer/account/orders": { reportOrder: noop },
    "@/customer/pages/commerce": {
      materialPrice: () => 100,
      addOrderStored: () => { calls.push("print"); return { stored: true }; },
      updateSeat: () => { calls.push("seat"); return true; },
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
  return { calls, error: render().Field?.hint };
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
