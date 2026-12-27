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
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const state = { title: "Old", dateISO: "2024-10-11", facts: [], edition: "classic", material: "card", finish: "matte", art: "procedural", versions: 1 };
const plan = (message) => planDemo({ schema: "ticketstub.agent-action/1", state, message });

test("quoted text is preserved and does not trigger commands", () => {
  for (const [field, value] of [["title", "Neon Summer: Foil!"], ["subtitle", "Digital, Don't Remix?"], ["venue", "The Date's Place."]]) {
    const type = field === "venue" ? "set_fact" : "set_text";
    assert.deepEqual(plan(`set the ${field} to “${value}”`).actions, [{ type, field, value }]);
  }
  assert.deepEqual(plan("set title to 'Don't Stop!' ").actions, [{ type: "set_text", field: "title", value: "Don't Stop!" }]);
});

test("separate quoted fields and an explicit trailing remix", () => {
  assert.deepEqual(plan('set title to "Digital Foil" and set venue to "Date Hall", then remix the art').actions, [
    { type: "set_fact", field: "venue", value: "Date Hall" },
    { type: "set_text", field: "title", value: "Digital Foil" },
    { type: "remix_art" },
  ]);
});

test("ambiguous or unfinished quote boundaries ask instead of proposing the value or hidden commands", () => {
  for (const message of ['set title to "Neon" Summer remix', 'set venue to "Date Hall and remix the art']) {
    const actions = plan(message).actions;
    assert.equal(actions.length, 1, message);
    assert.equal(actions[0].type, "ask_user", message);
  }
});

test("quoted answers to pending questions preserve punctuation and allow a separate instruction", () => {
  const pending = { field: "title", question: "What title?" };
  const actions = planDemo({ schema: "ticketstub.agent-action/1", state, pending, message: '"Neon Summer!", then remix the art' }).actions;
  assert.deepEqual(actions, [{ type: "set_text", field: "title", value: "Neon Summer!" }, { type: "remix_art" }]);
});

test("an unquoted field followed by a possible command asks for its boundary", () => {
  const actions = plan("set title to Neon Summer and remix the art").actions;
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, "ask_user");
  assert.equal(actions[0].field, "title");
});

test("smart single quotes keep apostrophes and empty values ask", () => {
  assert.deepEqual(plan("set subtitle to ‘Don’t Stop!’").actions, [{ type: "set_text", field: "subtitle", value: "Don’t Stop!" }]);
  assert.equal(plan('set title to ""').actions[0].type, "ask_user");
});

test("a quoted date in a new title is not an answer to a pending date", () => {
  const pending = { field: "date", question: "Which date?" };
  assert.deepEqual(planDemo({ schema: "ticketstub.agent-action/1", state, pending, message: 'set title to "2024-10-12"' }).actions, [{ type: "set_text", field: "title", value: "2024-10-12" }]);
});
