import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// The stub, server-rendered for every edition: live Open-Meteo weather carries its CC BY credit wherever it shows (#48).
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".module.css")) return { url: "data:text/javascript,export default new Proxy({},{get:(_,k)=>String(k)})", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`${specifier}${ext}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts") || url.endsWith(".tsx")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        fileName: fileURLToPath(url),
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { EDITIONS } = await import("../src/customer/studio/types.ts");
const { toggleKept } = await import("../src/customer/studio/editor/ops.ts");
const { isFactIncluded, includedExtraFacts } = await import("../src/customer/studio/facts/inclusion.ts");
const { FactInclusion } = await import("../src/customer/studio/facts/FactsReview.tsx");
const { AgentChat } = await import("../src/customer/studio/agent/AgentChat.tsx");
const { AgentNotes } = await import("../src/customer/studio/agent/AgentNotes.tsx");

const mockGeneration = {
  subscribe: () => () => {},
  version: () => 0,
  get: () => null,
  start: async () => ({ started: false, op: { phase: "failed" } }),
};

test("AgentChat uses Add to stub / Remove from stub with truthful status and core-fact protection", () => {
  const facts = [
    { id: "venue", label: "Hall", value: "Hall", source: "ticket", confidence: 0.9, provenance: "simulated", kept: false },
    { id: "date", label: "12 Oct", value: "2024-10-12", source: "ticket", confidence: 0.6, alternatives: ["2024-10-12", "2024-10-11"], provenance: "simulated", kept: true },
    { id: "run", label: "Night 2 of 3", value: "Night 2 of 3", source: "setlist.fm", confidence: 0.95, provenance: "simulated", kept: true },
    { id: "opener", label: "Opener: Velvet Coast", value: "Velvet Coast", source: "setlist.fm", confidence: 0.85, provenance: "simulated", kept: false },
    { id: "weather", label: "17°C · rain", value: "17°C", source: "Open-Meteo", confidence: 0.9, provenance: "live", kept: true },
    { id: "teams", label: "Teams: pending", value: "pending", source: "event page", confidence: 0.3, provenance: "pending", kept: false },
  ];
  const stub = newStub(event(facts), "agent-chat-inclusion");
  stub.personal.hiddenFields = ["weather"];
  const html = renderToStaticMarkup(createElement(AgentChat, { stub, onChange() {}, generation: mockGeneration }));

  assert.doesNotMatch(html, /Keep on stub|>Kept</);
  assert.match(html, /Choose which extra facts appear on your stub/);
  assert.match(html, /1 extra fact selected/);

  // Core facts show Included by default with no inclusion button.
  assert.match(html, /Included by default/);
  assert.doesNotMatch(html, /Add to stub: Hall|Remove from stub: Hall|Add to stub: 12 Oct|Remove from stub: 12 Oct/);

  // Hidden core detail truthfully reports Core detail hidden or missing.
  const hiddenCore = structuredClone(stub);
  hiddenCore.personal.hiddenFields = ["venue", "weather"];
  const hiddenCoreHtml = renderToStaticMarkup(createElement(AgentChat, { stub: hiddenCore, onChange() {}, generation: mockGeneration }));
  assert.match(hiddenCoreHtml, /Core detail hidden or missing/);

  // Selected optional fact shows Selected for stub + Remove from stub with aria-describedby and no aria-pressed.
  assert.match(html, /Selected for stub/);
  assert.match(html, /aria-label="Remove from stub: Night 2 of 3" aria-describedby="[^"]+"/);
  assert.doesNotMatch(html, /aria-pressed="[^"]+"[^>]*aria-label="(?:Add to|Remove from) stub/);
  assert.doesNotMatch(html, /aria-label="(?:Add to|Remove from) stub:[^"]*"[^>]*aria-pressed=/);

  // Unselected and hidden optional facts both show Not selected + Add to stub.
  assert.match(html, /Not selected/);
  assert.match(html, /aria-label="Add to stub: Opener: Velvet Coast"/);
  assert.match(html, /aria-label="Add to stub: 17°C · rain"/);

  // Pending optional fact renders no inclusion toggle button.
  assert.match(html, /Pending/);
  assert.doesNotMatch(html, /Add to stub: Teams: pending|Remove from stub: Teams: pending/);

  // Toggling opener updates the selected extra fact count truthfully.
  const updated = toggleKept(stub, "opener");
  const updatedHtml = renderToStaticMarkup(createElement(AgentChat, { stub: updated, onChange() {}, generation: mockGeneration }));
  assert.match(updatedHtml, /2 extra facts selected/);
});

test("AgentNotes aligns intro summary with included extra facts and never prompts legacy Keep copy", () => {
  const facts = [
    { id: "venue", label: "Hall", value: "Hall", source: "ticket", confidence: 0.95, provenance: "simulated", kept: true },
    { id: "run", label: "Night 2 of 3", value: "Night 2 of 3", source: "setlist.fm", confidence: 0.95, provenance: "simulated", kept: true },
    { id: "weather", label: "17°C · rain", value: "17°C", source: "Open-Meteo", confidence: 0.95, provenance: "live", kept: true },
    { id: "opener", label: "Opener: Velvet Coast", value: "Velvet Coast", source: "setlist.fm", confidence: 0.95, provenance: "simulated", kept: false },
  ];
  const stub = newStub(event(facts), "agent-notes-inclusion");
  stub.personal.hiddenFields = ["weather"];
  const html = renderToStaticMarkup(createElement(AgentNotes, {
    stub,
    onChange() {},
    generation: mockGeneration,
    onAsk() {},
    onShowBack() {},
    variant: "card",
    skipQuestions: true,
  }));
  assert.match(html, /Night 2 of 3/);
  assert.doesNotMatch(html, /17°C · rain/);
  assert.doesNotMatch(html, /Keep it on the stub|Keep it/);
});

test("mixed confidence A/B/C preserves identity and source order on each face of every edition", () => {
  const facts = [
    { id: "A", label: "Alpha", confidence: .9 },
    { id: "B", label: "Beta", confidence: .5 },
    { id: "C", label: "Charlie", confidence: .95 },
  ].map((f) => ({ ...f, value: f.label, source: "fixture", provenance: "simulated", kept: true }));
  for (const edition of EDITIONS) {
    const stub = newStub(event(facts, { type: "generic", setlist: undefined }), "ordered");
    stub.versions[0].edition = edition;
    for (const side of ["front", "back"]) {
      const html = renderToStaticMarkup(createElement(StubView, { stub, still: side, onChipTap() {} }));
      const face = html.split(`class="face ${side}"`)[1].split(side === "front" ? 'class="face back"' : "</figure>")[0];
      assert.deepEqual([...face.matchAll(/data-fact-id="([^"]+)"/g)].map((m) => m[1]), stub.event.facts.map(f => f.clientEntityKey), `${edition}/${side}`);
      if (side === "front") assert.match(face, /aria-label="Unsure: Beta/);
    }
  }
});

test("inclusion actions agree with rendered faces and preserve uncertainty, source and history", () => {
  for (const confidence of [.5, .9]) for (const edition of EDITIONS) {
    let stub = newStub(event([weather({ confidence, kept: false })], { type: "generic", setlist: undefined }), "include");
    stub.versions[0].edition = edition;
    stub.personal.hiddenFields = ["weather", "facts"];
    const before = structuredClone(stub.event.facts[0]);
    const action = () => renderToStaticMarkup(createElement(FactInclusion, { stub, fact: stub.event.facts[0], onToggleFact() {} }));
    assert.match(action(), /Add to stub: 17/);
    assert.doesNotMatch(action(), /aria-pressed/);
    stub = toggleKept(stub, "weather");
    assert.equal(isFactIncluded(stub, stub.event.facts[0]), true);
    assert.equal(includedExtraFacts(stub).length, 1);
    assert.match(action(), /Remove from stub: 17/);
    assert.match(action(), /Selected for stub/);
    assert.match(renderToStaticMarkup(createElement(StubView, { stub })), /17°C|17°C/i);
    assert.deepEqual({ ...stub.event.facts[0], kept: false }, before);
    stub = toggleKept(stub, "weather");
    assert.equal(includedExtraFacts(stub).length, 0);
    assert.doesNotMatch(renderToStaticMarkup(createElement(StubView, { stub })), /17°C/);
  }
});

test("core details have no ineffective inclusion button or duplicate optional line", () => {
  const f = { id: "venue", label: "Venue fact label", value: "Hall", confidence: .9, source: "fixture", provenance: "simulated", kept: true };
  const stub = newStub(event([f]), "core");
  const html = renderToStaticMarkup(createElement(FactInclusion, { stub, fact: f, onToggleFact() {} }));
  assert.match(html, /Included by default/);
  assert.doesNotMatch(html, /<button/);
  assert.equal(toggleKept(stub, "venue"), stub);
  assert.doesNotMatch(renderToStaticMarkup(createElement(StubView, { stub })), /Venue fact label/);
});

const CREDIT = "Weather data by Open-Meteo.com";
const weather = (over = {}) => ({ id: "weather", label: "17°C · rain", value: "17.4°C max, 4 mm rain in Berlin", source: "Open-Meteo.com · place: GeoNames", sourceUrl: "https://open-meteo.com/", confidence: 0.9, provenance: "live", kept: true, ...over });
// A concert with a setlist: its back shows the setlist, not the facts, so only the front can carry weather.
const event = (facts, extra = {}) => ({ type: "concert", setlist: [{ title: "Opener" }], title: "Gig", dateISO: "2026-10-08", city: "Berlin", venue: "Hall", facts, ...extra });
const render = (ev, edition, flipped = false) => {
  const stub = newStub(ev, "credit");
  stub.versions[0].edition = edition;
  return renderToStaticMarkup(createElement(StubView, { stub, flipped }));
};
const count = (html) => html.split(CREDIT).length - 1;

test("every edition prints the credit right after the kept live weather on the front", () => {
  for (const edition of EDITIONS) {
    const html = render(event([weather()]), edition);
    assert.equal(count(html), 1, edition);
    // The hidden description names the facts first; the fact line is the last mention, and the credit follows it.
    const line = Math.max(html.lastIndexOf("17°C · rain"), html.lastIndexOf("17°C · RAIN"));
    assert.ok(line > html.indexOf("Facts on the stub"), `${edition}: found the fact line, not the description`);
    assert.ok(html.indexOf(CREDIT) > line, `${edition}: credit sits under the weather`);
  }
});

test("an unsure live weather chip also carries the credit", () => {
  assert.equal(count(render(event([weather({ confidence: 0.75, kept: true })]), "researched")), 1);
  assert.equal(count(render(event([weather({ confidence: 0.75, kept: false })]), "researched")), 0);
});

test("no credit without Open-Meteo weather on the stub: simulated, pending, hidden, or not kept", () => {
  for (const ev of [
    event([weather({ provenance: "simulated", source: "Open-Meteo" })]),
    event([weather({ provenance: "pending", label: "Weather: pending", confidence: 0.2, kept: false })]),
    event([weather({ kept: false })]),
    event([{ id: "venue", label: "Hall", value: "Hall", source: "event page", confidence: 0.9, provenance: "live", kept: true }]),
  ]) assert.equal(count(render(ev, "researched")), 0, JSON.stringify(ev.facts));
  const hidden = newStub(event([weather()]), "hidden");
  hidden.personal.hiddenFields = ["weather"];
  assert.equal(count(renderToStaticMarkup(createElement(StubView, { stub: hidden }))), 0);
});

test("a weather value the person corrected is not credited to Open-Meteo; a confirmation still is", async () => {
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const stub = newStub(event([weather()]), "corrected");
  const show = (st) => count(renderToStaticMarkup(createElement(StubView, { stub: st })));
  const corrected = applyCorrection(stub, { factId: "weather", value: "Sunny, 25°C", now: new Date("2026-10-11T12:00:00Z") });
  assert.equal(show(corrected), 0);
  const retyped = applyCorrection(corrected, { factId: "weather", value: weather().value });
  assert.equal(show(applyCorrection(retyped, { factId: "weather", value: weather().value })), 0);
  assert.equal(show(undoCorrection(corrected, "weather", new Date("2026-10-11T12:01:00Z"))), 1);
  assert.equal(show(applyCorrection(stub, { factId: "weather", value: weather().value })), 1);
});

test("the back's fact list credits the weather it lists, and not a programme", () => {
  const generic = { type: "generic", setlist: undefined };
  assert.equal(count(render(event([weather({ kept: false })], generic), "researched", true)), 0); // excluded from both faces
  assert.equal(count(render(event([weather()], generic), "researched", true)), 2); // and on the front once kept
  assert.equal(count(render(event([weather({ kept: false })], { ...generic, programme: ["Doors", "Encore"] }), "researched", true)), 0);
  // A full list gives up its last row to the credit instead of clipping it (portrait cap 9).
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `f${i}`, label: `Fact ${i}`, value: `Fact ${i}`, source: "event page", confidence: 0.9, provenance: "live", kept: true }));
  const html = render(event([weather(), ...many], generic), "researched", true).split('class="face back"')[1];
  assert.equal(count(html), 1);
  assert.ok(html.includes("Fact 6") && !html.includes("Fact 7"), "eight facts plus the credit");
  // Weather that would take the last row, with no room for its credit, stays off the back.
  const last = render(event([...many.slice(0, 8), weather()], generic), "researched", true).split('class="face back"')[1];
  assert.equal(count(last), 0);
  assert.ok(!last.includes("17°C · rain") && last.includes("Fact 7"), "eight facts, no uncredited weather");
});

test("early peer undo credits only the displayed research weather", async () => {
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const { ChipPopover } = await import("../src/customer/studio/editor/ChipPopover.tsx");
  const initial = newStub(event([weather()]), "peer-weather");
  const edited = applyCorrection(initial, { factId: "weather", value: "Sunny", now: new Date("2026-01-02") });
  const undone = undoCorrection(edited, "weather", new Date("2026-01-01"));
  const show = st => renderToStaticMarkup(createElement(StubView, { stub: st }));
  const popover = st => renderToStaticMarkup(ChipPopover({ stub: st, factId: "weather", onChange() {}, onToggleFact() {}, onClose() {} }).props.children);
  const stale = mergePeerStub({ ...edited, updatedAt: 2 }, { ...undone, updatedAt: 1 });
  const restored = mergePeerStub({ ...undone, updatedAt: 2 }, { ...edited, updatedAt: 1 });
  assert.equal(count(show(stale)), 0);
  assert.doesNotMatch(popover(stale), /Open-Meteo|data-p="live"/);
  assert.equal(count(show(restored)), 1);
  assert.match(popover(restored), /Open-Meteo/);
  const confirmed = applyCorrection(initial, { factId: "weather", value: weather().value, now: new Date("2026-01-02") });
  const confirmationUndone = undoCorrection(confirmed, "weather", new Date("2026-01-01"));
  assert.equal(count(show(confirmed)), 1);
  assert.equal(count(show(mergePeerStub({ ...confirmed, updatedAt: 2 }, { ...confirmationUndone, updatedAt: 1 }))), 1);
  const lowConfidence = newStub(event([weather({ confidence: 0.75 })], { type: "generic", setlist: undefined }), "peer-reconfirm");
  const first = applyCorrection(lowConfidence, { factId: "weather", value: weather().value, now: new Date("2026-01-02") });
  const cancelled = undoCorrection(first, "weather", new Date("2026-01-01"));
  const winning = mergePeerStub({ ...first, updatedAt: 2 }, { ...cancelled, updatedAt: 1 });
  const reconfirmed = applyCorrection(winning, { factId: "weather", value: weather().value, now: new Date("2026-01-03") });
  assert.equal(reconfirmed.corrections.at(-1).previousEditId, undefined);
  assert.deepEqual(show(reconfirmed).split('class="face back"').map(count), [1, 1]);
  const again = applyCorrection(reconfirmed, { factId: "weather", value: weather().value, now: new Date("2026-01-04") });
  assert.deepEqual(show(again).split('class="face back"').map(count), [1, 1]);
  const replacement = applyCorrection(first, { factId: "weather", value: "Sunny", now: new Date("2026-01-03") });
  const retyped = applyCorrection(replacement, { factId: "weather", value: weather().value, now: new Date("2026-01-04") });
  let allUndone = retyped;
  for (let i = 0; i < 3; i++) allUndone = undoCorrection(allUndone, "weather", new Date(`2026-01-0${5 + i}`));
  const staleReplacement = mergePeerStub({ ...retyped, updatedAt: 2 }, { ...allUndone, updatedAt: 1 });
  const reconfirmedReplacement = applyCorrection(staleReplacement, { factId: "weather", value: weather().value, now: new Date("2026-01-08") });
  assert.equal(reconfirmedReplacement.corrections.at(-1).previousEditId, undefined);
  assert.deepEqual(show(reconfirmedReplacement).split('class="face back"').map(count), [0, 0]);
});

test("both faces credit live weather through repeated legacy confirmations", async () => {
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  let stub = newStub(event([weather()], { type: "generic", setlist: undefined }), "legacy-confirmations");
  for (let i = 0; i < 2; i++) {
    stub = applyCorrection(stub, { factId: "weather", value: weather().value });
    delete stub.corrections.at(-1).researchStart;
    delete stub.corrections.at(-1).previousEditId;
  }
  const credits = stub => renderToStaticMarkup(createElement(StubView, { stub })).split('class="face back"').map(count);
  assert.deepEqual(credits(stub), [1, 1]);
  assert.deepEqual(credits(undoCorrection(stub, "weather")), [1, 1]);

  // A different observation from a peer cannot establish the displayed weather's origin.
  const conflicting = structuredClone(stub);
  conflicting.corrections[0].original.value = conflicting.corrections[0].corrected.value = "Sunny";
  assert.deepEqual(credits(conflicting), [0, 0]);
});

test("both faces credit a legacy weather confirmation restored by undoing a replacement", async () => {
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const initial = newStub(event([weather()], { type: "generic", setlist: undefined }), "legacy-confirm-replace");
  const legacy = (stub, value) => {
    const edited = applyCorrection(stub, { factId: "weather", value });
    delete edited.corrections.at(-1).researchStart;
    delete edited.corrections.at(-1).previousEditId;
    return edited;
  };
  const credits = stub => renderToStaticMarkup(createElement(StubView, { stub })).split('class="face back"').map(count);
  const confirmed = legacy(initial, weather().value);
  const replaced = legacy(confirmed, "Sunny");
  assert.deepEqual(credits(replaced), [0, 0]);
  const restored = undoCorrection(replaced, "weather");
  assert.deepEqual(restored.event.facts[0], confirmed.event.facts[0]);
  assert.deepEqual(credits(restored), [1, 1]);
  assert.deepEqual(credits({ ...restored, corrections: restored.corrections.toReversed() }), [1, 1]);
  assert.deepEqual(credits({ ...restored, event: replaced.event }), [0, 0]);
  assert.deepEqual(credits(undoCorrection(restored, "weather")), [1, 1]);

  const twice = legacy(confirmed, weather().value);
  const modernEdit = applyCorrection(twice, { factId: "weather", value: "Sunny" });
  assert.deepEqual(credits(undoCorrection(modernEdit, "weather")), [1, 1]);
  const retyped = legacy(legacy(twice, "Sunny"), weather().value);
  assert.deepEqual(credits(retyped), [0, 0]);
  const partial = undoCorrection(retyped, "weather");
  assert.deepEqual(credits(partial), [0, 0]);
  assert.deepEqual(credits(undoCorrection(partial, "weather")), [1, 1]);

  const mismatched = structuredClone(restored);
  mismatched.corrections.at(-1).corrected.label = "Different restored label";
  assert.notEqual(mismatched.corrections.at(-1).corrected.label, replaced.corrections.at(-1).original.label);
  assert.deepEqual(credits(mismatched), [0, 0]);
});

test("both faces credit restored live weather after successive legacy undos", async () => {
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  let stub = newStub(event([weather()], { type: "generic", setlist: undefined }), "legacy-weather");
  for (const value of ["Sunny", "Windy"]) {
    stub = applyCorrection(stub, { factId: "weather", value });
    delete stub.corrections.at(-1).researchStart;
    delete stub.corrections.at(-1).previousEditId;
  }
  const credits = st => count(renderToStaticMarkup(createElement(StubView, { stub: st })));
  const partial = undoCorrection(stub, "weather");
  assert.equal(credits(partial), 0);
  const restored = undoCorrection(partial, "weather");
  assert.equal(restored.event.facts[0].value, weather().value);
  assert.equal(credits(restored), 2);
  const confirm = st => applyCorrection(st, { factId: "weather", value: st.event.facts[0].value });
  assert.equal(credits(confirm(partial)), 0);
  const confirmed = confirm(restored);
  const faces = renderToStaticMarkup(createElement(StubView, { stub: confirmed })).split('class="face back"');
  assert.deepEqual(faces.map(count), [1, 1]);
  assert.equal(credits(confirm(confirmed)), 2);
  assert.equal(credits({ ...confirmed, event: partial.event }), 0);
  // A stale peer can display the intermediate snapshot with the same completed history.
  assert.equal(credits({ ...restored, event: partial.event }), 0);
  // The undo must also have restored the printed label.
  const mismatched = structuredClone(restored);
  mismatched.corrections.at(-1).corrected.label = weather().value;
  assert.equal(credits(mismatched), 0);
  assert.equal(credits(confirm(mismatched)), 0);
});

test("retyping the original weather restores credit only after both undos", async () => {
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const show = stub => renderToStaticMarkup(createElement(StubView, { stub }));
  // A retyped value may differ from the observation only in label or confidence.
  for (const legacy of [true, false]) for (const observation of [weather(), weather({ confidence: 1 }), weather({ label: weather().value })]) {
    const initial = newStub(event([observation], { type: "generic", setlist: undefined }), "legacy-round-trip");
    let edited = initial;
    for (const value of ["Sunny", observation.value]) {
      edited = applyCorrection(edited, { factId: "weather", value });
      if (legacy) {
        delete edited.corrections.at(-1).researchStart;
        delete edited.corrections.at(-1).previousEditId;
      }
    }
    assert.equal(count(show(edited)), 0);
    const partial = undoCorrection(edited, "weather");
    assert.equal(count(show(partial)), 0);
    const restored = undoCorrection(partial, "weather");
    assert.deepEqual(restored.event.facts[0], initial.event.facts[0]);
    const [front, back] = show(restored).split('class="face back"');
    assert.equal(count(front), 1);
    assert.equal(count(back), 1);
    assert.equal(count(show({ ...restored, corrections: restored.corrections.toReversed() })), 2);
    // A peer can retain either answer even when both undo records are present.
    assert.equal(count(show({ ...restored, event: partial.event })), 0);
    assert.equal(count(show({ ...restored, event: edited.event })), 0);
    assert.equal(count(show(mergePeerStub({ ...edited, updatedAt: 2 }, { ...restored, updatedAt: 1 }))), 0);
    if (!legacy) {
      const confirmedReplacement = applyCorrection(edited, { factId: "weather", value: observation.value });
      let undone = confirmedReplacement;
      for (let i = 0; i < 3; i++) undone = undoCorrection(undone, "weather");
      assert.equal(count(show({ ...undone, event: confirmedReplacement.event })), 0);
      assert.equal(count(show(undone)), 2);
    }
  }
});

test("a losing peer's confirmed replacement does not remove credit from the winning observation", async () => {
  const { applyCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const initial = newStub(event([weather()], { type: "generic", setlist: undefined }), "peer-confirmed-replacement");
  const replaced = applyCorrection(initial, { factId: "weather", value: "Sunny", now: new Date("2026-01-01") });
  const confirmed = applyCorrection(replaced, { factId: "weather", value: "Sunny", now: new Date("2026-01-02") });
  const live = applyCorrection(initial, { factId: "weather", value: weather().value, now: new Date("2025-12-30") });
  const twice = applyCorrection(live, { factId: "weather", value: weather().value, now: new Date("2025-12-31") });
  for (const winner of [initial, live, twice]) {
    for (const loser of [replaced, confirmed]) {
      const merged = mergePeerStub({ ...winner, updatedAt: 2 }, { ...loser, updatedAt: 1 });
      const faces = renderToStaticMarkup(createElement(StubView, { stub: merged })).split('class="face back"');
      assert.deepEqual(faces.map(count), [1, 1]);
    }
  }
  // The same label and confidence can also come from typing the value again.
  const sunny = applyCorrection(live, { factId: "weather", value: "Sunny" });
  const retyped = applyCorrection(sunny, { factId: "weather", value: weather().value });
  for (const winner of [retyped, applyCorrection(retyped, { factId: "weather", value: weather().value })]) {
    assert.equal(count(renderToStaticMarkup(createElement(StubView, { stub: winner }))), 0);
  }
});

test("reconfirmed weather keeps its credit when peer clocks reorder the confirmations", async () => {
  const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const observation = weather({ confidence: 0.75, label: weather().value });
  const initial = newStub(event([observation], { type: "generic", setlist: undefined }), "reordered-reconfirmation");
  const confirm = (stub, id, date) => applyCorrection(stub, { factId: "weather", value: observation.value, id, now: new Date(date) });
  const credits = stub => renderToStaticMarkup(createElement(StubView, { stub })).split('class="face back"').map(count);
  const first = confirm(initial, "first", "2026-01-03");
  const undone = undoCorrection(first, "weather", new Date("2026-01-01"));
  const stale = mergePeerStub({ ...first, updatedAt: 2 }, { ...undone, updatedAt: 1 });
  const again = confirm(stale, "again", "2026-01-02");
  assert.equal(again.corrections.at(-1).previousEditId, undefined);
  assert.deepEqual(credits(again), [1, 1]);
  const renamed = applyCorrection(initial, { factId: "title", value: "Peer title", now: new Date("2026-01-04") });
  const reordered = mergePeerStub({ ...again, updatedAt: 3 }, { ...renamed, updatedAt: 2 });
  assert.deepEqual(reordered.corrections.filter(c => c.kind === "confirm").map(c => c.id), ["first", "again"]);
  assert.deepEqual(credits(reordered), [1, 1]);
  assert.deepEqual(credits(confirm(reordered, "third", "2026-01-05")), [1, 1]);
  const undoneAgain = undoCorrection(reordered, "weather", new Date("2026-01-06"));
  const staleAgain = mergePeerStub({ ...reordered, updatedAt: 4 }, { ...undoneAgain, updatedAt: 3 });
  assert.deepEqual(credits(confirm(staleAgain, "third", "2026-01-07")), [1, 1]);

  const sunny = applyCorrection(initial, { factId: "weather", value: "Sunny", now: new Date("2026-01-05") });
  const retyped = applyCorrection(sunny, { factId: "weather", value: observation.value, now: new Date("2026-01-06") });
  const retypeUndone = undoCorrection(undoCorrection(retyped, "weather", new Date("2026-01-07")), "weather", new Date("2026-01-08"));
  assert.equal(retyped.event.facts[0].label, reordered.event.facts[0].label);
  assert.equal(retyped.event.facts[0].value, reordered.event.facts[0].value);
  const ambiguous = mergePeerStub({ ...reordered, updatedAt: 4 }, { ...retypeUndone, updatedAt: 3 });
  assert.deepEqual(credits(ambiguous), [0, 0]);
  const staleAmbiguous = mergePeerStub({ ...staleAgain, updatedAt: 5 }, { ...retypeUndone, updatedAt: 4 });
  assert.deepEqual(credits(staleAmbiguous), [0, 0]);
  const cyclic = structuredClone(confirm(reordered, "third", "2026-01-05"));
  cyclic.corrections.find(c => c.id === "again").previousEditId = "again";
  assert.deepEqual(credits(cyclic), [0, 0]);
});

test("confirming the original forecast keeps credit after a losing peer edits it", async () => {
  const { applyCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const observation = weather({ confidence: 0.75 });
  const initial = newStub(event([observation], { type: "generic", setlist: undefined }), "confirm-after-peer-edit");
  const peer = applyCorrection(initial, { factId: "weather", value: "Sunny", id: "peer-edit", now: new Date("2026-01-02") });
  const confirm = stub => applyCorrection(stub, { factId: "weather", value: observation.value });
  const credits = stub => renderToStaticMarkup(createElement(StubView, { stub })).split('class="face back"').map(count);
  const merged = mergePeerStub({ ...initial, updatedAt: 2 }, { ...peer, updatedAt: 1 });
  assert.deepEqual(credits(merged), [1, 1]);
  const confirmed = confirm(merged);
  assert.equal(confirmed.corrections.at(-1).previousEditId, "peer-edit");
  assert.deepEqual(credits(confirmed), [1, 1]);
  assert.deepEqual(credits(confirm(confirmed)), [1, 1]);
  const first = applyCorrection(initial, { factId: "weather", value: observation.value, now: new Date("2026-01-01") });
  const mergedConfirmed = mergePeerStub({ ...first, updatedAt: 2 }, { ...peer, updatedAt: 1 });
  const reconfirmed = confirm(mergedConfirmed);
  assert.equal(reconfirmed.corrections.at(-1).previousEditId, "peer-edit");
  assert.deepEqual(credits(reconfirmed), [1, 1]);

  const retyped = confirm(peer);
  assert.deepEqual(credits(retyped), [0, 0]);
  assert.deepEqual(credits(confirm(retyped)), [0, 0]);

  const exact = newStub(event([weather({ label: observation.value, confidence: 1 })], { type: "generic", setlist: undefined }), "exact-weather-retype");
  const exactReplacement = confirm(applyCorrection(exact, { factId: "weather", value: "Sunny" }));
  assert.deepEqual(credits(exact), [1, 1]);
  assert.deepEqual(credits(exactReplacement), [0, 0]);
  assert.deepEqual(credits(confirm(exactReplacement)), [0, 0]);
});

test("public wall checks history before rendering live weather and preserves valid corrections", async () => {
  const { wallResult } = await import("../src/app/u/[token]/wall-result.ts");
  const { encodeWall, decodeWall } = await import("../src/customer/pages/share.ts");
  const { applyCorrection } = await import("../src/customer/studio/facts/corrections.ts");
  const stub = newStub(event([weather()]), "wall-weather");
  function renderWall(row) {
    const result = wallResult({ stubs: decodeWall(encodeWall([row])) });
    if (result.status !== "success") return result.status;
    return count(renderToStaticMarkup(createElement(StubView, { stub: result.stubs[0], size: "sm" })));
  }
  assert.equal(renderWall(stub), 1);
  assert.equal(renderWall(applyCorrection(stub, { factId: "weather", value: "Sunny" })), 0);
  for (const corrections of [{}, [null], [{}]]) {
    assert.equal(renderWall({ ...stub, corrections }), "error");
  }
});

test("review and chip attribute only the answer displayed after independent peer edits", async () => {
  const { applyCorrection, undoCorrection, factGroup } = await import("../src/customer/studio/facts/corrections.ts");
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const { FactsReview } = await import("../src/customer/studio/facts/FactsReview.tsx");
  const { ChipPopover } = await import("../src/customer/studio/editor/ChipPopover.tsx");
  const initial = newStub(event([weather({ confidence: 1 })]), "peer-answers");
  const edited = applyCorrection(initial, { factId: "weather", value: "Peer B", now: new Date("2026-01-02") });
  const undone = undoCorrection(edited, "weather", new Date("2026-01-03"));
  const other = applyCorrection(initial, { factId: "weather", value: "Peer C", now: new Date("2026-01-04") });
  const merged = mergePeerStub({ ...edited, updatedAt: 3 }, { ...mergePeerStub(undone, other), updatedAt: 2 });
  const props = { onChange() {}, onToggleFact() {}, onClose() {} };
  const review = st => renderToStaticMarkup(createElement(FactsReview, { stub: st, ...props }));
  const chip = st => renderToStaticMarkup(ChipPopover({ stub: st, factId: "weather", ...props }).props.children);
  const checkStale = st => {
    assert.equal(factGroup(st, st.event.facts[0]), "unsure");
    for (const html of [review(st), chip(st)]) {
      assert.match(html, /Check this answer against the original source/);
      assert.doesNotMatch(html, /Open-Meteo|data-p="live"|Confidence 100%|Your correction|You confirmed this/);
    }
  };
  assert.equal(merged.event.facts[0].value, "Peer B");
  checkStale(merged);
  const labelMismatch = structuredClone(other);
  labelMismatch.event.facts[0].label = "Different label";
  checkStale(labelMismatch);
  assert.match(chip(other), /Your correction/);
  const researchDisplayed = { ...other, event: initial.event };
  assert.match(chip(researchDisplayed), /Open-Meteo/);
  assert.doesNotMatch(chip(researchDisplayed), /Your correction|You confirmed this/);
});
