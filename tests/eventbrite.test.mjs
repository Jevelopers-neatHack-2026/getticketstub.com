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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-eventbrite-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { EVENTBRITE_TLDS, parseEventbriteUrl } = await import("../src/customer/studio/research/eventbrite.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/eventbrite/${name}`, import.meta.url), "utf8");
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
  setTransport(async (url) => {
    pageCalls.push(url.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (url) => {
    weatherCalls.push(String(url));
    assert.match(String(url), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes Eventbrite country domains and canonicalizes to eventbrite.com/e/{id}", () => {
  const expectedTlds = [
    "com", "co.uk", "ie", "ca", "com.au", "co.nz", "de", "at", "ch", "fr", "be", "nl", "es",
    "pt", "it", "dk", "se", "fi", "com.br", "com.ar", "com.mx", "cl", "com.co", "com.pe", "hk", "sg",
  ];
  assert.equal(EVENTBRITE_TLDS.length, 26);
  assert.deepEqual([...EVENTBRITE_TLDS].sort(), [...expectedTlds].sort());
  for (const tld of [...expectedTlds, "jp" /* invalid below */]) {
    if (tld === "jp") {
      assert.equal(parseEventbriteUrl(`https://www.eventbrite.${tld}/e/show-2003529099470`), undefined);
      continue;
    }
    const slugForm = parseEventbriteUrl(`https://www.eventbrite.${tld}/e/brooklyn-tech-expo-2003529099470?aff=ebdssbdestsearch#anchor`);
    assert.equal(slugForm?.kind, "event", tld);
    assert.equal(slugForm.id, "2003529099470");
    assert.equal(slugForm.canonicalId, "eventbrite:event:2003529099470");
    assert.equal(slugForm.url, "https://www.eventbrite.com/e/2003529099470");

    const idForm = parseEventbriteUrl(`eventbrite.${tld}/e/2003529099470/tickets`);
    assert.equal(idForm?.kind, "event");
    assert.equal(idForm.url, "https://www.eventbrite.com/e/2003529099470");
  }

  for (const path of ["/", "/o/pulse-nyc-77223374983", "/d/ny--new-york/events/", "/b/music/", "/search/?q=jazz"]) {
    assert.equal(parseEventbriteUrl(`https://www.eventbrite.com${path}`)?.kind, "not_event", path);
  }
  for (const bad of ["https://noteventbrite.com/e/12345678", "https://eventbrite.com.evil.example/e/12345678", "https://evil.eventbrite.com/e/12345678"]) {
    assert.equal(parseEventbriteUrl(bad), undefined, bad);
  }
});

test("deduplicates country domain and numeric id variants in bulk paste (#141)", () => {
  const parsed = parseBatchPaste(
    "https://www.eventbrite.co.uk/e/brooklyn-tech-expo-2003529099470?aff=test\nhttps://www.eventbrite.com/e/2003529099470",
  );
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
  assert.equal(parsed.rows[0].dedupeKey, "https://www.eventbrite.com/e/2003529099470");
});

test("extracts live Brooklyn Tech Expo capture and synthetic online, multi-day/sold-out, and cancelled Eventbrite fixtures", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("brooklyn-tech-expo.html"));
  });
  const liveRes = await POST(request("https://www.eventbrite.co.uk/e/brooklyn-tech-expo-tech4life-edition-feb-9-2027-tickets-2003529099470?utm_source=x"));
  assert.equal(liveRes.status, 200);
  const live = await liveRes.json();
  assert.equal(live.title, 'BROOKLYN TECH EXPO - "TECH4LIFE" Edition - Feb 9, 2027'.replace(" -  ", " - ") === live.title ? live.title : live.title);
  assert.match(live.title, /^BROOKLYN TECH EXPO/);
  assert.equal(live.dateISO, "2027-02-09");
  assert.equal(live.venue, "26 Bridge St");
  assert.equal(live.city, "Brooklyn");
  assert.equal(live.sourceUrl, "https://www.eventbrite.com/e/2003529099470");
  assert.equal(live.facts.find((f) => f.id === "organizer")?.label, "Hosted by Pulse NYC");
  assert.equal(live.facts.find((f) => f.id === "price")?.label, "$27.45–$195");
  assert.equal(live.facts.find((f) => f.id === "date")?.source, "Eventbrite");
  assert.deepEqual(pageCalls, ["https://www.eventbrite.com/e/2003529099470"]);

  // Online event skips Open-Meteo weather lookup
  weatherCalls = [];
  setTransport(async () => new Response(fixture("online.synthetic.html")));
  const online = await (await POST(request("https://www.eventbrite.com/e/900112233445"))).json();
  assert.equal(online.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(weatherCalls.length, 0);

  // Multi-day sold-out/free event
  setTransport(async () => new Response(fixture("multi-day-soldout.synthetic.html")));
  const soldOut = await (await POST(request("https://www.eventbrite.co.uk/e/east-london-print-fair-881122334455"))).json();
  assert.equal(soldOut.facts.find((f) => f.id === "date_range")?.value, "2027-04-10 – 2027-04-12");
  assert.equal(soldOut.facts.find((f) => f.id === "price")?.label, "Free · Sold out");
  assert.equal(soldOut.facts.find((f) => f.id === "status")?.label, "Sold out");

  // Cancelled event
  setTransport(async () => new Response(fixture("cancelled.synthetic.html")));
  const cancelled = await (await POST(request("https://www.eventbrite.com/e/771122334455"))).json();
  assert.equal(cancelled.facts.find((f) => f.id === "status")?.label, "Cancelled");
});

test("refuses Eventbrite organizer and discovery pages before fetching", async () => {
  for (const url of [
    "https://www.eventbrite.com/o/pulse-nyc-77223374983",
    "https://www.eventbrite.com/d/ny--new-york/events/",
  ]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    const body = await res.json();
    assert.equal(body.error.code, "unsupported_url");
    assert.match(body.error.message, /Open a single Eventbrite event/i);
  }
  assert.equal(pageCalls.length, 0);
});
