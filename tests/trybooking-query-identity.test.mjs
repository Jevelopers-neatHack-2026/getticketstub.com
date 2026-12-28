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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-trybooking-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { parseTryBookingUrl } = await import("../src/customer/studio/research/trybooking.ts");
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

globalThis.fetch = async () => { throw new Error("Unexpected network request"); };

const request = (url) => new Request("http://localhost/api/research", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }),
});
const html = `<script type="application/ld+json">{"@type":"Event","name":"Example","startDate":"2026-11-14"}</script>`;

const valid = [
  ["https://trybooking.com/events/landing?eid=123&ref=a", "au", "https://www.trybooking.com/events/landing?eid=123"],
  ["https://trybooking.com/book/event?ref=a&eid=123&eid=123", "au", "https://www.trybooking.com/events/landing?eid=123"],
  ["https://trybooking.co.nz/book/event?%65id=123&ref=a&eid=123", "nz", "https://www.trybooking.com/nz/events/landing?eid=123"],
  ["https://trybooking.com/nz/events/landing?eid=123&%65id=123", "nz", "https://www.trybooking.com/nz/events/landing?eid=123"],
  ["https://trybooking.co.uk/events/landing?eid=123&eid=123", "uk", "https://www.trybooking.com/uk/events/landing?eid=123"],
  ["https://trybooking.com/uk/book/event?eid=123", "uk", "https://www.trybooking.com/uk/events/landing?eid=123"],
];
const invalidQueries = ["eid=123&eid=456", "eid=456&eid=123", "eid=123&eid=", "eid=&eid=123", "eid=123&eid=abc", "eid=abc&eid=123", "eid=123&%65id=456", "eid=123&eid=12x", "eid=", "ref=123"];

test("numeric identities and actual fetch URLs normalize repeated IDs and aliases", async () => {
  try {
    for (const [input, region, expected] of valid) {
      const parsed = parseTryBookingUrl(input);
      assert.equal(parsed.kind, "event", input);
      assert.equal(parsed.region, region, input);
      assert.equal(parsed.canonicalId, "trybooking:eid:123", input);
      assert.equal(parsed.url, expected, input);
      const calls = [];
      setTransport(async (url) => { calls.push(url.href); return new Response(html); });
      await POST(request(input));
      assert.deepEqual(calls, [expected], input);
    }
  } finally { setTransport(); }
});

test("conflicting, empty and malformed IDs are refused before fetching", async () => {
  try {
    const calls = [];
    setTransport(async (url) => { calls.push(url.href); throw new Error("unexpected fetch"); });
    for (const path of ["events/landing", "book/event"]) {
      for (const query of invalidQueries) {
        const input = `https://trybooking.com/${path}?${query}`;
        assert.equal(parseTryBookingUrl(input)?.kind, "not_event", input);
        const response = await POST(request(input));
        assert.equal(response.status, 422, input);
        assert.equal((await response.json()).error.code, "unsupported_url", input);
      }
    }
    assert.deepEqual(calls, []);
  } finally { setTransport(); }
});

test("ordinary short codes retain identity and fetch URL with query noise", async () => {
  const input = "https://trybooking.co.uk/ABC123?eid=123&eid=456&ref=x";
  const parsed = parseTryBookingUrl(input);
  assert.equal(parsed.canonicalId, "trybooking:uk:ABC123");
  assert.equal(parsed.url, "https://www.trybooking.com/uk/ABC123");
  const calls = [];
  try {
    setTransport(async (url) => { calls.push(url.href); return new Response(html); });
    await POST(request(input));
    assert.deepEqual(calls, [parsed.url]);
  } finally { setTransport(); }
});

test("adapter refuses ambiguous redirect destinations without fetching them", async () => {
  try {
    for (const source of ["https://trybooking.com/ABC123", "https://trybooking.com/events/landing?eid=123"]) {
      for (const query of ["eid=123&eid=456", "eid=456&eid=123", "eid=123&%65id=", "eid=123&eid=bad"]) {
        const calls = [];
        setTransport(async (url) => {
          calls.push(url.href);
          return new Response(null, { status: 302, headers: { location: `https://www.trybooking.com/book/event?${query}` } });
        });
        const response = await POST(request(source));
        assert.equal(response.status, 422, `${source} ${query}`);
        assert.equal((await response.json()).error.code, "unsupported_url");
        assert.equal(calls.length, 1, `${source} ${query}`);
      }
    }
  } finally { setTransport(); }
});
