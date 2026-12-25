import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-luma-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseLumaUrl } = await import("../src/customer/studio/research/luma.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");
const { EVENT_SPEC } = await import("../src/server/events.ts");
const { OPS_SPEC } = await import("../src/server/observability/schema.ts");
const { memoryCollector, setOpsSink } = await import("../src/server/observability/sink.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/luma/${name}`, import.meta.url), "utf8");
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

test("recognizes Luma event hosts/paths offline, strips query strings, and blocks private/non-event/lookalike hosts", () => {
  for (const [raw, expected] of [
    ["https://luma.com/s5blr882", "https://luma.com/s5blr882"],
    ["https://lu.ma/s5blr882?utm_source=x#hash", "https://luma.com/s5blr882"],
    ["https://www.luma.com/s5blr882", "https://luma.com/s5blr882"],
    ["https://WWW.LU.MA/e/evt-1234abcd?tk=private", "https://luma.com/e/evt-1234abcd"],
    ["lu.ma/event/evt-9988zzyy", "https://luma.com/event/evt-9988zzyy"],
    ["https://lu.ma/embed/event/evt-1234abcd/simple?foo=bar", "https://luma.com/embed/event/evt-1234abcd/simple"],
  ]) {
    const parsed = parseLumaUrl(raw);
    assert.equal(parsed?.kind, "event", raw);
    assert.equal(parsed.url, expected, raw);
  }

  for (const path of ["/", "/discover", "/user/usr-123", "/create", "/home"]) {
    assert.equal(parseLumaUrl(`https://luma.com${path}`)?.kind, "not_event", path);
  }
  for (const priv of ["https://luma.com/join/abc123", "https://luma.link/abc", "https://o.lu.ma/abc"]) {
    assert.equal(parseLumaUrl(priv)?.kind, "private", priv);
  }
  for (const other of [
    "https://luma.ai/s5blr882",
    "https://notluma.com/s5blr882",
    "https://luma.com.evil.example/s5blr882",
    "https://lu.ma.example.com/s5blr882",
    "https://u:p@luma.com/s5blr882",
  ]) {
    assert.equal(parseLumaUrl(other), undefined, other);
  }
});

test("deduplicates lu.ma and luma.com canonical URLs in bulk paste (#141)", () => {
  const parsed = parseBatchPaste("lu.ma/s5blr882?utm_medium=social\nhttps://www.luma.com/s5blr882");
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
  assert.equal(parsed.rows[0].dedupeKey, "https://luma.com/s5blr882");
});

test("canonicalizing www.lu.ma keeps /e/evt-* within INTAKE_LIMITS.redirects and refuses non-Luma or calendar redirects", async () => {
  assert.equal(INTAKE_LIMITS.redirects, 3);
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (url.pathname === "/e/evt-Abc12345") {
      return new Response(null, { status: 307, headers: { location: "https://luma.com/event/evt-Abc12345" } });
    }
    if (url.pathname === "/event/evt-Abc12345") {
      return new Response(null, { status: 307, headers: { location: "https://luma.com/s5blr882" } });
    }
    return new Response(fixture("online-neathack.html"));
  });
  const ok = await POST(request("https://www.lu.ma/e/evt-Abc12345?utm_source=test"));
  assert.equal(ok.status, 200);
  assert.equal(pageCalls[0], "https://luma.com/e/evt-Abc12345");
  assert.equal(pageCalls.length, 3);

  // Redirect to a non-Luma destination is refused before requesting it
  pageCalls = [];
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(null, { status: 302, headers: { location: "https://example.com/phish" } });
  });
  const nonLuma = await POST(request("https://luma.com/e/evt-Abc12345"));
  assert.equal(nonLuma.status, 422);
  assert.equal((await nonLuma.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 1);

  // Redirect landing on a Luma calendar/profile gets the Luma not-event refusal without fetching discover
  pageCalls = [];
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(null, { status: 302, headers: { location: "https://luma.com/discover" } });
  });
  const cal = await POST(request("https://luma.com/e/evt-Abc12345"));
  assert.equal(cal.status, 422);
  const calJson = await cal.json();
  assert.equal(calJson.error.code, "unsupported_url");
  assert.match(calJson.error.message, /calendar or profile/i);
  assert.equal(pageCalls.length, 1);
});

test("maps live online/multi-day/sold-out capture without querying weather for 'Online', plus synthetic fixtures & title fallback", async () => {
  // Live 2026-12-24 neatHack fixture (online hackathon, multi-day, sold-out, organizers)
  setTransport(async () => new Response(fixture("online-neathack.html")));
  const liveRes = await POST(request("https://lu.ma/s5blr882?tk=secret"));
  assert.equal(liveRes.status, 200);
  const liveEvent = await liveRes.json();
  assert.equal(liveEvent.title, "neatHack");
  assert.equal(liveEvent.dateISO, "2026-10-10");
  assert.equal(liveEvent.sourceUrl, "https://luma.com/s5blr882");
  assert.equal(liveEvent.city, undefined);
  assert.equal(weatherCalls.length, 0, "Online events never call Open-Meteo for 'Online'");
  assert.equal(liveEvent.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(liveEvent.facts.find((f) => f.id === "date_range")?.value, "2026-10-10 – 2026-10-12");
  assert.equal(liveEvent.facts.find((f) => f.id === "organizer")?.label, "Hosted by neatlogs");
  assert.equal(liveEvent.facts.find((f) => f.id === "price")?.label, "Free · Sold out");
  assert.equal(liveEvent.facts.find((f) => f.id === "date")?.source, "Luma");
  assert.equal(liveEvent.assets?.[0]?.status, "unknown");
  assert.ok(!JSON.stringify(liveEvent).includes("secret"));

  // In-person fixture: strips " · Luma" suffix and maps venue/city/price
  setTransport(async () => new Response(fixture("in-person.synthetic.html")));
  const inPersonRes = await POST(request("https://luma.com/synth-jam"));
  assert.equal(inPersonRes.status, 200);
  const inPerson = await inPersonRes.json();
  assert.equal(inPerson.title, "Late Night Synth Jam");
  assert.equal(inPerson.venue, "Baby's All Right");
  assert.equal(inPerson.city, "Brooklyn");
  assert.equal(inPerson.facts.find((f) => f.id === "price")?.label, "$25");

  // Cancelled fixture
  setTransport(async () => new Response(fixture("cancelled.synthetic.html")));
  const cancelled = await (await POST(request("https://luma.com/roof-party"))).json();
  assert.equal(cancelled.facts.find((f) => f.id === "status")?.label, "Cancelled");

  // Hidden-location fixture keeps venue pending instead of guessing
  setTransport(async () => new Response(fixture("hidden-venue.synthetic.html")));
  const hidden = await (await POST(request("https://luma.com/secret-loft"))).json();
  assert.equal(hidden.venue, undefined);
  assert.equal(hidden.facts.find((f) => f.id === "venue")?.provenance, "pending");

  // Missing/malformed JSON-LD falls back to low-confidence title parser cleanly
  setTransport(async () => new Response(fixture("title-only.synthetic.html")));
  const fallbackRes = await POST(request("https://luma.com/founder-coffee"));
  assert.equal(fallbackRes.status, 200);
  const fallback = await fallbackRes.json();
  assert.equal(fallback.title, "Founder Coffee Meetup");
  assert.equal(fallback.dateISO, "2026-11-18");
  assert.equal(fallback.facts.find((f) => f.id === "date")?.confidence, 0.5);
});

test("enforces useful Luma failures, zero-fetch for /join/ and short links, no URL echo, and demo_only in preview", async () => {
  for (const url of ["https://luma.com/join/guest-123?secret=1", "https://luma.link/x", "https://o.lu.ma/y"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    const body = await res.json();
    assert.equal(body.error.code, "unsupported_url");
    assert.match(body.error.message, /personal Luma link/i);
    assert.ok(!JSON.stringify(body).includes("secret"));
  }
  assert.equal(pageCalls.length, 0);

  // Discover / user / create refused pre-fetch
  const discRes = await POST(request("https://luma.com/discover"));
  assert.equal(discRes.status, 422);
  assert.equal((await discRes.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  // 404 returns not_found
  setTransport(async () => new Response("missing", { status: 404 }));
  const r404 = await POST(request("https://luma.com/missing-show?tk=nope"));
  assert.equal(r404.status, 404);
  const b404 = await r404.json();
  assert.equal(b404.error.code, "not_found");
  assert.ok(!JSON.stringify(b404).includes("nope"));

  // Too many redirects -> 422 unsupported_url
  setTransport(async (u) => new Response(null, { status: 302, headers: { location: `${u.origin}/e/evt-1234abcd` } }));
  const rLoops = await POST(request("https://luma.com/e/evt-1234abcd"));
  assert.equal(rLoops.status, 422);
  assert.equal((await rLoops.json()).error.code, "unsupported_url");

  // 403 challenge / 429 / 5xx fixed error messages
  setTransport(async () => new Response("Just a moment", { status: 403, headers: { "cf-mitigated": "challenge" } }));
  assert.equal((await POST(request("https://luma.com/blocked"))).status, 422);

  setTransport(async () => new Response("rate limited", { status: 429 }));
  const r429 = await POST(request("https://luma.com/rate-limit"));
  assert.equal(r429.status, 422);
  assert.equal((await r429.json()).error.code, "access_restricted");

  setTransport(async () => new Response("boom", { status: 503 }));
  const r503 = await POST(request("https://luma.com/down"));
  assert.equal(r503.status, 422);
  assert.equal((await r503.json()).error.code, "unreadable_link");

  // Demo mode stays demo_only for non-fixture Luma links
  process.env.TICKETSTUB_RUNTIME_MODE = "demo";
  const demo = await POST(request("https://luma.com/private-demo-test"));
  assert.equal(demo.status, 422);
  assert.equal((await demo.json()).error.code, "demo_only");
});

test("records luma in research_started and source_fetch observability telemetry (#142)", async () => {
  assert.ok(EVENT_SPEC.research_started.source.includes("luma"));
  assert.ok(OPS_SPEC.source_fetch.source.includes("luma"));
  const sink = memoryCollector();
  setOpsSink(sink);
  try {
    setTransport(async () => new Response(fixture("online-neathack.html")));
    const res = await POST(request("https://luma.com/s5blr882"));
    assert.equal(res.status, 200);
    assert.ok(sink.events.some((e) => e.name === "source_fetch" && e.fields.source === "luma" && e.fields.outcome === "ok"));
    const db = new DatabaseSync(join(scratch, "test.sqlite"), { readOnly: true });
    try {
      const row = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'research_started' AND json_extract(fields, '$.source') = 'luma'").get();
      assert.ok(Number(row?.n) >= 1);
    } finally {
      db.close();
    }
  } finally {
    setOpsSink(undefined);
  }
});
