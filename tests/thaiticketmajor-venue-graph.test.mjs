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

const { parseThaiTicketMajorUrl, thaiticketmajorEvent } = await import("../src/customer/studio/research/thaiticketmajor.ts");
const link = parseThaiTicketMajorUrl("https://www.thaiticketmajor.com/concert/test.html");
const extract = (location, nodes = []) => {
  const graph = [
    { "@type": "Place", "@id": "#unrelated", name: "สถานที่อื่น", address: { addressLocality: "เชียงใหม่" } },
    { "@type": "MusicEvent", name: "การแสดง", startDate: "2026-11-07T19:00:00+07:00", location },
    ...nodes,
  ];
  const result = thaiticketmajorEvent(`<script type="application/ld+json">${JSON.stringify({ "@graph": graph })}</script>`, link);
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.dateISO, "2026-11-07");
  assert.equal(result.event.facts.find((f) => f.id === "date").value, "2026-11-07");
  for (const fact of result.event.facts) assert.equal(fact.sourceUrl, link.url);
  return result.event;
};
const place = { "@type": "Place", "@id": "#venue", name: "ราชมังคลากีฬาสถาน", address: { addressLocality: "กรุงเทพมหานคร", addressCountry: "ไทย" } };

test("selected reference supplies Thai venue and address, never the unrelated first place", () => {
  const event = extract({ "@id": "#venue" }, [place]);
  assert.equal(event.venue, "ราชมังคลากีฬาสถาน");
  assert.equal(event.city, "กรุงเทพมหานคร");
  assert.equal(event.facts.find((f) => f.id === "venue").value, event.venue);
  assert.equal(event.facts.find((f) => f.id === "city").value, event.city);
  assert.equal(event.facts.find((f) => f.id === "country").value, "ไทย");
});

test("inline evidence wins while missing address fields come from the reference", () => {
  const event = extract({ "@id": "#venue", name: "ฮอลล์ไทย", address: { addressLocality: "นนทบุรี" } }, [place]);
  assert.equal(event.venue, "ฮอลล์ไทย");
  assert.equal(event.city, "นนทบุรี");
  assert.equal(event.facts.find((f) => f.id === "venue").value, event.venue);
  assert.equal(event.facts.find((f) => f.id === "country").value, "ไทย");
});

test("missing, absent, and circular references do not select another place", () => {
  for (const [location, nodes] of [
    [{ "@id": "#missing" }, []],
    [{}, [place]],
    [{ "@id": "#loop" }, [{ "@id": "#loop" }]],
  ]) {
    const event = extract(location, nodes);
    assert.equal(event.venue, undefined);
    assert.equal(event.city, undefined);
    assert.equal(event.facts.some((f) => ["venue", "city", "country"].includes(f.id)), false);
  }
});
