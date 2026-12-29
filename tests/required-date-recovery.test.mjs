import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { activeCorrection, applyCorrection, undoCorrection, factGroup, openQuestions, requiredBlockers, questionKey } = await import("../src/customer/studio/facts/corrections.ts");
const { normalizeStubFacts, uniqueFacts, factKey } = await import("../src/customer/studio/facts/identity.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const makeStub = () => newStub(structuredClone(PALE_HOURS), "date-recovery");
const dates = (s) => openQuestions(s).filter(q => q.factId === "date");
const blockers = (s) => requiredBlockers(s).filter(q => q.factId === "date");

test("date choices omit impossible calendar dates while preserving free text and source history", () => {
  const s = makeStub();
  delete s.event.dateISO;
  s.event.facts = uniqueFacts([{ id: "date", value: "2026-02-30", label: "Original date", source: "page", confidence: 1, provenance: "live", alternatives: ["2026-02-30", "2026-04-31", "2026-03-02", "Late spring"] }]);
  const row = structuredClone(s.event.facts[0]);
  const key = factKey(row);
  assert.deepEqual(dates(s)[0].alternatives, ["2026-03-02", "Late spring"]);
  assert.deepEqual(s.event.facts[0], row);
  const repaired = applyCorrection(s, { factId: key, value: dates(s)[0].alternatives[0] });
  assert.equal(repaired.event.dateISO, "2026-03-02");
  assert.deepEqual(blockers(repaired), []);
  assert.equal(repaired.corrections[0].original.value, "2026-02-30");
  assert.deepEqual(repaired.event.facts[0].alternatives, row.alternatives);
});

test("free-text corrections remain reviewable and require a calendar date through repeated corrections and undo", () => {
  const initial = makeStub();
  const row = initial.event.facts.find(f => f.id === "date");
  const key = factKey(row);
  const first = applyCorrection(initial, { factId: key, value: "Late spring", id: "first" });
  assert.equal(first.event.dateISO, undefined);
  assert.equal(first.event.facts.find(f => factKey(f) === key).value, "Late spring");
  assert.deepEqual(dates(first).map(questionKey), [key]);
  assert.deepEqual(blockers(first).map(questionKey), [key]);
  assert.equal(dates(first)[0].required, true);
  assert.equal(dates(first)[0].input, "date");
  assert.ok(dates(first)[0].alternatives.includes("Late spring"));
  const second = applyCorrection(first, { factId: key, value: "Early summer", id: "second" });
  assert.deepEqual(blockers(second).map(questionKey), [key]);
  assert.deepEqual(second.corrections.map(c => c.corrected.value), ["Late spring", "Early summer"]);
  const before = structuredClone(second);
  assert.equal(applyCorrection(second, { factId: key, value: "2026-02-30" }), second);
  assert.deepEqual(second, before);
  const valid = applyCorrection(second, { factId: key, value: "2024-02-29", id: "third" });
  assert.equal(valid.event.dateISO, "2024-02-29");
  assert.deepEqual(blockers(valid), []);
  assert.deepEqual(dates(valid), []);
  const back = undoCorrection(valid, key);
  assert.equal(back.event.facts.find(f => factKey(f) === key).value, "Early summer");
  assert.deepEqual(blockers(back).map(questionKey), [key]);
  assert.deepEqual(back.corrections.slice(0, 3), valid.corrections);
  const backAgain = undoCorrection(back, key);
  assert.equal(backAgain.event.facts.find(f => factKey(f) === key).value, "Late spring");
  assert.deepEqual(blockers(backAgain).map(questionKey), [key]);
  const restored = undoCorrection(backAgain, key);
  assert.equal(restored.event.dateISO, initial.event.dateISO);
  assert.deepEqual(blockers(restored), []);
});

test("legacy missing and malformed projections ask once per existing row or once for a missing row", () => {
  for (const projection of [undefined, "", "2026-02-30", "2026-1-01", "Late spring"]) {
    for (const withRow of [false, true]) {
      const s = makeStub();
      s.event.dateISO = projection;
      s.event.facts = withRow ? uniqueFacts([{ id: "date", value: "2026-03-14", label: "14 Mar", source: "page", confidence: 1, provenance: "live" }]) : [];
      const expected = withRow ? factKey(s.event.facts[0]) : "date";
      assert.deepEqual(dates(s).map(questionKey), [expected], `${projection} row=${withRow}`);
      assert.deepEqual(blockers(s).map(questionKey), [expected]);
      const repaired = applyCorrection(s, { factId: expected, value: "2026-05-20" });
      assert.deepEqual(blockers(repaired), []);
      const restored = undoCorrection(JSON.parse(JSON.stringify(repaired)), expected);
      assert.equal(restored.event.dateISO, projection);
      const restoredKey = withRow ? expected : factKey(repaired.event.facts[0]);
      assert.deepEqual(dates(restored).map(questionKey), [restoredKey]);
      assert.deepEqual(blockers(restored).map(questionKey), [restoredKey]);
    }
  }
});

test("performance choices leave an impossible event date open for normal date recovery", () => {
  const stub = makeStub();
  stub.event.dateISO = "2026-02-30";
  stub.event.venue = "Hall A";
  stub.event.facts = uniqueFacts([
    { id: "date", value: stub.event.dateISO, label: "Date", source: "page", confidence: 1, provenance: "live", performances: [
      { dateISO: "2026-02-30", venue: "Hall B" },
      { dateISO: "2026-03-01", venue: "Hall B" },
      { dateISO: "2026-04-31", venue: "Hall A" },
      { dateISO: "2026-05-01", venue: "Hall A" },
    ] },
    { id: "venue", value: "Hall A", label: "Venue", source: "page", confidence: 1, provenance: "live" },
  ]);
  const [date, venue] = stub.event.facts.map(factKey);
  assert.deepEqual(requiredBlockers(stub).map(q => [questionKey(q), q.alternatives]), [[date, []]]);

  const mismatched = applyCorrection(stub, { factId: date, value: "2026-03-01" });
  assert.deepEqual(requiredBlockers(mismatched).map(q => [questionKey(q), q.alternatives]), [
    [date, ["2026-05-01"]], [venue, ["Hall B"]],
  ]);
  const repaired = applyCorrection(mismatched, { factId: date, value: "2026-05-01" });
  assert.deepEqual(requiredBlockers(repaired), []);
  const restored = undoCorrection(repaired, date);
  assert.deepEqual(requiredBlockers(restored), requiredBlockers(mismatched));
  assert.deepEqual(requiredBlockers(undoCorrection(restored, date)), requiredBlockers(stub));
});

test("duplicate source rows retain distinct question identities without duplicate prompts", () => {
  const s = makeStub();
  s.event.dateISO = undefined;
  s.event.facts = uniqueFacts([
    { id: "date", value: "pending", label: "Date", source: "one", confidence: 0.2, provenance: "pending" },
    { id: "date", value: "Late spring", label: "Date", source: "two", confidence: 1, provenance: "live" },
  ]);
  const keys = s.event.facts.map(factKey);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(dates(s).map(questionKey), keys);
  assert.deepEqual(blockers(s).map(questionKey), keys);
  const corrected = applyCorrection(s, { factId: keys[1], value: "Late May" });
  assert.deepEqual(dates(corrected).map(questionKey), keys);
  assert.deepEqual(blockers(corrected).map(questionKey), keys);
});

test("a calendar answer on either duplicate row clears the shared missing date blocker until undo", () => {
  for (const answeredRow of [0, 1]) {
    const s = makeStub();
    delete s.event.dateISO;
    s.event.facts = uniqueFacts([
      { id: "date", value: "pending", label: "Date", source: "one", confidence: 0.2, provenance: "pending" },
      { id: "date", value: "Late spring", label: "Date", source: "two", confidence: 0.3, provenance: "live" },
    ]);
    const keys = s.event.facts.map(factKey);
    assert.deepEqual(blockers(s).map(questionKey), keys);
    const answered = applyCorrection(s, { factId: keys[answeredRow], value: "2026-05-20" });
    assert.equal(answered.event.dateISO, "2026-05-20");
    assert.deepEqual(blockers(answered), []);
    assert.deepEqual(dates(answered).map(questionKey), [keys[1 - answeredRow]]);
    const restored = undoCorrection(JSON.parse(JSON.stringify(answered)), keys[answeredRow]);
    assert.equal(restored.event.dateISO, undefined);
    assert.deepEqual(blockers(restored).map(questionKey), keys);
  }
});

test("a valid projection alone does not dismiss an independently pending date review", () => {
  const s = makeStub();
  s.event.dateISO = "2026-05-20";
  s.event.facts = uniqueFacts([
    { id: "date", value: "pending", label: "Date", source: "one", confidence: 0.2, provenance: "pending" },
    { id: "date", value: "Late spring", label: "Date", source: "two", confidence: 0.3, provenance: "live" },
  ]);
  assert.ok(blockers(s).length > 0);
});

test("a valid PALE_HOURS projection keeps its optional alternatives question nonblocking", () => {
  const s = makeStub();
  assert.equal(dates(s).length, 1);
  assert.ok(dates(s)[0].alternatives.length > 1);
  assert.deepEqual(blockers(s), []);
});

test("undoing a confirmation restores a different event date and old history falls back to the row", () => {
  const s = makeStub();
  const row = s.event.facts.find(f => f.id === "date");
  const key = factKey(row);
  s.event.dateISO = "2025-12-01";
  const confirmed = applyCorrection(s, { factId: key, value: row.value });
  assert.equal(confirmed.event.dateISO, row.value);
  assert.equal(undoCorrection(confirmed, key).event.dateISO, s.event.dateISO);
  delete confirmed.corrections.at(-1).previousDateISO;
  assert.equal(undoCorrection(confirmed, key).event.dateISO, row.value);
});

test("undoing duplicate date rows out of order keeps the latest answer until both are undone", () => {
  const s = makeStub();
  delete s.event.dateISO;
  const row = s.event.facts.find(f => f.id === "date");
  s.event.facts = uniqueFacts([row, { ...row }]);
  const [a, b] = s.event.facts.map(factKey);
  const first = applyCorrection(s, { factId: a, value: "2026-04-01" });
  const second = applyCorrection(first, { factId: b, value: "2026-05-01" });
  const oneLeft = undoCorrection(second, a);
  assert.equal(oneLeft.event.dateISO, "2026-05-01");
  const restored = undoCorrection(oneLeft, b);
  assert.equal(restored.event.dateISO, undefined);
  assert.deepEqual(blockers(restored).map(questionKey), [a, b]);
});

test("a legacy free-text edit and its calendar replacement restore the same date in either undo order", () => {
  const { s, keys: [a, b] } = offlineDates();
  const original = "2026-03-14";
  s.event.dateISO = original;
  for (const row of s.event.facts) row.value = original;
  const reload = stub => normalizeStubFacts(JSON.parse(JSON.stringify(stub)));
  const legacy = applyCorrection(s, { factId: a, value: "Late spring" });
  delete legacy.corrections[0].previousDateISO;
  const answered = applyCorrection(reload(legacy), { factId: b, value: "2026-05-20" });
  for (const saved of withVenueMerges(answered)) {
    for (const [first, second] of [[b, a], [a, b]]) {
      const remaining = reload(undoCorrection(reload(saved), first));
      assert.equal(remaining.event.dateISO, first === a ? "2026-05-20" : undefined);
      const restored = reload(undoCorrection(remaining, second));
      assert.deepEqual(restored.event.facts.filter(f => f.id === "date").map(f => f.value), [original, original]);
      assert.equal(restored.event.dateISO, original);
      assert.deepEqual(blockers(restored), []);
    }
  }
});

test("stale date history cannot prevent undo from restoring a missing date", () => {
  const s = makeStub();
  delete s.event.dateISO;
  const key = factKey(s.event.facts.find(f => f.id === "date"));
  const repaired = applyCorrection(s, { factId: key, value: "2026-05-01" });
  repaired.corrections.push({ ...repaired.corrections.at(-1), id: "stale", clientEntityKey: "ce-stale" });
  const restored = undoCorrection(repaired, key);
  assert.equal(restored.event.dateISO, undefined);
  assert.deepEqual(blockers(restored).map(questionKey), [key]);
});

const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
const { keepCrossTabSelection } = await import("../src/customer/studio/versions/versions.ts");

function performanceStub() {
  const stub = makeStub();
  stub.event.dateISO = "2026-01-30";
  stub.event.venue = "Hall A";
  stub.event.facts = uniqueFacts([
    { id: "date", value: stub.event.dateISO, label: "30 Jan", source: "page", confidence: 1, provenance: "live", performances: [
      { dateISO: "2026-01-24" },
      { dateISO: "2026-01-30", venue: "Hall A" },
      { dateISO: "2026-02-01", venue: "Hall B" },
    ] },
    { id: "venue", value: "Hall A", label: "Hall A", source: "page", confidence: 1, provenance: "live" },
  ]);
  return { stub, keys: stub.event.facts.map(factKey) };
}

for (const [path, merge] of [
  ["wall sync", (winner, peer) => mergePeerStub({ ...winner, updatedAt: 500 }, { ...peer, updatedAt: 400 })],
  ["cross-tab selection", (winner, peer) => keepCrossTabSelection(winner, { stubId: winner.id, remoteStub: peer })],
]) {
  const savedMerge = (winner, peer) => normalizeStubFacts(JSON.parse(JSON.stringify(merge(winner, peer))));

  test(`${path} cannot use the losing date's venue confirmation for the winning date`, () => {
    const { stub, keys } = performanceStub();
    const [date, venue] = keys;
    const winner = applyCorrection(stub, { factId: date, value: "2026-01-24", now: new Date(100) });
    const peerDate = applyCorrection(stub, { factId: date, value: "2026-01-30", now: new Date(200) });
    const peer = applyCorrection(peerDate, { factId: venue, value: "Hall A", now: new Date(300) });
    const saved = savedMerge(winner, peer);
    assert.equal(saved.event.dateISO, "2026-01-24");
    assert.equal(saved.event.venue, "Hall A");
    assert.deepEqual(saved.corrections.map(c => c.id), [...winner.corrections, ...peer.corrections].map(c => c.id));
    assert.deepEqual(requiredBlockers(saved).map(questionKey), keys);
    const priorFormat = { ...saved };
    delete priorFormat.performanceCorrectionIds;
    assert.deepEqual(requiredBlockers(priorFormat).map(questionKey), keys);

    const confirmed = applyCorrection(saved, { factId: venue, value: "Hall A", now: new Date(50) });
    assert.deepEqual(requiredBlockers(confirmed), []);
    assert.deepEqual(requiredBlockers(undoCorrection(confirmed, venue)).map(questionKey), keys);
  });

  test(`${path} preserves the winning venue confirmation after a later peer date and venue undo`, () => {
    const { stub, keys: [date, venue] } = performanceStub();
    const chosen = applyCorrection(stub, { factId: date, value: "2026-01-24", now: new Date(100) });
    const winner = applyCorrection(chosen, { factId: venue, value: "Hall A", now: new Date(200) });
    const peerDate = applyCorrection(winner, { factId: date, value: "2026-02-01", now: new Date(300) });
    const peer = undoCorrection(peerDate, venue, new Date(400));
    const saved = savedMerge(winner, peer);
    assert.deepEqual(requiredBlockers(saved), []);
    const priorFormat = { ...saved };
    delete priorFormat.performanceCorrectionIds;
    assert.deepEqual(requiredBlockers(priorFormat), []);
    assert.deepEqual(requiredBlockers(undoCorrection(saved, venue)).map(questionKey), [date, venue]);
  });

  test(`${path} uses edit order for venue confirmation and date undo after clock rollback`, () => {
    const { stub, keys: [date, venue] } = performanceStub();
    const chosen = applyCorrection(stub, { factId: date, value: "2026-01-24", id: "chosen", now: new Date(300) });
    const winner = applyCorrection(chosen, { factId: venue, value: "Hall A", id: "confirmed", now: new Date(200) });
    const peer = applyCorrection(stub, { factId: date, value: "2026-02-01", id: "peer-date", now: new Date(150) });
    const saved = savedMerge(winner, peer);
    assert.deepEqual(saved.corrections.map(c => c.id), ["peer-date", "confirmed", "chosen"]);
    assert.deepEqual(requiredBlockers(saved), []);

    const otherDate = applyCorrection(saved, { factId: date, value: "2026-02-01", id: "other-date", now: new Date(100) });
    const restored = undoCorrection(otherDate, date, new Date(50));
    const nextPeer = applyCorrection(peer, { factId: date, value: "2026-01-30", id: "next-peer-date", now: new Date(350) });
    const remerged = savedMerge(restored, nextPeer);
    assert.equal(remerged.event.dateISO, "2026-01-24");
    assert.deepEqual(requiredBlockers(remerged).map(questionKey), [date, venue]);
  });
}

function offlineDates() {
  const s = makeStub();
  delete s.event.dateISO;
  s.event.facts = uniqueFacts(["Spring", "Summer"].map(value => ({
    id: "date", value, label: "Date", source: "page", confidence: 1, provenance: "live",
  })));
  const keys = s.event.facts.map(factKey);
  const winner = applyCorrection(s, { factId: keys[0], value: "2026-04-01", now: new Date(100) });
  const peer = applyCorrection(s, { factId: keys[1], value: "2026-05-01", now: new Date(200) });
  return { s, keys, winner: { ...winner, updatedAt: 300 }, peer: { ...peer, updatedAt: 200 } };
}

function withVenueMerges(saved) {
  const remoteStub = applyCorrection(saved, { factId: "venue", value: "Town Hall", id: "venue-edit" });
  const reload = stub => normalizeStubFacts(JSON.parse(JSON.stringify(stub)));
  const tab = reload(keepCrossTabSelection(saved, { stubId: saved.id, remoteStub }));
  const peer = applyCorrection(remoteStub, { factId: "venue", value: "City Hall", id: "venue-edit-2" });
  return [saved, tab, reload(mergePeerStub({ ...tab, updatedAt: 500 }, { ...peer, updatedAt: 400 }))];
}

test("unchanged legacy confirmations keep their history and Undo after reload and sync", () => {
  const s = makeStub();
  s.event.dateISO = "2026-04-01";
  s.event.facts = uniqueFacts([{
    id: "date", value: s.event.dateISO, label: "1 Apr", source: "page", confidence: 1, kept: true, provenance: "live",
  }]);
  const key = factKey(s.event.facts[0]);
  const confirmed = applyCorrection(s, { factId: key, value: s.event.dateISO, id: "confirmed" });
  delete confirmed.corrections[0].previousDateISO;
  for (const keyed of [true, false]) {
    const saved = JSON.parse(JSON.stringify(confirmed));
    if (!keyed) delete saved.corrections[0].clientEntityKey;
    for (const stub of withVenueMerges(normalizeStubFacts(saved))) {
      const row = stub.event.facts[0];
      assert.equal(factGroup(stub, row), "corrected");
      assert.equal(activeCorrection(stub, key)?.id, "confirmed");
      const back = undoCorrection(stub, key);
      assert.equal(back.corrections.at(-1).undoes, "confirmed");
      assert.deepEqual(back.corrections.slice(0, -1), stub.corrections);
      assert.deepEqual(back.event, stub.event);
      assert.equal(factGroup(back, row), "source");
      assert.equal(undoCorrection(back, key), back);
    }
  }
});

test("undoing an unchanged legacy confirmation cannot copy a row date into a missing event date", () => {
  const { s, keys } = offlineDates();
  const value = "2026-04-01";
  Object.assign(s.event.facts[0], { value, label: "1 Apr", kept: true });
  const confirmed = applyCorrection(s, { factId: keys[0], value });
  delete confirmed.corrections[0].previousDateISO;
  delete confirmed.event.dateISO;
  const back = undoCorrection(normalizeStubFacts(JSON.parse(JSON.stringify(confirmed))), keys[0]);
  assert.equal(back.corrections.at(-1).undoes, confirmed.corrections[0].id);
  assert.equal(back.event.dateISO, undefined);
  assert.deepEqual(blockers(back).map(questionKey), keys);
});

test("undo of a repeated legacy confirmation exposes the earlier answer and its missing date snapshot", () => {
  const { winner, keys } = offlineDates();
  const confirmed = applyCorrection(winner, { factId: keys[0], value: winner.event.dateISO, id: "confirmed" });
  delete confirmed.corrections.at(-1).previousDateISO;
  const saved = normalizeStubFacts(JSON.parse(JSON.stringify(confirmed)));
  assert.equal(activeCorrection(saved, keys[0])?.id, "confirmed");
  const back = undoCorrection(saved, keys[0]);
  assert.equal(back.event.dateISO, winner.event.dateISO);
  assert.equal(activeCorrection(back, keys[0])?.id, winner.corrections[0].id);
  assert.deepEqual(blockers(undoCorrection(back, keys[0])).map(questionKey), keys);
});

test("legacy merged audit does not let a losing peer keep the withdrawn date printable", () => {
  const { keys, winner, peer } = offlineDates();
  const corrections = structuredClone([...winner.corrections, ...peer.corrections]);
  for (const entry of corrections) delete entry.previousDateISO;
  const saved = normalizeStubFacts(JSON.parse(JSON.stringify({ ...winner, corrections })));
  assert.equal(saved.dateCorrectionIds, undefined);
  assert.equal(saved.auditOnlyDateIds, undefined);
  for (const stub of withVenueMerges(saved)) {
    const restored = undoCorrection(stub, keys[0]);
    assert.equal(restored.event.facts[0].value, "Spring");
    assert.equal(restored.event.dateISO, undefined);
    assert.deepEqual(blockers(restored).map(questionKey), keys);
  }
});

test("a later legacy answer must match both its row and the event after a merge", () => {
  for (const matchesRow of [true, false]) {
    const { keys, winner, peer } = offlineDates();
    const later = peer.corrections[0];
    if (matchesRow) winner.event.facts[1].value = later.corrected.value;
    else later.corrected.value = winner.event.dateISO;
    const saved = { ...winner, corrections: [...winner.corrections, later] };
    const merged = withVenueMerges(saved).at(-1);
    const restored = undoCorrection(merged, keys[0]);
    assert.equal(restored.event.dateISO, undefined);
    assert.deepEqual(blockers(restored).map(questionKey), keys);
  }
});

function legacyPeerDates(source, peerValue, peerFirst = false) {
  const { s, keys } = offlineDates();
  Object.assign(s.event.facts[1], source);
  const winner = applyCorrection(s, { factId: keys[0], value: "2026-04-01", now: new Date(100) });
  const peer = applyCorrection(s, { factId: keys[1], value: peerValue, now: new Date(peerFirst ? 50 : 200) });
  const edits = peerFirst ? [peer, winner] : [winner, peer];
  const corrections = edits.flatMap(edit => edit.corrections);
  for (const entry of corrections) delete entry.previousDateISO;
  return { keys, saved: normalizeStubFacts(JSON.parse(JSON.stringify({ ...winner, corrections }))) };
}

test("sequential legacy answers on different rows can confirm the same date", () => {
  const { s, keys } = offlineDates();
  const value = "2026-04-01";
  Object.assign(s.event.facts[1], { value, label: "1 Apr", kept: true });
  const first = applyCorrection(s, { factId: keys[0], value, now: new Date(100) });
  const second = applyCorrection(first, { factId: keys[1], value, now: new Date(200) });
  for (const entry of second.corrections) delete entry.previousDateISO;
  for (const stub of withVenueMerges(normalizeStubFacts(JSON.parse(JSON.stringify(second))))) {
    assert.equal(activeCorrection(stub, keys[1])?.kind, "confirm");
    for (const [firstKey, secondKey] of [[keys[1], keys[0]], [keys[0], keys[1]]]) {
      const back = normalizeStubFacts(JSON.parse(JSON.stringify(undoCorrection(stub, firstKey))));
      assert.equal(back.event.dateISO, value);
      assert.deepEqual(blockers(back), []);
      assert.deepEqual(blockers(undoCorrection(back, secondKey)).map(questionKey), keys);
    }
  }
});

for (const peerFact of ["date", "venue"]) {
  test(`a classified losing peer ${peerFact} edit preserves a sequential legacy confirmation`, () => {
    const { s, keys } = offlineDates();
    const value = "2026-04-01";
    Object.assign(s.event.facts[1], { value, label: "1 Apr", kept: true });
    const first = applyCorrection(s, { factId: keys[0], value, now: new Date(100) });
    const winner = applyCorrection(first, { factId: keys[1], value, now: new Date(200) });
    for (const entry of winner.corrections) delete entry.previousDateISO;
    const peer = applyCorrection(s, {
      factId: peerFact === "date" ? keys[0] : "venue",
      value: peerFact === "date" ? "2026-05-01" : "Town Hall",
      now: new Date(150),
    });
    const reload = stub => normalizeStubFacts(JSON.parse(JSON.stringify(stub)));
    for (const merged of [
      mergePeerStub({ ...winner, updatedAt: 300 }, { ...peer, updatedAt: 200 }),
      keepCrossTabSelection(winner, { stubId: s.id, remoteStub: peer }),
    ]) {
      for (const saved of withVenueMerges(reload(merged))) {
        assert.ok(saved.corrections.some(c => c.id === peer.corrections[0].id));
        assert.equal(activeCorrection(saved, keys[1])?.id, winner.corrections[1].id);
        for (const [firstKey, secondKey] of [[keys[0], keys[1]], [keys[1], keys[0]]]) {
          const back = reload(undoCorrection(saved, firstKey));
          assert.equal(back.event.dateISO, value);
          assert.deepEqual(blockers(back), []);
          assert.deepEqual(blockers(undoCorrection(back, secondKey)).map(questionKey), keys);
        }
      }
    }
  });
}

test("a losing legacy confirmation matching the printed date cannot keep it after undo", () => {
  const value = "2026-04-01";
  for (const [confidence, kept] of [[0.3, false], [0.3, true], [1, false], [1, true]]) {
    const { keys, saved } = legacyPeerDates({ value, label: "1 Apr", confidence, kept }, value);
    assert.equal(saved.corrections[1].kind, "confirm");
    for (const stub of withVenueMerges(saved)) {
      assert.equal(activeCorrection(stub, keys[1]), undefined);
      const restored = undoCorrection(stub, keys[0]);
      assert.equal(restored.event.dateISO, undefined);
      assert.deepEqual(blockers(restored).map(questionKey), keys);
      assert.equal(undoCorrection(restored, keys[1]), restored);
    }
  }
});

test("undoing a losing legacy edit cannot pass its source date to the winning answer", () => {
  for (const peerFirst of [true, false]) {
    const { keys, saved } = legacyPeerDates({ value: "2026-03-01" }, "2026-05-01", peerFirst);
    for (const stub of withVenueMerges(saved)) {
      const first = undoCorrection(stub, keys[1]);
      assert.equal(first.event.dateISO, "2026-04-01");
      const restored = undoCorrection(JSON.parse(JSON.stringify(first)), keys[0]);
      assert.equal(restored.event.dateISO, undefined);
      assert.deepEqual(blockers(restored).map(questionKey), keys);
      assert.equal(activeCorrection(restored, keys[1]), undefined);
      assert.deepEqual(restored.corrections.slice(0, 2), saved.corrections);
    }
  }
});

for (const [original, legacy, peerValue = "2026-05-01", legacyPeer = true] of [
  [undefined, false, "Late spring", false],
  [undefined, false, "Late spring"],
  [undefined, false],
  [undefined, true],
  ["2026-02-01", false],
  ["2026-02-01", true],
  ["2026-05-01", false],
  ["2026-05-01", false, "2026-05-01", false],
  ["2026-05-01", true], // A matching row alone does not show the event inherited the peer edit.
]) {
  test(`a saved peer undo preserves the winning ${legacy ? "row" : "snapshot"} date (${original ?? "missing"}, ${legacyPeer ? "legacy" : "current"} peer ${peerValue})`, () => {
    const { s, keys } = offlineDates();
    if (original) {
      s.event.dateISO = original;
      s.event.facts[0].value = original;
    }
    s.event.facts[1].value = "2026-03-01";
    const peer = applyCorrection(legacyPeer ? s : { ...s, event: { ...s.event, dateISO: "2026-03-01" } }, { factId: keys[1], value: peerValue, now: new Date(50) });
    const [edit, undo] = undoCorrection(peer, keys[1], new Date(150)).corrections;
    if (legacyPeer) delete edit.previousDateISO;
    const winner = applyCorrection(s, { factId: keys[0], value: "2026-04-01", now: new Date(100) });
    const [answer] = winner.corrections;
    if (legacy) delete answer.previousDateISO;
    for (const olderSnapshot of [false, true]) {
      const winningAnswer = { ...answer };
      if (olderSnapshot) delete winningAnswer.previousDateAnswerId;
      const saved = { ...winner, corrections: [edit, winningAnswer, undo] };
      for (const stub of withVenueMerges(saved)) {
        const restored = undoCorrection(stub, keys[0]);
        assert.equal(restored.event.facts[0].value, s.event.facts[0].value);
        assert.equal(restored.event.dateISO, original);
        assert.deepEqual(blockers(restored).map(questionKey), original ? [] : keys);
      }
    }
  });
}

test("linked calendar answers with custom IDs pass the original snapshot on out-of-order undo", () => {
  const { s, keys } = offlineDates();
  const first = applyCorrection(s, { factId: keys[0], value: "2026-04-01", id: "first" });
  const second = applyCorrection(first, { factId: keys[1], value: "2026-05-01", id: "second" });
  for (const stub of withVenueMerges(second)) {
    const oneLeft = undoCorrection(stub, keys[0]);
    assert.equal(oneLeft.event.dateISO, "2026-05-01");
    const restored = undoCorrection(normalizeStubFacts(JSON.parse(JSON.stringify(oneLeft))), keys[1]);
    assert.equal(restored.event.dateISO, undefined);
    assert.deepEqual(blockers(restored).map(questionKey), keys);
  }
});

test("a real answer matching an earlier losing edit inherits the winning snapshot", () => {
  const value = "2026-05-01";
  const { keys, saved } = legacyPeerDates({ value: "2026-03-01", confidence: 0.3, kept: false }, value);
  const edited = applyCorrection(saved, { factId: keys[1], value, id: "local" });
  const oneLeft = undoCorrection(edited, keys[0]);
  assert.equal(oneLeft.event.dateISO, value);
  assert.equal(activeCorrection(oneLeft, keys[1])?.id, "local");
  const restored = undoCorrection(JSON.parse(JSON.stringify(oneLeft)), keys[1]);
  assert.equal(restored.event.dateISO, undefined);
  assert.deepEqual(blockers(restored).map(questionKey), keys);
  assert.deepEqual(restored.event.facts[1], saved.event.facts[1]);
  assert.equal(activeCorrection(restored, keys[1]), undefined);
});

test("legacy sequential answers on distinct rows retain the later applied date on undo", () => {
  const { s, keys } = offlineDates();
  const first = applyCorrection(s, { factId: keys[0], value: "2026-04-01" });
  const second = applyCorrection(first, { factId: keys[1], value: "2026-05-01" });
  const saved = JSON.parse(JSON.stringify(second));
  for (const entry of saved.corrections) delete entry.previousDateISO;
  for (const stub of withVenueMerges(saved)) {
    const restored = undoCorrection(stub, keys[0]);
    assert.equal(restored.event.dateISO, "2026-05-01");
    assert.deepEqual(blockers(restored), []);
  }
});

for (const prior of ["2026-04-01", "Late spring"]) {
  test(`legacy sequential undo restores the preceding answer ${prior} across date rows`, () => {
    const { s, keys: [a, b] } = offlineDates();
    const original = prior === "Late spring" ? "2026-03-14" : "Summer";
    s.event.facts[1].value = original;
    const reload = stub => normalizeStubFacts(JSON.parse(JSON.stringify(stub)));
    const first = applyCorrection(s, { factId: a, value: prior, now: new Date(200) });
    const second = applyCorrection(first, { factId: b, value: "2026-05-01", now: new Date(100) });
    for (const entry of second.corrections) {
      delete entry.previousDateISO;
      delete entry.previousDateAnswerId;
      delete entry.previousDateClearedBy;
    }
    const expected = prior === "Late spring" ? undefined : prior;
    for (const saved of withVenueMerges(reload(second))) {
      const june = applyCorrection(saved, { factId: a, value: "2026-06-01", now: new Date(300) });
      const stillJune = reload(undoCorrection(june, b, new Date(400)));
      assert.equal(stillJune.event.dateISO, "2026-06-01");
      const restored = [reload(undoCorrection(saved, b)), reload(undoCorrection(stillJune, a))];
      for (const stub of restored) {
        assert.equal(stub.event.dateISO, expected);
        assert.deepEqual(stub.event.facts.map(f => f.value), [prior, original]);
        assert.equal(activeCorrection(stub, a)?.corrected.value, prior);
        assert.deepEqual(blockers(stub).map(questionKey), expected ? [] : [a, b]);
      }

      const stillMay = reload(undoCorrection(saved, a));
      assert.equal(stillMay.event.dateISO, "2026-05-01");
      assert.equal(undoCorrection(stillMay, b).event.dateISO, undefined);
    }
  });
}

test("legacy undo falls back to the row when preceding date history is forked or unknown", () => {
  const { s, keys: [a, b] } = offlineDates();
  const first = applyCorrection(s, { factId: a, value: "2026-04-01", now: new Date(100) });
  const second = applyCorrection(first, { factId: b, value: "2026-05-01", now: new Date(200) });
  const venueFork = applyCorrection(s, { factId: "venue", value: "Town Hall", now: new Date(150) });
  for (const entry of second.corrections) {
    delete entry.previousDateISO;
    delete entry.previousDateAnswerId;
    delete entry.previousDateClearedBy;
  }
  for (const corrections of [
    [...second.corrections, ...venueFork.corrections],
    [{ ...second.corrections[0], id: "unknown-position" }, second.corrections[1]],
  ]) {
    const saved = normalizeStubFacts(JSON.parse(JSON.stringify({ ...second, corrections })));
    assert.equal(undoCorrection(saved, b).event.dateISO, undefined);
  }
});

test("undo after peer sync restores the winning event's missing date and both blockers", () => {
  const { keys, winner, peer } = offlineDates();
  const merged = JSON.parse(JSON.stringify(mergePeerStub(peer, winner)));
  assert.equal(merged.event.dateISO, "2026-04-01");
  assert.deepEqual(merged.corrections, JSON.parse(JSON.stringify([...winner.corrections, ...peer.corrections])));
  const restored = undoCorrection(merged, keys[0]);
  assert.equal(restored.event.dateISO, undefined);
  assert.deepEqual(blockers(restored).map(questionKey), keys);
  assert.equal(undoCorrection(restored, keys[1]), restored);
});

test("an unreadable date order still excludes classified peer answers", () => {
  const { s, keys: [a, b] } = offlineDates();
  Object.assign(s.event.facts[1], { value: "2026-05-01", label: "1 May", kept: true });
  const winner = applyCorrection(s, { factId: a, value: "2026-04-01", now: new Date(100) });
  const peer = applyCorrection(s, { factId: b, value: "2026-05-01", now: new Date(200) });
  const merged = mergePeerStub(winner, peer);
  const saved = { ...merged, dateCorrectionIds: [peer.corrections[0].id, false] };
  assert.equal(activeCorrection(saved, b), undefined);
  assert.equal(activeCorrection(saved, a)?.id, winner.corrections[0].id);
  const undone = undoCorrection(saved, a);
  assert.equal(undone.event.dateISO, undefined);
  assert.deepEqual(blockers(undone).map(questionKey), [a, b]);
});

test("a peer undo of the same answer stays audit-only through another merge and local edits", () => {
  const { keys, winner, peer } = offlineDates();
  const withdrawn = undoCorrection(winner, keys[0], new Date(150));
  const merged = mergePeerStub(mergePeerStub(winner, withdrawn), peer);
  const edited = applyCorrection(merged, { factId: keys[1], value: "2026-06-01", now: new Date(400) });
  const back = undoCorrection(edited, keys[1]);
  assert.equal(back.event.dateISO, "2026-04-01");
  assert.equal(undoCorrection(back, keys[0]).event.dateISO, undefined);
});

test("cross-tab history keeps peer dates for audit without making them local answers", () => {
  const { s, winner, peer, keys } = offlineDates();
  const conflict = { stubId: s.id, remoteStub: peer };
  const merged = keepCrossTabSelection(winner, conflict);
  assert.equal(undoCorrection(merged, keys[0]).event.dateISO, undefined);
  const untouched = keepCrossTabSelection(s, conflict);
  assert.deepEqual(untouched.corrections, peer.corrections);
  assert.equal(undoCorrection(untouched, keys[1]), untouched);
});

test("a peer clock rollback cannot revive an undone venue when the winner has no corrections", () => {
  const s = makeStub();
  delete s.event.venue;
  s.event.facts = uniqueFacts([
    { id: "venue", value: "pending", label: "Venue", source: "page", confidence: 0, provenance: "pending" },
    { id: "date", value: s.event.dateISO, label: "Date", source: "page", confidence: 1, provenance: "live" },
  ]);
  const [venue, date] = s.event.facts.map(factKey);
  const answered = applyCorrection(s, { factId: venue, value: "Town Hall", now: new Date(200) });
  const undone = undoCorrection(answered, venue, new Date(100));
  const peer = applyCorrection(undone, { factId: date, value: "2026-05-01", now: new Date(300) });
  const winner = { ...s, updatedAt: 400 };
  peer.updatedAt = 300;

  for (const merged of [
    mergePeerStub(winner, peer),
    keepCrossTabSelection(winner, { stubId: s.id, remoteStub: peer }),
  ]) {
    assert.deepEqual(requiredBlockers(merged).map(questionKey), [venue]);
    assert.deepEqual(merged.corrections, peer.corrections);
    assert.deepEqual(merged.dateCorrectionIds, []);
    assert.equal(undoCorrection(merged, date), merged);
  }
});

function legacyDateAfterMerge() {
  const s = makeStub();
  delete s.event.dateISO;
  s.event.facts = uniqueFacts([
    { id: "date", value: "pending", label: "Date", source: "page", confidence: 0, provenance: "pending" },
  ]);
  const key = factKey(s.event.facts[0]);
  const peer = applyCorrection(s, { factId: key, value: "2026-05-10", id: "peer", now: new Date(200) });
  const merged = mergePeerStub({ ...s, updatedAt: 300 }, { ...peer, updatedAt: 200 });
  assert.deepEqual(merged.dateCorrectionIds, []);
  // The old editor updates the event and audit only, retaining unknown stub fields.
  const { event, corrections } = applyCorrection(merged, { factId: key, value: "2026-05-20", id: "legacy", now: new Date(100) });
  delete corrections.at(-1).previousDateISO;
  const saved = { ...merged, event, corrections };
  return { key, saved: normalizeStubFacts(JSON.parse(JSON.stringify(saved))) };
}

test("an older tab's date clears a merged pending row on reload and Undo leaves peer history inactive", () => {
  const { key, saved } = legacyDateAfterMerge();
  assert.deepEqual(blockers(saved), []);
  assert.equal(activeCorrection(saved, key)?.id, "legacy");
  const back = undoCorrection(saved, key);
  assert.equal(back.event.dateISO, undefined);
  assert.deepEqual(blockers(back).map(questionKey), [key]);
  assert.equal(activeCorrection(back, key), undefined);
  assert.deepEqual(back.corrections.slice(0, 2), saved.corrections);
});

test("legacy answers survive a new edit and a second merge despite clock rollback", () => {
  const { key, saved } = legacyDateAfterMerge();
  const next = applyCorrection(saved, { factId: key, value: "2026-05-30", id: "next", now: new Date(50) });
  const remoteStub = applyCorrection(saved, { factId: key, value: "2026-06-01", id: "remote" });
  for (const local of [saved, next]) {
    const merged = keepCrossTabSelection(local, { stubId: saved.id, remoteStub });
    assert.equal(activeCorrection(merged, key)?.id, local === saved ? "legacy" : "next");
    const answered = local === saved ? merged : undoCorrection(merged, key);
    assert.equal(activeCorrection(answered, key)?.id, "legacy");
    assert.equal(activeCorrection(undoCorrection(answered, key), key), undefined);
  }
});

test("undoing the middle, first and last date answers restores all three blockers", () => {
  const { s } = offlineDates();
  s.event.facts = uniqueFacts(["Spring", "Summer", "Autumn"].map(value => ({
    id: "date", value, label: "Date", source: "page", confidence: 0.3, provenance: "live",
  })));
  const keys = s.event.facts.map(factKey);
  const april = applyCorrection(s, { factId: keys[0], value: "2026-04-01" });
  const may = applyCorrection(april, { factId: keys[1], value: "2026-05-01" });
  const june = applyCorrection(may, { factId: keys[2], value: "2026-06-01" });
  for (const stub of withVenueMerges(june)) {
    const remaining = undoCorrection(undoCorrection(stub, keys[1]), keys[0]);
    assert.equal(remaining.event.dateISO, "2026-06-01");
    const restored = undoCorrection(JSON.parse(JSON.stringify(remaining)), keys[2]);
    assert.equal(restored.event.dateISO, undefined);
    assert.deepEqual(blockers(restored).map(questionKey), keys);
  }
});

test("a legacy venue edit at the winning date's position exposes a fork before a peer confirmation", () => {
  const { s, keys } = offlineDates();
  const value = "2026-04-01";
  Object.assign(s.event.facts[1], { value, label: "1 Apr", kept: true });
  const winner = applyCorrection(s, { factId: keys[0], value, now: new Date(100) });
  const venue = applyCorrection(s, { factId: "venue", value: "Town Hall", now: new Date(200) });
  const peer = applyCorrection(venue, { factId: keys[1], value, now: new Date(300) });
  const corrections = [...winner.corrections, ...peer.corrections];
  for (const entry of corrections) {
    delete entry.previousDateISO;
    delete entry.previousDateClearedBy;
  }
  for (const stub of withVenueMerges({ ...winner, corrections })) {
    const restored = undoCorrection(stub, keys[0]);
    assert.equal(restored.event.dateISO, undefined);
    assert.deepEqual(blockers(restored).map(questionKey), keys);
    assert.equal(activeCorrection(stub, keys[1]), undefined);
    assert.equal(undoCorrection(restored, keys[1]), restored);
    assert.ok(restored.corrections.some(c => c.id === peer.corrections.at(-1).id));
  }
});

for (const original of ["2026-05-01", undefined]) {
  test(`a forked peer undo cannot replace an unlinked ${original ?? "missing"} snapshot after a venue edit`, () => {
    const { s, keys } = offlineDates();
    s.event.dateISO = "2026-03-01";
    const peer = applyCorrection(s, { factId: keys[1], value: original ?? "Springtime", now: new Date(50) });
    const [edit, undo] = undoCorrection(peer, keys[1], new Date(200)).corrections;
    s.event.dateISO = original;
    const venue = applyCorrection(s, { factId: "venue", value: "Town Hall", now: new Date(100) });
    const winner = applyCorrection(venue, { factId: keys[0], value: "2026-04-01", now: new Date(150) });
    delete winner.corrections.at(-1).previousDateAnswerId;
    delete winner.corrections.at(-1).previousDateClearedBy;
    const saved = { ...winner, corrections: [edit, ...winner.corrections, undo] };
    assert.equal(undoCorrection(saved, keys[0]).event.dateISO, original);
  });
}

test("shared date recovery requires a displayed answer and restores the missing date on undo", () => {
  const s = makeStub();
  delete s.event.dateISO;
  s.event.facts = uniqueFacts([
    { id: "date", value: "pending", label: "Date", source: "one", confidence: 0, provenance: "pending" },
    { id: "date", value: "pending", label: "Date", source: "two", confidence: 0, provenance: "pending" },
  ]);
  const keys = s.event.facts.map(factKey);
  const text = applyCorrection(s, { factId: keys[0], value: "late spring", id: "text" });
  assert.equal(blockers(text).length, 2);
  const answer = applyCorrection(text, { factId: keys[1], value: "2026-05-20", id: "calendar" });
  assert.deepEqual(blockers(answer), []);
  const peerUndo = undoCorrection(answer, keys[1]);
  const merged = mergePeerStub({ ...answer, updatedAt: 2 }, { ...peerUndo, updatedAt: 1 });
  const displayed = merged.event.facts[1];
  assert.equal(factGroup(merged, displayed), "unsure");
  assert.ok(dates(merged).some(q => questionKey(q) === keys[1]));
  assert.ok(blockers(merged).length > 0);
  const stale = structuredClone(answer);
  stale.event.facts[1].label = "outdated label";
  assert.ok(blockers(stale).length > 0);
  const restored = undoCorrection(JSON.parse(JSON.stringify(answer)), keys[1]);
  assert.equal(restored.event.dateISO, undefined);
  assert.equal(blockers(restored).length, 2);
});
