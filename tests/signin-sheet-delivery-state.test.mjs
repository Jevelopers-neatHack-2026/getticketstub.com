import assert from "node:assert/strict";
import { test, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Render the real sheet, store and progress hooks with host elements captured instead of a browser DOM.
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const rootURL = new URL("../src/", import.meta.url);
registerHooks({
  resolve(spec, context, next) {
    if (spec === "react/jsx-runtime" && (context.parentURL?.endsWith("SignInSheet.tsx") || context.parentURL?.endsWith("progress.tsx"))) return stub(`export const Fragment = globalThis.capture('Fragment'); export function jsx(type, props, key) { return globalThis.jsxRuntime.jsx(typeof type === 'string' ? globalThis.capture(type) : type, props, key); } export function jsxs(type, props, key) { return globalThis.jsxRuntime.jsxs(typeof type === 'string' ? globalThis.capture(type) : type, props, key); }`);
    if (spec.endsWith(".module.css")) return stub("export default new Proxy({}, {get: (_, k) => k});");
    if (spec === "next/link") return stub("export default globalThis.capture('Link');");
    if (spec === "@/customer/desk/Desk") return stub("export const Field=globalThis.capture('Field'), MarkLegend=globalThis.capture('MarkLegend'), PaperSheet=globalThis.capture('PaperSheet'), Rule=globalThis.capture('Rule'), SourceMark=globalThis.capture('SourceMark'), Stamp=globalThis.capture('Stamp'), TearLink=globalThis.capture('TearLink'), PaperButton=globalThis.capture('PaperButton');");
    if (spec === "@/customer/pages/ui") return stub("export const LeavesMark=()=>null;");
    if (spec === "@/customer/a11y/announce") return stub("export const useAnnounce=message=>{ if (message) globalThis.announcements.push(message); };");
    if (spec === "@/customer/studio/feedback") return stub("export const play=()=>{};");
    if (spec === "@/customer/analytics/track") return stub("export const track=(...args)=>globalThis.flowCalls.push(args);");
    if (spec === "@/customer/flows/events" || spec === "@/customer/feedback-messages/messages") return { url: new URL(spec.slice(2) + ".ts", rootURL).href, shortCircuit: true };
    if (spec === "./saving") return stub("export const useSavingOff=()=>false; export const SAVING_OFF_LINE='Saving off', SAVING_OFF_CODE='saving_off', markSavingOff=()=>{};");
    if (spec === "./api" || spec === "./messages" || spec === "./approval-reply") return { url: new URL(spec + ".ts", context.parentURL).href, shortCircuit: true };
    if (spec === "../studio/approval/printed") return { url: new URL(spec + ".ts", context.parentURL).href, shortCircuit: true };
    if (spec.startsWith("@/")) {
      const tsUrl = new URL(spec.slice(2) + ".ts", rootURL);
      return { url: existsSync(fileURLToPath(tsUrl)) ? tsUrl.href : new URL(spec.slice(2) + ".tsx", rootURL).href, shortCircuit: true };
    }
    if (spec === "./organizerSignIn") return stub("export const preparePublishLink = request => request;");
    if (spec === "./useAccount") return stub("export const pendingAccountRefresh = () => null, refreshAccount = async () => true, getAccountState = () => ({ status: 'out' });");
    if (spec === "./signin") return { url: new URL("../src/customer/account/signin.ts", import.meta.url).href, shortCircuit: true };
    return next(spec, context);
  },
  load(url, context, next) {
    if (url.startsWith("file:") && /\.tsx?$/.test(url)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});

globalThis.fetch = async () => Response.json(await globalThis.link());
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { location: new URL("https://studio.example.test/wall"), event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
globalThis.flowCalls = [];
let captures = [];
const components = new Map();
globalThis.capture = (name) => {
  if (!components.has(name)) components.set(name, (props) => { captures.push({ name, props }); return React.Children.toArray(props.children).filter(React.isValidElement); });
  return components.get(name);
};
const React = await import("react");
const { act, createElement: h } = React;
globalThis.jsxRuntime = await import("react/jsx-runtime");
const { createRoot } = await import("react-dom/client");
const { SignInSheet } = await import("../src/customer/account/SignInSheet.tsx");
const store = await import("../src/customer/account/signin.ts");
const approvalReply = await import("../src/customer/account/approval-reply.ts");
const printed = await import("../src/customer/studio/approval/printed.ts");
const all = (name) => captures.filter((x) => x.name === name);
const last = (name) => all(name).at(-1)?.props;
const textOf = (x) => x == null || typeof x === "boolean" ? "" : typeof x === "string" || typeof x === "number" ? String(x) : Array.isArray(x) ? x.map(textOf).join("") : textOf(x.props?.children);
const button = (label) => captures.findLast((x) => ["TearLink", "Stamp"].includes(x.name) && textOf(x.props.children) === label)?.props;
const roots = [];
async function mount(req = { reason: "save" }) {
  captures = [];
  globalThis.flowCalls = [];
  globalThis.announcements = [];
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container); roots.push(root);
  function App() { return h(SignInSheet, { request: store.useSignInRequest() }); }
  await act(() => { store.openSignIn(req); root.render(h(App)); });
}
async function change(fn) { captures = []; await act(fn); }
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
async function submit() {
  await change(() => lastSavedField.onChange({ target: { value: "person@example.test" } }));
  const form = last("form");
  await change(() => form.onSubmit({ preventDefault() {} }));
}
let lastSavedField;
async function start(req) { await mount(req); lastSavedField = last("Field"); const d = deferred(); globalThis.link = () => d.promise; await submit(); return d; }
afterEach(async () => { await act(() => { for (const root of roots.splice(0)) root.unmount(); store.closeSignIn(); }); });

test("the harness resolves the real account API and correction metadata", async () => {
  const api = await import("../src/customer/account/api.ts");
  const metadata = await import("@/customer/studio/facts/correction-metadata");
  assert.equal(typeof api.ApiError, "function");
  assert.deepEqual(metadata.readCorrectionIds(["correction-1"]), ["correction-1"]);
});

test("the harness retains the organizer and account stubs alongside real TypeScript imports", async () => {
  const organizer = await import("./organizerSignIn");
  const account = await import("./useAccount");
  const request = { reason: "save" };
  assert.equal(organizer.preparePublishLink(request), request);
  assert.equal(account.pendingAccountRefresh(), null);
  assert.equal(await account.refreshAccount(), true);
  assert.equal(account.getAccountState().status, "out");
});

test("the harness loads the real approval reply and its summary parser", () => {
  assert.equal(approvalReply.readApprovalHistory({}, "stub"), null);
  assert.deepEqual(printed.parseSummary('{"printed":[]}'), { printed: [] });
});

test("acknowledged mail shows inbox instructions and permits editing", async () => {
  const d = await start(); await change(async () => { d.resolve({ ok: true }); await d.promise; });
  assert.equal(last("PaperSheet").title, "Check your email");
  assert.match(textOf(all("p").findLast((x) => x.props["data-announce"])?.props.children), /We sent a link/);
  assert.equal(all("a").length, 0);
  const edit = button("Use a different email"); await change(() => edit.onClick());
  assert.equal(last("Field").value, "person@example.test");
});

test("sandbox announces no email and offers the returned link and guest continuation", async () => {
  let guests = 0; const d = await start({ reason: "checkout", onGuest: () => guests++ });
  await change(async () => { d.resolve({ ok: true, sandbox: true, devLink: "/signin/confirm?token=test" }); await d.promise; });
  assert.match(last("PaperSheet").title, /link/i);
  const announcement = textOf(all("p").findLast((x) => x.props["data-announce"])?.props.children);
  assert.match(announcement, /nothing was emailed/i); assert.doesNotMatch(announcement, /We sent/i);
  assert.equal(last("a").href, "/signin/confirm?token=test");
  const guest = button("Continue as guest"); await change(() => guest.onClick()); assert.equal(guests, 1);
});

const deliveryMessage = "We couldn't confirm delivery or give you a usable sign-in link. Try again.";
function assertDeliveryFailure() {
  assert.ok(all("p").some(({ props }) => props.children === deliveryMessage));
  assert.equal(globalThis.announcements.at(-1), deliveryMessage);
}

test("malformed responses remain recoverable", async () => {
  const d = await start(); await change(async () => { d.resolve({}); await d.promise; });
  assertDeliveryFailure();
  assert.deepEqual(globalThis.flowCalls.filter(([name]) => name === "sign_in_link"), [["sign_in_link", { reason: "save", result: "error", error_code: "signin_link_unconfirmed" }]]);
  assert.ok(last("form")); assert.ok(last("Field"));
  assert.ok(all("div").some((x) => x.props["data-failure"] !== undefined));
  const retry = button("Try again"); const next = deferred(); globalThis.link = () => next.promise;
  await change(() => retry.onClick());
  await change(async () => { next.resolve({ ok: true }); await next.promise; });
  assert.equal(last("PaperSheet").title, "Check your email");
});

test("a successful response with a null body also leaves delivery unconfirmed", async () => {
  const d = await start();
  await change(async () => { d.resolve(null); await d.promise; });
  assertDeliveryFailure();
  assert.ok(button("Try again"));
});

for (const [reason, devLink] of [
  ["missing link", undefined],
  ["missing token", "/signin/confirm"],
  ["empty first token", "/signin/confirm?token=&token=test"],
  ["blank token", "/signin/confirm?token=%20"],
  ["oversized token", "/signin/confirm?token=" + "a".repeat(201)],
  ["wrong page", "/wall?token=test"],
  ["different origin", "https://other.example.test/signin/confirm?token=test"],
  ["invalid URL", "https://["],
]) {
  test(`sandbox link with ${reason} allows retry`, async () => {
    const d = await start();
    await change(async () => { d.resolve({ ok: true, sandbox: true, devLink }); await d.promise; });
    assertDeliveryFailure();
    assert.equal(all("a").length, 0);
    assert.equal(last("Field").value, "person@example.test");
    const retry = button("Try again");
    assert.ok(retry);

    const valid = window.location.origin + "/signin/confirm?token=" + "%61".repeat(200);
    globalThis.link = async () => ({ ok: true, sandbox: true, devLink: valid });
    await change(() => retry.onClick());
    assert.equal(last("PaperSheet").title, "Open your link");
    assert.equal(last("a").href, valid);
  });
}

test("a delayed response cannot update a replacement with identical routing", async () => {
  const d = await start({ reason: "save", returnTo: "/wall" });
  await change(() => store.openSignIn({ reason: "save", returnTo: "/wall", title: "Replacement" }));
  await act(async () => { d.resolve({ ok: true }); await d.promise; });
  assert.equal(last("PaperSheet")?.title, "Replacement");
  assert.equal(last("Field")?.value, "");
});


test("guest continuation still records a late delivery without updating the sheet", async () => {
  let guests = 0;
  const d = await start({ reason: "checkout", onGuest: () => guests++ });
  const guest = button("Continue as guest");
  await change(() => guest.onClick());
  assert.equal(guests, 1);
  assert.equal(last("PaperSheet").open, false);
  await act(async () => { d.resolve({ ok: true }); await d.promise; });
  assert.equal(last("PaperSheet").open, false);
  assert.deepEqual(globalThis.flowCalls.filter(([name]) => name === "sign_in_link"), [["sign_in_link", { reason: "checkout", result: "sent" }]]);
});
