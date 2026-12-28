import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL) {
      for (const suffix of [".ts", "/index.ts", ""]) {
        const url = new URL(`${specifier}${suffix}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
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

const { guessDateRangeFromText: guess } = await import("../src/customer/studio/research/dates.ts");
const { parsePeatixUrl, peatixEvent } = await import("../src/customer/studio/research/peatix.ts");

test("explicit years on both endpoints work across years and in both English orders", () => {
  for (const [text, startISO, endISO] of [
    ["December 31, 2026 – January 2, 2027", "2026-12-31", "2027-01-02"],
    ["31st Dec. 2026 - 2nd Jan. 2027", "2026-12-31", "2027-01-02"],
    ["FEB. 28th, 2028 — March 1st, 2028", "2028-02-28", "2028-03-01"],
    ["28 February 2028 – 29 February 2028", "2028-02-28", "2028-02-29"],
  ]) assert.deepEqual(guess(text), { startISO, endISO }, text);
});

test("invalid, equal and reversed endpoints never produce a range", () => {
  for (const text of [
    "February 28, 2026 – February 29, 2026",
    "28 February 2026 – 30 February 2026",
    "January 2, 2027 – December 31, 2026",
    "2 January 2027 – 2 January 2027",
  ]) {
    assert.ok(guess(text)?.startISO, text);
    assert.equal(guess(text)?.endISO, undefined, text);
  }
  assert.equal(guess("February 30, 2026 – February 31, 2026"), undefined);
});

test("independent sentences remain single dates and existing formats work", () => {
  for (const [text, expected] of [
    ["Opening December 31, 2026. Closing January 2, 2027.", { startISO: "2026-12-31" }],
    ["Opening 31 December 2026. Closing 2 January 2027.", { startISO: "2026-12-31" }],
    ["July 13–19, 2026", { startISO: "2026-07-13", endISO: "2026-07-19" }],
    ["13–19 July 2026", { startISO: "2026-07-13", endISO: "2026-07-19" }],
    ["2026-12-31 – 2027-01-02", { startISO: "2026-12-31", endISO: "2027-01-02" }],
    ["2026-12-31", { startISO: "2026-12-31" }],
  ]) assert.deepEqual(guess(text), expected, text);
});

test("Peatix Open Graph fallback attributes both range facts to the event URL", () => {
  const canonical = "https://peatix.com/event/1234567";
  const link = parsePeatixUrl(`${canonical}/view`);
  assert.equal(link?.kind, "event");
  const html = `<meta property="og:title" content="New Year Festival"><meta property="og:description" content="December 31, 2026 – January 2, 2027">`;
  const result = peatixEvent(html, link);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-12-31");
  for (const [id, value] of [["date", "2026-12-31"], ["date_range", "2026-12-31 – 2027-01-02"]]) {
    const fact = result.event.facts.find((f) => f.id === id);
    assert.equal(fact?.value, value);
    assert.equal(fact?.source, "Peatix");
    assert.equal(fact?.sourceUrl, canonical);
  }
});
