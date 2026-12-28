import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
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

const { parseBatchPaste, updateBatchRowText, existingStubForUrl } = await import("../src/customer/start/make.ts");
const { normalizeIntakeUrlKey } = await import("../src/customer/start/intake-url-parse.ts");
const key = (url) => normalizeIntakeUrlKey(new URL(url));
const noExisting = () => undefined;

test("batch paste collapses supported aliases while preserving submitted research URLs", () => {
  const urls = [
    "https://lu.ma/e/evt-Abcd?utm_source=mail#signup",
    "https://www.luma.com/event/evt-Abcd?ref=share",
    "https://luma.com/embed/event/evt-Abcd",
    "https://lu.ma/embed/event/evt-Abcd/simple?utm_campaign=one",
    "https://ticketpass.org/e/Summer-Show?utm_source=mail",
    "https://www.ticketpass.org/event/summer-show?ref=share",
    "https://ticketpass.org/events/summer-show/",
    "https://luma.com/e/evt-Other",
    "https://ticketpass.org/event/other-show",
    "https://luma.com/summer-show?utm_source=mail",
    "https://luma.com.evil.example/e/evt-Abcd",
    "https://ticketpass.org.evil.example/e/summer-show",
  ];
  const result = parseBatchPaste(urls.join("\n"), noExisting);
  assert.equal(result.duplicateCount, 5);
  assert.equal(result.validCount, 7);
  assert.deepEqual(result.rows.map((row) => row.lineNumber), [1, 5, 8, 9, 10, 11, 12]);
  assert.equal(result.rows[0].originalText, urls[0]);
  assert.equal(result.rows[0].normalizedUrl, urls[0]);
  assert.equal(result.rows[1].normalizedUrl, urls[4]);
  assert.equal(key("https://lu.ma/s5blr882?utm_medium=social"), "https://luma.com/s5blr882");
  assert.notEqual(key("https://luma.com/e/evt-Abcd"), key("https://luma.com/e/evt-abcd"));
  assert.notEqual(key("https://luma.com/e/evt-Abcd"), key("https://ticketpass.org/e/evt-Abcd"));
  assert.notEqual(key(urls[10]), key(urls[0]));
  assert.notEqual(key(urls[11]), key(urls[4]));
});

test("inline edits flag and collapse aliases, retaining the submitted URL for research", () => {
  for (const [first, other, alias] of [
    ["https://lu.ma/e/evt-Abcd?utm_source=one", "https://luma.com/e/evt-Other", "https://luma.com/embed/event/evt-Abcd/simple?ref=two"],
    ["https://ticketpass.org/e/show?utm_source=one", "https://ticketpass.org/e/other", "https://www.ticketpass.org/events/SHOW?ref=two"],
  ]) {
    const initial = parseBatchPaste([first, other].join("\n"), noExisting);
    const rowId = initial.rows[1].id;
    const draft = updateBatchRowText(initial, rowId, alias, { findExisting: noExisting });
    assert.equal(draft.rows[1].duplicateOfLine, 1);
    assert.equal(draft.rows[1].normalizedUrl, alias);
    const committed = updateBatchRowText(draft, rowId, alias, { commitDuplicates: true, findExisting: noExisting });
    assert.equal(committed.duplicateCount, 1);
    assert.equal(committed.rows.length, 1);
    assert.equal(committed.rows[0].normalizedUrl, first);
  }
});

test("existing wall lookup matches URL and key aliases but not distinct events or lookalikes", () => {
  const wall = [
    { id: "luma", event: { title: "Luma", sourceUrl: "https://lu.ma/embed/event/evt-Abcd/simple?utm_source=wall" } },
    { id: "ticketpass", event: { title: "Ticketpass", sourceUrl: "https://ticketpass.org/events/Show?ref=wall" } },
  ];
  for (const [alias, id] of [
    ["https://luma.com/event/evt-Abcd?utm_source=new", "luma"],
    ["https://www.ticketpass.org/e/show?utm_source=new", "ticketpass"],
  ]) {
    assert.equal(existingStubForUrl(alias, wall)?.id, id);
    assert.equal(existingStubForUrl(key(alias), wall)?.id, id);
    const result = parseBatchPaste(alias, (value) => existingStubForUrl(value, wall));
    assert.equal(result.rows[0].stubId, id);
    assert.equal(result.rows[0].normalizedUrl, alias);
  }
  for (const url of ["https://luma.com/e/evt-Other", "https://ticketpass.org/event/other", "https://luma.com.evil.example/e/evt-Abcd", "https://ticketpass.org.evil.example/e/show"]) {
    assert.equal(existingStubForUrl(url, wall), undefined);
  }
});
