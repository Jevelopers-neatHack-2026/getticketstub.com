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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketleap-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseTicketLeapUrl } = await import("../src/customer/studio/research/ticketleap.ts");
const { parseLeapUrl } = await import("../src/customer/studio/research/leap.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketleap/${name}`, import.meta.url), "utf8");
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

test("recognizes TicketLeap buyer hosts, canonicalizes ticketleap.events, keeps disjoint from Leap, and refuses storefront/private/admin", () => {
  const tlEvents = parseTicketLeapUrl("https://www.ticketleap.events/tickets/midnight-comedy-show?utm_source=ig");
  assert.equal(tlEvents?.kind, "event");
  assert.equal(tlEvents.url, "https://events.ticketleap.com/tickets/midnight-comedy-show");
  assert.equal(tlEvents.fallbackTitle, "Midnight Comedy Show");

  // Coordinated Leap Event Technology check: TicketLeap URLs do not match leap.ts.
  assert.equal(parseLeapUrl("https://events.ticketleap.com/tickets/midnight-comedy-show"), undefined);

  for (const nonEvent of [
    "https://events.ticketleap.com/events/brightline-presents",
    "https://events.ticketleap.com/my-tickets/login",
    "https://events.ticketleap.com/receipt/12345",
    "https://admin.ticketleap.com/",
    "https://admin.ticketleap.events/",
    "https://www.ticketleap.com/",
  ]) {
    assert.equal(parseTicketLeapUrl(nonEvent)?.kind, "not_event", nonEvent);
  }
  assert.equal(parseTicketLeapUrl("https://ticketleap.evil.example/tickets/show"), undefined);
});

test("deduplicates www.ticketleap.events and events.ticketleap.com in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://www.ticketleap.events/tickets/midnight-comedy-show?a=1",
    "https://events.ticketleap.com/tickets/midnight-comedy-show",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps synthetic structured buyer pages from both hosts with canonical citations", async () => {
  const canonical = "https://events.ticketleap.com/tickets/synthetic-show";
  const image = "https://images.example.test/synthetic-show.jpg";
  const event = {
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: "The Lantern Ensemble",
    startDate: "2027-06-12T20:00:00-04:00",
    doorTime: "2027-06-12T19:00:00-04:00",
    location: { "@type": "Place", name: "Paper Hall", address: { "@type": "PostalAddress", addressLocality: "Exampleton" } },
    image,
  };
  setTransport(async (url) => {
    pageCalls.push(url.href);
    assert.equal(url.href, canonical);
    return new Response(`<title>Tempting Page Title</title><script type="application/ld+json">${JSON.stringify(event)}</script>`);
  });

  for (const host of ["events.ticketleap.com", "www.ticketleap.events"]) {
    const res = await POST(request(`https://${host}/tickets/synthetic-show?ref=test`));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.title, event.name);
    assert.equal(body.dateISO, "2027-06-12");
    assert.equal(body.venue, "Paper Hall");
    assert.equal(body.city, "Exampleton");
    assert.equal(body.sourceUrl, canonical);
    const doors = body.facts.find((fact) => fact.id === "doors");
    assert.equal(doors?.value, "19:00");
    for (const id of ["date", "doors", "venue", "city"]) {
      const fact = body.facts.find((item) => item.id === id);
      assert.equal(fact?.source, "TicketLeap");
      assert.equal(fact?.sourceUrl, canonical);
    }
    assert.equal(body.assets?.[0]?.sourceUrl, image);
    assert.equal(body.assets?.[0]?.status, "unknown");
  }
  assert.deepEqual(pageCalls, [canonical, canonical]);
});

test("refuses unrelated structured events despite a tempting buyer page title on both hosts", async () => {
  const canonical = "https://events.ticketleap.com/tickets/synthetic-show";
  const events = [
    { "@type": "MusicEvent", name: "First Unrelated Concert", startDate: "2027-06-12T20:00:00-04:00" },
    { "@type": "MusicEvent", name: "Second Unrelated Concert", startDate: "2027-06-13T20:00:00-04:00" },
  ];
  setTransport(async (url) => {
    pageCalls.push(url.href);
    assert.equal(url.href, canonical);
    return new Response(`<title>Tempting Page Title</title><script type="application/ld+json">${JSON.stringify(events)}</script>`);
  });

  for (const host of ["events.ticketleap.com", "www.ticketleap.events"]) {
    const res = await POST(request(`https://${host}/tickets/synthetic-show`));
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.error.code, "unsupported_url");
    assert.equal(body.title, undefined);
    assert.doesNotMatch(JSON.stringify(body), /First Unrelated Concert|Second Unrelated Concert|Tempting Page Title/);
  }
  assert.deepEqual(pageCalls, [canonical, canonical]);
});

test("refuses storefronts pre-fetch, never emits '... Events Home' stubs, and prefills manual fallback on JS-only buyer shell", async () => {
  const pre = await POST(request("https://events.ticketleap.com/events/brightline-presents"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async () => new Response(fixture("storefront.synthetic.html"), { status: 200 }));
  const storefrontRes = await POST(request("https://events.ticketleap.com/tickets/brightline-presents"));
  assert.equal(storefrontRes.status, 422);
  assert.doesNotMatch(JSON.stringify(await storefrontRes.json()), /Events Home/);

  setTransport(async () => new Response(fixture("login-my-tickets.capture.html"), { status: 200 }));
  const loginRes = await POST(request("https://events.ticketleap.com/tickets/login-capture"));
  assert.equal(loginRes.status, 422);

  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("event-shell.synthetic.html"), { status: 200 });
  });
  const shellRes = await POST(request("https://www.ticketleap.events/tickets/midnight-comedy-show"));
  assert.equal(shellRes.status, 422);
  const shellBody = await shellRes.json();
  assert.equal(shellBody.error.code, "access_restricted");
  assert.equal(shellBody.fallback?.title, "Midnight Comedy Show");
  assert.equal(shellBody.fallback?.url, "https://events.ticketleap.com/tickets/midnight-comedy-show");
});

test("missing TicketLeap listing 301 -> 404 returns specific TicketLeap not_found message", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (url.pathname === "/tickets/missing-listing") {
      return new Response(null, { status: 301, headers: { location: "https://events.ticketleap.com/events/missing-listing" } });
    }
    return new Response("Page Not Found", { status: 404 });
  });
  const res = await POST(request("https://www.ticketleap.events/tickets/missing-listing"));
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error.code, "not_found");
  assert.match(body.error.message, /TicketLeap event wasn't found/i);
});
