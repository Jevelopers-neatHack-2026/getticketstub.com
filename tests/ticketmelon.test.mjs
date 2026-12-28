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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketmelon-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseTicketmelonUrl, ticketmelonEvent } = await import("../src/customer/studio/research/ticketmelon.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketmelon/${name}`, import.meta.url), "utf8");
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

test("recognizes Ticketmelon /{organizer}/{event} and refuses organiser pages, home, and lookalikes", () => {
  const link = parseTicketmelonUrl("https://ticketmelon.com/holdingonrecords/speedliveinbangkok?utm=1");
  assert.equal(link?.kind, "event");
  assert.equal(link.url, "https://www.ticketmelon.com/holdingonrecords/speedliveinbangkok");

  for (const path of ["/", "/holdingonrecords", "/discover", "/explore/bangkok", "/badboyent/BodyslamSG2026/tickets"]) {
    assert.equal(parseTicketmelonUrl(`https://www.ticketmelon.com${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://ticketmelon.com.evil.example/org/ev",
    "https://notticketmelon.com/org/ev",
  ]) {
    assert.equal(parseTicketmelonUrl(url), undefined, url);
  }
});

test("Bangkok and Singapore structured fixtures map local dates, venue, and city with source Ticketmelon", async () => {
  setTransport(async () => new Response(fixture("bangkok-structured.synthetic.html")));
  let res = await POST(request("https://www.ticketmelon.com/holdingonrecords/speedliveinbangkok"));
  assert.equal(res.status, 200);
  let event = await res.json();
  assert.equal(event.title, "SPEED Live in Bangkok 2026");
  // 2026-11-14T19:00:00Z in Asia/Bangkok (+07:00) -> 2026-11-15
  assert.equal(event.dateISO, "2026-11-15");
  assert.equal(event.venue, "The Street Hall");
  assert.equal(event.city, "Bangkok");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Ticketmelon" && f.provenance === "live"));

  setTransport(async () => new Response(fixture("singapore-structured.synthetic.html")));
  res = await POST(request("https://www.ticketmelon.com/badboyent/BodyslamSG2026"));
  assert.equal(res.status, 200);
  event = await res.json();
  assert.equal(event.title, "Bodyslam Live in Singapore 2026");
  assert.equal(event.dateISO, "2026-12-24");
  assert.equal(event.venue, "The Theatre at Mediacorp");
  assert.equal(event.city, "Singapore");
});

test("live SSR shells without date never invent a date from '2026', organiser pages are refused, and 404 yields not_found", async () => {
  let res = await POST(request("https://www.ticketmelon.com/holdingonrecords"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("organizer-home.synthetic.html")));
  res = await POST(request("https://www.ticketmelon.com/holdingonrecords/org-home-redirect"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");

  for (const [file, url, expectedTitle] of [
    ["speed-bangkok.html", "https://www.ticketmelon.com/holdingonrecords/speedliveinbangkok", "SPEED Live in Bangkok 2026"],
    ["bodyslam-sg.html", "https://www.ticketmelon.com/badboyent/BodyslamSG2026", "Bodyslam Live in Singapore 2026"],
  ]) {
    setTransport(async () => new Response(fixture(file)));
    res = await POST(request(url));
    assert.equal(res.status, 422, file);
    const body = await res.json();
    assert.equal(body.error.code, "access_restricted", file);
    assert.equal(body.fallback.provider, "ticketmelon", file);
    assert.equal(body.fallback.title, expectedTitle, file);
  }

  setTransport(async () => new Response("Not Found", { status: 404 }));
  res = await POST(request("https://www.ticketmelon.com/holdingonrecords/missing-show"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");

  // Queue-it redirect stops on the first fetch without retrying and returns access_restricted for ticketmelon.
  pageCalls = [];
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(null, { status: 302, headers: { location: "https://queue.ticketmelon.com/?c=ticketmelon&e=test" } });
  });
  res = await POST(request("https://www.ticketmelon.com/holdingonrecords/speedliveinbangkok"));
  assert.equal(res.status, 422);
  const queueBody = await res.json();
  assert.equal(queueBody.error.code, "access_restricted");
  assert.equal(queueBody.fallback.provider, "ticketmelon");
  assert.equal(pageCalls.length, 1);
});


test("country objects select Singapore dates and retain attribution in structured and embedded data", () => {
  const link = parseTicketmelonUrl("https://www.ticketmelon.com/example/show");
  const country = { "@type": "Country", name: "Singapore" };
  const startDate = "2026-11-14T16:30:00Z";
  const structured = (addressCountry, start = startDate, end = undefined) =>
    `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Example show", startDate: start, endDate: end,
      location: { "@type": "Place", address: { "@type": "PostalAddress", addressCountry } },
    })}</script>`;
  const embedded = (value, start = startDate) =>
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { event: {
      name: "Example show", startDate: start, country: value,
    } } } })}</script>`;
  const eventFor = (html) => {
    const result = ticketmelonEvent(html, link);
    assert.equal(result?.kind, "ok");
    return result.event;
  };
  for (const html of [structured(country), embedded(country), structured("Singapore"), embedded("Singapore")]) {
    const event = eventFor(html);
    assert.equal(event.dateISO, "2026-11-15");
    assert.equal(event.city, undefined);
    assert.equal(event.venue, undefined);
    const fact = event.facts.find((f) => f.id === "country");
    assert.equal(fact?.value, "Singapore");
    assert.equal(fact?.source, "Ticketmelon");
    assert.equal(fact?.sourceUrl, link.url);
  }
  const range = eventFor(structured(country, "2026-11-14T15:30:00Z", startDate));
  assert.equal(range.dateISO, "2026-11-14");
  assert.equal(range.facts.find((f) => f.id === "date_range")?.value, "2026-11-14 – 2026-11-15");
  for (const html of [structured(country, "2026-11-14"), embedded(country, "2026-11-14")]) {
    assert.equal(eventFor(html).dateISO, "2026-11-14");
  }
  for (const html of [structured({ "@type": "Country", name: {} }), embedded({ "@type": "Country", name: {} })]) {
    const event = eventFor(html);
    assert.equal(event.dateISO, "2026-11-14");
    assert.equal(event.facts.find((f) => f.id === "country"), undefined);
  }
});
