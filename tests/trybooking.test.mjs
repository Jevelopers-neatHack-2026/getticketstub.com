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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-trybooking-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseTryBookingUrl } = await import("../src/customer/studio/research/trybooking.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/trybooking/${name}`, import.meta.url), "utf8");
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

test("canonicalizes TryBooking AU/NZ/UK event codes and refuses country homes/search/lookalikes", () => {
  const au = parseTryBookingUrl("https://trybooking.com/CYXYZ");
  assert.equal(au?.kind, "event");
  assert.equal(au.url, "https://www.trybooking.com/CYXYZ");

  const nz = parseTryBookingUrl("https://www.trybooking.co.nz/NZ1234");
  assert.equal(nz?.kind, "event");
  assert.equal(nz.url, "https://www.trybooking.com/nz/NZ1234");

  const uk = parseTryBookingUrl("https://trybooking.co.uk/UK5678");
  assert.equal(uk?.kind, "event");
  assert.equal(uk.url, "https://www.trybooking.com/uk/UK5678");

  for (const nonEvent of [
    "https://www.trybooking.com/",
    "https://www.trybooking.com/au",
    "https://www.trybooking.com/nz/",
    "https://www.trybooking.com/uk/",
    "https://www.trybooking.co.uk/",
    "https://www.trybooking.com/events",
  ]) {
    assert.equal(parseTryBookingUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseTryBookingUrl("https://trybooking.evil.example/CYXYZ"), undefined);
});

test("deduplicates .co.nz and .com/nz TryBooking URLs in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://www.trybooking.co.nz/NZ1234",
    "https://www.trybooking.com/nz/NZ1234?ref=fb",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps AU and NZ local dates cleanly and refuses country landing pages without creating a stub", async () => {
  setTransport(async () => new Response(fixture("melbourne-comedy.synthetic.html"), { status: 200 }));
  const auRes = await POST(request("https://www.trybooking.com/CYXYZ"));
  assert.equal(auRes.status, 200);
  const au = await auRes.json();
  assert.equal(au.title, "Melbourne Comedy Showcase");
  assert.equal(au.dateISO, "2026-11-14");
  assert.equal(au.city, "Melbourne");
  assert.equal(au.facts.find((f) => f.id === "date")?.source, "TryBooking");

  setTransport(async () => new Response(fixture("auckland-nz.synthetic.html"), { status: 200 }));
  const nzRes = await POST(request("https://www.trybooking.co.nz/NZ1234"));
  assert.equal(nzRes.status, 200);
  const nz = await nzRes.json();
  assert.equal(nz.dateISO, "2026-11-21", "12:00Z is Nov 21 01:00 NZDT");
  assert.equal(nz.city, "Auckland");

  pageCalls = [];
  const pre = await POST(request("https://www.trybooking.com/uk/"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("landing-uk.capture-shape.html"), { status: 200 }));
  const postLanding = await POST(request("https://www.trybooking.co.uk/UKHOME"));
  assert.equal(postLanding.status, 422);
});
