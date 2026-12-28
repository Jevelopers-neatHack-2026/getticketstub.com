import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Exercise the component's own handlers and effects with controlled account and network transitions.
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "react") return stub(`export const useState=(...a)=>globalThis.hooks.useState(...a); export const useRef=(...a)=>globalThis.hooks.useRef(...a); export const useLayoutEffect=(...a)=>globalThis.hooks.useEffect(...a); export const useId=()=>"id";`);
    if (spec === "react/jsx-runtime") return stub(`export const jsx=(type,props)=>({type,props}); export const jsxs=jsx; export const Fragment="fragment";`);
    if (spec === "next/navigation") return stub(`export const useRouter=()=>({push(){}});`);
    if (spec.endsWith(".module.css")) return stub(`export default new Proxy({}, {get:(_,k)=>k});`);
    if (spec === "@/customer/desk/Desk") return stub(`export const PaperButton="button", Stamp="button", TearLink="button";`);
    if (spec === "@/customer/account/signin") return stub(`export const openSignIn=()=>{};`);
    if (spec === "@/customer/account/useAccount") return stub(`export const useAccount=()=>({status:globalThis.accountStatus,account:globalThis.accountStatus==='in'?{id:globalThis.accountId}:null});`);
    if (spec === "@/customer/studio/research/client") return stub(`export const researchEvent=(...a)=>globalThis.research(...a);`);
    if (spec === "@/customer/studio/store") return stub(`export const loadWall=()=>globalThis.wall;`);
    if (spec === "@/customer/studio/types") return stub(`export const EDITIONS=[], MATERIALS=[];`);
    if (spec === "./mail-intake") return stub(`
      export const buildMailReviewBatch=(rows,wall,old)=>({rows:[...(old?.rows||[]),...rows],limit:20});
      export const markBatchQueued=(b,ids)=>({...b,rows:b.rows.map(r=>ids.includes(r.id)?{...r,status:'queued'}:r)});
      export const patchBatchRow=(b,id,p)=>({...b,rows:b.rows.map(r=>r.id===id?{...r,...p}:r)});
      export const cancelQueuedRows=b=>({...b,rows:b.rows.map(r=>r.status==='queued'?{...r,status:'cancelled'}:r)});
      export const resolveMailCandidateEvent=(r,research)=>research(r);
      export const saveMailCandidateStub=(event,id)=>{globalThis.wall.push({id,event});return {stored:true,created:true,id}};
      export const retryableRowIds=()=>[]; export const setAllMailSelection=b=>b; export const toggleMailCandidate=b=>b; export const updateMailCandidate=b=>b;
    `);
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url.endsWith("EmailScanIntake.tsx")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, ctx);
  },
});
const { EmailScanIntake } = await import("../src/customer/start/EmailScanIntake.tsx");
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const response = (data, ok = true) => ({ ok, json: async () => data });
const connection = (connected) => ({ connected, provider: "mock_gmail", scope: "mail.tickets.readonly", connectedAt: null, retentionNotice: "notice" });
const row = (id) => ({ id, title: id, dateISO: "2030-01-01", venue: "Hall", sourceType: "email", providerMessageLabel: id, status: "ready", selected: true });
const scanReply = (rows) => ({ candidates: rows, scannedMessages: 1, excludedUnrelated: 0, totalMatchedMessages: 1, nextCursor: "next", partial: true, scanLimitReached: false, completenessNote: "Partial scan" });
let slots, index, pending, tree, requests;
function render() {
  index = 0; pending = [];
  tree = EmailScanIntake({ titleId: "title", onExit() {} });
  for (const effect of pending) effect();
}
function mount() {
  slots = [];
  globalThis.hooks = {
    useState(initial) { const i = index++; if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial; return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }]; },
    useRef(value) { const i = index++; return slots[i] ??= { current: value }; },
    useEffect(fn, deps) { const i = index++; const old = slots[i]; if (!old || deps.some((v,j) => v !== old.deps[j])) pending.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
  };
  render();
}
function unmount() { for (const slot of slots) slot?.cleanup?.(); }
function nodes(node) { if (!node || typeof node !== "object") return []; return [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)]; }
function text(node) { if (node == null || typeof node === "boolean") return ""; if (typeof node !== "object") return String(node); return [node.props?.children].flat(Infinity).map(text).join(""); }
function click(label) { const n = nodes(tree).find(n => n.type === "button" && text(n).includes(label)); assert.ok(n, `missing button ${label}: ${text(tree)}`); assert.ok(!n.props.disabled, `${label} disabled`); const result = n.props.onClick(); render(); return result; }
async function settle() { for (let i=0; i<10; i++) await Promise.resolve(); render(); }
function nextRequest() { const d = deferred(); requests.push(d); return d; }
beforeEach(() => { globalThis.accountStatus = "in"; globalThis.accountId = "A"; globalThis.wall = []; requests = []; globalThis.fetch = () => nextRequest().promise; globalThis.research = async r => r; });

async function connected() { mount(); requests[0].resolve(response(connection(true))); await settle(); }
async function scanned(rows = [row("Old")]) { await connected(); click("Scan mailbox"); requests.at(-1).resolve(response(scanReply(rows))); await settle(); }

test("a slow initial read cannot replace a new connection or its later disconnect", async () => {
  mount(); click("Connect demo mailbox"); requests[1].resolve(response(connection(true))); await settle();
  requests[0].resolve(response(connection(false))); await settle(); assert.ok(nodes(tree).some(n => n.type === "button" && text(n) === "Disconnect"));
  click("Disconnect"); requests[2].resolve(response({ connected:false, revoked:true })); await settle(); assert.match(text(tree), /Disconnected/);
});

test("sign-out discards a pending scan and reconnect starts with a clean review", async () => {
  await scanned(); click("Edit"); assert.match(text(tree), /Save details/); click("Load more messages"); const old = requests.at(-1);
  globalThis.accountStatus = "out"; render(); globalThis.accountStatus = "in"; render(); const read = requests.at(-1);
  old.resolve(response(scanReply([row("Late")]))); read.resolve(response(connection(false))); await settle();
  assert.doesNotMatch(text(tree), /Old|Late|Partial scan|Save details|Load more messages/);
  click("Connect demo mailbox"); requests.at(-1).resolve(response(connection(true))); await settle();
  click("Scan mailbox"); requests.at(-1).resolve(response(scanReply([row("Fresh")]))); await settle();
  assert.match(text(tree), /Fresh/); assert.doesNotMatch(text(tree), /Old|Late|Save details/);
});

test("sign-out during creation preserves completed entries but never saves a late result", async () => {
  const slow = deferred(); globalThis.research = r => r.id === "Second" ? slow.promise : Promise.resolve(r);
  await scanned([row("First"), row("Second")]); click("Create 2 stubs"); await settle(); assert.equal(wall.length, 1);
  globalThis.accountStatus = "out"; render(); globalThis.accountStatus = "in"; render(); requests.at(-1).resolve(response(connection(true))); await settle();
  slow.resolve(row("Second")); await settle(); assert.equal(wall.length, 1); assert.doesNotMatch(text(tree), /First|Second|Batch complete/);
});

test("switching signed-in accounts clears the review and invalidates pending research", async () => {
  const slow = deferred(); globalThis.research = () => slow.promise;
  await scanned(); click("Create 1 stub");
  globalThis.accountId = "B"; render(); render();
  assert.doesNotMatch(text(tree), /Old|Partial scan|Load more messages/);
  assert.match(text(tree), /Disconnected/);
  slow.resolve(row("Old")); await settle(); assert.equal(wall.length, 0);
  requests.at(-1).resolve(response(connection(true))); await settle();
  assert.ok(nodes(tree).some(n => n.type === "button" && text(n) === "Disconnect"));
});

test("failed connect refreshes status and ignores the original delayed read", async () => {
  mount(); click("Connect demo mailbox");
  requests[1].resolve(response({ error: { code: "unavailable", message: "Try again" } }, false)); await settle();
  assert.equal(requests.length, 3);
  requests[2].resolve(response(connection(true))); await settle();
  requests[0].resolve(response(connection(false))); await settle();
  assert.match(text(tree), /Try again/);
  assert.ok(nodes(tree).some(n => n.type === "button" && text(n) === "Disconnect"));
});

test("unmount invalidates pending creation", async () => {
  const slow = deferred(); globalThis.research = () => slow.promise; await scanned(); click("Create 1 stub"); unmount(); slow.resolve(row("Old")); await settle(); assert.equal(wall.length, 0);
});

test("a failed disconnect preserves review and a successful disconnect clears it", async () => {
  await scanned(); click("Edit"); click("Disconnect");
  requests.at(-1).resolve(response({ error: { code: "unavailable", message: "Try again" } }, false)); await settle();
  assert.match(text(tree), /Old/); assert.match(text(tree), /Try again/); assert.match(text(tree), /Save details/);
  click("Disconnect"); requests.at(-1).resolve(response({ connected:false, revoked:true })); await settle();
  assert.doesNotMatch(text(tree), /Old|Partial scan|Save details|Load more messages|Try again/);
});

test("expired authorization clears review; stale initial read cannot reconnect it", async () => {
  mount(); click("Connect demo mailbox"); requests[1].resolve(response(connection(true))); await settle();
  click("Scan mailbox"); requests.at(-1).resolve(response(scanReply([row("Old")]))); await settle();
  click("Scan mailbox"); requests.at(-1).resolve(response({ error: { code:"expired", message:"Reconnect" } }, false)); await settle();
  requests[0].resolve(response(connection(true))); await settle();
  assert.match(text(tree), /Reconnect/); assert.doesNotMatch(text(tree), /Old|Partial scan|Load more messages/);
  assert.ok(nodes(tree).some(n => n.type === "button" && text(n) === "Connect demo mailbox"));
});

test("cancelling lets the current item finish and stops queued items", async () => {
  const slow = deferred(); globalThis.research = () => slow.promise;
  await scanned([row("First"), row("Second")]); click("Create 2 stubs"); click("Cancel remaining");
  slow.resolve(row("First")); await settle();
  assert.equal(wall.length, 1); assert.match(text(tree), /Batch cancelled/); assert.match(text(tree), /Cancelled/);
});

test("an initial read arriving after disconnect cannot restore the old connection", async () => {
  mount(); click("Connect demo mailbox"); requests[1].resolve(response(connection(true))); await settle();
  click("Disconnect"); requests[2].resolve(response({ connected:false, revoked:true })); await settle();
  requests[0].resolve(response(connection(true))); await settle();
  assert.ok(nodes(tree).some(n => n.type === "button" && text(n) === "Connect demo mailbox"));
});
