import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PROVIDERS,
  isRestrictedEvent,
  manualFallback,
  restrictedNonEventRefusal,
} from "../src/customer/studio/research/access.ts";

test("BookMyShow listings need a direct event link, even with an event ID in the query", (t) => {
  const provider = PROVIDERS.find(({ id }) => id === "bookmyshow");
  const { hosts } = provider;
  t.after(() => { provider.hosts = hosts; });
  provider.hosts = ["bookmyshow.example"];

  const origin = "https://bookmyshow.example";
  for (const path of ["/explore/events-in-sample-city", "/events/weekend-shows?eventId=ET00000001"]) {
    const listing = new URL(path, origin);
    assert.equal(isRestrictedEvent(listing), false, path);
    assert.match(restrictedNonEventRefusal(listing), /BookMyShow live event.*listing page/i, path);
  }

  const event = new URL("/events/weekend-shows/ET00000001", origin);
  assert.equal(isRestrictedEvent(event), true);
  assert.equal(restrictedNonEventRefusal(event), undefined);
  assert.deepEqual(manualFallback(event), {
    kind: "manual_event",
    provider: "bookmyshow",
    url: event.href,
    title: "weekend shows",
  });
});
