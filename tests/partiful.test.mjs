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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-partiful-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parsePartifulUrl, partifulEvent } = await import("../src/customer/studio/research/partiful.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/partiful/${name}`, import.meta.url), "utf8");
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

test("recognizes Partiful /e/{id} with or without www, strips query strings, and rejects /u/ profiles & lookalikes", () => {
  const apex = parsePartifulUrl("https://partiful.com/e/sunset1234?c=invite_tok#rsvp");
  assert.equal(apex?.kind, "event");
  assert.equal(apex.id, "sunset1234");
  assert.equal(apex.url, "https://partiful.com/e/sunset1234");

  const www = parsePartifulUrl("www.partiful.com/e/sunset1234/");
  assert.equal(www?.kind, "event");
  assert.equal(www.url, apex.url);

  for (const path of ["/", "/u/host-profile", "/terms", "/privacy"]) {
    assert.equal(parsePartifulUrl(`https://partiful.com${path}`)?.kind, "not_event", path);
  }
  for (const bad of ["https://notpartiful.com/e/sunset1234", "https://partiful.com.evil.example/e/sunset1234"]) {
    assert.equal(parsePartifulUrl(bad), undefined, bad);
  }
});

test("deduplicates www.partiful.com and partiful.com event links in bulk paste (#141)", () => {
  const parsed = parseBatchPaste("www.partiful.com/e/sunset1234?utm=1\nhttps://partiful.com/e/sunset1234");
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.validCount, 1);
});

test("converts Americas UTC evening instant to local date, redacts street addresses, and keeps non-address venue names", async () => {
  // Pacific evening UTC 2026-11-15T03:00:00Z -> local 2026-11-14; street "742 Evergreen Terrace" redacted
  setTransport(async () => new Response(fixture("pacific-evening.synthetic.html")));
  const res = await POST(request("https://www.partiful.com/e/sunset1234?token=private"));
  assert.equal(res.status, 200);
  const pac = await res.json();
  assert.equal(pac.dateISO, "2026-11-14");
  assert.equal(pac.venue, undefined);
  assert.equal(pac.city, "Los Angeles");
  assert.equal(pac.facts.find((f) => f.id === "city")?.label, "Los Angeles, CA");
  assert.equal(pac.facts.find((f) => f.id === "organizer")?.label, "Hosted by Sam Rivera");
  assert.equal(pac.facts.find((f) => f.id === "date")?.source, "Partiful");
  const serialized = JSON.stringify(pac);
  assert.doesNotMatch(serialized, /Evergreen/i);
  assert.doesNotMatch(serialized, /Apt 4B/i);
  assert.doesNotMatch(serialized, /742/);

  // Multi-day event in NY preserves non-address venue name "Rooftop Conservatory" while redacting "99 Private Way"
  setTransport(async () => new Response(fixture("multi-day-named-venue.synthetic.html")));
  const ny = await (await POST(request("https://partiful.com/e/weekend5678"))).json();
  assert.equal(ny.dateISO, "2026-10-16");
  assert.equal(ny.venue, "Rooftop Conservatory");
  assert.equal(ny.facts.find((f) => f.id === "date_range")?.value, "2026-10-16 – 2026-10-18");
  assert.doesNotMatch(JSON.stringify(ny), /Private Way/i);

  // Cancelled UTC event with no determinable timezone emits adjacent-day confirmation alternatives
  setTransport(async () => new Response(fixture("cancelled-unknown-tz.synthetic.html")));
  const cancelled = await (await POST(request("https://partiful.com/e/cancel9999"))).json();
  const dateFact = cancelled.facts.find((f) => f.id === "date");
  assert.equal(dateFact?.confidence, 0.5);
  assert.deepEqual(dateFact?.alternatives, ["2026-12-04", "2026-12-05", "2026-12-06"]);
  assert.equal(cancelled.facts.find((f) => f.id === "status")?.label, "Cancelled");
});

test("returns Partiful-specific private message + manual fallback on both 404 and private-invite fixture", async () => {
  setTransport(async () => new Response("not found", { status: 404 }));
  const r404 = await POST(request("https://partiful.com/e/missing404"));
  assert.equal(r404.status, 422);
  const b404 = await r404.json();
  assert.equal(b404.error.code, "access_restricted");
  assert.equal(b404.error.message, "This Partiful invite is private. Ask the host for the details or enter them yourself.");
  assert.equal(b404.fallback?.kind, "manual_event");

  setTransport(async () => new Response(fixture("private-invite.synthetic.html")));
  const rPriv = await POST(request("https://partiful.com/e/inviteonly1"));
  assert.equal(rPriv.status, 422);
  const bPriv = await rPriv.json();
  assert.equal(bPriv.error.code, "access_restricted");
  assert.equal(bPriv.error.message, "This Partiful invite is private. Ask the host for the details or enter them yourself.");
  assert.equal(bPriv.fallback?.kind, "manual_event");

  // /u/ profiles refused with 0 fetch
  const rProf = await POST(request("https://partiful.com/u/someone"));
  assert.equal(rProf.status, 422);
  assert.equal((await rProf.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);
});

test("Partiful keeps local festival ranges for US state codes and ISO subdivisions", () => {
  const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
  const festival = (addressLocality, addressRegion) => {
    const node = {
      "@type": "Festival", name: "September Festival",
      startDate: "2026-09-19T03:30:00Z", endDate: "2026-09-21T03:30:00Z",
      location: { "@type": "Place", address: { addressLocality, addressRegion, addressCountry: "US" } },
    };
    const result = partifulEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
    assert.equal(result?.kind, "ok");
    return result.event;
  };
  for (const [city, region] of [["Brooklyn", "NY"], ["Brooklyn", "US-NY"], ["Austin", "US-TX"]]) {
    const event = festival(city, region);
    assert.equal(event.dateISO, "2026-09-18", region);
    assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-09-18 – 2026-09-20", region);
  }
  const unknown = festival("Springfield", "US-TX");
  assert.equal(unknown.facts.find((f) => f.id === "date").confidence, 0.5);
  assert.equal(unknown.facts.find((f) => f.id === "date_range"), undefined);
});

test("Partiful requires a state to confirm Los Angeles UTC dates", () => {
  const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
  for (const addressRegion of [undefined, "CA"]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic Celebration",
      startDate: "2026-07-18T06:00:00Z",
      location: { "@type": "Place", name: "The Hall", address: {
        "@type": "PostalAddress", addressCountry: "United States of America", addressLocality: "Los Angeles", addressRegion,
      } },
    })}</script>`;
    const result = partifulEvent(html, link);
    assert.equal(result?.kind, "ok");
    const date = result.event.facts.find((fact) => fact.id === "date");
    if (addressRegion) {
      assert.equal(result.event.dateISO, "2026-07-17");
      assert.equal(date.kept, true);
    } else {
      assert.equal(result.event.dateISO, "2026-07-18");
      assert.notEqual(date.kept, true);
      assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    }
  }
});

test("Canadian three-letter country code converts Vancouver UTC dates", () => {
  const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "Event", name: "Synthetic Celebration",
    startDate: "2026-07-18T06:00:00Z",
    location: { "@type": "Place", name: "The Hall", address: {
      "@type": "PostalAddress", addressCountry: "CAN", addressLocality: "Vancouver",
    } },
  })}</script>`;
  const result = partifulEvent(html, link);
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.dateISO, "2026-07-17");
  assert.equal(result.event.facts.find((fact) => fact.id === "date").confidence, 0.9);
});

test("Australian and Chatham Islands exceptions use the local date across midnight", () => {
  const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
  for (const [country, region, city, startDate, expected] of [
    ["AUS", "NSW", "Broken Hill", "2026-06-06T14:15:00Z", "2026-06-06"],
    ["AUS", "WA", "Eucla", "2026-06-06T15:30:00Z", "2026-06-07"],
    ["NZL", undefined, "Chatham Islands", "2026-07-18T11:30:00Z", "2026-07-19"],
    ["NZL", "Chatham Islands", "Waitangi", "2026-07-18T11:30:00Z", "2026-07-19"],
  ]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic Celebration", startDate,
      location: { "@type": "Place", address: { "@type": "PostalAddress", addressCountry: country, addressRegion: region, addressLocality: city } },
    })}</script>`;
    const result = partifulEvent(html, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, expected, city);
    assert.equal(result.event.facts.find((fact) => fact.id === "date").confidence, 0.9, city);
  }
});

for (const city of ["El Paso", "Unknown"]) {
  test(`Partiful requires a known Texas locality for United States of America (${city})`, () => {
    const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org", "@type": "Event", name: "Synthetic event",
      startDate: "2026-07-18T05:30:00Z",
      location: { "@type": "Place", address: {
        "@type": "PostalAddress", addressCountry: "United States of America", addressRegion: "TX", addressLocality: city,
      } },
    })}</script>`;
    const result = partifulEvent(html, link);
    assert.equal(result?.kind, "ok");
    const date = result.event.facts.find((fact) => fact.id === "date");
    if (city === "El Paso") {
      assert.equal(result.event.dateISO, "2026-07-17");
      assert.equal(date.kept, true);
    } else {
      assert.equal(date.confidence, 0.5);
      assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    }
  });
}

for (const [city, state, code] of [
  ["Phoenix", "Arizona", "AZ"],
  ["Miami", "Florida", "FL"],
  ["Las Vegas", "Nevada", "NV"],
]) {
  test(`Partiful confirms the previous local day in ${city} with either state spelling`, () => {
    const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
    for (const addressRegion of [state, code]) {
      const html = `<script type="application/ld+json">${JSON.stringify({
        "@context": "https://schema.org", "@type": "Event", name: "Synthetic event",
        startDate: "2026-07-18T02:00:00Z",
        location: { "@type": "Place", address: {
          "@type": "PostalAddress", addressCountry: "US", addressRegion, addressLocality: city,
        } },
      })}</script>`;
      const result = partifulEvent(html, link);
      assert.equal(result?.kind, "ok");
      assert.equal(result.event.dateISO, "2026-07-17", addressRegion);
      assert.equal(result.dateConfidence, 0.9, addressRegion);
      assert.equal(result.event.facts.find((fact) => fact.id === "date").kept, true, addressRegion);
    }
  });
}

test("Mumbai with region IN resolves to India only without a conflicting US country", () => {
  const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
  for (const addressCountry of [undefined, "US"]) {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Event", name: "Synthetic event", startDate: "2026-07-18T20:00:00Z",
      location: { "@type": "Place", address: {
        "@type": "PostalAddress", addressCountry, addressRegion: "IN", addressLocality: "Mumbai",
      } },
    })}</script>`;
    const result = partifulEvent(html, link);
    assert.equal(result?.kind, "ok");
    const date = result.event.facts.find((fact) => fact.id === "date");
    if (addressCountry === "US") {
      assert.equal(date.confidence, 0.5);
      assert.deepEqual(date.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"]);
    } else {
      assert.equal(result.event.dateISO, "2026-07-19");
      assert.equal(date.kept, true);
    }
  }
});

for (const [city, state, code] of [
  ["Las Vegas", "Nevada", "NV"], ["Reno", "Nevada", "NV"],
  ["Portland", "Oregon", "OR"], ["Eugene", "Oregon", "OR"],
  ["Phoenix", "Arizona", "AZ"], ["Tucson", "Arizona", "AZ"],
  ["Detroit", "Michigan", "MI"], ["Anchorage", "Alaska", "AK"],
  ["Orlando", "Florida", "FL"], ["Dallas", "Texas", "TX"],
]) {
  test(`Partiful keeps the local festival range in ${city}, ${code}`, () => {
    const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
    const festival = (addressLocality, addressRegion) => {
      const node = {
        "@type": "Festival", name: "July Festival",
        startDate: "2026-07-18T03:00:00Z", endDate: "2026-07-20T03:00:00Z",
        location: { "@type": "Place", address: { addressLocality, addressRegion, addressCountry: "US" } },
      };
      const result = partifulEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link);
      assert.equal(result?.kind, "ok");
      return result.event;
    };
    for (const region of [state, code, `US-${code}`]) {
      const event = festival(city, region);
      assert.equal(event.dateISO, "2026-07-17", region);
      assert.equal(event.facts.find((f) => f.id === "date")?.kept, true, region);
      assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-07-17 – 2026-07-19", region);

      for (const unclearCity of [undefined, "Unknown"]) {
        const unknown = festival(unclearCity, region);
        assert.equal(unknown.dateISO, "2026-07-18", region);
        const date = unknown.facts.find((f) => f.id === "date");
        assert.equal(date?.confidence, 0.5, region);
        assert.deepEqual(date?.alternatives, ["2026-07-17", "2026-07-18", "2026-07-19"], region);
        assert.equal(unknown.facts.find((f) => f.id === "date_range"), undefined, region);
      }
    }
  });
}
