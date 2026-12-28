import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },

});

const { parsePartifulUrl, partifulEvent, PARTIFUL_NOT_EVENT_MESSAGE } = await import("../src/customer/studio/research/partiful.ts");
const link = parsePartifulUrl("https://www.partiful.com/e/invite123?tracking=1");
const event = (refs = {}) => ({ "@type": "Event", name: "Synthetic Host Party", startDate: "2026-11-15T03:00:00Z", ...refs });
const html = (nodes) => `<script type="application/ld+json">${JSON.stringify(nodes)}</script>`;

test("accepts absent, fragment and matching references after canonicalization", () => {
  for (const refs of [
    {},
    { "@id": "#event" },
    { url: "/e/invite123?utm=test", "@id": "https://www.partiful.com/e/invite123/#event" },
    { url: "https://example.com/event", "@id": "#event" },
  ]) {
    const result = partifulEvent(html(event(refs)), link);
    assert.equal(result?.kind, "ok", JSON.stringify(refs));
  }
});

test("refuses a different Partiful invite in either identity field", () => {
  for (const refs of [
    { url: "/e/other456?utm=test" },
    { "@id": "https://www.partiful.com/e/other456#event" },
    { url: "/e/invite123", "@id": "/e/other456" },
    { url: "/e/other456", "@id": "/e/invite123" },
    { url: "#event", "@id": "/e/other456" },
  ]) {
    const result = partifulEvent(html(event(refs)), link);
    assert.deepEqual(result, { kind: "not_event", message: PARTIFUL_NOT_EVENT_MESSAGE }, JSON.stringify(refs));
    assert.doesNotMatch(JSON.stringify(result), /Synthetic Host Party/);
  }
});

test("checks the selected event regardless of JSON-LD order", () => {
  const unrelated = event({ url: "/e/other456", name: "Other Event" });
  const conflicting = event({ url: "/e/invite123", "@id": "/e/other456" });
  for (const nodes of [[unrelated, conflicting], [conflicting, unrelated]]) {
    assert.deepEqual(partifulEvent(html(nodes), link), { kind: "not_event", message: PARTIFUL_NOT_EVENT_MESSAGE });
  }
  const matching = event({ url: "/e/invite123" });
  for (const nodes of [[unrelated, matching], [matching, unrelated]]) {
    assert.equal(partifulEvent(html(nodes), link)?.kind, "ok");
  }
});
