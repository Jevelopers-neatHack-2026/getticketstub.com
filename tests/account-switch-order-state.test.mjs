import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as providerIds from "../src/customer/studio/research/providerIds.mjs";

// Run the actual account and project components with a small keyed hook renderer.
// Network ports and presentation components are synthetic; no authentication or storage is changed.
function harness() {
  let account = { id: "a", email: "a@example.test" }, current, index, pending = [], tree;
  const instances = new Map(), requests = [], events = [], syncs = [];
  const defer = (list, arg) => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); list.push({ arg, resolve, reject }); return promise; };
  const hooks = {
    useState(initial) { const i = index++, inst = current; if (!(i in inst.state)) inst.state[i] = typeof initial === "function" ? initial() : initial; return [inst.state[i], (v) => { inst.state[i] = typeof v === "function" ? v(inst.state[i]) : v; }]; },
    useEffect(fn, deps) { const i = index++, inst = current, prev = inst.effects[i]; if (!prev || deps.some((v, n) => v !== prev.deps[n])) pending.push(() => { prev?.cleanup?.(); inst.effects[i] = { deps, cleanup: fn() }; }); },
    useMemo(fn) { index++; return fn(); },
  };
  const jsx = (type, props, key) => ({ type, props: props || {}, key });
  const passthrough = ({ children }) => children;
  const desk = Object.fromEntries(["Field", "PaperButton", "PaperSheet", "Rule", "SourceMark", "Stamp", "Stamped", "TearLink", "MarkLegend"].map((name) => [name, name === "PaperSheet" ? (p) => p.open ? jsx("dialog", { children: p.children }) : null : (p) => jsx(name === "PaperButton" || name === "Stamp" || name === "TearLink" ? "button" : "span", p)]));
  const api = { orders: () => defer(requests, account.id), sync: () => defer(syncs, account.id), projectEvents: (id) => defer(events, id) };
  function load(path, extra = {}) {
    const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exports = {};
    const modules = { "react": hooks, "react/jsx-runtime": { jsx, jsxs: jsx }, "next/link": { default: passthrough }, "next/navigation": { useRouter: () => ({ push() {} }) }, "@/customer/desk/Desk": desk, "@/customer/account/api": { api, EMAIL_RE: /@/ }, "@/customer/feedback-messages/messages": { codeOf: () => "unknown", messageFor: () => ({ message: "error" }) }, "@/customer/feedback-messages/progress": { FeedbackNote: ({ onRetry }) => jsx("button", { onClick: onRetry, children: "Retry" }), ProgressNote: passthrough, useProgress: () => ({ state: {}, run() {}, reset() {} }) }, "@/customer/account/signin": { openSignIn() {} }, "@/customer/account/useAccount": { useAccount: () => ({ status: "in", account, signOut() {} }), refreshAccount() {} }, "@/customer/pages/ui": { PageShell: passthrough, PaperLink: passthrough }, "@/customer/pages/useMounted": { useMounted: () => true }, "@/customer/flows/events": { flow() {}, errorCode() {} }, "@/customer/nav/useStaff": { useStaff: () => false }, "@/customer/studio/store": { loadWall: () => [] }, "./account.module.css": { default: {} }, ...extra };
    const crypto = { subtle: { digest: async (_algorithm, bytes) => createHash("sha256").update(bytes).digest() } };
    vm.runInNewContext(source, { exports, require: (id) => { if (!(id in modules)) throw Error(id); return modules[id]; }, URLSearchParams, crypto, TextEncoder });
    return exports;
  }
  const taxonomy = load("../src/customer/events/taxonomy.ts", { "../studio/research/providerIds.mjs": providerIds });
  const validator = load("../src/app/account/project-history-reply.ts", { "@/customer/events/taxonomy": taxonomy });
  const history = load("../src/app/account/ProjectHistory.tsx", { "./project-history-reply": validator });
  const app = load("../src/app/account/AccountClient.tsx", { "./ProjectHistory": history, "./OrderHistory": { OrderHistory: ({ orders }) => jsx("div", { children: orders.map((o) => o.lines[0].title) }) } }).default;
  function render() {
    const seen = new Set();
    function visit(node, path) {
      if (node == null || typeof node === "boolean") return null;
      if (Array.isArray(node)) return node.map((child, i) => visit(child, `${path}.${i}`));
      if (typeof node !== "object") return node;
      if (typeof node.type === "function") {
        const key = `${path}:${node.type.name}:${node.key ?? ""}`; seen.add(key);
        if (!instances.has(key)) instances.set(key, { state: [], effects: [] });
        current = instances.get(key); index = 0;
        return visit(node.type(node.props), `${key}.child`);
      }
      return { ...node, children: visit(node.props.children, `${path}.children`) };
    }
    tree = visit(jsx(app, {}), "root");
    for (const [key, inst] of instances) if (!seen.has(key)) { inst.effects.forEach((effect) => effect?.cleanup?.()); instances.delete(key); }
    const effects = pending; pending = []; effects.forEach((fn) => fn());
    return tree;
  }
  const walk = (node, pred, found = []) => { if (Array.isArray(node)) node.forEach((n) => walk(n, pred, found)); else if (node && typeof node === "object") { if (pred(node)) found.push(node); walk(node.children, pred, found); } return found; };
  const text = () => { const get = (n) => Array.isArray(n) ? n.map(get).join(" ") : n && typeof n === "object" ? get(n.children) : n ?? ""; return get(tree); };
  const click = (label) => { const button = walk(tree, (n) => n.type === "button" && JSON.stringify(n.children).includes(label))[0]; assert.ok(button, label); button.props.onClick(); render(); };
  return { requests, syncs, events, render, text, click, switchTo: (id) => { account = { id, email: `${id}@example.test` }; render(); }, same: () => { account = { ...account }; render(); }, settle: async () => { await new Promise((r) => setImmediate(r)); render(); } };
}
const order = (title, id) => ({ lines: [{ title }], stubIds: [id] });
const schema = "ticketstub.event/1";
const reply = (id, projectId = "alpha") => {
  const ref = createHash("sha256").update(`${schema}:${projectId}`).digest("hex").slice(0, 16);
  return { schema, project: { kind: "stub", ref }, events: [{ schema, projectRef: ref, type: "art_ready", at: 1700000000000, fields: {}, requestId: id, mode: "sandbox", actor: "account" }] };
};

test("switching loaded accounts clears orders, project history and action sheets; retry and same-account refresh work", async () => {
  const h = harness(); h.render();
  h.requests[0].resolve([order("Alpha title", "alpha")]); h.syncs[0].resolve({ stubs: [] }); await h.settle();
  h.events[0].resolve(reply("alpha-ref")); await h.settle();
  assert.match(h.text(), /Alpha title/); assert.match(h.text(), /alpha-ref/);
  h.click("Change email"); assert.match(h.text(), /new address/);
  h.same(); assert.match(h.text(), /Alpha title/); assert.equal(h.requests.length, 1);
  h.click("Refresh"); assert.equal(h.syncs.length, 2); assert.equal(h.events.length, 2);
  h.events[1].resolve(reply("fresh-ref")); h.syncs[1].resolve({ stubs: [] }); await h.settle(); assert.match(h.text(), /fresh-ref/);
  h.switchTo("b"); assert.doesNotMatch(h.text(), /Alpha title|alpha-ref|fresh-ref|new address/); assert.match(h.text(), /Loading your orders/); assert.equal(h.requests.length, 2);
  h.requests[1].reject(Error("offline")); await h.settle(); assert.match(h.text(), /Retry/);
  h.click("Retry"); assert.equal(h.requests.length, 3); h.requests[2].resolve([order("Beta title", "beta")]); await h.settle(); assert.match(h.text(), /Beta title/);
});

test("a late old account order or history response cannot appear after switching", async () => {
  const h = harness(); h.render(); h.syncs[0].resolve({ stubs: [{ id: "alpha", event: { title: "Alpha project" } }] }); await h.settle();
  assert.equal(h.events.length, 1); h.switchTo("b"); assert.doesNotMatch(h.text(), /Alpha project/); assert.equal(h.requests.length, 2);
  h.requests[0].resolve([order("Old order", "alpha")]); h.events[0].resolve(reply("old-ref-1")); await h.settle();
  assert.doesNotMatch(h.text(), /Old order|old-ref|Alpha project/); assert.match(h.text(), /Loading your orders/);
  h.requests[1].resolve([order("New order", "beta")]); h.syncs[1].resolve({ stubs: [] }); await h.settle(); assert.match(h.text(), /New order/);
});

test("an open delete sheet is discarded on account switch", () => {
  const h = harness(); h.render(); h.click("Delete my account");
  assert.match(h.text(), /This removes your wall/);
  h.switchTo("b"); assert.doesNotMatch(h.text(), /This removes your wall/);
});

test("project history distinguishes failed downloads from successful deliveries", async () => {
  const h = harness();
  h.render();
  h.requests[0].resolve([order("Alpha title", "alpha")]);
  h.syncs[0].resolve({ stubs: [] });
  await h.settle();

  const history = reply("alpha-ref");
  history.events = ["failed", "download", "share", "tab"].map((method) => ({
    ...history.events[0], type: "artifact_downloaded", requestId: `request-${method}`, fields: { method },
  }));
  h.events[0].resolve(history);
  await h.settle();

  assert.deepEqual(h.text().match(/Stub download failed|Stub downloaded/g), [
    "Stub download failed", "Stub downloaded", "Stub downloaded", "Stub downloaded",
  ]);
});
