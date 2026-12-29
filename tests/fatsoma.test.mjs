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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-fatsoma-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { fatsomaEvent, parseFatsomaUrl } = await import("../src/customer/studio/research/fatsoma.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport, INTAKE_LIMITS } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/fatsoma/${name}`, import.meta.url), "utf8");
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

test("recognizes Fatsoma 8-char /e/{code}/{slug} links and refuses home/discover/organiser/lookalikes", () => {
  const ev = parseFatsomaUrl("https://fatsoma.com/e/7724m810/project-halloween?utm_source=ig");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.canonicalUrl, "https://www.fatsoma.com/e/7724m810");

  for (const nonEvent of [
    "https://www.fatsoma.com/",
    "https://www.fatsoma.com/discover?category-id=club-nights",
    "https://www.fatsoma.com/p/riffraff",
    "https://www.fatsoma.com/e/short/slug",
  ]) {
    assert.equal(parseFatsomaUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseFatsomaUrl("https://evil-fatsoma.com/e/7724m810"), undefined);
});

test("deduplicates Fatsoma links sharing the same 8-character code in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://fatsoma.com/e/7724m810",
    "https://www.fatsoma.com/e/7724m810/project-halloween-manchester",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps UK live capture (stripping heavy emojis) and converts NJ Z midnight crossing to local 2026-11-20", async () => {
  setTransport(async () => new Response(fixture("manchester-halloween.capture.html"), { status: 200 }));
  const ukRes = await POST(request("https://www.fatsoma.com/e/7724m810/project-halloween"));
  assert.equal(ukRes.status, 200);
  const uk = await ukRes.json();
  assert.equal(uk.dateISO, "2026-10-29");
  assert.equal(uk.venue, "Mayfield Depot Home Of The Warehouse Project");
  assert.equal(uk.city, "Manchester");
  assert.doesNotMatch(uk.title, /🎃|‼️/);
  assert.equal(uk.facts.find((f) => f.id === "date")?.source, "Fatsoma");

  const summit = fixture("nj-candlelight-utc-crossing.synthetic.html");
  for (const region of ["NJ", "New Jersey"]) {
    const html = summit.replace('"addressRegion": "NJ"', `"addressRegion": "${region}"`);
    setTransport(async () => new Response(html, { status: 200 }));
    const njRes = await POST(request("https://www.fatsoma.com/e/b2he728o/a-queen-vs-elton-john-candlelight-experience-in-summit-nj"));
    assert.equal(njRes.status, 200);
    const nj = await njRes.json();
    assert.equal(nj.dateISO, "2026-11-20", "01:00Z EST is Nov 20 local, not Nov 21 UTC");
    assert.equal(nj.venue, "United Methodist Church of Summit");
    assert.equal(nj.city, "Summit");
    assert.equal(nj.facts.find((f) => f.id === "date").kept, true);
  }
});

test("refuses Fatsoma home and /discover pre-fetch and rejects home HTML without producing a stub", async () => {
  const pre = await POST(request("https://www.fatsoma.com/discover"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("home.capture-shape.html"), { status: 200 }));
  const homeRes = await POST(request("https://www.fatsoma.com/e/00000000/home-fallback"));
  assert.equal(homeRes.status, 422);

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const cfRes = await POST(request("https://www.fatsoma.com/e/7724m810/project-halloween"));
  assert.equal(cfRes.status, 422);
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, "access_restricted");
  assert.equal(cfBody.fallback.provider, "fatsoma");
  assert.equal(pageCalls.length, 1);
});

test("selects the original or final event after a same-code redirect with recommendations", async () => {
  const bare = "https://www.fatsoma.com/e/7724m810";
  const final = bare + "/festival";
  for (const eventUrl of [bare, "festival"]) {
    pageCalls = [];
    setTransport(async (url) => {
      pageCalls.push(url.href);
      if (url.href === bare) return Response.redirect(final);
      return new Response(`<script type="application/ld+json">[
        {"@type":"Event","name":"Recommendation","url":"/e/b2he728o"},
        {"@type":"Event","name":"Festival Show","startDate":"2026-10-29","url":"${eventUrl}"}
      ]</script>`);
    });
    const response = await POST(request(bare));
    assert.deepEqual(pageCalls, [bare, final]);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).title, "Festival Show");
  }
});

test("refuses a conflicting relative event ID resolved against the accepted redirect", async () => {
  const bare = "https://www.fatsoma.com/e/7724m810";
  const final = bare + "/festival";
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (url.href === bare) return Response.redirect(final);
    return new Response(`<script type="application/ld+json">
      {"@type":"Event","name":"Other Show","startDate":"2026-10-29","@id":"../b2he728o"}
    </script>`);
  });
  const response = await POST(request(bare));
  assert.deepEqual(pageCalls, [bare, final]);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, "unsupported_url");
});

test("Fatsoma uses the venue address before a GBP offer", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/b2he728o");
  const parse = (address, name = "Summer Show", startDate = "2026-07-18T02:00:00Z") => {
    const node = {
      "@context": "https://schema.org", "@type": "Event", name,
      startDate,
      location: { "@type": "Place", name: "Example Hall", address },
      offers: { "@type": "Offer", priceCurrency: "GBP" },
    };
    const result = fatsomaEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
    assert.equal(result?.kind, "ok");
    return result.event;
  };
  for (const addressCountry of [{ "@type": "Country", name: "US" }, "US"]) {
    const event = parse({ addressLocality: "Summit", addressRegion: "NJ", addressCountry });
    assert.equal(event.dateISO, "2026-07-17");
    const unknown = parse({ addressCountry, addressRegion: "TX" });
    assert.equal(unknown.facts.find((f) => f.id === "date").confidence, 0.5);
  }
  for (const address of [
    { addressLocality: "Summit", addressRegion: "NJ" },
    { addressRegion: "NJ" },
    { addressLocality: "Dehradun", addressRegion: "UK" },
    { addressLocality: "Summit" },
    { streetAddress: "Example Street" },
  ]) {
    const event = parse(address);
    assert.equal(event.dateISO, "2026-07-18");
    const date = event.facts.find((f) => f.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.ok(date.alternatives.includes("2026-07-17"));
  }
  const iceland = parse("Reykjavik, Iceland", "Summer Show", "2026-07-18T23:30:00Z");
  assert.equal(iceland.city, "Reykjavik");
  assert.equal(iceland.dateISO, "2026-07-18");
  const date = iceland.facts.find((f) => f.id === "date");
  assert.equal(date.confidence, 0.5);
  assert.notEqual(date.kept, true);
  assert.ok(date.alternatives.includes("2026-07-19"));
  assert.equal(iceland.facts.find((f) => f.id === "doors"), undefined);
  const unresolved = parse({}, "Summer Show in El Paso, TX");
  assert.equal(unresolved.facts.find((f) => f.id === "date").confidence, 0.5);
  const uk = parse({ addressLocality: "Manchester", addressRegion: "United Kingdom" });
  assert.equal(uk.facts.find((f) => f.id === "date").confidence, 0.9);
  assert.equal(parse({}).facts.find((f) => f.id === "date").confidence, 0.9);
});

function fatsomaTitleDate(name, address) {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/b2he728o");
  const node = {
    "@type": "Event", name, startDate: "2026-07-18T05:30:00Z",
    location: { "@type": "Place", name: "Example Hall", address },
    offers: { "@type": "Offer", priceCurrency: "GBP" },
  };
  const result = fatsomaEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
  assert.equal(result?.kind, "ok");
  return result.event.facts.find((f) => f.id === "date");
}

test("Fatsoma only interprets a title abbreviation as a state with US country evidence", () => {
  const dateFor = (titlePlace, address) => fatsomaTitleDate(`Summer Show in ${titlePlace}`, address);
  for (const date of [
    dateFor("Toronto, CA", { addressLocality: "Toronto" }),
    dateFor("Perth, WA", { addressLocality: "Perth", addressRegion: "WA" }),
    dateFor("Casablanca, MA", {}),
  ]) {
    assert.equal(date.value, "2026-07-18");
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
  }
  const california = dateFor("Oakland, CA", { addressLocality: "Oakland", addressCountry: { name: "USA" } });
  assert.equal(california.value, "2026-07-17");
  assert.equal(california.kept, true);
  const canada = dateFor("Toronto, CA", { addressLocality: "Toronto", addressCountry: "CA" });
  assert.equal(canada.value, "2026-07-18");
  assert.equal(canada.kept, true);
});

test("Fatsoma pairs the title state with the venue city regardless of place order", () => {
  const name = "Guests from Oakland, CA live in Brooklyn, NY";
  const brooklyn = { addressLocality: "Brooklyn", addressCountry: "US" };
  for (const [title, address, expected] of [
    [name, brooklyn, "2026-07-18"],
    [name, { addressLocality: "Oakland", addressCountry: "US" }, "2026-07-17"],
    ["From Brooklyn, NY to Los  Angeles, CA", { addressLocality: "Los Angeles", addressCountry: "US" }, "2026-07-17"],
    ["Brooklyn, NY tour | BROOKLYN, ny", brooklyn, "2026-07-18"],
    ["Summit, CA", { addressLocality: "Summit", addressRegion: "New Jersey", addressCountry: "US" }, "2026-07-18"],
    ["Brooklyn, CA", { ...brooklyn, addressRegion: "NY" }, "2026-07-18"],
  ]) {
    const date = fatsomaTitleDate(title, address);
    assert.equal(date.value, expected, title);
    assert.equal(date.kept, true, title);
  }
});

test("Fatsoma requires a complete locality before the title state", () => {
  const title = "Guests from Miami, FL and West Hollywood, CA live in Hollywood";
  const west = fatsomaTitleDate(title, { addressLocality: "West Hollywood", addressCountry: "US" });
  assert.equal(west.value, "2026-07-17");
  assert.equal(west.kept, true);

  for (const [name, addressLocality] of [
    [title, "Hollywood"],
    ["Show in Long Beach, CA", "Beach"],
    ["Tour | South San Francisco, CA", "San Francisco"],
  ]) {
    const date = fatsomaTitleDate(name, { addressLocality, addressCountry: "US" });
    assert.equal(date.value, "2026-07-18", name);
    assert.equal(date.confidence, 0.5, name);
    assert.notEqual(date.kept, true, name);
    assert.ok(date.alternatives.includes("2026-07-17"), name);
  }
});

test("Fatsoma leaves missing, unrelated and conflicting title places for confirmation", () => {
  const brooklyn = { addressLocality: "Brooklyn", addressCountry: "US" };
  for (const [title, address] of [
    ["Guests from Oakland, CA live in Brooklyn", brooklyn],
    ["Summer Show in Oakland, CA", { addressCountry: "US" }],
    ["Summer Show in Eastbrooklyn, CA", brooklyn],
    ["Brooklyn, CA and Brooklyn, NY", brooklyn],
    ["Oakland, MI and Oakland, CA", { addressLocality: "Oakland", addressCountry: "US" }],
  ]) {
    const date = fatsomaTitleDate(title, address);
    assert.equal(date.confidence, 0.5, title);
    assert.notEqual(date.kept, true, title);
    assert.ok(date.alternatives.includes("2026-07-17"), title);
  }
});

test("keeps timezone-free UTC dates uncertain across year and leap-day boundaries", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
  assert.equal(link?.kind, "event");
  for (const [startDate, expected, alternatives] of [
    ["2028-01-01T00:30:00Z", "2028-01-01", ["2027-12-31", "2028-01-01", "2028-01-02"]],
    ["2028-02-29T00:30:00Z", "2028-02-29", ["2028-02-28", "2028-02-29", "2028-03-01"]],
    ["2028-03-01T00:30:00Z", "2028-03-01", ["2028-02-29", "2028-03-01", "2028-03-02"]],
  ]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic Celebration", startDate,
      location: { "@type": "Place", name: "The Hall" },
    })}</script>`;
    const result = fatsomaEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, expected);
    const date = result.event.facts.find((fact) => fact.id === "date");
    assert.ok(date);
    assert.equal(date.value, expected);
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.deepEqual(date.alternatives, alternatives);
    assert.equal(date.source, "Fatsoma");
    assert.equal(date.sourceUrl, link.canonicalUrl);
  }
});

test("resolves floating, offset and GBP-inferred summer dates without alternatives", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
  assert.equal(link?.kind, "event");
  for (const [startDate, offers, expected] of [
    ["2028-01-01T00:30:00", undefined, "2028-01-01"],
    ["2028-01-01T00:30:00+05:30", undefined, "2028-01-01"],
    ["2028-07-01T23:30:00Z", { "@type": "Offer", priceCurrency: "GBP" }, "2028-07-02"],
  ]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic Celebration", startDate,
      location: { "@type": "Place", name: "The Hall" }, offers,
    })}</script>`;
    const result = fatsomaEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, expected);
    const date = result.event.facts.find((fact) => fact.id === "date");
    assert.ok(date);
    assert.equal(date.value, expected);
    assert.equal(date.confidence, 0.9);
    assert.equal(date.kept, true);
    assert.equal(date.alternatives, undefined);
    assert.equal(date.source, "Fatsoma");
    assert.equal(date.sourceUrl, link.canonicalUrl);
  }
});

test("country evidence constrains title and currency time zone fallbacks", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
  for (const [country, name, offers, startDate = "2026-07-18T05:00:00Z"] of [
    [{ "@type": "Country", name: "Canada" }, "Concert in London, CA", { priceCurrency: "GBP" }, "2026-07-18T23:30:00Z"],
    ["CA", "Concert in London, CA", undefined],
    ["Canada", "Concert in London", { priceCurrency: "GBP" }],
    ["Unknown country", "Concert in London, CA", { priceCurrency: "GBP" }],
    ["US", "Concert in London", { priceCurrency: "GBP" }],
  ]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name,
      startDate,
      location: { "@type": "Place", name: "The Hall", address: {
        "@type": "PostalAddress", addressCountry: country, addressLocality: "London",
      } }, offers,
    })}</script>`;
    const result = fatsomaEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, "2026-07-18");
    const date = result.event.facts.find((fact) => fact.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
  }
});


test("unsupported Brazilian cities leave UTC dates uncertain", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
  for (const country of ["Brazil", "BR"]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic Celebration",
      startDate: "2026-07-18T03:30:00Z",
      location: { "@type": "Place", name: "The Hall", address: {
        "@type": "PostalAddress", addressCountry: country, addressLocality: "Manaus",
      } },
    })}</script>`;
    const result = fatsomaEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, "2026-07-18");
    const date = result.event.facts.find((fact) => fact.id === "date");
    assert.equal(date.confidence, 0.5);
    assert.notEqual(date.kept, true);
    assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
  }
});

for (const [country, city, currency] of [
  ["GBR", "London", "GBP"],
  ["FRA", "Reims", "EUR"],
]) {
  test(`Fatsoma converts late UTC events across midnight in ${city}, ${country}`, () => {
    const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic Celebration",
      startDate: "2026-07-18T23:30:00Z", offers: { priceCurrency: currency },
      location: { "@type": "Place", name: "The Hall", address: {
        "@type": "PostalAddress", addressCountry: country, addressLocality: city,
      } },
    })}</script>`;
    const result = fatsomaEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, "2026-07-19");
    assert.equal(result.event.facts.find((fact) => fact.id === "date")?.kept, true);
  });
}

test("Newcastle uses a valid explicit zone and stays uncertain with an invalid zone", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
  for (const timeZone of ["Australia/Sydney", "invalid/zone"]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic event",
      startDate: "2026-07-18T15:00:00Z", timeZone,
      location: { "@type": "Place", name: "Synthetic Hall", address: {
        "@type": "PostalAddress", addressLocality: "Newcastle", addressCountry: "AU",
      } },
    })}</script>`;
    const result = fatsomaEvent(html, link);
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

test("Fatsoma only emits doors with a venue zone or a written local clock", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
  for (const [addressLocality, startDate, doorTime, expected] of [
    ["Newcastle", "2026-07-18T14:30:00Z", undefined, undefined],
    ["Newcastle", "2026-07-19T00:30:00+10:00", "2026-07-18T13:30:00+00:00", undefined],
    ["Newcastle", "2026-07-18T14:30:00Z", "2026-07-18T23:30:00+10:00", "23:30"],
    ["Sydney", "2026-07-18T14:30:00Z", undefined, "00:30"],
    ["Sydney", "2026-07-18T14:30:00Z", "2026-07-18T13:30:00-0000", "23:30"],
  ]) {
    const node = {
      "@type": "Event", name: "Synthetic event", startDate, doorTime,
      location: { "@type": "Place", name: "Synthetic Hall", address: {
        addressLocality, addressRegion: "NSW", addressCountry: "AU",
      } },
    };
    const result = fatsomaEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
    assert.equal(result?.kind, "ok");
    const doors = result.event.facts.find((fact) => fact.id === "doors");
    assert.equal(doors?.value, expected, `${addressLocality}: ${doorTime ?? startDate}`);
  }
});

test("an ambiguous region cannot be overridden by a conflicting title or GBP offer", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/1234abcd/synthetic");
  for (const [addressCountry, addressRegion, name] of [
    ["US", "TX", "Concert, CA"],
    [undefined, "Florida", "Concert"],
    [undefined, "DE", "Concert, NY"],
    [undefined, "DE", "Concert"],
    [undefined, undefined, "Concert, TX"],
  ]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name,
      startDate: "2026-07-18T05:30:00Z", offers: { priceCurrency: "GBP" },
      location: { "@type": "Place", name: "Synthetic Hall", address: {
        "@type": "PostalAddress", addressCountry, addressRegion,
      } },
    })}</script>`;
    const result = fatsomaEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.facts.find((fact) => fact.id === "date").confidence, 0.5);
  }
});


test("rejects oversized Fatsoma pages before mapping a capped event", async () => {
  const url = "https://www.fatsoma.com/e/7724m810";
  const event = JSON.stringify({ "@type": "Event", "@id": "urn:show", url, name: "Example Show", startDate: "2026-10-29" });
  const opening = '<script type="application/ld+json">';
  const conflict = '<script type="application/ld+json">' + JSON.stringify({ "@id": "urn:show", url: "/e/b2he728o" }) + '</script>';
  for (const closed of [false, true]) {
    const prefix = closed
      ? (opening + event + '</script>').padEnd(INTAKE_LIMITS.pageBytes, " ")
      : opening + " ".repeat(INTAKE_LIMITS.pageBytes - opening.length - event.length) + event;
    const tail = (closed ? "" : '</script>') + conflict;
    for (const split of [false, true]) {
      setTransport(async () => split
        ? new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(prefix)); c.enqueue(new TextEncoder().encode(tail)); c.close(); } }))
        : new Response(prefix + tail));
      const response = await POST(request(url));
      assert.equal(response.status, 422);
      const body = await response.json();
      assert.equal(body.error.code, "too_large");
      assert.equal(body.fallback?.provider, "fatsoma");
    }
  }
  const exact = (opening + event + '</script>').padEnd(INTAKE_LIMITS.pageBytes, " ");
  setTransport(async () => new Response(exact));
  assert.equal((await POST(request(url))).status, 200);
});

test("Fatsoma checks event codes before mapping main's venue timezone", () => {
  const link = parseFatsomaUrl("https://www.fatsoma.com/e/b2he728o");
  const node = {
    "@type": "Event", name: "Summer Show", startDate: "2026-07-18T02:00:00Z",
    url: "/e/b2he728o/show",
    location: { "@type": "Place", address: { addressLocality: "Summit", addressRegion: "NJ", addressCountry: "US" } },
    offers: { "@type": "Offer", priceCurrency: "GBP" },
  };
  const render = () => `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
  const result = fatsomaEvent(render(), link);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-07-17");
  node.name = "Guests from Oakland, CA live in Summit";
  node.location.address = { addressLocality: "Summit", addressCountry: "US" };
  const uncertain = fatsomaEvent(render(), link);
  assert.equal(uncertain.kind, "ok");
  assert.equal(uncertain.event.dateISO, "2026-07-18");
  assert.equal(uncertain.event.facts.find((fact) => fact.id === "date").confidence, 0.5);
  node.url = "/e/7724m810/show";
  assert.equal(fatsomaEvent(render(), link).kind, "not_event");
});
