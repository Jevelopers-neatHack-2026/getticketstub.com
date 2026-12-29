import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const base = { title: "Old", dateISO: "2024-10-11", facts: [], edition: "classic", material: "card", finish: "matte", art: "procedural", versions: 1 };
const plan = (message, facts) => planDemo({ schema: "ticketstub.agent-action/1", state: { ...base, facts }, message });
const fact = (id, label, overrides = {}) => ({ id, label, value: label, kept: false, provenance: "verified", ...overrides });
const changedTo = (actions, id, field) => assert.deepEqual(actions, [{ type: "set_fact", value: id, field }]);
const asks = (actions) => assert.equal(actions.some(({ type }) => type === "ask_user"), true);
const noFactAction = (actions) => assert.equal(actions.some(({ type, field }) => type === "set_fact" && ["keep", "unkeep"].includes(field)), false);

test("overlapping labels ask when the wording does not identify one row", () => {
  const facts = [fact("encore", "Encore: encore performance"), fact("encore-night", "Encore Night: late show")];
  const actions = plan("keep Encore", facts).actions;
  asks(actions);
  noFactAction(actions);
});

test("identical label prefixes before colons ask instead of selecting the first row", () => {
  const facts = [fact("band-a", "Encore: first performance"), fact("band-b", "Encore: second performance")];
  const actions = plan("keep Encore", facts).actions;
  asks(actions);
  noFactAction(actions);
});

test("a short fact ID embedded inside a longer word does not select that fact", () => {
  const facts = [fact("art", "Artwork note")];
  const actions = plan("keep party", facts).actions;
  noFactAction(actions);
  assert.equal(actions.some(({ type }) => type === "ask_user"), false);
});

test("pending facts are never eligible for an explicit or label match", () => {
  const facts = [fact("ready", "Ready note", { provenance: "pending" })];
  const actions = plan('keep "ready"', facts).actions;
  assert.equal(actions.some(({ type, value }) => type === "set_fact" && value === "ready"), false);
});

test("an unambiguous explicit source ID selects its row", () => {
  const facts = [fact("show-1", "Encore: first performance"), fact("show-2", "Encore: second performance")];
  changedTo(plan("keep show-2", facts).actions, "show-2", "keep");
});

test("a normal single label match still works", () => {
  changedTo(plan("keep Opener", [fact("opener", "Opener: first set")]).actions, "opener", "keep");
});

test("conflicting add and remove requests ask while an independent style action remains", () => {
  const facts = [fact("opener", "Opener: first set")];
  const actions = plan("keep Opener then remove Opener and switch to letterpress", facts).actions;
  asks(actions);
  assert.ok(actions.some((action) => action.type === "set_style" && action.edition === "letterpress"));
  assert.equal(actions.some((action) => action.type === "set_fact" && action.value === "opener"), false);
});

test("an empty label prefix is not a meaningful match", () => {
  const facts = [fact("empty-prefix", ": empty prefix detail"), fact("actual", "Actual: valid detail")];
  const actions = plan("keep unrelated", facts).actions;
  noFactAction(actions);
});

test("a quoted label shared by rows asks without proposing either fact", () => {
  const facts = [fact("guest-a", "Guest"), fact("guest-b", "Guest")];
  const actions = plan('keep "Guest"', facts).actions;
  asks(actions);
  noFactAction(actions);
});

test("a unique explicit ID disambiguates labels that share a prefix", () => {
  const facts = [fact("row-alpha", "Encore: first performance"), fact("row-beta", "Encore: second performance")];
  changedTo(plan("keep row-beta", facts).actions, "row-beta", "keep");
});
