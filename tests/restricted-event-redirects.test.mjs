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

const start = "https://example.com/show";
const middle = "https://example.org/next";
const request = (url) => new Request("http://localhost/api/research", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }),
});
const oldFetch = globalThis.fetch;
let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = async () => { throw new Error("Unexpected external request"); };
});
afterEach(() => { setTransport(); globalThis.fetch = oldFetch; });

function transport(routes) {
  setTransport(async (url) => {
    calls.push(url.href);
    assert.ok(Object.hasOwn(routes, url.href), `Unexpected request: ${url.href}`);
    const value = routes[url.href];
    return value.startsWith("https://")
      ? new Response(null, { status: 302, headers: { location: value } })
      : new Response(value, { status: 200 });
  });
}

test("redirected restricted events return the same clean fallback as direct links", async () => {
  for (const [destination, provider, hops] of [
    ["https://www.axs.com/events/123/summer-show?utm_source=secret#tracking", "axs", [start]],
    ["https://www.tixr.com/groups/club/events/night-show-123?ref=secret", "tixr", [start, middle]],
    ["https://shotgun.live/en/events/night-show?utm_medium=secret", "shotgun", [start]],
    ["https://dubai.platinumlist.net/event-tickets/123/night-show?ref=secret", "platinumlist", [start, middle]],
  ]) {
    calls = [];
    const direct = await POST(request(destination));
    const directBody = await direct.json();
    assert.equal(direct.status, 422);
    assert.deepEqual(calls, []);
    transport(hops.length === 1 ? { [start]: destination } : { [start]: middle, [middle]: destination });
    const res = await POST(request(start));
    const body = await res.json();
    assert.equal(res.status, 422, provider);
    assert.deepEqual(body, directBody, provider);
    assert.equal(body.error.code, "access_restricted");
    assert.equal(body.fallback.provider, provider);
    assert.ok(!JSON.stringify(body.fallback).includes("secret"));
    assert.equal(body.title, undefined);
    assert.equal(body.facts, undefined);
    assert.deepEqual(calls, hops);
  }
});

test("restricted provider listings are refused without requesting them", async () => {
  transport({ [start]: "https://www.axs.com/artists" });
  const res = await POST(request(start));
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.error.code, "unsupported_url");
  assert.equal(body.fallback, undefined);
  assert.equal(body.facts, undefined);
  assert.deepEqual(calls, [start]);
});

test("Queue-it redirect retains the original manual fallback and makes no queue request", async () => {
  transport({ [start]: "https://example.queue-it.net/?c=event&e=show" });
  const res = await POST(request(start));
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.url, start);
  assert.equal(body.fallback.provider, "unknown");
  assert.deepEqual(calls, [start]);
});

test("ordinary redirects are followed and parsed", async () => {
  transport({ [start]: middle, [middle]: '<title>Example Concert</title>' });
  const res = await POST(request(start));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.title, "Example Concert");
  assert.deepEqual(calls, [start, middle]);
});

test("adapter destination restrictions still refuse a restricted event on another host", async () => {
  const adapterUrl = "https://www.ticketino.com/de/Event/example/217466";
  transport({ [adapterUrl]: "https://www.axs.com/events/123/summer-show" });
  const res = await POST(request(adapterUrl));
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.error.code, "unsupported_url");
  assert.equal(body.fallback, undefined);
  assert.deepEqual(calls, [adapterUrl]);
});

const fixtureUrl = "https://example.com/neathack";
for (const [destination, code] of [
  ["https://www.axs.com/events/123/summer-show?utm_source=secret", "access_restricted"],
  ["https://www.axs.com/artists", "unsupported_url"],
]) {
  test(`live fixture enrichment respects redirect policy for ${code}`, async () => {
    transport({ [fixtureUrl]: destination });
    const direct = await POST(request(destination));
    const res = await POST(request(fixtureUrl));
    const body = await res.json();
    assert.equal(res.status, 422);
    assert.equal(body.error.code, code);
    assert.deepEqual(body, await direct.json());
    assert.equal(body.facts, undefined);
    assert.deepEqual(calls, [fixtureUrl]);
  });
}

test("live fixture facts survive an ordinary enrichment failure", async () => {
  setTransport(async (url) => {
    calls.push(url.href);
    return new Response(null, { status: 404 });
  });
  const res = await POST(request(fixtureUrl));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.match(body.title, /neathack/i);
  assert.ok(body.facts.length > 0);
  assert.deepEqual(calls, [fixtureUrl]);
});
