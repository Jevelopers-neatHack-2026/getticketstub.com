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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-sympla-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseSymplaUrl } = await import("../src/customer/studio/research/sympla.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/sympla/${name}`, import.meta.url), "utf8");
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
  setTransport(async (u) => {
    pageCalls.push(u.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (u) => {
    weatherCalls.push(String(u));
    assert.match(String(u), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes Sympla event, online-event, and bileto links while refusing listings, produtor, and lookalikes", () => {
  const ev = parseSymplaUrl("https://sympla.com.br/evento/atos-conect/3268248?utm=1");
  assert.equal(ev?.kind, "event");
  assert.equal(ev.url, "https://www.sympla.com.br/evento/atos-conect/3268248");

  const onl = parseSymplaUrl("https://www.sympla.com.br/evento-online/workshop/999001");
  assert.equal(onl?.kind, "event");
  assert.equal(onl.online, true);

  const bil = parseSymplaUrl("https://bileto.sympla.com.br/event/116303");
  assert.equal(bil?.kind, "event");
  assert.equal(bil.bileto, true);

  for (const url of [
    "https://www.sympla.com.br/",
    "https://www.sympla.com.br/eventos/sao-paulo",
    "https://www.sympla.com.br/produtor/karina",
    "https://www.sympla.com.br/sobre-sympla",
  ]) {
    assert.equal(parseSymplaUrl(url)?.kind, "not_event", url);
  }
  for (const url of [
    "https://sympla.com.br.evil.example/evento/a/1",
    "https://notsympla.com.br/evento/a/1",
  ]) {
    assert.equal(parseSymplaUrl(url), undefined, url);
  }
});

test("sanitized live ATOS CONECT capture maps Portuguese dates, venue, and Mendes with source Sympla", async () => {
  setTransport(async () => new Response(fixture("atos-conect.html")));
  const res = await POST(request("https://www.sympla.com.br/evento/atos-conect/3268248"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "ATOS CONECT");
  assert.equal(event.dateISO, "2026-11-20");
  assert.equal(event.venue, "Fazenda monte Hebron");
  assert.equal(event.city, "Mendes");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-11-20 – 2026-11-22");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Sympla" && f.provenance === "live"));
});

test("online Sympla event suppresses weather lookup and pending weather fact", async () => {
  setTransport(async () => new Response(fixture("online.synthetic.html")));
  const res = await POST(request("https://www.sympla.com.br/evento-online/workshop/999001"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2027-03-15");
  assert.equal(event.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(event.facts.some((f) => f.id === "weather"), false);
  assert.equal(weatherCalls.length, 0);
});

test("Sympla listings are refused without fetching and bileto JS shell falls back honestly", async () => {
  for (const url of ["https://www.sympla.com.br/", "https://www.sympla.com.br/eventos/rio-de-janeiro", "https://www.sympla.com.br/produtor/123"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("bileto-shell.synthetic.html")));
  const res = await POST(request("https://bileto.sympla.com.br/event/116303"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "sympla");

  setTransport(async () => new Response(fixture("home.html")));
  const homeRes = await POST(request("https://www.sympla.com.br/evento/home-only/116304"));
  assert.equal(homeRes.status, 422);
  const homeBody = await homeRes.json();
  assert.equal(homeBody.error.code, "access_restricted");
  assert.equal(homeBody.fallback.provider, "sympla");
  assert.equal(homeBody.fallback.title, "");
  assert.ok(!JSON.stringify(homeBody).includes("Ingressos"));

  setTransport(async () => new Response(fixture("city-listing.synthetic.html")));
  const listingRes = await POST(request("https://www.sympla.com.br/evento/city-listing/116305"));
  assert.equal(listingRes.status, 422);
  assert.equal((await listingRes.json()).error.code, "unsupported_url");
});

const structuredUrl = "https://www.sympla.com.br/evento/dados/900001";
const startInstant = "2027-05-02T03:30:00Z";
const endInstant = "2027-05-04T03:30:00Z";
const visibleEvent = `<meta property="og:title" content="Evento visível">
  <p>10 de junho de 2028 a 12 de junho de 2028</p>
  <p>Evento presencial em Local Visível, Recife - PE</p>`;
const nextBlock = (pageProps) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script>`;
const nextEvent = (state, dates) => ({
  name: "Evento hidratado",
  ...dates,
  address: { name: `Local ${state}`, city: state === "AC" ? "Rio Branco" : "São Paulo", state },
});

async function extractInline(html) {
  setTransport(async (url) => {
    assert.equal(url.href, structuredUrl);
    return new Response(html);
  });
  const res = await POST(request(structuredUrl));
  assert.equal(res.status, 200);
  return res.json();
}

function assertMappedEvent(event, { title, venue, city, start, end, confidence }) {
  assert.equal(event.title, title);
  assert.equal(event.venue, venue);
  assert.equal(event.city, city);
  assert.equal(event.dateISO, start);
  assert.equal(event.sourceUrl, structuredUrl);
  for (const [id, value] of [["date", start], ["date_range", `${start} – ${end}`], ["venue", venue], ["city", city]]) {
    const fact = event.facts.find((item) => item.id === id);
    assert.equal(fact?.value, value, id);
    assert.equal(fact?.source, "Sympla", id);
    assert.equal(fact?.sourceUrl, structuredUrl, id);
    assert.equal(fact?.confidence, confidence, id);
  }
}

test("usable JSON-LD takes precedence over conflicting hydration and visible text", async () => {
  const schema = {
    "@context": "https://schema.org",
    "@type": "Event",
    name: "Evento schema",
    startDate: startInstant,
    endDate: endInstant,
    location: { "@type": "Place", name: "Local Schema", address: { addressLocality: "Rio Branco", addressRegion: "AC" } },
  };
  const html = `<script type="application/ld+json">${JSON.stringify(schema)}</script>
    ${nextBlock({ event: nextEvent("SP", { start_date: "2028-01-01", end_date: "2028-01-03" }) })}
    ${visibleEvent}`;
  const event = await extractInline(html);
  assertMappedEvent(event, { title: "Evento schema", venue: "Local Schema", city: "Rio Branco", start: "2027-05-01", end: "2027-05-03", confidence: 0.9 });
});

test("both NEXT_DATA event shapes map local dates when schema is unusable", async () => {
  for (const scenario of [
    { state: "AC", pageProps: { event: nextEvent("AC", { start_date: startInstant, end_date: endInstant }) }, start: "2027-05-01", end: "2027-05-03", city: "Rio Branco" },
    { state: "SP", pageProps: { hydrationData: { event: nextEvent("SP", { startDate: startInstant, endDate: endInstant }) } }, start: "2027-05-02", end: "2027-05-04", city: "São Paulo" },
  ]) {
    const html = `<script type="application/ld+json">{"@type":"Event","name":"Schema sem data"}</script>
      ${nextBlock(scenario.pageProps)} ${visibleEvent}`;
    const event = await extractInline(html);
    assertMappedEvent(event, { title: "Evento hidratado", venue: `Local ${scenario.state}`, city: scenario.city, start: scenario.start, end: scenario.end, confidence: 0.9 });
  }
});

test("malformed NEXT_DATA recovers a visible Portuguese event at lower confidence", async () => {
  const event = await extractInline(`<script id="__NEXT_DATA__" type="application/json">{"props":</script>${visibleEvent}`);
  assertMappedEvent(event, { title: "Evento visível", venue: "Local Visível", city: "Recife", start: "2028-06-10", end: "2028-06-12", confidence: 0.85 });
});
