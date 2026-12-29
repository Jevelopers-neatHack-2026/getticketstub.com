import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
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
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const { parsePlan, AGENT_SCHEMA } = await import("../src/customer/studio/agent/protocol.ts");
const state = { title: "Event", dateISO: "2026-10-11", facts: [], edition: "classic", material: "card", finish: "matte", art: "procedural", versions: 1 };
const pending = { field: "date", question: "Which date was it?" };
function plan(message, question) {
  const result = planDemo({ schema: AGENT_SCHEMA, state, message, ...(question ? { pending: question } : {}) });
  assert.equal(parsePlan(result, { allowSimulate: true }).ok, true, message);
  return result;
}
const date = (value) => ({ type: "set_fact", field: "date", value });
const remix = { type: "remix_art", vibe: "moodier" };

test("shared-month ranges ask for one date in direct corrections and pending answers", () => {
  for (const range of ["12-14 October 2026", "12–14 October 2026", "October 12-14, 2026", "October 12–14, 2026", "12th - 14th Oct 2026", "Oct 12th–14th 2026"]) {
    for (const [message, question] of [[`fix the date to ${range}`, undefined], [range, pending]]) {
      const result = plan(message, question);
      assert.equal(result.actions.length, 1, message);
      assert.equal(result.actions[0].type, "ask_user", message);
      assert.equal(result.actions[0].field, "date", message);
    }
  }
});

test("ambiguous ranges keep independent supported requests and a follow-up can choose one day", () => {
  for (const [message, question] of [["fix the date to 12–14 October 2026 and make it moodier", undefined], ["October 12-14, 2026 and make it moodier", pending]]) {
    const result = plan(message, question);
    assert.deepEqual(result.actions.map((a) => a.type), ["remix_art", "ask_user"]);
    assert.deepEqual(result.actions[0], remix);
    assert.equal(result.actions[1].field, "date");
    const followup = plan("14 October 2026", { field: "date", question: result.actions[1].question });
    assert.deepEqual(followup.actions, [date("2026-10-14")]);
  }
});

test("single ISO and ordinary named dates remain usable", () => {
  for (const input of ["2026-10-12", "12 October 2026", "October 12, 2026"]) {
    assert.deepEqual(plan(`fix the date to ${input}`).actions, [date("2026-10-12")]);
    assert.deepEqual(plan(input, pending).actions, [date("2026-10-12")]);
  }
});
