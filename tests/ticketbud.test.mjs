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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketbud-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseTicketbudUrl } = await import("../src/customer/studio/research/ticketbud.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketbud/${name}`, import.meta.url), "utf8");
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

test("recognizes Ticketbud subdomain events and root /events/{id}, refusing search, org home, and lookalikes", () => {
  const sub = parseTicketbudUrl("https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026?utm=1");
  assert.equal(sub?.kind, "event");
  assert.equal(sub.url, "https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026");

  const uuid = parseTicketbudUrl("https://www.ticketbud.com/events/9f0d24b6-a09e-11f1-b167-42010a717021#top");
  assert.equal(uuid?.kind, "event");
  assert.equal(uuid.url, "https://ticketbud.com/events/9f0d24b6-a09e-11f1-b167-42010a717021");

  for (const url of [
    "https://ticketbud.com/",
    "https://ticketbud.com/events/search",
    "https://ticketbud.com/pages/event-websites",
    "https://milwaukeekrampusnacht.ticketbud.com/",
    "https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026/contact-organizer",
  ]) {
    assert.equal(parseTicketbudUrl(url)?.kind, "not_event", url);
  }
  for (const url of [
    "https://ticketbud.com.evil.example/events/123",
    "https://notticketbud.com/slug",
    "https://evil-ticketbud.com/slug",
    "https://api.ticketbud.com/slug",
  ]) {
    assert.equal(parseTicketbudUrl(url), undefined, url);
  }
});

test("Milwaukee synthetic fixture maps title, 2026-12-05, Brewery District, and Milwaukee", async () => {
  setTransport(async () => new Response(fixture("milwaukee-krampusnacht.synthetic.html")));
  const res = await POST(request("https://milwaukeekrampusnacht.ticketbud.com/milwaukee-krampusnacht-2026"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Milwaukee Krampusnacht 2026");
  assert.equal(event.dateISO, "2026-12-05");
  assert.equal(event.venue, "Brewery District");
  assert.equal(event.city, "Milwaukee");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Ticketbud" && f.provenance === "live"));
});

test("sanitized live Ticketbud UUID event capture parses Morrow, GA event", async () => {
  setTransport(async () => new Response(fixture("atlanta-bloc-burnaz.html")));
  const res = await POST(request("https://ticketbud.com/events/9f0d24b6-a09e-11f1-b167-42010a717021"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Atlanta Bloc Burnaz 21st Anniversary Party");
  assert.equal(event.dateISO, "2027-02-06");
  assert.equal(event.venue, "Bloc Burnaz Main Event");
  assert.equal(event.city, "Morrow");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Ticketbud"));
});

test("Ticketbud 404 yields not_found and search/org home URLs and saved HTML fixtures never yield stubs", async () => {
  for (const url of ["https://ticketbud.com/events/search", "https://milwaukeekrampusnacht.ticketbud.com/"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  for (const name of ["events-search.html", "organizer-home.synthetic.html"]) {
    setTransport(async () => new Response(fixture(name)));
    const res = await POST(request("https://milwaukeekrampusnacht.ticketbud.com/non-event-html"));
    assert.equal(res.status, 422, name);
    assert.equal((await res.json()).error.code, "unreadable_link", name);
  }

  setTransport(async () => new Response(fixture("not-found-404.synthetic.html"), { status: 404 }));
  const res = await POST(request("https://jasperparklodge.ticketbud.com/symphony-under-the-stars-2026"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");
});
