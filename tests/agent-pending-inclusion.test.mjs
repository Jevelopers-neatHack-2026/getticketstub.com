import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "./analytics-hooks.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".module.css")) return { url: "data:text/javascript,export default {}", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { factKey } = await import("../src/customer/studio/facts/identity.ts");
const { applyCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const { isFactIncluded } = await import("../src/customer/studio/facts/inclusion.ts");
const { setHidden } = await import("../src/customer/studio/editor/ops.ts");
const { AgentChat } = await import("../src/customer/studio/agent/AgentChat.tsx");
const { applyToStub, eligibleWeather } = await import("../src/customer/studio/agent/apply.ts");
const { summarize, parseRequest, AGENT_SCHEMA } = await import("../src/customer/studio/agent/protocol.ts");
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");

const makeStub = () => newStub({ type: "generic", title: "Fixture", venue: "Hall", dateISO: "2026-10-10", facts: [
  { id: "teams", label: "Teams", value: "Pending", source: "fixture", confidence: 0, provenance: "pending", kept: true },
  { id: "weather", label: "Weather", value: "Pending", source: "fixture", confidence: 0, provenance: "pending", kept: true },
] }, "fixture");
const answer = (stub) => applyCorrection(stub, { factId: factKey(stub.event.facts[0]), value: "Red vs Blue" });
const render = (stub) => renderToStaticMarkup(createElement(AgentChat, { stub, onChange() {}, generation: {} }));
const act = (stub, field, value = "teams") => applyToStub(stub, { type: "set_fact", field, value });
const plan = (stub, message, pending) => {
  const req = { schema: AGENT_SCHEMA, state: summarize(stub), message, pending };
  const parsed = parseRequest(req);
  assert.equal(parsed.ok, true);
  return planDemo(parsed.value);
};

test("chat shows inclusion actions for answered pending facts and leaves placeholders pending", () => {
  const answered = answer(makeStub());
  const html = render(answered);
  assert.match(html, /Remove from stub: Red vs Blue/);
  assert.doesNotMatch(html, /Remove from stub: Weather|Add to stub: Weather/);
  assert.match(html, /Pending/);
  const removed = act(answered, "unkeep");
  assert.equal(removed.ok, true);
  assert.match(render(removed.stub), /Add to stub: Red vs Blue/);
});

test("agent applies and plans inclusion using eligibility and visible selection", () => {
  const original = makeStub();
  for (const field of ["keep", "unkeep"]) assert.equal(act(original, field).code, "invalid_value");
  assert.equal(plan(original, "remove teams").actions.some(a => a.type === "set_fact"), false);
  const answered = answer(original);
  assert.deepEqual(plan(answered, "remove teams").actions, [{ type: "set_fact", field: "unkeep", value: "teams" }]);
  const removed = act(answered, "unkeep");
  assert.equal(removed.ok, true);
  assert.equal(isFactIncluded(removed.stub, removed.stub.event.facts[0]), false);
  assert.deepEqual(plan(removed.stub, "add teams").actions, [{ type: "set_fact", field: "keep", value: "teams" }]);
  const added = act(removed.stub, "keep");
  assert.equal(added.ok, true);
  assert.equal(isFactIncluded(added.stub, added.stub.event.facts[0]), true);
  assert.equal(act(added.stub, "keep").code, "unchanged");
  const hidden = setHidden(added.stub, factKey(added.stub.event.facts[0]), true);
  assert.deepEqual(plan(hidden, "add teams").actions, [{ type: "set_fact", field: "keep", value: "teams" }]);
  assert.equal(act(hidden, "unkeep").code, "unchanged");
  const restored = act(hidden, "keep");
  assert.equal(restored.ok, true);
  assert.equal(isFactIncluded(restored.stub, restored.stub.event.facts[0]), true);
  assert.equal(act(original, "keep", "weather").code, "invalid_value");
});


test("weather shortcut accepts a customer answer but not a placeholder", () => {
  const original = makeStub();
  assert.equal(eligibleWeather(original), undefined);
  const weatherKey = factKey(original.event.facts[1]);
  const answered = applyCorrection(original, { factId: weatherKey, value: "Clear skies" });
  assert.equal(eligibleWeather(answered)?.value, "Clear skies");
  const placeholder = applyCorrection(original, { factId: weatherKey, value: "Not known yet" });
  assert.equal(eligibleWeather(placeholder), undefined);
});

test("explicit fact IDs take priority over answer labels and ambiguous prefixes are ignored", () => {
  function answers(teams, winners) {
    const stub = makeStub();
    stub.event.facts[1].id = "winners";
    return applyCorrection(applyCorrection(stub, { factId: "teams", value: teams }), { factId: "winners", value: winners });
  }
  const remove = (stub, target) => plan(stub, "remove " + target).actions.filter(a => a.type === "set_fact");
  for (const teams of ["(Red) vs Blue", "Winners: Red", "Win (Red)"]) {
    const stub = answers(teams, "Blue");
    assert.deepEqual(remove(stub, "winners"), [{ type: "set_fact", field: "unkeep", value: "winners" }]);
    assert.deepEqual(remove(stub, "window"), []);
    assert.deepEqual(remove(stub, "blue"), [{ type: "set_fact", field: "unkeep", value: "winners" }]);
  }
  assert.deepEqual(remove(answers("Blue (home)", "Blue: away"), "blue"), []);
  assert.deepEqual(remove(answers("A (home)", "Blue"), "a"), []);
});

test("a redundant fact command clears the venue prompt without proposing a venue", () => {
  const original = makeStub();
  const key = factKey(original.event.facts[1]);
  const hidden = setHidden(applyCorrection(original, { factId: key, value: "Sunny" }), key, true);
  const [ask] = plan(hidden, "change the venue").actions;
  assert.equal(ask.type, "ask_user");
  assert.equal(ask.field, "venue");
  const pending = { field: ask.field, question: ask.question };
  for (const message of ["remove weather", "please hide weather", "add teams"]) {
    assert.deepEqual(plan(hidden, message, pending).actions, []);
  }
});
