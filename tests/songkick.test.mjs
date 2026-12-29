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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-songkick-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseSongkickUrl } = await import("../src/customer/studio/research/songkick.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/songkick/${name}`, import.meta.url), "utf8");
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

test("recognizes Songkick concert and festival links, refuses artist/venue/calendar/gigography/lookalikes", () => {
  const concert = parseSongkickUrl("https://songkick.com/concerts/12345-fontaines-dc?utm_source=share");
  assert.equal(concert?.kind, "event");
  assert.equal(concert.canonicalUrl, "https://www.songkick.com/concerts/12345");

  const festival = parseSongkickUrl("https://www.songkick.com/festivals/99-pitchfork-music-festival/id/42100-pitchfork-music-festival-2026");
  assert.equal(festival?.kind, "event");
  assert.equal(festival.kindPath, "festivals");

  for (const bad of [
    "https://www.songkick.com/artists/123-fontaines-dc",
    "https://www.songkick.com/artists/123-fontaines-dc/gigography",
    "https://www.songkick.com/venues/456-o2-academy-brixton/calendar",
    "https://www.songkick.com/users/alex/calendar",
  ]) {
    assert.equal(parseSongkickUrl(bad)?.kind, "not_event", bad);
  }
  assert.equal(parseSongkickUrl("https://songkick.evil.example/concerts/12345"), undefined);
});

test("deduplicates Songkick bare and www concert links in bulk paste (#141)", () => {
  const pasted = parseBatchPaste([
    "https://songkick.com/concerts/12345-fontaines-dc?utm_medium=web",
    "https://www.songkick.com/concerts/12345",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 1);
});

test("maps cancelled concert with lineup, Songkick provenance, and Eventbrite ticketer hand-off", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("concert-cancelled.synthetic.html"), { status: 200 });
  });
  const res = await POST(request("https://www.songkick.com/concerts/77777-japanese-breakfast"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Japanese Breakfast at Brooklyn Paramount");
  assert.equal(event.venue, "Brooklyn Paramount");
  assert.equal(event.city, "Brooklyn");
  assert.equal(event.dateISO, "2026-09-18");
  assert.equal(event.facts.find((f) => f.id === "status")?.value, "Cancelled");
  assert.equal(event.facts.find((f) => f.id === "lineup")?.value, "Japanese Breakfast, Ginger Root");
  assert.equal(event.facts.find((f) => f.id === "date")?.source, "Songkick");
  const ticketer = event.facts.find((f) => f.id === "ticketer");
  assert.equal(ticketer?.label, "Tickets on Eventbrite");
  assert.equal(ticketer?.value, "https://www.eventbrite.com/e/japanese-breakfast-brooklyn-987654321");
});

test("maps multi-day Songkick festival fixture with both start and end dates", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("festival.synthetic.html"), { status: 200 });
  });
  const res = await POST(request("https://www.songkick.com/festivals/99-pitchfork-music-festival"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.type, "concert");
  assert.equal(event.title, "Pitchfork Music Festival 2026");
  assert.equal(event.dateISO, "2026-07-17");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-07-17 – 2026-07-19");
  assert.equal(event.venue, "Union Park");
  assert.equal(event.city, "Chicago");
  assert.equal(event.sourceUrl, "https://www.songkick.com/festivals/99-pitchfork-music-festival");
  assert.equal(event.facts.find((f) => f.id === "lineup")?.value, "Jamie xx, Caribou");
  for (const id of ["date", "date_range", "venue", "lineup"]) {
    const fact = event.facts.find((f) => f.id === id);
    assert.equal(fact?.source, "Songkick", `${id} source`);
    assert.equal(fact?.provenance, "live", `${id} provenance`);
  }
  assert.deepEqual(pageCalls, ["https://www.songkick.com/festivals/99-pitchfork-music-festival"]);
});

test("refuses artist/venue calendars pre-fetch and rejects multi-event Songkick HTML post-fetch", async () => {
  const pre = await POST(request("https://www.songkick.com/venues/456-o2-academy-brixton/calendar"));
  assert.equal(pre.status, 422);
  assert.deepEqual(pageCalls, []);

  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("calendar-multi.synthetic.html"), { status: 200 });
  });
  const postRes = await POST(request("https://www.songkick.com/concerts/99999-multi-fixture"));
  assert.equal(postRes.status, 422);
  const body = await postRes.json();
  assert.equal(body.error.code, "unsupported_url");
});

for (const [provider, url] of [
  ["Songkick", "https://www.songkick.com/concerts/88888-miami"],
  ["Weezevent", "https://my.weezevent.com/miami-show"],
]) {
  test(`${provider} leaves successful weather unkept for an unresolved UTC day`, async () => {
    const today = new Date().toISOString().slice(0, 10);
    const node = {
      "@type": "MusicEvent", name: "Miami Show", startDate: `${today}T02:00:00Z`,
      location: {
        "@type": "Place", name: "Example Hall",
        address: { addressLocality: "Miami", addressCountry: "US" },
      },
    };
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`));
    globalThis.fetch = async (url) => {
      if (new URL(url).pathname === "/v1/search") {
        return Response.json({ results: [{ name: "Miami", latitude: 25.76, longitude: -80.19 }] });
      }
      return Response.json({ daily: { temperature_2m_max: [28], precipitation_sum: [0] } });
    };
    const res = await POST(request(url));
    assert.equal(res.status, 200);
    const event = await res.json();
    assert.equal(event.dateISO, today);
    assert.equal(event.facts.find((f) => f.id === "date").confidence, 0.5);
    const weather = event.facts.find((f) => f.id === "weather");
    assert.equal(weather.provenance, "live");
    assert.equal(weather.kept, false);
    assert.equal(weather.confidence, 0.6);
  });
}

for (const [provider, url, extractDoors] of [
  ["Songkick", "https://www.songkick.com/concerts/12345-summit", true],
  ["Fatsoma", "https://www.fatsoma.com/e/b2he728o", true],
  ["Weezevent", "https://my.weezevent.com/summit-show", true],
  ["Humanitix", "https://events.humanitix.com/summit-show", false],
  ["Partiful", "https://partiful.com/e/summit1234", false],
]) {
  test(`${provider} uses the physical venue for local times when a virtual location comes first`, async () => {
    const node = {
      "@type": "MusicEvent", name: "Summer Show", startDate: "2026-07-18T02:30:00Z",
      doorTime: "2026-07-18T02:00:00Z",
      location: [
        { "@type": "VirtualLocation" },
        {
          "@type": "Place", name: "Example Hall",
          address: { addressLocality: "Summit", addressRegion: "NJ", addressCountry: "US" },
        },
      ],
      offers: { "@type": "Offer", priceCurrency: "GBP" },
    };
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`));
    const res = await POST(request(url));
    assert.equal(res.status, 200);
    const event = await res.json();
    assert.equal(event.venue, "Example Hall");
    assert.equal(event.city, "Summit");
    assert.equal(event.dateISO, "2026-07-17");
    assert.equal(event.facts.find((f) => f.id === "date").kept, true);
    if (extractDoors) assert.equal(event.facts.find((f) => f.id === "doors").label, "Doors 22:00");
  });

  test(`${provider} uses only explicit event zones for online-only events`, async () => {
    for (const [eventAttendanceMode, timeZone] of [
      ["https://schema.org/OnlineEventAttendanceMode", undefined],
      [undefined, undefined],
      ["https://schema.org/OnlineEventAttendanceMode", "America/New_York"],
    ]) {
      const node = {
        "@type": "MusicEvent", name: "Summer Show", startDate: "2026-07-18T16:30:00Z",
        eventAttendanceMode, eventStatus: "https://schema.org/EventMovedOnline", timeZone,
        location: [
          { "@type": "VirtualLocation" },
          {
            "@type": "Place", name: "Former Hall", timeZone: "Asia/Tokyo",
            address: { addressLocality: "Tokyo", addressCountry: "JP" },
          },
        ],
        offers: { "@type": "Offer", priceCurrency: "GBP" },
      };
      setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`));
      const res = await POST(request(url));
      assert.equal(res.status, 200);
      const event = await res.json();
      assert.equal(event.venue, undefined);
      assert.equal(event.city, undefined);
      assert.equal(event.dateISO, "2026-07-18");
      assert.equal(event.facts.find((f) => f.id === "attendance")?.value, "Online");
      assert.equal(event.facts.find((f) => f.id === "city"), undefined);
      const date = event.facts.find((f) => f.id === "date");
      if (timeZone) {
        assert.equal(date.kept, true);
        assert.equal(date.alternatives, undefined);
        if (extractDoors) assert.equal(event.facts.find((f) => f.id === "doors")?.value, "12:30");
      } else {
        assert.notEqual(date.kept, true);
        assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
        assert.equal(event.facts.find((f) => f.id === "doors"), undefined);
      }
    }
  });
}

test("Weezevent ignores postal descriptions for virtual-only events", async () => {
  const node = {
    "@type": "MusicEvent", name: "Online Show", startDate: "2026-07-18T23:30:00Z",
    location: { "@type": "VirtualLocation" }, description: "Former venue: 51100 REIMS",
  };
  setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`));
  const res = await POST(request("https://my.weezevent.com/online-show"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.city, undefined);
  assert.equal(event.facts.find((f) => f.id === "city"), undefined);
  const date = event.facts.find((f) => f.id === "date");
  assert.equal(date.value, "2026-07-18");
  assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
});
