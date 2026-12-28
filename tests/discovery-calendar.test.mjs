import assert from "node:assert/strict";
import { test } from "node:test";
import { mapDiscoveryEvent } from "../src/customer/studio/research/ticketmaster.ts";
import { buildEventIntelligencePackage } from "../src/customer/studio/research/ticketmasterPackage.ts";

const sourceUrl = "https://example.com/event";
function mapped(start) {
  return mapDiscoveryEvent({ name: "A show", dates: { start }, _embedded: { venues: [{ name: "The venue" }] } }, { sourceUrl });
}
function checkPending(result, key) {
  const fact = result.event.facts.find((f) => f.id === key);
  assert.equal(fact.provenance, "pending");
  assert.equal(fact.value, "Not known yet");
  assert.equal(result.event.title, "A show");
  assert.equal(result.event.venue, "The venue");
  const pkg = buildEventIntelligencePackage({ fields: result.fields, eventId: "sample", sourceUrl, retrievedAt: "2026-01-01T00:00:00Z", rawText: "{}", matchedBy: "id" });
  const entry = pkg.facts.find((f) => f.key === (key === "date" ? "event_date" : "event_start_time"));
  assert.equal(entry.status, "unknown");
  assert.equal(Object.hasOwn(entry, "value"), false);
}

test("calendar dates respect Gregorian leap years and month boundaries", () => {
  for (const date of ["2024-02-29", "2000-02-29", "2026-04-30", "2026-01-31", "2026-12-31"]) {
    const result = mapped({ localDate: date });
    assert.equal(result.fields.dateISO, date);
    assert.equal(result.fields.dateTbd, false);
  }
  for (const date of ["2025-02-29", "1900-02-29", "2024-02-30", "2026-04-31", "2026-06-31", "2026-13-01", "2026-00-01", "2026-01-00", "2026-1-01", "2026-01-01junk"]) {
    const result = mapped({ localDate: date });
    assert.equal(result.fields.dateISO, undefined, date);
    assert.equal(result.fields.dateTbd, true, date);
    checkPending(result, "date");
  }
});

test("clock strings must be complete and within range", () => {
  for (const time of ["00:00", "00:00:00", "23:59:59", "12:30"]) {
    assert.equal(mapped({ localTime: time }).fields.time, time);
  }
  for (const time of ["24:00", "12:60", "12:30:60", "12:30junk", "12:30:00Z", "12:30:00.5", "12:30:", "1:30", "-1:00"]) {
    const result = mapped({ localTime: time });
    assert.equal(result.fields.time, undefined, time);
    assert.equal(result.fields.timeTba, true, time);
    checkPending(result, "time");
  }
});

test("clock objects validate numeric components while retaining midnight and omitted minutes", () => {
  for (const [time, expected] of [[{ hourOfDay: 0 }, "00:00:00"], [{ hourOfDay: 23, minuteOfHour: 59 }, "23:59:00"]]) {
    assert.equal(mapped({ localTime: time }).fields.time, expected);
  }
  for (const time of [{}, { hourOfDay: 24 }, { hourOfDay: -1 }, { hourOfDay: 1.5 }, { hourOfDay: 2, minuteOfHour: 60 }, { hourOfDay: 2, minuteOfHour: -1 }, { hourOfDay: 2, minuteOfHour: 1.5 }, { hourOfDay: 2, minuteOfHour: null }, { hourOfDay: NaN }, { hourOfDay: Infinity }]) {
    const result = mapped({ localTime: time });
    assert.equal(result.fields.time, undefined, JSON.stringify(time));
    checkPending(result, "time");
  }
});

test("absence and date/time uncertainty flags stay pending", () => {
  const absent = mapped({});
  checkPending(absent, "date");
  checkPending(absent, "time");
  for (const flag of ["dateTBA", "dateTBD"]) checkPending(mapped({ localDate: "2024-02-29", [flag]: true }), "date");
  for (const flag of ["timeTBA", "noSpecificTime"]) checkPending(mapped({ localTime: "00:00", [flag]: true }), "time");
});
