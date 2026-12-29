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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketspice-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseTicketSpiceUrl } = await import("../src/customer/studio/research/ticketspice.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketspice/${name}`, import.meta.url), "utf8");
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

test("recognizes TicketSpice event subdomains, upgrades http to https, and refuses marketing/signup/auth/roots/lookalikes", () => {
  const ev = parseTicketSpiceUrl("http://loudoun.ticketspice.com/harvest-fair?utm_source=fb");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://loudoun.ticketspice.com/harvest-fair");
  assert.equal(ev.fallbackTitle, "Harvest Fair");

  for (const nonEvent of [
    "https://ticketspice.com/",
    "https://www.ticketspice.com/",
    "https://signup.ticketspice.com/",
    "https://auth.ticketspice.com/",
    "https://loudoun.ticketspice.com/",
  ]) {
    assert.equal(parseTicketSpiceUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseTicketSpiceUrl("https://ticketspice.evil.example/harvest-fair"), undefined);
});

test("deduplicates http and https TicketSpice event URLs in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "http://loudoun.ticketspice.com/harvest-fair",
    "https://loudoun.ticketspice.com/harvest-fair?ref=ig",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("extracts TicketSpice Schema.org fixture, refuses marketing pages without fetch, and validates http downgrade redirects via checkUrl", async () => {
  setTransport(async () => new Response(fixture("harvest-fair.synthetic.html"), { status: 200 }));
  const res = await POST(request("https://loudoun.ticketspice.com/harvest-fair"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "County Harvest Fair 2026");
  assert.equal(event.venue, "Loudoun Fairgrounds");
  assert.equal(event.city, "Leesburg");
  assert.equal(event.dateISO, "2026-10-17");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "TicketSpice");

  pageCalls = [];
  const pre = await POST(request("https://www.ticketspice.com/"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  // Http downgrade redirect to private IP must still fail checkUrl cleanly.
  setTransport(async () => new Response(null, { status: 301, headers: { location: "http://127.0.0.1/harvest-fair" } }));
  const blocked = await POST(request("https://loudoun.ticketspice.com/harvest-fair"));
  assert.equal(blocked.status, 422);

  // Direct marketing HTML on event path never builds a stub.
  setTransport(async () => new Response(fixture("marketing-home.capture-shape.html"), { status: 200 }));
  const mkt = await POST(request("https://loudoun.ticketspice.com/not-a-real-event"));
  assert.equal(mkt.status, 422);
});

test("normalizes trailing-dot TicketSpice FQDNs so non-event roots are refused pre-fetch", async () => {
  const ev = parseTicketSpiceUrl("https://loudoun.ticketspice.com./harvest-fair");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://loudoun.ticketspice.com/harvest-fair");

  for (const trailingDotNonEvent of [
    "https://www.ticketspice.com./",
    "https://ticketspice.com./",
    "https://signup.ticketspice.com./",
    "https://loudoun.ticketspice.com./",
  ]) {
    assert.equal(parseTicketSpiceUrl(trailingDotNonEvent)?.kind, "not_event", trailingDotNonEvent);
    pageCalls = [];
    const res = await POST(request(trailingDotNonEvent));
    assert.equal(res.status, 422, trailingDotNonEvent);
    assert.equal((await res.json()).error.code, "unsupported_url", trailingDotNonEvent);
    assert.deepEqual(pageCalls, []);
  }
});

test("weather for an uncertain TicketSpice UTC day stays unkept", async () => {
  const event = {
    "@type": "Event", name: "Night Market",
    startDate: new Date().toISOString().slice(0, 10) + "T02:00:00Z",
    location: { "@type": "Place", address: { addressLocality: "Springfield", addressCountry: "US" } },
  };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(event)}</script>`));
  globalThis.fetch = async (url) => Response.json(String(url).includes("/v1/search")
    ? { results: [{ latitude: 39, longitude: -89, name: "Springfield" }] }
    : { daily: { temperature_2m_max: [21], precipitation_sum: [0] } });
  const res = await POST(request("https://loudoun.ticketspice.com/night-market"));
  assert.equal(res.status, 200);
  const { facts } = await res.json();
  assert.equal(facts.find(f => f.id === "date").confidence, 0.5);
  const weather = facts.find(f => f.id === "weather");
  assert.equal(weather.kept, false);
  assert.equal(weather.confidence, 0.6);
});

test("resolves event identities against the final validated redirect URL", async () => {
  for (const [identity, expected] of [["register", 200], ["/winter", 422]]) {
    const visited = [];
    setTransport(async (url) => {
      visited.push(url.href);
      if (url.pathname === "/summer") return new Response(null, { status: 302, headers: { location: "/summer/" } });
      return new Response(`<script type="application/ld+json">${JSON.stringify({
        "@type": "Event", name: "Summer Festival", startDate: "2026-10-03", url: identity,
      })}</script>`);
    });
    const res = await POST(request("https://alpha.ticketspice.com/summer"));
    assert.equal(res.status, expected, identity);
    assert.deepEqual(visited, ["https://alpha.ticketspice.com/summer", "https://alpha.ticketspice.com/summer/"]);
    if (expected === 200) assert.equal((await res.json()).sourceUrl, "https://alpha.ticketspice.com/summer");
  }
});


test("redirected TicketSpice events keep uncertain dates and weather reviewable", async () => {
  const event = {
    "@type": "Event", name: "Night Market", url: "register",
    startDate: new Date().toISOString().slice(0, 10) + "T02:00:00Z",
    location: { "@type": "Place", address: { addressLocality: "Springfield", addressCountry: "US" } },
  };
  setTransport(async (url) => url.pathname === "/night-market"
    ? new Response(null, { status: 302, headers: { location: "/night-market/" } })
    : new Response(`<script type="application/ld+json">${JSON.stringify(event)}</script>`));
  globalThis.fetch = async (url) => Response.json(String(url).includes("/v1/search")
    ? { results: [{ latitude: 39, longitude: -89, name: "Springfield" }] }
    : { daily: { temperature_2m_max: [21], precipitation_sum: [0] } });
  const res = await POST(request("https://loudoun.ticketspice.com/night-market"));
  assert.equal(res.status, 200);
  const { facts } = await res.json();
  assert.equal(facts.find(f => f.id === "date").confidence, 0.5);
  assert.equal(facts.find(f => f.id === "weather").kept, false);
});
