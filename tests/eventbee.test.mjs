import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const base = fileURLToPath(new URL(`../src/${specifier.slice(2)}`, import.meta.url));
      for (const candidate of [`${base}.ts`, `${base}/index.ts`, `${base}.mjs`, base]) {
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const suffix of [".ts", "/index.ts", ""]) {
        const url = new URL(`${specifier}${suffix}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-eventbee-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseEventbeeUrl, eventbeeEvent } = await import("../src/customer/studio/research/eventbee.ts");
const { normalizeIntakeUrlKey } = await import("../src/customer/start/intake-url-parse.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/eventbee/${name}`, import.meta.url), "utf8");
const request = (url) =>
  new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });

const oldFetch = globalThis.fetch;
let pageCalls;
let weatherCalls;

beforeEach(() => {
  pageCalls = [];
  weatherCalls = [];
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  setTransport(async (u) => {
    pageCalls.push(u.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (u) => {
    weatherCalls.push(String(u));
    assert.match(String(u), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("canonicalizes both Eventbee eid URL forms and refuses marketing and lookalike links", () => {
  const named = parseEventbeeUrl("https://www.eventbee.com/v/blood-bite-a-vampire-masquerade/event?eid=279423392&utm_source=x");
  const bare = parseEventbeeUrl("https://eventbee.com/event?eid=279423392#top");
  assert.equal(named?.kind, "event");
  assert.equal(bare?.kind, "event");
  assert.equal(named.canonicalId, "eventbee:event:279423392");
  assert.equal(bare.canonicalId, "eventbee:event:279423392");
  assert.equal(named.canonicalUrl, "https://www.eventbee.com/event?eid=279423392");
  assert.equal(bare.canonicalUrl, "https://www.eventbee.com/event?eid=279423392");
  assert.equal(
    normalizeIntakeUrlKey(new URL("https://www.eventbee.com/v/blood-bite-a-vampire-masquerade/event?eid=279423392")),
    normalizeIntakeUrlKey(new URL("https://eventbee.com/event?eid=279423392")),
  );

  for (const url of [
    "https://www.eventbee.com/",
    "https://www.eventbee.com/sell-tickets-online-in-USA-100-promotion",
    "https://www.eventbee.com/sell-tickets-online-in-UK",
    "https://www.eventbee.com/event",
    "https://www.eventbee.com/v/blood-bite/event",
  ]) {
    assert.equal(parseEventbeeUrl(url)?.kind, "not_event", url);
  }
  for (const url of [
    "https://eventbee.com.evil.example/event?eid=279423392",
    "https://noteventbee.com/event?eid=279423392",
    "https://sub.eventbee.com/event?eid=279423392",
  ]) {
    assert.equal(parseEventbeeUrl(url), undefined, url);
  }
});

test("sanitized live Eventbee fixture maps MixedEventAttendanceMode event with physical venue and weather", async () => {
  setTransport(async () => new Response(fixture("blood-bite.html")));
  const res = await POST(request("https://www.eventbee.com/v/blood-bite-a-vampire-masquerade/event?eid=279423392"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Blood & Bite: A Vampire Masquerade");
  assert.equal(event.dateISO, "2026-10-17");
  assert.equal(event.venue, "The Mothership");
  assert.equal(event.city, "Troy");
  assert.equal(event.sourceUrl, "https://www.eventbee.com/event?eid=279423392");
  assert.equal(event.facts.find((f) => f.id === "attendance")?.value, "Hybrid");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Eventbee" && f.provenance === "live"));
  assert.equal(weatherCalls.length, 1);
});

test("online-only Eventbee fixture suppresses weather lookup", async () => {
  setTransport(async () => new Response(fixture("online.synthetic.html")));
  const res = await POST(request("https://eventbee.com/event?eid=999000111"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2027-03-15");
  assert.equal(event.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(event.facts.some((f) => f.id === "weather"), false);
  assert.equal(weatherCalls.length, 0);
});

const structured = (value) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
const targetLink = parseEventbeeUrl("https://eventbee.com/v/requested/event?eid=222&utm_source=mail");
const schemaEvent = (url, name, city) => ({
  "@type": "Event", url, name, startDate: new Date().toISOString().slice(0, 10),
  location: { "@type": "Place", name: `${city} Hall`, address: { addressLocality: city } },
});

test("selects the requested eid in second position and sends only its city to weather", async () => {
  const other = schemaEvent("https://www.eventbee.com/event?eid=111", "Wrong Event", "Wrongtown");
  const requested = schemaEvent("https://eventbee.com/event?utm_campaign=x&eid=222", "Right Event", "Righttown");
  setTransport(async () => new Response(structured([other, requested])));
  const res = await POST(request("https://www.eventbee.com/v/requested/event?eid=222&tracking=1"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Right Event");
  assert.equal(event.venue, "Righttown Hall");
  assert.equal(event.city, "Righttown");
  assert.equal(event.sourceUrl, "https://www.eventbee.com/event?eid=222");
  const providerFacts = event.facts.filter((fact) => fact.source === "Eventbee");
  assert.ok(providerFacts.some((fact) => fact.id === "venue"));
  assert.ok(providerFacts.every((fact) => fact.sourceUrl === event.sourceUrl));
  assert.equal(weatherCalls.length, 1);
  assert.match(decodeURIComponent(weatherCalls[0]), /Righttown/);
  assert.doesNotMatch(decodeURIComponent(weatherCalls[0]), /Wrongtown/);
});

test("rejects mismatched, conflicting and ambiguous Eventbee identities without weather", async () => {
  const wrong = schemaEvent("https://eventbee.com/event?eid=111", "Wrong Event", "Wrongtown");
  const right = schemaEvent("https://eventbee.com/v/requested/event?eid=222", "Right Event", "Righttown");
  const cases = [
    wrong,
    { ...right, "@id": "https://www.eventbee.com/event?eid=111" },
    [right, { ...right, name: "Conflicting event", location: wrong.location }],
    [ { ...right, url: undefined }, { ...wrong, url: undefined } ],
    { "@type": "ItemList", itemListElement: [right] },
  ];
  for (const data of cases) {
    setTransport(async () => new Response(structured(data)));
    const res = await POST(request(targetLink.url));
    assert.equal(res.status, 422, JSON.stringify(data));
    assert.notEqual(eventbeeEvent(structured(data), targetLink)?.kind, "ok");
  }
  assert.equal(weatherCalls.length, 0);
});

test("accepts repeated equivalent nodes across Eventbee URL forms and anonymous single events", () => {
  const right = schemaEvent("https://eventbee.com/event?eid=222&utm_source=x", "Right Event", "Righttown");
  const equivalent = { ...right, url: "https://www.eventbee.com/v/requested/event?tracking=1&eid=222#event" };
  assert.equal(eventbeeEvent(structured([right, equivalent]), targetLink)?.kind, "ok");
  const anonymous = { ...right, url: undefined };
  assert.equal(eventbeeEvent(structured(anonymous), targetLink)?.kind, "ok");
});

test("Eventbee promotion pages are refused without fetching, saved promo HTML never yields a stub, and 404/403 give honest errors", async () => {
  const res = await POST(request("https://www.eventbee.com/sell-tickets-online-in-USA-100-promotion"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("usa-promotion.html")));
  const promoRes = await POST(request("https://www.eventbee.com/event?eid=279423392"));
  assert.equal(promoRes.status, 422);
  assert.equal((await promoRes.json()).error.code, "unreadable_link");

  setTransport(async () => new Response(fixture("not-found-404.synthetic.html"), { status: 404 }));
  const r404 = await POST(request("https://www.eventbee.com/event?eid=000000000"));
  assert.equal(r404.status, 404);
  assert.equal((await r404.json()).error.code, "not_found");

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const cfRes = await POST(request("https://www.eventbee.com/event?eid=279423392"));
  assert.equal(cfRes.status, 422);
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "eventbee");
  assert.equal(pageCalls.length, 1);
});
