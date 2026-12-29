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

const source = "https://ticketpass.org/event/brighton-community-benefit-gig";
const html = (node) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
const event = (identity = {}) => ({ "@type": "Event", name: "A community gig", startDate: "2027-04-10", ...identity });
const redirect = (location) => new Response(null, { status: 302, headers: { location } });

test("redirects preserve event identity at every hop", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (pageCalls.length === 1) return redirect("https://www.ticketpass.org/e/BRIGHTON-COMMUNITY-BENEFIT-GIG");
    return redirect("/events/a-different-show");
  });
  const res = await POST(request(source));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.deepEqual(pageCalls, [source, "https://www.ticketpass.org/e/BRIGHTON-COMMUNITY-BENEFIT-GIG"]);
});

test("equivalent redirect aliases and relative event identities are accepted", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    return pageCalls.length === 1 ? redirect("https://www.ticketpass.org/events/BRIGHTON-COMMUNITY-BENEFIT-GIG") : new Response(html(event({ url: "/e/brighton-community-benefit-gig?ref=one", "@id": "/event/brighton-community-benefit-gig#event" })));
  });
  const res = await POST(request(source));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.title, "A community gig");
  assert.equal(body.sourceUrl, source);
  assert.equal(pageCalls.length, 2);
});

test("conflicting Ticketpass event URLs in either identity field are refused", async () => {
  for (const identity of [
    { url: "/event/another-show" },
    { "@id": "https://www.ticketpass.org/e/another-show#event" },
    { url: "/events/brighton-community-benefit-gig", "@id": "/event/another-show" },
  ]) {
    setTransport(async (url) => { pageCalls.push(url.href); return new Response(html(event(identity))); });
    const res = await POST(request(source));
    assert.equal(res.status, 422, JSON.stringify(identity));
    const body = await res.json();
    assert.equal(body.error.code, "unsupported_url");
    assert.equal(body.title, undefined);
  }
  assert.deepEqual(pageCalls, [source, source, source]);
});

test("a node without a URL is usable, while listings and empty shells cannot produce a stub", async () => {
  for (const [content, status, code] of [
    [html(event()), 200, undefined],
    [html({ "@type": "ItemList", itemListElement: [{ item: event({ url: "/event/another-show" }) }] }), 422, "unsupported_url"],
    [fixture("js-shell.synthetic.html"), 422, "access_restricted"],
  ]) {
    setTransport(async (url) => { pageCalls.push(url.href); return new Response(content); });
    const res = await POST(request(source));
    assert.equal(res.status, status);
    const body = await res.json();
    if (code) assert.equal(body.error.code, code);
    else assert.equal(body.title, "A community gig");
    if (code === "access_restricted") assert.equal(body.fallback.provider, "ticketpass");
  }
  assert.deepEqual(pageCalls, [source, source, source]);
});
