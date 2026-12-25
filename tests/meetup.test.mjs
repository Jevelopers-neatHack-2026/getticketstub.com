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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-meetup-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseMeetupUrl, meetupEvent } = await import("../src/customer/studio/research/meetup.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/meetup/${name}`, import.meta.url), "utf8");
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

test("recognizes Meetup event paths with or without trailing slash, strips queries, and rejects home/group/find/lookalikes", () => {
  const noSlash = parseMeetupUrl("https://meetup.com/55-fun-friends/events/317878038?rv=ea2");
  assert.equal(noSlash?.kind, "event");
  assert.equal(noSlash.id, "317878038");
  assert.equal(noSlash.canonicalId, "meetup:event:317878038");
  assert.equal(noSlash.url, "https://www.meetup.com/55-fun-friends/events/317878038/");

  const withSlash = parseMeetupUrl("www.meetup.com/55-fun-friends/events/317878038/");
  assert.equal(withSlash?.kind, "event");
  assert.equal(withSlash.url, noSlash.url);

  for (const path of ["/", "/55-fun-friends/", "/55-fun-friends/events/", "/find/?keywords=tech", "/cities/", "/topics/softwaredev/"]) {
    assert.equal(parseMeetupUrl(`https://www.meetup.com${path}`)?.kind, "not_event", path);
  }
  for (const bad of ["https://notmeetup.com/g/events/123456", "https://meetup.com.evil.example/g/events/123456", "https://meetu.ps/abc"]) {
    assert.equal(parseMeetupUrl(bad), undefined, bad);
  }
});

test("deduplicates Meetup trailing slash and host variants in bulk paste (#141)", () => {
  const parsed = parseBatchPaste("meetup.com/55-fun-friends/events/317878038?utm=1\nhttps://www.meetup.com/55-fun-friends/events/317878038/");
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
});

test("refuses Meetup homepage, group, and multi-event listing fixtures without creating a stub", async () => {
  for (const url of ["https://www.meetup.com/", "https://www.meetup.com/55-fun-friends/", "https://www.meetup.com/find/"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    const body = await res.json();
    assert.equal(body.error.code, "unsupported_url");
    assert.match(body.error.message, /lists several events/i);
  }
  assert.equal(pageCalls.length, 0);

  // Even direct adapter parsing of the live 2026-12-24 homepage fixture refuses multi-node listings
  const direct = meetupEvent(fixture("homepage-listing.html"), parseMeetupUrl("https://www.meetup.com/g/events/123456/"));
  assert.equal(direct?.kind, "not_event");
});

test("maps live FoodEvent capture and synthetic online and cancelled Meetup fixtures", async () => {
  setTransport(async () => new Response(fixture("american-sign-museum.html")));
  const liveRes = await POST(request("https://meetup.com/55-fun-friends/events/317878038?utm_source=x"));
  assert.equal(liveRes.status, 200);
  const live = await liveRes.json();
  assert.equal(live.title, "American Sign Museum");
  assert.equal(live.dateISO, "2027-01-23");
  assert.equal(live.venue, "American Sign Museum");
  assert.equal(live.city, "Cincinnati");
  assert.equal(live.facts.find((f) => f.id === "organizer")?.label, "Hosted by 55+ Fun and Friends");
  assert.equal(live.facts.find((f) => f.id === "date")?.source, "Meetup");

  // Online event skips weather
  weatherCalls = [];
  setTransport(async () => new Response(fixture("online.synthetic.html")));
  const online = await (await POST(request("https://www.meetup.com/systems-guild/events/998877665/"))).json();
  assert.equal(online.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(weatherCalls.length, 0);

  // Cancelled event
  setTransport(async () => new Response(fixture("cancelled.synthetic.html")));
  const cancelled = await (await POST(request("https://www.meetup.com/sketch-club/events/112233445/"))).json();
  assert.equal(cancelled.facts.find((f) => f.id === "status")?.label, "Cancelled");
});
