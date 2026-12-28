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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-puntoticket-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { INTAKE_LIMITS, setTransport } = await import("../src/server/intake-url.ts");
const { parsePuntoticketUrl } = await import("../src/customer/studio/research/puntoticket.ts");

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

test("encoded reserved names and malformed paths are rejected before fetching", async () => {
  for (const path of ["/%74odos?direct=true", "/%54eAtRo", "/m%75sica", "/%65vento", "/%", "/bad%ZZ", "/%E0%A4%A", "/a%2Fb", "/a%5Cb", "/a%00b"]) {
    const url = `https://www.puntoticket.com${path}`;
    assert.equal(parsePuntoticketUrl(url)?.kind, "not_event", path);
    const res = await POST(request(url));
    assert.equal(res.status, 422, path);
    assert.equal((await res.json()).error.code, "unsupported_url", path);
  }
  assert.deepEqual(pageCalls, []);
  for (const path of ["/%2574odos", "/musica-en-vivo-2026", "/%6Dusic-festival-2026"]) {
    const result = parsePuntoticketUrl(`https://www.puntoticket.com${path}`);
    assert.equal(result?.kind, "event", path);
    assert.equal(result.url, `https://www.puntoticket.com${path}`);
  }
});

const concert = `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org", "@type": "MusicEvent", name: "Synthetic Concert",
  startDate: "2026-10-17T21:00:00", location: { "@type": "Place", name: "Arena", address: { addressLocality: "Santiago" } },
})}</script>`;

test("a same-provider category canonical rejects a featured dated event", async () => {
  for (const tag of [
    '<link title="Shows > Theatre" rel="canonical" href="/teatro">',
    "<template><link rel=canonical href=/concert></template><link rel=canonical title='A > B' href=/musica>",
    '<link rel="canonical" href="https://puntoticket.com/%74eatro">',
    '<link href="/ToDoS?direct=true&amp;x=1" rel="canonical">',
    '<link REL="alternate canonical" HREF="https://www.puntoticket.com/musica">',
    '<link rel=canonical href=/teatro>',
    '<link href=/ToDoS?direct=true&amp;x=1 rel="alternate canonical">',
    '<link rel=canonical href="/musica">',
  ]) {
    setTransport(async () => new Response(`${tag}${concert}`));
    const res = await POST(request("https://www.puntoticket.com/featured-concert"));
    assert.equal(res.status, 422, tag);
    assert.equal((await res.json()).error.code, "unsupported_url", tag);
  }
});

test("category words in event slugs remain valid with source attribution", async () => {
  const url = "https://www.puntoticket.com/musica-en-vivo-2026";
  const tags = [
    "",
    `<link rel="canonical" href="${url}">`,
    '<link rel="canonical" href="https://other.example/teatro">',
    '<!-- <link rel="canonical" href="/teatro"> -->',
    '<template><link rel="canonical" href="/musica"></template>',
    '<template><template></template><link rel=canonical href=/teatro></template>',
    '<textarea><link rel=canonical href=/musica></textarea>',
    `<div title='<link rel="canonical" href="/musica">'></div>`,
  ];
  for (const tag of tags) {
    setTransport(async (u) => {
      pageCalls.push(u.href);
      return new Response(`${tag}${concert}`);
    });
    const res = await POST(request(url));
    assert.equal(res.status, 200, tag);
    const event = await res.json();
    assert.equal(event.title, "Synthetic Concert");
    assert.equal(event.dateISO, "2026-10-17");
    assert.equal(event.sourceUrl, url);
    assert.ok(event.facts.length > 0);
    assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "Punto Ticket" && f.sourceUrl === url && f.provenance === "live"));
  }
  assert.deepEqual(pageCalls, tags.map(() => url));
});

test("canonical URLs use the first active base and preserve event attribution", async () => {
  const url = "https://www.puntoticket.com/featured-concert";
  for (const [tags, status] of [
    ['<base href="/todos"><link rel="canonical">', 200],
    ['<base href="/todos"><link rel="canonical" href="">', 422],
    ['<base href="/todos"><link rel="canonical" href="?direct=true">', 422],
    ['<base href="https://other.example/"><link rel="canonical" href="/teatro">', 200],
    ['<link rel="canonical" href="?direct=true"><base href="/todos"><base href="/concert">', 422],
    ['<template><base href="/todos"></template><base href="https://other.example/"><link rel=canonical href=/teatro>', 200],
    ['<base href="http://["><base href="/todos"><link rel=canonical href="?x">', 200],
    ['<base href="javascript:alert(1)"><base href="/todos"><link rel=canonical href="?x">', 200],
  ]) {
    setTransport(async () => new Response(`${tags}${concert}`));
    const res = await POST(request(url));
    assert.equal(res.status, status, tags);
    const body = await res.json();
    if (status === 422) assert.equal(body.error.code, "unsupported_url", tags);
    else {
      assert.equal(body.sourceUrl, url, tags);
      assert.ok(body.facts.filter((f) => f.id !== "weather").every((f) => f.sourceUrl === url), tags);
    }
  }
});

test("relative canonical and base URLs use the final redirect URL", async () => {
  const url = "https://www.puntoticket.com/featured-concert";
  for (const tags of [
    '<link rel=canonical href=todos>',
    '<base href="."><link rel=canonical href=todos>',
  ]) {
    const calls = [];
    setTransport(async (u) => {
      calls.push(u.href);
      if (u.href === url) return new Response(null, { status: 302, headers: { location: "/featured-concert/" } });
      return new Response(`${tags}${concert}`);
    });
    const res = await POST(request(url));
    assert.equal(res.status, 200, tags);
    const body = await res.json();
    assert.equal(body.sourceUrl, url, tags);
    assert.ok(body.facts.filter((f) => f.id !== "weather").every((f) => f.sourceUrl === url), tags);
    assert.deepEqual(calls, [url, `${url}/`]);
  }
});

test("rejects a featured event when the category canonical falls beyond the page limit", async () => {
  const prefix = concert.padEnd(INTAKE_LIMITS.pageBytes, " ");
  setTransport(async () => new Response(`${prefix}<link rel="canonical" href="/teatro">`));
  const res = await POST(request("https://www.puntoticket.com/featured-concert"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "too_large");
});
