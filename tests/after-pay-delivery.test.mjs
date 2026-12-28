import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const stub = (source) => ({ url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".module.css")) return stub("export default {};");
    if (specifier === "next/navigation") return stub("export const useRouter = () => globalThis.afterPayRouter;");
    if (specifier === "@/customer/desk/Desk") return stub("const React = globalThis.afterPayReact; export const Field = () => null; export const PaperButton = ({children,block,...p}) => React.createElement('button',p,children); export const TearLink = ({children,...p}) => React.createElement('button',p,children); export const Stamped = ({children}) => React.createElement('b',null,children);");
    if (specifier === "@/customer/feedback-messages/progress") return stub("const React = globalThis.afterPayReact; export const ProgressNote = ({onRetry}) => React.createElement('button',{onClick:onRetry},'Progress'); export const FeedbackNote = ({onRetry}) => React.createElement('button',{onClick:onRetry},'Retry');");
    if (specifier === "./api") return stub("export const EMAIL_RE = /./;");
    if (specifier === "./signin") return stub("export const openSignIn = (p) => globalThis.afterPaySignIn(p); export const payReturnTo = () => '/checkout'; export const usePayResumed = () => false;");
    if (specifier === "./useAccount") return stub("export const useAccount = () => ({});");
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/Receipt.tsx")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {} };
const React = await import("react");
globalThis.afterPayReact = React;
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { AfterPay } = await import("../src/customer/account/Receipt.tsx");
const { act, createElement: h } = React;
const placed = (receipt, code) => ({ order: {}, receipt, code, attemptId: "same-attempt" });
const roots = [];
function mount(props) {
  const paths = [], signIns = [];
  globalThis.afterPayRouter = { push: (path) => paths.push(path) };
  globalThis.afterPaySignIn = (p) => signIns.push(p);
  let tree;
  function Probe() { tree = AfterPay(props); return null; }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container); roots.push(root);
  return { paths, signIns, render: () => act(() => root.render(h(Probe))), tree: () => tree, html: () => renderToStaticMarkup(tree), unmount: () => act(() => root.unmount()) };
}
const advance = (t, ms) => act(() => t.mock.timers.tick(ms));
beforeEach((t) => t.mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(async (t) => { for (const root of roots.splice(0)) await act(() => root.unmount()); t.mock.timers.reset(); });

test("signed-in, email-free guest and local-only orders continue to the plain wall after 900ms", async (t) => {
  for (const props of [
    { placed: placed(true), email: "guest@example.test", signedIn: true },
    { placed: placed(false), email: "", signedIn: false },
    { placed: placed(false), email: "guest@example.test", signedIn: false },
    { placed: placed(false), email: "guest@example.test", signedIn: true },
  ]) {
    const m = mount(props); await m.render();
    assert.match(m.html(), /Ordered/); assert.match(m.html(), /Taking you to your wall/);
    await advance(t, 899); assert.deepEqual(m.paths, []);
    await advance(t, 1); assert.deepEqual(m.paths, ["/wall"]);
    await m.unmount();
  }
});

test("eligible guest sees the receipt address and may save with prefill or open the wall", async (t) => {
  const m = mount({ placed: placed(true), email: "guest@example.test", signedIn: false }); await m.render();
  assert.match(m.html(), /Ordered/); assert.match(m.html(), /guest@example\.test/);
  assert.doesNotMatch(m.html(), /on its way|sent|delivered/i);
  const children = m.tree().props.children[1].props.children;
  await advance(t, 2000); assert.deepEqual(m.paths, []);
  children[1].props.onClick(); assert.deepEqual(m.signIns, [{ reason: "checkout", returnTo: "/wall", email: "guest@example.test" }]);
  children[2].props.onClick(); assert.deepEqual(m.paths, ["/wall"]);
});

test("failed and pending attempts do not navigate or confirm and retain recovery actions", async (t) => {
  let retries = 0; const retry = () => retries++;
  for (const props of [
    { placed: placed(true, "unavailable"), email: "guest@example.test", signedIn: false },
    { placed: placed(false, "unavailable"), email: "guest@example.test", signedIn: true },
    { placed: null, email: "guest@example.test", signedIn: false, progress: { phase: "sending" } },
  ]) {
    const m = mount({ ...props, onRetry: retry }); await m.render();
    assert.doesNotMatch(m.html(), /Ordered|on its way|sent|delivered/i);
    await advance(t, 2000); assert.deepEqual(m.paths, []);
    if (props.placed) {
      assert.match(m.html(), /couldn&#x27;t confirm your order/);
      const children = m.tree().props.children[1].props.children;
      children[1].props.onRetry(); children[2].props.onClick(); assert.deepEqual(m.paths, ["/wall"]);
    } else m.tree().props.children[1].props.onRetry();
    await m.unmount();
  }
  assert.equal(retries, 3);
});

test("unmount cancels an automatic continuation", async (t) => {
  const m = mount({ placed: placed(true), email: "guest@example.test", signedIn: true }); await m.render();
  await m.unmount(); await advance(t, 1000); assert.deepEqual(m.paths, []);
});
