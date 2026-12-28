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

const { fientaEvent, parseFientaUrl, FIENTA_NOT_EVENT_MESSAGE } = await import("../src/customer/studio/research/fienta.ts");
const link = parseFientaUrl("https://fienta.com/featured");
const html = (head = "") => `<!doctype html><html><head>${head}</head><body>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"Featured event","startDate":"2027-03-01T12:00:00+02:00"}</script>
</body></html>`;

test("refuses non-event canonicals before mapping a featured event", () => {
  for (const tag of [
    '<link href="/o/3147" rel="canonical">',
    '<link rel="canonical" href="../help/organisers">',
    '<link rel="canonical" href="/">',
    '<LINK HREF="https://www.fienta.com/pricing?x=1&amp;y=2" REL="alternate canonical">',
    '<link href=/help rel=canonical>',
  ]) {
    assert.deepEqual(fientaEvent(html(tag), link), { kind: "not_event", message: FIENTA_NOT_EVENT_MESSAGE }, tag);
  }
});

test("accepts events with a relative event canonical or no canonical", () => {
  for (const tag of ['<link href="./another-event" rel="canonical">', ""]) {
    assert.equal(fientaEvent(html(tag), link)?.kind, "ok", tag);
  }
});

test("ignores commented examples and unrelated attributes or raw text", () => {
  for (const tag of [
    '<!-- <link rel="canonical" href="/"> -->',
    '<link data-rel="canonical" href="/">',
    '<link rel="canonical" data-href="/">',
    '<link rel="alternate" href="/" title="rel=canonical">',
    '<script>const example = \'<link rel="canonical" href="/">\';</script>',
    '<style>/* <link rel="canonical" href="/"> */</style>',
  ]) {
    assert.equal(fientaEvent(html(tag), link)?.kind, "ok", tag);
  }
});

test("ignores inert template contents and iframe or other raw-text examples", () => {
  for (const tag of [
    '<template><link href="/" rel="canonical"></template>',
    '<template><template><link href="/" rel="canonical"></template></template>',
    '<iframe><link href="/" rel="canonical"></iframe>',
    '<xmp><link href="/" rel="canonical"></xmp>',
    '<noembed><link href="/" rel="canonical"></noembed>',
    '<noframes><link href="/" rel="canonical"></noframes>',
  ]) {
    assert.equal(fientaEvent(html(`${tag}<link href="/real-event" rel="canonical">`), link)?.kind, "ok", tag);
    assert.deepEqual(fientaEvent(html(`${tag}<link href="/help" rel="canonical">`), link),
      { kind: "not_event", message: FIENTA_NOT_EVENT_MESSAGE }, tag);
  }
});
