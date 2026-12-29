import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTicketmasterUrl } from "../src/customer/studio/research/ticketmaster.ts";

const cases = [
  {
    host: "universe.com",
    prefix: "/events/",
    suffix: "-tickets-ABCD1",
    platform: "universe",
    canonicalHost: "www.universe.com",
  },
  {
    host: "www.frontgatetickets.com",
    prefix: "/events/",
    suffix: "",
    platform: "frontgate",
    canonicalHost: "www.frontgatetickets.com",
  },
  {
    host: "festival.frontgatetickets.com",
    prefix: "/event/",
    suffix: "",
    platform: "frontgate",
    canonicalHost: "festival.frontgatetickets.com",
  },
];

for (const provider of cases) {
  for (const [invalid, valid, keyword] of [
    ["summer%-2026-11-14", "summer%20show-2026-11-14", "summer show"],
    ["caf%C3-2026-11-14", "caf%C3%A9-2026-11-14", "café"],
  ]) {
    test(`${provider.host}: reject ${invalid} and preserve valid encoded slug`, () => {
      const makeUrl = (slug) => `https://${provider.host}${provider.prefix}${slug}${provider.suffix}?utm_source=ad&fbclid=abc&keep=yes`;
      for (const wrap of [(url) => url, (url) => new URL(url)]) {
        assert.equal(parseTicketmasterUrl(wrap(makeUrl(invalid))), undefined);
        const parsed = parseTicketmasterUrl(wrap(makeUrl(valid)));
        assert.equal(parsed?.platform, provider.platform);
        assert.equal(parsed?.discoverySource, provider.platform);
        assert.equal(parsed?.keyword, keyword);
        assert.equal(parsed?.date, "2026-11-14");
        assert.equal(parsed?.url, `https://${provider.canonicalHost}${provider.prefix}${valid}${provider.suffix}?keep=yes`);
      }
    });
  }
}

test("ordinary FrontGate storefronts retain their keyword and clean URL", () => {
  for (const input of ["https://summer-fest.frontgatetickets.com/?utm_campaign=x&keep=yes", new URL("https://summer-fest.frontgatetickets.com/?utm_campaign=x&keep=yes")]) {
    const parsed = parseTicketmasterUrl(input);
    assert.equal(parsed?.discoverySource, "frontgate");
    assert.equal(parsed?.keyword, "summer fest");
    assert.equal(parsed?.url, "https://summer-fest.frontgatetickets.com/?keep=yes");
  }
});

test("Universe parsing keeps non-tracking query parameters and fragments", () => {
  const parsed = parseTicketmasterUrl("https://universe.com/events/show-tickets-ABCD1?keep=one&keep=two&utm_source=ad#details");
  assert.equal(parsed?.url, "https://www.universe.com/events/show-tickets-ABCD1?keep=one&keep=two#details");
});
