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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-weezevent-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseWeezeventUrl, weezeventEvent } = await import("../src/customer/studio/research/weezevent.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { getStorage } = await import("../src/server/index.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/weezevent/${name}`, import.meta.url), "utf8");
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
  setTransport(async (url) => {
    pageCalls.push(url.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes my.weezevent.com minisites and refuses corporate/marketing/static/lookalikes", () => {
  const ev = parseWeezeventUrl("https://my.weezevent.com/REIMS2026?utm_source=fb");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.canonicalUrl, "https://my.weezevent.com/reims2026");

  for (const nonEvent of [
    "https://weezevent.com/fr/",
    "https://www.weezevent.com/",
    "https://my.weezevent.com/",
    "https://my.weezevent.com/_static/base.css",
    "https://billetterie.weezevent.com/login",
  ]) {
    assert.equal(parseWeezeventUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseWeezeventUrl("https://weezevent.evil.example/reims2026"), undefined);
});

test("deduplicates case-variant my.weezevent.com minisite URLs in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://my.weezevent.com/REIMS2026",
    "https://my.weezevent.com/reims2026?ref=ig",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps live 2026-12-24 REIMS2026 capture decoding HTML entities, local city Reims, and France date", async () => {
  setTransport(async () => new Response(fixture("reims2026.capture.html"), { status: 200 }));
  const res = await POST(request("https://my.weezevent.com/REIMS2026"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "BROC' LAND GEEK - REIMS 2026");
  assert.equal(event.venue, "HALLE DU BOULINGRIN");
  assert.equal(event.city, "Reims");
  assert.equal(event.dateISO, "2026-09-27");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Weezevent");
});

test("refuses corporate weezevent.com URLs pre-fetch and never builds a stub from Organization HTML", async () => {
  const pre = await POST(request("https://weezevent.com/"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("corporate-home.capture-shape.html"), { status: 200 }));
  const corp = await POST(request("https://my.weezevent.com/org-home-only"));
  assert.equal(corp.status, 422);
});

test("preserves Paris local calendar date for 00:00-02:00 CEST (+00:00 prior UTC day) events", async () => {
  setTransport(async () => new Response(fixture("late-night-cest.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://my.weezevent.com/nuit-paris-2026"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Nuit Électronique Paris 2026");
  assert.equal(event.venue, "La Machine du Moulin Rouge");
  assert.equal(event.city, "Paris");
  // 2026-07-17T23:00:00+00:00 is 2026-07-18 01:00 CEST in Europe/Paris.
  assert.equal(event.dateISO, "2026-07-18");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Weezevent");
});

test("late-night Paris UTC midnight-crossing fixture preserves Europe/Paris local date (#193)", async () => {
  setTransport(async () => new Response(fixture("late-night-paris.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://my.weezevent.com/nuit-electronique-paris"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Nuit Électronique - Paris 2026");
  // 2026-07-11T22:30:00+00:00 is 2026-07-12 00:30 CEST in Europe/Paris.
  assert.equal(event.dateISO, "2026-07-12");
  assert.equal(event.venue, "La Machine du Moulin Rouge");
  assert.equal(event.city, "Paris");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Weezevent");
});

test("returns 404 not_found for unknown Weezevent minisite slugs", async () => {
  setTransport(async () => new Response("Not Found", { status: 404 }));
  const res = await POST(request("https://my.weezevent.com/unknown-slug-404"));
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error.code, "not_found");
});

test("Weezevent 404 yields not_found and 403 challenge attributes fallback provider to weezevent", async () => {
  setTransport(async () => new Response("Not Found", { status: 404 }));
  const r404 = await POST(request("https://my.weezevent.com/missing-event"));
  assert.equal(r404.status, 404);
  assert.equal((await r404.json()).error.code, "not_found");

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const cfRes = await POST(request("https://my.weezevent.com/REIMS2026"));
  assert.equal(cfRes.status, 422);
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "weezevent");
  assert.equal(pageCalls.length, 1);
});

// These minisites are synthetic and call the adapter directly, without fetching pages.
test("structured Canadian localities take precedence over a misleading postal city", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-canada");
  assert.equal(link?.kind, "event");
  for (const [city, date] of [["Toronto", "2026-07-18"], ["Vancouver", "2026-07-17"]]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic event", startDate: "2026-07-18T06:00:00Z",
      description: "Unrelated postal reference: 51100 REIMS",
      location: { "@type": "Place", name: "Synthetic Hall", address: {
        "@type": "PostalAddress", addressLocality: city, addressCountry: "CA",
      } },
    })}</script>`;
    const result = weezeventEvent(html, link);
    assert.equal(result?.kind, "ok");
    const event = result.event;
    assert.equal(event.city, city);
    assert.equal(event.dateISO, date);
    const cityFacts = event.facts.filter((fact) => fact.id === "city");
    assert.equal(cityFacts.length, 1);
    assert.equal(cityFacts[0].value, city);
    assert.equal(cityFacts[0].source, "Weezevent");
    assert.equal(cityFacts[0].sourceUrl, link.url);
    const dateFact = event.facts.find((fact) => fact.id === "date");
    assert.equal(dateFact?.confidence, 0.9);
    assert.equal(dateFact?.kept, true);
    assert.equal(dateFact?.alternatives, undefined);
  }
});

for (const [addressLocality, addressRegion] of [
  [undefined, undefined],
  ["Reims", undefined],
  ["REIMS", "Grand Est"],
]) {
  test(`51100 REIMS supplies venue time with ${addressLocality ?? "no locality"} and ${addressRegion ?? "no region"}`, () => {
    const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-postal");
    assert.equal(link?.kind, "event");
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic event", startDate: "2026-07-17T23:00:00Z",
      description: "Halle du Boulingrin, 51100 REIMS",
      location: { "@type": "Place", name: "Synthetic Hall", address: { "@type": "PostalAddress", addressLocality, addressRegion } },
    })}</script>`;
    const result = weezeventEvent(html, link);
    assert.equal(result?.kind, "ok");
    const city = addressLocality ?? "Reims";
    assert.equal(result.event.city, city);
    assert.equal(result.event.dateISO, "2026-07-18");
    assert.equal(result.event.facts.find((fact) => fact.id === "date")?.kept, true);
    assert.equal(result.event.facts.find((fact) => fact.id === "doors")?.value, "01:00");
    const cityFacts = result.event.facts.filter((fact) => fact.id === "city");
    assert.equal(cityFacts.length, 1);
    assert.equal(cityFacts[0].value, city);
    assert.equal(cityFacts[0].source, "Weezevent");
    assert.equal(cityFacts[0].sourceUrl, link.url);
    assert.equal(cityFacts[0].provenance, "live");
  });
}

for (const [description, addressRegion, addressLocality] of [
  ["35203 Birmingham", undefined],
  ["35203 Birmingham", "AL"],
  ["35203 Reims", undefined],
  ["51100 Birmingham", undefined],
  ["51100 Reims", "AL"],
  ["51100 Reims", undefined, "Birmingham"],
  ["51100 Birmingham", undefined, "Reims"],
  ["35203 Reims", undefined, "Reims"],
  ["51100 Reims", "Guadeloupe", "Reims"],
  ["51100 Reims", "Île-de-France", "Reims"],
  ["No postal address", undefined, "Reims"],
]) {
  test(`Weezevent requires consistent postal evidence for ${description} (${addressLocality ?? "no city"}, ${addressRegion ?? "no region"})`, () => {
    const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-region");
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic event", startDate: "2026-07-18T23:30:00Z",
      description,
      location: { "@type": "Place", address: { "@type": "PostalAddress", addressRegion, addressLocality } },
    })}</script>`;
    const result = weezeventEvent(html, link);
    assert.equal(result?.kind, "ok");
    if (addressLocality) assert.equal(result.event.city, addressLocality);
    assert.equal(result.event.dateISO, "2026-07-18");
    const date = result.event.facts.find((fact) => fact.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.ok(date.alternatives.includes("2026-07-19"));
    assert.equal(result.event.facts.find((fact) => fact.id === "doors"), undefined);
  });
}

test("unknown location requires confirmation for UTC but preserves an explicit offset date", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-unknown");
  assert.equal(link?.kind, "event");
  const parse = (startDate) => weezeventEvent(`<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Synthetic event", startDate, description: "Location to be announced",
  })}</script>`, link);
  for (const [startDate, confidence, kept, alternatives] of [
    ["2026-07-18T06:00:00Z", 0.5, undefined, ["2026-07-17", "2026-07-18", "2026-07-19"]],
    ["2026-07-18T00:30:00+02:00", 0.9, true, undefined],
  ]) {
    const result = parse(startDate);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.city, undefined);
    assert.equal(result.event.facts.some((fact) => fact.id === "city"), false);
    assert.equal(result.event.dateISO, "2026-07-18");
    const dateFact = result.event.facts.find((fact) => fact.id === "date");
    assert.equal(dateFact?.value, "2026-07-18");
    assert.equal(dateFact?.confidence, confidence);
    assert.equal(dateFact?.kept, kept);
    assert.deepEqual(dateFact?.alternatives, alternatives);
    assert.equal(dateFact?.source, "Weezevent");
    assert.equal(dateFact?.sourceUrl, link.url);
  }
});

test("Weezevent accepts both country representations and respects overseas regions", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/nuit-electronique-paris");
  const html = fixture("late-night-paris.synthetic.html");
  for (const addressCountry of [{ "@type": "Country", name: "FR" }, "FR"]) {
    const page = html.replace('"FR"', JSON.stringify(addressCountry));
    assert.equal(weezeventEvent(page, link).event.dateISO, "2026-07-12");
    const overseas = page.replace('"addressLocality":"Paris"', '"addressRegion":"French Polynesia"');
    const event = weezeventEvent(overseas, link).event;
    assert.equal(event.facts.find((f) => f.id === "date").confidence, 0.5);
  }
});

test("Weezevent keeps mainland French festival dates with or without the matching region", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-festival");
  const festival = (addressLocality, addressRegion) => {
    const node = {
      "@type": "Festival", name: "Summer Festival",
      startDate: "2026-07-17T23:00:00Z", endDate: "2026-07-19T23:00:00Z",
      location: { "@type": "Place", name: "Festival Hall", address: {
        addressLocality, addressRegion, addressCountry: "FR",
      } },
    };
    const result = weezeventEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
    assert.equal(result?.kind, "ok");
    return result.event;
  };

  for (const [city, regions] of [
    ["Reims", [undefined, "Grand Est", "FR-GES", "Marne", "51"]],
    ["Lyon", ["Auvergne-Rhône-Alpes", "FR-ARA", "Rhône", "Métropole de Lyon", "69", "FR-69M"]],
    ["Marseille", ["Provence-Alpes-Côte d’Azur", "Provence-Alpes-Côte d'Azur", "FR-PAC", "PACA", "Bouches-du-Rhône", "13"]],
    ["Paris", ["Île-de-France", "FR-IDF"]],
  ]) {
    for (const region of regions) {
      const { dateISO, facts } = festival(city, region);
      assert.equal(dateISO, "2026-07-18", region);
      assert.equal(facts.find((f) => f.id === "date")?.kept, true, region);
      assert.equal(facts.find((f) => f.id === "date_range")?.value, "2026-07-18 – 2026-07-20", region);
    }
  }
  for (const [city, region] of [["Reims", "Guadeloupe"], ["Reims", "Unknown"], ["Cayenne", "Grand Est"]]) {
    const { facts } = festival(city, region);
    assert.equal(facts.find((f) => f.id === "date")?.confidence, 0.5, region);
    assert.equal(facts.find((f) => f.id === "date_range"), undefined, region);
  }
});


test("structured Reims postal evidence resolves the venue and rejects conflicts", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/structured-postal");
  for (const [addressLocality, postalCode, description, resolved] of [
    ["Reims", "51100", "A concert", true],
    ["Reims", "51100", "51100 REIMS", true],
    ["Reims", "35203", "51100 REIMS", false],
    ["Reims", "51100", "35203 REIMS", false],
    ["Reims", "51100", "51100 Birmingham", false],
    ["Birmingham", "51100", "A concert", false],
  ]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic event", startDate: "2026-07-17T23:00:00Z", description,
      location: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality, postalCode } },
    })}</script>`;
    const result = weezeventEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, resolved ? "2026-07-18" : "2026-07-17");
    assert.equal(result.event.facts.find((fact) => fact.id === "date")?.confidence, resolved ? 0.9 : 0.5);
    const doors = result.event.facts.find((fact) => fact.id === "doors");
    if (resolved) assert.equal(doors?.value, "01:00");
    else assert.equal(doors, undefined);
  }
});

test("resolves canonical identity against the final redirect URL", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (url.pathname === "/REIMS2026") {
      return new Response(null, { status: 302, headers: { location: "/REIMS2026/" } });
    }
    return new Response(`<link rel="canonical" href="REIMS2026">${fixture("reims2026.capture.html")}`, { status: 200 });
  });
  const res = await POST(request("https://my.weezevent.com/REIMS2026"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.deepEqual(pageCalls, ["https://my.weezevent.com/REIMS2026", "https://my.weezevent.com/REIMS2026/"]);
});

test("rejects oversized Weezevent pages with a manual fallback", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(`${fixture("reims2026.capture.html")}${" ".repeat(2_000_000)}<link rel="canonical" href="/other">`, {
      status: 200, headers: { "content-type": "text/html" },
    });
  });
  const url = "https://my.weezevent.com/REIMS2026";
  const res = await POST(request(url));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "too_large");
  assert.equal(body.fallback?.kind, "manual_event");
  assert.equal(body.fallback?.provider, "weezevent");
  assert.equal(body.fallback?.url, url);
  assert.equal(pageCalls.length, 1);
});

test("an oversized Weezevent HTTP 200 challenge is reported and recorded as access restricted", async () => {
  const fixtures = JSON.parse(readFileSync(new URL("../fixtures/research/access-challenges.json", import.meta.url), "utf8"));
  const challenge = fixtures.cases.find((item) => item.name === "challenge served as 200");
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(challenge.body + " ".repeat(INTAKE_LIMITS.pageBytes), {
      status: challenge.status, headers: challenge.headers,
    });
  });
  const url = "https://my.weezevent.com/REIMS2026";
  const req = request(url);
  const requestId = "weezevent-oversized-challenge";
  req.headers.set("x-request-id", requestId);
  const res = await POST(req);
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.kind, "manual_event");
  assert.equal(body.fallback.provider, "weezevent");
  assert.deepEqual(pageCalls, [url]);
  const events = await getStorage().listEvents({ limit: 20 });
  const refusals = events.filter((event) => event.requestId === requestId && event.type === "intake_rejected");
  assert.deepEqual(refusals.map((event) => event.fields.code), ["access_restricted"]);
});

test("preserves Weezevent error statuses for oversized bodies", async () => {
  for (const [status, responseStatus, code] of [[404, 404, "not_found"], [403, 422, "access_restricted"], [429, 422, "access_restricted"]]) {
    setTransport(async () => new Response("x".repeat(2_000_001), { status }));
    const res = await POST(request("https://my.weezevent.com/REIMS2026"));
    assert.equal(res.status, responseStatus, `HTTP ${status}`);
    assert.equal((await res.json()).error.code, code, `HTTP ${status}`);
  }
});

for (const [country, city, startDate] of [
  ["Canada", "London", "2026-07-18T23:30:00Z"],
  ["Australia", "Perth", "2026-07-18T15:00:00Z"],
]) {
  test(`Country object for ${country} leaves the UTC date unconfirmed in ${city}`, () => {
    const link = parseWeezeventUrl("https://my.weezevent.com/synthetic");
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic event", startDate,
      location: { "@type": "Place", name: "Synthetic Hall", address: {
        "@type": "PostalAddress", addressLocality: city, addressCountry: { "@type": "Country", name: country },
      } },
    })}</script>`;
    const result = weezeventEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.facts.find((fact) => fact.id === "country")?.value, country);
    assert.equal(result.event.dateISO, "2026-07-18");
    const date = result.event.facts.find((fact) => fact.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
  });
}

for (const [addressCountry, expected] of [
  [{ "@type": "Country", name: "Germany" }, "2026-07-19"],
  [undefined, "2026-07-19"],
  ["US", "2026-07-18"],
]) {
  test(`Berlin with region DE and country ${addressCountry?.name ?? addressCountry ?? "missing"} uses the local date`, () => {
    const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-berlin");
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic event", startDate: "2026-07-18T23:30:00Z",
      location: { "@type": "Place", name: "Synthetic Hall", address: {
        "@type": "PostalAddress", addressLocality: "Berlin", addressRegion: "DE",
        addressCountry,
      } },
    })}</script>`;
    const result = weezeventEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, expected);
    assert.equal(result.event.facts.find((fact) => fact.id === "date")?.kept, true);
  });
}

test("Newcastle uses a valid explicit zone and stays uncertain with an invalid zone", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/synthetic");
  for (const timeZone of ["Australia/Sydney", "invalid/zone"]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic event",
      startDate: "2026-07-18T15:00:00Z", timeZone,
      location: { "@type": "Place", name: "Synthetic Hall", address: {
        "@type": "PostalAddress", addressLocality: "Newcastle", addressCountry: "AU",
      } },
    })}</script>`;
    const result = weezeventEvent(html, link);
    assert.equal(result?.kind, "ok");
    const date = result.event.facts.find((fact) => fact.id === "date");
    if (timeZone === "Australia/Sydney") {
      assert.equal(result.event.dateISO, "2026-07-19");
      assert.equal(date.kept, true);
    } else {
      assert.equal(result.event.dateISO, "2026-07-18");
      assert.equal(date.confidence, 0.5);
      assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    }
  }
});

test("Hamburg with DE and no country leaves the date unconfirmed", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-hamburg");
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Synthetic event", startDate: "2026-07-18T23:30:00Z",
    location: { "@type": "Place", name: "Synthetic Hall", address: {
      "@type": "PostalAddress", addressLocality: "Hamburg", addressRegion: "DE",
    } },
  })}</script>`;
  const result = weezeventEvent(html, link);
  assert.equal(result?.kind, "ok");
  const date = result.event.facts.find((fact) => fact.id === "date");
  assert.equal(date.confidence, 0.5);
  assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
});

test("Weezevent checks page identity before using a verified postal venue", () => {
  const link = parseWeezeventUrl("https://my.weezevent.com/synthetic-postal");
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "Festival", name: "Synthetic Festival",
    startDate: "2026-07-17T23:00:00Z", endDate: "2026-07-19T23:00:00Z",
    location: { "@type": "Place", address: { addressLocality: "Reims", postalCode: "51100" } },
  })}</script>`;
  const matching = weezeventEvent(`<link rel="canonical" href="/synthetic-postal">${html}`, link);
  assert.equal(matching?.kind, "ok");
  assert.equal(matching.event.facts.find((fact) => fact.id === "date_range")?.value, "2026-07-18 – 2026-07-20");
  const conflicting = weezeventEvent(`<link rel="canonical" href="/different-festival">${html}`, link);
  assert.equal(conflicting?.kind, "not_event");
});
