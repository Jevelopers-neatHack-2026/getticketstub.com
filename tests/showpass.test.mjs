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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-showpass-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseShowpassUrl, showpassEvent } = await import("../src/customer/studio/research/showpass.ts");
const { normalizeIntakeUrlKey } = await import("../src/customer/start/intake-url-parse.ts");
const { parseBatchPaste } = await import("../src/customer/start/make.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/showpass/${name}`, import.meta.url), "utf8");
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
    throw new Error(`Unexpected page request: ${url.href}`);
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

test("recognises showpass.com and www.showpass.com single-segment and /fr/ event slugs", () => {
  for (const host of ["showpass.com", "www.showpass.com", "WWW.SHOWPASS.COM."]) {
    const en = parseShowpassUrl(`https://${host}/calgary-tattoo-2026?utm_source=ig#top`);
    assert.equal(en?.kind, "event", host);
    assert.equal(en.slug, "calgary-tattoo-2026");
    assert.equal(en.locale, "en");
    assert.equal(en.canonicalId, "showpass:event:calgary-tattoo-2026");
    assert.equal(en.url, "https://www.showpass.com/calgary-tattoo-2026/");

    const fr = parseShowpassUrl(`https://${host}/fr/calgary-tattoo-2026/`);
    assert.equal(fr?.kind, "event", host);
    assert.equal(fr.locale, "fr");
    assert.equal(fr.canonicalId, en.canonicalId);
    assert.equal(fr.url, "https://www.showpass.com/fr/calgary-tattoo-2026/");
  }
});

test("refuses home, /fr/, reserved paths, and multi-segment paths as non-events without fetching", async () => {
  const nonEvents = [
    "/",
    "/fr",
    "/fr/",
    "/sell/",
    "/pricing/",
    "/organizations/",
    "/organizations/calgary-expo/",
    "/about/",
    "/contact/",
    "/login/",
    "/signup/",
    "/search/",
    "/events/",
    "/help/",
    "/terms/",
    "/privacy/",
    "/blog/",
    "/careers/",
    "/fr/sell/",
    "/calgary-tattoo-2026/tickets/",
    "/a/b/c/",
    "/calgary%2Ftattoo/",
  ];

  for (const path of nonEvents) {
    assert.equal(parseShowpassUrl(`https://www.showpass.com${path}`)?.kind, "not_event", path);
    const res = await POST(request(`https://www.showpass.com${path}`));
    assert.equal(res.status, 422, path);
    assert.equal((await res.json()).error.code, "unsupported_url", path);
  }
  assert.equal(pageCalls.length, 0);
});

test("ignores lookalikes, unrecognised subdomains, credentials, non-http schemes and ports", () => {
  for (const url of [
    "https://showpass.com.evil.example/calgary-tattoo-2026/",
    "https://notshowpass.com/calgary-tattoo-2026/",
    "https://dev.showpass.com/calgary-tattoo-2026/",
    "https://api.showpass.com/calgary-tattoo-2026/",
    "https://events.showpass.com/calgary-tattoo-2026/",
    "https://u:p@www.showpass.com/calgary-tattoo-2026/",
    "ftp://www.showpass.com/calgary-tattoo-2026/",
    "https://www.showpass.com:8443/calgary-tattoo-2026/",
  ]) {
    assert.equal(parseShowpassUrl(url), undefined, url);
  }
});

test("Calgary event fixture converts UTC instant to America/Edmonton local date with source: 'Showpass'", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("calgary-event.synthetic.html"), { status: 200 });
  });

  const res = await POST(request("https://showpass.com/calgary-tattoo-2026?utm_medium=social"));
  assert.equal(res.status, 200);
  const event = await res.json();

  assert.equal(event.type, "concert");
  assert.equal(event.title, "Calgary Tattoo & Arts Festival 2026");
  // 2026-10-16T02:00:00Z in America/Edmonton (UTC-6) is 2026-10-15 20:00 local time.
  assert.equal(event.dateISO, "2026-10-15");
  assert.equal(event.venue, "BMO Centre");
  assert.equal(event.city, "Calgary");
  assert.equal(event.sourceUrl, "https://www.showpass.com/calgary-tattoo-2026/");
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-10-15 – 2026-10-17");
  assert.equal(event.facts.find((f) => f.id === "country")?.value, "CAN");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Showpass" && f.provenance === "live" && f.sourceUrl === "https://www.showpass.com/calgary-tattoo-2026/"));
  assert.deepEqual(pageCalls, ["https://www.showpass.com/calgary-tattoo-2026/"]);
});

test("US event fixture and /fr/ locale route map America/Los_Angeles local date with source: 'Showpass'", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(fixture("us-event.synthetic.html"), { status: 200 });
  });

  const res = await POST(request("https://www.showpass.com/fr/death-cab-for-cutie/"));
  assert.equal(res.status, 200);
  const event = await res.json();

  assert.equal(event.type, "concert");
  assert.equal(event.title, "Death Cab for Cutie");
  // 2026-11-08T03:30:00Z in America/Los_Angeles (PST/PDT) is 2026-11-07 evening local time.
  assert.equal(event.dateISO, "2026-11-07");
  assert.equal(event.venue, "The Crocodile");
  assert.equal(event.city, "Seattle");
  assert.equal(event.sourceUrl, "https://www.showpass.com/fr/death-cab-for-cutie/");
  assert.equal(event.facts.find((f) => f.id === "country")?.value, "US");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Showpass" && f.provenance === "live"));
  assert.deepEqual(pageCalls, ["https://www.showpass.com/fr/death-cab-for-cutie/"]);
});

test("dateless title-only event falls back with low confidence and never invents a date", async () => {
  const html = fixture("dateless-title.synthetic.html");
  const link = parseShowpassUrl("https://www.showpass.com/late-night-acoustic/");
  const direct = showpassEvent(html, link);
  assert.equal(direct.title, "Late Night Acoustic Showcase");
  assert.equal(direct.dateISO, undefined);
  assert.equal(direct.facts.length, 0);

  setTransport(async () => new Response(html, { status: 200 }));
  const res = await POST(request("https://www.showpass.com/late-night-acoustic/"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Late Night Acoustic Showcase");
  assert.equal(event.dateISO, undefined);
  assert.equal(event.facts.find((f) => f.id === "date")?.provenance, "pending");
});

test("home page fixture never yields a stub either via route or direct extraction", async () => {
  const homeHtml = fixture("home.synthetic.html");
  const link = parseShowpassUrl("https://www.showpass.com/some-slug/");
  assert.equal(showpassEvent(homeHtml, link), undefined);

  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response(homeHtml, { status: 200 });
  });
  const res = await POST(request("https://www.showpass.com/"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);
});

test("invalid embedded dates are ignored and redirects to non-matching destinations are blocked", async () => {
  const badDateHtml = fixture("calgary-event.synthetic.html").replace("2026-10-16T02:00:00Z", "2026-02-30T02:00:00Z");
  const link = parseShowpassUrl("https://www.showpass.com/calgary-tattoo-2026/");
  const parsed = showpassEvent(badDateHtml, link);
  assert.equal(parsed.dateISO, undefined);

  for (const dest of ["/", "/sell/", "/other-event/", "https://example.com/event", "http://127.0.0.1/x"]) {
    pageCalls = [];
    setTransport(async (url) => {
      pageCalls.push(url.href);
      return new Response(null, { status: 302, headers: { location: dest } });
    });
    const res = await POST(request("https://www.showpass.com/calgary-tattoo-2026/"));
    assert.equal(res.status, 422, dest);
    assert.equal((await res.json()).error.code, "unsupported_url", dest);
    assert.equal(pageCalls.length, 1);
  }

  // Same canonical event redirect (/slug/ -> /fr/slug/) is allowed
  pageCalls = [];
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return pageCalls.length === 1
      ? new Response(null, { status: 302, headers: { location: "/fr/calgary-tattoo-2026/" } })
      : new Response(fixture("calgary-event.synthetic.html"), { status: 200 });
  });
  const okRes = await POST(request("https://www.showpass.com/calgary-tattoo-2026/"));
  assert.equal(okRes.status, 200);
  assert.equal(pageCalls.length, 2);
});

test("demo mode returns demo_only with zero page fetches", async () => {
  process.env.TICKETSTUB_RUNTIME_MODE = "demo";
  const res = await POST(request("https://www.showpass.com/calgary-tattoo-2026/"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "demo_only");
  assert.equal(pageCalls.length, 0);
});

test("Cloudflare 403 challenge attributes manual fallback to showpass without retrying", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return new Response("<html><title>Just a moment...</title></html>", {
      status: 403,
      headers: { "cf-mitigated": "challenge" },
    });
  });

  const res = await POST(request("https://www.showpass.com/calgary-tattoo-2026/?utm_source=private"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "showpass");
  assert.equal(body.fallback.url, "https://www.showpass.com/calgary-tattoo-2026/");
  assert.equal(pageCalls.length, 1);
});

test("deduplicates Showpass /{slug}/ and /fr/{slug}/ links in bulk paste (#141, #189)", () => {
  const enKey = normalizeIntakeUrlKey(new URL("https://showpass.com/calgary-tattoo-2026?utm_source=ig"));
  const frKey = normalizeIntakeUrlKey(new URL("https://www.showpass.com/fr/calgary-tattoo-2026/"));
  const caseKey = normalizeIntakeUrlKey(new URL("https://www.showpass.com/CALGARY-TATTOO-2026/"));
  assert.equal(enKey, "https://www.showpass.com/calgary-tattoo-2026/");
  assert.equal(frKey, enKey);
  assert.equal(caseKey, enKey);

  const pasted = parseBatchPaste([
    "https://showpass.com/calgary-tattoo-2026?utm_source=ig",
    "https://www.showpass.com/fr/calgary-tattoo-2026/",
    "https://www.showpass.com/Calgary-Tattoo-2026",
  ].join("\n"));
  assert.equal(pasted.validCount, 1);
  assert.equal(pasted.duplicateCount, 2);
});

const embeddedPage = (events) => `<!doctype html><title>Upcoming Events | Showpass</title><script type="application/json">${JSON.stringify({ events })}</script>`;
const embeddedEvent = (slug, name, venue, starts_on = "2026-10-16T02:00:00Z") => ({
  ...(slug ? { slug } : {}), name, starts_on, timezone: "America/Edmonton", venue: { name: venue, city: "Calgary" },
});

test("embedded selection uses the requested slug after recommendations, including French links", async () => {
  const events = [embeddedEvent("other", "Other Event", "Other Hall"), embeddedEvent("target", "Target Event", "Target Hall")];
  setTransport(async (url) => { pageCalls.push(url.href); return new Response(embeddedPage(events)); });
  for (const path of ["/target/", "/fr/target/"]) {
    const res = await POST(request(`https://www.showpass.com${path}`));
    assert.equal(res.status, 200);
    const event = await res.json();
    assert.equal(event.title, "Target Event");
    assert.equal(event.venue, "Target Hall");
    assert.equal(event.dateISO, "2026-10-15");
    assert.equal(event.city, "Calgary");
  }
  assert.equal(pageCalls.length, 2);
});

test("embedded mismatches and ambiguous collections never become a listing title", async () => {
  const other = embeddedEvent("other", "Other Event", "Other Hall");
  const target = embeddedEvent("target", "Target Event", "Target Hall");
  for (const events of [
    [other],
    [other, embeddedEvent("different", "Different Event", "Different Hall")],
    [embeddedEvent(null, "First Event", "First Hall"), embeddedEvent(null, "Second Event", "Second Hall")],
    [target, embeddedEvent("target", "Conflicting Event", "Different Hall")],
  ]) {
    const html = embeddedPage(events);
    assert.equal(showpassEvent(html, parseShowpassUrl("https://www.showpass.com/target/")), undefined);
    setTransport(async () => new Response(html));
    const res = await POST(request("https://www.showpass.com/target/"));
    assert.notEqual(res.status, 200);
  }
});

test("a lone embedded event without a slug remains supported", async () => {
  setTransport(async () => new Response(embeddedPage([embeddedEvent(null, "Lone Event", "Lone Hall")])));
  const res = await POST(request("https://www.showpass.com/target/"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Lone Event");
  assert.equal(event.venue, "Lone Hall");
  assert.equal(event.dateISO, "2026-10-15");
});
