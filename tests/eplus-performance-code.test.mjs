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

const { eplusEvent, parseEplusUrl } = await import("../src/customer/studio/research/eplus.ts");
const link = (suffix = "-P0030001") => parseEplusUrl(`https://eplus.jp/sf/detail/1234567890${suffix}`);
const node = (url, date, name = "Selected show") => ({
  "@type": "Event", name, startDate: `${date}T13:00:00`,
  location: { "@type": "Place", name: `${name} venue` },
  ...(url === undefined ? {} : { url }),
});
const html = (...nodes) => `<script type="application/ld+json">${JSON.stringify(nodes)}</script>`;
const path = (suffix) => `/sf/detail/1234567890-${suffix}`;

test("exact suffix takes precedence over grouped children and URL-less recommendations", () => {
  const result = eplusEvent(html(
    node(undefined, "2028-01-01", "Recommendation"),
    node(path("P0030001P021001"), "2028-01-02", "Child"),
    node(path("P0030001"), "2028-01-03"),
  ), link());
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.title, "Selected show");
  assert.equal(result.event.dateISO, "2028-01-03");
  assert.equal(result.event.venue, "Selected show venue");
  assert.equal(result.event.facts.find((f) => f.id === "date").alternatives, undefined);
});

test("grouped P021 children resolve relative URLs against the requested page", () => {
  const result = eplusEvent(html(
    node("1234567890-P0030001P021001", "2028-02-01"),
    node("/sf/detail/1234567890-P0030001P021002", "2028-02-02"),
    node(undefined, "2028-02-03", "Recommendation"),
  ), link());
  assert.equal(result?.kind, "ok");
  assert.deepEqual(result.event.facts.find((f) => f.id === "date").alternatives, ["2028-02-01", "2028-02-02"]);
});

test("bare eplus hostnames identify the advertised performance", () => {
  for (const host of ["eplus.jp", "www.eplus.jp"]) {
    const result = eplusEvent(html(node(`${host}${path("P0030001")}`, "2028-02-04")), link());
    assert.equal(result?.kind, "ok", host);
    assert.equal(result.event.dateISO, "2028-02-04");
  }
});

test("explicit conflicting event IDs cannot select a performance or use the URL-less fallback", () => {
  for (const url of [path("P0030001"), "?ref=event", undefined]) {
    for (const id of [path("P0030002"), "/sf/detail/9999999999-P0030001"]) {
      const result = eplusEvent(html({ ...node(url, "2028-02-05"), "@id": id }), link());
      assert.equal(result, undefined, `${url} ${id}`);
    }
  }
});

test("event IDs identify exact and grouped performances and prevent unrelated fallback", () => {
  for (const id of [path("P0030002"), "/sf/detail/9999999999-P0030001"]) {
    for (const nodes of [
      [{ ...node(undefined, "2028-06-01", "Wrong"), "@id": id }, node(undefined, "2028-06-02", "Recommendation")],
      [node(undefined, "2028-06-02", "Recommendation"), { ...node(undefined, "2028-06-01", "Wrong"), "@id": id }],
    ]) assert.equal(eplusEvent(html(...nodes), link()), undefined, id);
  }
  const exact = eplusEvent(html(
    { ...node(undefined, "2028-06-03", "Child"), "@id": path("P0030001P021001") },
    { ...node(undefined, "2028-06-04", "Exact"), "@id": path("P0030001") },
    node(undefined, "2028-06-05", "Recommendation"),
  ), link());
  assert.equal(exact?.event.title, "Exact");
  const grouped = eplusEvent(html(
    { ...node(undefined, "2028-06-03"), "@id": path("P0030001P021001") },
    { ...node(undefined, "2028-06-04"), "@id": path("P0030001P021002") },
    node(undefined, "2028-06-05", "Recommendation"),
  ), link());
  assert.deepEqual(grouped?.event.facts.find((f) => f.id === "date").alternatives, ["2028-06-03", "2028-06-04"]);
});

test("fragment-only URLs do not inherit the requested performance", () => {
  const result = eplusEvent(html(
    node("#related", "2028-02-05", "Recommendation"),
    node(path("P0030001P021001"), "2028-02-06"),
  ), link());
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.dateISO, "2028-02-06");
});

test("conflicting advertised performance or show identifiers do not supply another venue or date", () => {
  for (const url of [path("P0030002"), "/sf/detail/9999999999-P0030001", path("P00300010"), path("P0030001P022001")]) {
    const result = eplusEvent(html(node(url, "2028-03-01", "Wrong show"), node(undefined, "2028-03-02", "Recommendation")), link());
    assert.ok(!result || result.kind === "not_event", url);
  }
});

test("without a suffix the adapter retains matching show performances", () => {
  const result = eplusEvent(html(node(path("P0030001"), "2028-04-01"), node(path("P0030002"), "2028-04-02")), link(""));
  assert.equal(result?.kind, "ok");
  assert.deepEqual(result.event.facts.find((f) => f.id === "date").alternatives, ["2028-04-01", "2028-04-02"]);
});

test("when no event URL is advertised the existing URL-less fallback remains available", () => {
  const result = eplusEvent(html(node(undefined, "2028-05-01")), link());
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.dateISO, "2028-05-01");
});
