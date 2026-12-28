import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Render the real notes to HTML without a browser. Desk controls render as buttons and record their callbacks;
// useAnnounce records the text requested by each note. The live region and browser interaction are separate concerns.
const src = new URL("../src/", import.meta.url);
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const tsFile = (url) => [".ts", ".tsx"].map((ext) => new URL(`${url.href}${ext}`)).find((u) => existsSync(fileURLToPath(u)));
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".module.css")) return stub("export default new Proxy({}, { get: (_, k) => String(k) });");
    if (specifier === "@/customer/a11y/announce") return stub("export const useAnnounce = text => globalThis.noteHarness.announcements.push(text);");
    if (specifier === "@/customer/desk/Desk") return stub(`
      const button = ({ children, onClick, ...props }) => {
        globalThis.noteHarness.actions.push({ label: children, onClick });
        return globalThis.noteCreateElement('button', props, children);
      };
      export const PaperButton = button; export const TearLink = button;
    `);
    if (specifier.startsWith("@/")) {
      const u = tsFile(new URL(specifier.slice(2), src));
      if (u) return { url: u.href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      const u = tsFile(new URL(specifier, context.parentURL));
      if (u) return { url: u.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && /\.tsx?$/.test(new URL(url).pathname)) {
      return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
        fileName: fileURLToPath(url),
      }).outputText };
    }
    return nextLoad(url, context);
  },
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const { act, createElement: h } = await import("react");
globalThis.noteCreateElement = h;
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { useProgress, ProgressNote, FeedbackNote } = await import("@/customer/feedback-messages/progress");

const timeout = "That's taking longer than it should, and we can't tell yet whether it went through. Check before you try again.";
const network = "You look offline. Check your connection, then try again.";
const generic = "Something went wrong, and we're not sure what. Your stub is safe, so try again in a moment.";
const secret = "RAW_PRIVATE_DIAGNOSTIC_527";
const labels = { sending: "Sending your link", done: "Link sent" };
const roots = [];

function render(Component, props) {
  globalThis.noteHarness = { announcements: [], actions: [] };
  const html = renderToStaticMarkup(h(Component, props));
  return { html, ...globalThis.noteHarness };
}
// React escapes apostrophes in HTML. Compare text after decoding that escape.
function decodedHtml(result) { return result.html.replaceAll("&#x27;", "'"); }
function absent(result, text) { assert.ok(!decodedHtml(result).includes(text), result.html); }
function visible(result, text, announcement = text) {
  assert.ok(decodedHtml(result).includes(text), result.html);
  assert.deepEqual(result.announcements.filter(Boolean), announcement ? [announcement] : []);
  assert.ok(!result.html.includes(secret));
  assert.ok(!result.announcements.some((line) => line?.includes(secret)));
}
function noButton(result) {
  assert.doesNotMatch(result.html, /<button\b/);
  assert.equal(result.actions.length, 0);
}
function clickOnce(result, label, count) {
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0].label, label);
  assert.match(result.html, /<button\b[^>]*type="button"/);
  result.actions[0].onClick();
  assert.equal(count(), 1);
}
function mountProgress() {
  const out = { current: null };
  function Probe() { out.current = useProgress({ slowMs: 15, unknownMs: 40 }); return null; }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(h(Probe)));
  return out;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function tick(t, ms) { await act(async () => { t.mock.timers.tick(ms); }); }
beforeEach((t) => t.mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(async (t) => {
  try { for (const root of roots.splice(0)) await act(() => root.unmount()); }
  finally { t.mock.timers.reset(); delete globalThis.noteHarness; }
});

test("rendered progress follows a late success and reset", async (t) => {
  const progress = mountProgress();
  const pending = deferred();
  let run;
  act(() => { run = progress.current.run(() => pending.promise); });
  let view = render(ProgressNote, { state: progress.current.state, labels });
  visible(view, "Sending your link");
  assert.match(view.html, /data-phase="sending"/);
  noButton(view);
  await tick(t, 15);
  view = render(ProgressNote, { state: progress.current.state, labels });
  visible(view, "Still working…", "Still working");
  noButton(view);
  await tick(t, 25);
  let calls = 0;
  view = render(ProgressNote, { state: progress.current.state, labels, onRetry: () => calls++ });
  visible(view, timeout);
  clickOnce(view, "Try again", () => calls);
  view = render(ProgressNote, { state: progress.current.state, labels });
  visible(view, timeout);
  noButton(view);
  await act(async () => { pending.resolve("ok"); await run; });
  view = render(ProgressNote, { state: progress.current.state, labels });
  visible(view, "Link sent");
  noButton(view);
  view = render(ProgressNote, { state: progress.current.state, labels: { sending: labels.sending } });
  assert.match(view.html, /data-phase="done"><\/p>/);
  assert.deepEqual(view.announcements.filter(Boolean), []);
  act(() => progress.current.reset());
  view = render(ProgressNote, { state: progress.current.state, labels });
  assert.match(view.html, /data-phase="idle"><\/p>/);
  assert.deepEqual(view.announcements.filter(Boolean), []);
  noButton(view);
});

test("late failure replaces unknown with safe catalog text and retry", async (t) => {
  const progress = mountProgress();
  const pending = deferred();
  let run;
  act(() => { run = progress.current.run(() => pending.promise); });
  await tick(t, 40);
  visible(render(ProgressNote, { state: progress.current.state, labels }), timeout);
  await act(async () => { pending.reject({ code: "network", message: secret, detail: secret }); await run; });
  let calls = 0;
  let view = render(ProgressNote, { state: progress.current.state, labels, onRetry: () => calls++ });
  visible(view, network);
  absent(view, timeout);
  clickOnce(view, "Try again", () => calls);
  view = render(ProgressNote, { state: progress.current.state, labels });
  visible(view, network);
  noButton(view);
});

test("absence check detects a timeout with escaped apostrophes", () => {
  const result = { html: `<p>${timeout.replaceAll("'", "&#x27;")}</p>` };
  assert.throws(() => absent(result, timeout), assert.AssertionError);
  absent({ html: "<p>Other message</p>" }, timeout);
});

test("feedback renders sign-in only when its handler exists", () => {
  const message = "Sign in with an emailed link to do that. It takes a minute and needs no password.";
  let calls = 0;
  let view = render(FeedbackNote, { code: "unauthorized", onSignIn: () => calls++, onRetry: () => assert.fail("wrong action") });
  visible(view, message);
  clickOnce(view, "Sign in", () => calls);
  view = render(FeedbackNote, { code: "unauthorized", onRetry: () => assert.fail("wrong action") });
  visible(view, message);
  noButton(view);
});

test("feedback links to manual entry and hides unrecognized error details", () => {
  let view = render(FeedbackNote, { code: "access_restricted" });
  visible(view, "This site blocks automated reads. Enter the event details to make your stub.");
  assert.match(view.html, /<a[^>]*href="\/make"[^>]*>Enter event details<\/a>/);
  noButton(view);
  let calls = 0;
  view = render(FeedbackNote, { code: secret, onRetry: () => calls++ });
  visible(view, generic);
  clickOnce(view, "Try again", () => calls);
  view = render(FeedbackNote, { code: secret });
  visible(view, generic);
  noButton(view);
});
