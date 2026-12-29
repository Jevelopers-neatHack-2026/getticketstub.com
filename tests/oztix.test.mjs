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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-oztix-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");
const { parseOztixUrl } = await import("../src/customer/studio/research/oztix.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/oztix/${name}`, import.meta.url), "utf8");
// Give each test its own research rate limit bucket.
let client = 0;
const request = (url) =>
  new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": `2001:db8::${client.toString(16)}` },
    body: JSON.stringify({ url }),
  });

const oldFetch = globalThis.fetch;
let pageCalls;

beforeEach(() => {
  client++;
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

test("recognizes Oztix event and legacy hosts and refuses home, search, about, and lookalikes", () => {
  const cur = parseOztixUrl("https://oztix.com.au/events/midnight-oil-tour?utm=1");
  assert.equal(cur?.kind, "event");
  assert.equal(cur.url, "https://www.oztix.com.au/events/midnight-oil-tour");

  const leg = parseOztixUrl("https://tickets.oztix.com.au/outlet/event/6f8e2e5c-1234-4abc-9def-0123456789ab");
  assert.equal(leg?.kind, "event");
  assert.equal(leg.legacy, true);

  for (const url of [
    "https://www.oztix.com.au/",
    "https://www.oztix.com.au/search/?q=rock",
    "https://www.oztix.com.au/about/",
    "https://www.oztix.com.au/events/desired%2Fshow",
    "https://www.oztix.com.au/events/desired%5cshow",
    "https://tickets.oztix.com.au/",
  ]) {
    assert.equal(parseOztixUrl(url)?.kind, "not_event", url);
  }
  for (const url of [
    "https://oztix.com.au.evil.example/events/show",
    "https://notoztix.com.au/events/show",
    "https://oztix.co.nz/events/show",
  ]) {
    assert.equal(parseOztixUrl(url), undefined, url);
  }
});

test("home, search, and legacy redirect to home shell never yield 'Oztix · Built on partnerships' as a stub", async () => {
  for (const url of ["https://www.oztix.com.au/", "https://www.oztix.com.au/search/?q=folk", "https://www.oztix.com.au/about/", "https://tickets.oztix.com.au/"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  // Legacy event link redirecting to www.oztix.com.au/ home is refused before fetching home.
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(null, { status: 302, headers: { location: "https://www.oztix.com.au/" } });
  });
  let res = await POST(request("https://tickets.oztix.com.au/outlet/event/6f8e2e5c-1234"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 1);

  // Direct JS shell / home / search responses on an event path return access_restricted manual fallback, never a false stub.
  for (const name of ["legacy-redirect-shell.html", "home-shell.html", "search.synthetic.html"]) {
    setTransport(async () => new Response(fixture(name)));
    res = await POST(request("https://www.oztix.com.au/events/some-js-shell-event"));
    assert.equal(res.status, 422, name);
    const body = await res.json();
    assert.equal(body.error.code, "access_restricted", name);
    assert.equal(body.fallback.provider, "oztix", name);
    assert.ok(!JSON.stringify(body).includes("Built on partnerships"), name);
  }
});

test("Oztix uses the venue region for UTC start and end dates", async () => {
  const { oztixEvent } = await import("../src/customer/studio/research/oztix.ts");
  const link = parseOztixUrl("https://www.oztix.com.au/events/synthetic");
  const event = (region, startDate = "2026-01-01T13:30:00Z", endDate = "2026-01-02T13:30:00Z") => {
    const node = { "@type": "Event", name: "Synthetic event", startDate, endDate, location: { "@type": "Place", address: { addressRegion: region } } };
    return oztixEvent(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, link).event;
  };
  for (const region of ["WA", " Western Australia ", "QLD", "Queensland"]) {
    const result = event(region);
    assert.equal(result.dateISO, "2026-01-01", region);
    assert.equal(result.facts.find((f) => f.id === "date_range")?.value, "2026-01-01 – 2026-01-02", region);
  }
  assert.equal(event(undefined).dateISO, "2026-01-02");
  assert.equal(event("unknown").dateISO, "2026-01-02");
  assert.equal(event("WA", "2026-01-01T23:00:00+08:00", "2026-01-02").dateISO, "2026-01-01");
});

test("Oztix checks comparable JSON-LD identities before extracting dated facts", async () => {
  const { oztixEvent } = await import("../src/customer/studio/research/oztix.ts");
  const storefront = "https://www.oztix.com.au/events/desired-show";
  const outlet = "https://tickets.oztix.com.au/outlet/event/ABCD-1234";
  const cases = [
    [storefront, {}, "ok"],
    [storefront, { url: "https://oztix.com.au/tickets/DESIRED-SHOW?ref=1#event" }, "ok"],
    [storefront, { "@id": "/events/desired-show#event" }, "ok"],
    [outlet, { url: "https://www.oztix.com.au/outlet/event/abcd-1234" }, "ok"],
    [outlet, { "@id": "/outlet/event/abcd-1234?ref=1" }, "ok"],
    [storefront, { url: "/events/unrelated-show" }, "not_event"],
    [storefront, { url: ["/events/unrelated-show"] }, "not_event"],
    [storefront, { url: { "@id": "/events/unrelated-show" } }, "not_event"],
    [storefront, { url: ["/events/desired-show", { "@id": "/events/unrelated-show" }] }, "not_event"],
    [outlet, { url: [{ "@id": "/outlet/event/OTHER-5678" }] }, "not_event"],
    [storefront, { url: ["/events/desired-show", { "@id": "/tickets/DESIRED-SHOW" }] }, "ok"],
    [storefront, { url: [{ "@id": "https://example.org/events/unrelated-show" }, null, 42] }, "ok"],
    [storefront, { "@id": "https://oztix.com.au/tickets/unrelated-show#event" }, "not_event"],
    [outlet, { url: "/outlet/event/OTHER-5678" }, "not_event"],
    [outlet, { "@id": "https://oztix.com.au/outlet/event/OTHER-5678" }, "not_event"],
    [storefront, { url: "/events/desired-show", "@id": "/events/unrelated-show" }, "not_event"],
    [storefront, { url: "https://tickets.oztix.com.au/outlet/event/OTHER-5678" }, "ok"],
    [outlet, { url: "https://www.oztix.com.au/events/unrelated-show" }, "ok"],
    [storefront, { url: "https://example.org/events/unrelated-show", "@id": "#event" }, "ok"],
    [storefront, { url: "https://www.oztix.com.au/search" }, "ok"],
  ];
  for (const [requested, identity, expected] of cases) {
    const link = parseOztixUrl(requested);
    const node = { "@type": "Event", name: "Unrelated Summer Festival", startDate: "2027-02-20", ...identity };
    const html = `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
    const result = oztixEvent(html, link);
    assert.equal(result?.kind, expected, JSON.stringify([requested, identity]));
    if (expected === "ok") assert.ok(result.event.facts.some((fact) => fact.id === "date"));
    else assert.equal(result.event, undefined);
  }
});

for (const [requested, identity, expectedStatus, markup = ""] of [
  ["https://www.oztix.com.au/events/desired-show", { "@id": "#event" }, 200, '<base href="desired-show">'],
  ["https://www.oztix.com.au/events/desired-show", { "@id": "#event" }, 422],
  ["https://tickets.oztix.com.au/outlet/event/ABCD-1234", { url: "another-show" }, 200],
]) {
  test(`Oztix resolves relative identities at the redirect destination for ${requested}${markup ? " with a relative base" : ""}`, async () => {
    const destination = "https://www.oztix.com.au/events/another-show";
    const node = { "@type": "Event", name: "Another Show", startDate: "2027-02-20", ...identity };
    setTransport(async (url) => {
      pageCalls.push(url.href);
      if (url.href === requested) return Response.redirect(destination);
      return new Response(`${markup}<script type="application/ld+json">${JSON.stringify(node)}</script>`);
    });

    const res = await POST(request(requested));
    const body = await res.json();
    assert.deepEqual(pageCalls, [requested, destination]);
    assert.equal(res.status, expectedStatus);
    if (expectedStatus === 422) {
      assert.equal(body.error.code, "unsupported_url");
      assert.equal(body.facts, undefined);
    } else {
      assert.equal(body.dateISO, "2027-02-20");
      assert.equal(body.sourceUrl, requested);
    }
  });
}

for (const [slug, url, expectedStatus] of [
  ["desired-show", { "@value": "https://www.oztix.com.au/events/unrelated-show" }, 422],
  ["desired-show", [{ "@id": "/events/desired-show" }, { "@value": "/tickets/unrelated-show" }], 422],
  ["desired%2Dshow", "/events/desired-show", 200],
  ["desired-show", "/tickets/%44esired%2dshow", 200],
  ["desired-show", "/events/%75nrelated%2Dshow", 422],
]) {
  test(`Oztix compares ${slug} with JSON-LD url ${JSON.stringify(url)}`, async () => {
    const node = { "@type": "Event", name: "Summer Show", startDate: "2027-02-20", url };
    setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(node)}</script>`));
    const res = await POST(request(`https://www.oztix.com.au/events/${slug}`));
    const body = await res.json();
    assert.equal(res.status, expectedStatus);
    if (expectedStatus === 422) {
      assert.equal(body.error.code, "unsupported_url");
      assert.equal(body.facts, undefined);
    } else {
      assert.equal(body.dateISO, "2027-02-20");
    }
  });
}

const desired = "https://www.oztix.com.au/events/desired-show";
const other = "https://www.oztix.com.au/events/other-show";
const legacy = "https://tickets.oztix.com.au/outlet/event/ABCD-1234";
const desiredEvent = { "@type": "Event", name: "Desired Show", startDate: "2027-02-20" };
const recommendedEvent = { "@type": "Event", name: "Other Show", startDate: "2027-02-21" };

for (const [label, first, second, status] of [
  ["distinct event IDs", { "@id": "#event", url: desired }, { "@id": other, url: desired }, 422],
  ["distinct aliased event IDs", { subject: "#event", url: desired }, { subject: other, url: desired }, 422],
  ["identical event copies", { "@id": "#event", url: desired }, { "@id": desired + "#event", url: desired }, 200],
  ["the same relative ID under different bases", { "@id": "#event", url: desired }, {
    "@context": { "@base": other }, "@id": "#event", url: desired,
  }, 422],
  ["anonymous copies with different URL references", { url: [desired] }, { url: [desired, other] }, 422],
]) {
  for (const reverse of [false, true]) {
    test(`Oztix selects among ${label} (${reverse ? "reversed" : "original"} order)`, async () => {
      const events = [{ ...desiredEvent, ...first }, { ...desiredEvent, ...second }];
      if (reverse) events.reverse();
      const page = { "@context": { subject: "@id" }, "@graph": events };
      setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(page)}</script>`));
      const res = await POST(request(desired));
      const body = await res.json();
      assert.equal(res.status, status);
      if (status === 422) {
        assert.equal(body.error.code, "unsupported_url");
        assert.equal(body.facts, undefined);
      } else {
        assert.equal(body.dateISO, desiredEvent.startDate);
      }
    });
  }
}

for (const [label, markup, primary, recommendation, destination = desired, requested = desired] of [
  ["the requested event after a storefront redirect", '<base href="desired-show">', {
    url: "#event",
  }, { url: other }, other],
  ["the requested event on the direct page with an HTML base", '<base href="other-show">', {
    url: desired,
  }, { url: "#recommendation" }],
  ["a requested URL reference resolved in its local context", "", {
    "@context": { page: "https://schema.org/url" },
    page: { "@context": { "@base": desired, ref: "@id" }, ref: "#event" },
  }, { url: "#recommendation" }, other],
  ["a requested storefront URL in an equivalent format", "", {
    url: "https://oztix.com.au/tickets/%44ESIRED-SHOW",
  }, { url: other }, other],
  ["the requested outlet event over the fetched storefront event", "", {
    url: "https://www.oztix.com.au/outlet/event/abcd-1234",
  }, { url: other }, other, legacy],
  ["a requested event identified by a reverse URL", "", {
    "@id": "_:event", related: { "@id": desired, "@reverse": { url: { "@id": "_:event" } } },
  }, { url: other }, other],
  ["the fetched storefront event after an outlet redirect", "", {
    url: "#event",
  }, { url: "/events/different-show" }, other, legacy],
  ["a relative canonical storefront URL after an outlet redirect", '<base href="/tickets/"><link rel="canonical" href="desired-show">', {
    url: "/tickets/desired-show",
  }, { url: "/events/different-show" }, other, legacy],
]) {
  for (const reverse of [false, true]) {
    test(`Oztix selects ${label} (${reverse ? "reversed" : "original"} order)`, async () => {
      const events = [{ ...desiredEvent, ...primary }, { ...recommendedEvent, ...recommendation }];
      if (reverse) events.reverse();
      setTransport(async (url) => {
        pageCalls.push(url.href);
        if (requested !== destination && url.href === requested) return Response.redirect(destination);
        return new Response(`${markup}<script type="application/ld+json">${JSON.stringify(events)}</script>`);
      });

      const res = await POST(request(requested));
      const body = await res.json();
      assert.deepEqual(pageCalls, requested === destination ? [requested] : [requested, destination]);
      assert.equal(res.status, 200);
      assert.equal(body.dateISO, desiredEvent.startDate);
      assert.equal(body.sourceUrl, requested);
    });
  }
}

const site = "https://www.oztix.com.au/";
const shows = { "@id": "site:events/", "@prefix": true };
const vocabUrl = { "@vocab": "https://schema.org/", url: { "@type": "@vocab" } };
const indexedUrl = { "@vocab": "https://schema.org/", url: { "@container": "@index", "@type": "@id" } };
const graphUrl = { "@id": "https://schema.org/url", "@container": "@graph" };
const pageId = { "@id": "https://schema.org/url", "@type": "@id" };
const reversePage = { "@reverse": "https://schema.org/url", "@type": "@id" };
const scopedEvent = {
  Event: { "@id": "https://schema.org/Event", "@context": { page: "https://schema.org/url", ref: "@id" } },
};
const customVocabulary = {
  "@vocab": "https://example.org/",
  Event: "https://schema.org/Event",
  name: "https://schema.org/name",
  startDate: "https://schema.org/startDate",
};
for (const [label, requested, identity, status, context, markup = ""] of [
  ["nested URL", desired, { "@id": "#event", "@nest": { url: "/events/other-show" } }, 422],
  ["double reverse URL pointing to another event", desired, {
    "@reverse": { events: other },
  }, 422, { events: reversePage }],
  ["matching nested URL", desired, { "@id": "#event", "@nest": { url: desired } }, 200],
  ["nested array alias", desired, {
    details: [{ url: desired }, { details: { page: other } }],
  }, 422, { details: "@nest", page: "https://schema.org/url" }],
  ["nested ID in a URL reference", desired, { url: { "@nest": { "@id": other } } }, 422],
  ["separate venue inside a nest", desired, { "@nest": { location: { url: other } } }, 200],
  ["conflicting indexed URL", desired, { url: { primary: "/events/other-show" } }, 422, indexedUrl],
  ["matching indexed URLs", desired, { url: { primary: desired, secondary: ["#event"] } }, 200, indexedUrl],
  ["mixed indexed URL alias", desired, { pages: { primary: desired, secondary: [desired, { "@id": other }] } }, 422, {
    pages: { "@id": "https://schema.org/url", "@container": ["@index", "@set"] }, secondary: null,
  }],
  ["language map of URL literals", desired, { url: { en: desired, fr: other } }, 422, {
    url: { "@id": "https://schema.org/url", "@container": "@language" },
  }],
  ["type map of URL references", desired, { url: { WebPage: { "@id": other } } }, 422, {
    url: { "@id": "https://schema.org/url", "@container": "@type" },
  }],
  ["URL reference keyed by ID", desired, { url: { [other]: {} } }, 422, {
    url: { "@id": "https://schema.org/url", "@container": "@id" },
  }],
  ["matching URL keyed by ID", desired, { url: { [desired]: { name: other } } }, 200, {
    url: { "@id": "https://schema.org/url", "@container": "@id" },
  }],
  ["URL naming a conflicting graph", desired, { url: { [other]: { "@id": desired } } }, 422, {
    url: { "@id": "https://schema.org/url", "@container": ["@graph", "@id"] },
  }],
  ["URL naming a matching graph", desired, { url: { [desired]: { "@id": other } } }, 200, {
    url: { "@id": "https://schema.org/url", "@container": ["@graph", "@id"] },
  }],
  ["URL naming an anonymous indexed graph", desired, { url: { primary: { "@id": other } } }, 200, {
    url: { "@id": "https://schema.org/url", "@container": ["@graph", "@index"] },
  }],
  ["URL pointing to an anonymous graph", desired, { url: { "@id": other } }, 200, { url: graphUrl }],
  ["URL pointing to an anonymous graph set", desired, { url: [{ "@id": desired }, { "@id": other }] }, 200, {
    url: { ...graphUrl, "@container": ["@set", "@graph"] },
  }],
  ["coerced URL inside an anonymous graph", desired, { url: other }, 200, {
    url: { ...graphUrl, "@type": "@id" },
  }],
  ["second event description inside an anonymous graph", desired, {
    "@id": "#event", url: { "@id": "#event", "https://schema.org/url": other },
  }, 422, { url: graphUrl }],
  ["nested ID overriding a map key", desired, { url: { [other]: { "@nest": { "@id": desired } } } }, 200, {
    url: { "@id": "https://schema.org/url", "@container": "@id" },
  }],
  ["redefined index term", desired, {
    "@context": { url: "https://schema.org/url" }, url: { "@id": desired, name: other },
  }, 200, indexedUrl],
  ["type-scoped URL alias", desired, { page: "/events/other-show" }, 422, scopedEvent],
  ["expanded type uses scoped URL alias", desired, {
    "@type": "https://schema.org/Event", "@id": "#event", page: "/events/other-show",
  }, 422, scopedEvent],
  ["compact type uses scoped URL alias", desired, {
    "@type": "s:Event", "@id": "#event", page: "/events/other-show",
  }, 422, { ...scopedEvent, s: "https://schema.org/" }],
  ["expanded type accepts matching scoped URL", desired, {
    "@type": "https://schema.org/Event", "@id": "#event", page: desired,
  }, 200, scopedEvent],
  ["matching type-scoped URL alias", desired, { page: desired }, 200, scopedEvent],
  ["type-scoped URL exclusion", desired, { url: other }, 200, {
    Event: { "@id": "https://schema.org/Event", "@context": { url: null } },
  }],
  ["type-scoped reference in a nest", desired, {
    "@type": ["Thing", "Event"], "@nest": { page: { ref: other } },
  }, 422, scopedEvent],
  ["type scope confined to the event", desired, {
    "@id": "#event", page: desired, related: { "@id": "#event", page: other },
  }, 200, scopedEvent],
  ["property-scoped ID alias", desired, { url: { ref: other } }, 422, {
    url: { "@id": "https://schema.org/url", "@context": { ref: "@id" } },
  }],
  ["schema URL defined before a vocabulary change", desired, { url: "/events/other-show" }, 422, [
    { ...customVocabulary, "@vocab": "https://schema.org/", url: { "@type": "@id" } },
    { "@vocab": "https://example.org/" },
  ]],
  ["custom URL defined before a vocabulary change", desired, { url: "/events/other-show" }, 200, [
    { ...customVocabulary, url: { "@type": "@id" } },
    { "@vocab": "https://schema.org/" },
  ]],
  ["compact URL defined before a prefix change", desired, { "s:url": other }, 422, [
    { "s:url": { "@type": "@id" }, s: "https://schema.org/" },
    { s: "https://example.org/" },
  ]],
  ["non-schema vocabulary", desired, { "@context": customVocabulary, "@id": "#event", url: "/events/other-show" }, 200],
  ["schema vocabulary", desired, { "@id": "#event", url: other }, 422, { "@vocab": "https://schema.org/" }],
  ["inherited non-schema vocabulary", desired, { "@context": { ref: "@id" }, ref: desired, url: other }, 200, customVocabulary],
  ["vocabulary override", desired, { "@context": { "@vocab": "http://schema.org/" }, url: other }, 422, customVocabulary],
  ["relative schema vocabulary", desired, {
    "@context": { "@base": "https://schema.org/context/", "@vocab": "../" }, url: other,
  }, 422],
  ["vocabulary reset", desired, { "@context": { "@vocab": null }, url: other }, 422, customVocabulary],
  ["full context reset", desired, { "@context": null, url: other }, 422, customVocabulary],
  ["non-schema URL alias", desired, { page: other }, 200, [customVocabulary, { page: "url" }]],
  ["schema URL mapping over another vocabulary", desired, {
    "@context": { url: "https://schema.org/url" }, url: { "@id": other },
  }, 422, customVocabulary],
  ["conflicting ID under another vocabulary", desired, { "@id": other }, 422, customVocabulary],
  ["chained prefix", desired, { "@id": "shows:other-show" }, 422, { site, shows }],
  ["matching chained prefix", desired, { "@id": "shows:desired-show" }, 200, { site, shows }],
  ["forward chained prefix", desired, { "@id": "shows:other-show" }, 422, { shows, site }],
  ["matching forward chained prefix", desired, { "@id": "shows:desired-show" }, 200, { shows, site }],
  ["non-prefix object", desired, { "s:url": other }, 200, { s: { "@id": "https://schema.org/" } }],
  ["explicit prefix object", desired, { "s:url": other }, 422, { s: { "@id": "https://schema.org/", "@prefix": true } }],
  ["vocabulary URL term", desired, { url: "desired-show" }, 422, { ...vocabUrl, "desired-show": other }],
  ["matching vocabulary URL term", desired, { url: ["other-show"] }, 200, { ...vocabUrl, "other-show": desired }],
  ["vocabulary URL fallback", desired, { url: "other-show" }, 200, vocabUrl],
  ["relative URL without a default vocabulary", desired, { page: "other-show" }, 422, {
    page: { "@id": "https://schema.org/url", "@type": "@vocab" },
  }],
  ["vocabulary URL list", desired, { url: { "@list": ["desired-show"] } }, 422, { ...vocabUrl, "desired-show": other }],
  ["non-propagating graph context", desired, {
    "@context": { "@vocab": "https://schema.org/" }, url: "/events/other-show",
  }, 422, { "@propagate": false, url: null }],
  ["propagating graph context", desired, {
    "@context": { "@vocab": "https://schema.org/" }, url: "/events/other-show",
  }, 200, { "@propagate": true, url: null }],
  ["conflicting URL after a non-propagating graph context array", desired, {
    "@context": { "@vocab": "https://schema.org/" }, url: "/events/other-show",
  }, 422, [{ "@propagate": false, url: null }]],
  ["matching URL after a non-propagating graph context array", desired, {
    "@context": { "@vocab": "https://schema.org/" }, url: "/events/desired-show",
  }, 200, [{ "@propagate": false, url: null }]],
  ["propagation flag in a later graph context entry", desired, {
    "@context": { "@vocab": "https://schema.org/" }, url: other,
  }, 422, [{ url: null }, { "@propagate": false }]],
  ["propagating type context array", desired, {
    "@id": "#event", related: { "@id": "#event", page: other },
  }, 422, {
    Event: { "@id": "https://schema.org/Event", "@context": [{ "@propagate": true }, { page: "https://schema.org/url" }] },
  }],
  ["reset inside a second non-propagating type context", desired, {
    "@type": ["Event", "MusicEvent"], "@id": "#event", related: { "@id": "#event", url: other },
  }, 422, {
    Event: { "@id": "https://schema.org/Event", "@context": { url: null } },
    MusicEvent: { "@id": "https://schema.org/MusicEvent", "@context": [{ "@propagate": false }, null] },
  }],
  ["compact URL", desired, { "@context": { schema: "https://schema.org/" }, "schema:url": "/events/other-show" }, 422],
  ["matching compact URL", desired, { "s:url": "/events/desired-show" }, 200, { s: "http://schema.org/" }],
  ["inherited URL and ID aliases", desired, { page: { ref: other } }, 422, [
    { page: { "@id": "s:url", "@type": "@id" }, s: { "@id": "https://schema.org/", "@prefix": true } },
    { ref: "@id" },
  ]],
  ["direct ID alias", desired, { "@context": { ref: { "@id": "@id" } }, ref: other }, 422],
  ["matching URL alias", desired, { page: desired }, 200, { page: "https://schema.org/url" }],
  ["shadowed prefix", desired, { "@context": { s: "https://example.org/" }, "s:url": other }, 200, { s: "https://schema.org/" }],
  ["disabled URL term", desired, {
    "@context": { "@vocab": "https://schema.org/", url: null }, "@id": "#event", url: "/events/other-show",
  }, 200],
  ["disabled inherited URL term", desired, {
    "@context": { url: { "@id": null } }, "@id": "#event", url: other,
  }, 200, { url: "https://schema.org/url" }],
  ["disabled alias target", desired, { page: other }, 200, { page: "url", url: null }],
  ["redefined URL term", desired, {
    "@context": [{ url: null }, { url: "https://schema.org/url" }], "@id": "#event", url: other,
  }, 422],
  ["reset alias", desired, { "@context": null, page: other }, 200, { page: "https://schema.org/url" }],
  ["qualified HTTPS URL", desired, { url: desired, "https://schema.org/url": { "@id": other } }, 422],
  ["qualified HTTP URL", desired, { "@id": desired, "http://schema.org/url": [desired, { "@value": other }] }, 422],
  ["document base", desired, { "@id": "#event" }, 422, null, `<base href="${other}">`],
  ["reset to document base", desired, {
    url: { "@context": null, "@id": "#event" },
  }, 422, { "@base": desired }, "<base href='other-show'>"],
  ["first active base href", desired, { "@id": "#event" }, 422, null,
    `<!-- <base href="${desired}"> --><script>const text = '<base href="${desired}">'</script>
     <base target="_blank"><BASE data-href="desired-show" HREF=other&#45;show><base href="${desired}">`],
  ["matching document base", desired, { "@id": "#event" }, 200, null,
    `<base href="${desired}"><base href="${other}">`],
  ["matching escaped outlet", legacy, { url: "/outlet/event/%41BCD%2d1234" }, 200],
  ["conflicting escaped outlet", legacy, { url: "/outlet/event/OTHER%2D5678" }, 422],
  ["escaped route segment", desired, { "@id": "/%65vents/other-show" }, 422],
  ["mixed set", desired, { url: { "@set": [desired, { "@id": other }] } }, 422],
  ["nested list", desired, { url: { "@list": [desired, { "@value": other }] } }, 422],
  ["matching set", desired, { url: { "@set": [{ "@id": desired }] } }, 200],
  ["local base", desired, { "@context": { "@base": other }, "@id": "#event" }, 422],
  ["graph base", desired, { "@id": "#event" }, 422, { "@base": other }],
  ["relative base in context array", desired, {
    "@context": ["https://schema.org", { "@base": "other-show" }], "@id": "#event",
  }, 422],
  ["reference base", desired, { url: { "@context": { "@base": other }, "@id": "#event" } }, 422],
  ["overridden graph base", desired, { "@context": { "@base": desired }, "@id": "#event" }, 200, { "@base": other }],
  ["reset context", desired, { "@context": null, "@id": "#event" }, 200, { "@base": other }],
  ["relative base after graph base", desired, { "@context": { "@base": "other-show" }, "@id": "#event" }, 422, { "@base": "/tickets/" }],
  ["disabled base", desired, { "@context": { "@base": null }, "@id": "other-show" }, 200],
]) {
  test(`Oztix checks JSON-LD identities with a ${label}`, async () => {
    const event = { "@type": "Event", name: "Summer Show", startDate: "2027-02-20", ...identity };
    const block = context ? { "@context": context, "@graph": [event] } : event;
    setTransport(async (url) => {
      pageCalls.push(url.href);
      return new Response(`${markup}<script type="application/ld+json">${JSON.stringify(block)}</script>`);
    });
    const res = await POST(request(requested));
    const body = await res.json();
    assert.deepEqual(pageCalls, [requested]);
    assert.equal(res.status, status);
    if (status === 422) {
      assert.equal(body.error.code, "unsupported_url");
      assert.equal(body.facts, undefined);
    } else {
      assert.equal(body.dateISO, "2027-02-20");
    }
  });
}

for (const [label, description, status] of [
  ["a conflicting reverse URL", { "@id": "/events/other-show", "@reverse": { "s:url": { "@id": "#event" } } }, 422],
  ["a matching reverse URL", { "@id": "/events/desired-show", "@reverse": { "s:url": [{ "@id": "#event" }] } }, 200],
  ["a reverse URL for another subject", { "@id": other, "@reverse": { "s:url": { "@id": "#venue" } } }, 200],
  ["a conflicting reverse URL with a coerced ID", {
    "@context": { page: pageId }, "@id": "/events/other-show", "@reverse": { page: "#event" },
  }, 422],
  ["a matching reverse URL with a coerced ID", {
    "@context": { page: pageId }, "@id": desired, "@reverse": { page: "#event" },
  }, 200],
  ["a reverse URL with a different reference base", {
    "@context": { page: { ...pageId, "@context": { "@base": other } } },
    "@id": other, "@reverse": { page: "#event" },
  }, 200],
  ["a reverse URL with an uncoerced string", {
    "@id": other, "@reverse": { "s:url": "#event" },
  }, 200],
  ["a reverse URL with a vocabulary reference", {
    "@context": { page: { "@id": "s:url", "@type": "@vocab" }, show: desired + "#event" },
    "@id": other, "@reverse": { page: "show" },
  }, 422],
  ["a reverse URL term with a set of coerced IDs", {
    "@context": { events: reversePage },
    "@id": other, events: { "@set": ["#venue", "#event"] },
  }, 422],
  ["a double reverse URL from another subject", {
    "@context": { events: reversePage }, "@id": other, "@reverse": { events: "#event" },
  }, 200],
  ["a reverse URL pointing to an anonymous graph", {
    "@context": { page: graphUrl }, "@id": other, "@reverse": { page: { "@id": "#event" } },
  }, 200],
  ["a reverse URL pointing to a named graph", {
    "@context": { page: { ...graphUrl, "@container": ["@graph", "@id"] } },
    "@id": other, "@reverse": { page: { "#event": { "@id": "#venue" } } },
  }, 422],
  ["a conflicting reverse URL term", {
    "@context": { events: { "@reverse": "s:url" }, ref: "@id" },
    "@id": other, events: [{ ref: "#event" }],
  }, 422],
  ["a matching reverse URL term", {
    "@context": { events: { "@reverse": "s:url" } },
    "@id": desired, events: { "@id": "#event" },
  }, 200],
  ["an anonymous member of a named graph", {
    "@context": { graphs: { "@id": "https://example.org/graphs", "@container": ["@graph", "@id"] } },
    graphs: { "#event": { "s:url": { "@id": other } } },
  }, 200],
  ["an identified member of a named graph", {
    "@context": { graphs: { "@id": "https://example.org/graphs", "@container": ["@graph", "@id"] } },
    graphs: { "#event": { "@id": "#event", "s:url": { "@id": other } } },
  }, 422],
  ["conflicting URL", { "@id": "#event", url: other }, 422],
  ["nested subject ID", { "@nest": { "@id": "#event" }, url: other }, 422],
  ["nested properties", { "@id": "#event", details: { page: other }, "@context": { details: "@nest", page: "s:url" } }, 422],
  ["indexed descriptions", {
    "@context": { items: { "@id": "s:mainEntity", "@container": "@index" }, primary: null },
    items: { primary: { "@id": "#event", url: other } },
  }, 422],
  ["conflicting custom index URL", {
    "@context": { page: { "@id": "s:url", "@type": "@id" }, items: { "@id": "s:mainEntity", "@container": "@index", "@index": "page" } },
    items: { [other]: { "@id": "#event" } },
  }, 422],
  ["matching custom index URL", {
    "@context": { page: { "@id": "s:url", "@type": "@id" }, items: { "@id": "s:mainEntity", "@container": "@index", "@index": "page" } },
    items: { [desired]: { "@id": "#event" } },
  }, 200],
  ["ordinary index label", {
    "@context": { items: { "@id": "s:mainEntity", "@container": "@index" } },
    items: { [other]: { "@id": "#event" } },
  }, 200],
  ["custom index with vocab coercion in a set", {
    "@context": { bad: other, page: { "@id": "s:url", "@type": "@vocab" }, items: { "@id": "s:mainEntity", "@container": "@index", "@index": "page" } },
    items: { bad: { "@set": [{ "@id": "#event" }] } },
  }, 422],
  ["conflicting set member keyed by ID", {
    "@context": { items: { "@id": "s:mainEntity", "@container": "@id" }, page: "s:url" },
    items: { "#event": { "@set": [{ page: other }] } },
  }, 422],
  ["matching set member keyed by ID", {
    "@context": { items: { "@id": "s:mainEntity", "@container": "@id" }, page: "s:url" },
    items: { "#event": { "@set": [{ page: desired }] } },
  }, 200],
  ["explicit ID on set member overrides map key", {
    "@context": { items: { "@id": "s:mainEntity", "@container": "@id" }, page: "s:url" },
    items: { "#event": { "@set": [{ "@id": "#venue", page: other }] } },
  }, 200],
  ["a subject keyed by ID", {
    "@context": { items: { "@id": "s:mainEntity", "@container": "@id" } },
    items: { "#event": { url: other } },
  }, 422],
  ["a subject keyed by type", {
    "@context": { items: { "@id": "s:mainEntity", "@container": "@type" }, Thing: { "@id": "s:Thing", "@context": { page: "s:url" } } },
    items: { Thing: { "@id": "#event", page: other } },
  }, 422],
  ["type-scoped alias on a second description", {
    "@context": { kind: "@type", Thing: { "@id": "s:Thing", "@context": { page: "s:url" } } },
    kind: "Thing", "@id": "#event", page: other,
  }, 422],
  ["conflicting mainEntity", { "@type": "WebPage", mainEntity: { "@id": "#event", url: "/events/other-show" } }, 422],
  ["different mainEntity", { "@type": "WebPage", mainEntity: { "@id": "#venue", url: other } }, 200],
  ["nested Event that is not standalone", {
    "@type": "WebPage", mainEntity: { "@type": "Event", "@id": "#another", name: "Another Show", startDate: "2027-02-21" },
  }, 200],
  ["nested list item with inherited aliases", {
    "@type": "ItemList", "@context": { subject: "@id", page: "s:url" },
    itemListElement: [{ item: { subject: "#event", page: other } }],
  }, 422],
  ["mainEntity under a different vocabulary", {
    "@context": customVocabulary, mainEntity: { "@id": "#event", url: other },
  }, 200],
  ["mainEntity under a different base", {
    "@context": { "@base": other }, mainEntity: { "@id": "#event", url: other },
  }, 200],
  ["disabled mainEntity", {
    "@context": { mainEntity: null }, mainEntity: { "@id": "#event", url: other },
  }, 200],
  ["property defined as JSON", {
    "@context": { metadata: { "@id": "https://example.org/metadata", "@type": "@json" } },
    metadata: { "@id": "#event", url: other },
  }, 200],
  ["JSON literal containing unrelated data", {
    metadata: { "@type": "@json", "@value": { "@id": "#event", url: other } },
  }, 200],
  ["matching URL", { "@id": "#event", url: desired }, 200],
  ["different fragment", { "@id": "#venue", url: other }, 200],
  ["different base", { "@context": { "@base": other }, "@id": "#event", url: other }, 200],
  ["absolute alias and local base", {
    "@context": { "@base": other, subject: "@id", page: "s:url" },
    subject: desired + "#event", page: "#details",
  }, 422],
]) {
  for (const first of [true, false]) {
    test(`Oztix checks a split description with ${label} ${first ? "before" : "after"} the Event`, async () => {
      const event = { "@type": "Event", "@id": "#event", name: "Summer Show", startDate: "2027-02-20" };
      const block = {
        "@context": { s: "https://schema.org/" },
        "@graph": first ? [description, event] : [event, description],
      };
      setTransport(async () => new Response(`<script type="application/ld+json">${JSON.stringify(block)}</script>`));
      const res = await POST(request(desired));
      const body = await res.json();
      assert.equal(res.status, status);
      if (status === 422) {
        assert.equal(body.error.code, "unsupported_url");
        assert.equal(body.facts, undefined);
      } else {
        assert.equal(body.dateISO, "2027-02-20");
      }
    });
  }
}

const eventScript = `<script type="application/ld+json">${JSON.stringify({
  "@type": "Event", "@id": "#event", name: "Summer Show", startDate: "2027-02-20", url: desired,
})}</script>`;
const conflictScript = '<script type="application/ld+json">{"@id":"#event","url":"/events/other-show"}</script>';

test("Oztix accepts a complete event page at the byte limit", async () => {
  setTransport(async () => new Response(eventScript.padEnd(INTAKE_LIMITS.pageBytes)));
  const res = await POST(request(desired));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).dateISO, "2027-02-20");
});

test("Oztix refuses a page with a conflicting event description beyond the byte limit", async () => {
  const encoder = new TextEncoder();
  setTransport(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(eventScript.padEnd(INTAKE_LIMITS.pageBytes)));
      controller.enqueue(encoder.encode(conflictScript));
      controller.close();
    },
  })));
  const res = await POST(request(desired));
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.error.code, "too_large");
  assert.equal(body.fallback.kind, "manual_event");
  assert.equal(body.fallback.provider, "oztix");
  assert.equal(body.facts, undefined);
});

for (const [label, html, error] of [
  ["ignores a description in textarea text", eventScript + `<textarea>${conflictScript}</textarea>`],
  ["checks a separate script describing the event", eventScript + conflictScript, "unsupported_url"],
  ["ignores a template description", eventScript + `<template>${conflictScript}</template>`],
  ["cannot select an event from textarea text", `<textarea>${eventScript}</textarea>`, "access_restricted"],
]) {
  test(`Oztix ${label}`, async () => {
    setTransport(async () => new Response(html));
    const res = await POST(request(desired));
    const body = await res.json();
    if (error) {
      assert.equal(res.status, 422);
      assert.equal(body.error.code, error);
      assert.equal(body.facts, undefined);
    } else {
      assert.equal(res.status, 200);
      assert.equal(body.dateISO, "2027-02-20");
    }
  });
}
