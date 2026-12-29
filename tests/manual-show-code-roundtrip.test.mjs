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
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-roundtrip-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TICKETMASTER_API_KEY;
const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { readManualFallback } = await import("../src/customer/studio/research/access.ts");
const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { upsertStub, loadWall } = await import("../src/customer/studio/store.ts");
const { parseBatchPaste, existingStubForUrl } = await import("../src/customer/start/make.ts");

const providers = [
  { id: "ticketek", path: "https://premier.ticketek.com.au/shows/show.aspx", param: "sh", codes: ["SHOW123", "SHOW456"] },
  { id: "etix", path: "https://www.etix.com/ticket/online/performanceSearch.jsp", param: "performance_id", codes: ["123456", "789012"] },
];

for (const provider of providers) {
  test(`${provider.id} query identities survive manual entry and reopen from batch`, async () => {
    const previousFetch = globalThis.fetch;
    const previousStorage = globalThis.localStorage;
    const values = new Map();
    globalThis.localStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: (key) => values.delete(key),
    };
    let transportCalls = 0;
    let fetchCalls = 0;
    setTransport(async () => { transportCalls++; throw new Error("Unexpected event transport"); });
    globalThis.fetch = async () => { fetchCalls++; throw new Error("Unexpected external fetch"); };
    const post = (body) => POST(new Request("http://localhost/api/research", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    try {
      const clean = provider.codes.map((code) => `${provider.path}?${provider.param}=${code}`);
      const variants = clean.map((url) => [
        `${url}&utm_source=campaign&unrelated=discardme#first`,
        `${url}&ref=another&unrelated=discardme#second`,
      ]);
      for (let i = 0; i < clean.length; i++) {
        const response = await post({ url: variants[i][0] });
        assert.equal(response.status, 422);
        const body = await response.json();
        assert.equal(body.error.code, "access_restricted");
        const fallback = readManualFallback(body.fallback);
        assert.equal(fallback?.provider, provider.id);
        assert.equal(fallback.url, clean[i]);
        const manual = { title: `Customer show ${i}`, dateISO: "2026-10-12", venue: "The Hall" };
        const saved = await post({ url: fallback.url, manual });
        assert.equal(saved.status, 200);
        const event = await saved.json();
        assert.equal(event.sourceUrl, clean[i]);
        assert.equal(event.title, manual.title);
        assert.deepEqual(event.facts.filter((fact) => fact.id !== "weather").map((fact) => [fact.id, fact.value, fact.provenance, fact.source]), [
          ["date", manual.dateISO, "customer", "Entered by you"],
          ["venue", manual.venue, "customer", "Entered by you"],
        ]);
        assert.equal(event.facts.find((fact) => fact.id === "weather").provenance, "pending");
        assert.ok(!JSON.stringify(event).includes("discardme"));
        assert.equal(upsertStub(newStub(event, `stub-${i}`)), true);
      }
      const wall = loadWall();
      assert.equal(wall.length, 2);
      for (let i = 0; i < clean.length; i++) {
        assert.equal(wall.find((stub) => stub.id === `stub-${i}`).event.sourceUrl, clean[i]);
        for (const url of [clean[i], ...variants[i]]) {
          assert.equal(existingStubForUrl(url, wall)?.id, `stub-${i}`);
          assert.equal(existingStubForUrl(url, [wall.find((stub) => stub.id !== `stub-${i}`)]), undefined);
        }
      }
      const batch = parseBatchPaste([variants[0][0], variants[1][0], variants[0][1], variants[1][1], ...clean].join("\n"),
        (key) => existingStubForUrl(key, wall));
      assert.equal(batch.lineCount, 6);
      assert.equal(batch.duplicateCount, 4);
      assert.equal(batch.validCount, 2);
      assert.equal(batch.existingCount, 2);
      assert.deepEqual(batch.rows.map((row) => row.stubId), ["stub-0", "stub-1"]);
      assert.deepEqual(batch.rows.map((row) => row.dedupeKey), clean);
      assert.equal(transportCalls, 0);
      assert.equal(fetchCalls, 0);
    } finally {
      setTransport();
      globalThis.fetch = previousFetch;
      if (previousStorage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = previousStorage;
    }
  });
}
