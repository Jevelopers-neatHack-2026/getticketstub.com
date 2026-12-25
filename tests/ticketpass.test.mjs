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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketpass-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseTicketpassUrl } = await import("../src/customer/studio/research/ticketpass.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/ticketpass/${name}`, import.meta.url), "utf8");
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

test("recognizes Ticketpass event paths and refuses home, search, /create-event, and lookalikes", () => {
  const link = parseTicketpassUrl("https://www.ticketpass.org/event/brighton-community-benefit-gig?utm=1");
  assert.equal(link?.kind, "event");
  assert.equal(link.url, "https://ticketpass.org/event/brighton-community-benefit-gig");

  for (const path of ["/", "/event-search", "/create-event", "/about", "/pricing"]) {
    assert.equal(parseTicketpassUrl(`https://ticketpass.org${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://ticketpass.org.evil.example/event/show",
    "https://notticketpass.org/event/show",
    "https://app.ticketpass.org/event/show",
  ]) {
    assert.equal(parseTicketpassUrl(url), undefined, url);
  }
});

test("synthetic UK event fixture maps Europe/London date, venue, and Brighton with source Ticketpass", async () => {
  setTransport(async () => new Response(fixture("uk-event.synthetic.html")));
  const res = await POST(request("https://ticketpass.org/event/brighton-community-benefit-gig"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "Brighton Community Benefit Gig");
  assert.equal(event.dateISO, "2027-04-10");
  assert.equal(event.venue, "Komedia Brighton");
  assert.equal(event.city, "Brighton");
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Ticketpass" && f.provenance === "live"));
});

test("Ticketpass home and /create-event are refused without fetching, saved home/JS-shell HTML yield manual fallback, and 404 gives not_found", async () => {
  for (const url of ["https://ticketpass.org/", "https://ticketpass.org/create-event", "https://ticketpass.org/event-search"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  for (const name of ["js-shell.synthetic.html", "home.html"]) {
    setTransport(async () => new Response(fixture(name)));
    const res = await POST(request("https://ticketpass.org/event/client-only-show"));
    assert.equal(res.status, 422, name);
    const body = await res.json();
    assert.equal(body.error.code, "access_restricted", name);
    assert.equal(body.fallback.provider, "ticketpass", name);
    assert.ok(!JSON.stringify(body).includes("Ethical Ticketing"), name);
  }

  setTransport(async () => new Response("Not Found", { status: 404 }));
  const r404 = await POST(request("https://ticketpass.org/event/missing-show"));
  assert.equal(r404.status, 404);
  assert.equal((await r404.json()).error.code, "not_found");
});
