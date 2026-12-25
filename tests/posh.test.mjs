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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-posh-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parsePoshUrl } = await import("../src/customer/studio/research/posh.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/posh/${name}`, import.meta.url), "utf8");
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

test("recognizes Posh /e/{slug} links and refuses explore/non-event/lookalike URLs offline", () => {
  const ok = parsePoshUrl("https://www.posh.vip/e/impact-nye?t=xyz");
  assert.equal(ok?.kind, "event");
  assert.equal(ok.url, "https://posh.vip/e/impact-nye");

  for (const path of ["/", "/explore", "/terms/event-organizer-terms"]) {
    assert.equal(parsePoshUrl(`https://posh.vip${path}`)?.kind, "not_event", path);
  }
  for (const bad of ["https://notposh.vip/e/impact-nye", "https://posh.vip.evil.example/e/impact-nye"]) {
    assert.equal(parsePoshUrl(bad), undefined, bad);
  }
});

test("parses live Posh pipe title and synthetic missing-address, extra-pipe, and year-boundary fixtures", async () => {
  // Live 2026-12-24 IMPACT NYE (Dec 31, 2026)
  setTransport(async () => new Response(fixture("impact-nye.html")));
  const live = await (await POST(request("https://posh.vip/e/impact-nye"))).json();
  assert.equal(live.title, "IMPACT NYE");
  assert.equal(live.dateISO, "2026-12-31");
  assert.equal(live.venue, "Building 64");
  assert.equal(live.facts.find((f) => f.id === "organizer")?.label, "Hosted by ELEVENTH HOUSE");
  assert.equal(live.facts.find((f) => f.id === "date")?.source, "Posh");
  assert.equal(live.facts.find((f) => f.id === "date")?.confidence, 0.75);

  // Missing address + Jan 1 year boundary
  setTransport(async () => new Response(fixture("no-address-year-boundary.synthetic.html")));
  const ny = await (await POST(request("https://posh.vip/e/midnight-countdown"))).json();
  assert.equal(ny.title, "Midnight Countdown");
  assert.equal(ny.dateISO, "2027-01-01");
  assert.equal(ny.venue, undefined);
  assert.equal(ny.facts.find((f) => f.id === "organizer")?.label, "Hosted by Night Owls");

  // Extra pipes inside event title + comma-separated city/state
  setTransport(async () => new Response(fixture("extra-pipes.synthetic.html")));
  const pipes = await (await POST(request("https://posh.vip/e/dnb-late-night"))).json();
  assert.equal(pipes.title, "DRUM & BASS | LATE NIGHT");
  assert.equal(pipes.dateISO, "2027-02-06");
  assert.equal(pipes.venue, "Warehouse 9");
  assert.equal(pipes.city, "Brooklyn");
  assert.equal(pipes.facts.find((f) => f.id === "organizer")?.label, "Hosted by Sub Collective");
});

test("degrades cleanly to generic title parse on unrecognized title format and refuses explore/private events", async () => {
  setTransport(async () => new Response(fixture("unrecognized-title.synthetic.html")));
  const fallbackRes = await POST(request("https://posh.vip/e/warehouse-sessions"));
  assert.equal(fallbackRes.status, 200);
  const fallback = await fallbackRes.json();
  assert.equal(fallback.title, "Warehouse Sessions");
  assert.equal(fallback.dateISO, "2027-02-20");
  assert.equal(fallback.facts.find((f) => f.id === "date")?.confidence, 0.5);

  setTransport(async () => new Response(fixture("private.synthetic.html")));
  const privRes = await POST(request("https://posh.vip/e/secret-room"));
  assert.equal(privRes.status, 422);
  const privJson = await privRes.json();
  assert.equal(privJson.error.code, "access_restricted");
  assert.match(privJson.error.message, /private or password-protected/i);
  assert.equal(privJson.fallback?.kind, "manual_event");

  // Explore page refused with 0 fetch
  pageCalls = [];
  setTransport(async (url) => {
    pageCalls.push(url.href);
    throw new Error("Unexpected page request");
  });
  const exploreRes = await POST(request("https://posh.vip/explore"));
  assert.equal(exploreRes.status, 422);
  assert.equal((await exploreRes.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);
});
