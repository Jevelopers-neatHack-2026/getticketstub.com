import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";

// Render the real component with a small hook driver so requests can be resolved in a controlled order.
Object.defineProperty(globalThis, "crypto", { value: { subtle: { digest: async (_algorithm, bytes) => createHash("sha256").update(bytes).digest() } }, configurable: true });
const driver = { values: [], effects: [], cursor: 0, pending: [], controls: {}, api: null };
globalThis.historyTestDriver = driver;
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
const src = new URL("../src/", import.meta.url);
const tsFile = (url) => [".ts", ".tsx"].map((e) => new URL(`${url.href}${e}`)).find((u) => existsSync(fileURLToPath(u)));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react") return stub(`const d=globalThis.historyTestDriver;
      export function useState(init){const i=d.cursor++; if(!(i in d.values)) d.values[i]=typeof init==='function'?init():init; return [d.values[i],v=>{d.values[i]=typeof v==='function'?v(d.values[i]):v}];}
      export function useMemo(fn){d.cursor++;return fn()}
      export function useEffect(fn,deps){const i=d.cursor++;const prev=d.effects[i];if(!prev||deps.some((v,j)=>v!==prev.deps[j]))d.pending.push(()=>{prev?.cleanup?.();d.effects[i]={deps,cleanup:fn()}})}`);
    if (specifier === "react/jsx-runtime") return stub(`const r=globalThis.historyJsx; export const Fragment=r.Fragment; export const jsx=r.jsx; export const jsxs=r.jsxs;`);
    if (specifier.endsWith(".module.css")) return stub("export default new Proxy({}, {get: (_, k) => String(k)});");
    if (specifier === "@/customer/account/api") return stub("export const api={sync:(...a)=>globalThis.historyTestDriver.api.sync(...a),projectEvents:(...a)=>globalThis.historyTestDriver.api.projectEvents(...a)};");
    if (specifier === "@/customer/desk/Desk") return stub(`export const PaperButton=({children,...p})=>globalThis.historyReact.createElement('button',p,children); export const MarkLegend=()=>null; export const SourceMark=()=>null;`);
    if (specifier === "@/customer/feedback-messages/progress") return stub(`export const FeedbackNote=({code,onRetry})=>globalThis.historyReact.createElement('button',{onClick:onRetry,'data-code':code},'Try again');`);
    if (specifier === "@/customer/nav/useStaff") return stub("export const useStaff=()=>false;");
    if (specifier === "@/customer/pages/ui") return stub("export const PaperLink=()=>null;");
    if (specifier === "@/customer/studio/store") return stub("export const loadWall=()=>[];");
    if (specifier.startsWith("@/")) { const u = tsFile(new URL(specifier.slice(2), src)); if (u) return { url: u.href, shortCircuit: true }; }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !/\.[cm]?[jt]sx?$/.test(specifier)) { const u = tsFile(new URL(specifier, context.parentURL)); if (u) return { url: u.href, shortCircuit: true }; }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("file:") && /\.tsx?$/.test(new URL(url).pathname)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});
globalThis.historyReact = React;
globalThis.historyJsx = { ...jsxRuntime, jsx: wrap(jsxRuntime.jsx), jsxs: wrap(jsxRuntime.jsxs) };
function wrap(fn) { return (type, props, key) => { if (type === "select") driver.controls.select = props.onChange; if (type?.name === "PaperButton") driver.controls.refresh = props.onClick; if (type?.name === "FeedbackNote") driver.controls.retry = props.onRetry; return fn(type, props, key); }; }
const { ProjectHistory } = await import("../src/app/account/ProjectHistory.tsx");
const schema = "ticketstub.event/1";
const refOf = (id) => createHash("sha256").update(`${schema}:${id}`).digest("hex").slice(0, 16);
const ref = refOf("first");
const secondRef = refOf("second");
const row = { schema, type: "art_ready", at: 1700000000000, requestId: "req_12345678", actor: "account", mode: "live", projectRef: ref, fields: { durationMs: 20 } };
const reply = (events = [row], kind = "stub", projectRef = ref) => ({ schema, project: { kind, ref: projectRef }, events });
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function setup(projectEvents, initialProject = "stub:first") {
  Object.assign(driver, { values: [], effects: [], cursor: 0, pending: [], controls: {}, api: { sync: async () => ({ stubs: [{ id: "first", event: { title: "First" } }, { id: "second", event: { title: "Second" } }] }), projectEvents } });
  const render = () => { driver.cursor = 0; const html = renderToStaticMarkup(ProjectHistory({ orders: null, initialProject })); for (const effect of driver.pending.splice(0)) effect(); return html; };
  return { render, cleanup: () => driver.effects.forEach((e) => e?.cleanup?.()) };
}
const flush = async () => { await new Promise((resolve) => setImmediate(resolve)); };

test("malformed envelopes and rows show retryable unavailable without payload details", async () => {
  const bad = [null, {}, { ...reply(), events: {} }, { ...reply(), project: { kind: "event", ref } }, { ...reply(), project: { kind: "stub", ref: "private-payload" } }, ...[null, {}, { ...row, fields: null }, { ...row, fields: [] }, { ...row, fields: { secret: { value: "private-payload" } } }, { ...row, at: NaN }, { ...row, at: 0 }, { ...row, at: 1.5 }, { ...row, at: 8.64e15 + 1 }, { ...row, schema: "wrong" }, { ...row, type: "" }, { ...row, requestId: "bad" }, { ...row, fields: { count: Infinity } }, { ...row, mode: "private-payload" }, { ...row, actor: "private-payload" }, { ...row, projectRef: "bad" }].map((r) => reply([r]))];
  for (const value of bad) {
    const m = setup(async () => value); assert.match(m.render(), /data-history-state="loading"/); await flush(); const html = m.render();
    assert.match(html, /data-history-state="unavailable"/); assert.match(html, /data-code="unavailable"/); assert.doesNotMatch(html, /private-payload/); m.cleanup();
  }
});

test("valid empty, denied, and successful refresh remain distinct", async () => {
  let count = 0; const m = setup(async () => { if (count++ === 0) return reply([]); if (count === 2) throw { code: "not_found" }; return reply(); });
  assert.match(m.render(), /data-history-state="loading"/); await flush(); assert.match(m.render(), /No recorded activity/);
  driver.controls.refresh(); assert.match(m.render(), /data-history-state="loading"/); await flush(); assert.match(m.render(), /data-history-state="denied"/);
  driver.controls.refresh(); assert.match(m.render(), /data-history-state="loading"/); await flush(); const html = m.render(); assert.match(html, /data-history-state="ready"/); assert.match(html, /Art ready/); assert.match(html, /20 ms/); m.cleanup();
});

test("retry recovers from malformed response", async () => {
  let count = 0; const m = setup(async () => count++ ? reply() : { events: "private-payload" }); m.render(); await flush(); assert.match(m.render(), /data-history-state="unavailable"/); driver.controls.retry(); assert.match(m.render(), /data-history-state="loading"/); await flush(); assert.match(m.render(), /Art ready/); m.cleanup();
});

test("a delayed response cannot overwrite the selected project's history", async () => {
  const first = deferred(); const second = deferred(); const m = setup((selector) => selector === "stub:first" ? first.promise : second.promise);
  m.render(); await flush(); m.render(); driver.controls.select({ target: { value: "stub:second" } }); assert.match(m.render(), /data-history-state="loading"/);
  second.resolve(reply([{ ...row, projectRef: secondRef, type: "order_placed", fields: {} }], "stub", secondRef)); await flush(); assert.match(m.render(), /Order placed/);
  first.resolve(reply([{ ...row, type: "art_ready" }])); await flush(); const html = m.render(); assert.match(html, /Order placed/); assert.doesNotMatch(html, /Art ready/); m.cleanup();
});


test("organizer event replies accept their own kind and reject stub replies", async () => {
  let count = 0; const m = setup(async () => count++ ? reply([], "event") : reply([], "stub"), "event:first");
  m.render(); await flush(); assert.match(m.render(), /data-history-state="unavailable"/);
  driver.controls.refresh(); m.render(); await flush(); assert.match(m.render(), /No recorded activity/); m.cleanup();
});


async function assertUnavailable(values) {
  for (const value of values) {
    const m = setup(async () => value); m.render(); await flush(); const html = m.render();
    assert.match(html, /data-history-state="unavailable"/);
    assert.doesNotMatch(html, /private-payload|Art ready|20 ms/);
    m.cleanup();
  }
}

test("wrong or missing project references reject the entire reply", async () => {
  await assertUnavailable([
    reply([{ ...row, projectRef: secondRef }], "stub", secondRef),
    reply([row, { ...row, projectRef: undefined }]),
  ]);
});

test("unknown types and unsafe event fields reject the entire reply", async () => {
  await assertUnavailable([
    reply([row, { ...row, fields: { note: "private-payload" } }]),
    reply([row, { ...row, fields: { provider: "private-payload" } }]),
    reply([row, { ...row, type: "unknown_event", fields: {} }]),
  ]);
});
