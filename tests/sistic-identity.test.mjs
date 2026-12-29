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

const { parseSisticUrl, sisticEvent } = await import("../src/customer/studio/research/sistic.ts");
const link = parseSisticUrl("https://sistic.com.sg/events/show123");
const page = (identity, date = "2027-02-03") => `<meta property="og:title" content="Other Show"><script type="application/ld+json">${JSON.stringify({
  "@type": "MusicEvent", name: "Other Show", startDate: date,
  location: { name: "Other Venue" }, ...identity,
})}</script>`;

test("refuses contradictory SISTIC event and page identities without leaking preview details", () => {
  for (const identity of [
    { url: "/events/other456" },
    { "@id": "https://sistic.com.sg/events/other456#event" },
    { url: "/events" },
    { mainEntityOfPage: "/events/other456" },
    { mainEntityOfPage: { "@id": "/events/other456#page" } },
    { url: "/events/show123", "@id": "/events/other456" },
    { url: "/events/show123", mainEntityOfPage: { url: "/events/other456" } },
  ]) {
    for (const date of ["2027-02-03", "invalid"]) {
      const result = sisticEvent(page(identity, date), link);
      assert.equal(result?.kind, "not_event", JSON.stringify(identity));
      assert.doesNotMatch(JSON.stringify(result), /Other Show|Other Venue|2027-02-03/);
    }
  }
});

test("accepts matching aliases, relative references, fragments and events without identity", () => {
  for (const identity of [
    {},
    { url: "https://sistic.com.sg/events/SHOW123?ref=x#event" },
    { url: "show123", "@id": "#event", mainEntityOfPage: { "@id": "/events/show123#page" } },
    { url: "https://example.org/event" },
  ]) {
    const result = sisticEvent(page(identity), link);
    assert.equal(result?.kind, "ok", JSON.stringify(identity));
    assert.equal(result.event.title, "Other Show");
    assert.equal(result.event.dateISO, "2027-02-03");
    assert.equal(result.event.venue, "Other Venue");
  }
});

test("dateless matching events retain their preview fallback", () => {
  const result = sisticEvent(page({ url: "/events/show123" }, "invalid"), link);
  assert.equal(result?.kind, "access_restricted");
  assert.equal(result.suggestedTitle, "Other Show");
});
