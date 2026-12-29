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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-tt-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseTicketTailorUrl, ticketTailorEvent } = await import("../src/customer/studio/research/tickettailor.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/tickettailor/${name}`, import.meta.url), "utf8");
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

test("canonicalizes buytickets.at alias locally to tickettailor.com and refuses organiser/lookalike links", () => {
  for (const alias of [
    "https://buytickets.at/minetymusicfestival/2297455?ref=ig",
    "https://www.buytickets.at/minetymusicfestival/2297455",
    "tickettailor.com/events/minetymusicfestival/2297455/",
  ]) {
    const parsed = parseTicketTailorUrl(alias);
    assert.equal(parsed?.kind, "event", alias);
    assert.equal(parsed.id, "2297455");
    assert.equal(parsed.url, "https://www.tickettailor.com/events/minetymusicfestival/2297455");
  }

  for (const orgUrl of [
    "https://www.tickettailor.com/events/minetymusicfestival",
    "https://buytickets.at/minetymusicfestival",
    "https://www.buytickets.at/minetymusicfestival/",
  ]) {
    const parsed = parseTicketTailorUrl(orgUrl);
    assert.equal(parsed?.kind, "not_event", orgUrl);
    assert.match(parsed.message, /organiser's page/i);
  }

  for (const bad of ["https://nottickettailor.com/events/a/123", "https://buytickets.com/a/123", "https://tickettailor.com.evil.example/events/a/123"]) {
    assert.equal(parseTicketTailorUrl(bad), undefined, bad);
  }
});

test("deduplicates buytickets.at and tickettailor.com URLs in bulk paste (#141)", () => {
  const parsed = parseBatchPaste("buytickets.at/minetymusicfestival/2297455?utm=1\nhttps://www.tickettailor.com/events/minetymusicfestival/2297455");
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
  assert.equal(parsed.rows[0].dedupeKey, "https://www.tickettailor.com/events/minetymusicfestival/2297455");
});

test("maps live Ticket Tailor fixture without 'Select tickets –', resolves @graph organizer, and fetches buytickets.at canonical URL", async () => {
  assert.equal(INTAKE_LIMITS.redirects, 3);
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("minetymusic.html"));
  });
  const res = await POST(request("https://buytickets.at/minetymusicfestival/2297455?tk=secret"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Minety Music Festival 2027");
  assert.doesNotMatch(event.title, /Select tickets/i);
  assert.equal(event.dateISO, "2027-07-01");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2027-07-01 – 2027-07-04");
  assert.equal(event.facts.find((f) => f.id === "organizer")?.label, "Hosted by Minety Music Festival");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Ticket Tailor");
  assert.equal(event.sourceUrl, "https://www.tickettailor.com/events/minetymusicfestival/2297455");
  assert.deepEqual(pageCalls, ["https://www.tickettailor.com/events/minetymusicfestival/2297455"]);
});

test("Ticket Tailor keeps a named organizer alongside a mainEntity reference in either graph order", () => {
  const link = parseTicketTailorUrl("https://www.tickettailor.com/events/minetymusicfestival/2297455");
  const organizer = { "@type": "Organization", "@id": "#org", name: "Festival Club" };
  const event = { "@type": "Event", name: "Winter show", startDate: "2026-12-25", organizer: { "@id": "#org" } };
  const page = { "@type": "WebPage", mainEntity: { "@type": "Organization", "@id": "#org" } };
  for (const graph of [[event, organizer, page], [event, page, organizer]]) {
    const html = `<script type="application/ld+json">${JSON.stringify({ "@graph": graph })}</script>`;
    const result = ticketTailorEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.facts.find((fact) => fact.id === "organizer")?.label, "Hosted by Festival Club");
  }
});

test("refuses Ticket Tailor organiser pages pre-fetch and on direct organiser HTML without yielding 'Buy tickets'", async () => {
  const res = await POST(request("https://www.tickettailor.com/events/minetymusicfestival"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "unsupported_url");
  assert.match(body.error.message, /organiser's page/i);
  assert.equal(pageCalls.length, 0);

  const direct = ticketTailorEvent(fixture("organiser.synthetic.html"), parseTicketTailorUrl("https://www.tickettailor.com/events/minetymusicfestival/2297455"));
  assert.equal(direct?.kind, "not_event");
});
