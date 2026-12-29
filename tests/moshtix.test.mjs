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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-moshtix-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseMoshtixUrl } = await import("../src/customer/studio/research/moshtix.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/moshtix/${name}`, import.meta.url), "utf8");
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

test("recognizes AU and NZ Moshtix event URLs and refuses home, search, news, and lookalikes", () => {
  const au = parseMoshtixUrl("https://moshtix.com.au/v2/event/australian-folk-music-awards-2026/196961?autoredirect=true");
  assert.equal(au?.kind, "event");
  assert.equal(au.url, "https://www.moshtix.com.au/v2/event/australian-folk-music-awards-2026/196961");

  const nz = parseMoshtixUrl("https://www.moshtix.co.nz/v2/event/auckland-folk-festival-2027/199233");
  assert.equal(nz?.kind, "event");
  assert.equal(nz.tld, "co.nz");

  for (const path of ["/", "/v2/", "/v2/search?q=folk", "/v2/venue/123", "/v2/news/moshtix-join-the-ticketmaster-family/10456", "/v2/event/a/0"]) {
    assert.equal(parseMoshtixUrl(`https://www.moshtix.com.au${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://moshtix.com.au.evil.example/v2/event/a/1",
    "https://notmoshtix.com.au/v2/event/a/1",
    "https://moshtix.com/v2/event/a/1",
  ]) {
    assert.equal(parseMoshtixUrl(url), undefined, url);
  }
});

test("sanitized live AU capture maps title, 2026-10-21, Brunswick Ballroom, Melbourne with source Moshtix", async () => {
  setTransport(async () => new Response(fixture("au-folk-awards.html")));
  const res = await POST(request("https://www.moshtix.com.au/v2/event/australian-folk-music-awards-2026/196961"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "AUSTRALIAN FOLK MUSIC AWARDS 2026");
  assert.equal(event.dateISO, "2026-10-21");
  assert.equal(event.venue, "Brunswick Ballroom");
  assert.equal(event.city, "Melbourne");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Moshtix" && f.provenance === "live"));
});

test("multi-node fixture selects the node matching requested event ID even when not first", async () => {
  setTransport(async () => new Response(fixture("multi-node-reordered.synthetic.html")));
  const res = await POST(request("https://www.moshtix.com.au/v2/event/australian-folk-music-awards-2026/196961"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "AUSTRALIAN FOLK MUSIC AWARDS 2026");
  assert.equal(event.dateISO, "2026-10-21");
  assert.equal(event.venue, "Brunswick Ballroom");
  assert.equal(event.city, "Melbourne");
});

test("sanitized live NZ Festival capture parses with source Moshtix and New Zealand country", async () => {
  setTransport(async () => new Response(fixture("nz-auckland-folk.html")));
  const res = await POST(request("https://www.moshtix.co.nz/v2/event/auckland-folk-festival-2027/199233"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.type, "concert");
  assert.equal(event.title, "Auckland Folk Festival 2027");
  assert.equal(event.dateISO, "2027-01-29");
  assert.equal(event.venue, "Kumeu Showgrounds");
  assert.equal(event.city, "Kumeu");
  assert.equal(event.facts.find((f) => f.id === "country")?.value, "New Zealand");
});

test("Moshtix home page is refused without fetching and saved home HTML never yields a stub", async () => {
  const res = await POST(request("https://www.moshtix.com.au/v2/"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("au-home.html")));
  const homeHtmlRes = await POST(request("https://www.moshtix.com.au/v2/event/home-only/999999"));
  assert.equal(homeHtmlRes.status, 422);
  assert.equal((await homeHtmlRes.json()).error.code, "unreadable_link");
});

for (const [label, location] of [
  ["relative search", "/v2/search"],
  ["different event ID", "/v2/event/different-show/196962"],
  ["different market", "https://www.moshtix.co.nz/v2/event/same-number/196961"],
]) {
  test(`rejects ${label} redirect`, async () => {
    const url = "https://www.moshtix.com.au/v2/event/australian-folk-music-awards-2026/196961";
    setTransport(async (u) => {
      pageCalls.push(u.href);
      if (u.href === url) return new Response(null, { status: 302, headers: { location } });
      return new Response(fixture("au-folk-awards.html"));
    });

    const res = await POST(request(url));
    assert.equal(res.status, 422);
    assert.equal((await res.json()).error.code, "unsupported_url");
    assert.deepEqual(pageCalls, [url]);
  });
}

test("accepts a same-host relative redirect that preserves the Moshtix event ID", async () => {
  const url = "https://www.moshtix.com.au/v2/event/australian-folk-music-awards-2026/196961";
  const redirectedUrl = "https://www.moshtix.com.au/v2/event/updated-event-slug/196961";
  setTransport(async (u) => {
    pageCalls.push(u.href);
    if (u.href === url) {
      return new Response(null, {
        status: 302,
        headers: { location: "/v2/event/updated-event-slug/196961" },
      });
    }
    return new Response(fixture("au-folk-awards.html"));
  });

  const res = await POST(request(url));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2026-10-21");
  assert.deepEqual(pageCalls, [url, redirectedUrl]);
});

test("Moshtix uses Australian region names and abbreviations for UTC ranges", async () => {
  const { moshtixEvent } = await import("../src/customer/studio/research/moshtix.ts");
  const link = parseMoshtixUrl("https://www.moshtix.com.au/v2/event/synthetic/123");
  const event = (region, startDate = "2026-01-01T13:30:00Z", endDate = "2026-01-02T13:30:00Z", eventLink = link) => {
    const node = { "@type": "Event", name: "Synthetic event", startDate, endDate, location: { "@type": "Place", address: { addressRegion: region } } };
    return moshtixEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, eventLink).event;
  };
  for (const region of ["WA", "western australia", "QLD", " Queensland "]) {
    const result = event(region);
    assert.equal(result.dateISO, "2026-01-01", region);
    assert.equal(result.facts.find((f) => f.id === "date_range")?.value, "2026-01-01 – 2026-01-02", region);
  }
  for (const region of ["NSW", "New South Wales", "ACT", "Australian Capital Territory", "VIC", "Victoria", "TAS", "Tasmania"]) {
    assert.equal(event(region).dateISO, "2026-01-02", region);
  }
  for (const region of ["SA", "South Australia", "NT", "Northern Territory"]) {
    assert.equal(event(region, "2026-01-01T13:15:00Z").dateISO, "2026-01-01", region);
  }
  assert.equal(event("Victoria", "2026-07-01T14:00:00Z").dateISO, "2026-07-02");
  assert.equal(event("Victoria", "2026-01-01T13:30:00Z").dateISO, "2026-01-02");
  assert.equal(event("Victoria", "2026-07-01T13:30:00Z").dateISO, "2026-07-01");
  assert.equal(event(undefined).dateISO, "2026-01-02");
  assert.equal(event("unknown").dateISO, "2026-01-02");
  assert.equal(event("WA", "2026-01-01T23:00:00+08:00", "2026-01-02").dateISO, "2026-01-01");
  const nz = parseMoshtixUrl("https://www.moshtix.co.nz/v2/event/synthetic/123");
  assert.equal(event("WA", "2026-01-01T12:00:00Z", "2026-01-02T12:00:00Z", nz).dateISO, "2026-01-02");
});

test("relative event identities select only the requested performance", async () => {
  const { moshtixEvent } = await import("../src/customer/studio/research/moshtix.ts");
  const link = parseMoshtixUrl("https://www.moshtix.com.au/v2/event/requested/123");
  const node = (name, identities = {}) => ({ "@type": "Event", name, startDate: "2026-03-04", location: { name: "Hall, Sydney" }, ...identities });
  const extract = (...nodes) => moshtixEvent(`<script type="application/ld+json">${JSON.stringify({ "@graph": nodes })}</script>`, link);
  const selected = (result, name) => {
    assert.equal(result?.event.title, name);
    assert.equal(result.event.sourceUrl, link.url);
    assert.ok(result.event.facts.length > 0);
    assert.ok(result.event.facts.every((fact) => fact.sourceUrl === link.url));
  };

  for (const field of ["url", "@id"]) {
    selected(extract(node("Requested", { [field]: "/v2/event/another-slug/123" })), "Requested");
    selected(extract(node("Other", { url: "/v2/event/other/456" }), node("Requested", { [field]: "/v2/event/requested/123#event" })), "Requested");
    for (const host of ["www.moshtix.com.au", "moshtix.com.au", "WWW.MOSHTIX.COM.AU."]) {
      selected(extract(node("Requested", { [field]: `${host}/v2/event/requested/123` })), "Requested");
    }
    assert.equal(extract(node("Wrong country", { [field]: "www.moshtix.co.nz/v2/event/requested/123" })), undefined);
    assert.equal(extract(node("Conflict", { url: link.url, [field === "url" ? "@id" : "url"]: "moshtix.com.au/v2/event/other/456" })), undefined);
  }
  selected(extract(node("Requested", { url: "../requested/123", "@id": "#event" })), "Requested");
  selected(extract(node("Requested", { url: link.url, "@id": "_:b0" })), "Requested");
  selected(extract(node("Single blank node", { "@id": " _:b1 " })), "Single blank node");
  assert.equal(extract(node("First", { "@id": "_:b0" }), node("Second", { "@id": "_:b1" })), undefined);
  assert.equal(extract(node("Conflict", { url: "/v2/event/other/456", "@id": "_:b0" })), undefined);
  assert.equal(extract(node("Blank URL", { url: "_:b0" })), undefined);
  selected(extract(node("Single fragment", { "@id": "#event" })), "Single fragment");
  assert.equal(extract(node("Other", { "@id": "#one" }), node("Requested", { "@id": "#two" })), undefined);
  assert.equal(extract(node("Conflict", { url: link.url, "@id": "/v2/event/other/456" })), undefined);
  assert.equal(extract(node("Wrong country", { url: "https://www.moshtix.co.nz/v2/event/requested/123" })), undefined);
  assert.equal(extract(node("First", { url: "/v2/event/requested/123" }), node("Second", { url: link.url })), undefined);
  assert.equal(extract(node("Wrong page", { url: "/v2/" })), undefined);
});
