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

const { mapSchemaOrgEvent } = await import("../src/customer/studio/research/adapters/schemaOrg.ts");
const map = (fields, options = {}) => mapSchemaOrgEvent({ name: "Event", ...fields }, {
  sourceName: "Test", canonicalUrl: "https://example.com/event", extractDoors: true, ...options,
});
const doors = (event) => event.facts.find((fact) => fact.id === "doors")?.value;

test("UTC instants use the venue clock in summer, winter and across midnight", () => {
  for (const [startDate, timeZone, date, time] of [
    ["2026-07-17T23:30:00Z", "Europe/Paris", "2026-07-18", "01:30"],
    ["2026-01-17T23:30:00+00:00", "Europe/Paris", "2026-01-18", "00:30"],
    ["2026-07-18T02:15:00-0000", "America/New_York", "2026-07-17", "22:15"],
    ["2026-07-17T23:30+0000", "Europe/Paris", "2026-07-18", "01:30"],
  ]) {
    const event = map({ startDate }, { timeZone });
    assert.equal(event.dateISO, date);
    assert.equal(doors(event), time);
  }
});

test("doorTime takes precedence and explicit nonzero offsets and local times stay on their wall clock", () => {
  for (const doorTime of ["2026-07-17T19:45:00+02:00", "2026-07-17T19:45:30-0400", "2026-07-17T19:45"]) {
    assert.equal(doors(map({ startDate: "2026-07-17T23:00:00Z", doorTime }, { timeZone: "Europe/Paris" })), "19:45");
  }
  assert.equal(doors(map({ startDate: "2026-07-17T20:00:00Z", doorTime: "2026-07-17T18:00:00Z" }, { timeZone: "Europe/Paris" })), "20:00");
});

test("invalid date-times never emit a clock and invalid doorTime falls back to startDate", () => {
  for (const value of ["2026-02-29T12:00:00Z", "2026-13-01T12:00", "2026-04-31T12:00", "2026-07-17T24:00", "2026-07-17T12:60", "2026-07-17T12:00:60", "2026-07-17T12:00+24:00", "junkT12:00", "2026-07-17T12:00junk", "2026-07-17", null]) {
    assert.equal(doors(map({ startDate: value })), undefined, String(value));
    assert.equal(doors(map({ doorTime: value, startDate: "2026-07-17T17:30" })), "17:30", String(value));
  }
  assert.equal(doors(map({ startDate: "2028-02-29T12:00" })), "12:00");
});

test("missing or invalid time zone falls back to the UTC clock, and extraction can be disabled", () => {
  const fields = { startDate: "2026-07-17T23:00:00Z" };
  assert.equal(doors(map(fields)), "23:00");
  assert.equal(doors(map(fields, { timeZone: "Invalid/Zone" })), "23:00");
  assert.equal(doors(map(fields, { extractDoors: false, timeZone: "Europe/Paris" })), undefined);
});

test("UTC confirmation withholds unresolved door clocks even when the start date is local", () => {
  const options = { uncertainUtcDateAlternatives: true };
  for (const suffix of ["Z", "+00:00", "-0000"]) {
    const utc = `2026-07-17T23:00:00${suffix}`;
    const start = map({ startDate: utc }, { ...options, timeZone: "Invalid/Zone" });
    assert.equal(doors(start), undefined);
    assert.equal(start.facts.find((fact) => fact.id === "date").kept, undefined);
    assert.equal(doors(map({ doorTime: utc, startDate: "2026-07-18T01:30" }, options)), undefined);
    assert.equal(doors(map({ doorTime: "2026-07-18T01:30", startDate: utc }, options)), "01:30");
  }
});
