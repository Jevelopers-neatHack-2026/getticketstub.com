import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const moduleStub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".module.css")) return moduleStub("export default {};");
    if (specifier === "@/customer/account/api") return moduleStub("export class ApiError extends Error { constructor(code) { super(code); this.code = code; } } export const api = { resolveWalletHandoff: (...args) => globalThis.phoneTest.resolve(...args) };");
    if (specifier === "@/customer/desk/Desk") return moduleStub("export function PunchTabs() {} export function SourceMark() {} export function Stamp() {} export function Stamped() {}");
    if (specifier === "@/customer/feedback-messages/messages") return moduleStub("export const messageFor = code => ({message: code === 'expired' ? 'Ask for a new link.' : 'The link may have been stopped or have a typo.'});");
    if (specifier === "@/customer/flows/events") return moduleStub("export const flow = (...args) => globalThis.phoneTest.events.push(args);");
    if (specifier === "@/customer/pages/share") return moduleStub("export const formatDate = date => date;");
    if (specifier === "@/customer/pages/ui") return moduleStub("export function EmptyState() {} export function PageShell(props) { globalThis.phoneTest.capture(props); return null; } export function StampLink() {} export const ui = {};");
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("file:") && /\.tsx?$/.test(new URL(url).pathname)) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText,
    };
    return next(url, context);
  },
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: HandoffClient } = await import("../src/app/wallet/h/[token]/HandoffClient.tsx");
const { ApiError } = await import("@/customer/account/api");
const { act, createElement } = React;
const roots = [];
afterEach(async () => { for (const root of roots.splice(0)) await act(() => root.unmount()); });
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function reply(title, provider, apple = "simulated", google = "live") {
  return { provider, stub: { event: { title } }, capabilities: { apple: { capability: apple }, google: { capability: google } } };
}
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (!tree || typeof tree !== "object") return "";
  return React.Children.toArray(tree.props?.children).map(text).join(" ");
}
function mount() {
  const requests = [], renders = [], events = [];
  const out = {};
  globalThis.phoneTest = { events, capture(props) { out.tree = { props }; renders.push(out.tree); }, resolve(token) { const d = deferred(); requests.push({ token, ...d }); return d.promise; } };
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container); roots.push(root);
  const find = (name) => nodes(out.tree).find((n) => n.type?.name === name);
  return { requests, renders, events, out, find, render: (token) => act(() => root.render(createElement(HandoffClient, { token }))), select: (provider) => act(() => find("PunchTabs").props.onChange(provider)), action: () => act(() => find("Stamp").props.onClick()) };
}
const settle = (fn) => act(async () => { fn(); await Promise.resolve(); });

test("provider changes clear action feedback and use the selected capability", async () => {
  const m = mount(); await m.render("one"); await settle(() => m.requests[0].resolve(reply("First", "apple")));
  assert.match(text(m.out.tree), /Commemorative keepsake — not valid for admission/);
  await m.action(); assert.match(text(m.out.tree), /No pass was issued/);
  await m.select("google"); assert.doesNotMatch(text(m.out.tree), /No pass was issued|Sign in on this phone/);
  assert.match(text(m.find("Stamp")), /Open Google Wallet/);
  await m.action(); assert.match(text(m.out.tree), /Sign in on this phone/);
  await m.select("apple"); assert.doesNotMatch(text(m.out.tree), /Sign in on this phone/);
  await m.action(); assert.match(text(m.out.tree), /No pass was issued/);
});

test("new tokens immediately hide old content and ignore late replies", async () => {
  const m = mount(); await m.render("one"); await settle(() => m.requests[0].resolve(reply("Old event", "google"))); await m.action();
  const previous = m.renders.length; await m.render("two");
  for (const tree of m.renders.slice(previous)) { assert.doesNotMatch(text(tree), /Old event|Sign in on this phone/); assert.match(text(tree), /loading/i); }
  await m.render("three"); await settle(() => m.requests[1].resolve(reply("Late event", "google")));
  assert.doesNotMatch(text(m.out.tree), /Late event/);
  await settle(() => m.requests[2].resolve(reply("New event", "apple")));
  assert.match(text(m.out.tree), /New event/); assert.equal(m.find("PunchTabs").props.value, "apple");
  await m.render("four"); await m.render("five");
  await settle(() => m.requests[3].reject(new ApiError("expired")));
  assert.match(text(m.out.tree), /loading/i);
  await settle(() => m.requests[4].resolve(reply("Final event", "google")));
  assert.match(text(m.out.tree), /Final event/); assert.equal(m.find("PunchTabs").props.value, "google");
});

test("any handoff defaults to Apple after Google, and failures show distinct guidance", async () => {
  const m = mount(); await m.render("google"); await settle(() => m.requests[0].resolve(reply("Google event", "google")));
  await m.render("any"); await settle(() => m.requests[1].resolve(reply("Any event", "any")));
  assert.equal(m.find("PunchTabs").props.value, "apple");
  await m.render("expired"); await settle(() => m.requests[2].reject(new ApiError("expired")));
  assert.match(m.find("EmptyState").props.title, /expired/); assert.match(m.find("EmptyState").props.body, /new link/);
  await m.render("missing"); await settle(() => m.requests[3].reject(new ApiError("not_found")));
  assert.match(m.find("EmptyState").props.title, /couldn't open/); assert.match(m.find("EmptyState").props.body, /stopped|typo/);
});
