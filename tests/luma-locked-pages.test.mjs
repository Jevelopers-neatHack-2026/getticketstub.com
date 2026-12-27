import assert from "node:assert/strict";
import { test } from "node:test";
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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-luma-locked-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
const { lumaEvent, parseLumaUrl, LUMA_PRIVATE_MESSAGE, LUMA_NOT_EVENT_MESSAGE } = await import("../src/customer/studio/research/luma.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const link = parseLumaUrl("https://luma.com/synthetic-event");
const event = { "@type": "Event", name: "Promoted Event", startDate: "2027-05-01", location: { "@type": "Place", name: "Register to see address" } };
const html = ({ ogUrl = "https://luma.com/synthetic-event", ogTitle = "Public Gathering", title = "Public Gathering", nodes = [event] } = {}) => `<!doctype html><html><head>
<meta property="og:url" content="${ogUrl}"><meta property="og:title" content="${ogTitle}"><title>${title}</title>
<script type="application/ld+json">${JSON.stringify(nodes)}</script></head><body>May 1, 2027</body></html>`;
const cases = [
  { name: "personal join destination", page: html({ ogUrl: "https://luma.com/join/guest-token?secret=hidden" }), expected: { kind: "not_event", message: LUMA_PRIVATE_MESSAGE } },
  { name: "personal short destination", page: html({ ogUrl: "https://luma.link/guest-token?secret=hidden" }), expected: { kind: "not_event", message: LUMA_PRIVATE_MESSAGE } },
  { name: "directory destination", page: html({ ogUrl: "https://luma.com/discover" }), expected: { kind: "not_event", message: LUMA_NOT_EVENT_MESSAGE } },
  { name: "locked Open Graph title", page: html({ ogTitle: "Private Event · Luma" }), expected: undefined },
  { name: "locked document title", page: html({ title: "Approval Required · Luma" }), expected: undefined },
  { name: "directory title with a promoted event", page: html({ ogTitle: "Upcoming Events · Events Calendar", nodes: [event, { "@type": "ItemList", itemListElement: [{ "@type": "ListItem", item: event }] }] }), expected: { kind: "not_event", message: LUMA_NOT_EVENT_MESSAGE } },
];

test("page-level Luma signals take precedence over incidental event markup", () => {
  for (const { name, page, expected } of cases) assert.deepEqual(lumaEvent(page, link), expected, name);
  const publicResult = lumaEvent(html(), link);
  assert.equal(publicResult.kind, "ok");
  assert.equal(publicResult.event.venue, undefined);
  assert.equal(publicResult.event.facts.find((fact) => fact.id === "venue")?.provenance, "pending");
  assert.deepEqual(lumaEvent(html({ nodes: [] }), link), { kind: "fallback_title" });
});

test("fixture route refuses conflicting pages without exposing personal destinations", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Unexpected external request"); };
  try {
    for (const { name, page, expected } of cases) {
      let calls = 0;
      setTransport(async () => { calls++; return new Response(page); });
      const response = await POST(new Request("http://localhost/api/research", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: link.url }) }));
      const body = await response.json();
      assert.notEqual(response.status, 200, name);
      if (expected) {
        assert.equal(response.status, 422, name);
        assert.equal(body.error.code, "unsupported_url", name);
        assert.equal(body.error.message, expected.message, name);
      }
      assert.equal(calls, 1, name);
      assert.doesNotMatch(JSON.stringify(body), /guest-token|secret=hidden|Promoted Event/, name);
    }
    for (const [page, expectedTitle] of [[html(), "Promoted Event"], [html({ nodes: [] }), "Public Gathering"]]) {
      setTransport(async () => new Response(page));
      const response = await POST(new Request("http://localhost/api/research", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: link.url }) }));
      assert.equal(response.status, 200);
      assert.equal((await response.json()).title, expectedTitle);
    }
  } finally {
    setTransport();
    globalThis.fetch = oldFetch;
  }
});
