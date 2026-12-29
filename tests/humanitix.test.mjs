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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-humanitix-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseHumanitixUrl } = await import("../src/customer/studio/research/humanitix.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/humanitix/${name}`, import.meta.url), "utf8");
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

test("recognizes Humanitix event slugs, canonicalizes /tickets subpages, and refuses country landing/lookalike URLs", () => {
  const canonical = parseHumanitixUrl("https://events.humanitix.com/ernest-aines-slow-roll-chicago?utm=1");
  assert.equal(canonical?.kind, "event");
  assert.equal(canonical.url, "https://events.humanitix.com/ernest-aines-slow-roll-chicago");

  const tickets = parseHumanitixUrl("https://events.humanitix.com/ernest-aines-slow-roll-chicago/tickets#buy");
  assert.equal(tickets?.kind, "event");
  assert.equal(tickets.url, canonical.url);

  for (const url of ["https://humanitix.com/us", "https://www.humanitix.com.au/", "https://humanitix.co.uk/"]) {
    assert.equal(parseHumanitixUrl(url)?.kind, "not_event", url);
  }
  for (const bad of ["https://nothumanitix.com/x", "https://events.humanitix.com.evil.example/x"]) {
    assert.equal(parseHumanitixUrl(bad), undefined, bad);
  }
});

test("deduplicates Humanitix /tickets and canonical event slug in bulk paste (#141)", () => {
  const parsed = parseBatchPaste(
    "https://events.humanitix.com/ernest-aines-slow-roll-chicago/tickets?ref=x\nhttps://events.humanitix.com/ernest-aines-slow-roll-chicago",
  );
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
});

test("maps live in-person capture, fixes Sydney UTC midnight crossing (14 Oct not 13), handles unknown TZ, and skips weather on Online", async () => {
  // Live Chicago capture (with /tickets normalized)
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("ernest-aines.html"));
  });
  const live = await (await POST(request("https://events.humanitix.com/ernest-aines-slow-roll-chicago/tickets"))).json();
  assert.equal(live.title, "Ernest Aines (Chicago)");
  assert.equal(live.dateISO, "2027-02-02");
  assert.equal(live.venue, "Wicker Park Lutheran Church");
  assert.equal(live.city, "Chicago");
  assert.equal(live.facts.find((f) => f.id === "organizer")?.label, "Hosted by Concerts In America");
  assert.equal(live.facts.find((f) => f.id === "price")?.label, "Free–$89");
  assert.equal(live.facts.find((f) => f.id === "date")?.source, "Humanitix");
  assert.deepEqual(pageCalls, ["https://events.humanitix.com/ernest-aines-slow-roll-chicago"]);

  // Sydney UTC 2026-10-13T23:00:00Z -> local 2026-10-14 (not 13)
  for (const region of ["NSW", "AU-NSW"]) {
    setTransport(async () => new Response(fixture("counsellor-midnight.synthetic.html").replace(/NSW/g, region)));
    const sydney = await (await POST(request("https://events.humanitix.com/accidental-counsellor-training-14-oct"))).json();
    assert.equal(sydney.dateISO, "2026-10-14");
    assert.equal(sydney.city, "Sydney");
    assert.equal(sydney.facts.find((f) => f.id === "price")?.label, "A$195");
  }

  // Unknown timezone UTC event emits low-confidence confirmation alternatives
  setTransport(async () => new Response(fixture("unknown-tz.synthetic.html")));
  const unknownTz = await (await POST(request("https://events.humanitix.com/global-community-call"))).json();
  const dateFact = unknownTz.facts.find((f) => f.id === "date");
  assert.equal(dateFact?.confidence, 0.5);
  assert.deepEqual(dateFact?.alternatives, ["2026-11-04", "2026-11-05", "2026-11-06"]);

  // Online event skips weather geocoding completely
  weatherCalls = [];
  setTransport(async () => new Response(fixture("online.synthetic.html")));
  const online = await (await POST(request("https://events.humanitix.com/remote-caregivers-workshop"))).json();
  assert.equal(online.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(weatherCalls.length, 0);
});

test("refuses Humanitix country landing pages pre-fetch without making outbound requests", async () => {
  const res = await POST(request("https://humanitix.com/us"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);
});
