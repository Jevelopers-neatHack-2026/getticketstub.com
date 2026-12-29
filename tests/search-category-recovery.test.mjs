import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const stub = code => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".module.css")) return stub("export default new Proxy({}, {get: (_, k) => k});");
    if (specifier === "next/navigation") return stub("export const useRouter = () => globalThis.searchHarness.router; export const useSearchParams = () => new URLSearchParams();");
    if (specifier === "@/customer/studio/research/client") return stub("export const searchEvents = q => globalThis.searchHarness.search(q);");
    if (specifier === "@/customer/studio/fixtures") return stub("export const NEATHACK = {title:'Demo'}; export const PALE_HOURS = {title:'Pale'}; export const HARBOUR_GAME = {title:'Harbour'};");
    if (specifier === "@/customer/flows/events") return stub("export const flow = (...args) => globalThis.searchHarness.flows.push(args); export const errorCode = () => 'unknown';");
    if (specifier === "../new/NewStub") return stub("export const PICK_KEY = 'pick';");
    if (specifier === "@/customer/desk/Desk") return stub("export const MarkLegend = 'legend'; export const SourceMark = 'source'; export const Tag = 'tag'; export const Tags = 'tags'; export const TearLink = 'tear';");
    if (specifier === "@/customer/pages/ui") return stub("export const LeavesMark = 'leaves';");
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/SearchShows.tsx")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {}, setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args) };
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SearchShows } = await import("../src/app/search/SearchShows.tsx");
const nodes = node => node == null || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const event = (title, type) => ({ title, type, facts: [] });

test("recovers an unavailable category and retains applicable selections", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [], flows = [], paths = [];
  globalThis.searchHarness = { router: { push: path => paths.push(path) }, flows, search: q => new Promise(resolve => requests.push({ q, resolve })) };
  let tree;
  function Probe() { tree = SearchShows(); return null; }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container);
  const all = () => nodes(tree);
  const tags = () => all().filter(node => node.type === "tag");
  const rows = () => all().filter(node => node.type === "button");
  const titles = () => all().filter(node => node.props?.className === "rowTitle").map(node => Array.isArray(node.props.children) ? node.props.children[0] : node.props.children);
  const status = () => all().find(node => node.props?.["data-announce"] === "").props.children;
  const tick = ms => act(async () => { t.mock.timers.tick(ms); });
  const settle = async (index, results) => {
    await act(async () => { requests[index].resolve(results); await Promise.resolve(); });
  };
  const search = async (query, results) => {
    await act(() => all().find(node => node.type === "input").props.onChange({ target: { value: query } }));
    await tick(query ? 250 : 0);
    await settle(requests.length - 1, results);
  };
  const choose = label => act(() => tags().find(node => node.props.children === label).props.onClick());
  try {
    await act(() => root.render(h(Probe)));
    await tick(0);
    await settle(0, [event("Concert", "concert"), event("Game", "game")]);
    await choose("Games");
    assert.deepEqual(titles(), ["Game"]);

    await search("mixed", [event("Concert two", "concert"), event("Show", "show")]);
    assert.equal(tags().find(node => node.props.children === "All").props.pressed, true, "unavailable Games selection recovers to All");
    assert.equal(rows().length, 2);
    assert.equal(flows.filter(flow => flow[0] === "search_filter").length, 1, "automatic recovery is not reported as a click");
    await act(() => all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }));
    assert.equal(paths[0], "/new?q=Concert%20two", "keyboard submission uses the recovered visible list");

    await search("mixed again", [event("Concert three", "concert"), event("Another show", "show")]);
    await choose("Concerts");
    await search("retained", [event("Concert four", "concert"), event("Game two", "game")]);
    assert.equal(tags().find(node => node.props.children === "Concerts").props.pressed, true, "applicable selection is retained");
    assert.equal(rows().length, 1);

    await search("single", [event("New game", "game")]);
    assert.deepEqual(titles(), ["New game"]);
    assert.equal(tags().length, 0, "single category hides controls while showing results");
    assert.equal(status(), "");
    await act(() => all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }));
    assert.equal(paths[1], "/new?q=New%20game");

    await search("mixed after single", [event("Concert after single", "concert"), event("Show after single", "show")]);
    assert.equal(tags().find(node => node.props.children === "All").props.pressed, true, "the single-category recovery stays selected when controls return");
    assert.deepEqual(titles(), ["Concert after single", "Show after single"]);

    await search("before empty", [event("Concert before empty", "concert"), event("Game before empty", "game")]);
    await choose("Concerts");
    await search("empty", []);
    assert.equal(tags().length, 0);
    assert.equal(rows().length, 0);
    assert.match(status(), /No shows found/);
    await search("after empty", [event("Concert five", "concert"), event("Game three", "game")]);
    assert.equal(tags().find(node => node.props.children === "All").props.pressed, true);
    assert.equal(rows().length, 2);
    assert.equal(flows.filter(flow => flow[0] === "search_filter").length, 3);
  } finally {
    await act(() => root.unmount());
    t.mock.timers.reset();
    delete globalThis.searchHarness;
  }
});
