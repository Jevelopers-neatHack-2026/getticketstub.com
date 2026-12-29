import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lookupTicketmaster, parseTicketmasterUrl, mapDiscoveryEvent } from "../src/customer/studio/research/ticketmaster.ts";
import { buildEventIntelligencePackage } from "../src/customer/studio/research/ticketmasterPackage.ts";

const event = {
  id: "sample123", name: "Harbour Lights", dates: { start: { localDate: "2026-10-24", localTime: "19:30:00" }, status: { code: "onsale" } },
  _embedded: { venues: [{ name: "Hall", city: { name: "Boston" }, country: { name: "USA" }, timezone: "America/New_York", location: { latitude: "42", longitude: "-71" } }], attractions: [{}, { name: "Headliner" }, {}, { name: "Support" }] },
  classifications: [{ segment: { name: "Wrong" }, genre: { name: "Wrong genre" } }, { primary: true, segment: { name: "Music" }, genre: { name: "Rock" } }],
  priceRanges: [{ currency: "EUR" }, { currency: "USD", min: 20, max: 50 }, { min: 100 }],
};
const byKey = (pkg, key) => pkg.facts.find((fact) => fact.key === key);
const resolve = (obj, ref) => ref.split("#")[1].split("/").slice(1).reduce((v, key) => v?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], obj);
const pkgFor = (ev) => {
  const mapped = mapDiscoveryEvent(ev, { sourceUrl: "https://example.test/event" });
  return buildEventIntelligencePackage({ fields: mapped.fields, eventId: "sample123", sourceUrl: "https://example.test/event", retrievedAt: "2026-01-01T00:00:00Z", rawText: JSON.stringify(ev), matchedBy: "id" });
};

test("evidence resolves to selected source values and containers", () => {
  const pkg = pkgFor(event);
  const paths = { event_name: "/name", event_date: "/dates/start/localDate", event_start_time: "/dates/start/localTime", event_timezone: "/_embedded/venues/0/timezone", venue: "/_embedded/venues/0/name", venue_city: "/_embedded/venues/0/city/name", venue_country: "/_embedded/venues/0/country/name", venue_location: "/_embedded/venues/0/location", headliner: "/_embedded/attractions/1/name", supporting_acts: "/_embedded/attractions", event_segment: "/classifications/1/segment/name", event_genre: "/classifications/1/genre/name", event_status: "/dates/status/code", price_range: "/priceRanges/1" };
  for (const [key, path] of Object.entries(paths)) {
    const fact = byKey(pkg, key);
    assert.equal(fact.provenance[0].evidence_ref, `source:ticketmaster-event-sample123#${path}`, key);
    const source = resolve(event, fact.provenance[0].evidence_ref);
    if (key === "supporting_acts") assert.deepEqual(source.map((a) => a.name).filter(Boolean).slice(1), fact.value);
    else if (key === "venue_location") assert.deepEqual({ latitude: Number(source.latitude), longitude: Number(source.longitude) }, fact.value);
    else if (key === "price_range") assert.deepEqual(JSON.parse(JSON.stringify(fact.value)), source);
    else assert.equal(source, fact.value, key);
  }
  assert.equal(byKey(pkg, "price_range").confidence, 0.8);
});

test("fallback selections and missing fields retain unknown conventions", () => {
  const ev = { name: "Sparse", dates: { timezone: "UTC" }, classifications: [{ segment: { name: "First" } }, { segment: { name: "Second" } }], _embedded: { attractions: [{ name: "First act" }, { name: "Other" }], venues: [{ timezone: "Other zone" }] }, priceRanges: [{ max: 5 }] };
  const pkg = pkgFor(ev);
  for (const [key, path] of Object.entries({ event_timezone: "/dates/timezone", event_segment: "/classifications/0/segment/name", headliner: "/_embedded/attractions/0/name", price_range: "/priceRanges/0" })) {
    assert.equal(byKey(pkg, key).provenance[0].evidence_ref.split("#")[1], path);
    assert.ok(resolve(ev, byKey(pkg, key).provenance[0].evidence_ref));
  }
  for (const key of ["event_date", "event_start_time", "venue", "event_genre"]) {
    const fact = byKey(pkg, key);
    assert.equal(fact.status, "unknown"); assert.equal("value" in fact, false); assert.deepEqual(fact.provenance, []); assert.equal(fact.confidence, 0.2);
  }
  const empty = pkgFor({ name: "Empty" });
  for (const key of ["event_timezone", "headliner", "supporting_acts", "event_segment"]) assert.equal(byKey(empty, key).status, "unknown");
  assert.equal(byKey(empty, "price_range"), undefined);
});

test("lookup carries confidence for identical dated and undated keyword hits and id hits", async () => {
  for (const [url, expected] of [["https://www.ticketmaster.com/harbour-lights-tickets-2026-10-24/artist", 0.7], ["https://www.ticketmaster.com/harbour-lights-tickets/artist", 0.55], ["https://www.ticketmaster.com/event/sample123", 0.95]]) {
    const link = parseTicketmasterUrl(url);
    const lookup = await lookupTicketmaster(link, { apiKey: "fixture", fetchImpl: async () => new Response(JSON.stringify(link.id ? event : { _embedded: { events: [event] } }), { status: 200 }) });
    assert.equal(lookup.status, "ok");
    const pkg = buildEventIntelligencePackage(lookup);
    assert.equal(byKey(pkg, "event_name").confidence, expected);
    assert.equal(byKey(pkg, "price_range").confidence, Math.min(expected, 0.8));
    assert.equal(lookup.event.facts.find((fact) => fact.id === "date").confidence, expected);
  }
});


test("lookup evidence resolves against the hashed Discovery response for each lookup stage", async () => {
  const listing = "https://www.universe.com/events/harbour-lights-tickets-ABCD1";
  const selected = { ...event, url: listing };
  const other = { ...event, name: "Harbour Lights Other", url: listing.replace("ABCD1", "OTHER1") };
  for (const stage of ["direct", "id-search", "keyword", "ranked-keyword"]) {
    const link = stage === "ranked-keyword"
      ? { host: "www.ticketmaster.com", platform: "ticketmaster", url: "https://www.ticketmaster.com/harbour-lights-tickets/artist", keyword: "harbour lights" }
      : { host: "www.universe.com", platform: "universe", url: listing, ...(stage === "keyword" ? { keyword: "harbour lights" } : { id: "sample123" }) };
    const first = stage === "ranked-keyword" ? { ...other, name: "Harbour", _embedded: {} } : other;
    const document = stage === "direct" ? selected : { _embedded: { events: [first, selected] } };
    const raw = JSON.stringify(document, null, 2);
    const lookup = await lookupTicketmaster(link, { apiKey: "fixture", fetchImpl: async (url) => {
      if (stage === "id-search" && new URL(url).pathname.endsWith("sample123.json")) return new Response("{}", { status: 404 });
      return new Response(raw, { status: 200 });
    } });
    assert.equal(lookup.status, "ok", stage);
    assert.equal(lookup.rawText, raw, stage);
    const pkg = buildEventIntelligencePackage(lookup);
    assert.equal(pkg.source_identity[0].content_hash, `sha256:${createHash("sha256").update(raw).digest("hex")}`, stage);
    for (const fact of pkg.facts.filter((item) => item.status === "verified")) {
      const ref = fact.provenance[0].evidence_ref;
      assert.ok(ref.split("#")[1].startsWith(stage === "direct" ? "/" : "/_embedded/events/1/"), `${stage}: ${fact.key}`);
      const source = resolve(JSON.parse(lookup.rawText), ref);
      assert.notEqual(source, undefined, `${stage}: ${fact.key}`);
      if (fact.key === "supporting_acts") assert.deepEqual(source.map((a) => a.name).filter(Boolean).slice(1), fact.value);
      else if (fact.key === "venue_location") assert.deepEqual({ latitude: Number(source.latitude), longitude: Number(source.longitude) }, fact.value);
      else if (fact.key === "price_range") assert.deepEqual(JSON.parse(JSON.stringify(fact.value)), source);
      else assert.equal(source, fact.value, `${stage}: ${fact.key}`);
    }
  }
});
