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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-tm-family-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { researchEvent } = await import("../src/customer/studio/research/client.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { isRestrictedEvent, readManualFallback, restrictedMessageFor } = await import("../src/customer/studio/research/access.ts");
const { parseTicketmasterUrl, parseTicketmasterUrlResult, MALFORMED_EVENT_SLUG, isTicketWebHost, isTicketWebNonEvent } = await import("../src/customer/studio/research/ticketmaster.ts");
const { memoryCollector, setOpsSink } = await import("../src/server/observability/sink.ts");
const { EVENT_SPEC } = await import("../src/server/events.ts");
const { getStorage } = await import("../src/server/index.ts");
const { OPS_SPEC } = await import("../src/server/observability/schema.ts");

const uniEvent = JSON.parse(readFileSync(new URL("../scripts/fixtures/universe-discovery-event.json", import.meta.url), "utf8"));
const fgtEvent = JSON.parse(readFileSync(new URL("../scripts/fixtures/frontgate-discovery-event.json", import.meta.url), "utf8"));
const fgtFestival = JSON.parse(readFileSync(new URL("../scripts/fixtures/frontgate-festival-events.json", import.meta.url), "utf8"));
const uniShellHtml = readFileSync(new URL("../fixtures/research/universe/js-shell.synthetic.html", import.meta.url), "utf8");
const fgtShellHtml = readFileSync(new URL("../fixtures/research/frontgate/storefront-no-jsonld.synthetic.html", import.meta.url), "utf8");
const ticketWebHtml = readFileSync(new URL("../fixtures/research/generic/ticketweb.synthetic.html", import.meta.url), "utf8");

const oldFetch = globalThis.fetch;
let ipSeq = 0;
let sink;

const request = (url) => {
  ipSeq++;
  return new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": `198.51.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}` },
    body: JSON.stringify({ url }),
  });
};

beforeEach(() => {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  delete process.env.TICKETMASTER_API_KEY;
  sink = memoryCollector();
  setOpsSink(sink);
  setTransport(async () => { throw new Error("Unexpected event-page fetch"); });
  globalThis.fetch = async (url) => {
    if (String(url).includes("geocoding-api.open-meteo.com")) return Response.json({ results: [] });
    throw new Error(`Unexpected upstream fetch: ${url}`);
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
  setOpsSink(undefined);
});

test("recognizes Universe, FrontGate storefronts/events, and TicketWeb hosts while rejecting lookalikes and non-events", async () => {
  const u = parseTicketmasterUrl("HTTPS://WWW.UNIVERSE.COM/events/dinner-cruise-with-live-music-tickets-SNKB2?utm_source=ig&fbclid=1");
  assert.equal(u?.platform, "universe");
  assert.equal(u?.keyword, "dinner cruise with live music");
  assert.ok(!u?.url.includes("utm_source") && !u?.url.includes("fbclid"));
  assert.equal(isRestrictedEvent(new URL("https://www.universe.com/events/dinner-cruise-with-live-music-tickets-SNKB2")), false);

  const fSub = parseTicketmasterUrl("https://ABGT700.frontgatetickets.com/?utm_campaign=fall");
  assert.equal(fSub?.platform, "frontgate");
  assert.equal(fSub?.keyword, "abgt700");
  assert.ok(!fSub?.url.includes("utm_campaign"));

  const fMain = parseTicketmasterUrl("https://www.frontgatetickets.com/events/solstice-sound-2026");
  assert.equal(fMain?.platform, "frontgate");
  assert.equal(fMain?.keyword, "solstice sound 2026");

  for (const lookalike of [
    "https://universe.com.evil.example/events/show-tickets-ABCD1",
    "https://help.universe.com/events/show-tickets-ABCD1",
    "https://frontgatetickets.com.evil.example/",
    "https://notfrontgatetickets.com/",
    "https://support.frontgatetickets.com/hc/en-us",
    "https://cart.frontgatetickets.com/checkout",
  ]) {
    assert.equal(parseTicketmasterUrl(lookalike), undefined, lookalike);
  }

  for (const host of ["ticketweb.com", "www.ticketweb.com", "ticketweb.ca", "www.ticketweb.uk"]) {
    assert.ok(isTicketWebHost(host), host);
  }
  assert.equal(isTicketWebHost("ticketweb.com.evil.example"), false);
  assert.ok(isTicketWebNonEvent(new URL("https://www.ticketweb.com/")));
  assert.equal(isTicketWebNonEvent(new URL("https://www.ticketweb.com/event/midnight-echo/12345")), false);

  for (const nonEvent of [
    "https://www.universe.com/explore",
    "https://www.universe.com/users/123",
    "https://www.frontgatetickets.com/events",
    "https://support.frontgatetickets.com/hc/en-us",
    "https://www.ticketweb.com/",
  ]) {
    const res = await POST(request(nonEvent));
    assert.equal(res.status, 422, nonEvent);
    assert.equal((await res.json()).error.code, "unsupported_url", nonEvent);
  }
});

test("malformed encoded event slugs are refused before fixture or upstream lookup", async () => {
  const pageCalls = [];
  const fetchCalls = [];
  setTransport(async (url) => { pageCalls.push(url.href); throw new Error("Unexpected page request"); });
  globalThis.fetch = async (url) => { fetchCalls.push(String(url)); throw new Error("Unexpected upstream request"); };
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  for (const base of [
    "https://universe.com/events/",
    "https://www.universe.com/events/",
    "https://frontgatetickets.com/events/",
    "https://www.frontgatetickets.com/events/",
    "https://festival.frontgatetickets.com/event/",
    "https://festival.frontgatetickets.com/events/",
  ]) {
    for (const slug of ["rosewood%C3", "rosewood%ZZ", "rosewood%"]) {
      const url = `${base}${slug}${base.includes("universe") ? "-tickets-ABCD1" : ""}`;
      const req = request(url);
      const requestId = `malformed_${ipSeq}`;
      req.headers.set("x-request-id", requestId);
      const response = await POST(req);
      assert.equal(response.status, 422, url);
      assert.equal((await response.json()).error.code, "unreadable_link", url);
      const events = (await getStorage().listEvents({ limit: 20 })).filter((event) => event.requestId === requestId);
      const validated = events.filter((event) => event.type === "intake_validated");
      const rejected = events.filter((event) => event.type === "intake_rejected");
      assert.equal(validated.length, 1, url);
      assert.equal(validated[0].fields.valid, true, url);
      assert.equal(rejected.length, 1, url);
      assert.equal(rejected[0].fields.code, "unreadable_link", url);
    }
  }
  assert.deepEqual(pageCalls, []);
  assert.deepEqual(fetchCalls, []);
});

const universeInput = "HTTPS://UNIVERSE.COM/events/dinner-cruise-with-live-music-fixture-tickets-MOCK9?utm_source=x&fbclid=y&preview=fixture#details";
const universeCanonicalUrl = "https://www.universe.com/events/dinner-cruise-with-live-music-fixture-tickets-MOCK9";
const conflictingUniverseEvent = {
  ...uniEvent,
  id: "other-mock-discovery-event",
  name: "Dinner Cruise with Live Music Fixture",
  url: universeCanonicalUrl.replace("MOCK9", "OTHER1"),
  dates: { ...uniEvent.dates, start: { localDate: "2027-05-02" } },
};

test("Universe Discovery maps details and cites the path-only Universe link instead of Discovery's URL", async () => {
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  const seenUrls = [];
  globalThis.fetch = async (url) => {
    const upstream = new URL(url);
    seenUrls.push(`${upstream.origin}${upstream.pathname}`);
    if (upstream.hostname === "geocoding-api.open-meteo.com") return Response.json({ results: [] });
    assert.equal(upstream.hostname, "app.ticketmaster.com");
    assert.equal(upstream.searchParams.get("source"), "universe");
    return Response.json({ _embedded: { events: [conflictingUniverseEvent, { ...uniEvent, url: universeCanonicalUrl.replace("MOCK9", "%4DOCK9") }] } });
  };
  const okRes = await POST(request(universeInput));
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.deepEqual(seenUrls, ["https://app.ticketmaster.com/discovery/v2/events.json", "https://geocoding-api.open-meteo.com/v1/search"]);
  assert.equal(okBody.title, "Harbour Quartet");
  assert.equal(okBody.dateISO, "2026-11-14");
  assert.equal(okBody.venue, "Pier 40 Hudson");
  assert.equal(okBody.city, "New York");
  assert.equal(okBody.ticketmaster.matchedBy, "keyword");
  assert.equal(okBody.ticketmaster.eventId, uniEvent.id);
  assert.equal(okBody.sourceUrl, universeCanonicalUrl);
  for (const fact of okBody.facts.filter((f) => f.id !== "weather")) {
    assert.equal(fact.source, "Universe via Ticketmaster");
    assert.equal(fact.sourceUrl, universeCanonicalUrl);
  }
  assert.ok(okBody.eventIntelligencePackage.source_refs[0].startsWith("source:ticketmaster-universe-event-"));
  assert.equal(okBody.eventIntelligencePackage.source_identity[0].uri, universeCanonicalUrl);
  assert.ok(sink.events.some((e) => e.name === "source_fetch" && e.fields.source === "universe" && e.fields.outcome === "ok"));
});

test("Universe same-title Discovery result with a different listing code offers manual entry", async () => {
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  const calls = [];
  globalThis.fetch = async (url) => {
    const upstream = new URL(url);
    calls.push(`${upstream.origin}${upstream.pathname}`);
    return Response.json({ _embedded: { events: [conflictingUniverseEvent] } });
  };
  setTransport(async () => { calls.push("event-page"); throw new Error("Unexpected event-page fetch"); });

  const res = await POST(request(universeInput));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.ticketmaster.reason, "not-found");
  assert.deepEqual(body.fallback, {
    kind: "manual_event", provider: "universe", title: "dinner cruise with live music fixture", url: universeCanonicalUrl,
  });
  assert.equal(body.dateISO, undefined);
  assert.equal(body.eventIntelligencePackage, undefined);
  assert.deepEqual(calls, ["https://app.ticketmaster.com/discovery/v2/events.json"]);
});

test("Universe requires verified listing codes for keyword results", async () => {
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  for (const [input, candidateUrl] of [
    [universeInput, "https://ticketmaster.example/event/discovery-listing"],
    [universeInput, universeCanonicalUrl.replace("MOCK9", "%4FTHER1")],
    [universeInput, universeCanonicalUrl.replace("MOCK9", "%ZZ")],
    [universeInput, undefined],
    ["https://www.universe.com/events/dinner-cruise-with-live-music-fixture", universeCanonicalUrl],
  ]) {
    globalThis.fetch = async () => Response.json({ _embedded: { events: [{ ...conflictingUniverseEvent, url: candidateUrl }] } });
    const res = await POST(request(input));
    assert.equal(res.status, 422, String(candidateUrl));
    const body = await res.json();
    assert.equal(body.ticketmaster.reason, "not-found");
    assert.equal(body.fallback.provider, "universe");
    assert.equal(body.dateISO, undefined);
    assert.equal(body.eventIntelligencePackage, undefined);
  }
});

test("Universe manual titles decode listing paths before removing ticket codes", async () => {
  const inputs = [
    ["lunar-jazz-tickets-%41BCD1234", "lunar jazz"],
    ["lunar%2Djazz%2Dtickets%2DABCD1234", "lunar jazz"],
    ["lunar%252Djazz-tickets-ABCD1234", "lunar%2Djazz"],
  ];
  for (const apiKey of [false, true]) {
    if (apiKey) process.env.TICKETMASTER_API_KEY = "test-tm-key";
    globalThis.fetch = async () => Response.json({ _embedded: { events: [] } });
    for (const [slug, title] of inputs) {
      const url = `https://www.universe.com/events/${slug}`;
      const response = await POST(request(url));
      assert.equal(response.status, 422, slug);
      const body = await response.json();
      assert.equal(body.fallback.title, title, slug);
      assert.equal(body.fallback.url, url);
      assert.deepEqual(readManualFallback(body.fallback), body.fallback);
    }
  }
});

const uniDatedHtml = `<script type="application/ld+json">
  {"@context":"https://schema.org","@type":"Event","name":"Mock Page Event","startDate":"2027-05-01"}
</script>`;

test("Universe paths invalidated by decoded slashes are refused without reading the event page", async () => {
  const pageCalls = [];
  const upstreamCalls = [];
  for (const path of ["/events/concert-tickets-%41BCD%2Fextra", "/events/concert/extra", "/%65vents/concert%2Fextra"]) {
    assert.equal(parseTicketmasterUrlResult(`https://www.universe.com${path}`), MALFORMED_EVENT_SLUG, path);
  }
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(uniDatedHtml);
  });
  globalThis.fetch = async (url) => {
    upstreamCalls.push(String(url));
    return Response.json({ _embedded: { events: [] } });
  };
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  for (const slug of ["concert%2Fspecial-tickets-ABCD1234", "%2Fconcert-tickets-ABCD1234", "concert%2fspecial%2Fshow", "concert-tickets-ABCD%2F", "concert-tickets-%41BCD%2Fextra", "concert%2Fspecial-tickets-%41BCD"]) {
    const response = await POST(request(`https://www.universe.com/events/${slug}`));
    assert.equal(response.status, 422, slug);
    assert.equal((await response.json()).error.code, "unreadable_link", slug);
  }
  assert.deepEqual(pageCalls, []);
  assert.deepEqual(upstreamCalls, []);
});

for (const [reason, discoveryStatus, message] of [
  ["no-api-key", undefined, /no .* configured/i],
  ["rate-limited", 429, /rate limit/i],
  ["not-found", 200, /no matching event/i],
]) {
  test(`Universe ${reason} offers slug-prefilled manual entry without reading dated JSON-LD or the JS shell`, async () => {
    if (discoveryStatus) process.env.TICKETMASTER_API_KEY = "test-tm-key";
    for (const html of [uniDatedHtml, uniShellHtml]) {
      const pageCalls = [];
      const upstreamCalls = [];
      setTransport(async (url) => {
        pageCalls.push(url.href);
        return new Response(html);
      });
      globalThis.fetch = async (url) => {
        const upstream = new URL(url);
        upstreamCalls.push(`${upstream.origin}${upstream.pathname}`);
        assert.equal(upstream.searchParams.get("source"), "universe");
        return Response.json({ _embedded: { events: [] } }, { status: discoveryStatus });
      };

      const res = await POST(request(universeInput));
      assert.equal(res.status, 422);
      const body = await res.json();
      assert.equal(body.error.code, "access_restricted");
      assert.match(body.error.message, /couldn't find.*Universe event/i);
      assert.equal(body.ticketmaster.status, discoveryStatus ? "error" : "skipped");
      assert.equal(body.ticketmaster.reason, reason);
      assert.match(body.ticketmaster.message, message);
      assert.match(body.ticketmaster.message, /enter the event details/i);
      assert.deepEqual(body.fallback, {
        kind: "manual_event", provider: "universe", title: "dinner cruise with live music fixture", url: universeCanonicalUrl,
      });
      assert.deepEqual(readManualFallback(body.fallback), body.fallback);
      assert.equal(body.title, undefined);
      assert.deepEqual(pageCalls, []);
      assert.deepEqual(upstreamCalls, discoveryStatus ? ["https://app.ticketmaster.com/discovery/v2/events.json"] : []);
    }
  });
}

test("FrontGate storefront supports single-day Discovery, multi-day festival picker, no-match prefilled fallback, and on.fgtix.com redirect validation", async () => {
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  globalThis.fetch = async (url) => {
    if (String(url).includes("geocoding-api.open-meteo.com")) return Response.json({ results: [] });
    if (String(url).includes("keyword=abgt700")) return Response.json({ _embedded: { events: [fgtEvent] } });
    if (String(url).includes("keyword=solstice")) return Response.json(fgtFestival);
    if (String(url).includes("events/vvG1ZZ0FestDay2.json")) return Response.json(fgtFestival._embedded.events[1]);
    return Response.json({ _embedded: { events: [] } });
  };

  // Valid on.fgtix.com redirect chain (2 hops <= 3) strips utm_* and completes FrontGate Discovery lookup
  const visited = [];
  setTransport(async (u) => {
    visited.push(u.href);
    if (u.href === "https://on.fgtix.com/r/abgt") {
      return new Response(null, { status: 301, headers: { location: "https://abgt700.frontgatetickets.com/?utm_source=ig&utm_medium=social" } });
    }
    throw new Error(`Unexpected redirect target fetch: ${u.href}`);
  });
  const shortOk = await POST(request("https://on.fgtix.com/r/abgt"));
  assert.equal(shortOk.status, 200);
  const shortBody = await shortOk.json();
  assert.deepEqual(visited, ["https://on.fgtix.com/r/abgt"]);
  assert.equal(shortBody.title, "Above & Beyond");
  assert.equal(shortBody.dateISO, "2026-10-17");
  assert.equal(shortBody.sourceUrl, "https://abgt700.frontgatetickets.com/");
  assert.ok(!JSON.stringify(shortBody).includes("utm_"));
  assert.ok(!JSON.stringify(sink.events).includes("utm_"));

  // Non-FrontGate on.fgtix.com redirect (e.g. tradablebits.com) is refused without fetching destination
  const badVisited = [];
  setTransport(async (u) => {
    badVisited.push(u.href);
    return new Response(null, { status: 302, headers: { location: "https://tradablebits.com/promo" } });
  });
  const shortBad = await POST(request("https://on.fgtix.com/"));
  assert.equal(shortBad.status, 422);
  const badBody = await shortBad.json();
  assert.equal(badBody.error.code, "unsupported_url");
  assert.match(badBody.error.message, /paste the FrontGate event page link/i);
  assert.deepEqual(badVisited, ["https://on.fgtix.com/"]);

  // Multi-day festival storefront returns multiple_events choices instead of guessing
  const festRes = await POST(request("https://solstice-sound.frontgatetickets.com/"));
  assert.equal(festRes.status, 422);
  const festBody = await festRes.json();
  assert.equal(festBody.error.code, "multiple_events");
  assert.equal(festBody.choices.length, 2);
  assert.equal(festBody.choices[1].dateISO, "2026-10-03");

  // Choosing a specific day resolves that event
  const pickedRes = await POST(request(festBody.choices[1].url));
  assert.equal(pickedRes.status, 200);
  const pickedBody = await pickedRes.json();
  assert.equal(pickedBody.dateISO, "2026-10-03");
  assert.equal(pickedBody.title, "Solstice Sound Festival - Saturday");

  // Storefront with no match + no-JSON-LD HTML never becomes a dateless title-only stub
  setTransport(async () => new Response(fgtShellHtml, { status: 200 }));
  const missRes = await POST(request("https://unmatched-fest.frontgatetickets.com/?utm_source=x"));
  assert.equal(missRes.status, 422);
  const missBody = await missRes.json();
  assert.equal(missBody.error.code, "access_restricted");
  assert.equal(missBody.fallback.provider, "frontgate");
  assert.equal(missBody.fallback.title, "Above and Beyond");
  assert.equal(readManualFallback(missBody.fallback)?.title, "Above and Beyond");
  assert.ok(!missBody.fallback.url.includes("utm_source"));
  assert.match(restrictedMessageFor("kkday"), /visit date|event or visit date/i);
  assert.match(restrictedMessageFor("frontgate"), /FrontGate Tickets/i);
  assert.match(restrictedMessageFor("universe"), /Universe event/i);
});

test("FrontGate storefront listings are refused before Discovery or page lookup", async () => {
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  const calls = [];
  globalThis.fetch = async () => { calls.push("Discovery"); throw new Error("Unexpected lookup"); };
  setTransport(async () => { calls.push("page"); throw new Error("Unexpected page"); });
  const storefront = "https://summer-fest.frontgatetickets.com";
  for (const path of ["/events", "/events/?utm_source=example", "/EVENTS?tm_id=vvG1ZZ0FestDay2"]) {
    const url = storefront + path;
    const res = await POST(request(url));
    assert.equal(res.status, 422, path);
    const body = await res.json();
    assert.equal(body.error.code, "unsupported_url", path);
    assert.equal(body.fallback, undefined);
    assert.equal(parseTicketmasterUrl(url), undefined);
  }
  assert.deepEqual(calls, []);
  assert.equal(parseTicketmasterUrl(`${storefront}/events/opening-night`)?.keyword, "opening night");
});

test("FrontGate Discovery miss uses the storefront title, not a dated event from the page", async () => {
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  const storefront = "https://summer-fest.frontgatetickets.com/";
  const calls = [];
  globalThis.fetch = async (url) => {
    const target = new URL(url);
    calls.push([target.pathname, target.searchParams.get("source")]);
    return Response.json({ _embedded: { events: [] } });
  };
  setTransport(async (url) => {
    calls.push(url.href);
    return new Response(`<title>Summer Festival Weekend</title>
      <script type="application/ld+json">
        {"@context":"https://schema.org","@type":"Event","name":"Unrelated Show","startDate":"2027-06-12"}
      </script>`);
  });
  const res = await POST(request(`${storefront}?utm_campaign=example`));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.ticketmaster.reason, "not-found");
  assert.deepEqual(body.fallback, { kind: "manual_event", provider: "frontgate", url: storefront, title: "Summer Festival Weekend" });
  assert.deepEqual(calls, [["/discovery/v2/events.json", "frontgate"], storefront]);
});

test("FrontGate direct event Discovery miss keeps its dated JSON-LD fallback", async () => {
  process.env.TICKETMASTER_API_KEY = "test-tm-key";
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(new URL(url).pathname);
    return Response.json({ _embedded: { events: [] } });
  };
  setTransport(async (url) => {
    calls.push(url.pathname);
    return new Response(`<script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Event","name":"Opening Night","startDate":"2027-06-12",
       "location":{"@type":"Place","name":"Festival Grounds","address":{"addressLocality":"Austin","addressRegion":"TX"}}}
    </script>`);
  });
  const res = await POST(request("https://festival.frontgatetickets.com/events/opening-night"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.title, "Opening Night");
  assert.equal(body.dateISO, "2027-06-12");
  assert.deepEqual(calls, ["/discovery/v2/events.json", "/events/opening-night"]);
});

test("TicketWeb keeps generic JSON-LD parsing with boilerplate cleanup and telemetry schemas allow new Ticketmaster-family sources", async () => {
  setTransport(async () => new Response(ticketWebHtml, { status: 200 }));
  const res = await POST(request("https://www.ticketweb.com/event/midnight-echo-tickets/123456?utm_source=tw"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Midnight Echo");
  assert.equal(event.venue, "The Fillmore");
  assert.equal(event.city, "San Francisco");
  assert.equal(event.dateISO, "2026-11-18");
  assert.ok(!event.sourceUrl.includes("utm_source"));

  assert.ok(EVENT_SPEC.research_started.source.includes("universe"));
  assert.ok(EVENT_SPEC.research_started.source.includes("frontgate"));
  assert.ok(EVENT_SPEC.research_started.source.includes("ticketweb"));
  assert.ok(OPS_SPEC.source_fetch.source.includes("universe"));
  assert.ok(OPS_SPEC.source_fetch.source.includes("frontgate"));
});

test("client researchEvent preserves server fallback suggestedTitle and provider-specific restrictedMessage", async () => {
  setTransport(async () => new Response(fgtShellHtml, { status: 200 }));
  const fgtServerRes = await POST(request("https://unmatched-fest.frontgatetickets.com/"));
  const fgtPayload = await fgtServerRes.json();

  globalThis.fetch = async () => new Response(JSON.stringify(fgtPayload), { status: 422, headers: { "content-type": "application/json" } });
  await assert.rejects(
    () => researchEvent({ url: "https://unmatched-fest.frontgatetickets.com/" }),
    (err) => {
      assert.equal(err.code, "access_restricted");
      assert.equal(err.message, restrictedMessageFor("frontgate"));
      assert.equal(err.fallback?.title, "Above and Beyond");
      return true;
    },
  );
});
