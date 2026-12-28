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
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { applyToStub } = await import("../src/customer/studio/agent/apply.ts");
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const cases = [
  { field: "date", prop: "dateISO", old: "2026-03-14", other: "2026-03-15", value: "2026-03-16" },
  { field: "venue", prop: "venue", old: "Hall", other: "Theatre", value: "Arena" },
  { field: "title", prop: "title", old: "Show", other: "Concert", value: "Festival" },
];
const fact = (field, value, key) => ({ id: field, clientEntityKey: key, label: value, value, source: "event page", confidence: 0.5, provenance: "live" });
const action = ({ field, value }) => ({ type: field === "title" ? "set_text" : "set_fact", field, value });
const stub = (c, facts) => ({ event: { title: "Show", venue: "Hall", dateISO: "2026-03-14", [c.prop]: c.old, facts }, corrections: [{ id: "previous", factId: "other", corrected: { value: "earlier" } }] });

for (const c of cases) {
  test(`${c.field}: conflicting duplicate rows refuse without changing facts or history`, () => {
    const s = stub(c, [fact(c.field, c.old, "ce_one"), fact(c.field, c.other, "ce_two")]);
    const before = structuredClone(s);
    assert.deepEqual(applyToStub(s, action(c)), { ok: false, code: "not_found" });
    assert.deepEqual(s, before);
    assert.deepEqual(applyToStub(s, action({ ...c, value: c.old })), { ok: false, code: "unchanged" });
    assert.deepEqual(s, before);
  });

  for (const existing of [true, false]) {
    test(`${c.field}: ${existing ? "unique" : "missing"} row applies and records correction`, () => {
      const s = stub(c, existing ? [fact(c.field, c.old, "ce_one")] : []);
      const out = applyToStub(s, action(c));
      assert.equal(out.ok, true);
      assert.equal(out.stub.event[c.prop], c.value);
      assert.equal(out.stub.event.facts.find(f => f.id === c.field).value, c.value);
      assert.equal(out.stub.corrections.length, 2);
      assert.equal(out.stub.corrections[1].corrected.value, c.value);
      assert.deepEqual(applyToStub(out.stub, action(c)), { ok: false, code: "unchanged" });
    });
  }
}

for (const c of cases) {
  test(`${c.field}: duplicate correction follow-up directs the user to review rows`, () => {
    const s = stub(c, [fact(c.field, c.old, "ce_one"), fact(c.field, c.other, "ce_two")]);
    const attempted = action(c);
    const result = applyToStub(s, attempted);
    assert.deepEqual(result, { ok: false, code: "not_found" });
    const plan = planDemo({ state: { edition: "classic", material: "card", finish: "matte", versions: 1 }, results: [{ action: attempted, status: "rejected", code: result.code }] });
    assert.match(plan.reply, new RegExp(`could not identify a unique ${c.field}`, "i"));
    assert.match(plan.reply, /review.*conflicting.*rows/i);
    assert.deepEqual(plan.actions, []);
  });
}
