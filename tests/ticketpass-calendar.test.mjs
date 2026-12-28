import assert from "node:assert/strict";
import { test } from "node:test";
import "./analytics-hooks.mjs";

const { parseTicketpassUrl, ticketpassEvent } = await import("../src/customer/studio/research/ticketpass.ts");
const link = parseTicketpassUrl("https://ticketpass.org/event/synthetic-london-show");
assert.equal(link?.kind, "event");

// These are synthetic inputs, not recordings of Ticketpass pages.
const eventHtml = (fields) => `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Event",
  name: "Synthetic London Show",
  ...fields,
})}</script>`;

for (const [description, startDate, expected, label] of [
  ["summer UTC crosses midnight", "2027-07-10T23:30:00Z", "2027-07-11", "11 Jul 2027"],
  ["winter UTC stays on the same date", "2027-01-10T23:30:00Z", "2027-01-10", "10 Jan 2027"],
  ["compact positive zero offset", "2027-07-10T23:30:00+0000", "2027-07-11", "11 Jul 2027"],
  ["compact negative zero offset", "2027-07-10T23:30:00-0000", "2027-07-11", "11 Jul 2027"],
  ["explicit summer local offset", "2027-07-10T23:30:00+01:00", "2027-07-10", "10 Jul 2027"],
  ["explicit nonzero negative offset", "2027-01-10T23:30:00-05:00", "2027-01-11", "11 Jan 2027"],
  ["compact positive offset crosses to the previous day", "2027-01-10T00:30:00+0530", "2027-01-09", "9 Jan 2027"],
  ["offset-free datetime", "2027-07-10T23:30:00", "2027-07-10", "10 Jul 2027"],
  ["date only", "2027-07-10", "2027-07-10", "10 Jul 2027"],
]) {
  test(`Ticketpass calendar: ${description}`, () => {
    const result = ticketpassEvent(eventHtml({ startDate }), link);
    assert.equal(result?.kind, "ok");
    assert.equal(result.event.dateISO, expected);
    const dates = result.event.facts.filter((fact) => fact.id === "date");
    assert.equal(dates.length, 1);
    assert.equal(dates[0].value, expected);
    assert.equal(dates[0].label, label);
    assert.equal(dates[0].kept, true);
    assert.equal(dates[0].source, "Ticketpass");
  });
}

for (const [description, startDate, endDate, expectedRange] of [
  ["end on a later London day", "2027-07-10T20:00:00Z", "2027-07-10T23:30:00Z", {
    value: "2027-07-10 – 2027-07-11", label: "10 Jul 2027 – 11 Jul 2027",
  }],
  ["offset end on a later London day", "2027-07-10T20:00:00+01:00", "2027-07-10T22:30:00-02:00", {
    value: "2027-07-10 – 2027-07-11", label: "10 Jul 2027 – 11 Jul 2027",
  }],
  ["end on the same London day", "2027-07-10T23:30:00Z", "2027-07-11T01:00:00Z", null],
]) {
  test(`Ticketpass calendar: ${description}`, () => {
    const result = ticketpassEvent(eventHtml({ startDate, endDate }), link);
    assert.equal(result?.kind, "ok");
    const ranges = result.event.facts.filter((fact) => fact.id === "date_range");
    if (expectedRange) {
      assert.equal(result.event.dateISO, "2027-07-10");
      assert.equal(ranges.length, 1);
      assert.equal(ranges[0].value, expectedRange.value);
      assert.equal(ranges[0].label, expectedRange.label);
    } else {
      assert.equal(result.event.dateISO, "2027-07-11");
      assert.deepEqual(ranges, []);
    }
  });
}

test("Ticketpass calendar: impossible dates and undated marketing titles do not make dated stubs", () => {
  for (const html of [
    eventHtml({ startDate: "2027-02-30T23:30:00Z" }),
    "<html><head><title>Ticketpass - The Ethical Ticketing Platform for Events</title></head></html>",
  ]) {
    const result = ticketpassEvent(html, link);
    assert.equal(result?.kind, "access_restricted");
    assert.equal(result.event, undefined);
  }
});
