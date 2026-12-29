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

const { fatsomaEvent, parseFatsomaUrl } = await import("../src/customer/studio/research/fatsoma.ts");
const link = parseFatsomaUrl("https://www.fatsoma.com/e/7724m810/original-slug");
const html = (fields) => `<script type="application/ld+json">${JSON.stringify({
  "@type": "Event", name: "Example Show", startDate: "2026-10-29", ...fields,
})}</script>`;

test("refuses every recognizable conflicting event identity", () => {
  for (const fields of [
    { url: "https://www.fatsoma.com/e/b2he728o/other" },
    { "@id": "https://fatsoma.com/e/b2he728o#event" },
    { url: "https://fatsoma.com/e/7724m810/new-slug", "@id": "/e/b2he728o#event" },
    { url: "/e/b2he728o", "@id": "https://www.fatsoma.com/e/7724m810#event" },
  ]) {
    assert.equal(fatsomaEvent(html(fields), link)?.kind, "not_event", JSON.stringify(fields));
  }
});

test("refuses conflicting URL nodes and mixed URL arrays", () => {
  for (const url of [
    { "@id": "/e/b2he728o" },
    ["/e/7724m810", "/e/b2he728o"],
    ["/e/7724m810", { "@id": "/e/b2he728o" }],
  ]) {
    assert.equal(fatsomaEvent(html({ url }), link)?.kind, "not_event", JSON.stringify(url));
  }
});

for (const url of [
    { "@set": [{ "@id": "/e/7724m810" }, { "@id": "/e/b2he728o" }] },
    { "@value": "https://www.fatsoma.com/e/b2he728o", "@type": "http://www.w3.org/2001/XMLSchema#anyURI" },
    [{ "@set": [{ "@set": ["/e/7724m810", { "@value": "/e/b2he728o" }] }] }],
]) {
  test(`refuses conflicting URL set or value: ${JSON.stringify(url)}`, () => {
    assert.equal(fatsomaEvent(html({ url }), link)?.kind, "not_event", JSON.stringify(url));
  });
}

test("accepts matching URL sets and value objects", () => {
  for (const url of [
    { "@set": [{ "@id": "/e/7724m810" }, { "@id": "/e/7724M810#event" }] },
    { "@value": "https://www.fatsoma.com/e/7724m810", "@type": "http://www.w3.org/2001/XMLSchema#anyURI" },
    { "@set": [{ "@set": [{ "@value": "/e/7724m810" }, "https://example.com/e/b2he728o"] }] },
  ]) {
    assert.equal(fatsomaEvent(html({ url }), link)?.kind, "ok", JSON.stringify(url));
  }
});

test("accepts same code across relative links, aliases, slugs and fragments", () => {
  for (const fields of [
    { url: "/e/7724m810/changed-slug#details", "@id": "https://fatsoma.com/e/7724M810#event" },
    { url: "../7724m810/changed" },
    { url: ["/e/7724m810", { "@id": "/e/7724m810#event" }] },
    {},
    { url: "https://example.com/e/b2he728o", "@id": "urn:example:other" },
    { url: "https://fatsoma.com/discover", "@id": "not a url" },
  ]) {
    const result = fatsomaEvent(html(fields), link);
    assert.equal(result?.kind, "ok", JSON.stringify(fields));
    assert.equal(result.event.title, "Example Show");
  }
});

test("retains the UK and US fixture dates and venues", () => {
  for (const [file, url, date, venue] of [
    ["manchester-halloween.capture.html", "https://www.fatsoma.com/e/7724m810/project-halloween", "2026-10-29", "Mayfield Depot Home Of The Warehouse Project"],
    ["nj-candlelight-utc-crossing.synthetic.html", "https://www.fatsoma.com/e/b2he728o/concert", "2026-11-20", "United Methodist Church of Summit"],
  ]) {
    const capture = readFileSync(new URL(`../fixtures/research/fatsoma/${file}`, import.meta.url), "utf8");
    const result = fatsomaEvent(capture, parseFatsomaUrl(url));
    assert.equal(result?.kind, "ok", file);
    assert.equal(result.event.dateISO, date);
    assert.equal(result.event.venue, venue);
  }
});

test("checks every URL in JSON-LD lists, including lists inside sets", () => {
  const matching = { "@id": "/e/7724m810" };
  for (const [code, expected] of [["b2he728o", "not_event"], ["7724M810", "ok"]]) {
    const list = { "@list": [matching, { "@id": `/e/${code}` }] };
    for (const url of [list, { "@set": [list] }]) {
      assert.equal(fatsomaEvent(html({ url }), link)?.kind, expected, JSON.stringify(url));
    }
  }
});

test("resolves event IDs and URLs against the local JSON-LD base", () => {
  const context = ["https://schema.org", { "@base": "https://www.fatsoma.com/e/" }];
  for (const [code, expected] of [["b2he728o", "not_event"], ["7724m810", "ok"]]) {
    for (const fields of [{ "@id": code }, { url: code }, { url: { "@id": code } }]) {
      assert.equal(fatsomaEvent(html({ "@context": context, ...fields }), link)?.kind, expected);
    }
  }
});

test("inherits graph bases and scopes relative overrides to their URL node", () => {
  const graph = (url) => html({
    "@type": "WebPage",
    "@context": { "@base": "/e/" },
    "@graph": [{ "@type": "Event", name: "Graph Show", url }],
  });
  const local = { "@context": { "@base": "7724m810/" }, "@id": "b2he728o" };
  assert.equal(fatsomaEvent(graph([local, "7724m810"]), link)?.kind, "ok");
  assert.equal(fatsomaEvent(graph(["b2he728o", local]), link)?.kind, "not_event");
});

test("a cleared base leaves relative IDs unresolved but still checks absolute URLs", () => {
  const context = { "@base": null };
  assert.equal(fatsomaEvent(html({ "@context": context, "@id": "/e/b2he728o" }), link)?.kind, "ok");
  assert.equal(fatsomaEvent(html({ "@context": context, url: "https://fatsoma.com/e/b2he728o" }), link)?.kind, "not_event");
});

test("uses local bases to distinguish events and select the final page match", () => {
  const event = (code, name) => html({
    "@context": { "@base": `/e/${code}/` }, "@id": "original-slug", name,
  });
  const result = fatsomaEvent(event("b2he728o", "Other Show") + event("7724m810", "Requested Show"), link);
  assert.equal(result?.kind, "ok");
  assert.equal(result.event.title, "Requested Show");
});

test("applies ordered base changes and resets contexts to the final URL", () => {
  const context = [{ "@base": "https://example.com/" }, null, { "@base": "../" }];
  assert.equal(fatsomaEvent(html({ "@context": context, "@id": "b2he728o" }), link)?.kind, "not_event");
  const external = [{ "@base": "/e/" }, { "@base": "https://example.com/" }];
  assert.equal(fatsomaEvent(html({ "@context": external, url: "/e/b2he728o" }), link)?.kind, "ok");
});

test("distinguishes performances sharing a locally resolved Fatsoma URL", () => {
  const show = (startDate) => html({
    "@context": { "@base": "/e/7724m810/" }, url: "original-slug", startDate,
  });
  const early = show("2026-10-29T18:00:00");
  const late = show("2026-10-29T21:00:00");
  assert.equal(fatsomaEvent(early + early, link)?.kind, "ok");
  assert.equal(fatsomaEvent(early + late, link)?.kind, "not_event");
});

test("checks every copy of the selected performance in either order", () => {
  const url = "/e/7724m810/original-slug";
  const matching = html({ url, "@id": "/e/7724m810#event" });
  const conflicting = html({ url, "@id": "/e/b2he728o#event" });
  const recommendation = html({ url: "/e/b2he728o", name: "Another Show" });
  for (const copies of [matching + conflicting, conflicting + matching]) {
    assert.equal(fatsomaEvent(copies + recommendation, link)?.kind, "not_event");
  }
  assert.equal(fatsomaEvent(recommendation + matching + matching, link)?.kind, "ok");
});

test("uses each duplicate's inherited base for nested references", () => {
  const copy = (base) => html({
    "@type": "WebPage", "@context": { "@base": base },
    "@graph": [{
      "@type": "Event", name: "Show", startDate: "2026-10-29",
      "@id": link.url, url: { "@list": ["b2he728o"] },
    }],
  });
  const external = copy("https://example.com/e/");
  const local = copy("/e/");
  assert.equal(fatsomaEvent(external + local, link)?.kind, "not_event");
  assert.equal(fatsomaEvent(local + external, link)?.kind, "not_event");
  assert.equal(fatsomaEvent(external + copy("/e/7724m810/"), link)?.kind, "ok");
});

test("relative references inherit the first HTML base with href, including context resets", () => {
  const head = `<!-- <base href="/"> --><script>const tag = '<base href="/">';</script>
    <base target="_blank"><BASE data-href="/" HREF=&#47;e/><base href="/">`;
  const external = { "@base": "https://example.com/" };
  for (const [code, expected] of [["b2he728o", "not_event"], ["7724m810", "ok"]]) {
    for (const fields of [
      { "@id": code }, { url: code },
      { "@context": [external, null], "@id": code },
      { "@context": external, url: { "@context": null, "@id": code } },
    ]) {
      assert.equal(fatsomaEvent(head + html(fields), link)?.kind, expected, JSON.stringify(fields));
    }
  }
});

test("resolves the HTML base against the final URL and still selects that page", () => {
  const page = link.url + "/";
  const head = '<base href="../../">';
  const selected = html({ url: "7724m810/original-slug" });
  const other = html({ url: "b2he728o/other", name: "Other Show" });
  assert.equal(fatsomaEvent(head + other + selected, link, page)?.event?.title, "Example Show");
  assert.equal(fatsomaEvent(head + html({ "@id": "b2he728o" }), link, page)?.kind, "not_event");
});

test("matches relative canonical links against the HTML base across copies", () => {
  const head = '<base href="/e/"><link rel="canonical" href="7724m810">';
  const url = "/e/7724m810/new-slug";
  const first = html({ url });
  const second = html({ url, "@id": "/e/7724m810#event" });
  const other = html({ url: "/e/b2he728o", name: "Other Show" });
  for (const copies of [first + second, second + first]) {
    assert.equal(fatsomaEvent(head + other + copies, link)?.event?.title, "Example Show");
  }
});

test("redirects keep both selection targets and refuse ambiguous performances", () => {
  const bare = parseFatsomaUrl(link.canonicalUrl);
  const original = html({ url: bare.url });
  const final = html({ url: "original-slug", startDate: "2026-10-30" });
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const show of [original, final]) {
    assert.equal(fatsomaEvent(other + show, bare, link.url)?.event?.title, "Example Show");
  }
  assert.equal(fatsomaEvent(original + final, bare, link.url)?.kind, "not_event");
});

test("checks untyped descriptions of the same graph subject in either order", () => {
  const show = { "@type": "Event", name: "Show", "@id": "urn:example:show", url: link.url };
  const conflict = { "@id": show["@id"], url: "/e/b2he728o" };
  for (const nodes of [[show, conflict], [conflict, show]]) {
    assert.equal(fatsomaEvent(html({ "@type": "WebPage", "@graph": nodes }), link)?.kind, "not_event");
  }
});

test("joins exact resolved IDs within a graph and checks each description's own base", () => {
  const show = { "@type": "Event", name: "Show", "@id": "#show", url: link.url };
  const detail = {
    "@context": { "@base": "/e/" }, "@id": "7724m810/original-slug#show", url: { "@list": ["b2he728o"] },
  };
  const graph = (id, ...nodes) => html({ "@type": "WebPage", "@id": id, "@graph": nodes });
  assert.equal(fatsomaEvent(graph("urn:a", show, detail), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(graph("urn:a", show, { mainEntity: detail }), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(graph("urn:a", show) + graph("urn:b", detail), link)?.kind, "ok");
  for (const id of ["#show", "7724m810/original-slug#other", "7724m810/original-slug?q#show"]) {
    assert.equal(fatsomaEvent(graph("urn:a", show, { ...detail, "@id": id }), link)?.kind, "ok");
  }
});

test("empty IDs resolve to the effective base unless it was cleared", () => {
  const other = '<base href="/e/b2he728o">';
  for (const fields of [{ "@id": "" }, { url: { "@id": "" } }]) {
    assert.equal(fatsomaEvent(other + html(fields), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + html({ "@context": { "@base": link.url }, ...fields }), link)?.kind, "ok");
    assert.equal(fatsomaEvent(other + html({ "@context": { "@base": null }, ...fields }), link)?.kind, "ok");
  }
});

test("empty IDs and nested URLs distinguish the page event from a recommendation", () => {
  for (const fields of [
    { "@id": "" },
    { "@nest": { url: "original-slug" } },
    { url: { "@nest": { "@id": "" } } },
  ]) {
    const other = html({ name: "Other Show", "@context": { "@base": "/e/b2he728o/other" }, ...fields });
    const requested = html(fields);
    for (const page of [other + requested, requested + other]) {
      assert.equal(fatsomaEvent(page, link)?.event?.title, "Example Show");
    }
    const sameName = html({ "@context": { "@base": "/e/b2he728o/other" }, ...fields });
    assert.equal(fatsomaEvent(sameName + requested, link)?.kind, "ok");
    const later = html({ ...fields, startDate: "2026-10-30" });
    assert.equal(fatsomaEvent(requested + later, link)?.kind, "not_event");
  }
});

test("checks nested event properties with their own bases and keeps offers separate", () => {
  const context = "https://schema.org";
  const conflict = { url: "https://www.fatsoma.com/e/b2he728o" };
  assert.equal(fatsomaEvent(html({ "@context": context, "@nest": conflict }), link)?.kind, "not_event");
  for (const [code, expected] of [["b2he728o", "not_event"], ["7724m810", "ok"]]) {
    const fields = {
      "@context": [context, { "@base": "/e/" }],
      "@nest": [
        { offers: { "@nest": conflict }, url: link.url },
        { "@context": { "@base": null }, url: "/e/b2he728o" },
        { "@nest": { url: { "@list": [code] } } },
      ],
    };
    assert.equal(fatsomaEvent(html(fields), link)?.kind, expected);
    const nestedId = { "@nest": { "@context": { "@base": `/e/${code}` }, "@id": "" } };
    assert.equal(fatsomaEvent(html(nestedId), link)?.kind, expected);
    assert.equal(fatsomaEvent(html({ url: nestedId }), link)?.kind, expected);
  }
});

test("nested IDs and URLs join the selected subject only in its own graph", () => {
  const show = { "@type": "Event", name: "Show", "@nest": { "@id": "#show" } };
  const detail = {
    "@id": link.url + "#show",
    "@nest": { "@context": { "@base": "/e/" }, url: "b2he728o" },
  };
  const graph = (id, ...nodes) => html({ "@type": "WebPage", "@id": id, "@graph": nodes });
  for (const nodes of [[show, detail], [detail, show]]) {
    assert.equal(fatsomaEvent(graph("urn:a", ...nodes), link)?.kind, "not_event");
  }
  assert.equal(fatsomaEvent(graph("urn:a", show) + graph("urn:b", detail), link)?.kind, "ok");
});

test("checks expanded Schema.org URL nodes for selection and code conflicts", () => {
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const schema of ["http://schema.org", "https://schema.org"]) {
    const show = (id) => html({
      "@context": "https://schema.org", "@type": schema + "/Event",
      [schema + "/url"]: { "@id": id },
    });
    assert.equal(fatsomaEvent(show("https://www.fatsoma.com/e/b2he728o"), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + show(link.url), link)?.event?.title, "Example Show");
  }
});

test("counts page matches from separate descriptions using their own bases", () => {
  const early = { "@type": "Event", name: "Show", startDate: "2026-10-29T18:00", url: [link.url] };
  const late = { "@type": "Event", name: "Show", startDate: "2026-10-29T21:00", "@id": "urn:show:late" };
  const graph = (...nodes) => html({ "@type": "WebPage", "@graph": nodes });
  for (const [code, expected] of [["7724m810", "not_event"], ["b2he728o", "ok"]]) {
    const detail = { "@id": late["@id"], "@context": { "@base": "/e/" }, url: code + "/original-slug" };
    for (const page of [graph(early, late, detail), graph(detail, late, early)]) {
      assert.equal(fatsomaEvent(page, link)?.kind, expected);
    }
  }
});

test("reordered URL collections identify copies but keep different showtimes distinct", () => {
  const bare = parseFatsomaUrl(link.canonicalUrl);
  const urls = [bare.url, "/e/7724m810/festival"];
  for (const wrap of [(values) => values, (values) => ({ "@set": values })]) {
    const early = html({ url: wrap(urls), startDate: "2026-10-29T18:00" });
    const copy = (startDate) => html({ url: wrap(urls.toReversed()), startDate });
    assert.equal(fatsomaEvent(early + copy("2026-10-29T18:00"), bare)?.kind, "ok");
    assert.equal(fatsomaEvent(early + copy("2026-10-29T21:00"), bare)?.kind, "not_event");
  }
});

test("coalesces descriptions of one subject and performance in either order", () => {
  const first = html({ "@id": "urn:example:show", url: link.url });
  const second = html({ "@id": "urn:example:show" });
  const conflict = html({ "@id": "urn:example:show", url: "/e/b2he728o" });
  const later = html({ "@id": "urn:example:show", startDate: "2026-10-30" });
  for (const copies of [first + second, second + first]) {
    assert.equal(fatsomaEvent(copies, link)?.kind, "ok");
    assert.equal(fatsomaEvent(copies + conflict, link)?.kind, "not_event");
    assert.equal(fatsomaEvent(copies + later, link)?.kind, "not_event");
  }
});

test("resolves locally declared Schema.org URL prefixes for selection and validation", () => {
  const event = (context, url, name = "Example Show") => ({
    "@context": context, "@type": "schema:Event", name, startDate: "2026-10-29", "schema:url": { "@id": url },
  });
  const context = { schema: "https://schema.org/", "@vocab": "https://schema.org/" };
  const script = (value) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
  assert.equal(fatsomaEvent(script(event(context, "/e/b2he728o")), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(script(event(context, link.url)), link)?.kind, "ok");
  const other = event(context, "/e/b2he728o", "Other Show");
  assert.equal(fatsomaEvent(script([other, event(context, link.url)]), link)?.event?.title, "Example Show");
  assert.equal(fatsomaEvent(script(event({ schema: "https://example.com/" }, "/e/b2he728o")), link)?.kind, "ok");
  const inherited = { "@context": context, "@graph": [event(undefined, "/e/b2he728o")] };
  assert.equal(fatsomaEvent(script(inherited), link)?.kind, "not_event");
  const reset = { "@context": context, "@graph": [event(null, "/e/b2he728o")] };
  assert.equal(fatsomaEvent(script(reset), link)?.kind, "ok");
});

test("expands compact event and URL node IDs for validation and page selection", () => {
  const context = { "@vocab": "https://schema.org/", fs: "https://www.fatsoma.com/e/" };
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const fields of [
    (id) => ({ "@id": id }),
    (id) => ({ url: { "@list": [{ "@id": id }] } }),
    (id) => ({ url: { "@context": { fs: { "@id": context.fs, "@prefix": true } }, "@id": id } }),
  ]) {
    const show = (id) => html({ "@context": context, ...fields(id) });
    assert.equal(fatsomaEvent(show("fs:b2he728o"), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + show("fs:7724m810/original-slug"), link)?.event?.title, "Example Show");
  }
  const cleared = { "@context": null, "@id": "fs:b2he728o" };
  assert.equal(fatsomaEvent(html({ "@context": context, url: cleared }), link)?.kind, "ok");
});

test("compact IDs join absolute subject descriptions under inherited mappings", () => {
  const show = { "@type": "Event", name: "Show", "@id": "fs:7724m810#show" };
  const detail = { "@id": link.canonicalUrl + "#show", url: "/e/b2he728o" };
  for (const nodes of [[show, detail], [detail, show]]) {
    const graph = html({ "@type": "WebPage", "@context": { fs: "https://www.fatsoma.com/e/" }, "@graph": nodes });
    assert.equal(fatsomaEvent(graph, link)?.kind, "not_event");
  }
});

test("local URL terms select and validate events and respect scoped resets", () => {
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const eventLink of ["https://schema.org/url", { "@id": "http://schema.org/url" }, { "@id": "s:url" }]) {
    const context = ["https://schema.org", { eventLink, s: "https://schema.org/" }];
    const show = (fields) => html({ "@context": context, ...fields });
    const conflict = { eventLink: "/e/b2he728o" };
    assert.equal(fatsomaEvent(show(conflict), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + show({ eventLink: link.url }), link)?.event?.title, "Example Show");
    for (const reset of [null, { eventLink: null }, { eventLink: "https://example.org/url" }]) {
      const nested = { "@context": reset, ...conflict };
      assert.equal(fatsomaEvent(show({ "@nest": nested }), link)?.kind, "ok");
      assert.equal(fatsomaEvent(show({ "@nest": [nested, conflict] }), link)?.kind, "not_event");
    }
  }
});

test("URL node context overrides stay local to each identifier", () => {
  const context = { fs: "https://www.fatsoma.com/e/", ref: "@id" };
  const local = { ref: "fs:b2he728o" };
  const external = { ...local, "@context": { fs: "https://example.org/e/" } };
  const disabled = { ...local, "@context": { fs: { "@id": context.fs, "@prefix": false } } };
  const show = (url) => html({ "@context": context, url });
  assert.equal(fatsomaEvent(show([external, disabled]), link)?.kind, "ok");
  assert.equal(fatsomaEvent(show([external, disabled, local]), link)?.kind, "not_event");
});

test("a shared tour URL does not hide the venue identified by the Fatsoma page", () => {
  for (const key of ["https://schema.org/url", "s:url", "tour", "url"]) {
    const show = (venue, id) => html({
      "@context": { s: "https://schema.org/", tour: "s:url" },
      "@id": id, [key]: "https://example.org/tour", location: { name: venue },
    });
    const east = show("East Hall", link.url);
    const west = show("West Hall", "https://example.org/west");
    for (const page of [west + east, east + west]) {
      assert.equal(fatsomaEvent(page, link)?.event?.venue, "East Hall", key);
    }
  }
});

test("copies sharing a Fatsoma event URL retain conflicting IDs even after a slug change", () => {
  const copy = (id) => html({ "@id": id, "https://schema.org/url": "/e/7724m810/new-slug" });
  const show = copy(link.url);
  const conflict = copy("/e/b2he728o");
  for (const page of [show + conflict, conflict + show]) {
    assert.equal(fatsomaEvent(page, link)?.kind, "not_event");
  }
  assert.equal(fatsomaEvent(show + copy("#show"), link)?.kind, "ok");
});

test("aliased nests keep URLs on the event with the active terms and base", () => {
  const context = { "@vocab": "https://schema.org/", details: "@nest" };
  const show = (url) => html({ "@context": context, details: { url } });
  assert.equal(fatsomaEvent(show("https://www.fatsoma.com/e/b2he728o"), link)?.kind, "not_event");
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  assert.equal(fatsomaEvent(other + show(link.url), link)?.event?.title, "Example Show");
  const nested = (more) => html({
    "@context": context,
    details: [
      { "@context": { details: "https://example.org/details" }, details: { url: "/e/b2he728o" } },
      { "@context": { "@base": "/e/", more: { "@id": "@nest" } }, more },
    ],
  });
  assert.equal(fatsomaEvent(nested({ url: "7724m810" }), link)?.kind, "ok");
  assert.equal(fatsomaEvent(nested({ url: "b2he728o" }), link)?.kind, "not_event");
});

test("declared URL index maps select a page and check every entry", () => {
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const [key, container] of [["url", "@index"], ["links", ["@index", "@set"]]]) {
    const show = (fr) => html({
      "@context": {
        "@base": "/e/",
        [key]: { "@id": "https://schema.org/url", "@type": "@id", "@container": container },
      },
      [key]: { en: link.url, fr },
    });
    assert.equal(fatsomaEvent(show("https://www.fatsoma.com/e/b2he728o"), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(show(["7724m810", { "@id": "b2he728o" }]), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + show(["7724m810"]), link)?.event?.title, "Example Show");
  }
  assert.equal(fatsomaEvent(html({ url: { en: "/e/b2he728o" } }), link)?.kind, "ok");
});

test("URL terms resolve chains in either order and isolate cycles", () => {
  const terms = { showLink: "eventLink", eventLink: { "@id": "s:url" }, s: "https://schema.org/" };
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const context of [terms, Object.fromEntries(Object.entries(terms).reverse())]) {
    const show = (showLink) => html({
      "@context": { ...context, loop: "cycle", cycle: "loop" }, loop: "/e/b2he728o", showLink,
    });
    assert.equal(fatsomaEvent(show("/e/b2he728o"), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + show(link.url), link)?.event?.title, "Example Show");
  }
});

test("explicit url overrides apply to selection and validation within their scope", () => {
  for (const url of ["https://example.org/other", null, { "@id": null }]) {
    const context = { url };
    const show = html({ "@context": context, "@id": link.url, url: "/e/b2he728o" });
    const other = html({ "@context": context, name: "Other", "@id": "/e/b2he728o", url: link.url });
    assert.equal(fatsomaEvent(show, link)?.kind, "ok");
    assert.equal(fatsomaEvent(other + show, link)?.event?.title, "Example Show");
    const reset = { "@context": null, url: "/e/b2he728o" };
    assert.equal(fatsomaEvent(html({ "@context": context, "@nest": reset }), link)?.kind, "not_event");
  }
});

test("index labels cannot attach a recommendation's URL to the selected subject", () => {
  const show = html({ "@id": "urn:example:show", url: link.url });
  const other = html({
    name: "Recommendation",
    "@context": { ref: "@id", links: { "@id": "https://schema.org/url", "@container": "@index" } },
    links: { ref: "urn:example:show", url: "/e/b2he728o" },
  });
  assert.equal(fatsomaEvent(other + show, link)?.event?.title, "Example Show");
});

test("a subEvent key aliased to @nest does not create a second event", () => {
  const page = html({
    "@context": { subEvent: "@nest" },
    subEvent: { "@type": "Event", url: link.url },
  });
  assert.equal(fatsomaEvent(page, link)?.event?.title, "Example Show");
});

test("a scalar URL and a normalized ID still identify copies of the same event", () => {
  const first = html({ url: link.url });
  const second = html({ "@id": link.url + "/?ref=listing" });
  assert.equal(fatsomaEvent(first + second, link)?.kind, "ok");
});

test("a compact index term can use a prefix declared later in the same context", () => {
  const show = (url) => html({
    "@context": { "s:url": { "@type": "@id", "@container": "@index" }, s: "https://schema.org/" },
    "s:url": { en: url },
  });
  assert.equal(fatsomaEvent(show("/e/b2he728o"), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(show(link.url), link)?.kind, "ok");
});

test("every shared event URL groups copies before falling back to scalar IDs", () => {
  const shared = "/e/7724m810/new-slug";
  const tour = "https://example.org/tour";
  for (const url of [
    [shared], { "@id": shared }, { "@value": shared },
    { "@set": [{ "@list": [tour, { "@id": shared }] }] },
    ["/e/7724m810/alternate", shared],
  ]) {
    const show = html({ "@id": link.url, url });
    for (const otherUrl of [url, shared]) {
      const conflict = html({ "@id": "/e/b2he728o", url: otherUrl });
      const copy = html({ "@id": "#show", url: otherUrl });
      for (const page of [show + conflict, conflict + show]) {
        assert.equal(fatsomaEvent(page, link)?.kind, "not_event", JSON.stringify(url));
      }
      assert.equal(fatsomaEvent(show + copy, link)?.kind, "ok");
    }
  }
});

test("ID maps supply URL node identities for selection and validation", () => {
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const container of ["@id", ["@id", "@set"]]) {
    const show = (url) => html({
      "@context": {
        "@vocab": "https://schema.org/", "@base": "/e/", fs: "https://www.fatsoma.com/e/",
        url: { "@container": container }, ref: "@id",
      }, url,
    });
    for (const key of ["https://www.fatsoma.com/e/b2he728o", "fs:b2he728o", "b2he728o"]) {
      assert.equal(fatsomaEvent(show({ [key]: {} }), link)?.kind, "not_event");
      assert.equal(fatsomaEvent(show({ [key]: [{ ref: link.url }, {}] }), link)?.kind, "not_event");
      assert.equal(fatsomaEvent(show({ [key]: { ref: link.url } }), link)?.kind, "ok");
    }
    assert.equal(fatsomaEvent(show({ "@none": { "@id": "/e/b2he728o" } }), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + show({ "fs:7724m810/original-slug": [{}] }), link)?.event?.title, "Example Show");
  }
});

test("only ID map keys identify separate descriptions of the selected subject", () => {
  const show = html({ "@id": "urn:show", url: link.url });
  const description = (container) => html({
    "@type": "WebPage",
    "@context": { mainEntity: { "@id": "https://schema.org/mainEntity", "@container": container } },
    mainEntity: { "urn:show": [{ url: "/e/b2he728o" }] },
  });
  assert.equal(fatsomaEvent(description("@id") + show, link)?.kind, "not_event");
  assert.equal(fatsomaEvent(description("@index") + show, link)?.kind, "ok");
});

test("URL property contexts apply to their values and leave sibling terms alone", () => {
  const context = {
    "@vocab": "https://schema.org/", fs: "https://example.org/e/",
    url: { "@context": { fs: "https://www.fatsoma.com/e/", "@base": "/e/" } },
  };
  const show = (url) => html({ "@context": context, url, "@id": "fs:b2he728o" });
  for (const url of [{ "@id": "fs:b2he728o" }, ["fs:b2he728o"], { "@list": ["b2he728o"] }]) {
    assert.equal(fatsomaEvent(show(url), link)?.kind, "not_event");
  }
  assert.equal(fatsomaEvent(show({ "@id": "fs:7724m810" }), link)?.kind, "ok");
  assert.equal(fatsomaEvent(show({ "@context": null, "@id": "fs:b2he728o" }), link)?.kind, "ok");
  const other = html({ name: "Other", url: "/e/b2he728o" });
  assert.equal(fatsomaEvent(other + show({ "@id": "fs:7724m810/original-slug" }), link)?.event?.title, "Example Show");
});

test("property contexts also scope nested descriptions and aliased nests", () => {
  const show = html({ "@id": "urn:show", url: link.url });
  const local = { ref: "@id", target: "https://schema.org/url", "@base": "/e/" };
  const page = (key) => html({
    "@type": "WebPage", "@context": { mainEntity: { "@id": "https://schema.org/mainEntity", "@context": local } },
    [key]: { ref: "urn:show", target: "b2he728o" },
  });
  assert.equal(fatsomaEvent(page("mainEntity") + show, link)?.kind, "not_event");
  assert.equal(fatsomaEvent(page("other") + show, link)?.kind, "ok");
  const nested = html({
    "@context": { details: { "@id": "@nest", "@context": local } }, details: { target: "b2he728o" },
  });
  assert.equal(fatsomaEvent(nested, link)?.kind, "not_event");
});

test("only active scripts can describe a live event or add another performance", () => {
  const show = html({ "@id": "urn:show", url: link.url });
  const conflict = '<script type="application/ld+json">{"@id":"urn:show","url":"/e/b2he728o"}</script>';
  const another = html({ name: "Another Show", url: link.url });
  for (const script of [conflict, another]) {
    for (const tag of ["template", "noscript", "textarea"]) {
      assert.equal(fatsomaEvent(`<${tag}>${script}</${tag}>` + show, link)?.kind, "ok", tag);
    }
    assert.equal(fatsomaEvent(script + show, link)?.kind, "not_event");
  }
  assert.equal(fatsomaEvent(`<template>${show}</template>`, link), undefined);
});

test("inert canonical and Open Graph links cannot select a recommendation", () => {
  const show = html({ url: link.url });
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const hint of ['<link rel="canonical" href="/e/b2he728o">', '<meta property="og:url" content="/e/b2he728o">']) {
    assert.equal(fatsomaEvent(`<template>${hint}</template>` + other + show, link)?.kind, "ok");
    assert.equal(fatsomaEvent(hint + other + show, link)?.kind, "not_event");
  }
});

test("a shared event URL can be supplied by another description of the copy", () => {
  const shared = "/e/7724m810/new-slug";
  const show = html({ "@id": link.url, url: [shared] });
  const copy = html({ "@id": "/e/b2he728o" });
  const detail = html({ "@type": undefined, "@id": "/e/b2he728o", url: { "@id": shared } });
  for (const page of [show + copy + detail, detail + copy + show]) {
    assert.equal(fatsomaEvent(page, link)?.kind, "not_event");
  }
  assert.equal(fatsomaEvent(show + copy, link)?.kind, "ok");
});

test("property-scoped prefixes resolve ID map keys but never index labels", () => {
  const show = (container) => html({
    "@context": {
      links: {
        "@id": "https://schema.org/url", "@container": container,
        "@context": { fs: "https://www.fatsoma.com/e/" },
      },
    },
    links: { "fs:b2he728o": { "@context": { fs: "https://example.org/" } } },
  });
  assert.equal(fatsomaEvent(show("@id"), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(show("@index"), link)?.kind, "ok");
});

test("subEvent maps expose candidates with the IDs supplied by their keys", () => {
  const show = { "@type": "Event", name: "Show", startDate: "2026-10-29" };
  const other = { ...show, name: "Other" };
  const page = (container) => html({
    "@type": "WebPage",
    "@context": { "@vocab": "https://schema.org/", subEvent: { "@container": container } },
    subEvent: { "/e/b2he728o": other, [link.url]: [show] },
  });
  assert.equal(fatsomaEvent(page("@id"), link)?.event?.title, "Show");
  assert.equal(fatsomaEvent(page("@index"), link)?.kind, "not_event");
});

test("redirect aliases group the same performance and retain every copy", () => {
  const bare = parseFatsomaUrl(link.canonicalUrl);
  const first = html({ url: bare.url });
  const copy = (date, id) => html({ url: link.url, startDate: date, ...(id ? { "@id": id } : {}) });
  for (const reverse of [false, true]) {
    const page = (second) => reverse ? second + first : first + second;
    assert.equal(fatsomaEvent(page(copy("2026-10-29")), bare, link.url)?.kind, "ok");
    assert.equal(fatsomaEvent(page(copy("2026-10-30")), bare, link.url)?.kind, "not_event");
    assert.equal(fatsomaEvent(page(copy("2026-10-29", "/e/b2he728o")), bare, link.url)?.kind, "not_event");
  }
});

test("same-code copies with different mapped details are ambiguous in either order", () => {
  const first = html({ url: link.url, startDate: "2026-07-01T23:30:00Z" });
  for (const fields of [
    { offers: { priceCurrency: "GBP", price: 10 } },
    { offers: { priceCurrency: "USD", availability: "SoldOut" } },
    { organizer: { name: "Different host" } },
    { eventStatus: "EventCancelled" },
    { image: "https://example.com/poster.jpg" },
    { description: "A concert" },
    { keywords: ["concert"] },
    { superEvent: { name: "Festival" } },
    { "@type": ["Event", "MusicEvent"] },
  ]) {
    const copy = html({ url: "https://fatsoma.com/e/7724m810/another-slug", startDate: "2026-07-01T23:30:00Z", ...fields });
    for (const page of [first + copy, copy + first]) {
      assert.equal(fatsomaEvent(page, link)?.kind, "not_event", JSON.stringify(fields));
    }
  }
  const offer = (currency) => html({ url: link.url, offers: { priceCurrency: currency } });
  for (const page of [offer("GBP") + offer(" GBP "), offer(" GBP ") + offer("GBP")]) {
    assert.equal(fatsomaEvent(page, link)?.kind, "not_event");
  }
});

test("type-scoped contexts resolve event IDs and remain local to siblings", () => {
  const context = { "@vocab": "https://schema.org/", Event: { "@id": "https://schema.org/Event", "@context": { fs: "https://www.fatsoma.com/e/" } } };
  const show = (id) => html({ "@context": context, "@id": id });
  assert.equal(fatsomaEvent(show("fs:b2he728o"), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(show("fs:7724m810"), link)?.kind, "ok");
  const other = html({ "@type": "WebPage", "@context": context, "@graph": [
    { "@type": "Event", name: "Show", "@id": "fs:7724m810" },
    { "@id": "fs:7724m810", url: "/e/b2he728o" },
  ] });
  assert.equal(fatsomaEvent(other, link)?.kind, "ok");
});

test("type maps apply type contexts for selection and all URL entries", () => {
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const container of ["@type", ["@type", "@set"]]) {
    const show = (url) => html({ "@context": {
      "@vocab": "https://schema.org/", url: { "@container": container },
      URL: { "@id": "https://schema.org/URL", "@context": { fs: "https://www.fatsoma.com/e/" } },
    }, url });
    assert.equal(fatsomaEvent(show({ URL: { "@id": "fs:b2he728o" } }), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(show({ URL: [{ "@id": "fs:7724m810" }, { "@id": "fs:b2he728o" }] }), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(other + show({ URL: { "@id": "fs:7724m810/original-slug" } }), link)?.event?.title, "Example Show");
  }
});

test("page selection finds the requested code across host aliases and slug changes", () => {
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const key of ["url", "@id"]) {
    const show = html({ [key]: "https://fatsoma.com/e/7724M810/new-slug" });
    for (const page of [other + show, show + other]) {
      assert.equal(fatsomaEvent(page, link)?.event?.title, "Example Show");
    }
  }
});

test("an exact URL cannot decide between different showtimes for the same Fatsoma code", () => {
  const exact = html({ url: link.url, startDate: "2026-10-30" });
  for (const key of ["url", "@id"]) {
    const show = html({ [key]: "https://fatsoma.com/e/7724M810/new-slug" });
    for (const page of [exact + show, show + exact]) {
      assert.equal(fatsomaEvent(page, link)?.kind, "not_event");
    }
  }
});

test("canonical and Open Graph targets also match by Fatsoma event code", () => {
  const show = html({ url: link.url });
  const other = html({ name: "Recommendation", url: "https://fatsoma.com/e/b2he728o/new-slug" });
  for (const hint of ['<link rel="canonical" href="/e/b2he728o/old-slug">', '<meta property="og:url" content="/e/b2he728o/old-slug">']) {
    assert.equal(fatsomaEvent(hint + other + show, link)?.kind, "not_event");
  }
});

test("a parent type's URL mapping reaches child events only with explicit propagation", () => {
  const page = (url, propagation) => html({
    "@type": "WebPage",
    "@id": "urn:show",
    "@context": {
      "@vocab": "https://schema.org/",
      WebPage: { "@context": { url: "https://example.org/other", ...propagation } },
    },
    url: "/e/b2he728o",
    subEvent: [{ "@type": "Event", "@id": "urn:show", name: "Show", startDate: "2026-10-29", url }],
  });
  assert.equal(fatsomaEvent(page("/e/b2he728o"), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(page(link.url), link)?.event?.title, "Show");
  assert.equal(fatsomaEvent(page("/e/b2he728o", { "@propagate": true }), link)?.kind, "ok");
});

test("type scopes stay on ID references and nests while ordinary URL nodes get their own scope", () => {
  const context = {
    "@vocab": "https://schema.org/",
    fs: "https://fatsoma.com/e/",
    Event: { "@context": { fs: "https://example.org/" } },
    url: { "@context": { ref: "@id" } },
  };
  const reference = { "@id": "fs:b2he728o" };
  assert.equal(fatsomaEvent(html({ "@context": context, url: reference }), link)?.kind, "ok");
  assert.equal(fatsomaEvent(html({ "@context": context, "@nest": { url: reference } }), link)?.kind, "ok");
  const url = { ref: "fs:b2he728o", "@type": "Thing" };
  assert.equal(fatsomaEvent(html({ "@context": context, url }), link)?.kind, "not_event");
});

test("declared language maps supply literal URLs for page selection and conflict checks", () => {
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  const show = (links, container) => html({
    "@context": {
      "@base": "/e/",
      fs: "https://fatsoma.com/e/",
      links: { "@id": "https://schema.org/url", "@container": container },
    },
    links,
  });
  for (const container of ["@language", ["@language", "@set"]]) {
    assert.equal(fatsomaEvent(show({ en: "b2he728o" }, container), link)?.kind, "not_event");
    assert.equal(fatsomaEvent(show({ en: link.url, fr: [null, link.url, "/e/b2he728o"] }, container), link)?.kind, "not_event");
    const matching = show({ "@none": link.url, fr: [link.url, "fs:b2he728o"] }, container);
    assert.equal(fatsomaEvent(other + matching, link)?.event?.title, "Example Show");
  }
  assert.equal(fatsomaEvent(show({ en: "/e/b2he728o" }), link)?.kind, "ok");
});

test("a shared Fatsoma code does not merge different performances with the same name and start", () => {
  const show = (id, fields) => html({ "@type": "Festival", "@id": id, ...fields });
  const east = {
    location: { "@type": "Place", name: "East Hall" },
    endDate: "2026-10-30",
    performer: { name: "Early Set" },
  };
  const eastCopy = { ...east, location: { name: "East Hall", "@type": "Place" } };
  for (const [eastId, westId, url] of [
    ["#east", "#west", undefined],
    ["urn:show:east", "urn:show:west", link.url],
    [undefined, undefined, link.url],
  ]) {
    const first = show(eastId, { url, ...east });
    for (const details of [
      { ...east, location: { "@type": "Place", name: "West Hall" } },
      { ...east, endDate: "2026-10-31" },
      { ...east, performer: { name: "Late Set" } },
    ]) {
      const second = show(westId, { url, ...details });
      const duplicate = show(westId, { url, ...eastCopy });
      for (const reverse of [false, true]) {
        const page = (other) => reverse ? other + first : first + other;
        assert.equal(fatsomaEvent(page(second), link)?.kind, "not_event");
        assert.equal(fatsomaEvent(page(duplicate), link)?.event?.venue, "East Hall");
      }
    }
  }
});

test("disabled properties cannot contribute another description of the selected subject", () => {
  const detail = { "@id": "urn:show", url: "/e/b2he728o" };
  const disabled = { discarded: null };
  const show = (fields) => html({ "@id": "urn:show", url: link.url, ...fields });
  for (const fields of [
    { "@context": disabled, discarded: detail },
    { "@context": { discarded: { "@id": null } }, discarded: [detail] },
    { "@context": [disabled, { ignored: "discarded" }], "@nest": { ignored: detail } },
  ]) {
    assert.equal(fatsomaEvent(show(fields), link)?.kind, "ok");
  }
  assert.equal(fatsomaEvent(show({ "@context": [disabled, null], discarded: detail }), link)?.kind, "not_event");
});

test("bare URL properties follow the scoped vocabulary for page matching and conflicts", () => {
  const external = { "@vocab": "https://example.org/" };
  const schema = { "@vocab": "https://schema.org/" };
  const conflictingUrl = "/e/b2he728o";
  const show = (fields) => html({ "@type": "https://schema.org/Event", "@id": link.url, ...fields });
  for (const context of [external, [schema, external], { "@vocab": null }]) {
    assert.equal(fatsomaEvent(show({ "@context": context, url: conflictingUrl }), link)?.kind, "ok");
    const other = show({ "@context": context, "@id": undefined, name: "Recommendation", url: link.url });
    assert.equal(fatsomaEvent(other + show({}), link)?.event?.title, "Example Show");
  }
  for (const context of [undefined, schema, [external, null], [external, schema]]) {
    assert.equal(fatsomaEvent(show({ "@context": context, url: conflictingUrl }), link)?.kind, "not_event");
  }
  const parent = (child) => html({
    "@type": "WebPage",
    "@context": external,
    "@graph": [{ "@type": "https://schema.org/Event", name: "Show", "@id": link.url, ...child }],
  });
  assert.equal(fatsomaEvent(parent({ url: conflictingUrl }), link)?.kind, "ok");
  assert.equal(fatsomaEvent(parent({ "@context": schema, url: conflictingUrl }), link)?.kind, "not_event");
  assert.equal(fatsomaEvent(show({ "@context": external, "https://schema.org/url": conflictingUrl }), link)?.kind, "not_event");
  const scoped = { ...external, url: { "@context": { "@base": "/e/" } } };
  assert.equal(fatsomaEvent(show({ "@context": scoped, url: "b2he728o" }), link)?.kind, "ok");
  assert.equal(fatsomaEvent(show({ "@context": { ...scoped, ...schema }, url: "b2he728o" }), link)?.kind, "not_event");
});

test("blank URL literals do not match the page or contribute conflicting codes", () => {
  const show = html({ url: link.url });
  for (const [url, context] of [
    [""], [" \t"], [{ "@value": "" }], [{ "@set": [{ "@list": [" \n"] }] }],
    [{ en: ["", " "] }, { url: { "@container": "@language" } }],
  ]) {
    const other = html({ "@context": context, name: "Recommendation", url });
    for (const page of [show + other, other + show]) {
      assert.equal(fatsomaEvent(page, link)?.event?.title, "Example Show", JSON.stringify(url));
    }
    assert.equal(fatsomaEvent('<base href="/e/b2he728o">' + html({ "@context": context, url }), link)?.kind, "ok");
  }
  for (const fields of [{ "@id": "" }, { url: { "@id": "" } }]) {
    const other = html({ name: "Recommendation", ...fields });
    assert.equal(fatsomaEvent(show + other, link)?.kind, "not_event");
    assert.equal(fatsomaEvent('<base href="/e/b2he728o">' + html(fields), link)?.kind, "not_event");
  }
});

test("blank canonical and Open Graph values do not match the HTML base", () => {
  const show = html({ url: link.url });
  const other = html({ name: "Recommendation", url: "/e/b2he728o" });
  for (const hint of ['<link rel="canonical" href=" ">', '<meta property="og:url" content="&#32;">']) {
    const page = '<base href="/e/b2he728o">' + hint + show + other;
    assert.equal(fatsomaEvent(page, link)?.event?.title, "Example Show");
  }
});


test("ignores JSON-LD scripts without a closing tag", () => {
  const complete = html({ url: link.url });
  const incomplete = complete.replace(/<\/script>$/, "");
  assert.equal(fatsomaEvent(incomplete, link), undefined);
  assert.equal(fatsomaEvent(complete, link)?.kind, "ok");
});

test("coalesces compatible partial declarations without hiding conflicts", () => {
  const show = (fields) => `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Example Show", url: link.url, ...fields,
  })}</script>`;
  const complete = show({ startDate: "2026-10-29", location: { name: "East Hall" } });
  const partial = show({});
  const conflictingCode = show({ "@id": "/e/b2he728o" });
  const otherTime = show({ startDate: "2026-10-30", location: { name: "East Hall" } });
  const otherVenue = show({ startDate: "2026-10-29", location: { name: "West Hall" } });
  for (const page of [complete + partial, partial + complete]) {
    const result = fatsomaEvent(page, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, "2026-10-29");
    assert.equal(result.event.venue, "East Hall");
  }
  for (const page of [complete + conflictingCode, conflictingCode + complete,
    complete + partial + otherTime, otherTime + partial + complete,
    complete + partial + otherVenue, otherVenue + partial + complete]) {
    assert.equal(fatsomaEvent(page, link)?.kind, "not_event");
  }
});


test("preserves complementary fields from compatible partial event copies in either order", () => {
  const show = (fields) => `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Example Show", url: link.url, ...fields,
  })}</script>`;
  const date = show({ startDate: "2026-07-01T23:30:00Z" });
  const details = show({
    location: { name: "East Hall", address: { addressCountry: "GB" } },
    organizer: { name: "Example Organizer" },
    offers: { priceCurrency: "GBP", price: "10" },
  });
  for (const page of [date + details, details + date]) {
    const result = fatsomaEvent(page, link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, "2026-07-02");
    assert.equal(result.event.venue, "East Hall");
  }
});
