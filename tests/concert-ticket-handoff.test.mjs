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

const { parseSongkickUrl, songkickEvent } = await import("../src/customer/studio/research/songkick.ts");
const { parseBandsintownUrl, bandsintownEvent } = await import("../src/customer/studio/research/bandsintown.ts");

const providers = [
  { name: "Songkick", url: "https://www.songkick.com/concerts/12345-synthetic-show", parse: parseSongkickUrl, extract: songkickEvent },
  { name: "Bandsintown", url: "https://www.bandsintown.com/e/12345-synthetic-show", parse: parseBandsintownUrl, extract: bandsintownEvent },
];

const ticketmaster = "https://www.ticketmaster.com/event/ABC123";
const eventbrite = "https://www.eventbrite.com/e/synthetic-show-12345";
const dice = "https://dice.fm/event/synthetic-show";
const tracked = (url) => `${url}?utm_source=test&ref=listing#tickets`;

function page(provider, fields, body = "") {
  const event = {
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    name: "Synthetic Show",
    startDate: "2027-06-15T19:00:00-04:00",
    url: provider.url,
    ...fields,
  };
  return `<html><head><script type="application/ld+json">${JSON.stringify(event)}</script></head><body>${body}</body></html>`;
}

function extract(provider, html) {
  const link = provider.parse(provider.url);
  assert.equal(link?.kind, "event");
  const result = provider.extract(html, link);
  assert.equal(result?.kind, "ok");
  const event = result.event;
  const sourceUrl = provider.name === "Songkick" ? link.url : link.canonicalUrl;
  assert.equal(event.title, "Synthetic Show");
  assert.equal(event.sourceUrl, sourceUrl);
  assert.equal(event.dateISO, "2027-06-15");
  const date = event.facts.find((fact) => fact.id === "date");
  assert.equal(date?.value, "2027-06-15");
  assert.equal(date?.source, provider.name);
  assert.equal(date?.sourceUrl, sourceUrl);
  return event.facts.filter((fact) => fact.id === "ticketer");
}

function assertTicketer(facts, provider, label, url) {
  assert.equal(facts.length, 1);
  assert.equal(facts[0].label, `Tickets on ${label}`);
  assert.equal(facts[0].source, provider.name);
  assert.equal(facts[0].value, url);
  assert.equal(facts[0].sourceUrl, url);
}

for (const provider of providers) {
  test(`${provider.name}: first supported offer wins over later offers, sameAs and anchors`, () => {
    const html = page(provider, {
      offers: [
        { url: provider.url },
        { url: "https://unsupported.example/tickets" },
        { url: tracked(ticketmaster) },
        { url: tracked(eventbrite) },
      ],
      sameAs: [tracked(dice), tracked(eventbrite)],
    }, `<a href="${tracked(eventbrite)}">Tickets</a>`);
    assertTicketer(extract(provider, html), provider, "Ticketmaster", ticketmaster);
  });

  test(`${provider.name}: first supported sameAs wins when offers are ineligible`, () => {
    const html = page(provider, {
      offers: [{ url: provider.url }, { url: "https://unsupported.example/tickets" }],
      sameAs: [provider.url, tracked(eventbrite), tracked(ticketmaster)],
    }, `<a href="${tracked(dice)}">Tickets</a>`);
    assertTicketer(extract(provider, html), provider, "Eventbrite", eventbrite);
  });

  test(`${provider.name}: ignores commented anchor and uses first visible supported anchor`, () => {
    const html = page(provider, {
      offers: [{ url: provider.url }, { url: "https://unsupported.example/tickets" }],
      sameAs: [provider.url],
    }, `<!-- <a href="${tracked(ticketmaster)}">Old tickets</a> -->
      <a href="https://unsupported.example/tickets">Other</a>
      <a href="${tracked(dice)}">Tickets</a>
      <a href="${tracked(eventbrite)}">More tickets</a>`);
    assertTicketer(extract(provider, html), provider, "DICE", dice);
  });

  test(`${provider.name}: no eligible destination produces no ticketer fact`, () => {
    const html = page(provider, {
      offers: [{ url: provider.url }, { url: "https://unsupported.example/tickets" }],
      sameAs: [provider.url, "https://unsupported.example/event"],
    }, `<a href="${provider.url}">Event</a><a href="https://unsupported.example/tickets">Tickets</a>`);
    assert.deepEqual(extract(provider, html), []);
  });
}
