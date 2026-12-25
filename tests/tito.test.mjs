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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-tito-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseTitoUrl, titoEvent } = await import("../src/customer/studio/research/tito.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/tito/${name}`, import.meta.url), "utf8");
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

test("recognizes ti.to event and /with/{ticket} forms, refuses account/home/checkout/lookalike URLs", () => {
  const ev = parseTitoUrl("https://ti.to/scipy/scipy2026?source=conf");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://ti.to/scipy/scipy2026");

  const withTicket = parseTitoUrl("https://www.ti.to/scipy/scipy2026/with/standard");
  assert.equal(withTicket?.kind, "event");
  assert.equal(withTicket.url, "https://ti.to/scipy/scipy2026");

  const acct = parseTitoUrl("https://ti.to/scipy");
  assert.equal(acct?.kind, "not_event");
  assert.match(acct.message, /organiser's page/i);

  for (const nonEv of ["https://ti.to/", "https://ti.to/home", "https://ti.to/scipy/scipy2026/registrations/abc"]) {
    assert.equal(parseTitoUrl(nonEv)?.kind, "not_event", nonEv);
  }
  for (const bad of ["https://scipy.tito.page/scipy2026", "https://ti.to.evil.example/a/b", "https://nottito.io/a/b"]) {
    assert.equal(parseTitoUrl(bad), undefined, bad);
  }
});

test("deduplicates ti.to /with/{ticket} and canonical event URLs in bulk paste (#141)", () => {
  const parsed = parseBatchPaste("ti.to/scipy/scipy2026/with/early-bird?x=1\nhttps://www.ti.to/scipy/scipy2026");
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
});

test("extracts live SciPy 2026 (July 13–19 Minneapolis), Black Is Tech (April 20–24), and synthetic single-day Tito events", async () => {
  // Live 2026-12-24 SciPy 2026 capture
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("scipy2026.html"));
  });
  const scipyRes = await POST(request("https://ti.to/scipy/scipy2026/with/student"));
  assert.equal(scipyRes.status, 200);
  const scipy = await scipyRes.json();
  assert.equal(scipy.title, "SciPy 2026");
  assert.equal(scipy.dateISO, "2026-07-13");
  assert.equal(scipy.city, "Minneapolis");
  assert.equal(scipy.facts.find((f) => f.id === "date_range")?.value, "2026-07-13 – 2026-07-19");
  assert.equal(scipy.facts.find((f) => f.id === "date")?.source, "Tito");
  assert.equal(scipy.facts.find((f) => f.id === "date")?.confidence, 0.75);
  assert.deepEqual(pageCalls, ["https://ti.to/scipy/scipy2026"]);

  // Live 2026-12-24 Black Is Tech 2026 capture (header includes clock times before dates)
  setTransport(async () => new Response(fixture("black-is-tech.html")));
  const bit = await (await POST(request("https://ti.to/black-is-tech/black-is-tech-conference-2026"))).json();
  assert.equal(bit.title, "Black Is Tech Conference 2026");
  assert.equal(bit.dateISO, "2026-04-20");
  assert.equal(bit.facts.find((f) => f.id === "date_range")?.value, "2026-04-20 – 2026-04-24");
  assert.equal(bit.city, "Houston");

  // Single-day synthetic conference fixture
  setTransport(async () => new Response(fixture("single-day.synthetic.html")));
  const single = await (await POST(request("https://ti.to/syseng/day-2027"))).json();
  assert.equal(single.title, "Systems Engineering Day 2027");
  assert.equal(single.dateISO, "2027-03-18");
  assert.equal(single.city, "Seattle");
  assert.equal(single.facts.find((f) => f.id === "date_range"), undefined);
});

test("refuses Tito account and /home pages pre-fetch and on direct account-page HTML without returning 'Events for ...'", async () => {
  pageCalls = [];
  for (const url of ["https://ti.to/scipy", "https://ti.to/home"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url");
  }
  assert.equal(pageCalls.length, 0);

  const direct = titoEvent(fixture("account-page.synthetic.html"), parseTitoUrl("https://ti.to/scipy/placeholder"));
  assert.equal(direct?.kind, "not_event");
  assert.match(direct.message, /organiser's page/i);
});
