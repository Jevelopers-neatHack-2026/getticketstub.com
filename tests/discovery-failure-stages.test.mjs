import assert from "node:assert/strict";
import { after, test } from "node:test";

const originalFetch = globalThis.fetch;
let unexpectedFetches = 0;
globalThis.fetch = () => { unexpectedFetches++; throw new Error("Real fetch is prohibited"); };
after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(unexpectedFetches, 0);
});

const { lookupTicketmaster, parseTicketmasterUrl } = await import("../src/customer/studio/research/ticketmaster.ts");
const publicUrl = "https://www.universe.com/events/lunar-jazz-night-tickets-ABCD1234";
const link = parseTicketmasterUrl(publicUrl);
assert.equal(link?.id, "ABCD1234");
assert.equal(link?.keyword, "lunar jazz night");
const fixedTime = "2026-10-14T12:00:00.000Z";
const event = {
  id: "discovery123",
  url: publicUrl,
  name: "Lunar Jazz Night",
  dates: { start: { localDate: "2027-03-01" } },
  _embedded: { venues: [{ name: "Moon Hall", city: { name: "Austin" } }] },
};
const empty = () => Response.json({ _embedded: { events: [] } });
const directMiss = () => new Response(null, { status: 404 });
const searchHit = () => Response.json({ _embedded: { events: [event] } });

const direct = ["/discovery/v2/events/ABCD1234.json", { apikey: "dummy-key" }];
const filtered = ["/discovery/v2/events.json", { id: "ABCD1234", size: "1", source: "universe", apikey: "dummy-key" }];
const keyword = ["/discovery/v2/events.json", { keyword: "lunar jazz night", size: "5", sort: "date,asc", source: "universe", apikey: "dummy-key" }];

async function run(steps) {
  const requests = [];
  const origins = [];
  const result = await lookupTicketmaster(link, {
    apiKey: "dummy-key",
    now: () => new Date(fixedTime),
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push([url.pathname, Object.fromEntries(url.searchParams)]);
      origins.push(url.origin);
      const step = steps[requests.length - 1];
      if (!step) throw new Error("Unexpected additional request");
      return step();
    },
  });
  assert.deepEqual(origins, requests.map(() => "https://app.ticketmaster.com"));
  return { result, requests };
}

function assertHit(result, method, confidence) {
  assert.equal(result.status, "ok");
  assert.equal(result.matchedBy, method);
  assert.equal(result.platform, "universe");
  assert.equal(result.eventId, "discovery123");
  assert.equal(result.retrievedAt, fixedTime);
  assert.equal(result.sourceUrl, publicUrl);
  assert.equal(result.event.sourceUrl, publicUrl);
  assert.equal(result.event.title, "Lunar Jazz Night");
  const date = result.event.facts.find((fact) => fact.id === "date");
  assert.equal(date.source, "Universe via Ticketmaster");
  assert.equal(date.sourceUrl, publicUrl);
  assert.equal(date.confidence, confidence);
}

test("direct miss followed by source-filtered ID hit", async () => {
  const { result, requests } = await run([directMiss, searchHit]);
  assert.deepEqual(requests, [direct, filtered]);
  assertHit(result, "id", 0.95);
});

test("both ID paths miss before a lower-confidence keyword hit", async () => {
  const { result, requests } = await run([directMiss, empty, searchHit]);
  assert.deepEqual(requests, [direct, filtered, keyword]);
  assertHit(result, "keyword", 0.55);
});

test("an unrelated keyword result remains a miss", async () => {
  const unrelated = () => Response.json({ _embedded: { events: [{ ...event, name: "Ocean Symphony" }] } });
  const { result, requests } = await run([directMiss, empty, unrelated]);
  assert.deepEqual(requests, [direct, filtered, keyword]);
  assert.equal(result.status, "error");
  assert.equal(result.reason, "not-found");
});

const failures = [
  ["malformed JSON", () => new Response("{broken", { status: 200 }), "bad-response"],
  ["timeout", () => { throw new DOMException("Timed out", "TimeoutError"); }, "timeout"],
  ["service failure", () => new Response(null, { status: 503 }), "api-error"],
  ["rate limiting", () => new Response(null, { status: 429 }), "rate-limited"],
];

for (const [name, failure, reason] of failures) {
  for (const [stage, prefix, expected] of [
    ["filtered ID", [directMiss], [direct, filtered]],
    ["keyword", [directMiss, empty], [direct, filtered, keyword]],
  ]) {
    test(`${name} at ${stage} is terminal`, async () => {
      const { result, requests } = await run([...prefix, failure]);
      assert.deepEqual(requests, expected);
      assert.equal(result.status, "error");
      assert.equal(result.reason, reason);
    });
  }
}

test("Universe rejects unverified candidates at every lookup stage", async () => {
  for (const candidateUrl of [undefined, "https://ticketmaster.example/event/other", publicUrl.replace("ABCD1234", "%4FTHER123")]) {
    const candidate = { ...event, url: candidateUrl };
    const { result, requests } = await run([
      () => Response.json(candidate),
      () => Response.json({ _embedded: { events: [candidate] } }),
      () => Response.json({ _embedded: { events: [candidate] } }),
    ]);
    assert.deepEqual(requests, [direct, filtered, keyword]);
    assert.equal(result.reason, "not-found");
  }
});

test("encoded submitted and candidate codes identify the same listing", async () => {
  const encoded = parseTicketmasterUrl(publicUrl.replace("ABCD1234", "%41BCD1234"));
  assert.equal(encoded.id, "ABCD1234");
  assert.equal(encoded.keyword, "lunar jazz night");
  const result = await lookupTicketmaster(encoded, {
    apiKey: "dummy-key",
    fetchImpl: async () => Response.json({ ...event, url: publicUrl.replace("ABCD1234", "%41BCD1234") }),
  });
  assert.equal(result.status, "ok");
  assert.equal(result.matchedBy, "id");
});
