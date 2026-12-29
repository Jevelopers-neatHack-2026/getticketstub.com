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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-puntoticket-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parsePuntoticketUrl } = await import("../src/customer/studio/research/puntoticket.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/puntoticket/${name}`, import.meta.url), "utf8");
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

test("recognizes Punto Ticket event slugs and refuses category, calendar, and lookalike links", () => {
  const link = parsePuntoticketUrl("https://puntoticket.com/faith-no-more-2027?utm_source=x#top");
  assert.equal(link?.kind, "event");
  assert.equal(link.url, "https://www.puntoticket.com/faith-no-more-2027");
  assert.equal(link.canonicalId, "puntoticket:event:faith-no-more-2027");

  for (const path of ["/", "/todos?direct=true", "/teatro", "/musica", "/evento", "/evento/foo", "/paginas/ayuda", "/a%2Fb"]) {
    assert.equal(parsePuntoticketUrl(`https://www.puntoticket.com${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://puntoticket.com.evil.example/faith-no-more-2027",
    "https://notpuntoticket.com/faith-no-more-2027",
    "https://sub.puntoticket.com/faith-no-more-2027",
    "https://u:p@puntoticket.com/faith-no-more-2027",
  ]) {
    assert.equal(parsePuntoticketUrl(url), undefined, url);
  }
});

test("synthetic Santander Arena fixture maps title, 2026-10-17, venue, and Santiago with source Punto Ticket", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(fixture("santander-arena.synthetic.html"));
  });
  const res = await POST(request("https://www.puntoticket.com/the-gathering-2026"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "The Gathering en Santander Arena");
  assert.equal(event.dateISO, "2026-10-17");
  assert.equal(event.venue, "Santander Arena");
  assert.equal(event.city, "Santiago");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Punto Ticket" && f.provenance === "live"));
});

test("sanitized live 2027 capture maps Faith No More en Parque Cerrillos", async () => {
  setTransport(async () => new Response(fixture("faith-no-more-2027.html")));
  const res = await POST(request("https://puntoticket.com/faith-no-more-2027"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Faith No More en Parque Cerrillos");
  assert.equal(event.dateISO, "2027-11-04");
  assert.equal(event.venue, "Parque Cerrillos");
  assert.equal(event.city, "Cerrillos");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Punto Ticket"));
});

test("synthetic concert preserves the lineup and Santiago winter and summer calendar dates", async () => {
  const url = "https://www.puntoticket.com/synthetic-concert";
  const performers = ["Luna", { name: "Sol" }, "", { name: "  " }, "Luna", { name: "Mar" }, "Sol", "Viento", { name: "Nube" }];
  const cases = [
    // 03:30 UTC is still the previous day in winter (UTC-4), but not in summer (UTC-3).
    { startDate: "2026-07-11T03:30:00Z", endDate: "2026-07-12T04:30:00Z", date: "2026-07-10", range: "2026-07-10 – 2026-07-12" },
    // Crossing UTC midnight alone must not create a local date range.
    { startDate: "2026-01-11T03:30:00Z", endDate: "2026-01-12T02:30:00Z", date: "2026-01-11" },
  ];
  for (const { startDate, endDate, date, range } of cases) {
    const schema = { "@context": "https://schema.org", "@type": "MusicEvent", name: "Synthetic Concert", startDate, endDate, performer: performers };
    setTransport(async (u) => {
      pageCalls.push(u.href);
      return new Response(`<script type="application/ld+json">${JSON.stringify(schema)}</script>`);
    });
    const res = await POST(request(url));
    assert.equal(res.status, 200);
    const event = await res.json();
    assert.equal(event.dateISO, date);
    const dateFact = event.facts.find((f) => f.id === "date");
    const rangeFact = event.facts.find((f) => f.id === "date_range");
    const lineup = event.facts.find((f) => f.id === "lineup");
    assert.equal(dateFact?.value, date);
    assert.equal(rangeFact?.value, range);
    assert.equal(lineup?.label, "Luna · Sol · Mar");
    assert.equal(lineup?.value, "Luna, Sol, Mar, Viento, Nube");
    for (const fact of [dateFact, lineup, ...(rangeFact ? [rangeFact] : [])]) {
      assert.equal(fact.source, "Punto Ticket");
      assert.equal(fact.sourceUrl, url);
      assert.equal(fact.provenance, "live");
    }
  }
  assert.deepEqual(pageCalls, [url, url]);
});

test("a single performer matching the event title does not create a lineup", async () => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: "Luna",
    startDate: "2026-01-11T03:30:00Z",
    performer: { name: "luna" },
  };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(schema)}</script>`));
  const res = await POST(request("https://www.puntoticket.com/synthetic-solo"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Luna");
  assert.equal(event.dateISO, "2026-01-11");
  assert.equal(event.facts.find((f) => f.id === "lineup"), undefined);
});

test("calendar and category pages are refused without fetching, saved calendar/category/null-LD HTML never creates a stub", async () => {
  for (const url of ["https://www.puntoticket.com/todos?direct=true", "https://www.puntoticket.com/teatro", "https://www.puntoticket.com/musica"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  // Saved calendar, category, and literal null JSON-LD pages return unreadable_link, never a title stub.
  for (const name of ["todos-calendar.html", "teatro.synthetic.html", "the-gathering-2026-null-ld.html"]) {
    setTransport(async () => new Response(fixture(name)));
    const res = await POST(request("https://www.puntoticket.com/the-gathering-2026"));
    assert.equal(res.status, 422, name);
    assert.equal((await res.json()).error.code, "unreadable_link", name);
  }
});

test("Punto Ticket 404 returns not_found and 403 challenge returns access_restricted for puntoticket", async () => {
  setTransport(async () => new Response("Not Found", { status: 404 }));
  let res = await POST(request("https://www.puntoticket.com/missing-show"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");

  setTransport(async () => new Response("<title>Access Denied</title>", { status: 403 }));
  res = await POST(request("https://www.puntoticket.com/blocked-show"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "puntoticket");
});
