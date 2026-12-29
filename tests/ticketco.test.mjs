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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketco-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseTicketCoUrl, ticketcoEvent, TICKETCO_MULTI_EVENT_MESSAGE } = await import("../src/customer/studio/research/ticketco.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketco/${name}`, import.meta.url), "utf8");
// Keep the research route’s per-client request budget independent across tests.
let client = 0;
const request = (url) =>
  new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": `192.0.2.${client}` },
    body: JSON.stringify({ url }),
  });

const oldFetch = globalThis.fetch;
let pageCalls;

beforeEach(() => {
  client++;
  pageCalls = [];
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  setTransport(async (u) => {
    pageCalls.push(u.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (u) => {
    assert.match(String(u), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes TicketCo tenant /e/ paths and refuses listings, filters, and lookalikes", () => {
  const noEv = parseTicketCoUrl("https://streetfood-arendal.ticketco.events/no/en/e/acdc_salute__sin_city_konsert?utm=1");
  assert.equal(noEv?.kind, "event");
  assert.equal(noEv.timeZone, "Europe/Oslo");

  const ukEv = parseTicketCoUrl("https://kave.ticketco.events/uk/en/e/sunday_jazz");
  assert.equal(ukEv?.kind, "event");
  assert.equal(ukEv.timeZone, "Europe/London");

  for (const url of [
    "https://ticketco.events/no/en",
    "https://kave.ticketco.events/uk/en?filter_subtype=events&filter_type=item_type",
    "https://streetfood-arendal.ticketco.events/no/en",
  ]) {
    assert.equal(parseTicketCoUrl(url)?.kind, "not_event", url);
  }
  for (const url of [
    "https://ticketco.events.evil.example/no/en/e/show",
    "https://notticketco.events/no/en/e/show",
    "https://api.ticketco.events/no/en/e/show",
  ]) {
    assert.equal(parseTicketCoUrl(url), undefined, url);
  }
});

test("sanitized live Streetfood Arendal capture maps title, local date, range, venue, and city with source TicketCo", async () => {
  setTransport(async () => new Response(fixture("streetfood-arendal.html")));
  const res = await POST(request("https://streetfood-arendal.ticketco.events/no/en/e/acdc_salute__sin_city_konsert"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "AC/DC Salute - Sin City konsert");
  assert.equal(event.dateISO, "2026-12-25");
  assert.equal(event.venue, "Streetfood Arendal");
  assert.equal(event.city, "Arendal");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-12-25 – 2026-12-26");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "TicketCo" && f.provenance === "live"));
});

test("slug/title date mismatch fixture with no year never invents a date and returns manual fallback", async () => {
  setTransport(async () => new Response(fixture("7fjell-mismatch.html")));
  const res = await POST(request("https://7fjell.ticketco.events/no/en/e/aapen_smaking_7_fjell_22_oktober"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "ticketco");
  assert.equal(body.fallback.title, "Åpen Smaking 7 Fjell 15. Oktober");
});

test("TicketCo listings are refused without fetching", async () => {
  for (const url of [
    "https://ticketco.events/no/en",
    "https://kave.ticketco.events/uk/en?filter_subtype=events&filter_type=item_type",
  ]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);
});

test("never fabricates a city from the venue's last word when no explicit location pin exists", async () => {
  let geocodeCalls = 0;
  globalThis.fetch = async (u) => {
    geocodeCalls++;
    assert.match(String(u), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
  for (const venueName of ["7 Fjell Bryggeri", "Bergen Arena", "Oslo Spektrum"]) {
    const html = `<!DOCTYPE html><html><head>
      <meta property="og:title" content="Autumn Concert @TicketCo">
      <meta property="og:description" content="A great evening of live music with no location pin.">
    </head><body>
      <h3><span>Friday</span> <strong>25 Dec 2026</strong></h3>
      <div class="js-google-map" data-location-name="${venueName}"></div>
    </body></html>`;
    setTransport(async () => new Response(html));
    const res = await POST(request("https://7fjell.ticketco.events/no/en/e/autumn_concert"));
    assert.equal(res.status, 200, venueName);
    const event = await res.json();
    assert.equal(event.venue, venueName, venueName);
    assert.equal(event.city, undefined, `must not fabricate city from ${venueName}`);
    assert.equal(event.facts.find((f) => f.id === "city"), undefined, venueName);
  }
  assert.equal(geocodeCalls, 0, "must not geocode fabricated cities");
});

test("iterates all <h3> headings via matchAll so an earlier <h3> cannot mask the date widget", async () => {
  const html = `<!DOCTYPE html><html><head>
    <meta property="og:title" content="Winter Jazz Night @TicketCo">
    <meta property="og:description" content="Live jazz! 📍 Sentrum Scene, Oslo🎟️ Billetter">
  </head><body>
    <h3 class="notice"><strong>Sold Out VIP</strong> — General admission still open</h3>
    <h3 class="mt-0 text-xl text-center"><span>Friday</span> <strong>25 Dec 2026</strong> <span>20:00</span></h3>
    <div class="js-google-map" data-location-name="Sentrum Scene"></div>
  </body></html>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://sentrum.ticketco.events/no/en/e/winter_jazz"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Winter Jazz Night");
  assert.equal(event.dateISO, "2026-12-25");
  assert.equal(event.city, "Oslo");
});

test("18-node listing fixture is rejected by ticketcoEvent(), and 404/403 return not_found and access_restricted", async () => {
  const listingHtml = fixture("../generic/ticketco-listing.html");
  const link = parseTicketCoUrl("https://streetfood-arendal.ticketco.events/no/en/e/listing_test");
  assert.deepEqual(ticketcoEvent(listingHtml, link), {
    kind: "not_event",
    message: TICKETCO_MULTI_EVENT_MESSAGE,
  });

  setTransport(async () => new Response(listingHtml));
  const listRes = await POST(request("https://streetfood-arendal.ticketco.events/no/en/e/listing_test"));
  assert.equal(listRes.status, 422);
  assert.equal((await listRes.json()).error.code, "unsupported_url");

  setTransport(async () => new Response("Not Found", { status: 404 }));
  const r404 = await POST(request("https://streetfood-arendal.ticketco.events/no/en/e/missing_show"));
  assert.equal(r404.status, 404);
  assert.equal((await r404.json()).error.code, "not_found");

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const cfRes = await POST(request("https://streetfood-arendal.ticketco.events/no/en/e/acdc_salute__sin_city_konsert"));
  assert.equal(cfRes.status, 422);
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "ticketco");
  assert.equal(pageCalls.length, 1);
});

test("structured event identities must match the requested tenant and slug", async () => {
  const requested = "https://alpha.ticketco.events/no/en/e/shared_show";
  const link = parseTicketCoUrl(requested);
  const htmlFor = (identity) => `<!DOCTYPE html><html><head>
    <meta property="og:title" content="Header title @TicketCo">
    <script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Structured show", startDate: "2026-12-25T23:30:00Z",
      location: { name: "Structured venue", address: { addressLocality: "Oslo" } }, ...identity,
    })}</script></head><body><h3><strong>25 Dec 2026</strong></h3>
    <div class="js-google-map" data-location-name="Header venue"></div></body></html>`;

  for (const identity of [
    { "@context": { schema: "https://schema.org/" }, "@id": "#event", "schema:url": "https://beta.ticketco.events/no/en/e/other" },
    { "@context": { "@vocab": "https://schema.org/", page: "url" }, "@id": "#event", page: "/no/en/e/other" },
    { "@context": { identifier: "@id" }, url: requested, identifier: "/no/en/e/other" },
    { "@context": [{ s: { "@id": "http://schema.org/", "@prefix": true } }, { page: { "@id": "s:url" } }],
      "@id": "#event", page: [requested, "/no/en/e/other"] },
    { url: { "@context": { ref: { "@id": "@id" } }, "@id": "#event", ref: "/no/en/e/other" } },
    { "@id": "#event", "https://schema.org/url": "https://beta.ticketco.events/no/en/e/other" },
    { url: requested, "@id": "#event", "https://schema.org/url": requested, "http://schema.org/url": "/no/en/e/other" },
    { url: "https://beta.ticketco.events/no/en/e/shared_show" },
    { url: "https://alpha.ticketco.events/no/en/e/another_show" },
    { url: "/no/en/e/another_show" },
    { url: requested, "@id": "https://beta.ticketco.events/no/en/e/shared_show" },
    { "@id": "/no/en/e/another_show#event" },
    { url: "https://example.com/no/en/e/shared_show" },
    { url: { "@id": "/no/en/e/another_show" } },
    { url: [requested, "/no/en/e/another_show"] },
    { url: [{ "@id": "/no/en/e/another_show" }] },
    { url: {} },
    { url: [] },
    { url: null },
    { url: "" },
  ]) {
    const html = htmlFor(identity);
    assert.equal(ticketcoEvent(html, link)?.kind, "not_event", JSON.stringify(identity));
    setTransport(async () => new Response(html));
    const res = await POST(request(requested));
    assert.equal(res.status, 422, JSON.stringify(identity));
    assert.equal((await res.json()).error.code, "unsupported_url");
  }

  for (const identity of [
    {},
    { "@context": { s: "https://example.org/" }, "s:url": "/no/en/e/other", "@id": "#event" },
    { "@context": { page: "s:url", s: "https://schema.org/", ref: "@id" }, page: { ref: "#event" }, url: { ref: requested } },
    { url: requested },
    { "http://schema.org/url": requested, "https://schema.org/url": { "@id": "#event" } },
    { url: "/no/en/e/shared_show?ref=example#event" },
    { url: "https://alpha.ticketco.events/no/nb/e/shared_show" },
    { "@id": "#event" },
    { url: requested, "@id": "/no/nb/e/shared_show#event" },
    { url: { "@id": "/no/en/e/shared_show" } },
    { url: [requested, { "@id": "/no/nb/e/shared_show" }] },
  ]) {
    const result = ticketcoEvent(htmlFor(identity), link);
    assert.equal(result?.kind, "ok", JSON.stringify(identity));
    assert.equal(result.event.title, "Structured show");
    assert.equal(result.event.dateISO, "2026-12-26");
    assert.equal(result.event.venue, "Structured venue");
  }
});

test("relative identities are refused when their base is uncertain", async () => {
  const requested = "https://alpha.ticketco.events/no/en/e/shared_show";
  const link = parseTicketCoUrl(requested);
  const event = { "@type": "Event", name: "Structured show", startDate: "2026-12-25", "@id": "#event" };
  const htmlFor = (data, prefix = "") => `${prefix}<script type="application/ld+json">${JSON.stringify(data)}</script><meta property="og:title" content="Header"><h3><strong>25 Dec 2026</strong></h3>`;
  const cases = [
    htmlFor({ "@context": { subEvent: { "@context": { "@base": "https://beta.ticketco.events/no/en/e/other" } } }, subEvent: [event] }),
    htmlFor({ "@context": { subEvent: { "@context": { ref: "@id" } } }, "@graph": [{ subEvent: { ...event, ref: "/no/en/e/other" } }] }),
    htmlFor({ ...event, "@context": { Event: { "@context": { "@base": "https://example.com/" } } } }),
    htmlFor({ ...event, "@context": { url: { "@context": { "@base": "https://example.com/" } } }, url: { "@id": "#show" } }),
    htmlFor({ ...event, url: [{ "@context": { "@base": "https://example.com/" }, "@id": "#show" }] }),
    htmlFor({ "@context": { "@base": "https://example.com/" }, subEvent: [event] }),
    htmlFor({ ...event, "@context": { "@vocab": "https://schema.org/", "@base": "https://beta.ticketco.events/no/en/e/other_show" } }),
    htmlFor({ "@context": [{ "@base": "https://beta.ticketco.events/no/en/e/other_show" }], "@graph": [event] }),
    htmlFor({ ...event, "@context": "https://example.com/context" }),
    htmlFor(event, '<base target="_blank"><BASE target="_self" HREF=https://example.com/>'),
    htmlFor(event, '<base href="https://beta.ticketco.events/no/en/e/other_show">'),
    htmlFor({ ...event, url: { "@id": "#event" }, "@context": { "@base": null } }),
  ];
  for (const html of cases) {
    assert.equal(ticketcoEvent(html, link)?.kind, "not_event");
    setTransport(async () => new Response(html));
    const res = await POST(request(requested));
    assert.equal(res.status, 422);
    assert.equal((await res.json()).error.code, "unsupported_url");
  }
  const ordinary = htmlFor({ ...event, "@context": "https://schema.org" });
  assert.equal(ticketcoEvent(ordinary, link)?.kind, "ok");
  setTransport(async () => new Response(ordinary));
  const res = await POST(request(requested));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).title, "Structured show");
  const absolute = htmlFor({ ...event, "@id": requested, "@context": { "@base": "https://beta.ticketco.events/" } });
  assert.equal(ticketcoEvent(absolute, link)?.kind, "ok");
});

test("redirects stay on the requested TicketCo event", async () => {
  const requested = "https://alpha.ticketco.events/no/en/e/shared_show";
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Structured show", startDate: "2026-12-25",
    url: "/no/en/e/shared_show", "@id": "#event",
  })}</script>`;
  for (const destination of [
    "https://beta.ticketco.events/no/en/e/shared_show",
    "https://alpha.ticketco.events/no/en/e/another_show",
  ]) {
    const calls = [];
    setTransport(async (url) => {
      calls.push(url.href);
      return calls.length === 1 ? Response.redirect(destination, 302) : new Response(html);
    });
    const res = await POST(request(requested));
    assert.notEqual(res.status, 200, destination);
    assert.equal(calls.length, 1, destination);
  }
  const calls = [];
  setTransport(async (url) => {
    calls.push(url.href);
    return calls.length === 1 ? Response.redirect("https://alpha.ticketco.events/no/nb/e/shared_show", 302) : new Response(html);
  });
  const res = await POST(request(requested));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).title, "Structured show");
  assert.equal(calls.length, 2);
});

test("unrelated contexts and unchanged HTML bases leave relative identities intact", async () => {
  const requested = "https://alpha.ticketco.events/no/en/e/show";
  const event = { "@type": "Event", name: "Structured show", startDate: "2026-12-25", "@id": "#event" };
  const site = { "@type": "WebSite", "@context": { "@base": "https://example.com/" } };
  const script = (data) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  for (const html of [
    script({ "@context": { subEvent: { "@context": site["@context"] } }, "@graph": [event], subEvent: site }),
    `<base href="${requested}">` + script(event),
    '<base target="_blank"><BASE HREF=./show><base href="https://example.com/">' + script(event),
    script(site) + script(event),
    script({ "@graph": [site, event] }),
    script({ ...event, organizer: site }),
    script({ ...event, "@context": { organizer: { "@context": site["@context"] } } }),
    script({ ...event, url: [{ ...site, "@id": requested }, "#show"] }),
    '<base target="_blank">' + script(event),
    '<base data-href="ignored" title="no href here">' + script(event),
  ]) {
    assert.equal(ticketcoEvent(html, parseTicketCoUrl(requested))?.kind, "ok", html);
    setTransport(async () => new Response(html));
    const res = await POST(request(requested));
    assert.equal(res.status, 200, html);
    assert.equal((await res.json()).title, "Structured show");
  }
});

for (const [identity, status, withBase] of [["show", 422], ["./", 200], ["#event", 200, true]]) {
  test(`TicketCo resolves ${identity} against the final trailing slash after redirect`, async () => {
    const requested = "https://alpha.ticketco.events/no/en/e/show";
    const base = withBase ? `<base href="${requested}/">` : "";
    const html = `${base}<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Structured show", startDate: "2026-12-25", url: identity,
    })}</script>`;
    setTransport(async (url) => url.href === requested ? Response.redirect(requested + "/", 302) : new Response(html));
    const res = await POST(request(requested));
    assert.equal(res.status, status);
    const body = await res.json();
    if (status === 422) assert.equal(body.error.code, "unsupported_url");
    else assert.equal(body.title, "Structured show");
  });
}

const showUrl = "https://alpha.ticketco.events/no/en/e/show";
const show = { "@type": "Event", name: "Winter show", startDate: "2026-12-25", "@id": "#show" };

async function checkShow(data, status, {
  prefix = "",
  fallback = "<title>Header</title><h3><strong>24 Dec 2026</strong></h3>",
  date = show.startDate,
} = {}) {
  const html = `${prefix}<script type="application/ld+json">${JSON.stringify(data)}</script>${fallback}`;
  const result = ticketcoEvent(html, parseTicketCoUrl(showUrl));
  assert.equal(result?.kind, status === 200 ? "ok" : "not_event", html);
  if (status === 200) assert.equal(result.event.dateISO, date, html);
  setTransport(async () => new Response(html));
  const response = await POST(request(showUrl));
  assert.equal(response.status, status, html);
  const body = await response.json();
  if (status === 200) assert.equal(body.dateISO, date, html);
  else assert.equal(body.error.code, "unsupported_url");
}

test("shared event URLs cannot hide distinct IDs or conflicting dates in either order", async () => {
  const first = { ...show, "@id": "#a", url: [showUrl], startDate: "2026-12-26" };
  for (const second of [
    { ...show, "@id": "#b", url: [showUrl] },
    { ...first, "@id": "#b" },
    { ...first, startDate: show.startDate },
    { ...first, endDate: "2026-12-28" },
  ]) {
    await checkShow([first, second], 422);
    await checkShow([second, first], 422);
  }
  const anonymous = { "@type": "Event", name: show.name, startDate: show.startDate, url: showUrl };
  await checkShow([anonymous, { ...anonymous, startDate: first.startDate }], 422);
  await checkShow([anonymous, { ...anonymous, url: [showUrl, "/no/en/e/other"] }], 422);
  await checkShow([anonymous, { ...anonymous, url: [showUrl, null] }], 422);
  await checkShow([first, first], 200, { date: first.startDate });
});

test("WebPage type scopes stop at child events unless propagation is enabled", async () => {
  const page = (scope, mainEntity) => ({
    "@context": ["https://schema.org", { WebPage: { "@context": scope } }],
    "@type": "WebPage", mainEntity,
  });
  const override = { id: "https://example.org/id" };
  const event = { "@type": "Event", name: show.name, startDate: show.startDate, id: "/no/en/e/other" };
  await checkShow(page(override, event), 422, { fallback: "" });
  await checkShow(page({ ...override, "@propagate": false }, event), 422);
  await checkShow(page({ ...override, "@propagate": true }, event), 200);
  await checkShow(page({ ...override, mainEntity: { "@context": override } }, event), 200);
  const scoped = { mainEntity: { "@context": { ...override, "@propagate": false } } };
  await checkShow(page(scoped, event), 200);
  await checkShow(page(scoped, { "@type": "ItemPage", mainEntity: event }), 422);
  await checkShow(page({ ...override, Event: "https://example.org/other" }, event), 422);
  const related = { ...event, startDate: "2026-12-23" };
  await checkShow(page(override, [related, { ...event, id: "#show" }]), 200, { fallback: "" });
  await checkShow([show, page(override, { id: "#show", url: "/no/en/e/other" })], 422);
});

test("TicketCo selects a unique translated event by tenant and slug and checks every identity", async () => {
  const translated = { "@type": "Event", name: show.name, startDate: show.startDate, url: "/no/nb/e/show" };
  const related = { ...translated, startDate: "2026-12-23", url: "/no/en/e/other" };
  const page = { "@type": "WebPage", mainEntity: related };
  await checkShow({ "@graph": [translated, page] }, 200, { fallback: "" });
  await checkShow([related, { ...translated, url: [{ "@id": "/no/nb/e/show" }] }], 200);
  await checkShow([translated, { ...related, url: "https://beta.ticketco.events/no/en/e/show" }], 200);
  await checkShow([translated, { ...related, url: showUrl }], 422);
  await checkShow([page, { ...translated, "@id": related.url }], 422);
  await checkShow([page, { ...translated, url: [translated.url, related.url] }], 422);
});

test("standard schema.org contexts define schema unless locally overridden", async () => {
  for (const schema of ["https://schema.org", "http://schema.org/"]) {
    const event = { ...show, "schema:url": "/no/en/e/other" };
    await checkShow({ ...event, "@context": schema }, 422);
    await checkShow({ ...event, "@context": [schema, { schema: "https://example.org/" }] }, 200);
  }
});

test("nested event properties include every group and scoped nest alias", async () => {
  const other = { url: "https://beta.ticketco.events/no/en/e/show" };
  const same = { url: "/no/nb/e/show" };
  await checkShow({ ...show, "@nest": other }, 422);
  const grouped = { ...show, "@context": { details: { "@id": "@nest", "@context": { page: "url" } } } };
  await checkShow({ ...grouped, details: [same, { "@nest": { page: other.url } }] }, 422);
  await checkShow({ ...grouped, details: [same, { page: same.url }] }, 200);
  await checkShow({ ...show, "@nest": "unsupported" }, 422);
});

test("only descriptions of the same resolved node in the same graph constrain the event", async () => {
  const conflict = { "@id": "#show", url: "/no/en/e/other" };
  await checkShow({ "@graph": [show, conflict] }, 422);
  const alias = { "@context": ["https://schema.org", { ref: "@id", page: "schema:url" }],
    ref: showUrl + "#show", page: conflict.url };
  await checkShow({ "@graph": [alias, show] }, 422);
  await checkShow([show, { mainEntity: alias }], 422);
  await checkShow([show, { ...conflict, "@context": { event: showUrl + "#" }, "@id": "event:show" }], 422);
  await checkShow([show, { subject: { "@graph": [conflict] } }], 200);
  await checkShow([{ "@id": "#g", "@graph": [show] }, { "@id": "#g", "@graph": [conflict] }], 422);
  await checkShow({ "@graph": [show, { ...conflict, "@id": "#other" }] }, 200);
  await checkShow([show, { "@id": "#separate", "@graph": [conflict] }], 200);
  await checkShow({ "@graph": [show, { ...alias, page: "/no/nb/e/show" }] }, 200);
});

test("the first HTML base resolves translated event links before tenant comparison", async () => {
  const event = { "@type": "Event", name: show.name, startDate: show.startDate, url: "/no/nb/e/show" };
  const root = "<base href='/'>";
  const beta = "<base href='https://beta.ticketco.events/'>";
  await checkShow(event, 200, { prefix: root + beta });
  await checkShow(event, 422, { prefix: beta + root });
  await checkShow({ ...event, url: "show" }, 200, { prefix: "<base href='/no/nb/e/'>" });
  await checkShow(event, 422, { prefix: "<base href='https://['>" });
});

test("WebPage mainEntity events cannot bypass identity checks via the dated header", async () => {
  await checkShow({ "@type": "WebPage", mainEntity: { ...show, url: "/no/en/e/other" } }, 422);
  await checkShow({ "@type": "WebPage", mainEntity: [{ ...show, url: "/no/en/e/show" }] }, 200);
});

for (const [key, context] of [
  ["https://schema.org/mainEntity"],
  ["http://schema.org/mainEntity"],
  ["schema:mainEntity", "https://schema.org"],
  ["s:mainEntity", { s: "http://schema.org/" }],
  ["subject", { subject: "https://schema.org/mainEntity" }],
  ["topic", { "@vocab": "https://schema.org/", topic: "mainEntity" }],
  ["primary", { primary: { "@id": "s:mainEntity" }, s: "https://schema.org/" }],
]) {
  test(`WebPage resolves ${key} before using the TicketCo header`, async () => {
    const page = { "@context": context, "@type": "WebPage" };
    await checkShow({ ...page, [key]: [{ ...show, url: "https://beta.ticketco.events/no/en/e/show" }] }, 422);
    await checkShow({ ...page, [key]: { ...show, url: "/no/nb/e/show" } }, 200);
  });
}

test("WebPage selects the unique URL match across mainEntity keys without a header", async () => {
  await checkShow({
    "@type": "WebPage",
    mainEntity: { "@type": "Event", name: "Another show", startDate: "2026-12-23" },
    "https://schema.org/mainEntity": { ...show, url: showUrl },
  }, 200, { fallback: "" });
});

test("WebPage selection honors the mainEntity property's scoped URL alias", async () => {
  const page = {
    "@type": "WebPage",
    "@context": { subject: { "@id": "https://schema.org/mainEntity", "@context": {
      link: "https://schema.org/url", ref: "@id", "@base": "/no/en/",
    } } },
    mainEntity: { "@type": "Event", name: "Another show", startDate: "2026-12-23" },
  };
  const event = { "@type": "Event", name: show.name, startDate: show.startDate };
  await checkShow({ ...page, subject: { ...event, link: "e/show" } }, 200);
  await checkShow({ ...page, subject: { ...event, link: [{ ref: "e/show" }] } }, 200);
  await checkShow({ ...page, subject: { ...event, link: "e/other" } }, 422);
  await checkShow({ ...page, subject: { ...event, link: ["e/show", { ref: "e/other" }] } }, 422);
});

test("WebPage mainEntity uses inherited and scoped terms without leaking overrides", async () => {
  const context = { subject: { "@id": "https://schema.org/mainEntity", "@context": { page: "https://schema.org/url" } } };
  const page = { "@type": "WebPage", subject: { ...show, page: "/no/en/e/other" } };
  const override = { subject: "https://example.org/mainEntity" };
  await checkShow({ "@context": context, "@graph": [page] }, 422);
  await checkShow({ "@context": { WebPage: { "@context": context } }, ...page }, 422);
  await checkShow({ "@context": context, "@graph": [{ ...page, "@context": override }, page] }, 422);
  await checkShow({ "@context": [context, override], ...page }, 200, { date: "2026-12-24" });
  await checkShow({ "@context": ["https://schema.org", { schema: "https://example.org/" }],
    "@type": "WebPage", "schema:mainEntity": show }, 200, { date: "2026-12-24" });
});

test("WebPage mainEntity can be grouped under a scoped nest alias", async () => {
  const page = { "@type": "WebPage", "@context": {
    details: { "@id": "@nest", "@context": { subject: "https://schema.org/mainEntity" } },
  } };
  await checkShow({ ...page, details: { subject: { ...show, url: "/no/en/e/other" } } }, 422);
  await checkShow({ ...page, details: { subject: show } }, 200);
});

test("WebPage discovery resolves aliased types, graph edges and event listings", async () => {
  const context = ["https://schema.org", {
    graph: "@graph", page: "schema:WebPage", subject: "schema:mainEntity", gig: "schema:Event",
  }];
  const event = { type: "gig", name: show.name, startDate: show.startDate, url: "/no/en/e/other" };
  const page = { type: "page", subject: event };
  await checkShow({ "@context": context, graph: [page] }, 422);
  await checkShow({ "@context": context, "schema:subEvent": { ...page, subject: { ...event, url: showUrl } } }, 200);
  await checkShow({ "@context": context, ...page, subject: {
    type: "ItemList", "schema:itemListElement": [{ "schema:item": event }],
  } }, 422);
});

test("JSON-LD bases resolve in context order for events and same-node descriptions", async () => {
  await checkShow({ ...show, "@context": { "@base": showUrl } }, 200);
  await checkShow({ ...show, "@context": [{ "@base": "/no/en/e/" }, { "@base": "show" }] }, 200);
  await checkShow({ "@graph": [show, { "@context": { "@base": showUrl }, "@id": "#show", url: "/no/en/e/other" }] }, 422);
  await checkShow({ ...show, "@context": [{ "@base": null }, { "@base": "relative" }] }, 422);
});

test("schema.org id alias is validated and can be overridden", async () => {
  await checkShow({ ...show, "@context": "https://schema.org", url: showUrl, id: "https://beta.ticketco.events/no/en/e/other" }, 422);
  await checkShow({ ...show, "@context": "https://schema.org", url: showUrl, id: showUrl + "#show" }, 200);
  await checkShow({ ...show, "@context": ["https://schema.org", { id: "https://example.org/id" }], url: showUrl, id: "https://beta.ticketco.events/no/en/e/other" }, 200);
});

test("only active HTML base elements determine the event identity", async () => {
  const event = { "@type": "Event", name: show.name, startDate: show.startDate, url: "/no/en/e/show" };
  const foreign = "<base href='https://beta.ticketco.events/'>";
  for (const inert of [
    "<template><base href='/'></template>",
    "<script>const value = \"<base href='/'>\";</script>",
    "<div data-note=\"<base href='/'>\"></div>",
    "<textarea><base href='/'></textarea>",
    "<!-- <base href='/'> -->",
  ]) await checkShow(event, 422, { prefix: inert + foreign });
  await checkShow(event, 200, { prefix: "<template><base href='https://beta.ticketco.events/'></template><base href='/'>" });
});

test("TicketCo ignores inert JSON-LD while live conflicts still override the dated header", async () => {
  const other = { ...show, url: "/no/en/e/other" };
  const script = (data) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  for (const inert of [
    `<template>${script(other)}</template>`,
    `<template>${script(show)}</template>`,
    `<template>${script({ "@type": "WebPage", mainEntity: other })}</template>`,
    `<textarea>${script(other)}</textarea>`,
  ]) {
    setTransport(async () => new Response(`${inert}<title>Header</title><h3><strong>24 Dec 2026</strong></h3>`));
    const response = await POST(request(showUrl));
    assert.equal(response.status, 200, inert);
    assert.equal((await response.json()).dateISO, "2026-12-24", inert);
  }
  await checkShow(other, 422, { prefix: `<template>${script(show)}</template>` });
  await checkShow(show, 200, { prefix: `<template>${script(other)}</template>` });
});

test("included and set wrappers expose structured events before the dated header", async () => {
  for (const wrap of [
    (event) => ({ "@included": [event] }),
    (event) => ({ "@type": "WebPage", mainEntity: { "@set": [event] } }),
    (event) => ({ "@context": { included: "@included", set: "@set" }, included: { set: event } }),
  ]) {
    await checkShow(wrap(show), 200);
    await checkShow(wrap({ ...show, url: "/no/en/e/other" }), 422);
  }
  await checkShow({ "@type": "WebPage", mainEntity: { "@set": { "@type": "ItemList", itemListElement: [{ item: show }] } } }, 422);
});

test("independent ItemList statements take precedence over the dated header", async () => {
  for (const edge of ["@included", "@graph"]) {
    const list = { "@type": "ItemList", itemListElement: [] };
    await checkShow({ ...list, [edge]: [{ ...show, url: "/no/en/e/other" }] }, 422);
    await checkShow({ ...list, [edge]: [show] }, 200);
  }
  await checkShow({
    "@context": { included: "@included" },
    "@type": "ItemList",
    itemListElement: [{ item: { ...show, "@id": "#listing", startDate: "2026-12-26" } }],
    included: show,
  }, 200);
});

test("independent included events are discovered through related nodes", async () => {
  const page = (event) => ({
    "@context": { included: "@included" },
    "@type": "WebPage",
    publisher: { "@type": "Organization", subject: { included: [event] } },
  });
  await checkShow(page({ ...show, url: "/no/en/e/other" }), 422);
  await checkShow(page({ ...show, url: "/no/nb/e/show" }), 200);
  await checkShow({
    ...page(show),
    mainEntity: { "@type": "ItemList", itemListElement: [{ item: { ...show, startDate: "2026-12-26" } }] },
  }, 200);
  await checkShow({ publisher: { subject: show } }, 200, { date: "2026-12-24" });
});

test("same-node event names must agree even when only one description is dated", async () => {
  const undated = { "@type": "Event", "@id": "#show", name: "Summer show" };
  for (const reverse of [false, true]) {
    const graph = (description) => ({ "@graph": reverse ? [show, description] : [description, show] });
    await checkShow(graph(undated), 422);
    await checkShow(graph({ ...undated, name: ` ${show.name} `, startDate: null }), 200);
  }
});

test("same-node descriptions use names and dates inside nested groups", async () => {
  const reference = { "@type": "Event", "@id": "#show", name: "Summer show" };
  const description = {
    "@context": { details: "@nest", title: "https://schema.org/name", start: "https://schema.org/startDate" },
    "@type": "Event", "@id": "#show", startDate: show.startDate,
    details: { title: show.name },
  };
  for (const reverse of [false, true]) {
    const graph = (a, b) => ({ "@graph": reverse ? [b, a] : [a, b] });
    await checkShow(graph(reference, description), 422);
    await checkShow(graph({ ...reference, name: show.name }, {
      ...description, startDate: undefined, details: { title: show.name, start: ` ${show.startDate} ` },
    }), 200);
    await checkShow(graph(show, {
      ...description, startDate: undefined, details: { title: show.name, start: "2026-12-26" },
    }), 422);
    await checkShow(graph(show, {
      ...description, startDate: undefined, details: { title: show.name, start: ` ${show.startDate} ` },
    }), 200);
  }
});

test("typed references combine with same graph event descriptions", async () => {
  const reference = { "@type": "Event", "@id": "#show" };
  for (const graph of [[show, { "@type": "WebPage", mainEntity: reference }], [{ "@type": "WebPage", mainEntity: reference }, show]]) {
    await checkShow({ "@graph": graph }, 200);
    await checkShow({ "@graph": [...graph, { ...show, startDate: "2026-12-26" }] }, 422);
    await checkShow({ "@graph": [...graph, { ...reference, url: "/no/en/e/other" }] }, 422);
  }
});

test("duplicate references resolve in their own named graph before comparison", async () => {
  const reference = { "@type": "Event", "@id": "#show" };
  for (const wrap of [(node) => node, (mainEntity) => ({ "@type": "WebPage", mainEntity })]) {
    const a = { "@id": "#a", "@graph": [wrap(reference)] };
    const b = { "@id": "#b", "@graph": [wrap(reference), { ...show, url: showUrl }] };
    for (const reverse of [false, true]) {
      const graphs = (first, second) => reverse ? [second, first] : [first, second];
      await checkShow(graphs(a, b), 200);
      for (const selected of [a, b]) {
        const conflict = { "@id": selected["@id"], "@graph": [{ "@id": "#show", url: "/no/en/e/other" }] };
        await checkShow([...graphs(a, b), conflict], 422);
      }
      await checkShow(graphs({ ...a, "@graph": [...a["@graph"], { ...show, startDate: "2026-12-26" }] }, b), 422);
    }
  }
});

test("reference URLs are retained when named graphs repeat an event or reference", async () => {
  const reference = { "@type": "Event", "@id": "#show" };
  const named = (id, nodes) => ({ "@id": id, "@graph": nodes });
  const b = named("#b", [reference, show]);
  for (const [url, status] of [["/no/nb/e/show", 200], ["/no/en/e/other", 422]]) {
    const linked = { ...reference, url };
    await checkShow([named("#a", [linked, show]), b], status);
    await checkShow([b, named("#a", [linked, reference])], status);
  }
});

test("repeated partial descriptions follow their resolved copy in either graph order", async () => {
  const partial = { "@type": "MusicEvent", "@id": "#show", name: show.name };
  const a = { "@id": "#a", "@graph": [partial] };
  const b = { "@id": "#b", "@graph": [partial, show] };
  const c = { "@id": "#c", "@graph": [partial, { ...show, startDate: "2026-12-26" }] };
  for (const graphs of [[a, b], [b, a]]) {
    await checkShow(graphs, 200);
    await checkShow([...graphs, c], 422);
  }
});

test("type scoped contexts apply in lexicographic order", async () => {
  const context = ["https://schema.org", { A: { "@context": { page: "https://example.org/link" } }, Z: { "@context": { page: "https://schema.org/url" } } }];
  for (const types of [["Z", "A", "Event"], ["A", "Z", "Event"]]) {
    await checkShow({ ...show, "@context": context, "@type": types, page: "/no/en/e/other" }, 422);
  }
});

test("null contexts restore the document base", async () => {
  await checkShow({ "@context": { "@base": "https://beta.ticketco.events/no/en/e/show" }, "@graph": [{ ...show, "@context": [null, "https://schema.org"] }] }, 200);
});

test("explicit url term overrides do not identify events", async () => {
  await checkShow({ ...show, "@context": ["https://schema.org", { url: "https://example.org/link" }], url: "/no/en/e/other" }, 200);
  await checkShow({ ...show, url: "/no/en/e/other" }, 422);
});

test("compact and full schema vocabularies expose conflicting included event URLs", async () => {
  const schema = "https://schema.org/";
  for (const context of [
    { "@vocab": schema },
    [{ s: schema }, { "@vocab": "s:" }],
    { "@vocab": "s:", s: schema },
  ]) {
    const event = { "@type": "Event", name: show.name, startDate: show.startDate, url: "/no/en/e/other" };
    await checkShow({ "@context": context, "@included": event }, 422, { fallback: "" });
    await checkShow({ "@context": context, "@included": { ...event, url: showUrl } }, 200);
  }
});

test("TicketCo validates every URL in nonempty JSON-LD sets", async () => {
  const translated = "/no/nb/e/show";
  await checkShow({ ...show, url: { "@set": [showUrl] } }, 200);
  await checkShow({ ...show, url: [{ "@set": [translated, { "@id": showUrl }] }] }, 200);
  for (const values of [[], [showUrl, "/no/en/e/other"], [translated, null], [showUrl, { "@set": [] }]]) {
    await checkShow({ ...show, url: { "@set": values } }, 422);
  }
  await checkShow({ ...show, url: { "@id": showUrl, "@set": ["/no/en/e/other"] } }, 422);
});

test("an aliased URL set selects the unique matching event", async () => {
  const event = { "@type": "Event", name: show.name, startDate: show.startDate };
  const other = { ...event, startDate: "2026-12-23", url: "/no/en/e/other" };
  const url = { "@context": { links: "@set", ref: "@id" }, links: { ref: "/no/nb/e/show" } };
  await checkShow([other, { ...event, url }], 200, { fallback: "" });
});

test("TicketCo expands @vocab URL values for both selection and validation", async () => {
  const context = (target, type = "@vocab") => ["https://schema.org", {
    page: { "@id": "schema:url", "@type": type }, show: target, ticket: showUrl,
  }];
  const other = "https://beta.ticketco.events/no/en/e/other";
  await checkShow({ ...show, "@context": context(other), page: "show" }, 422);
  await checkShow({ ...show, "@context": context(showUrl), page: "show" }, 200);
  await checkShow({ ...show, "@context": context(other, "@id"), page: "show" }, 200);
  await checkShow({ ...show, "@context": context(other), page: { "@set": ["ticket", "show"] } }, 422);
  await checkShow({ ...show, "@context": context(undefined), page: "show" }, 422);
  const event = { "@type": "Event", name: show.name, startDate: show.startDate, page: "ticket" };
  await checkShow({ "@context": context(other), "@graph": [event, { ...event, page: "show", startDate: "2026-12-23" }] }, 200);
});

test("ordered lists expose primary events with their scoped context", async () => {
  const page = (url) => ({
    "@context": ["https://schema.org", { mainEntity: { "@context": { ordered: "@list", page: "schema:url" } } }],
    "@type": "WebPage", mainEntity: { ordered: [{ ...show, page: url }] },
  });
  await checkShow(page("/no/en/e/other"), 422);
  await checkShow(page("/no/nb/e/show"), 200);
  await checkShow({ "@type": "WebPage", mainEntity: { "@list": [show] } }, 200);
});

test("ordered lists of ItemList entries stay separate from standalone events", async () => {
  const listing = { "@type": "ItemList", itemListElement: { "@list": [{ "@type": "ListItem", item: show }] } };
  await checkShow(listing, 422);
  await checkShow([listing, { ...show, startDate: "2026-12-26" }], 200, { date: "2026-12-26" });
});

test("primary events on untyped and typed pages take precedence over the dated header", async () => {
  for (const type of [undefined, "WebPage"]) {
    const page = { "@context": "https://schema.org", "@type": type };
    await checkShow({ ...page, mainEntity: { ...show, url: "/no/en/e/other" } }, 422);
    await checkShow({ ...page, mainEntity: { ...show, url: "/no/nb/e/show" } }, 200);
  }
  await checkShow({ "@context": { mainEntity: "https://example.org/mainEntity" }, mainEntity: show }, 200, { date: "2026-12-24" });
});

test("TicketCo uses ID map keys to select and validate events and related descriptions", async () => {
  const page = (mainEntity, container = "@id") => ({
    "@context": ["https://schema.org", { mainEntity: { "@id": "schema:mainEntity", "@container": container } }],
    "@type": "WebPage", mainEntity,
  });
  const event = { "@type": "Event", name: show.name, startDate: show.startDate };
  await checkShow(page({ "/no/en/e/other": event }), 422);
  await checkShow(page({ "/no/nb/e/show": event }), 200);
  await checkShow(page({ "/no/en/e/other": { ...event, startDate: "2026-12-23" }, "#show": [event] }, ["@id", "@set"]), 200);
  await checkShow(page({ "#show": { ...event, url: "/no/en/e/other" } }), 422);
  await checkShow([show, page({ "#show": { url: "/no/en/e/other" } })], 422);
  await checkShow(page({ "@none": event }), 200);
});

test("TicketCo validates every URL inside ordered lists and ID maps", async () => {
  await checkShow({ ...show, url: { "@list": [showUrl, "/no/nb/e/show"] } }, 200);
  await checkShow({ ...show, url: { "@list": [showUrl, "/no/nb/e/other"] } }, 422);
  const context = ["https://schema.org", { url: { "@container": "@id" } }];
  await checkShow({ ...show, "@context": context, url: { [showUrl]: {} } }, 200);
  await checkShow({ ...show, "@context": context, url: { "/no/en/e/other": {} } }, 422);
  await checkShow({ ...show, "@context": context, url: {} }, 422);
});

for (const container of ["@index", "@type"]) {
  test(`${container} maps expose primary events for identity checks`, async () => {
    const key = container === "@type" ? "Event" : "first";
    const page = (url) => ({
      "@context": ["https://schema.org", { mainEntity: { "@container": container } }],
      "@type": "WebPage", mainEntity: { [key]: { ...(container === "@index" ? { "@type": "Event" } : {}), name: show.name, startDate: show.startDate, url } },
    });
    await checkShow(page("/no/en/e/show"), 200);
    await checkShow(page("/no/en/e/other"), 422);
  });
}

test("CreativeWork primary events are checked and selected", async () => {
  for (const type of ["CreativeWork", "Article", "Movie"]) {
    const page = (url) => ({ "@type": type, mainEntity: { ...show, url } });
    await checkShow(page("/no/en/e/other"), 422);
    await checkShow(page("/no/en/e/show"), 200);
    await checkShow([{ mainEntity: { "@type": "Event", name: "Other", startDate: "2026-12-23" } }, page("/no/en/e/show")], 200, { fallback: "" });
  }
});

test("implicit term mappings retain their original vocabulary", async () => {
  const page = (url) => ({
    "@context": [{ "@vocab": "https://schema.org/", url: { "@type": "@id" } }, { "@vocab": "https://example.org/" }],
    "@type": "https://schema.org/Event", name: show.name, startDate: show.startDate, url,
  });
  await checkShow(page("/no/en/e/show"), 200);
  await checkShow(page("/no/en/e/other"), 422);
});

test("TicketCo applies scoped URL aliases from type map keys during selection and validation", async () => {
  const context = ["https://schema.org", {
    mainEntity: { "@container": "@type" },
    related: { "@container": "@type" },
    gig: { "@id": "schema:Event", "@context": { page: "schema:url" } },
  }];
  const event = { name: show.name, startDate: show.startDate };
  const page = (path) => ({ "@context": context, mainEntity: { gig: [{ ...event, page: path }] } });
  await checkShow(page("/no/en/e/other"), 422);
  await checkShow(page("/no/nb/e/show"), 200);
  await checkShow([page("/no/nb/e/show"), { ...event, "@type": "Event", startDate: "2026-12-23" }], 200, { fallback: "" });
  await checkShow({ "@context": context, "@graph": [show, { related: { gig: { "@id": "#show", page: "/no/en/e/other" } } }] }, 422);
});

test("TicketCo treats JSON literals as data in discovery and same-node validation", async () => {
  const context = ["https://schema.org", { payload: { "@type": "@json" } }];
  const conflicting = { "@id": "#show", url: "/no/en/e/other" };
  await checkShow({ ...show, "@context": context, payload: conflicting }, 200);
  await checkShow({ ...show, "@context": context, payload: [conflicting, { "@graph": [conflicting] }] }, 200);
  await checkShow({ ...show, "@context": context, payload: { "@value": conflicting }, subject: conflicting }, 422);
  await checkShow({ ...show, "@context": context, subject: { "@value": conflicting, "@type": "@json" } }, 200);
  await checkShow({
    "@context": [context[0], { mainEntity: { "@type": "@json" } }],
    mainEntity: { ...show, ...conflicting },
  }, 200, { date: "2026-12-24" });
});

test("TicketCo checks graph-map descriptions only within the selected event's graph", async () => {
  const otherUrl = "/no/en/e/other";
  const description = { "@id": "#show", url: otherUrl };
  const page = (container, mainEntity) => ({
    "@context": ["https://schema.org", { mainEntity: { "@container": container }, none: "@none" }],
    mainEntity,
  });
  for (const container of [["@graph", "@id"], ["@id", "@graph", "@set"], ["@graph", "@index"]]) {
    await checkShow(page(container, { "#a": [show], "#b": description }), 200);
    await checkShow(page(container, { "#a": { "@graph": [show, description] } }), 422);
    await checkShow(page(container, { "#a": { ...show, url: otherUrl } }), 422);
    await checkShow(page(container, { none: show, "#b": description }), 200);
  }
  await checkShow([
    page(["@graph", "@id"], { "#a": { "@graph": [show] } }),
    { "@id": showUrl + "#a", "@graph": [description] },
  ], 422);
  await checkShow(page(["@graph", "@id"], { "#a": [show, description] }), 422);
  await checkShow(page("@graph", [show, description]), 200);
});
