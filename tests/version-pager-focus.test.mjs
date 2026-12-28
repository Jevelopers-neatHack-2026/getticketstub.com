import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ts from "typescript";

const moduleStub = (source) => ({ url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith(".css")) return moduleStub("export default {};");
    if (specifier === "./versions") return moduleStub(`
      export const DEFAULT_VERSION_PAGE_SIZE=2;
      export const listVersions=s=>[...s.versions].reverse();
      export const paginateVersions=(v,p,size)=>{const totalPages=Math.max(1,Math.ceil(v.length/size)); p=Math.min(Math.max(1,p),totalPages); return {page:p,totalPages,totalItems:v.length,items:v.slice((p-1)*size,p*size),startIndex:(p-1)*size+1,endIndex:Math.min(p*size,v.length),hasPrev:p>1,hasNext:p<totalPages};};
      export const findVersionPage=(v,id,size)=>Math.floor(v.findIndex(x=>x.id===id)/size)+1;
      export const selectedSummary=s=>({hash:s.currentVersionId,text:'selected'});
      export const versionHash=v=>v.id; export const howMade=()=>({text:'made'}); export const artLabel=()=>({text:'art'});
      export const versionStatusBadges=(_s,_v,b)=>{globalThis.pagerBadges=b;return []}; export const compareVersions=()=>[]; export const compareFactRevisions=()=>null;
      export const restoreVersion=()=>{globalThis.pagerRestores++}; export const detectCrossTabSelectionConflict=()=>null;
      export const adoptCrossTabSelection=()=>{}; export const keepCrossTabSelection=()=>{};
    `);
    if (specifier === "./retention") return moduleStub("export const applyResolvedArtifacts=s=>s; export const artUnavailable=()=>false; export const resolveStubVersionArtifacts=async()=>({});");
    if (specifier === "@/customer/desk/Desk") return moduleStub("export const PaperButton='button', TearLink='button', Tag='button', Tags='div', PunchTabs='div';");
    if (specifier === "@/customer/studio/stub/StubView") return moduleStub("export const StubView=()=>null;");
    if (specifier === "@/customer/studio/feedback") return moduleStub("export const play=()=>{};");
    if (specifier === "@/customer/account/api") return moduleStub("export const api={approvals:async()=>globalThis.pagerApprovals ?? null}; export class ApiError extends Error {};");
    if (specifier === "@/customer/account/useAccount") return moduleStub("export const useAccount=()=>({status:'out'});");
    if (specifier === "@/customer/feedback-messages/messages") return moduleStub("export const messageFor=()=>({message:''});");
    if (specifier === "@/customer/account/sync") return moduleStub("export const WALL_SYNCED='wall-synced';");
    if (specifier === "../store") return moduleStub("export const WALL_STORAGE_KEY='wall';");
    if (specifier === "../approval/ApproveSheet") return moduleStub("export const ApproveSheet=()=>null; export const compositionNow=()=>({edition:'a',material:'card',finish:'matte',size:'classic'});");
    if (specifier === "../approval/printed") return next("../approval/printed.ts", context);
    if (specifier === "./preview") return moduleStub("export const previewStubForVersion=s=>s;");
    if (specifier === "../facts/FactsReview") return moduleStub("export const whenLabel=()=>'';");
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith("/VersionsPanel.tsx")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { event: undefined, document: { activeElement: null }, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} };
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { VersionsPanel } = await import("../src/customer/studio/versions/VersionsPanel.tsx");
const { act, createElement: h } = React;

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object" || !node.props) return [];
  return [node, ...nodes(node.props.children)];
}

for (const layout of ["side", "switch"]) test(`paging keeps focus usable in ${layout} layout`, async () => {
  const versions = Array.from({ length: 7 }, (_, i) => ({ id: `v${i}`, art: {}, edition: 'a' }));
  let stub = { id: 'stub', versions, currentVersionId: 'v6', personal: {}, event: { facts: [] } };
  let tree, changes = 0;
  globalThis.pagerRestores = 0;
  function Probe() { tree = VersionsPanel({ stub, pageSize: 2, layout, onChange: () => changes++ }); return null; }
  const container = { nodeType: 1, namespaceURI: 'http://www.w3.org/1999/xhtml', tagName: 'DIV', ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {}, appendChild() {}, removeChild() {} };
  const root = createRoot(container);
  const render = () => act(() => root.render(h(Probe)));
  const all = () => nodes(tree);
  const summary = () => all().find(n => n.props['data-version-page-summary']);
  const button = text => all().find(n => n.type === 'button' && n.props.children === text);
  const target = { isConnected: true, focus() { window.document.activeElement = this; } };
  try {
    const outside = {};
    window.document.activeElement = outside;
    await render();
    assert.equal(window.document.activeElement, outside, 'mount does not steal focus');
    assert.equal(summary().props.tabIndex, -1);
    summary().props.ref.current = target;
    const compare = all().find(n => n.type === 'button' && n.props['aria-label'] === 'Compare version v6');
    await act(() => compare.props.onClick());
    const click = async label => { const b = button(label); assert.ok(b && !b.props.disabled, label); window.document.activeElement = b; await act(() => b.props.onClick()); };
    await click('Older');
    assert.notEqual(window.document.activeElement, target, 'intermediate paging keeps button focus');
    await click('Older');
    await click('Older');
    assert.equal(button('Older').props.disabled, true);
    assert.equal(window.document.activeElement, target, 'last page moves focus to connected summary');
    assert.match(summary().props.children.join(''), /Page 4 of 4/);
    await click('Jump to selected');
    assert.equal(button('Jump to selected'), undefined);
    assert.equal(window.document.activeElement, target, 'jump returns focus to summary');
    assert.equal(button('Newer').props.disabled, true);
    assert.equal(all().find(n => n.type === 'button' && n.props['aria-label'] === 'Compare version v6').props.pressed, true);
    assert.ok(all().some(n => n.props['data-announce'] === 'change' && String(n.props.children).includes('Jumped to page 1')));
    await click('Older');
    await click('Newer');
    assert.equal(window.document.activeElement, target, 'first page moves focus to summary');
    const keep = {};
    window.document.activeElement = keep;
    stub = { ...stub, versions: [...versions, { id: 'v7', art: {}, edition: 'a' }] };
    await render();
    assert.equal(window.document.activeElement, keep, 'background refresh does not steal focus');
    assert.equal(stub.currentVersionId, 'v6');
    assert.equal(changes, 0);
    assert.equal(globalThis.pagerRestores, 0);
  } finally { await act(() => root.unmount()); }
});

for (const legacy of [true, false]) test(`${legacy ? "legacy" : "current"} hidden kept rows preserve Revoke and the active badge until a local edit`, async () => {
  const { printedSummary, parseSummary } = await import("../src/customer/studio/approval/printed.ts");
  const weather = { id: "weather", label: "Weather", value: "Sunny", source: "fixture", provenance: "pending", kept: true };
  const note = { id: "note", label: "Note", value: "Pending", source: "fixture", provenance: "pending", kept: true };
  const stub = { id: "stub", versions: [{ id: "v1", art: {}, edition: "a" }], currentVersionId: "v1",
    personal: { hiddenFields: ["weather"] }, event: { facts: [weather, note] },
    corrections: [{ kind: "correct", factId: "weather", corrected: { value: "Sunny" } }] };
  const composition = { edition: "a", material: "card", finish: "matte", size: "classic" };
  const printed = [note, weather].map(({ id, label, value, provenance }) => ({ key: "fact:" + id, label, value, provenance }));
  const summary = parseSummary(JSON.stringify(legacy ? { printed } : printedSummary(stub)));
  assert.ok(summary);
  if (!legacy) assert.deepEqual(summary.printed, []);
  globalThis.pagerApprovals = [{ status: "active", approval: { id: "app_123456", purpose: "print.compose", binding: { versionId: "v1", composition } }, summary }];
  let approval;
  function Probe({ current }) {
    const tree = VersionsPanel({ stub: current, onChange() {} });
    const panel = nodes(tree).find(n => n.type.name === "PrintApproval");
    approval = panel.type(panel.props);
    return null;
  }
  const container = { nodeType: 1, namespaceURI: "http://www.w3.org/1999/xhtml", tagName: "DIV", ownerDocument: { nodeType: 9, addEventListener() {} }, addEventListener() {} };
  const root = createRoot(container);
  async function check(current, stale) {
    await act(() => root.render(h(Probe, { current })));
    assert.equal(approval.props["data-approved"], stale ? undefined : "true");
    assert.equal(nodes(approval).some(n => n.props.children === "Revoke approval"), !stale);
    assert.equal(globalThis.pagerBadges[0].outOfDate, stale);
  }
  try {
    await check(stub, false);
    await check({ ...stub, event: { facts: [{ ...weather, kept: false }, note] } }, true);
    await check({ ...stub, event: { facts: [weather, { ...note, value: "Edited" }] } }, true);
    await check(stub, false);
    await check({ ...stub, personal: { hiddenFields: [] } }, true);
    await check({ ...stub, event: { ...stub.event, title: "Edited" } }, true);
  } finally {
    await act(() => root.unmount());
    delete globalThis.pagerApprovals;
    delete globalThis.pagerBadges;
  }
});
