import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { factKey } = await import("../src/customer/studio/facts/identity.ts");
const { setEdition, setStubSize } = await import("../src/customer/studio/editor/ops.ts");
const { presetSizeSpec } = await import("../src/customer/studio/stub/sizes.ts");
const { applyCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const {
  backListOccupiedBy,
  combineStubFactFit,
  isFromOpenMeteo,
  planBackFacts,
  summarizeFactFitWarnings,
} = await import("../src/customer/studio/facts/fit.ts");

function makeFacts(count, extra = {}) {
  return Array.from({ length: count }, (_, i) => ({
    id: `fact-${i}`,
    label: `Fact ${i}`,
    value: `Value ${i}`,
    source: "fixture",
    confidence: 0.95,
    provenance: "simulated",
    kept: true,
    ...extra,
  }));
}

function makeGenericStub(facts, overrides = {}) {
  return newStub(
    {
      type: "generic",
      title: "Overflow Fixture",
      venue: "Main Hall",
      dateISO: "2026-10-10",
      facts,
      ...overrides,
    },
    "overflow-fixture",
  );
}

test("planBackFacts enforces portrait (9) and landscape (7) capacity and explicit stubSize orientation", () => {
  const portrait = makeGenericStub(makeFacts(11));
  const pPlan = planBackFacts(portrait);
  assert.equal(pPlan.orientation, "portrait");
  assert.equal(pPlan.capacity, 9);
  assert.equal(pPlan.occupiedBy, null);
  assert.equal(pPlan.listed.length, 9);
  assert.deepEqual(pPlan.excluded.map((e) => e.reason), ["back_capacity", "back_capacity"]);
  assert.deepEqual(pPlan.excluded.map((e) => e.label), ["Fact 9", "Fact 10"]);

  const landscapeEdition = setEdition(portrait, "classic");
  const lPlan = planBackFacts(landscapeEdition);
  assert.equal(lPlan.orientation, "landscape");
  assert.equal(lPlan.capacity, 7);
  assert.equal(lPlan.listed.length, 7);
  assert.equal(lPlan.excluded.length, 4);

  const customPortraitOnClassic = setStubSize(landscapeEdition, presetSizeSpec("stamp_2x3", "portrait"));
  assert.equal(planBackFacts(customPortraitOnClassic).capacity, 9);
});

test("planBackFacts surfaces back_occupied when programme, setlist, score, or cast occupies the back", () => {
  const facts = makeFacts(4);
  const withProgramme = makeGenericStub(facts, { programme: ["Session A", "Session B"] });
  assert.equal(backListOccupiedBy(withProgramme), "programme");
  const progPlan = planBackFacts(withProgramme);
  assert.equal(progPlan.occupiedBy, "programme");
  assert.equal(progPlan.listed.length, 0);
  assert.equal(progPlan.excluded.length, 4);
  assert.ok(progPlan.excluded.every((e) => e.reason === "back_occupied" && e.occupiedBy === "programme"));

  const withSetlist = newStub(
    { type: "concert", title: "Show", facts, setlist: [{ title: "Track 1" }] },
    "setlist-occ",
  );
  assert.equal(planBackFacts(withSetlist).occupiedBy, "setlist");
  assert.equal(planBackFacts(withSetlist).excluded.length, 4);

  const withScore = newStub(
    {
      type: "game",
      title: "Match",
      facts,
      score: { home: "A", away: "B", homeScore: 1, awayScore: 0, moments: [] },
    },
    "score-occ",
  );
  assert.equal(planBackFacts(withScore).occupiedBy, "score");

  const withCast = newStub(
    { type: "show", title: "Play", facts, cast: [{ name: "Actor" }] },
    "cast-occ",
  );
  assert.equal(planBackFacts(withCast).occupiedBy, "cast");
});

test("planBackFacts reserves Open-Meteo credit row for live weather and flags excluded facts", () => {
  const liveWeather = {
    id: "weather",
    label: "14°C · clear",
    value: "14°C, clear",
    source: "Open-Meteo",
    confidence: 0.95,
    provenance: "live",
    kept: true,
  };

  // Weather in first 8 rows of portrait (cap=9): row 9 holds attribution, so 9th & 10th facts are excluded.
  const weatherEarly = makeGenericStub([liveWeather, ...makeFacts(9)]);
  const earlyPlan = planBackFacts(weatherEarly);
  assert.equal(earlyPlan.credited, true);
  assert.equal(earlyPlan.listed.length, 8);
  assert.equal(earlyPlan.excluded.length, 2);
  assert.equal(earlyPlan.excluded[0].reason, "open_meteo_credit");
  assert.equal(earlyPlan.excluded[1].reason, "back_capacity");

  // Weather landing in the 9th row itself has no room for its credit and is excluded cleanly.
  const weatherLast = makeGenericStub([...makeFacts(8), liveWeather]);
  const lastPlan = planBackFacts(weatherLast);
  assert.equal(lastPlan.credited, false);
  assert.equal(lastPlan.listed.length, 8);
  assert.deepEqual(
    lastPlan.excluded.map((e) => [e.label, e.reason]),
    [["14°C · clear", "open_meteo_credit"]],
  );

  // A customer correction over Open-Meteo weather removes the Open-Meteo credit requirement.
  const corrected = applyCorrection(weatherLast, {
    factId: factKey(weatherLast.event.facts[8]),
    value: "15°C sunny",
  });
  assert.equal(isFromOpenMeteo(corrected)(corrected.event.facts[8]), false);
  assert.equal(planBackFacts(corrected).listed.length, 9);
  assert.equal(planBackFacts(corrected).excluded.length, 0);
});

test("combineStubFactFit and summarizeFactFitWarnings report front/back visibility, exclusions, and clipped text", () => {
  const stub = makeGenericStub(makeFacts(3), { programme: ["Talk 1"] });
  const requested = stub.event.facts;
  const backPlan = planBackFacts(stub);
  const frontFit = [
    { id: factKey(requested[0]), label: requested[0].label, state: "visible", visibleOn: "front", reasons: [] },
    { id: factKey(requested[1]), label: requested[1].label, state: "blocked", visibleOn: "none", reasons: ["front_overflow"] },
    { id: factKey(requested[2]), label: requested[2].label, state: "blocked", visibleOn: "none", reasons: ["front_overflow"] },
  ];
  const backFit = requested.map((f) => ({
    id: factKey(f),
    label: f.label,
    state: "excluded",
    visibleOn: "none",
    reasons: ["back_occupied"],
  }));

  const combined = combineStubFactFit(requested, frontFit, backFit, backPlan);
  assert.equal(combined[0].state, "visible");
  assert.equal(combined[0].visibleOn, "front");
  assert.equal(combined[1].state, "excluded");
  assert.equal(combined[1].visibleOn, "none");
  assert.deepEqual(combined[1].reasons, ["front_overflow", "back_occupied"]);

  const summary = summarizeFactFitWarnings(combined, backPlan, [{ field: "note", text: "Long note" }]);
  assert.equal(summary.blockedOrExcluded.length, 2);
  assert.match(summary.blockingMessage ?? "", /Fact 1/);
  assert.match(summary.blockingMessage ?? "", /back occupied by programme/);
  assert.ok(summary.advisoryMessages.some((m) => m.includes("Excluded from the back") && m.includes("Fact 0")));
  assert.ok(summary.advisoryMessages.some((m) => m.includes("personal note")));
});

test("ApproveSheet, exportStub, StubView, and StubView.module.css guard exclusions and clamping", () => {
  const approve = readFileSync(new URL("../src/customer/studio/approval/ApproveSheet.tsx", import.meta.url), "utf8");
  const exp = readFileSync(new URL("../src/customer/studio/download/exportStub.tsx", import.meta.url), "utf8");
  const stubView = readFileSync(new URL("../src/customer/studio/stub/StubView.tsx", import.meta.url), "utf8");
  const stubCss = readFileSync(new URL("../src/customer/studio/stub/StubView.module.css", import.meta.url), "utf8");

  assert.match(approve, /f\.state !== "visible"/);
  assert.match(exp, /f\.state !== "visible"/);
  assert.match(stubView, /planBackFacts/);
  assert.match(stubView, /data-excluded-facts/);
  assert.match(stubView, /data-safe-area="front"/);
  assert.match(stubView, /data-clip-guard="note"/);
  assert.match(stubView, /<dd data-clip-guard="meta">/);
  assert.match(stubCss, /\.backList li\[data-fact-row\]/);
});
