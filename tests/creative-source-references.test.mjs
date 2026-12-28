import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { toCreativeBrief, toEditPlan, toArtEditRequest } = await import("../src/customer/studio/creative/adapter.ts");
const scope = { tenantId: "tenant", projectId: "project", correlationId: "correlation", actor: { actorId: "actor" }, environment: "test", now: () => "2026-01-01T00:00:00.000Z", newId: (kind) => `${kind}-fixed` };
const fact = (id, source, sourceUrl, confidence = 0.9) => ({ id, label: id, value: id, source, ...(sourceUrl === undefined ? {} : { sourceUrl }), confidence, provenance: "simulated" });
const makeStub = (facts) => ({ ...newStub(structuredClone(PALE_HOURS), "sources"), event: { ...PALE_HOURS, sourceUrl: "https://example.org/event", facts } });

function assertReferences(stub) {
  const brief = toCreativeBrief(stub, scope);
  const rows = new Map(brief.source_identity.map((row) => [row.source_id, row.uri]));
  assert.equal(rows.size, brief.source_identity.length);
  for (const id of rows.keys()) assert.match(id, /^[a-zA-Z0-9_-]{1,100}$/);
  assert.equal(rows.get("event-page"), stub.event.sourceUrl ?? "PENDING_source_uri");
  for (const core of ["event_name", "event_date", "venue", "city"]) {
    const entry = brief.facts.verified.find((item) => item.fact_id === core);
    if (entry) assert.deepEqual(entry.provenance_refs, ["event-page"]);
  }
  for (const f of stub.event.facts) {
    const entry = [...brief.facts.verified, ...brief.facts.unresolved].find((item) => item.fact_id === f.id);
    assert.equal(entry.provenance_refs.length, 1);
    assert.equal(rows.get(entry.provenance_refs[0]), f.sourceUrl ?? "PENDING_source_uri", f.id);
  }
  const refs = brief.source_identity.map((row) => `source:${row.source_id}`);
  assert.deepEqual(brief.source_refs, refs);
  const plan = toEditPlan(stub, { type: "setNote", note: "hello" }, scope).plan;
  assert.deepEqual(plan.source_refs, refs);
  assert.deepEqual(plan.steps[0].source_refs, refs);
  const request = toArtEditRequest(stub, { first: true }, scope).request;
  assert.deepEqual(request.source_refs, refs);
  assert.deepEqual(request.payload.plan.steps[0].source_refs, refs);
  return brief;
}

test("colliding citations retain their own rows and repeated pairs reuse them", () => {
  const facts = [fact("first", "Venue News", "https://example.org/one"), fact("second", "Venue-News", "https://example.org/two", 0.4), fact("repeat", "Venue News", "https://example.org/one"), fact("sameLabel", "Venue News", "https://example.org/three"), fact("ordinary", "Ticketmaster", "https://example.org/tickets")];
  const brief = assertReferences(makeStub(facts));
  const refs = Object.fromEntries([...brief.facts.verified, ...brief.facts.unresolved].map((f) => [f.fact_id, f.provenance_refs[0]]));
  assert.notEqual(refs.first, refs.second);
  assert.equal(refs.first, refs.repeat);
  assert.notEqual(refs.first, refs.sameLabel);
  assert.equal(refs.ordinary, "ticketmaster");
  assert.equal(brief.source_identity.length, 5);
  const reversed = assertReferences(makeStub([...facts].reverse()));
  const reversedRefs = Object.fromEntries([...reversed.facts.verified, ...reversed.facts.unresolved].filter((f) => facts.some((item) => item.id === f.fact_id)).map((f) => [f.fact_id, f.provenance_refs[0]]));
  for (const f of facts) assert.equal(reversedRefs[f.id], refs[f.id]);
});

test("reserved event ID, missing URIs, truncation and suffix-like labels do not collide", () => {
  const long = "a".repeat(100);
  const facts = [fact("event", "event page", "https://example.org/other"), fact("missing", "Event-Page", undefined, 0.3), fact("missingAgain", "Event-Page", undefined), fact("long1", `${long}x`, "https://example.org/long1"), fact("long2", `${long}y`, "https://example.org/long2", 0.3), fact("suffix", `${"a".repeat(98)}-2`, "https://example.org/suffix"), fact("plain", "Plain", undefined)];
  const brief = assertReferences(makeStub(facts));
  const refs = Object.fromEntries([...brief.facts.verified, ...brief.facts.unresolved].map((f) => [f.fact_id, f.provenance_refs[0]]));
  assert.notEqual(refs.event, "event-page");
  assert.notEqual(refs.missing, "event-page");
  assert.equal(refs.missing, refs.missingAgain);
  assert.notEqual(refs.long1, refs.long2);
  assert.equal(refs.suffix, `${"a".repeat(98)}-2`);
  assert.equal(refs.plain, "plain");
  assert.equal(brief.source_identity.length, 7);
  const noEventUrl = makeStub(facts);
  delete noEventUrl.event.sourceUrl;
  assertReferences(noEventUrl);
});
