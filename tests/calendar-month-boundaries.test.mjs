import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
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

const { guessDateRangeFromText: guess } = await import("../src/customer/studio/research/dates.ts");
const { extractTailOpenGraphEvent } = await import("../src/customer/studio/research/adapters/tail.ts");

test("unrelated words and partial month names do not become dates", () => {
  for (const text of [
    "Marching 12, 2026", "12 Marching 2026", "Juneau 12–14, 2026", "12–14 Juneau 2026",
    "Marching 28 – Augusting 2, 2026", "28 Marching – 2 Augusting 2026",
    "Septem 12, 2026", "12 Febru 2026", "Marvellous 12, 2026",
  ]) assert.equal(guess(text), undefined, text);
});

test("full names and standard abbreviations work in both orders", () => {
  const months = [
    ["January", "Jan"], ["February", "Feb"], ["March", "Mar"], ["April", "Apr"],
    ["May"], ["June", "Jun"], ["July", "Jul"], ["August", "Aug"],
    ["September", "Sep", "Sept"], ["October", "Oct"], ["November", "Nov"], ["December", "Dec"],
  ];
  for (const [index, names] of months.entries()) for (const name of names) {
    const expected = { startISO: `2026-${String(index + 1).padStart(2, "0")}-12` };
    for (const token of [name, `${name.toUpperCase()}.`]) {
      assert.deepEqual(guess(`${token} 12th, 2026`), expected, token);
      assert.deepEqual(guess(`12th ${token} 2026`), expected, token);
    }
  }
});

test("same-month and cross-month ranges keep their dates", () => {
  for (const [text, startISO, endISO] of [
    ["jUl. 13th–19th, 2026", "2026-07-13", "2026-07-19"],
    ["13th–19th JULY 2026", "2026-07-13", "2026-07-19"],
    ["Sept. 28 – Oct. 2, 2026", "2026-09-28", "2026-10-02"],
    ["28 Sept. – 2 October 2026", "2026-09-28", "2026-10-02"],
    ["Feb 28–29, 2028", "2028-02-28", "2028-02-29"],
    ["15. - 18.10.2026", "2026-10-15", "2026-10-18"],
    ["29.02.2028", "2028-02-29", undefined],
  ]) assert.deepEqual(guess(text), endISO ? { startISO, endISO } : { startISO }, text);
  assert.equal(guess("February 29, 2026"), undefined);
  assert.deepEqual(guess("Marching 28 – August 2, 2026"), { startISO: "2026-08-02" });
  assert.deepEqual(guess("28 Marching – 2 Aug 2026"), { startISO: "2026-08-02" });
  assert.equal(guess("July 28 – Augusting 2, 2026"), undefined);
  assert.equal(guess("28 Jul – 2 Augusting 2026"), undefined);
});

test("offline Open Graph extraction ignores misleading text and finds a later real date", () => {
  const opts = { sourceName: "Fixture", canonicalUrl: "https://example.com/event" };
  const html = (description) => `<meta property="og:title" content="Marching 12, 2026"><meta property="og:description" content="${description}">`;
  assert.equal(extractTailOpenGraphEvent(html("Juneau 15, 2026"), opts), undefined);
  const result = extractTailOpenGraphEvent(html("Doors open Sept. 18, 2026"), opts);
  assert.equal(result?.event.dateISO, "2026-09-18");
  assert.equal(result?.dateConfidence, 0.75);
});
