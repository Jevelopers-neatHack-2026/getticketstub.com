import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { eventFromManual } = await import("../src/customer/studio/research/manual.ts");
const { toggleKept } = await import("../src/customer/studio/editor/ops.ts");
const { activeCorrection, applyCorrection, groupFacts, openQuestions, originalOf, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
const { toCreativeBrief, toBriefCreatePayload } = await import("../src/customer/studio/creative/adapter.ts");
const scope = { tenantId: "tenant", projectId: "project", correlationId: "correlation", actor: { actorId: "actor" }, now: () => "2026-01-01T00:00:00.000Z", newId: (kind) => kind };
const brief = (s) => toCreativeBrief(s, scope);
const has = (b, id) => b.facts.verified.find((f) => f.fact_id === id);
const unresolved = (b, id) => b.facts.unresolved.find((f) => f.fact_id === id);
const answer = (s, factId, value, id) => applyCorrection(s, { factId, value, id });

test("weather confirmation keeps its summary and restores research after successive undos", () => {
  const event = { ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" };
  const weather = event.facts.find(f => f.id === "weather");
  weather.value = "24.5°C max, 0 mm precipitation";
  weather.label = "25°C · dry";
  let s = newStub(event, "weather-confirmation");
  const original = has(brief(s), "weather");
  assert.ok(original);
  s = answer(s, "weather", weather.value, "weather-confirm");
  assert.equal(s.event.facts.find(f => f.id === "weather").label, weather.label);
  assert.equal(has(brief(s), "weather"), undefined);
  s = answer(s, "weather", "Rain", "weather-edit");
  s = undoCorrection(s, "weather");
  assert.equal(s.event.facts.find(f => f.id === "weather").label, weather.label);
  assert.equal(has(brief(s), "weather"), undefined);
  s = undoCorrection(s, "weather");
  assert.deepEqual(has(brief(s), "weather"), original);
});

test("corrections and successive undo never attribute replacement values to research", () => {
  let s = newStub({ ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" }, "corrections");
  const original = brief(s);
  assert.equal(has(original, "run").value, "Night 2 of 3");
  assert.equal(has(original, "event_name").value, "The Pale Hours");
  assert.equal(has(original, "venue").value, "Rosewood Hall");
  assert.equal(unresolved(original, "event_date").status, "conflicting");
  s = answer(s, "run", "Replacement one", "one");
  let b = brief(s);
  assert.equal(has(b, "run"), undefined);
  assert.ok(!JSON.stringify(b.facts).includes("Replacement one"));
  assert.deepEqual(unresolved(b, "run").candidate_values, ["Night 2 of 3"]);
  s = answer(s, "run", "Replacement two", "two");
  s = undoCorrection(s, "run");
  assert.equal(has(brief(s), "run"), undefined);
  assert.ok(!JSON.stringify(brief(s).facts).includes("Replacement one"));
  s = undoCorrection(s, "run");
  assert.deepEqual(has(brief(s), "run"), has(original, "run"));
  assert.ok(has(brief(s), "weather"));
});

test("confirmation of uncertain date and core corrections remain unresolved until undo", () => {
  let s = newStub({ ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" }, "core");
  s = answer(s, "date", "2024-10-12", "confirm");
  for (const id of ["date", "event_date"]) {
    assert.equal(has(brief(s), id), undefined);
    assert.equal(unresolved(brief(s), id).status, "conflicting");
  }
  s = answer(s, "date", "2024-10-14", "date-edit");
  assert.ok(!JSON.stringify(brief(s).facts).includes("2024-10-14"));
  s = undoCorrection(s, "date");
  assert.equal(has(brief(s), "event_date"), undefined);
  s = undoCorrection(s, "date");
  assert.equal(unresolved(brief(s), "event_date").status, "conflicting");
  s = answer(s, "title", "New title", "title-edit");
  s = answer(s, "venue", "New venue", "venue-edit");
  for (const id of ["event_name", "venue"]) assert.equal(has(brief(s), id), undefined);
  assert.ok(!JSON.stringify(brief(s).facts).includes("New title"));
  assert.ok(!JSON.stringify(brief(s).facts).includes("New venue"));
});

test("manual event values, even with a supplied URL, are not verified research", () => {
  const event = eventFromManual({ title: "My event", dateISO: "2025-01-01", venue: "My hall", city: "My city" }, "https://example.org/event");
  const s = newStub(event, "manual");
  const b = brief(s);
  for (const id of ["event_name", "event_date", "date", "venue", "city"]) assert.equal(has(b, id), undefined);
  assert.ok(!JSON.stringify(b.facts).includes("My hall"));
  assert.ok(!JSON.stringify(b.facts).includes("2025-01-01"));
  assert.equal(b.permissions.presence, "absent");
  const payload = toBriefCreatePayload(s);
  assert.equal("facts" in payload, false);
  assert.equal("permissions" in payload, false);
  assert.deepEqual(Object.keys(payload).sort(), ["additional_required_fact_keys", "customer_preferences", "locked_fields"]);
  assert.ok(payload.customer_preferences.length);
  assert.ok(payload.locked_fields.some((f) => f.field === "date"));
});

test("core projections use corresponding review state including city", () => {
  const event = { ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" };
  event.facts.push({ id: "city", label: "Glasgow", value: "Glasgow", source: "event", confidence: 0.4, provenance: "simulated" });
  const s = newStub(event, "city");
  assert.equal(has(brief(s), "city"), undefined);
  assert.ok(unresolved(brief(s), "city"));
  const edited = answer(s, "city", "Other city", "city-edit");
  assert.equal(has(brief(edited), "city"), undefined);
  assert.ok(!JSON.stringify(brief(edited).facts).includes("Other city"));
  assert.ok(unresolved(brief(undoCorrection(edited, "city")), "city"));
});

test("fully undone synthetic core rows restore the source fallback without hiding real pending rows", () => {
  let s = newStub({ ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" }, "synthetic");
  const original = brief(s);
  for (const [field, id] of [["title", "event_name"], ["venue", "venue"]]) {
    s = answer(s, field, "First replacement", `${field}-one`);
    assert.deepEqual(unresolved(brief(s), id).candidate_values, [has(original, id).value]);
    assert.deepEqual(unresolved(brief(s), id).provenance_refs, ["event-page"]);
    s = answer(s, field, "Second replacement", `${field}-two`);
    s = undoCorrection(s, field);
    assert.equal(has(brief(s), id), undefined);
    s = undoCorrection(s, field);
    assert.deepEqual(has(brief(s), id), has(original, id));
    assert.equal(unresolved(brief(s), id), undefined);
  }
  const event = { ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" };
  event.facts.push({ id: "venue", label: "Pending", value: "Not known yet", source: "not found", confidence: 0, provenance: "pending" });
  let pendingStub = newStub(event, "pending");
  pendingStub = answer(pendingStub, "venue", "Answer", "pending-edit");
  assert.equal(unresolved(brief(pendingStub), "venue").candidate_values, undefined);
  assert.deepEqual(unresolved(brief(pendingStub), "venue").provenance_refs, []);
  pendingStub = undoCorrection(pendingStub, "venue");
  assert.equal(has(brief(pendingStub), "venue"), undefined);
  assert.ok(unresolved(brief(pendingStub), "venue"));
});

test("synthetic core corrections do not invent event-page evidence for unsourced or manual events", () => {
  const unsourced = newStub({ ...structuredClone(PALE_HOURS), sourceUrl: undefined }, "unsourced");
  const manual = newStub(eventFromManual({ title: "My event", venue: "My hall" }, "https://example.org/event"), "manual-synthetic");
  for (const s of [unsourced, manual]) {
    const edited = answer(s, "title", "Replacement", "title-no-evidence");
    const state = unresolved(brief(edited), "event_name");
    assert.equal(state.candidate_values, undefined);
    assert.deepEqual(state.provenance_refs, []);
  }
});

test("a peer correction survives when the winning event lacks its synthetic core row", () => {
  const event = { ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" };
  event.facts = event.facts.filter(f => f.id !== "date");
  const initial = newStub(event, "missing-peer-row");
  const winner = answer(initial, "run", "Other night", "winner");
  for (const [field, id, value] of [["title", "event_name", "My title"], ["date", "event_date", "2024-10-14"], ["venue", "venue", "My venue"]]) {
    const edited = answer(initial, field, value, "peer");
    const merged = mergePeerStub({ ...winner, updatedAt: 2 }, { ...edited, updatedAt: 1 });
    assert.ok(merged.corrections.some(c => c.id === "peer"));
    assert.ok(!merged.event.facts.some(f => f.id === field));
    const result = brief(merged);
    assert.equal(has(result, id), undefined);
    assert.equal(unresolved(result, id).status, "unknown");
    assert.deepEqual(unresolved(result, id).provenance_refs, []);
    assert.ok(!JSON.stringify(result.facts).includes(value));
    assert.deepEqual(has(result, "city"), has(brief(initial), "city"));

    const restored = undoCorrection(edited, field);
    for (const updatedAt of [1, 3]) {
      const mergedBack = mergePeerStub({ ...winner, updatedAt: 2 }, { ...restored, updatedAt });
      assert.deepEqual(has(brief(mergedBack), id), has(brief(initial), id));
    }
    const missing = mergePeerStub({ ...winner, updatedAt: 2 }, { ...restored, updatedAt: 1 });
    const wrongUndo = structuredClone(missing);
    wrongUndo.corrections.find(c => c.undoes === "peer").corrected.value = value;
    assert.equal(has(brief(wrongUndo), id), undefined);
    for (const change of [{ createdFact: undefined }, { unresolvedIdentity: true },
      { original: { ...edited.corrections[0].original, value: "Different" } }]) {
      const ambiguous = structuredClone(missing);
      Object.assign(ambiguous.corrections.find(c => c.id === "peer"), change);
      assert.equal(has(brief(ambiguous), id), undefined);
    }
  }
});

test("a different row with the same source ID cannot resolve a peer correction", () => {
  const event = { ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" };
  const initial = newStub(event, "different-peer-row");
  const peer = answer(initial, "title", "My title", "peer");
  const winner = newStub({ ...event, facts: [...event.facts, {
    id: "title", label: event.title, value: event.title, source: "event", confidence: 1, provenance: "live",
  }] }, initial.id);
  const result = brief(mergePeerStub({ ...initial, event: winner.event, updatedAt: 2 }, { ...peer, updatedAt: 1 }));
  for (const id of ["title", "event_name"]) {
    assert.equal(has(result, id), undefined);
    assert.ok(unresolved(result, id));
  }
});

test("independently undone temporary core rows restore the event-page citation", () => {
  const event = { ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" };
  event.facts = event.facts.filter(f => f.id !== "date");
  const initial = newStub(event, "multiple-temporary-rows");
  for (const [field, id, replacement] of [["title", "event_name", "My title"], ["date", "event_date", "2024-10-14"], ["venue", "venue", "My venue"]]) {
    const expected = has(brief(initial), id);
    assert.deepEqual(expected.provenance_refs, ["event-page"]);
    const peer = answer(initial, field, replacement, "peer-edit");
    const peerRestored = undoCorrection(peer, field, new Date("2026-01-01"));
    const merged = mergePeerStub({ ...initial, updatedAt: 2 }, { ...peerRestored, updatedAt: 1 });
    assert.deepEqual(has(brief(merged), id), expected);

    const local = answer(merged, field, replacement, "local-edit");
    assert.notEqual(local.corrections.at(-1).clientEntityKey, peer.corrections[0].clientEntityKey);
    assert.ok(unresolved(brief(local), id));
    const restored = undoCorrection(local, field, new Date("2026-01-02"));
    const withoutRows = mergePeerStub({ ...initial, updatedAt: 4 }, { ...restored, updatedAt: 3 });
    for (const winner of [restored, withoutRows]) {
      assert.deepEqual(has(brief(winner), id), expected);
      assert.equal(unresolved(brief(winner), id), undefined);

      const peerUndo = winner.corrections.find(c => c.undoes === "peer-edit");
      for (const corrections of [
        winner.corrections.filter(c => c !== peerUndo),
        winner.corrections.map(c => c === peerUndo ? { ...c, undoes: "local-edit" } : c),
        winner.corrections.map(c => c.id === "peer-edit" ? { ...c, original: { ...c.original, value: replacement } } : c),
        winner.corrections.map(c => c.id === "peer-edit" ? { ...c, original: { ...c.original, source: "another source" } } : c),
      ]) {
        assert.equal(has(brief({ ...winner, corrections }), id), undefined);
      }
    }

    const sameValue = answer(merged, field, expected.value, "same-value");
    const undone = undoCorrection(sameValue, field, new Date("2026-01-03"));
    const stale = mergePeerStub({ ...sameValue, updatedAt: 4 }, { ...undone, updatedAt: 3 });
    assert.equal(has(brief(stale), id), undefined);
    assert.deepEqual(has(brief(undone), id), expected);
  }
});

test("peer undo does not verify a stale replacement retained by the winning copy", () => {
  for (const [field, id] of [["run", "run"], ["title", "event_name"], ["venue", "venue"]]) {
    const initial = newStub({ ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" }, `merge-${field}`);
    const original = has(brief(initial), id).value;
    const corrected = answer(initial, field, `Customer ${field}`, `edit-${field}`);
    const undone = undoCorrection(corrected, field, new Date("2030-01-01T00:00:00Z"));
    const merged = mergePeerStub({ ...corrected, updatedAt: 2 }, { ...undone, updatedAt: 1 });
    const result = brief(merged);
    assert.equal(has(result, id), undefined);
    assert.ok(!JSON.stringify(result.facts).includes(`Customer ${field}`));
    assert.ok(unresolved(result, id).candidate_values.includes(original));
  }
});

test("Ticketmaster venue has one classification through correction and undo", async () => {
  const { mapDiscoveryEvent } = await import("../src/customer/studio/research/ticketmaster.ts");
  const mapped = mapDiscoveryEvent({ name: "Show", dates: { start: { localDate: "2026-06-01" } }, _embedded: { venues: [{ name: "Hall", city: { name: "London" }, country: { name: "UK" } }] } }, { sourceUrl: "https://example.org/event" });
  let s = newStub(mapped.event, "ticketmaster");
  const entries = (b, id) => [...b.facts.verified, ...b.facts.unresolved].filter((f) => f.fact_id === id);
  const original = entries(brief(s), "venue");
  assert.equal(original.length, 1);
  assert.equal(original[0].value, "Hall, London, UK");
  s = answer(s, "venue", "Another hall", "venue-tm");
  assert.equal(entries(brief(s), "venue").length, 1);
  assert.equal(has(brief(s), "venue"), undefined);
  s = undoCorrection(s, "venue");
  assert.deepEqual(entries(brief(s), "venue"), original);
  const cityFact = { id: "city", label: "London", value: "London, UK", source: "event", confidence: 0.95, provenance: "live" };
  s.event.facts.push(cityFact);
  assert.equal(entries(brief(s), "city").length, 1);
  assert.equal(entries(brief(s), "city")[0].value, "London, UK");
});

test("an early peer undo resolves its edit by ID regardless of the winning copy", () => {
  for (const [field, id] of [["run", "run"], ["title", "event_name"], ["venue", "venue"]]) {
    const initial = newStub({ ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" }, field);
    const original = has(brief(initial), id);
    const edited = applyCorrection(initial, { factId: field, value: "Customer answer", now: new Date("2026-01-02") });
    const undone = undoCorrection(edited, field, new Date("2026-01-01"));
    const merged = mergePeerStub({ ...edited, updatedAt: 2 }, { ...undone, updatedAt: 1 });
    assert.deepEqual(merged.corrections.filter(c => c.factId === field).map(c => c.kind), ["correct", "undo"]);
    const row = merged.event.facts.find(f => f.id === field);
    assert.ok(groupFacts(merged.event.facts, merged).unsure.includes(row));
    assert.ok(openQuestions(merged).some(q => q.factId === field));
    const result = brief(merged);
    assert.equal(has(result, id), undefined);
    assert.deepEqual(unresolved(result, id).candidate_values, [original.value]);
    assert.ok(!JSON.stringify(result.facts).includes("Customer answer"));
    const peer = answer(edited, "weather", "Different weather", "weather-edit");
    const restored = mergePeerStub({ ...undone, updatedAt: 3 }, { ...peer, updatedAt: 2 });
    assert.deepEqual(has(brief(restored), id), original);
  }
});

test("a missing undo target cannot supply evidence", () => {
  const edited = answer(newStub(structuredClone(PALE_HOURS), "orphan"), "run", "Customer answer", "edit");
  const undone = undoCorrection(edited, "run");
  const result = brief({ ...edited, corrections: undone.corrections.slice(1) });
  assert.equal(has(result, "run"), undefined);
  assert.equal(unresolved(result, "run").candidate_values, undefined);
  assert.deepEqual(unresolved(result, "run").provenance_refs, []);
});

test("clock skew between successive edits cannot turn an intermediate answer into research", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "successive");
  const first = applyCorrection(initial, { factId: "run", value: "First answer", now: new Date("2026-01-03") });
  const second = applyCorrection(first, { factId: "run", value: "Second answer", now: new Date("2026-01-02") });
  const merged = mergePeerStub({ ...first, updatedAt: 2 }, { ...second, updatedAt: 1 });
  assert.deepEqual(unresolved(brief(merged), "run").candidate_values, ["Night 2 of 3"]);
});

test("different print preferences preserve shared research across peer edits and undo", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "preferences");
  const original = has(brief(initial), "run");
  const hidden = toggleKept(initial, "run");
  const first = applyCorrection(hidden, { factId: "run", value: "Mine", now: new Date("2026-01-01") });
  const second = applyCorrection(initial, { factId: "run", value: "Theirs", now: new Date("2026-01-02") });
  let s = mergePeerStub(second, first);
  for (const value of ["Theirs", "Mine"]) {
    assert.equal(s.event.facts.find(f => f.id === "run").value, value);
    const row = unresolved(brief(s), "run");
    assert.deepEqual(row.candidate_values, [original.value]);
    assert.deepEqual(row.provenance_refs, ["setlist-fm"]);
    s = undoCorrection(s, "run");
  }
  const run = s.event.facts.find(f => f.id === "run");
  assert.equal(run.kept, false);
  assert.ok(groupFacts([run], s).source.includes(run));
  assert.deepEqual(has(brief(s), "run"), original);
});

test("undo restores the print preference immediately before each edit", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "toggle");
  const first = answer(initial, "run", "First", "first");
  const second = answer(toggleKept(first, "run"), "run", "Second", "second");
  const back = undoCorrection(second, "run");
  assert.equal(back.event.facts.find(f => f.id === "run").kept, false);
  const restored = undoCorrection(back, "run");
  assert.equal(restored.event.facts.find(f => f.id === "run").kept, true);
});

test("conflicting starting values leave the research candidate unknown", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "ambiguous");
  const peer = structuredClone(initial);
  peer.event.facts.find(f => f.id === "run").value = "Different starting value";
  const mine = answer(initial, "run", "First answer", "mine");
  const theirs = answer(peer, "run", "Second answer", "theirs");
  const result = brief(mergePeerStub(mine, theirs));
  assert.equal(has(result, "run"), undefined);
  assert.equal(unresolved(result, "run").candidate_values, undefined);
  assert.deepEqual(unresolved(result, "run").provenance_refs, []);
});

test("typing the researched run again preserves its citation through both undos", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "cycle");
  const original = has(brief(initial), "run");
  let s = answer(initial, "run", "Night 1 of 3", "one");
  s = answer(s, "run", original.value, "two");
  for (const value of [original.value, "Night 1 of 3"]) {
    assert.equal(s.event.facts.find(f => f.id === "run").value, value);
    assert.equal(has(brief(s), "run"), undefined);
    assert.deepEqual(unresolved(brief(s), "run").candidate_values, [original.value]);
    s = undoCorrection(s, "run");
  }
  assert.deepEqual(has(brief(s), "run"), original);
});

test("a slower edit sorted before confirmation cannot raise restored date confidence", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "confirmation");
  const confirmed = applyCorrection(initial, { factId: "date", value: "2024-10-12", now: new Date("2026-01-03") });
  const edited = applyCorrection(confirmed, { factId: "date", value: "2024-10-14", now: new Date("2026-01-02") });
  const peer = answer(initial, "weather", "Sunny", "weather");
  const merge = s => mergePeerStub({ ...s, updatedAt: 2 }, { ...peer, updatedAt: 1 });
  const merged = merge(edited);
  assert.equal(activeCorrection(merged, "date").id, edited.corrections.at(-1).id);
  const back = undoCorrection(merged, "date");
  assert.equal(back.corrections.at(-1).undoes, edited.corrections.at(-1).id);
  assert.equal(back.event.dateISO, "2024-10-12");
  assert.equal(back.event.facts.find(f => f.id === "date").value, "2024-10-12");
  assert.deepEqual(activeCorrection(back, "date"), confirmed.corrections[0]);
  const undoBoth = s => undoCorrection(undoCorrection(s, "date"), "date");
  for (const s of [merge(undoBoth(edited)), undoBoth(merge(edited))]) {
    const date = s.event.facts.find(f => f.id === "date");
    assert.deepEqual(s.corrections.filter(c => c.factId === "date").map(c => c.kind), ["confirm", "correct", "undo", "undo"]);
    for (const id of ["date", "event_date"]) {
      assert.equal(has(brief(s), id), undefined);
      assert.deepEqual(unresolved(brief(s), id), unresolved(brief(initial), id));
    }
    assert.equal(originalOf(s, date).confidence, 0.62);
    assert.equal(date.confidence, 0.62);
    assert.ok(groupFacts([date], s).unsure.includes(date));
  }
  const legacy = merge(undoBoth(edited));
  for (const c of legacy.corrections) delete c.researchStart;
  for (const id of ["date", "event_date"]) assert.equal(has(brief(legacy), id), undefined);
});

test("an undone confirmation retained by a peer cannot lend confidence to the displayed date", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "stale-confirmation");
  const confirmed = answer(initial, "date", "2024-10-12", "confirm");
  const merged = mergePeerStub({ ...confirmed, updatedAt: 2 }, { ...undoCorrection(confirmed, "date"), updatedAt: 1 });
  const date = merged.event.facts.find(f => f.id === "date");
  assert.equal(date.confidence, 1);
  assert.ok(groupFacts([date], merged).unsure.includes(date));
  assert.ok(openQuestions(merged).some(q => q.factId === "date"));
  for (const id of ["date", "event_date"]) assert.equal(has(brief(merged), id), undefined);
});


test("undo skips cancelled predecessors when restoring print choice", () => {
  const initial = toggleKept(newStub(structuredClone(PALE_HOURS), "cancelled-predecessor"), "run");
  const first = applyCorrection(initial, { factId: "run", value: "First", id: "first", now: new Date("2026-01-01") });
  const second = applyCorrection(first, { factId: "run", value: "Second", id: "second", now: new Date("2026-01-03") });
  const peer = undoCorrection(first, "run", new Date("2026-01-02"));
  const merged = mergePeerStub({ ...second, updatedAt: 2 }, { ...peer, updatedAt: 1 });
  const restored = undoCorrection(merged, "run", new Date("2026-01-04"));
  const run = restored.event.facts.find(f => f.id === "run");
  assert.equal(run.value, "Night 2 of 3");
  assert.equal(run.kept, false);
  assert.ok(!toBriefCreatePayload(restored).locked_fields.some(f => f.field === "run"));
});

test("linked undos restore the research group and citation after successive legacy edits", () => {
  const initial = newStub(structuredClone(PALE_HOURS), "legacy-run");
  const edited = answer(answer(initial, "run", "First", "first"), "run", "Second", "second");
  for (const entry of edited.corrections) {
    delete entry.researchStart;
    delete entry.previousEditId;
  }
  const partial = undoCorrection(edited, "run");
  assert.equal(has(brief(partial), "run"), undefined);
  const restored = undoCorrection(partial, "run");
  const run = restored.event.facts.find(f => f.id === "run");
  for (const corrections of [restored.corrections, restored.corrections.toReversed()]) {
    const stub = { ...restored, corrections };
    assert.deepEqual(groupFacts([run], stub).source, [run]);
    assert.deepEqual(has(brief(stub), "run"), has(brief(initial), "run"));
  }
  for (const change of [{ confidence: 0.9 }, { label: "Other" }, { source: "Other" }]) {
    const ambiguous = structuredClone(restored);
    Object.assign(ambiguous.corrections[1].original, change);
    assert.equal(has(brief(ambiguous), "run"), undefined);
  }
});

test("collision-safe undo and scoped audit preserve research provenance", () => {
  let s = newStub({ ...structuredClone(PALE_HOURS), sourceUrl: "https://example.org/event" }, "collision-provenance");
  const original = has(brief(s), "run");
  s = answer(s, "run", "First", "shared");
  s = answer(s, "run", "Second", "shared");
  delete s.corrections[1].previousEditId;
  // An ambiguous ID cannot safely identify the occurrence to undo.
  assert.equal(activeCorrection(s, "run"), s.corrections[1]);
  assert.equal(undoCorrection(s, "run"), s);
  assert.equal(has(brief(s), "run"), undefined);
  const audit = { ...s.corrections[0], id: "audit", factId: "venue", unresolvedIdentity: true };
  s = { ...s, corrections: [...s.corrections, audit] };
  assert.equal(has(brief(s), "venue"), undefined);
  assert.equal(unresolved(brief(s), "venue").candidate_values, undefined);
  assert.ok(original);
  assert.ok(has(brief(s), "weather"));
});
