import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { registerHooks } = await import("node:module");
registerHooks({ resolve(name, context, next) {
  if (name === "server-only") return { shortCircuit: true, url: "data:text/javascript,export {}" };
  if (name.endsWith(".module.css")) return { shortCircuit: true, url: "data:text/javascript,export default {}" };
  return next(name, context);
} });

const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { factKey } = await import("../src/customer/studio/facts/identity.ts");
const { applyCorrection, undoCorrection, changesPrintedStub } = await import("../src/customer/studio/facts/corrections.ts");
const { isFactIncluded, includedExtraFacts } = await import("../src/customer/studio/facts/inclusion.ts");
const { planBackFacts } = await import("../src/customer/studio/facts/fit.ts");
const { toggleKept, setHidden } = await import("../src/customer/studio/editor/ops.ts");

const pending = (value = "Pending") => ({ id: "note", label: "Note", value, source: "fixture", confidence: 0, provenance: "pending", kept: true });
const makeStub = (facts) => newStub({ type: "generic", title: "Fixture", venue: "Hall", dateISO: "2026-10-10", facts }, "fixture");
const keys = (facts) => facts.map(factKey);
function expectSelected(stub, expected) {
  assert.deepEqual(keys(includedExtraFacts(stub)), expected);
  assert.deepEqual(keys(planBackFacts(stub).listed), expected);
  assert.deepEqual(planBackFacts(stub).excluded, []);
}

test("answer, remove, re-add, hide and undo preserve provenance and correction history", () => {
  const original = makeStub([pending()]);
  const key = factKey(original.event.facts[0]);
  expectSelected(original, []);
  assert.equal(toggleKept(original, key), original);
  const answered = applyCorrection(original, { factId: key, value: "Balcony" });
  assert.equal(answered.event.facts[0].provenance, "pending");
  assert.equal(answered.corrections[0].original.value, "Pending");
  assert.equal(isFactIncluded(answered, answered.event.facts[0]), true);
  expectSelected(answered, [key]);
  const removed = toggleKept(answered, key);
  assert.equal(removed.event.facts[0].kept, false);
  expectSelected(removed, []);
  const added = toggleKept(removed, key);
  expectSelected(added, [key]);
  assert.deepEqual(added.corrections, answered.corrections);
  const hidden = setHidden(added, key, true);
  expectSelected(hidden, []);
  const unhidden = toggleKept(hidden, key);
  expectSelected(unhidden, [key]);
  assert.equal(unhidden.personal.hiddenFields.includes(key), false);
  const undone = undoCorrection(unhidden, key);
  assert.equal(undone.event.facts[0].provenance, "pending");
  assert.equal(undone.event.facts[0].value, "Pending");
  assert.equal(undone.corrections.length, 2);
  expectSelected(undone, []);
  assert.equal(toggleKept(undone, key), undone);
});

test("print change notice follows the proposed answer and visibility", () => {
  const original = makeStub([{ ...pending(), kept: false }]);
  const key = factKey(original.event.facts[0]);
  assert.equal(changesPrintedStub(original, key, "Balcony"), true);
  assert.equal(changesPrintedStub(original, key, "pending"), false);
  assert.equal(changesPrintedStub(original, key, "  "), false);
  for (const hidden of ["facts", "note", key]) {
    const concealed = setHidden(original, hidden, true);
    assert.equal(changesPrintedStub(concealed, key, "Balcony"), false, hidden);
  }
  const unselectedLive = makeStub([{ ...pending("Balcony"), provenance: "live", kept: false }]);
  assert.equal(changesPrintedStub(unselectedLive, factKey(unselectedLive.event.facts[0]), "Balcony"), true);
  const answered = applyCorrection(original, { factId: key, value: "Balcony" });
  assert.equal(changesPrintedStub(answered, key, "Balcony"), false);
  assert.equal(changesPrintedStub(answered, key, "Front row"), true);
  assert.equal(changesPrintedStub(answered, key, "Pending"), true);
  assert.equal(changesPrintedStub(setHidden(answered, key, true), key, "Front row"), false);
  const duplicate = makeStub([pending(), pending()]);
  assert.equal(changesPrintedStub(duplicate, "note", "Balcony"), false);
  assert.equal(changesPrintedStub(original, "unknown", "Balcony"), false);
  assert.equal(changesPrintedStub(original, "date", "2026-02-31"), false);
  assert.equal(changesPrintedStub(setHidden(original, "venue", true), "venue", "New hall"), false);
});

test("placeholder answers and pending rows without matching active history remain ineligible", () => {
  for (const value of ["", "   ", "pending", " Not Known Yet "]) {
    const original = makeStub([pending()]);
    const key = factKey(original.event.facts[0]);
    const answered = applyCorrection(original, { factId: key, value });
    expectSelected(answered, []);
    assert.equal(toggleKept(answered, key), answered);
  }
  const original = makeStub([pending("A value without history")]);
  expectSelected(original, []);
  assert.equal(toggleKept(original, factKey(original.event.facts[0])), original);
});

test("malformed saved values are ineligible alongside valid pending answers", () => {
  const original = makeStub([pending(), { ...pending(), id: "other", provenance: "verified" }]);
  const key = factKey(original.event.facts[0]);
  const answered = applyCorrection(original, { factId: key, value: "Balcony" });
  for (const value of [null, 42, {}, undefined]) {
    for (const index of [0, 1]) {
      const facts = answered.event.facts.map((f, i) => i === index ? { ...f, value } : f);
      const stub = { ...answered, event: { ...answered.event, facts } };
      assert.equal(isFactIncluded(stub, facts[index]), false);
      if (index === 1) assert.equal(isFactIncluded(stub, facts[0]), true);
    }
    const corrections = answered.corrections.map(c => ({ ...c, corrected: { ...c.corrected, value } }));
    assert.equal(isFactIncluded({ ...answered, corrections }, answered.event.facts[0]), false);
  }
});

test("a malformed correction does not suppress a valid sibling answer when sharing", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const original = makeStub([pending(), pending()]);
  const [a, b] = keys(original.event.facts);
  const first = applyCorrection(original, { factId: a, value: "Balcony" });
  const both = applyCorrection(first, { factId: b, value: "Front row" });
  both.corrections[1].corrected.value = null;
  expectSelected(publicStub(publicStub(both)), [a]);
  delete both.corrections[1].corrected;
  expectSelected(publicStub(publicStub(both)), [a]);
  await expectPrintHashes(both);
});

test("correction belongs to one row even when source IDs match and rows reorder", () => {
  const original = makeStub([pending(), pending()]);
  const [a, b] = keys(original.event.facts);
  const answered = applyCorrection(original, { factId: b, value: "Second row" });
  const reordered = { ...answered, event: { ...answered.event, facts: [...answered.event.facts].reverse() } };
  expectSelected(reordered, [b]);
  assert.equal(toggleKept(reordered, a), reordered);
  assert.equal(toggleKept(reordered, "note"), reordered);
  const removed = toggleKept(reordered, b);
  expectSelected(removed, []);
  expectSelected(toggleKept(removed, b), [b]);
  const undone = undoCorrection(reordered, b);
  expectSelected(undone, []);
});

test("kept controls change approval of a hidden answer without changing visibility", async () => {
  const { printedSummary, matchesPrintedSummary, parseSummary } = await import("../src/customer/studio/approval/printed.ts");
  const { localStudioControlSchema, buildDefaultControlDraft, applyControlDraftToStub } = await import("../src/customer/studio/creative/controls.ts");
  const original = makeStub([pending()]);
  const key = factKey(original.event.facts[0]);
  original.versions[0].art.seed = 42;
  let stub = setHidden(applyCorrection(original, { factId: key, value: "Balcony" }), key, true);
  const approved = parseSummary(JSON.stringify(printedSummary(stub)));
  for (const kept of [false, true]) {
    const schema = localStudioControlSchema({ tenantId: "tenant", projectId: stub.id }, "brief",
      { brief: "v1", design: stub.currentVersionId, composition: "v1" }, stub);
    const draft = buildDefaultControlDraft(schema);
    draft.selections.kept_facts = kept ? [key] : [];
    const result = applyControlDraftToStub(stub, schema, draft);
    assert.equal(result.ok, true, result.message);
    stub = result.stub;
    assert.equal(stub.event.facts[0].kept, kept);
    assert.deepEqual(printedSummary(stub).printed, approved.printed);
    assert.equal(matchesPrintedSummary(stub, approved), kept);
    assert.deepEqual(stub.personal.hiddenFields, [key]);
    expectSelected(stub, []);
  }
});

test("sharing twice preserves only eligible answers for display without their history", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const share = stub => publicStub(JSON.parse(JSON.stringify(publicStub(stub))));
  const original = makeStub([pending(), pending("Unverified")]);
  const key = factKey(original.event.facts[0]);
  const answered = applyCorrection(original, { factId: key, value: "Balcony", reason: "Private detail" });
  const shared = share(answered);
  assert.equal("corrections" in shared, false);
  assert.doesNotMatch(JSON.stringify(shared), /Private detail/);
  assert.equal(answered.event.facts[0].provenance, "pending");
  expectSelected(shared, [key]);
  expectSelected(share(setHidden(answered, key, true)), []);
  expectSelected(share(undoCorrection(answered, key)), []);
  expectSelected(share({ ...answered, corrections: [] }), []);
});


test("sharing long answers checks original correction before truncating", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const share = stub => publicStub(JSON.parse(JSON.stringify(publicStub(stub))));
  const original = makeStub([pending(), pending()]);
  const [first, second] = keys(original.event.facts);
  const answer = "A".repeat(500) + " customer answer";
  const answered = applyCorrection(original, { factId: second, value: answer, reason: "Private detail" });
  const shared = share(answered);
  assert.equal(shared.event.facts[1].value, answer.slice(0, 500));
  assert.equal(shared.event.facts[1].provenance, "customer");
  assert.equal(shared.event.facts[1].source, "Customer");
  assert.equal(shared.event.facts[0].provenance, "pending");
  assert.equal("corrections" in shared, false);
  assert.doesNotMatch(JSON.stringify(shared), /Private detail/);
  expectSelected(shared, [second]);
  expectSelected(share(setHidden(answered, second, true)), []);
  expectSelected(share(undoCorrection(answered, second)), []);
  const mismatched = { ...answered, event: { ...answered.event, facts: answered.event.facts.map(f =>
    factKey(f) === second ? { ...f, value: "A".repeat(500) + " different" } : f) } };
  expectSelected(share(mismatched), []);
  assert.notEqual(first, second);
});

test("adding one answer leaves siblings under group or legacy source hides hidden", async () => {
  for (const hide of ["facts", "teams"]) {
    let stub = makeStub([{ ...pending(), id: "teams" }, { ...pending(), id: hide === "facts" ? "winners" : "teams" }]);
    const [a, b] = keys(stub.event.facts);
    stub = applyCorrection(stub, { factId: a, value: "Teams" });
    stub = applyCorrection(stub, { factId: b, value: "Winners" });
    stub = toggleKept(setHidden(stub, hide, true), a);
    expectSelected(stub, [a]);
    assert.deepEqual(stub.personal.hiddenFields, [b]);
    stub.versions[0].context = { personal: { hiddenFields: [b] } };
    await expectPrintHashes(stub);
    expectSelected(toggleKept(stub, b), [a, b]);
  }
});

test("both public projections retain row and group hides past 50 references", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const { hideSelection } = await import("../src/customer/studio/editor/ops.ts");
  const stub = makeStub(Array.from({ length: 51 }, () => pending()));
  const key = factKey(stub.event.facts.at(-1));
  const answered = applyCorrection(stub, { factId: key, value: "Balcony" });
  const hidden = hideSelection(answered, "facts");
  for (let copy of [hidden, setHidden(setHidden(hidden, key, false), "facts", true)]) {
    for (let i = 0; i < 2; i++) {
      copy = publicStub(JSON.parse(JSON.stringify(copy)));
      expectSelected(copy, []);
    }
  }
});

test("sharing maps a hidden long source ID to the projected row", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const id = "a".repeat(150);
  const stub = makeStub([{ ...pending(), id }]);
  const answered = applyCorrection(stub, { factId: factKey(stub.event.facts[0]), value: "Balcony" });
  expectSelected(publicStub(publicStub(setHidden(answered, id, true))), []);
});

async function expectPrintHashes(stub) {
  const { bindStub, sha256Hex } = await import("../src/server/approval-token.ts");
  const { contentHashes, hashBytes } = await import("../fixtures/approval/verify.mjs");
  const bytes = Buffer.from("fixture art");
  const { designHash, factsHash, compositionHash, artHash } = bindStub(stub, "classic", { hash: sha256Hex(bytes), source: "bytes" });
  assert.deepEqual({ ...contentHashes(stub, "classic"), artHash: hashBytes(bytes) }, { designHash, factsHash, compositionHash, artHash });
  return factsHash;
}

for (const target of ["fact", "correction"]) {
  test(`offline hashes match the issuer for malformed pending ${target} values`, async () => {
    for (const value of [null, 42, {}, undefined]) {
      const stub = applyCorrection(makeStub([pending()]), { factId: "note", value: "42" });
      if (target === "fact") stub.event.facts[0].value = value;
      else stub.corrections[0].corrected.value = value;
      await expectPrintHashes(stub);
    }
  });
}

test("a peer correction changes the approval and review even when kept rows stay identical", async () => {
  const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");
  const { bindStub } = await import("../src/server/approval-token.ts");
  const { printedSummary, printedRowKeys } = await import("../src/customer/studio/approval/printed.ts");
  const original = makeStub([{ ...pending(), id: "weather" }, { ...pending(), id: "winners" }]);
  const [weather, winners] = keys(original.event.facts);
  const mine = applyCorrection(original, { factId: weather, value: "Sunny", now: new Date(1000) });
  const peer = applyCorrection(original, { factId: weather, value: "Rain", now: new Date(2000) });
  const approved = applyCorrection(mine, { factId: winners, value: "Blue", now: new Date(3000) });
  const merged = mergePeerStub({ ...approved, updatedAt: 3000 }, { ...peer, updatedAt: 2000 }, { keepMinePhotos: true });
  assert.deepEqual(merged.event.facts, approved.event.facts);
  expectSelected(approved, [weather, winners]);
  expectSelected(merged, [winners]);
  const hash = stub => bindStub(stub, "classic", { hash: "art", source: "ref" }).factsHash;
  assert.notEqual(hash(approved), hash(merged));
  for (const stub of [approved, merged]) await expectPrintHashes(stub);
  const lines = stub => printedSummary(stub).printed.filter(line => line.key.startsWith("fact:")).map(line => line.value);
  assert.deepEqual(lines(approved), ["Sunny", "Blue"]);
  assert.deepEqual(lines(merged), ["Blue"]);
  assert.deepEqual(printedRowKeys(merged), [...printedSummary(merged).printed.slice(0, -1).map(line => line.key), winners]);
  assert.deepEqual(lines(setHidden(approved, weather, true)), ["Blue"]);
});

test("shared facts credit the creator in the source mark and legend", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { publicStub } = await import("../src/server/project.ts");
  const { Facts } = await import("../src/app/s/[token]/EventContent.tsx");
  const answered = applyCorrection(makeStub([pending()]), { factId: "note", value: "Balcony" });
  const { facts } = publicStub(publicStub(answered)).event;
  const html = renderToStaticMarkup(createElement(Facts, { facts }));
  assert.match(html, /aria-label="Entered by the creator"/);
  assert.match(html, /title="Entered by the creator"/);
  assert.match(html, />Entered by the creator</);
  assert.doesNotMatch(html, /Entered by you/);
});

test("the approval sheet credits the customer for a printed weather answer and omits its hidden live sibling", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ApproveSheet } = await import("../src/customer/studio/approval/ApproveSheet.tsx");
  const { printedRowKeys, printedSummary, matchesPrintedSummary } = await import("../src/customer/studio/approval/printed.ts");
  const original = makeStub([{ ...pending("Balcony"), provenance: "live" }, { ...pending(), id: "weather", label: "Weather" }]);
  const [note, weather] = keys(original.event.facts);
  const answered = applyCorrection(original, { factId: weather, value: "Sunny" });
  const hidden = setHidden(answered, "facts", true);
  const stub = toggleKept(hidden, weather);
  expectSelected(stub, [weather]);
  assert.equal(stub.event.facts[0].kept, true);
  assert.deepEqual(stub.personal.hiddenFields, [note]);
  const legacy = { printed: printedSummary(answered).printed };
  legacy.printed.at(-1).provenance = "pending";
  assert.equal(matchesPrintedSummary(hidden, legacy), true);
  assert.equal(matchesPrintedSummary(stub, legacy), false);
  assert.equal(matchesPrintedSummary(stub, printedSummary(stub)), true);
  assert.deepEqual(printedSummary(stub).printed.filter(l => l.key.startsWith("fact:")).map(l => l.value), ["Sunny"]);
  assert.deepEqual(printedRowKeys(stub).filter(k => [note, weather].includes(k)), [weather]);
  globalThis.document = { body: { nodeType: 1 } };
  let portal;
  try {
    portal = ApproveSheet({ stub, open: true, onClose() {}, onApproved() {} });
  } finally {
    delete globalThis.document;
  }
  const html = renderToStaticMarkup(portal.children.props.children);
  assert.doesNotMatch(html.split("Printed facts").at(-1).split("</ul>")[0], /Balcony/);
  const row = html.split("Printed facts").at(-1).match(/Sunny[^]*?<\/li>/)?.[0] ?? "";
  assert.match(row, /aria-label="Entered by you"/);
  assert.match(row, /title="Entered by you"/);
  assert.equal(stub.event.facts[1].provenance, "pending");
  await expectPrintHashes(stub);
});

test("unusable history entries leave valid answers intact in selection, sharing and approval", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const { entries, unresolvedHistory } = await import("../src/customer/studio/facts/corrections.ts");
  const stub = applyCorrection(makeStub([{ ...pending(), id: "weather" }]), { factId: "weather", value: "Clear skies" });
  const key = factKey(stub.event.facts[0]);
  const corrections = [...stub.corrections, null, false, {}, { factId: "weather", clientEntityKey: 0 }];
  const saved = { ...stub, corrections };
  expectSelected(saved, [key]);
  expectSelected(publicStub(saved), [key]);
  assert.deepEqual(entries(saved), stub.corrections);
  assert.equal(unresolvedHistory(saved), false);
  await expectPrintHashes(saved);
  const undone = undoCorrection(saved, key);
  assert.deepEqual(undone.corrections.slice(0, -1), corrections);
  expectSelected(undone, []);
  expectSelected(publicStub(undone), []);
  await expectPrintHashes(undone);
});

test("non-array history cannot supply an answer or prevent a new one", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  for (const corrections of [{}, "invalid", 42]) {
    const stub = { ...makeStub([pending("Balcony")]), corrections };
    expectSelected(stub, []);
    expectSelected(publicStub(stub), []);
    await expectPrintHashes(stub);
    const answered = applyCorrection(stub, { factId: "note", value: "Front row" });
    expectSelected(answered, keys(stub.event.facts));
    assert.equal(answered.corrections.length, 1);
  }
});

test("a valid local key still identifies an answer with an empty source ID", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const stub = makeStub([{ ...pending(), id: "" }]);
  const key = factKey(stub.event.facts[0]);
  const answered = applyCorrection(stub, { factId: key, value: "Front row" });
  expectSelected(answered, [key]);
  expectSelected(publicStub(answered), [key]);
  await expectPrintHashes(answered);
  expectSelected(undoCorrection(answered, key), []);
});

test("only a correct entry can print or earn customer credit for a pending answer", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const { printedLines } = await import("../src/customer/studio/approval/printed.ts");
  const { factSource } = await import("../src/customer/studio/agent/factSource.ts");
  for (const kind of [undefined, "unknown", "confirm", "correct"]) {
    const stub = applyCorrection(makeStub([{ ...pending(), id: "weather" }]), { factId: "weather", value: "Sunny" });
    if (kind === undefined) delete stub.corrections[0].kind;
    else stub.corrections[0].kind = kind;
    const [row] = stub.event.facts;
    const valid = kind === "correct";
    const selected = valid ? [factKey(row)] : [];
    expectSelected(stub, selected);
    expectSelected(publicStub(stub), selected);
    assert.equal(factSource(stub, row).provenance, valid ? "customer" : "pending");
    assert.equal(printedLines(stub).find(line => line.key === "fact:weather")?.provenance, valid ? "customer" : undefined);
    await expectPrintHashes(stub);
  }
});

test("approval binds display order only when a pending answer prints", async () => {
  const { printedSummary, parseSummary, matchesPrintedSummary, printedRowKeys } = await import("../src/customer/studio/approval/printed.ts");
  const original = makeStub([{ ...pending(), id: "teams" }, { ...pending(), id: "winners" },
    { ...pending("Hall A"), id: "room", provenance: "live" }]);
  const [teams, winners, room] = keys(original.event.facts);
  const approved = applyCorrection(applyCorrection(original, { factId: teams, value: "Blue vs Red" }), { factId: winners, value: "Blue" });
  const swap = stub => {
    const [a, b, c] = stub.event.facts;
    return { ...stub, event: { ...stub.event, facts: [b, a, c] } };
  };
  const reversed = swap(approved);
  const summary = parseSummary(JSON.stringify(printedSummary(approved)));
  assert.equal(matchesPrintedSummary(approved, summary), true);
  assert.notEqual(await expectPrintHashes(approved), await expectPrintHashes(reversed));
  assert.equal(matchesPrintedSummary(reversed, summary), false);
  assert.deepEqual(printedRowKeys(reversed).slice(-3), [winners, teams, room]);
  expectSelected(reversed, [winners, teams, room]);
  const mixed = { ...approved, event: { ...approved.event, facts: approved.event.facts.toReversed() } };
  assert.notEqual(await expectPrintHashes(reversed), await expectPrintHashes(mixed));
  assert.equal(await expectPrintHashes(original), await expectPrintHashes(swap(original)));
  assert.equal(matchesPrintedSummary(swap(original), printedSummary(original)), true);
});

test("research weather statuses cannot become printable customer answers", async () => {
  const { publicStub } = await import("../src/server/project.ts");
  const { boundApprovalFacts } = await import("../src/customer/studio/facts/inclusion.ts");
  for (const value of ["Weather lookup unavailable", "Needs a city and a date", "Needs a city"]) {
    const original = makeStub([{ ...pending(value), id: "weather" }]);
    const stub = applyCorrection(original, { factId: "weather", value });
    assert.equal(stub.corrections[0].kind, "correct");
    expectSelected(stub, []);
    assert.equal(publicStub(stub).event.facts[0].provenance, "pending");
    assert.equal(boundApprovalFacts(stub)[0].printedAnswer, undefined);
    await expectPrintHashes(stub);
  }
});

test("approval comparison ignores core row moves but binds optional row order", async () => {
  const { printedSummary, matchesPrintedSummary } = await import("../src/customer/studio/approval/printed.ts");
  const core = { ...pending("2026-10-10"), id: "date", provenance: "live" };
  const original = makeStub([core, { ...pending(), id: "teams" }, { ...pending(), id: "winners" }]);
  const approved = applyCorrection(applyCorrection(original, { factId: "teams", value: "Blue" }), { factId: "winners", value: "Red" });
  const [date, teams, winners] = approved.event.facts;
  const moved = { ...approved, event: { ...approved.event, facts: [teams, winners, date] } };
  const reordered = { ...approved, event: { ...approved.event, facts: [winners, teams, date] } };
  const summary = printedSummary(approved);
  assert.equal(await expectPrintHashes(approved), await expectPrintHashes(moved));
  assert.equal(matchesPrintedSummary(moved, summary), true);
  assert.notEqual(await expectPrintHashes(approved), await expectPrintHashes(reordered));
  assert.equal(matchesPrintedSummary(reordered, summary), false);
});
