import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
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

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-batch-"));
process.env.TICKETSTUB_DB = join(scratch, "batch.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");

const make = await import("../src/customer/start/make.ts");
const parse = await import("../src/customer/start/intake-url-parse.ts");
const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { validateEvent } = await import("../src/customer/analytics/validate.ts");
const intake = await import("../src/server/intake-url.ts");
const research = await import("../src/app/api/research/route.ts");
const { memoryCollector, setOpsSink } = await import("../src/server/observability/sink.ts");

const originalEnv = { ...process.env };
afterEach(() => {
  process.env = { ...originalEnv };
  intake.setTransport();
  setOpsSink(undefined);
});

const postResearch = (body, headers = {}) =>
  research.POST(
    new Request("http://localhost/api/research", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );

test("multi-line detection keeps single links single and routes >=2 non-empty lines to batch", () => {
  assert.equal(make.isMultiLinePaste("https://example.com/event/1"), false);
  assert.equal(make.isMultiLinePaste("  https://example.com/event/1 \r\n\n"), false);
  assert.equal(make.isMultiLinePaste("https://example.com/1\nhttps://example.com/2"), true);
  assert.equal(make.isMultiLinePaste("https://example.com/1\r\n\r\nhttps://example.com/1"), true);
  assert.equal(make.looksLikeLink("https://example.com/1\nhttps://example.com/2"), false);
  // Single-line comma-containing URL is preserved as one line, never split on commas.
  const lines = make.splitPasteLines("https://example.com/events?ids=1,2\r\n  \r\nnot a link\r\n");
  assert.deepEqual(lines, [
    { lineNumber: 1, text: "https://example.com/events?ids=1,2" },
    { lineNumber: 3, text: "not a link" },
  ]);
});

test("parseBatchPaste normalizes, deduplicates, flags existing stubs, and reports all synthetic invalid reasons", () => {
  const existing = newStub(
    {
      type: "concert",
      title: "Existing Gig",
      dateISO: "2026-10-12",
      sourceUrl: "https://EXAMPLE.com/existing/",
      facts: [],
    },
    "stub-existing",
  );
  const paste = [
    "  ticketmaster.com/event/123  ",
    "",
    "https://TICKETMASTER.COM/event/123/#tickets",
    "https://ticketmaster.com:443/event/123/",
    "https://example.com/existing#section",
    "ftp://bad.example.com/1",
    "javascript:alert(1)",
    "https://user:pw@example.com/secret",
    "https://example.com:8080/event",
    "http://localhost/admin",
    "http://10.0.0.1/private",
    `https://example.com/${"a".repeat(2048)}`,
    "text that is not a link",
  ].join("\r\n");

  const parsed = make.parseBatchPaste(paste, (key) => make.existingStubForUrl(key, [existing]));
  assert.equal(parsed.lineCount, 12);
  assert.equal(parsed.duplicateCount, 2);
  assert.equal(parsed.validCount, 2);
  assert.equal(parsed.existingCount, 1);
  assert.equal(parsed.invalidCount, 8);
  assert.equal(parsed.overLimit, false);

  const tmRow = parsed.rows[0];
  assert.equal(tmRow.status, "valid");
  assert.equal(tmRow.lineNumber, 1);
  assert.equal(tmRow.normalizedUrl, "https://ticketmaster.com/event/123");
  assert.equal(tmRow.existingOnWall, false);

  const existingRow = parsed.rows[1];
  assert.equal(existingRow.status, "valid");
  assert.equal(existingRow.lineNumber, 5);
  assert.equal(existingRow.existingOnWall, true);
  assert.equal(existingRow.stubId, "stub-existing");
  assert.equal(existingRow.stubTitle, "Existing Gig");

  const invalidRows = parsed.rows.filter((r) => r.status === "invalid");
  assert.deepEqual(
    invalidRows.map((r) => [r.lineNumber, r.rejection]),
    [
      [6, "unsupported_scheme"],
      [7, "unsupported_scheme"],
      [8, "url_credentials"],
      [9, "unsupported_port"],
      [10, "blocked_destination"],
      [11, "blocked_destination"],
      [12, "url_too_long"],
      [13, "url_malformed"],
    ],
  );
  for (const r of invalidRows) {
    assert.equal(r.errorMessage, parse.URL_REFUSAL_REASONS[r.rejection]);
    assert.ok(r.originalText.length > 0);
  }
});

test("inline edit and remove keep valid rows intact and collapse newly matching duplicates on commit", () => {
  const paste = "https://example.com/a\nftp://bad.example.com/b\nhttps://example.com/c";
  const initial = make.parseBatchPaste(paste, () => undefined);
  assert.equal(initial.validCount, 2);
  assert.equal(initial.invalidCount, 1);

  const badId = initial.rows[1].id;
  // Fixing line 2 to a fresh valid link keeps lines 1 and 3 in place.
  const fixed = make.updateBatchRowText(initial, badId, "example.com/b", {
    commitDuplicates: true,
    findExisting: () => undefined,
  });
  assert.equal(fixed.validCount, 3);
  assert.equal(fixed.invalidCount, 0);
  assert.deepEqual(
    fixed.rows.map((r) => r.normalizedUrl),
    ["https://example.com/a", "https://example.com/b", "https://example.com/c"],
  );

  // Editing line 2 to match line 1 flags duplicate live, then collapses on commit.
  const dupDraft = make.updateBatchRowText(initial, badId, "https://EXAMPLE.com/a/#frag", {
    commitDuplicates: false,
    findExisting: () => undefined,
  });
  assert.equal(dupDraft.rows[1].duplicateOfLine, 1);
  const dupCommitted = make.updateBatchRowText(dupDraft, badId, "https://EXAMPLE.com/a/#frag", {
    commitDuplicates: true,
    findExisting: () => undefined,
  });
  assert.equal(dupCommitted.rows.length, 2);
  assert.equal(dupCommitted.duplicateCount, 1);

  const afterRemove = make.removeBatchRow(fixed, fixed.rows[1].id);
  assert.equal(afterRemove.rows.length, 2);
  assert.deepEqual(
    afterRemove.rows.map((r) => r.normalizedUrl),
    ["https://example.com/a", "https://example.com/c"],
  );
});

test("pastes above BATCH_LINK_LIMIT are never silently truncated and allow trimming", () => {
  const over = Array.from({ length: make.BATCH_LINK_LIMIT + 2 }, (_, i) => `https://example.com/event-${i + 1}`).join("\n");
  const parsed = make.parseBatchPaste(over, () => undefined);
  assert.equal(parsed.rows.length, make.BATCH_LINK_LIMIT + 2);
  assert.equal(parsed.overLimit, true);

  let trimmed = make.removeBatchRow(parsed, parsed.rows[0].id);
  assert.equal(trimmed.overLimit, true);
  trimmed = make.removeBatchRow(trimmed, trimmed.rows[0].id);
  assert.equal(trimmed.rows.length, make.BATCH_LINK_LIMIT);
  assert.equal(trimmed.overLimit, false);
});

test("POST /api/research keeps urls refused, supports sequential single-link dispatch, partial failure, retry, and rate limits", async () => {
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  const sink = memoryCollector();
  setOpsSink(sink);

  // 1. urls field remains refused without fetching.
  const fetched = [];
  intake.setTransport(async (url) => {
    fetched.push(url.href);
    if (url.pathname === "/fail-once") return new Response("busy", { status: 503 });
    return new Response(`<script type="application/ld+json">{"@type":"MusicEvent","name":"Show ${url.pathname}"}</script>`);
  });

  const batchFieldRes = await postResearch({ urls: ["https://example.com/a", "https://example.com/b"] });
  assert.equal(batchFieldRes.status, 422);
  assert.equal((await batchFieldRes.json()).error.code, "unsupported_input");
  assert.deepEqual(fetched, []);

  // 2. Rejected links never fetch and never echo into responses or ops logs.
  const badRes = await postResearch({ url: "http://10.0.0.99/internal-secret" });
  assert.equal(badRes.status, 422);
  assert.equal((await badRes.json()).error.code, "unsupported_url");
  assert.deepEqual(fetched, []);
  assert.ok(!JSON.stringify(sink.events).includes("internal-secret"));

  // 3. Sequential single-link dispatch: 1st succeeds, 2nd fails (503 twice), 3rd still succeeds; retry of 2nd recovers.
  const res1 = await postResearch({ url: "https://example.com/first" });
  assert.equal(res1.status, 200);
  assert.equal((await res1.json()).title, "Show /first");

  const res2 = await postResearch({ url: "https://example.com/fail-once" });
  assert.equal(res2.status, 422);
  assert.equal((await res2.json()).error.code, "unreadable_link");

  const res3 = await postResearch({ url: "https://example.com/third" });
  assert.equal(res3.status, 200);
  assert.equal((await res3.json()).title, "Show /third");

  // Retry only the failed link.
  intake.setTransport(async (url) => {
    fetched.push(url.href);
    return new Response(`<script type="application/ld+json">{"@type":"MusicEvent","name":"Recovered ${url.pathname}"}</script>`);
  });
  const retryRes = await postResearch({ url: "https://example.com/fail-once" });
  assert.equal(retryRes.status, 200);
  assert.equal((await retryRes.json()).title, "Recovered /fail-once");

  // 4. Server-side per-IP research budget is enforced even if UI batch limit is bypassed.
  const ip = { "x-real-ip": "203.0.113.141" };
  let limitedRes;
  for (let i = 0; i < 125; i++) {
    limitedRes = await postResearch({ url: "neathack" }, ip);
    if (limitedRes.status === 429) break;
  }
  assert.equal(limitedRes.status, 429);
  assert.equal((await limitedRes.json()).error.code, "rate_limited");
  assert.ok(limitedRes.headers.get("retry-after"));

  const otherIpRes = await postResearch({ url: "neathack" }, { "x-real-ip": "203.0.113.142" });
  assert.equal(otherIpRes.status, 200);
});

test("bulk paste analytics events accept counts only and reject smuggled URLs or free text", () => {
  assert.equal(
    validateEvent("intake_batch_paste", {
      entry: "make",
      via: "field",
      line_count: 5,
      valid_count: 3,
      invalid_count: 1,
      duplicate_count: 1,
      existing_count: 1,
      over_limit: false,
    }).ok,
    true,
  );
  assert.equal(
    validateEvent("intake_batch_complete", {
      entry: "make",
      total_count: 3,
      created_count: 2,
      reopened_count: 1,
      failed_count: 0,
      is_retry: false,
    }).ok,
    true,
  );
  assert.equal(
    validateEvent("intake_batch_paste", {
      entry: "make",
      via: "field",
      line_count: 2,
      url: "https://example.com/secret",
    }).ok,
    false,
  );
});

test("normalizeIntakeUrlKey deduplicates See Tickets migrations (#178), Billetto IDs across domains (#196), and Ticketmaster family tracking params (#143/#157/#158)", () => {
  const pasted = make.parseBatchPaste(
    [
      // #178 See Tickets -> EVENTIM / canonical language prefix
      "https://www.seetickets.us/event/summer-show/998877?utm_source=ig",
      "https://www.eventim.us/event/summer-show/998877/",
      "https://www.seetickets.fr/event/nuit-blanche/paris-hall/112233",
      "https://www.seetickets.com/fr/event/nuit-blanche/paris-hall/112233/",
      // #196 Billetto cross-domain ID dedupe
      "https://billetto.co.uk/e/farm-halloween-tickets-1977196?fbclid=1",
      "https://www.billetto.dk/e/farm-halloween-tickets-1977196",
      "https://billetto.com/e/other-slug-1977196/",
      // #157 Universe apex -> www + tracking param stripping
      "https://universe.com/events/dinner-cruise-with-live-music-tickets-SNKB2?utm_source=ig",
      "https://WWW.UNIVERSE.COM/events/dinner-cruise-with-live-music-tickets-SNKB2/?fbclid=1",
      // #158 FrontGate tracking + tm_id stripping + on.fgtix.com tracking stripping
      "https://ABGT700.frontgatetickets.com/?utm_source=ig&tm_id=vvG1ZZ",
      "https://abgt700.frontgatetickets.com/",
      "https://on.fgtix.com/r/abgt?utm_source=ig",
      "https://on.fgtix.com/r/abgt",
      // #143 Ticketmaster & TicketWeb tracking param stripping
      "https://www.ticketmaster.com/event/123?utm_medium=social",
      "https://www.ticketmaster.com/event/123/",
      "https://www.ticketweb.com/event/midnight-echo/123456?utm_source=tw",
      "https://www.ticketweb.com/event/midnight-echo/123456/",
    ].join("\n"),
    () => undefined,
  );

  assert.equal(pasted.validCount, 8);
  assert.equal(pasted.duplicateCount, 9);
  assert.equal(pasted.invalidCount, 0);
  assert.deepEqual(
    pasted.rows.map((r) => r.dedupeKey),
    [
      "https://www.eventim.us/event/summer-show/998877",
      "https://www.seetickets.com/fr/event/nuit-blanche/paris-hall/112233",
      "billetto:event:1977196",
      "https://www.universe.com/events/dinner-cruise-with-live-music-tickets-SNKB2",
      "https://abgt700.frontgatetickets.com",
      "https://on.fgtix.com/r/abgt",
      "https://www.ticketmaster.com/event/123",
      "https://www.ticketweb.com/event/midnight-echo/123456",
    ],
  );
});
