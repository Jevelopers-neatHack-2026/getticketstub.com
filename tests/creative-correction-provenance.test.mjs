import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { eventFromManual } = await import("../src/customer/studio/research/manual.ts");
const { applyCorrection, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const { toCreativeBrief, toBriefCreatePayload } = await import("../src/customer/studio/creative/adapter.ts");
const scope = { tenantId: "tenant", projectId: "project", correlationId: "correlation", actor: { actorId: "actor" }, now: () => "2026-01-01T00:00:00.000Z", newId: (kind) => kind };
const brief = (s) => toCreativeBrief(s, scope);
const has = (b, id) => b.facts.verified.find((f) => f.fact_id === id);
const unresolved = (b, id) => b.facts.unresolved.find((f) => f.fact_id === id);
const answer = (s, factId, value, id) => applyCorrection(s, { factId, value, id });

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
