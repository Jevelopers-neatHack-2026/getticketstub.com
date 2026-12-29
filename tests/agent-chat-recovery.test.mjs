import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";
import "./analytics-hooks.mjs";

const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "https://studio.invalid" });
globalThis.window = dom.window;
globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement;
globalThis.SVGElement = window.SVGElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.scrollTo = () => {};
globalThis.fetch = () => assert.fail("Unexpected network request");

// Keep the real chat, native buttons, planner, control drawer and editor generation controller.
const mocks = new Map([
  ["../research/client", "export const planAgent = req => globalThis.plan(req), failureCopy = () => 'Unavailable';"],
  ["../generation/producers", "export const remixProducer = () => () => globalThis.produce();"],
  ["@/customer/landing/MotionContext", "export const useReducedMotion = () => true;"],
  ["@/customer/studio/feedback", "export const play = () => {}, haptic = () => {};"],
  ["@/customer/a11y/announce", "export const announce = () => {};"],
  ["@/customer/flows/events", "export const clock = () => 0, since = () => 0, flow = () => {}, storageFailure = () => {}, storageReason = () => 'unknown', errorCode = () => 'unknown', vibeOf = () => 'custom';"],
]);
registerHooks({
  resolve(specifier, context, next) {
    const source = specifier.endsWith(".module.css") ? "export default {};" : mocks.get(specifier);
    if (source) return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
    return next(specifier, context);
  },
});
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AgentChat } = await import("../src/customer/studio/agent/AgentChat.tsx");
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const { GenerationController } = await import("../src/customer/studio/generation/operations.ts");
const { newStub } = await import("../src/customer/studio/fixtures.ts");

const button = (name) => [...document.querySelectorAll("button")].find((b) => name.test(b.textContent));
const input = () => document.querySelector("input[autocomplete=off]");
const ask = async (value) => {
  await act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input(), value);
    input().dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await act(async () => button(/^Send$/).click());
};

// JSDOM doesn't synthesize Enter's default click. Model that native activation only if not prevented.
function enter(target) {
  assert.equal(target.type, "button");
  target.focus();
  assert.equal(document.activeElement, target);
  if (target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))) {
    target.click();
  }
  target.dispatchEvent(new window.KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
}

async function studio(t) {
  window.localStorage.clear();
  window.sessionStorage.clear();
  const root = createRoot(document.getElementById("root"));
  const stub = newStub({ type: "generic", title: "Fixture", dateISO: "2026-01-02", venue: "Room", facts: [] }, "project");
  stub.versions[0].art.seed = 10;
  const edits = [], turns = [], runs = [];
  const planner = { reply: (req) => ({ ...planDemo(req), provenance: "rules" }) };
  globalThis.plan = async (req) => {
    turns.push(req);
    return planner.reply(req);
  };
  globalThis.produce = () => {
    const run = Promise.withResolvers();
    runs.push(run);
    return run.promise;
  };
  let current = stub, generation;
  const commit = (next) => { edits.push(next); current = next; render(); return true; };
  const render = (props = {}) => root.render(createElement(AgentChat, { stub: current, onChange: commit, generation, ...props }));
  const mount = async (project = stub) => {
    await act(() => root.render(null));
    generation?.detach();
    current = project;
    generation = new GenerationController({ current: () => current, revision: () => edits.length, commit, isGone: () => false }, window.localStorage);
    generation.attach();
    await act(() => render());
    return generation;
  };
  t.after(async () => {
    await act(() => root.unmount());
    generation.detach();
  });
  await mount();
  const select = (version) => act(() => {
    current = { ...current, versions: [...current.versions, version], currentVersionId: version.id };
    render();
  });
  return { stub, edits, turns, runs, mount, render, planner, select, commit };
}

test("a pending review follows only this project, selected version and tab; Enter applies an answer once", async (t) => {
  const { stub, edits, turns, runs, mount } = await studio(t);
  await ask("change the date");
  assert.match(document.body.textContent, /Which date was it/);
  const storage = window.sessionStorage;
  assert.equal(storage.length, 1);
  const key = storage.key(0);
  const saved = storage.getItem(key);
  assert.deepEqual(JSON.parse(saved), { createdAt: stub.createdAt, versionId: stub.currentVersionId, field: "date" });
  for (const project of [{ ...stub, id: "other" }, { ...stub, createdAt: "2025-01-01T00:00:00.000Z" },
    { ...stub, versions: [{ ...stub.versions[0], id: "next" }], currentVersionId: "next" }]) {
    await mount(project);
    assert.doesNotMatch(document.body.textContent, /Which date was it/);
  }
  storage.clear(); // Fresh tab session, same project.
  await mount();
  assert.doesNotMatch(document.body.textContent, /Which date was it/);
  storage.setItem(key, saved);
  await mount();
  assert.match(document.getElementById(input().getAttribute("aria-describedby")).textContent, /Which date was it/);
  assert.equal(turns.length, 1);
  assert.equal(button(/^Apply/), undefined);
  await ask("2026-02-03");
  assert.equal(turns.at(-1).pending.field, "date");
  assert.equal(storage.getItem(key), null);
  assert.equal(edits.length, 0);
  const apply = button(/^Apply /);
  await act(async () => { enter(apply); apply.click(); });
  assert.equal(edits.length, 1);
  assert.equal(edits[0].event.dateISO, "2026-02-03");
  assert.equal(turns.filter((req) => !req.message).length, 1);
  await mount(edits[0]);
  assert.equal(edits.length, 1);
  assert.equal(turns.length, 3);
  assert.equal(runs.length, 0);
  assert.doesNotMatch(document.body.textContent, /Which date was it|2026-02-03|Applied/);
});

test("untrusted or unavailable storage cannot supply an action, question text or status", async (t) => {
  const { edits, turns, runs, mount } = await studio(t);
  await ask("change the date");
  const storage = window.sessionStorage;
  const key = storage.key(0);
  const record = JSON.parse(storage.getItem(key));
  storage.setItem(key, JSON.stringify({ ...record, field: "constructor", question: "Stored text", status: "Applied", actions: [{ type: "remix_art" }] }));
  await mount();
  assert.doesNotMatch(document.body.textContent, /Pending review|Stored text|Applied/);
  assert.deepEqual([edits.length, turns.length, runs.length], [0, 1, 0]);
  t.mock.getter(window, "sessionStorage", () => { throw new Error("Unavailable"); });
  await mount();
  await ask("change the venue");
  await ask("Fixture room");
  assert.equal(turns.at(-1).pending.field, "venue");
  assert.ok(button(/^Apply /));
  assert.equal(edits.length, 0);
});

test("a stale turn cannot replace a newer question or restore proposals, free text or live responses", async (t) => {
  const { edits, runs, mount, render, stub, planner } = await studio(t);
  const old = Promise.withResolvers();
  const plan = planner.reply;
  planner.reply = () => old.promise;
  await ask("old turn");
  await mount();
  planner.reply = plan;
  await ask("change the venue");
  await act(async () => old.resolve({ reply: "Old question", actions: [{ type: "ask_user", field: "date", question: "When?" }, { type: "remix_art" }], provenance: "rules" }));
  await mount();
  assert.match(document.body.textContent, /Where was it/);
  assert.equal(button(/^Apply/), undefined);
  const late = Promise.withResolvers();
  planner.reply = () => late.promise;
  await ask("new turn");
  await act(() => render({ controlSchema: {} }));
  await act(async () => late.resolve({ reply: "Stale proposal", actions: [{ type: "remix_art" }], provenance: "rules" }));
  assert.doesNotMatch(document.body.textContent, /Stale proposal|Where was it/);
  await mount(stub);
  planner.reply = () => ({ reply: "Private reply", actions: [{ type: "ask_user", field: "title", question: "Private question?" }], provenance: "live" });
  await ask("Private answer");
  await mount();
  assert.equal(window.sessionStorage.length, 0);
  assert.doesNotMatch(document.body.textContent, /Private|Pending review/);
  assert.deepEqual([edits.length, runs.length], [0, 0]);
});

for (const [request, actions] of [
  ["remix the art", ["remix_art"]],
  ["switch to letterpress", ["set_style"]],
  ["switch to letterpress and remix the art", ["set_style", "remix_art"]],
]) {
  for (const reload of [false, true]) {
    test(`a mixed plan keeps its date question after ${request}${reload ? " and reload" : ""}`, async (t) => {
      const { stub, edits, turns, runs, mount } = await studio(t);
      await ask(`Change the date and ${request}`);
      assert.match(document.body.textContent, /Which date was it/);
      await act(async () => enter(button(actions.length > 1 ? /^Apply all/ : /^Apply /)));
      if (actions.includes("remix_art")) {
        await act(async () => runs[0].resolve({ art: { ...stub.versions[0].art, seed: 20 } }));
      }
      const applied = edits.at(-1);
      assert.notEqual(applied.currentVersionId, stub.currentVersionId);
      assert.deepEqual(turns[1].results.map((r) => [r.action.type, r.status]), actions.map((type) => [type, "applied"]));
      if (reload) {
        const storage = window.sessionStorage;
        assert.deepEqual(JSON.parse(storage.getItem(storage.key(0))), {
          createdAt: stub.createdAt, versionId: applied.currentVersionId, field: "date",
        });
        await mount(applied);
        assert.match(document.body.textContent, /Pending review: Which date was it/);
        assert.equal(button(/^Apply/), undefined);
        assert.equal(turns.length, 2);
      }
      await ask("2026-02-03");
      assert.equal(turns.at(-1).pending?.field, "date");
      assert.equal(edits.length, actions.length);
      await act(async () => enter(button(/^Apply /)));
      assert.equal(edits.at(-1).event.dateISO, "2026-02-03");
      assert.equal(edits.at(-1).currentVersionId, applied.currentVersionId);
      assert.equal(runs.length, actions.includes("remix_art") ? 1 : 0);
    });
  }
}

for (const change of ["selection", "owner", "question"]) {
  test(`a stale style proposal cannot carry a question after a change of ${change}`, async (t) => {
    const { stub, edits, turns, select, render, mount } = await studio(t);
    await ask("Change the date and switch to letterpress");
    if (change === "selection") await select({ ...stub.versions[0], id: "another" });
    if (change === "owner") {
      await act(() => render({ controlEnvelope: {} }));
      await act(() => render()); // Local storage is enabled again, but this is a new control owner.
    }
    if (change === "question") await ask("Change the venue");
    await act(async () => enter(button(/^Apply /)));
    assert.notEqual(edits[0].currentVersionId, stub.currentVersionId);
    await mount(edits[0]);
    assert.doesNotMatch(document.body.textContent, /Pending review/);
    await ask("2026-02-03");
    assert.equal(turns.at(-1).pending, undefined);
  });
}

test("a live mixed plan retains its question only in memory after procedural art", async (t) => {
  const { stub, edits, turns, runs, planner } = await studio(t);
  const rules = planner.reply;
  planner.reply = (req) => req.message === "review" ? { provenance: "live", reply: "Review", actions: [
    { type: "remix_art", procedural: true }, { type: "ask_user", field: "date", question: "When?" },
  ] } : rules(req);
  await ask("review");
  await act(async () => enter(button(/^Apply /)));
  assert.notEqual(edits[0].currentVersionId, stub.currentVersionId);
  assert.equal(runs.length, 0);
  assert.equal(window.sessionStorage.length, 0);
  await ask("2026-02-03");
  assert.equal(turns.at(-1).pending?.field, "date");
});

test("a mixed plan never carries its question across an external selection", async (t) => {
  const { stub, edits, runs, turns, select, mount } = await studio(t);
  await ask("Change the date and remix the art");
  await select({ ...stub.versions[0], id: "another" });
  await act(() => enter(button(/^Apply /)));
  await act(async () => runs[0].resolve({ art: { ...stub.versions[0].art, seed: 20 } }));
  assert.equal(turns[1].results[0].status, "applied");
  await mount(edits[0]);
  assert.doesNotMatch(document.body.textContent, /Pending review/);
  await ask("2026-02-03");
  assert.equal(turns.at(-1).pending, undefined);
});

test("a changed control owner stops a mixed plan after remix without migrating its review", async (t) => {
  const { stub, edits, turns, runs, render, mount } = await studio(t);
  await ask("Change the date and remix the art");
  await act(() => enter(button(/^Apply /)));
  await act(() => render({ controlSchema: {} }));
  await act(async () => runs[0].resolve({ art: { ...stub.versions[0].art, seed: 20 } }));
  assert.deepEqual([edits.length, turns.length], [1, 1]);
  await mount(edits[0]);
  assert.doesNotMatch(document.body.textContent, /Pending review/);
});

test("applying an older remix cannot move a newer question to its version", async (t) => {
  const { stub, runs, turns } = await studio(t);
  await ask("Change the date and remix the art");
  await ask("Change the venue");
  assert.match(document.body.textContent, /Where was it/);
  await act(() => enter(button(/^Apply /)));
  await act(async () => runs[0].resolve({ art: { ...stub.versions[0].art, seed: 20 } }));
  await ask("Fixture room");
  assert.equal(turns.at(-1).pending, undefined);
});

for (const withSubtitle of [false, true]) {
  test(`a successful remix${withSubtitle ? " then subtitle" : ""} keeps its new version and follow-up review across reload`, async (t) => {
    const { stub, edits, turns, runs, mount, planner } = await studio(t);
    const followUp = Promise.withResolvers();
    const actions = [{ type: "remix_art" }];
    if (withSubtitle) actions.push({ type: "set_text", field: "subtitle", value: "Encore" });
    planner.reply = (req) => req.results ? followUp.promise : { provenance: "rules", reply: "Review", actions };
    await ask("review");
    await act(() => enter(button(withSubtitle ? /^Apply all/ : /^Apply /)));
    // Let generation and the Apply continuation run in one batch before React renders the new prop.
    await act(async () => {
      runs[0].resolve({ art: { ...stub.versions[0].art, seed: 20 } });
      await new Promise(setImmediate);
    });
    const remixed = edits[0], final = edits.at(-1);
    assert.notEqual(remixed.currentVersionId, stub.currentVersionId);
    assert.equal(final.currentVersionId, remixed.currentVersionId);
    if (withSubtitle) assert.equal(final.event.subtitle, "Encore");
    assert.equal(turns[1].state.versions, 2);
    assert.deepEqual(turns[1].results.map((r) => r.status), actions.map(() => "applied"));
    await act(async () => followUp.resolve({ provenance: "rules", reply: "Check the venue", actions: [
      { type: "ask_user", field: "venue", question: "Where was it?" },
    ] }));
    assert.match(document.body.textContent, /Check the venue/);
    await mount(final);
    assert.match(document.body.textContent, /Where was it/);
    assert.deepEqual([edits.length, runs.length, turns.length], [actions.length, 1, 2]);
  });
}

test("an intervening edit after remix commit stops the batch even on the same version", async (t) => {
  const { stub, edits, runs, turns, mount, planner, commit } = await studio(t);
  const generation = await mount();
  planner.reply = () => ({ provenance: "rules", reply: "Review", actions: [
    { type: "remix_art" }, { type: "set_text", field: "subtitle", value: "Old proposal" },
  ] });
  await ask("review");
  await act(() => enter(button(/^Apply all/)));
  const unsubscribe = generation.subscribe(() => {
    if (generation.get(stub.id).phase !== "applied") return;
    unsubscribe();
    const next = edits[0];
    commit({ ...next, event: { ...next.event, subtitle: "New edit" } });
  });
  await act(async () => runs[0].resolve({ art: { ...stub.versions[0].art, seed: 20 } }));
  assert.deepEqual([edits.length, runs.length, turns.length], [2, 1, 1]);
  assert.equal(edits.at(-1).event.subtitle, "New edit");
});

test("reload interrupts a pending Apply all; late art cannot advance the batch or replay Regenerate", async (t) => {
  const { stub, edits, runs, turns, mount, planner } = await studio(t);
  planner.reply = () => ({ provenance: "rules", reply: "Review changes", actions: [
    { type: "remix_art" }, { type: "set_finish", finish: "matte" }, { type: "ask_user", field: "venue", question: "Where was it?" },
  ] });
  await ask("review");
  const all = button(/^Apply all/);
  await act(() => { enter(all); all.click(); });
  assert.equal(runs.length, 1);
  const generation = await mount();
  assert.match(document.body.textContent, /Where was it/);
  await act(() => button(/^Design controls$/).click());
  assert.equal(generation.get(stub.id).phase, "interrupted");
  assert.ok(document.querySelector('[data-generation-phase="interrupted"]'), document.body.textContent);
  assert.ok(button(/^Regenerate art$/));
  await act(() => runs[0].resolve({ art: stub.versions[0].art }));
  assert.deepEqual([edits.length, runs.length, turns.length], [0, 1, 1]);
  assert.equal(generation.get(stub.id).phase, "interrupted");
});

test("a changed selection holds stale art for review without committing the next action", async (t) => {
  const { stub, edits, runs, turns, mount, planner, select } = await studio(t);
  const generation = await mount();
  planner.reply = () => ({ provenance: "rules", reply: "Review", actions: [
    { type: "remix_art" }, { type: "set_finish", finish: "matte" },
  ] });
  await ask("review");
  await act(() => enter(button(/^Apply all/)));
  // Simulate the editor selecting a different version during generation.
  await select({ ...stub.versions[0], id: "another" });
  await act(async () => runs[0].resolve({ art: { ...stub.versions[0].art, seed: 20 } }));
  assert.equal(generation.get(stub.id).phase, "ready");
  assert.match(document.body.textContent, /Not applied/);
  assert.deepEqual([edits.length, runs.length, turns.length], [0, 1, 1]);
});

test("canceling an explicit Regenerate ignores a late result and reopening never retries", async (t) => {
  const { stub, edits, runs, mount } = await studio(t);
  await act(() => button(/^Design controls$/).click());
  await act(() => enter(button(/^Regenerate art$/)));
  await act(async () => button(/^Cancel generation$/).click());
  await act(() => runs[0].resolve({ art: stub.versions[0].art }));
  assert.ok(document.querySelector('[data-generation-phase="canceled"]'));
  await mount();
  await act(() => button(/^Design controls$/).click());
  assert.equal(runs.length, 1);
  assert.equal(edits.length, 0);
  assert.equal(button(/^Retry generation$/), undefined);
});
