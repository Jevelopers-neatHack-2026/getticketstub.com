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

const { parseWeezeventUrl, weezeventEvent } = await import("../src/customer/studio/research/weezevent.ts");
const link = parseWeezeventUrl("https://my.weezevent.com/REIMS2026");
const event = `<script type="application/ld+json">${JSON.stringify({
  "@type": "Event", name: "A dated event", startDate: "2026-09-27T09:00:00+02:00",
  organizer: { "@type": "Organization", url: "https://weezevent.com/fr/" },
})}</script>`;
const check = (hints) => weezeventEvent(`${hints}${event}`, link)?.kind;

test("refuses every contradictory active Weezevent page declaration", () => {
  for (const hints of [
    '<link rel="canonical" href="https://weezevent.com/fr/">',
    '<meta property="og:url" content="https://www.weezevent.com/">',
    '<link href="/_static/app.css" rel="canonical">',
    '<meta content="/other-event?utm_source=mail" property="og:url">',
    '<link rel="canonical" href="/REIMS2026"><meta property="og:url" content="/other-event">',
    '<meta property="og:url" content="/REIMS2026"><meta property="og:url" content="/other-event">',
    '<link rel="alternate canonical" href="//app.weezevent.com/login">',
  ]) assert.equal(check(hints), "not_event", hints);
});

test("refuses unsupported Weezevent identities even when the URL cannot be fetched", () => {
  for (const hints of [
    '<link rel="canonical" href="https://weezevent.com:8443/fr/">',
    '<base href="https://my.weezevent.com:8443/"><meta property="og:url" content="/other-event">',
    '<meta property="og:url" content="http://guest@my.weezevent.com/REIMS2026">',
    '<base href="https://guest@app.weezevent.com/"><link rel="canonical" href="login">',
  ]) assert.equal(check(hints), "not_event", hints);

  assert.equal(parseWeezeventUrl("https://my.weezevent.com:8443/REIMS2026"), undefined);
  assert.equal(parseWeezeventUrl("https://guest@my.weezevent.com/REIMS2026"), undefined);
  assert.equal(check('<link rel="canonical" href="https://my.weezevent.com.example.org:8443/other">'), "ok");
  assert.equal(check('<meta property="og:url" content="ftp://my.weezevent.com/other">'), "ok");
});

test("recognizes a DNS root dot in resolved Weezevent page identities", () => {
  for (const hints of [
    '<link rel="canonical" href="https://my.weezevent.com./other-event">',
    '<link rel="canonical" href="https://weezevent.com./fr/">',
    '<base href="https://my.weezevent.com./"><meta property="og:url" content="other-event">',
  ]) assert.equal(check(hints), "not_event", hints);
  assert.equal(check('<link rel="canonical" href="https://my.weezevent.com./REIMS2026">'), "ok");
});

test("accepts matching, absent, commented and unrelated hints and organizer links", () => {
  for (const hints of [
    '',
    '<link href="/reims2026/?utm_source=mail&amp;ref=x#details" rel="canonical">',
    '<meta content="https://MY.WEEZEVENT.COM/ReImS2026?ref=mail" property="og:url">',
    '<!-- <link rel="canonical" href="/other-event"> --><link rel="canonical" href="/REIMS2026">',
    '<a href="https://weezevent.com/">Organizer</a>',
    '<link rel="alternate" href="/other-event"><meta name="description" content="/other-event">',
    '<link rel="canonical" href="https://example.org/organizer">',
    '<script>const sample = \'<link rel="canonical" href="/other-event">\';</script>',
  ]) assert.equal(check(hints), "ok", hints);
});


test("ignores declarations embedded in quoted attributes", () => {
  for (const hints of [
    `<div data-preview='<link rel="canonical" href="/other-event">'></div>`,
    `<div title='> <meta property="og:url" content="/other-event">'></div>`,
    `<div data-preview='<base href="https://weezevent.com/fr/"></div>'></div><link rel="canonical" href="/REIMS2026">`,
    `<script data-example=">">const sample = '<link rel="canonical" href="/other-event">';</script>`,
  ]) assert.equal(check(hints), "ok", hints);
});

test("resolves relative page declarations using the first active base href", () => {
  for (const hints of [
    '<base href="https://weezevent.com/fr/"><link rel="canonical" href="REIMS2026">',
    '<link rel="canonical" href="REIMS2026"><base href="https://weezevent.com/fr/">',
    '<base href="https://weezevent.com/fr/"><meta property="og:url" content="REIMS2026">',
    '<base href="https://weezevent.com/fr/"><base href="https://my.weezevent.com/"><link rel="canonical" href="REIMS2026">',
  ]) assert.equal(check(hints), "not_event", hints);
  for (const hints of [
    '<base href="https://my.weezevent.com/"><base href="https://weezevent.com/fr/"><link rel="canonical" href="REIMS2026">',
    '<!-- <base href="https://weezevent.com/fr/"> --><link rel="canonical" href="REIMS2026">',
    '<base href="http://[invalid"><base href="https://weezevent.com/fr/"><link rel="canonical" href="REIMS2026">',
    '<base href="/"><link rel="canonical" href="REIMS2026">',
  ]) assert.equal(check(hints), "ok", hints);
});

test("ignores identity-like text in title and nested templates", () => {
  for (const hints of [
    "<title>Example <link rel='canonical' href='/other'></title>",
    "<template><template></template><meta property='og:url' content='/other'></template>",
  ]) assert.equal(check(hints), "ok", hints);
});

test("decodes named character references in identity attributes", () => {
  assert.equal(check("<meta property='og&colon;url' content='/other'>"), "not_event");
});

test("resolves empty canonical href against the active base", () => {
  assert.equal(check("<base href='https://my.weezevent.com/other'><link rel='canonical' href=''>"), "not_event");
  assert.equal(check("<base href='https://my.weezevent.com/other'><link rel='canonical'>"), "ok");
});

test("matches og:url anywhere in a decoded HTML whitespace-separated property list", () => {
  for (const property of ["og:url schema:url", " og:url ", "schema:url&#9;OG&colon;URL&#12;other"]) {
    assert.equal(check(`<meta property="${property}" content="/other-event">`), "not_event", property);
  }
});

test("non-breaking spaces do not separate identity tokens", () => {
  assert.equal(check('<link rel="alternate&nbsp;canonical" href="/other-event">'), "ok");
  assert.equal(check('<meta property="og:url&nbsp;other" content="/other-event">'), "ok");
});

for (const href of ["data:text/plain,example", "JavaScript:void(0)"]) {
  test(`falls back to the document URL and ignores later bases after ${href}`, () => {
    const bases = `<base href="${href}"><base href="https://example.org/">`;
    assert.equal(check(`${bases}<link rel="canonical" href="/other-event">`), "not_event");
    assert.equal(check(`${bases}<meta property="og:url" content="/other-event">`), "not_event");
    assert.equal(check(`${bases}<link rel="canonical" href="/REIMS2026">`), "ok");
  });
}

test("ignores SVG declarations while traversing active HTML descendants", () => {
  assert.equal(check('<link rel="canonical" href="/other"><svg><metadata><base href="https://example.org/"/></metadata></svg>'), "not_event");
  assert.equal(check('<svg><metadata><link rel="canonical" href="/other"/></metadata></svg>'), "ok");
  assert.equal(check('<svg><foreignObject><link rel="canonical" href="/other"></foreignObject></svg>'), "not_event");
});

test("compares percent-encoded slug characters without accepting encoded separators", () => {
  for (const hint of [
    '<link rel="canonical" href="/%52EIMS%32%30%32%36">',
    '<meta property="og:url" content="/%72eims2026?tracking=1">',
  ]) assert.equal(check(hint), "ok", hint);
  for (const hint of [
    '<link rel="canonical" href="/%4fTHER">',
    '<meta property="og:url" content="/REIMS2026%2fother">',
    '<link rel="canonical" href="/REIMS2026%5cother">',
    '<link rel="canonical" href="/REIMS2026%00">',
    '<link rel="canonical" href="/REIMS2026%zz">',
  ]) assert.equal(check(hint), "not_event", hint);
  const otherLink = parseWeezeventUrl("https://my.weezevent.com/event-name_1");
  assert.equal(weezeventEvent(`<link rel="canonical" href="/event%2dname%5F1">${event}`, otherLink)?.kind, "ok");
  assert.equal(weezeventEvent(`<link rel="canonical" href="/%61pi">${event}`, otherLink)?.kind, "not_event");
});
