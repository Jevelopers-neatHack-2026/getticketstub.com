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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketpia-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseTicketPiaUrl } = await import("../src/customer/studio/research/ticketpia.ts");
const { readManualFallback } = await import("../src/customer/studio/research/access.ts");
const { normalizeIntakeUrlKey } = await import("../src/customer/start/intake-url-parse.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketpia/${name}`, import.meta.url), "utf8");
const request = (url) =>
  new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });

const oldFetch = globalThis.fetch;
let pageCalls;

beforeEach(() => {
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

test("recognizes Ticket Pia eventBundleCd with and without /en/ and refuses home, search, and lookalikes", () => {
  const en = parseTicketPiaUrl("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557&utm=1");
  const jp = parseTicketPiaUrl("https://t.pia.jp/pia/event/event.do?eventBundleCd=b2451557");
  assert.equal(en?.kind, "event");
  assert.equal(jp?.kind, "event");
  assert.equal(en.canonicalId, "ticketpia:bundle:b2451557");
  assert.equal(en.canonicalUrl, "https://t.pia.jp/pia/event/event.do?eventBundleCd=b2451557");
  assert.equal(normalizeIntakeUrlKey(new URL("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557")), normalizeIntakeUrlKey(new URL("https://t.pia.jp/pia/event/event.do?eventBundleCd=b2451557")));

  for (const path of ["/en/", "/", "/en/pia/search_dtl_input.do", "/pia/event/event.do"]) {
    assert.equal(parseTicketPiaUrl(`https://t.pia.jp${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://t.pia.jp.evil.example/pia/event/event.do?eventBundleCd=b2451557",
    "https://sell.pia.jp/inbound/event?eventBundleCd=b2451557",
  ]) {
    assert.equal(parseTicketPiaUrl(url), undefined, url);
  }
});

test("sanitized live Ticket Pia bundle capture extracts dates and venue with source Ticket Pia", async () => {
  setTransport(async () => new Response(fixture("bundle-b2451557.html")));
  const res = await POST(request("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "「おかあさんといっしょ」ファンターネ！がやってきた");
  assert.equal(event.dateISO, "2027-01-24");
  assert.equal(event.venue, "Ｊ：ＣＯＭホール八王子");
  assert.equal(event.city, undefined);
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-24", "2027-01-30"]);
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Ticket Pia" && f.provenance === "live"));
});

test("Ticket Pia home is refused without fetching, saved home HTML never yields a stub, and 404/403 + title-only fallback work cleanly", async () => {
  let res = await POST(request("https://t.pia.jp/en/"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("home.html")));
  res = await POST(request("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b0000000"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");

  setTransport(async () => new Response("Not Found", { status: 404 }));
  res = await POST(request("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b0000000"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");

  setTransport(async () => new Response("<title>Access Denied</title>", { status: 403 }));
  res = await POST(request("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557"));
  assert.equal(res.status, 422);
  const cfBody = await res.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "ticketpia");

  setTransport(async () => new Response(fixture("title-only.synthetic.html")));
  res = await POST(request("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557&utm_source=private"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "ticketpia");
  assert.equal(body.fallback.url, "https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557");
  assert.equal(readManualFallback(body.fallback)?.url, "https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557");
  assert.equal(body.fallback.title, "「おかあさんといっしょ」ファンターネ！がやってきた");
});

test("extracts all performances when tagList contains nested <li> elements and sorts unsorted date ranges", async () => {
  setTransport(async () => new Response(fixture("bundle-tags-unsorted.synthetic.html")));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "東京シンフォニー2027");
  assert.equal(event.venue, "宇都宮市文化会館 大ホール");
  assert.equal(event.city, undefined);
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-24", "2027-01-30"]);
  const rangeFact = event.facts.find((f) => f.id === "date_range");
  assert.equal(rangeFact?.value, "2027-01-24 – 2027-01-30");
  assert.equal(rangeFact?.label, "24 Jan 2027 – 30 Jan 2027");
});

const syntheticCard = (date, venue, nested = "") => `
  <li itemscope itemtype="http://schema.org/Event">
    <time itemprop="startDate" datetime="${date}"></time>
    <span class="ticketSalesCard-2024__place">${venue}</span>${nested}
  </li>`;
const inactiveCard = syntheticCard("2025-02-01", "Inactive Venue");
const nestedTags = '<ul><li>First tag<ul><li>Nested tag</li></ul></li><li>Second tag</li></ul>';
const activeCards = syntheticCard("2027-01-30", "Active Venue", nestedTags)
  + syntheticCard("2027-01-24", "Other Venue", nestedTags);

test("ignores template and script cards while retaining adjacent active cards with nested lists", async () => {
  const html = `<title>Active show</title><template><template>${inactiveCard}</template></template>
    <script>const example = '${inactiveCard}';</script><ul>${activeCards}</ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2027-01-30");
  assert.equal(event.venue, "Active Venue");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-24", "2027-01-30"]);
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2027-01-24 – 2027-01-30");
  assert.doesNotMatch(JSON.stringify(event.facts), /Inactive Venue|2025-02-01/);
});

test("inactive-only markup retains the manual details outcome", async () => {
  const html = `<title>Manual show</title><template>${inactiveCard}</template><script>const example = '${inactiveCard}';</script>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "ticketpia");
  assert.equal(body.fallback.title, "Manual show");
  assert.ok(readManualFallback(body.fallback));
  assert.doesNotMatch(JSON.stringify(body), /Inactive Venue|2025-02-01/);
});

test("keeps active performances after a self-closing SVG title", async () => {
  const html = `<title>Active show</title><svg><title/></svg><ul>${activeCards}</ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.venue, "Active Venue");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-24", "2027-01-30"]);
});

test("ignores cards in double-escaped script text", async () => {
  const html = `<title>Manual show</title><script><!-- <script></script> ${inactiveCard} --></script>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.ok(readManualFallback(body.fallback));
  assert.doesNotMatch(JSON.stringify(body), /Inactive Venue|2025-02-01/);
});

test("encoded card in an attribute retains manual fallback", async () => {
  const encoded = inactiveCard.replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&#39;");
  setTransport(async () => new Response(`<title>Manual show</title><div data-example="${encoded}"></div>`));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.title, "Manual show");
});

test("quoted greater-than in a card attribute preserves both performances", async () => {
  const cards = activeCards.replace('<li itemscope', '<li aria-label="A &gt; B" itemscope');
  setTransport(async () => new Response(`<title>Active show</title><ul>${cards}</ul>`));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2027-01-30");
  assert.equal(event.venue, "Active Venue");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-24", "2027-01-30"]);
});

test("uses the complete decoded microdata name without a page title", async () => {
  const card = syntheticCard("2027-01-30", "Active Venue", '<meta itemprop="name" content="New Year&#39;s Concert">');
  setTransport(async () => new Response(`<ul>${card}</ul>`));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).title, "New Year's Concert");
});

test("uses the first valid startDate after missing and invalid datetime attributes", async () => {
  const html = `<ul><li itemscope itemtype="https://schema.org/Event">
    <meta itemprop="name" content="Active show">
    <time itemprop="startDate">2027-01-30</time>
    <time itemprop="startDate" datetime="invalid"></time>
    <time itemprop="startDate" datetime="2027-01-30"></time>
    <time itemprop="startDate" datetime="2027-02-01"></time>
  </li></ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Active show");
  assert.equal(event.dateISO, "2027-01-30");
});

test("reads venue text and its fact from a strong inside the location", async () => {
  const html = `<title>Active show</title><ul><li itemscope itemtype="https://schema.org/Event">
    <time itemprop="startDate" datetime="2027-01-30"></time>
    <div itemprop="location" itemscope>
      <template><span itemprop="name">Inactive Venue</span></template>
      <span><strong itemprop="name">Active Venue</strong></span>
    </div>
  </li></ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.venue, "Active Venue");
  assert.equal(event.facts.find((f) => f.id === "venue")?.value, "Active Venue");
});

test("offers manual entry without a title when only a template names the show", async () => {
  const card = syntheticCard("2025-02-01", "Inactive Venue", '<meta itemprop="name" content="Inactive show">');
  for (const metadata of ["", '<title>Inactive title</title><meta property="og:title" content="Inactive preview">']) {
    setTransport(async () => new Response(`<template>${metadata}${card}</template>`));
    const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.error.code, "access_restricted");
    assert.equal(body.fallback.provider, "ticketpia");
    assert.equal(body.fallback.title, "");
    assert.ok(readManualFallback(body.fallback));
    assert.doesNotMatch(JSON.stringify(body), /Inactive|2025-02-01/);
  }
});

test("uses the active Open Graph title after inactive metadata", async () => {
  const html = `<template><meta property="og:title" content="Inactive show"></template>
    <title>Page title</title><meta property="og:title" content="New Year's Concert">
    <ul>${activeCards}</ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).title, "New Year's Concert");
});

test("accepts case variants of microdata properties across a bundle", async () => {
  const html = `<ul><li itemscope itemtype="https://schema.org/Event">
    <meta itemprop="NAME" content="Case Show">
    <time itemprop="startdate" datetime="2027-01-30"></time>
    <div itemprop="LOCATION"><span itemprop="Name">Central Hall</span></div>
  </li><li itemscope itemtype="https://schema.org/Event">
    <time itemprop="startDate" datetime="2027-01-24"></time>
  </li></ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Case Show");
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.facts.find((f) => f.id === "venue")?.value, "Central Hall");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-24", "2027-01-30"]);
});

test("finds a named venue after locations with no active name", async () => {
  const html = `<title>Hybrid show</title><ul><li itemscope itemtype="https://schema.org/Event">
    <time itemprop="startDate" datetime="2027-01-30"></time>
    <a itemprop="location" href="https://example.com">Stream</a>
    <div itemprop="location"><span itemprop="name"> </span><template><span itemprop="name">Inactive Hall</span></template></div>
    <div itemprop="location"><span itemprop="name">Central Hall</span></div>
  </li></ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.facts.find((f) => f.id === "venue")?.value, "Central Hall");
});

test("reads venue and city facts from lowercase card classes without location microdata", async () => {
  const html = `<title>Case Show</title><ul><li itemscope itemtype="https://schema.org/Event">
    <time itemprop="startDate" datetime="2027-01-30"></time>
    <span class="ticketsalescard-2024__place">Central Hall</span>
    <span class="ticketsalescard-2024__region">Tokyo</span>
  </li></ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.city, "Tokyo");
  assert.equal(event.facts.find((f) => f.id === "venue")?.value, "Central Hall");
  assert.equal(event.facts.find((f) => f.id === "city")?.value, "Tokyo");
});

const postalLocation = (venue, locality = "") => `
  <div itemprop="location" itemscope itemtype="https://schema.org/Place">
    <span itemprop="name">${venue}</span>
    <div itemprop="address" itemscope itemtype="https://schema.org/PostalAddress">
      ${locality}<meta itemprop="addressCountry" content="JP">
    </div>
  </div>`;
const postalPerformance = (date, markup) => `
  <li itemscope itemtype="https://schema.org/Event">
    <time itemprop="startDate" datetime="${date}"></time>
    ${markup}
  </li>`;

async function researchPostalBundle(...performances) {
  const html = `<title>冬のコンサート | チケットぴあ</title><ul>${performances.join("")}</ul>`;
  setTransport(async () => new Response(html));
  const res = await POST(request("https://t.pia.jp/pia/event/event.do?eventBundleCd=b9999999"));
  assert.equal(res.status, 200);
  return res.json();
}

test("uses the selected named venue's PostalAddress locality before the region label", async () => {
  const event = await researchPostalBundle(postalPerformance("2027-01-29T16:30:00Z", `
    ${postalLocation(" ", '<meta itemprop="addressLocality" content="Lyon">')}
    ${postalLocation("Central Hall", '<span itemprop="addressLocality"> 八王子市 </span>')}
    <span class="ticketSalesCard-2024__region">東京都</span>`));
  assert.equal(event.title, "冬のコンサート");
  assert.equal(event.dateISO, "2027-01-30");
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.city, "八王子市");
  const cityFact = event.facts.find((fact) => fact.id === "city");
  assert.equal(cityFact?.value, "八王子市");
  assert.equal(cityFact?.source, "Ticket Pia");
});

test("reads a meta locality when the structured venue matches the card's venue label", async () => {
  const event = await researchPostalBundle(postalPerformance("2027-01-30", `
    <span class="ticketSalesCard-2024__place">Central Hall</span>
    ${postalLocation("Ticket Pia Office", '<meta itemprop="addressLocality" content="東京">')}
    ${postalLocation("Central Hall", '<meta itemprop="addressLocality" content="八王子市">')}`));
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.city, "八王子市");
  assert.equal(event.facts.find((fact) => fact.id === "city")?.value, "八王子市");
});

test("treats each itemprop token as a property when deciding whether a venue name is unique", async () => {
  const event = await researchPostalBundle(postalPerformance("2027-01-30", `
    <span class="ticketSalesCard-2024__place">Central Hall</span>
    ${postalLocation("Central Hall", '<meta itemprop="addressLocality" content="立川市">')}
    <div itemprop="location" itemscope itemtype="https://schema.org/Place">
      <span itemprop="name alternateName">Central Hall</span>
      <div itemprop="address" itemscope itemtype="https://schema.org/PostalAddress">
        <data itemprop="addressLocality" value="八王子市">Map</data>
      </div>
    </div>
    <span class="ticketSalesCard-2024__region">東京都</span>`));
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.city, "東京都");
  assert.equal(event.facts.find((fact) => fact.id === "city")?.value, "東京都");
});

test("uses a data element's value attribute for a selected venue locality", async () => {
  const event = await researchPostalBundle(postalPerformance("2027-01-30", `
    <span class="ticketSalesCard-2024__place">Central Hall</span>
    ${postalLocation("Central Hall", '<data itemprop="addressLocality" value="八王子市">Map</data>')}
    <span class="ticketSalesCard-2024__region">東京都</span>`));
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.city, "八王子市");
  assert.equal(event.facts.find((fact) => fact.id === "city")?.value, "八王子市");
});

test("withholds a single city when dated venues have conflicting address localities", async () => {
  const region = '<span class="ticketSalesCard-2024__region">東京都</span>';
  const event = await researchPostalBundle(
    postalPerformance("2027-01-30", postalLocation("Central Hall", '<meta itemprop="addressLocality" content="八王子市">') + region),
    postalPerformance("2027-01-24", postalLocation("River Hall", '<span itemprop="addressLocality">立川市</span>') + region),
  );
  assert.equal(event.title, "冬のコンサート");
  assert.equal(event.dateISO, "2027-01-30");
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.city, undefined);
  assert.equal(event.facts.find((fact) => fact.id === "city"), undefined);
  const dateFact = event.facts.find((fact) => fact.id === "date");
  assert.deepEqual(dateFact?.alternatives, ["2027-01-24", "2027-01-30"]);
  assert.deepEqual(dateFact?.performances, [
    { dateISO: "2027-01-30", venue: "Central Hall" },
    { dateISO: "2027-01-24", venue: "River Hall" },
  ]);
  assert.deepEqual(event.facts.find((fact) => fact.id === "venue")?.alternatives, ["Central Hall", "River Hall"]);
});

test("leaves city empty when the card venue has no locality or region", async () => {
  const event = await researchPostalBundle(postalPerformance("2027-01-30", `
    <span class="ticketSalesCard-2024__place">Central Hall</span>
    ${postalLocation("Ticket Pia Office", '<meta itemprop="addressLocality" content="東京">')}
    ${postalLocation("Central Hall")}`));
  assert.equal(event.venue, "Central Hall");
  assert.equal(event.city, undefined);
  assert.equal(event.facts.find((fact) => fact.id === "city"), undefined);
});
