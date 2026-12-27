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

test("private page heading overrides leftover event data without weather lookup", async () => {
  const html = fixture("pacific-evening.synthetic.html").replace(
    "<h1>Sunset Terrace Drinks</h1>",
    "<h1>Private Event - Invite Only</h1>",
  );
  let weatherCalls = 0;
  globalThis.fetch = async () => { weatherCalls++; throw new Error("Unexpected weather lookup"); };
  setTransport(async () => new Response(html));
  const res = await POST(request("https://partiful.com/e/sunset1234"));
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.error.message, "This Partiful invite is private. Ask the host for the details or enter them yourself.");
  assert.equal(body.fallback?.kind, "manual_event");
  assert.doesNotMatch(JSON.stringify(body), /Sunset Terrace Drinks|2026-11-14|Evergreen|Los Angeles/);
  assert.equal(weatherCalls, 0);
});

test("public RSVP-only address and private language in inactive content do not block event", async () => {
  const html = fixture("pacific-evening.synthetic.html")
    .replace('"name": "742 Evergreen Terrace"', '"name": "RSVP to see address"')
    .replace("<h1>Sunset Terrace Drinks</h1>", '<h1>Sunset Terrace Drinks</h1><p>RSVP to see address</p><!-- Private event: invite only --><script>const notice = "request to join";</script><style>.private::after { content: "private event" }</style>');
  setTransport(async () => new Response(html));
  const res = await POST(request("https://partiful.com/e/sunset1234"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.dateISO, "2026-11-14");
  assert.equal(body.city, undefined);
  assert.equal(body.venue, undefined);
  assert.doesNotMatch(JSON.stringify(body), /Evergreen|742|RSVP to see address/i);
});

test("private language in scripts and comments is ignored without structured data", () => {
  const link = parsePartifulUrl("https://partiful.com/e/sunset1234");
  const html = '<html><head><title>Public event</title></head><body><h1>Welcome</h1><!-- Private event --><script>"invite only"</script><style>/* request to join */</style></body></html>';
  assert.equal(partifulEvent(html, link), undefined);
});
