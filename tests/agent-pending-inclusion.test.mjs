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
const { AgentNotes } = await import("../src/customer/studio/agent/AgentNotes.tsx");
const { applyToStub, eligibleWeather, remixResult, resultAnnouncement, resultLabel } = await import("../src/customer/studio/agent/apply.ts");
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
  const req = { schema: AGENT_SCHEMA, state: summarize(stub, message), message, pending };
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

const renderNotes = stub => renderToStaticMarkup(createElement(AgentNotes, {
  stub, generation: { version: () => 0, get: () => null }, variant: "pin",
}));

for (const target of ["correction", "fact"]) {
  test(`chat and notes leave a malformed pending ${target} value unattributed and ineligible`, () => {
    for (const value of [null, 42, {}, undefined]) {
      const stub = answer(makeStub());
      stub.event.facts.pop(); // Only the malformed row can supply the pending source mark.
      if (target === "correction") stub.corrections[0].corrected.value = value;
      else stub.event.facts[0].value = value;
      for (const html of [render(stub), renderNotes(stub)]) {
        assert.match(html, />Not known yet</);
        assert.doesNotMatch(html, /Entered by you|Your answer|(?:Add to|Remove from) stub: Red vs Blue/);
      }
      const [teams] = summarize(stub).facts;
      assert.equal(teams.eligible, false);
      assert.equal(teams.kept, false);
      if (target === "fact") assert.equal(teams.value, "");
    }
  });
}

test("notes skip malformed non-pending facts when suggesting additions", () => {
  const stub = makeStub();
  Object.assign(stub.event.facts[0], { provenance: "live", value: 42, confidence: 1 });
  assert.doesNotMatch(renderNotes(stub), /Teams/);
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

for (const field of ["unkeep", "keep"]) test(`fact commands to ${field} with exclusions direct customers to the row controls`, () => {
  const stub = makeStub();
  stub.event.facts[1].id = "winners";
  const answered = applyCorrection(applyCorrection(stub, { factId: "teams", value: "Red" }), { factId: "winners", value: "Blue" });
  const adding = field === "keep";
  const shown = adding ? setHidden(answered, "facts", true) : answered;
  const messages = adding
    ? ["add Red, not winners", "include Red without winners", "print Red except for winners", "please do not add winners"]
    : ["remove Red, not the winners", "remove Red rather than winners", "remove Red but keep winners", "don't remove winners"];
  for (const message of messages) {
    for (const pending of [undefined, { field: "venue", question: "Where was it?" }]) {
      const result = plan(shown, message, pending);
      assert.deepEqual(result.actions, [], message);
      assert.match(result.reply, /individual row controls/i, message);
    }
  }
  assert.deepEqual(plan(shown, adding ? "add Red" : "remove Red").actions, [{ type: "set_fact", field, value: "teams" }]);
  const rows = shown.event.facts;
  rows.splice(1, 0, ...Array.from({ length: 11 }, (_, i) => ({
    ...rows[0], label: "Extra", id: "extra-" + i, clientEntityKey: "ce_extra" + i,
  })));
  assert.equal(summarize(shown, messages[0]).facts.some(f => f.id === "winners"), false);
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
  const stub = makeStub();
  stub.event.facts[0].id = "without-a-score";
  assert.deepEqual(remove(answer(stub), "without-a-score"), [{ type: "set_fact", field: "unkeep", value: "without-a-score" }]);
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

test("a weather command after a venue question needs individual controls for duplicate rows", () => {
  const stub = makeStub();
  const weather = stub.event.facts[1];
  stub.event.facts.push({ ...weather, clientEntityKey: "ce_second" });
  const answered = applyCorrection(stub, { factId: factKey(weather), value: "Sunny" });
  assert.equal(summarize(answered).facts.some(f => f.id === "weather"), false);
  const [ask] = plan(answered, "change the venue").actions;
  assert.equal(ask.field, "venue");
  const pending = { field: ask.field, question: ask.question };
  for (const message of ["remove weather", "please hide the weather", "drop weather", "unkeep weather", "remove rain", "hide temperature"]) {
    const result = plan(answered, message, pending);
    assert.deepEqual(result.actions, []);
    assert.match(result.reply, /individual.*row/i);
  }
  // An unrelated answer with a matching label must not become the target.
  const collision = applyCorrection(answered, { factId: "teams", value: "Weather" });
  assert.deepEqual(plan(collision, "remove weather", pending).actions, []);
  assert.deepEqual(plan(answered, "Weather Hall", pending).actions, [{ type: "set_fact", field: "venue", value: "Weather Hall" }]);
});

test("answered weather and correction refusals coexist with remix reporting", () => {
  const original = makeStub();
  const weather = applyCorrection(original, { factId: factKey(original.event.facts[1]), value: "Sunny" });
  assert.equal(eligibleWeather(weather)?.value, "Sunny");
  const removed = act(weather, "unkeep", "weather");
  assert.equal(removed.ok, true);
  const duplicate = { id: "venue", label: "Venue", value: "Other hall", source: "fixture", confidence: 1, provenance: "live", clientEntityKey: "ce_other" };
  const ambiguous = { ...removed.stub, event: { ...removed.stub.event, facts: [...removed.stub.event.facts, { ...duplicate, value: "Hall", clientEntityKey: "ce_first" }, duplicate] } };
  assert.deepEqual(applyToStub(ambiguous, { type: "set_fact", field: "venue", value: "Arena" }), { ok: false, code: "not_found" });
  const remix = remixResult({ started: true, op: { phase: "interrupted", code: "commit_unknown" } });
  assert.equal(resultLabel(remix), "Outcome unknown");
  assert.equal(resultAnnouncement([{ action: { type: "remix_art" }, ...remix }]), "0 changes confirmed. Art remix outcome unknown.");
});

test("from print is a destination and conflicting instructions cannot reveal weather", () => {
  const original = makeStub();
  const key = factKey(original.event.facts[1]);
  const visible = applyCorrection(original, { factId: key, value: "Sunny" });
  const removed = act(visible, "unkeep", "weather").stub;
  const hidden = setHidden(visible, key, true);
  for (const stub of [visible, removed, hidden]) {
    for (const message of ["remove weather from print", "please hide weather from the print", "drop weather from my print"]) {
      assert.deepEqual(plan(stub, message).actions, stub === visible ? [{ type: "set_fact", field: "unkeep", value: "weather" }] : []);
    }
    for (const message of ["remove or print weather", "keep and hide weather", "don't print weather", "weather from print"]) {
      assert.deepEqual(plan(stub, message).actions, []);
    }
  }
  for (const message of ["please print weather", "I want to print weather", "add weather to print"]) {
    assert.deepEqual(plan(hidden, message).actions, [{ type: "set_fact", field: "keep", value: "weather" }]);
  }
});

for (const value of ["Teams: Red", "Red"]) {
  test(`duplicate teams cannot target the answer "${value}" or fill a pending question`, () => {
    const stub = makeStub();
    stub.event.facts[1].id = "winners";
    stub.event.facts.push({ ...stub.event.facts[0], clientEntityKey: "ce_second" });
    const answered = applyCorrection(stub, { factId: "winners", value });
    const [ask] = plan(answered, "change the venue").actions;
    const pending = { field: ask.field, question: ask.question };
    for (const message of ["remove teams", "please hide the TEAMS from print", "add teams"]) {
      for (const question of [pending, undefined]) {
        const result = plan(answered, message, question);
        assert.deepEqual(result.actions, []);
        assert.match(result.reply, /individual row controls/i);
      }
    }
    assert.deepEqual(plan(answered, "Teams Hall", pending).actions, [{ type: "set_fact", field: "venue", value: "Teams Hall" }]);
    assert.deepEqual(plan(answered, "remove winners", pending).actions, [{ type: "set_fact", field: "unkeep", value: "winners" }]);
  });
}

test("ambiguous source IDs are bounded and cannot carry local keys or malformed IDs", () => {
  const stub = makeStub();
  const ids = ["ce_local", "bad.id", ...Array.from({ length: 15 }, (_, i) => "team-" + i)];
  stub.event.facts = ids.flatMap(id => [0, 1].map(() => ({ ...stub.event.facts[0], id })));
  const state = summarize(stub);
  assert.deepEqual(state.ambiguousFactIds, ids.slice(2, 14));
  const message = "remove team-14";
  assert.deepEqual(summarize(stub, message).ambiguousFactIds, ["team-14"]);
  assert.equal(parseRequest({ schema: AGENT_SCHEMA, state: { ...state, ambiguousFactLabel: "Teams" }, message }).ok, false);
  for (const ambiguousFactIds of ["teams", [null], ["ce_local"], ["bad.id"], ids.slice(2)]) {
    assert.equal(parseRequest({ schema: AGENT_SCHEMA, state: { ...state, ambiguousFactIds }, message }).ok, false);
  }
});

test("weather aliases select weather before matching answer labels in both directions", () => {
  for (const alias of ["rain", "temperature"]) {
    const teams = applyCorrection(makeStub(), { factId: "teams", value: alias });
    const stub = applyCorrection(teams, { factId: "weather", value: "Clear skies" });
    for (const [verb, field] of [["remove", "unkeep"], ["add", "keep"]]) {
      for (const row of stub.event.facts) row.kept = verb === "remove";
      assert.deepEqual(plan(stub, verb + " " + alias).actions, [{ type: "set_fact", field, value: "weather" }]);
    }
    stub.event.facts.push({ ...stub.event.facts[0], id: alias, clientEntityKey: "ce_alias", provenance: "live" });
    assert.deepEqual(plan(stub, "add " + alias).actions, [{ type: "set_fact", field: "keep", value: alias }]);
  }
});

test("explicit IDs and weather aliases beyond the summary limit outrank labels and pending prompts", () => {
  for (const [id, target] of [["teams", "teams"], ["weather", "rain"]]) {
    for (const label of [target, "Red"]) {
      const stub = makeStub();
      stub.event.facts[0].id = "winners";
      stub.event.facts[1].id = id;
      const first = applyCorrection(stub, { factId: "winners", value: label });
      const answered = applyCorrection(first, { factId: id, value: "Blue" });
      const rows = answered.event.facts;
      rows.splice(1, 0, ...Array.from({ length: 11 }, (_, i) => ({ ...rows[0], label: "Extra", id: "extra-" + i, clientEntityKey: "ce_extra" + i })));
      const message = "remove " + target.toUpperCase();
      const pending = { field: "venue", question: "Where?" };
      assert.deepEqual(plan(answered, message, pending).actions, [{ type: "set_fact", field: "unkeep", value: id }]);
      assert.equal(summarize(answered, message).facts.length, 12);
      rows.at(-1).kept = false;
      assert.deepEqual(plan(answered, message, pending).actions, []);
    }
  }
});

test("IDs before a command cannot crowd its target out of the summary", () => {
  const stub = answer(makeStub());
  const rows = stub.event.facts;
  const ids = Array.from({ length: 13 }, (_, i) => "extra-" + i);
  rows.unshift(...ids.map(id => ({ ...rows[1], id, clientEntityKey: "ce_" + id })));
  const message = ids.join(" ") + ", remove teams";
  assert.deepEqual(plan(stub, message, { field: "venue", question: "Where?" }).actions,
    [{ type: "set_fact", field: "unkeep", value: "teams" }]);
});

for (const firstLabel of ["Blue", "Red"]) {
  test(`row 13 label with ${firstLabel} first resolves before the summary limit and a pending venue`, () => {
    const stub = makeStub();
    stub.event.facts[0].id = "winners";
    stub.event.facts[1].id = "teams";
    const first = applyCorrection(stub, { factId: "winners", value: firstLabel });
    const answered = applyCorrection(first, { factId: "teams", value: "Blue United (home)" });
    const rows = answered.event.facts;
    rows.splice(1, 0, ...Array.from({ length: 11 }, (_, i) => ({
      ...rows[0], id: "extra-" + i, label: "Extra", clientEntityKey: "ce_extra" + i,
    })));
    const pending = { field: "venue", question: "Where?" };
    for (const [verb, field] of [["Remove", "unkeep"], ["Add", "keep"]]) {
      for (const row of rows) row.kept = field === "unkeep";
      const message = verb + " Blue United";
      assert.equal(summarize(answered, message).facts.length, 12);
      for (const question of [pending, undefined]) {
        const result = plan(answered, message, question);
        if (firstLabel === "Blue") {
          assert.deepEqual(result.actions, []);
          assert.match(result.reply, /individual row controls/i);
        } else {
          assert.deepEqual(result.actions, [{ type: "set_fact", field, value: "teams" }]);
        }
      }
    }
  });
}

test("a label on a repeated source cannot target a shorter label or fill a venue", () => {
  const stub = makeStub();
  const rows = stub.event.facts;
  rows[1].label = "Blue United";
  rows.push({ ...rows[1], clientEntityKey: "ce_second", label: "Other" });
  const message = "Remove Blue United";
  for (const value of ["Blue", "Red"]) {
    const current = applyCorrection(stub, { factId: "teams", value });
    const result = plan(current, message, { field: "venue", question: "Where?" });
    assert.deepEqual(result.actions, []);
    assert.match(result.reply, /individual row controls/i);
    assert.equal(JSON.stringify(summarize(current, message)).includes("Blue United"), false);
  }
});

test("an unavailable row with a malformed label cannot block a valid label command", () => {
  const stub = answer(makeStub());
  stub.event.facts.push({ ...stub.event.facts[1], id: "ce_local", label: 42 });
  assert.deepEqual(plan(stub, "Remove Red vs Blue").actions, [{ type: "set_fact", field: "unkeep", value: "teams" }]);
});

test("displayed fact labels containing core field words remain removal commands", () => {
  for (const label of ["Date Night", "Venue Memories", "Title Card", "Subtitle Story"]) {
    const stub = applyCorrection(makeStub(), { factId: "teams", value: label });
    for (const pending of [undefined, { field: "venue", question: "Where was it?" }]) {
      assert.deepEqual(plan(stub, `remove ${label}`, pending).actions, [{ type: "set_fact", field: "unkeep", value: "teams" }]);
    }
  }
});

test("ambiguous labels containing core fields never propose a core edit", () => {
  for (const field of ["venue", "date", "title", "subtitle"]) {
    const stub = makeStub();
    stub.event.facts = ["first", "second"].map(id => ({ ...stub.event.facts[0], id, label: `${field} history` }));
    const message = `remove ${field} history as well`;
    assert.equal(summarize(stub, message).ambiguousFactLabel, true);
    for (const pending of [undefined, { field: "venue", question: "Where?" }]) {
      const result = plan(stub, message, pending);
      assert.deepEqual(result.actions, []);
      assert.match(result.reply, /individual row controls/i);
    }
  }
});
