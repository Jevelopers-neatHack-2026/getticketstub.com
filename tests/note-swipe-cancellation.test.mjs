import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Exercise the actual NoteCard handlers with a small hook/element harness. Pointer capture
// and event delivery are simulated; native browser capture behavior needs separate coverage.
const text = readFileSync(new URL("../src/customer/studio/agent/AgentNotes.tsx", import.meta.url), "utf8");
const source = ts.createSourceFile("AgentNotes.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const card = source.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "NoteCard");
assert.ok(card);
const code = ts.transpileModule(`${card.getText(source)}\nthis.NoteCard = NoteCard;`, {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;

function setup({ captureFails = false, captureIgnored = false } = {}) {
  const slots = [];
  let cursor = 0;
  const dismissed = [];
  const asked = [];
  const answers = [];
  const listeners = new Map();
  const node = { style: { transform: "", opacity: "" }, dataset: {}, setPointerCapture() { if (captureFails) throw new Error("capture failed"); }, hasPointerCapture() { return !captureIgnored; } };
  const context = {
    React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }), Fragment: "fragment" },
    window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
    useEffect: (fn) => { if (!listeners.size) fn(); },
    useRef: (initial) => slots[cursor++] ??= { current: initial },
    useState: (initial) => { const i = cursor++; slots[i] ??= initial; return [slots[i], (v) => { slots[i] = v; }]; },
    styles: {}, Tags: "Tags", Tag: "Tag", CloseIcon: "CloseIcon",
  };
  vm.runInNewContext(code, context);
  const props = { note: { body: "Note", answers: [{ label: "Yes", run: () => answers.push("yes") }] }, index: 1, total: 1, swipe: true, leaving: 0, busy: false, withReply: true, onDismiss: (d) => dismissed.push(d), onAsk: (v) => asked.push(v) };
  const render = () => { cursor = 0; const tree = context.NoteCard(props); tree.props.ref.current = node; return tree; };
  let tree = render();
  const target = node;
  node.closest = () => null;
  const event = (id, x, extra = {}) => ({ pointerId: id, clientX: x, clientY: 0, button: 0, target, currentTarget: node, ...extra });
  const send = (name, id, x, extra) => tree.props[name]?.(event(id, x, extra));
  const all = (el) => [el, ...el.children.filter((v) => v && typeof v === "object").flatMap(all)];
  return { node, dismissed, asked, answers, send, outside: (name, id) => listeners.get(name)?.({ pointerId: id }), render: () => tree = render(), find: (predicate) => all(tree).find(predicate) };
}

function restored(h) {
  assert.equal(h.node.style.transform, "");
  assert.equal(h.node.style.opacity, "");
  assert.equal(h.node.dataset.dragging, undefined);
}

test("a far drag cancelled by its pointer restores the card and leaves controls usable", () => {
  const h = setup();
  h.send("onPointerDown", 1, 0); h.send("onPointerMove", 1, 120);
  assert.equal(h.node.dataset.dragging, "true");
  h.send("onPointerCancel", 1, 120); restored(h);
  h.send("onPointerUp", 1, 120); assert.deepEqual(h.dismissed, []);
  const input = h.find((e) => e.type === "input");
  input.props.onChange({ target: { value: "  change this  " } }); h.render();
  h.find((e) => e.type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(h.asked, ["change this"]);
  h.find((e) => e.type === "Tag").props.onClick(); assert.deepEqual(h.answers, ["yes"]);
  h.find((e) => e.props["aria-label"] === "Dismiss this note").props.onClick();
  assert.deepEqual(h.dismissed, [-1]);
});

test("other pointers cannot replace, move, release or cancel the initiating pointer", () => {
  const h = setup();
  h.send("onPointerDown", 1, 0); h.send("onPointerMove", 1, 100);
  const transform = h.node.style.transform;
  h.send("onPointerDown", 2, 20); h.send("onPointerMove", 2, 200);
  h.send("onPointerCancel", 2, 200); h.send("onLostPointerCapture", 2, 200); h.send("onPointerUp", 2, 200);
  assert.equal(h.node.style.transform, transform); assert.equal(h.node.dataset.dragging, "true");
  assert.deepEqual(h.dismissed, []);
  h.send("onPointerUp", 1, 100); assert.deepEqual(h.dismissed, [1]);
});

test("lost capture and failed capture restore the card and never dismiss", () => {
  const h = setup();
  h.send("onPointerDown", 1, 0); h.send("onPointerMove", 1, -120); h.send("onLostPointerCapture", 1, -120);
  restored(h); h.send("onPointerUp", 1, -120); assert.deepEqual(h.dismissed, []);
  const failed = setup({ captureFails: true });
  failed.send("onPointerDown", 1, 0); failed.send("onPointerMove", 1, 120);
  restored(failed); failed.send("onPointerUp", 1, 120); assert.deepEqual(failed.dismissed, []);
  const ignored = setup({ captureIgnored: true });
  ignored.send("onPointerDown", 1, 0); ignored.send("onPointerMove", 1, 120);
  restored(ignored); ignored.send("onPointerUp", 1, 120); assert.deepEqual(ignored.dismissed, []);
});

test("short and vertical drags do not dismiss; completed swipes dismiss in either direction", () => {
  const h = setup();
  h.send("onPointerDown", 1, 0); h.send("onPointerMove", 1, 60); h.send("onPointerUp", 1, 60);
  restored(h); assert.deepEqual(h.dismissed, []);
  h.send("onPointerDown", 1, 0); h.send("onPointerMove", 1, 80, { clientY: 100 }); h.send("onPointerUp", 1, 80, { clientY: 100 });
  assert.deepEqual(h.dismissed, []);
  for (const dx of [100, -100]) {
    const swipe = setup(); swipe.send("onPointerDown", 1, 0); swipe.send("onPointerMove", 1, dx); swipe.send("onPointerUp", 1, dx);
    assert.deepEqual(swipe.dismissed, [Math.sign(dx)]);
  }
});


test("child capture transfer does not cancel the article swipe", () => {
  const h = setup();
  const paragraph = {};
  h.send("onPointerDown", 1, 0, { target: { closest: () => null } });
  h.send("onPointerMove", 1, 100);
  h.send("onLostPointerCapture", 1, 100, { target: paragraph });
  assert.equal(h.node.dataset.dragging, "true");
  h.send("onPointerUp", 1, 100);
  assert.deepEqual(h.dismissed, [1]);
});

test("outside release or cancellation clears an uncaptured drag for a new pointer", () => {
  for (const eventName of ["pointerup", "pointercancel"]) {
    for (const nextId of [1, 2]) {
      const h = setup();
      h.send("onPointerDown", 1, 0);
      h.send("onPointerMove", 1, 2, { clientY: 100 });
      h.outside(eventName, 2);
      h.send("onPointerDown", nextId, 200);
      h.send("onPointerMove", 1, 3, { clientY: 110 });
      h.outside(eventName, 1);
      h.send("onPointerDown", nextId, 200);
      h.send("onPointerMove", nextId, 100);
      h.send("onPointerUp", nextId, 100);
      assert.deepEqual(h.dismissed, [-1]);
    }
  }
});
