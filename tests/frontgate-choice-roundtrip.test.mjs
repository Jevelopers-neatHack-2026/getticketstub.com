import assert from "node:assert/strict";
import { test } from "node:test";
import { lookupTicketmaster, parseTicketmasterUrl } from "../src/customer/studio/research/ticketmaster.ts";

const storefront = "https://solstice-sound.frontgatetickets.com/?ref=festival&utm_source=example";
const canonical = "https://solstice-sound.frontgatetickets.com/?ref=festival";
const now = () => new Date("2026-01-01T12:00:00Z");
const options = (fetchImpl) => ({ apiKey: "synthetic-key", fetchImpl, now });

function performance(id, name, date, venue, url = canonical) {
  return {
    id, name, url,
    dates: { start: { localDate: date } },
    _embedded: { venues: [{ name: venue, city: { name: "Austin" }, country: { name: "USA" } }] },
  };
}

const friday = performance("vvG1ZZ0FestDay1", "Solstice Sound Friday", "2026-10-02", "North Field");
const saturday = performance("vvG1ZZ0FestDay2", "Solstice Sound Saturday", "2026-10-03", "South Field");
const unrelated = performance("vvG1ZZ0Other99", "Unrelated Jazz Night", "2026-10-01", "Elsewhere", "https://another.frontgatetickets.com/");

test("FrontGate festival choices round trip to the selected Discovery performance", async () => {
  const requests = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    requests.push(url);
    if (url.pathname === "/discovery/v2/events.json") {
      return Response.json({ _embedded: { events: [saturday, unrelated, friday] } });
    }
    const found = [friday, saturday].find((event) => url.pathname === `/discovery/v2/events/${event.id}.json`);
    if (found) {
      // Exercise the cleaned storefront URL as the fallback source for the direct result.
      const directEvent = { ...found };
      delete directEvent.url;
      return Response.json(directEvent);
    }
    throw new Error("Unexpected request");
  };

  const parsed = parseTicketmasterUrl(storefront);
  assert.ok(parsed);
  assert.equal(parsed.url, canonical);
  const result = await lookupTicketmaster(parsed, options(fetchImpl));
  assert.equal(result.status, "multiple");
  assert.equal(result.retrievedAt, now().toISOString());
  assert.deepEqual(result.choices.map(({ id, name, dateISO, venue, city }) => ({ id, name, dateISO, venue, city })), [
    { id: friday.id, name: friday.name, dateISO: "2026-10-02", venue: "North Field", city: "Austin" },
    { id: saturday.id, name: saturday.name, dateISO: "2026-10-03", venue: "South Field", city: "Austin" },
  ]);

  for (const choice of result.choices) {
    const choiceUrl = new URL(choice.url);
    assert.equal(choiceUrl.searchParams.get("tm_id"), choice.id);
    const selected = parseTicketmasterUrl(choice.url);
    assert.ok(selected);
    assert.equal(selected.id, choice.id);
    assert.equal(selected.url, canonical);
    const picked = await lookupTicketmaster(selected, options(fetchImpl));
    assert.equal(picked.status, "ok");
    assert.equal(picked.matchedBy, "id");
    assert.equal(picked.eventId, choice.id);
    assert.equal(picked.event.dateISO, choice.dateISO);
    assert.equal(picked.event.venue, choice.venue);
    assert.equal(picked.event.sourceUrl, canonical);
    assert.equal(picked.sourceUrl, canonical);
    for (const id of ["date", "venue"]) {
      const fact = picked.event.facts.find((item) => item.id === id);
      assert.equal(fact?.source, "FrontGate via Ticketmaster");
      assert.equal(fact?.sourceUrl, canonical);
      assert.equal(fact?.provenance, "live");
    }
  }

  assert.deepEqual(requests.map((url) => [url.origin, url.pathname]), [
    ["https://app.ticketmaster.com", "/discovery/v2/events.json"],
    ["https://app.ticketmaster.com", `/discovery/v2/events/${friday.id}.json`],
    ["https://app.ticketmaster.com", `/discovery/v2/events/${saturday.id}.json`],
  ]);
  assert.equal(requests[0].searchParams.get("source"), "frontgate");
  assert.equal(requests[0].searchParams.get("keyword"), "solstice sound");
});

test("same-day performances do not produce a choice between dates", async () => {
  const sameDay = performance("vvG1ZZ0FestDay3", "Solstice Sound Evening", friday.dates.start.localDate, "South Field");
  const requests = [];
  const parsed = parseTicketmasterUrl(storefront);
  assert.ok(parsed);
  const result = await lookupTicketmaster(parsed, options(async (input) => {
    requests.push(new URL(input));
    return Response.json({ _embedded: { events: [friday, sameDay] } });
  }));
  assert.equal(result.status, "ok");
  assert.equal(result.matchedBy, "keyword");
  assert.equal(result.event.dateISO, "2026-10-02");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].origin, "https://app.ticketmaster.com");
  assert.equal(requests[0].pathname, "/discovery/v2/events.json");
  assert.equal(requests[0].searchParams.get("source"), "frontgate");
});
