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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-peatix-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parsePeatixUrl } = await import("../src/customer/studio/research/peatix.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/peatix/${name}`, import.meta.url), "utf8");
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
  weatherCalls = 0;
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  setTransport(async (url) => {
    pageCalls.push(url.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    weatherCalls++;
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes Peatix /event/{id} and /view links and refuses group/country-home/search/lookalikes", () => {
  const ev = parsePeatixUrl("https://www.peatix.com/event/4123456/view?lang=en");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://peatix.com/event/4123456");

  for (const nonEvent of [
    "https://peatix.com/",
    "https://peatix.com/us/",
    "https://peatix.com/jp/",
    "https://peatix.com/sg/",
    "https://peatix.com/group/12345",
    "https://peatix.com/search",
  ]) {
    assert.equal(parsePeatixUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parsePeatixUrl("https://peatix.evil.example/event/12345"), undefined);
});

test("deduplicates /event/{id}/view and canonical /event/{id} in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://www.peatix.com/event/4123456/view",
    "https://peatix.com/event/4123456",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps Japanese JST, Singapore SGT, and US online Peatix fixtures cleanly (suppressing weather on Online)", async () => {
  setTransport(async () => new Response(fixture("tokyo-jp.synthetic.html"), { status: 200 }));
  const jpRes = await POST(request("https://peatix.com/event/4123456"));
  assert.equal(jpRes.status, 200);
  const jp = await jpRes.json();
  assert.equal(jp.title, "東京インディーライブ 2026");
  assert.equal(jp.city, "Tokyo");
  assert.equal(jp.dateISO, "2026-11-15", "16:00Z is 01:00 JST Nov 15");
  assert.equal(jp.facts.find((f) => f.id === "date")?.source, "Peatix");

  setTransport(async () => new Response(fixture("singapore-sg.synthetic.html"), { status: 200 }));
  const sgRes = await POST(request("https://peatix.com/event/4123457"));
  assert.equal(sgRes.status, 200);
  const sg = await sgRes.json();
  assert.equal(sg.city, "Singapore");
  assert.equal(sg.dateISO, "2026-12-05", "17:00Z is 01:00 SGT Dec 5");

  weatherCalls = 0;
  setTransport(async () => new Response(fixture("us-online.synthetic.html"), { status: 200 }));
  const usOnlineRes = await POST(request("https://peatix.com/event/998877"));
  assert.equal(usOnlineRes.status, 200);
  const online = await usOnlineRes.json();
  assert.equal(online.dateISO, "2026-11-17", "00:30Z is 19:30 EST Nov 17");
  assert.equal(online.facts.some((f) => f.id === "weather"), false, "online events skip weather lookup");
  assert.equal(weatherCalls, 0);
});

test("uses California and Vancouver venue dates ahead of USD fallback for ranges and single nights", async () => {
  const canonical = "https://peatix.com/event/1234567";
  const event = {
    "@context": "https://schema.org",
    "@type": "Event",
    name: "California Night Market",
    startDate: "2026-11-15T06:00:00Z",
    endDate: "2026-11-16T06:00:00Z",
    location: { "@type": "Place", name: "Market Hall", address: { "@type": "PostalAddress", addressLocality: "Los Angeles", addressRegion: "CA", addressCountry: "US" } },
    offers: { "@type": "Offer", priceCurrency: "USD" },
  };
  const load = async (node) => {
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, { status: 200 }));
    const res = await POST(request(`${canonical}/view?lang=en`));
    assert.equal(res.status, 200);
    return res.json();
  };
  const vancouver = await load({ ...event, location: { ...event.location, address: { addressLocality: "Vancouver", addressCountry: "Canada" } } });
  assert.equal(vancouver.dateISO, "2026-11-14");
  assert.equal(vancouver.facts.find(f => f.id === "date_range").value, "2026-11-14 – 2026-11-15");

  const range = await load(event);
  assert.equal(range.dateISO, "2026-11-14", "06:00Z is still Nov 14 in Los Angeles, but Nov 15 in New York");
  const date = range.facts.find((f) => f.id === "date");
  const dates = range.facts.find((f) => f.id === "date_range");
  assert.equal(date?.value, "2026-11-14");
  assert.equal(dates?.value, "2026-11-14 – 2026-11-15");
  for (const fact of [date, dates]) {
    assert.equal(fact?.source, "Peatix");
    assert.equal(fact?.sourceUrl, canonical);
  }

  const single = await load({ ...event, endDate: "2026-11-15T07:00:00Z", location: { ...event.location, address: { "@type": "PostalAddress", addressRegion: "CA", addressCountry: "US" } } });
  assert.equal(single.dateISO, "2026-11-14");
  assert.equal(single.facts.some((f) => f.id === "date_range"), false);

  const offset = await load({ ...event, startDate: "2026-11-15T00:30:00+09:00", endDate: undefined });
  assert.equal(offset.dateISO, "2026-11-15", "an explicit nonzero offset keeps the written calendar day");
  assert.equal(offset.facts.find((f) => f.id === "date")?.sourceUrl, canonical);
});

test("uses Singapore venue before Japanese title and JPY, then falls back to JPY without location", async () => {
  const canonical = "https://peatix.com/event/1234568";
  const event = {
    "@context": "https://schema.org",
    "@type": "Event",
    name: "シンガポール文化祭",
    startDate: "2026-12-04T15:30:00Z",
    location: { "@type": "Place", name: "Festival Hall", address: { "@type": "PostalAddress", addressLocality: "Singapore", addressCountry: "SG" } },
    offers: { "@type": "Offer", priceCurrency: "JPY" },
  };
  const load = async (node) => {
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, { status: 200 }));
    const res = await POST(request(`${canonical}/view`));
    assert.equal(res.status, 200);
    return res.json();
  };
  const venue = await load(event);
  assert.equal(venue.title, event.name);
  assert.equal(venue.dateISO, "2026-12-04", "15:30Z is 23:30 in Singapore but 00:30 the next day in Tokyo");
  assert.equal(venue.facts.find((f) => f.id === "date")?.source, "Peatix");
  assert.equal(venue.facts.find((f) => f.id === "date")?.sourceUrl, canonical);

  const fallback = await load({ ...event, name: "Singapore Festival", location: undefined });
  assert.equal(fallback.dateISO, "2026-12-05", "JPY falls back to Tokyo without a location or Japanese title");
  assert.equal(fallback.facts.find((f) => f.id === "date")?.sourceUrl, canonical);
});

test("handles CloudFront 403 block honestly without retries and refuses /us/ / /group/ pre-fetch", async () => {
  const pre = await POST(request("https://peatix.com/group/12345"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("cloudfront-403.capture-shape.html"), { status: 403, headers: { server: "CloudFront", "x-cache": "Error from cloudfront" } });
  });
  const cfRes = await POST(request("https://peatix.com/event/5555555"));
  assert.equal(cfRes.status, 422);
  assert.equal(pageCalls.length, 1);
  const body = await cfRes.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "peatix");
  assert.match(body.error.message, /Peatix/i);

  setTransport(async () => new Response(fixture("home.synthetic.html"), { status: 200 }));
  const homeRes = await POST(request("https://peatix.com/event/5555556"));
  assert.equal(homeRes.status, 422);
  assert.equal((await homeRes.json()).error.code, "unsupported_url");
});

test("normalizes trailing-dot Peatix FQDNs so group and home pages are refused pre-fetch", async () => {
  const ev = parsePeatixUrl("https://peatix.com./event/4123456");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://peatix.com/event/4123456");

  for (const trailingDotNonEvent of [
    "https://peatix.com./group/12345",
    "https://peatix.com./",
    "https://www.peatix.com./us/",
  ]) {
    assert.equal(parsePeatixUrl(trailingDotNonEvent)?.kind, "not_event", trailingDotNonEvent);
    pageCalls = [];
    const res = await POST(request(trailingDotNonEvent));
    assert.equal(res.status, 422, trailingDotNonEvent);
    assert.equal((await res.json()).error.code, "unsupported_url", trailingDotNonEvent);
    assert.deepEqual(pageCalls, []);
  }
});
