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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-fienta-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseFientaUrl } = await import("../src/customer/studio/research/fienta.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/fienta/${name}`, import.meta.url), "utf8");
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

test("recognizes Fienta event slugs and refuses reserved, organiser, help, and lookalike links", () => {
  const link = parseFientaUrl("https://www.fienta.com/boston-arimissioon/?utm_source=test#top");
  assert.equal(link?.kind, "event");
  assert.equal(link.url, "https://fienta.com/boston-arimissioon");
  assert.equal(link.canonicalId, "fienta:event:boston-arimissioon");

  for (const path of ["/", "/pricing", "/login", "/help", "/help/organisers/about-us", "/o/3147", "/en", "/events/123", "/a%2Fb"]) {
    assert.equal(parseFientaUrl(`https://fienta.com${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://fienta.com.evil.example/boston-arimissioon",
    "https://notfienta.com/boston-arimissioon",
    "https://sub.fienta.com/boston-arimissioon",
    "https://u:p@fienta.com/boston-arimissioon",
    "https://fienta.com:8443/boston-arimissioon",
  ]) {
    assert.equal(parseFientaUrl(url), undefined, url);
  }
});

test("synthetic Boston fixture maps title, 2026-10-18, and Boston without city-only venue", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(fixture("boston.synthetic.html"));
  });
  const res = await POST(request("https://www.fienta.com/boston-arimissioon?utm=1"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Health3-2-1 Business Mission to Boston");
  assert.equal(event.dateISO, "2026-10-18");
  assert.equal(event.city, "Boston");
  assert.equal(event.venue, undefined);
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-10-18 – 2026-10-23");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Fienta" && f.provenance === "live"));
  assert.deepEqual(pageCalls, ["https://fienta.com/boston-arimissioon"]);
});

test("sanitized live Fienta event capture maps Tallinn campus venue and offset date", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(fixture("ai-accelerator.html"));
  });
  const res = await POST(request("https://fienta.com/ai-accelerator-pre-application-masterclass-with-mentors"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "AI ACCELERATOR: Pre-application masterclass with mentors");
  assert.equal(event.dateISO, "2027-01-12");
  assert.equal(event.venue, "Saturn, Teaduspargi 6/1, Tehnopol campus");
  assert.equal(event.facts.find((f) => f.id === "organizer")?.value, "Science Park Tehnopol");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Fienta"));
});

test("online-only Fienta event suppresses weather lookup and pending weather fact", async () => {
  setTransport(async () => new Response(fixture("online.synthetic.html")));
  const res = await POST(request("https://fienta.com/remote-design-critique"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.dateISO, "2027-02-10");
  assert.equal(event.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(event.facts.some((f) => f.id === "weather"), false);
  assert.equal(weatherCalls.length, 0);
});

test("mixed attendance preserves the physical place in either location order; online mode suppresses it", async () => {
  const url = "https://fienta.com/synthetic-hybrid-workshop";
  const virtual = { "@type": "VirtualLocation", url: "https://join.example/hybrid-workshop" };
  const place = {
    "@type": "Place",
    name: "Harbor Workshop Hall",
    address: { "@type": "PostalAddress", addressLocality: "Tallinn", addressCountry: "Estonia" },
  };
  let node;
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`);
  });

  for (const locations of [[virtual, place], [place, virtual]]) {
    node = {
      "@context": "https://schema.org",
      "@type": "Event",
      name: "Synthetic Hybrid Workshop",
      startDate: "2027-02-10T18:00:00+02:00",
      location: locations,
      eventAttendanceMode: "https://schema.org/MixedEventAttendanceMode",
      organizer: { "@type": "Organization", name: "Workshop Collective" },
    };
    const res = await POST(request(url));
    assert.equal(res.status, 200);
    const event = await res.json();
    assert.equal(event.venue, "Harbor Workshop Hall");
    assert.equal(event.city, "Tallinn");
    for (const [id, value] of [["venue", "Harbor Workshop Hall"], ["city", "Tallinn"], ["country", "Estonia"], ["attendance", "Hybrid"], ["organizer", "Workshop Collective"]]) {
      const fact = event.facts.find((f) => f.id === id);
      assert.equal(fact?.value, value, id);
      assert.equal(fact?.source, "Fienta", id);
      assert.equal(fact?.sourceUrl, url, id);
    }

    node.eventAttendanceMode = "https://schema.org/OnlineEventAttendanceMode";
    weatherCalls.length = 0;
    const onlineRes = await POST(request(url));
    assert.equal(onlineRes.status, 200);
    const online = await onlineRes.json();
    assert.equal(online.venue, undefined);
    assert.equal(online.city, undefined);
    assert.equal(online.facts.find((f) => f.id === "attendance")?.value, "Online");
    assert.equal(online.facts.some((f) => ["venue", "city", "country", "weather"].includes(f.id)), false);
    assert.deepEqual(weatherCalls, []);
  }
  assert.deepEqual(pageCalls, [url, url, url, url]);
});

test("virtual-only Fienta event without a mode never uses the joining link as venue or citation", async () => {
  const url = "https://fienta.com/synthetic-virtual-workshop";
  const joiningLink = "https://join.example/virtual-workshop";
  const node = {
    "@context": "https://schema.org",
    "@type": "Event",
    name: "Synthetic Virtual Workshop",
    startDate: "2027-02-10T18:00:00+02:00",
    location: { "@type": "VirtualLocation", name: joiningLink, url: joiningLink },
  };
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`);
  });
  const res = await POST(request(url));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.venue, undefined);
  assert.equal(event.city, undefined);
  assert.equal(event.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(event.facts.some((f) => f.id === "venue" || f.id === "weather"), false);
  assert.equal(event.sourceUrl, url);
  assert.ok(event.facts.every((f) => f.sourceUrl === url));
  assert.equal(JSON.stringify(event).includes(joiningLink), false);
  assert.deepEqual(pageCalls, [url]);
  assert.deepEqual(weatherCalls, []);
});

test("Fienta home and organiser pages are refused without fetching and saved home HTML never yields a stub", async () => {
  for (const url of ["https://fienta.com/", "https://fienta.com/o/3147", "https://fienta.com/help/fienta/about-us"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("home.html")));
  const homeHtmlRes = await POST(request("https://fienta.com/some-home-redirect"));
  assert.equal(homeHtmlRes.status, 422);
  assert.equal((await homeHtmlRes.json()).error.code, "unsupported_url");
});

test("redirect from slug to organiser page /o/{id} is refused before fetching target", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(null, { status: 301, headers: { location: "https://fienta.com/o/3147" } });
  });
  const res = await POST(request("https://fienta.com/boston-arimissioon"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 1);
});

test("Fienta 403 challenge attributes provider as fienta without retry", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const res = await POST(request("https://fienta.com/some-event"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "fienta");
  assert.equal(pageCalls.length, 1);
});
