import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import "./analytics-hooks.mjs";

// Run AgentChat's initial-message effect with in-memory hooks and the local planner.
const hooks = `
  export const useRef = current => ({ current });
  export const useId = () => "chat";
  export const useLayoutEffect = () => {};
  export const useEffect = effect => effect();
  export const messages = [];
  export function useState(initial) {
    const state = typeof initial === "function" ? initial() : initial;
    return [state, update => {
      if (Array.isArray(state)) messages.push(update(state).at(-1));
    }];
  }
`;
const client = `
  export const failureCopy = () => "failed";
  export const requests = [];
  export async function planAgent(request) { requests.push(request); return plan(request); }
  let plan;
  export function setPlanner(fn) { plan = fn; }
`;
const moduleUrl = source => "data:text/javascript," + encodeURIComponent(source);
registerHooks({
  resolve(name, context, next) {
    if (name.endsWith(".module.css")) return { shortCircuit: true, url: moduleUrl("export default {}") };
    if (context.parentURL?.endsWith("/AgentChat.tsx")) {
      if (name === "react") return { shortCircuit: true, url: moduleUrl(hooks) };
      if (name === "../research/client") return { shortCircuit: true, url: moduleUrl(client) };
    }
    return next(name, context);
  },
});
const { messages } = await import(moduleUrl(hooks));
const { requests, setPlanner } = await import(moduleUrl(client));
const { AgentChat } = await import("../src/customer/studio/agent/AgentChat.tsx");
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { applyCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const { setHidden } = await import("../src/customer/studio/editor/ops.ts");
const { isFactIncluded } = await import("../src/customer/studio/facts/inclusion.ts");
setPlanner(planDemo);

async function chat(initial, hidden) {
  messages.length = requests.length = 0;
  const original = newStub({ type: "generic", title: "Fixture", venue: "Hall", dateISO: "2026-10-10", facts: [
    { id: "weather", label: "Weather", value: "Pending", source: "Open-Meteo", confidence: 0, provenance: "pending" },
  ] }, "fixture");
  const answered = applyCorrection(original, { factId: "weather", value: "Clear skies" });
  let stub = setHidden(answered, answered.event.facts[0].clientEntityKey, hidden);
  AgentChat({ stub, initial, generation: {}, onChange(next) { stub = next; } });
  await Promise.resolve();
  return { stub, reply: messages.at(-1), included: isFactIncluded(stub, stub.event.facts[0]) };
}

for (const hidden of [true, false]) {
  test(`remove weather goes to the planner when hidden is ${hidden}`, async () => {
    const { reply, included } = await chat("remove weather", hidden);
    assert.equal(included, !hidden);
    assert.equal(requests[0]?.message, "remove weather");
    assert.deepEqual(reply.items?.map(i => i.action).filter(a => a.type === "set_fact") ?? [],
      hidden ? [] : [{ type: "set_fact", field: "unkeep", value: "weather" }]);
  });
}

test("add weather credits the customer and retains the lookup in history", async () => {
  const { stub, reply, included } = await chat("Add the weather", true);
  assert.equal(included, true);
  assert.equal(reply.text, "Added the weather: Clear skies. Source: your answer.");
  assert.equal(reply.provenance, "customer");
  assert.equal(stub.corrections[0].original.source, "Open-Meteo");
});

test("duplicate weather rows require individual controls in either order", async () => {
  const { stub } = await chat("Add the weather", true);
  const first = stub.event.facts[0];
  const second = { ...first, clientEntityKey: "ce-second", value: "Pending", provenance: "pending" };
  const pair = setHidden(setHidden({ ...stub, event: { ...stub.event, facts: [first, second] } },
    first.clientEntityKey, true), second.clientEntityKey, true);
  for (const sample of [pair, applyCorrection(pair, { factId: second.clientEntityKey, value: "Rain" })]) {
    for (const facts of [sample.event.facts, sample.event.facts.toReversed()]) {
      let changed = false;
      messages.length = 0;
      AgentChat({ stub: { ...sample, event: { ...sample.event, facts } }, initial: "Add the weather",
        generation: {}, onChange() { changed = true; } });
      await Promise.resolve();
      assert.equal(changed, false);
      assert.match(messages.at(-1).text, /individual.*row/i);
    }
  }
});

test("chat and notes credit the active answer and restore lookup marks on undo", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { AgentNotes } = await import("../src/customer/studio/agent/AgentNotes.tsx");
  const { undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { stub } = await chat("Add the weather", true);
  stub.event.facts[0].sourceUrl = "https://example.org/weather";
  const generation = { version: () => 0, get: () => null };
  for (const component of [AgentChat, AgentNotes]) {
    const render = stub => renderToStaticMarkup(createElement(component, { stub, generation, variant: "pin", skipQuestions: true }));
    const html = render(stub);
    assert.match(html, /Clear skies<span[^>]*aria-label="Entered by you"/);
    assert.match(html, />Entered by you</);
    if (component === AgentChat) assert.match(html, />Your answer</);
    assert.doesNotMatch(html, /Not known yet|Open-Meteo|example.org/);
    const undone = render(undoCorrection(stub, "weather"));
    assert.match(undone, />Not known yet</);
    assert.doesNotMatch(undone, /Entered by you|Clear skies/);
    if (component === AgentChat) assert.match(undone, /Open-Meteo/);
  }
});

test("a duplicate rain source takes priority over the add-weather shortcut", async () => {
  const { stub } = await chat("Add the weather", true);
  const first = stub.event.facts[0];
  const hidden = setHidden(stub, first.clientEntityKey, true);
  const rain = ["ce_one", "ce_two"].map(clientEntityKey => ({ ...first, id: "rain", clientEntityKey }));
  let changed = false;
  AgentChat({ stub: { ...hidden, event: { ...hidden.event, facts: [first, ...rain] } }, initial: "Add rain",
    generation: {}, onChange() { changed = true; } });
  await Promise.resolve();
  assert.equal(changed, false);
  assert.match(messages.at(-1).text, /individual row controls/i);
});
