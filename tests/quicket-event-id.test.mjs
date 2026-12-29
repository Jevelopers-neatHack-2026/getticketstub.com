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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-quicket-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseQuicketUrl, quicketEvent } = await import("../src/customer/studio/research/quicket.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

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

const long = parseQuicketUrl("https://www.quicket.com/events/123-original");
const preview = '<meta property="og:title" content="Music Night"><meta property="og:description" content="Live on 20 November 2027">';
const schema = (fields = {}) => `<script type="application/ld+json">${JSON.stringify({ "@type": "MusicEvent", name: "Music Night", startDate: "2027-11-20", ...fields })}</script>`;
const og = (url) => `<meta property="og:url" content="${url}">`;
const canonical = (url) => `<link rel="canonical" href="${url}">`;

test("refuses conflicting page and selected event identities before mapping or preview fallback", () => {
  for (const html of [
    og("https://quicket.co.za/events/456-other") + schema(),
    og("/events/456-other") + preview,
    canonical("https://quicket.com/events/456-other") + preview,
    schema({ url: "/events/456-other" }) + preview,
    schema({ "@id": "https://quicket.com/events/456-other#event" }) + preview,
    schema({ url: "/events/123-same", "@id": "/events/456-other" }),
  ]) assert.equal(quicketEvent(html, long)?.kind, "not_event", html);
});

test("accepts matching mirrors, changed slugs, URL-less data and unrelated nested URLs", () => {
  for (const html of [
    og("https://quicket.co.za/events/123-new") + schema({ url: "https://quicket.com/events/123-another", "@id": "/events/123-new#event" }),
    canonical("/events/123-different") + preview,
    schema(),
    schema({ url: "https://outside.example/events/456", organizer: { url: "https://quicket.co.za/organisers/8" }, offers: { url: "https://quicket.co.za/events/456-other" } }),
  ]) assert.equal(quicketEvent(html, long)?.kind, "ok", html);
});

test("short codes do not become event IDs, while conflicting observed long identities are refused", () => {
  const short = parseQuicketUrl("https://qkt.io/456");
  assert.equal(quicketEvent(og("https://quicket.com/events/123-show") + schema({ url: "https://quicket.co.za/events/123-new" }), short)?.kind, "ok");
  assert.equal(quicketEvent(og("https://quicket.com/events/123-show") + schema({ url: "https://quicket.co.za/events/456-other" }), short)?.kind, "not_event");
});

test("short-link journey follows mocked transport and maps the event", async () => {
  setTransport(async (url) => {
    pageCalls.push(url.href);
    if (url.hostname === "qkt.io") return new Response(null, { status: 302, headers: { location: "https://www.quicket.co.za/events/123-show" } });
    return new Response(og("https://quicket.com/events/123-new") + schema({ url: "https://quicket.co.za/events/123-show" }));
  });
  const res = await POST(request("https://qkt.io/456"));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).title, "Music Night");
  assert.deepEqual(pageCalls, ["https://qkt.io/456", "https://www.quicket.co.za/events/123-show"]);
});
