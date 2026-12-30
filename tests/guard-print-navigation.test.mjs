import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import React, { act } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import ts from "typescript";

const source = readFileSync(new URL("../src/customer/studio/editor/Tray.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;

function setup() {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: window.navigator });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let now = 0, nextId = 0, props;
  const timers = new Map(), pushes = [], events = [], review = [];
  window.setTimeout = (fn, ms) => { const id = ++nextId; timers.set(id, { fn, at: now + ms }); return id; };
  window.clearTimeout = id => timers.delete(id);
  const exports = {};
  vm.runInNewContext(code, { exports, window, setTimeout: window.setTimeout, clearTimeout: window.clearTimeout, require(id) {
    if (id === "react") return React;
    if (id === "react/jsx-runtime") return jsxRuntime;
    if (id === "next/navigation") return { useRouter: () => ({ push: path => pushes.push(path) }) };
    if (id.endsWith("Tray.module.css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
    if (id === "../facts/FactsReview") return { openCount: () => 1 };
    if (id === "../facts/corrections") return { requiredBlockers: stub => stub.blocked ? [{ label: "date" }] : [], blockerMessage: blockers => blockers.length ? "Confirm date" : null };
    if (id === "../versions/versions") return { selectedSummary: stub => ({ hash: stub.currentVersionId, text: `reviewed ${stub.currentVersionId}` }) };
    if (id === "../stub/sizes") return { inspectStubSize: () => ({ spec: null }) };
    if (id === "./MaterialPicker") return { MaterialPicker: () => null, ctaVerb: () => "Print this stub", totalLabel: () => "$12" };
    if (id === "./SizePicker") return { SizePicker: () => null };
    if (id === "./TearStrip") return { TearStrip: () => null };
    if (id === "../download/DownloadStub") return { DownloadStub: () => null };
    if (id === "@/customer/pages/ui") return { LeavesMark: () => null };
    if (id === "@/customer/desk/Desk") return { PaperButton: Button, SandboxStrip: () => null, Stamp: Button, Tag: Button, Tags: ({ children }) => React.createElement("div", null, children) };
    if (id === "@/customer/flows/events") return { flow: (...args) => events.push(args) };
    return {};
  } });
  let stub = makeStub();
  props = { stub, onChange() {}, onTear() {}, onReviewFacts: () => review.push("review") };
  const root = createRoot(window.document.getElementById("root"));
  function render(next = props.stub) { props = { ...props, stub: next }; act(() => root.render(React.createElement(exports.Tray, props))); }
  function button(label = "Print this stub") { const found = [...window.document.querySelectorAll("button")].find(node => node.textContent.includes(label)); assert.ok(found, `button ${label} exists`); return found; }
  function advance(ms) { const end = now + ms; while (true) { const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0]; if (!entry || entry[1].at > end) break; now = entry[1].at; timers.delete(entry[0]); act(() => entry[1].fn()); } now = end; }
  function activateKeyboard(target = button()) { act(() => { target.focus(); target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); target.dispatchEvent(new window.KeyboardEvent("keyup", { key: "Enter", bubbles: true })); target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })); }); }
  render();
  return { window, render, button, advance, timers, pushes, events, review, activateKeyboard, unmount() { act(() => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document; delete globalThis.navigator; } };
}
function Button(props) {
  const { children, ...domProps } = props;
  delete domProps.block;
  return React.createElement("button", domProps, children);
}
function makeStub(id = "stub-a", version = "v1", blocked = false) { return { id, currentVersionId: version, versions: [{ id: "v1" }, ...(version === "v1" ? [] : [{ id: version }])], event: { title: "Opening night", facts: [{ id: "date", label: "Friday", kept: true }] }, personal: { titleFont: 0, titleColor: "ink", foilTitle: false, hiddenFields: [], friends: [] }, material: "paper", finish: "matte", torn: false, blocked }; }

// These cases render the real Tray hooks and send browser events through the mounted button.
test("stamp hands off once after its feedback delay", () => {
  const env = setup(); act(() => env.button().click());
  assert.equal(env.events.filter(([name, data]) => name === "cta_select" && data.cta === "print").length, 1);
  assert.equal(env.pushes.length, 0); env.advance(200); assert.deepEqual(env.pushes, ["/checkout/stub-a"]); env.unmount();
});

test("rapid pointer and keyboard activation cannot duplicate the handoff", () => {
  const env = setup(); act(() => { env.button().click(); env.button().click(); }); env.activateKeyboard(); env.advance(200);
  assert.equal(env.pushes.length, 1); assert.equal(env.events.filter(([name]) => name === "cta_select").length, 1);
  env.activateKeyboard(); env.advance(200);
  assert.equal(env.pushes.length, 1); assert.equal(env.events.filter(([name]) => name === "cta_select").length, 1); env.unmount();
});

test("unmount cancels pending checkout navigation", () => {
  const env = setup(); act(() => env.button().click()); env.unmount(); env.advance(200);
  assert.equal(env.pushes.length, 0); assert.equal(env.timers.size, 0);
});

test("switching the selected version or stub invalidates the pending handoff", () => {
  for (const replacement of [makeStub("stub-a", "v2"), makeStub("stub-b")]) {
    const env = setup(); act(() => env.button().click()); env.render(replacement); env.advance(200);
    assert.equal(env.pushes.length, 0); env.unmount();
  }
});

test("switching away and back still invalidates the reviewed snapshot", () => {
  const env = setup(); act(() => env.button().click()); env.render(makeStub("stub-a", "v2")); env.render(makeStub()); env.advance(200);
  assert.equal(env.pushes.length, 0); env.unmount();
});

test("checkout relevant material, finish, event, and personalization edits invalidate the handoff", () => {
  const changes = [
    stub => ({ ...stub, material: "linen" }),
    stub => ({ ...stub, finish: "foil" }),
    stub => ({ ...stub, event: { ...stub.event, facts: [{ ...stub.event.facts[0], label: "Saturday" }] } }),
    stub => ({ ...stub, personal: { ...stub.personal, titleColor: "blue" } }),
  ];
  for (const change of changes) {
    const env = setup(); act(() => env.button().click()); env.render(change(makeStub())); env.advance(200);
    assert.equal(env.pushes.length, 0); env.unmount();
  }
});

test("changes to a referenced own asset record invalidate the handoff", () => {
  const referencedStub = () => {
    const stub = makeStub();
    const asset = {
      id: "asset-a", version: 1, assetHash: "hash-a", name: "Artwork", mime: "image/png",
      width: 1200, height: 1200, bytes: 1000, hasTransparency: false, src: "data:image/png;base64,AA==",
      origin: "user_provided", usagePermission: { granted: true, ownerDeclaredRights: true, scope: "personal_stub", recordedAt: "now", generativeRefAllowed: false },
      lowPrintRes: false, status: "active", createdAt: "now",
    };
    stub.personal.assetOverlay = { assetId: asset.id, assetVersion: 1, assetHash: "hash-a", role: "overlay", xPct: 50, yPct: 50, scalePct: 100, crop: { mode: "contain", x: 0, y: 0, zoom: 1 } };
    stub.ownAssets = [asset];
    return stub;
  };
  const changes = [
    stub => ({ ...stub, ownAssets: [{ ...stub.ownAssets[0], status: "revoked" }] }),
    stub => ({ ...stub, ownAssets: [{ ...stub.ownAssets[0], status: "removed" }] }),
    stub => ({ ...stub, ownAssets: [] }),
    stub => ({ ...stub, ownAssets: [{ ...stub.ownAssets[0], usagePermission: { ...stub.ownAssets[0].usagePermission, granted: false } }] }),
  ];
  for (const change of changes) {
    const env = setup(); const stub = referencedStub();
    env.render(stub); act(() => env.button().click()); env.render(change(stub)); env.advance(200);
    assert.equal(env.pushes.length, 0); env.unmount();
  }
});

test("a newly missing required field cancels handoff and preserves Review facts", () => {
  const env = setup(); act(() => env.button().click()); env.render(makeStub("stub-a", "v1", true));
  assert.equal(env.button().disabled, true);
  act(() => env.button("Review facts").click()); assert.deepEqual(env.review, ["review"]);
  env.advance(200); assert.equal(env.pushes.length, 0); env.unmount();
});

test("clearing a blocker does not revive an old handoff, but a new activation succeeds", () => {
  const env = setup(); act(() => env.button().click()); env.render(makeStub("stub-a", "v1", true)); env.render(makeStub()); env.advance(200);
  assert.equal(env.pushes.length, 0); act(() => env.button().click()); env.advance(200);
  assert.deepEqual(env.pushes, ["/checkout/stub-a"]); env.unmount();
});
