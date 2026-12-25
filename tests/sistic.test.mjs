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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-sistic-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { parseSisticUrl } = await import("../src/customer/studio/research/sistic.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/sistic/${name}`, import.meta.url), "utf8");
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

test("recognizes SISTIC /events/{code} across both hosts and refuses /, /events, and lookalikes", () => {
  for (const host of ["sistic.com.sg", "www.sistic.com.sg"]) {
    const link = parseSisticUrl(`https://${host}/events/westlife0226?utm=1`);
    assert.equal(link?.kind, "event");
    assert.equal(link.url, "https://www.sistic.com.sg/events/westlife0226");
  }
  for (const path of ["/", "/events", "/events/", "/about", "/events/a/b"]) {
    assert.equal(parseSisticUrl(`https://www.sistic.com.sg${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://sistic.com.sg.evil.example/events/westlife0226",
    "https://notsistic.com.sg/events/westlife0226",
  ]) {
    assert.equal(parseSisticUrl(url), undefined, url);
  }
});

test("Westlife dateless fixture keeps full title 'Westlife - A Gala Evening' in SISTIC manual fallback with no guessed date", async () => {
  setTransport(async () => new Response(fixture("westlife.synthetic.html")));
  const res = await POST(request("https://www.sistic.com.sg/events/westlife0226?utm=1"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "sistic");
  assert.equal(body.fallback.title, "Westlife - A Gala Evening");
  assert.equal(body.fallback.url, "https://www.sistic.com.sg/events/westlife0226");
});

test("homepage, /events listing, and unknown-code 200 shells never yield a stub", async () => {
  for (const url of ["https://www.sistic.com.sg/", "https://www.sistic.com.sg/events"]) {
    const res = await POST(request(url));
    assert.equal(res.status, 422, url);
    assert.equal((await res.json()).error.code, "unsupported_url", url);
  }
  assert.equal(pageCalls.length, 0);

  for (const name of ["home-shell.synthetic.html", "events-listing.synthetic.html", "unknown-code.synthetic.html"]) {
    setTransport(async () => new Response(fixture(name)));
    const res = await POST(request("https://www.sistic.com.sg/events/zzzz-not-real-9999"));
    assert.equal(res.status, 404, name);
    assert.equal((await res.json()).error.code, "not_found", name);
  }
});

test("SISTIC 403 challenge attributes manual fallback to sistic without retrying", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
  });
  const res = await POST(request("https://www.sistic.com.sg/events/westlife0226"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "sistic");
  assert.equal(pageCalls.length, 1);
});
