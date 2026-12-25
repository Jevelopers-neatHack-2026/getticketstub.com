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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ttm-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseThaiTicketMajorUrl } = await import("../src/customer/studio/research/thaiticketmajor.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/thaiticketmajor/${name}`, import.meta.url), "utf8");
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
  setTransport(async (u) => {
    pageCalls.push(u.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (u) => {
    assert.match(String(u), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes ThaiTicketMajor /concert/*.html and refuses booking search, category index, and lookalikes", () => {
  const link = parseThaiTicketMajorUrl("https://thaiticketmajor.com/concert/bigbang-2026-2027-world-tour-xx-cosmos-in-bangkok.html?utm=1");
  assert.equal(link?.kind, "event");
  assert.equal(link.url, "https://www.thaiticketmajor.com/concert/bigbang-2026-2027-world-tour-xx-cosmos-in-bangkok.html");

  for (const url of [
    "https://booking.thaiticketmajor.com/search/?q=Bangkok",
    "https://booking.thaiticketmajor.com/booking/123",
    "https://www.thaiticketmajor.com/",
    "https://www.thaiticketmajor.com/concert/",
    "https://www.thaiticketmajor.com/search/?q=Bangkok",
  ]) {
    assert.equal(parseThaiTicketMajorUrl(url)?.kind, "not_event", url);
  }
  for (const url of [
    "https://thaiticketmajor.com.evil.example/concert/show.html",
    "https://notthaiticketmajor.com/concert/show.html",
  ]) {
    assert.equal(parseThaiTicketMajorUrl(url), undefined, url);
  }
});

test("Bangkok concert synthetic fixture maps Thai venue, 2026-11-07 with 8th choice, and source ThaiTicketMajor", async () => {
  setTransport(async () => new Response(fixture("bigbang-bangkok.synthetic.html")));
  const res = await POST(request("https://www.thaiticketmajor.com/concert/bigbang-2026-2027-world-tour-xx-cosmos-in-bangkok.html"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "BIGBANG 2026-2027 WORLD TOUR < XX : COSMOS > IN BANGKOK");
  assert.equal(event.dateISO, "2026-11-07");
  assert.equal(event.venue, "ราชมังคลากีฬาสถาน");
  assert.equal(event.city, "Bangkok");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2026-11-07", "2026-11-08"]);
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "ThaiTicketMajor" && f.provenance === "live"));
});

test("Buddhist-era year 2569 in page text never produces a year 2569 date", async () => {
  setTransport(async () => new Response(fixture("be-year-text-only.synthetic.html")));
  const res = await POST(request("https://www.thaiticketmajor.com/concert/be-year-test.html"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unreadable_link");
});

test("booking search is refused without fetching, saved search HTML never yields a stub, and 404/403 yield expected codes", async () => {
  let res = await POST(request("https://booking.thaiticketmajor.com/search/?q=Bangkok"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("booking-search.synthetic.html")));
  res = await POST(request("https://www.thaiticketmajor.com/concert/search-shell.html"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unreadable_link");

  setTransport(async () => new Response("Not Found", { status: 404 }));
  res = await POST(request("https://www.thaiticketmajor.com/concert/missing-show.html"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(fixture("access-denied.synthetic.html"), { status: 403 });
  });
  res = await POST(request("https://www.thaiticketmajor.com/concert/bigbang-2026-2027-world-tour-xx-cosmos-in-bangkok.html"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "thaiticketmajor");
  assert.equal(pageCalls.length, 1);
});
