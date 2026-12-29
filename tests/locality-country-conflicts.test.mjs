import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../dates" && context.parentURL?.endsWith("/timezones.ts")) {
      return { url: new URL("../dates.ts", context.parentURL).href, shortCircuit: true };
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

const { resolveEventTimeZone } = await import("../src/customer/studio/research/adapters/timezones.ts");
const { localCalendarDate } = await import("../src/customer/studio/research/dates.ts");

test("country and region evidence never becomes a different country's code", () => {
  assert.equal(resolveEventTimeZone({ country: "US", region: "DE" }), "America/New_York");
  assert.equal(resolveEventTimeZone({ country: "United States", region: "Delaware" }), "America/New_York");
  assert.equal(resolveEventTimeZone({ country: "CA", city: "London" }), undefined);
  assert.equal(resolveEventTimeZone({ country: "CA", region: "London" }), undefined);
  assert.equal(resolveEventTimeZone({ country: "US", city: "Berlin" }), undefined);
  assert.equal(resolveEventTimeZone({ country: "ZZ", city: "London" }), undefined);
  assert.equal(resolveEventTimeZone({ country: "London" }), undefined);
  assert.equal(resolveEventTimeZone({ region: "FR" }), undefined);
});

test("matching localities, supported regions, and country defaults remain available", () => {
  assert.equal(resolveEventTimeZone({ country: " gb ", city: " london " }), "Europe/London");
  assert.equal(resolveEventTimeZone({ city: "London" }), "Europe/London");
  assert.equal(resolveEventTimeZone({ country: "France", city: "Reims" }), "Europe/Paris");
  assert.equal(resolveEventTimeZone({ country: "FR", city: "London" }), undefined);
  assert.equal(resolveEventTimeZone({ country: "AU", region: "WA" }), undefined);
  assert.equal(resolveEventTimeZone({ country: "US", region: "WA" }), "America/Los_Angeles");
  assert.equal(resolveEventTimeZone({ country: "CA", city: "Toronto" }), "America/Toronto");
});

test("valid explicit zones override conflicting address evidence and preserve local dates", () => {
  const zone = resolveEventTimeZone({ explicit: "America/Toronto", country: "GB", city: "London" });
  assert.equal(zone, "America/Toronto");
  assert.equal(localCalendarDate("2026-07-18T02:00:00Z", zone), "2026-07-17");
  assert.equal(resolveEventTimeZone({ explicit: "not/a-zone", country: "GB", city: "London" }), "Europe/London");
});

test("full country names resolve their supported cities and local dates", () => {
  for (const [country, city, expected] of [
    ["Germany", "Berlin", "Europe/Berlin"],
    ["Japan", "Tokyo", "Asia/Tokyo"],
    ["South Korea", "Seoul", "Asia/Seoul"],
  ]) {
    assert.equal(resolveEventTimeZone({ country, city }), expected);
    assert.equal(resolveEventTimeZone({ country }), expected);
  }
  const zone = resolveEventTimeZone({ country: "Germany", city: "Berlin" });
  assert.equal(localCalendarDate("2026-07-18T22:30:00Z", zone), "2026-07-19");
});


test("US localities require state evidence across midnight", () => {
  const country = " United States of America ";
  const city = "Los Angeles";
  assert.equal(resolveEventTimeZone({ country, city }), undefined);
  assert.equal(resolveEventTimeZone({ city }), undefined);
  assert.equal(resolveEventTimeZone({ city, region: "DE" }), undefined);
  const zone = resolveEventTimeZone({ country, city, region: "California" });
  assert.equal(zone, "America/Los_Angeles");
  assert.equal(localCalendarDate("2026-07-18T02:00:00Z", zone), "2026-07-17");
  assert.equal(resolveEventTimeZone({ country: "United States of America", region: "Delaware" }), "America/New_York");
});

test("Brazil needs a supported locality or explicit zone", () => {
  for (const country of ["BR", "Brazil"]) {
    assert.equal(resolveEventTimeZone({ country }), undefined);
    assert.equal(resolveEventTimeZone({ country, city: "Manaus" }), undefined);
    assert.equal(resolveEventTimeZone({ country, city: "Rio de Janeiro" }), "America/Sao_Paulo");
    assert.equal(resolveEventTimeZone({ country, city: "Manaus", explicit: "America/Manaus" }), "America/Manaus");
  }
});

test("three-letter country codes resolve supported localities", () => {
  for (const [country, city, zone] of [
    ["CAN", "Toronto", "America/Toronto"],
    ["NZL", "Auckland", "Pacific/Auckland"],
    ["AUS", "Melbourne", "Australia/Melbourne"],
    [" gbr ", "London", "Europe/London"],
    ["DEU", "Berlin", "Europe/Berlin"],
    ["FRA", "Reims", "Europe/Paris"],
    ["BRA", "Rio", "America/Sao_Paulo"],
    ["KOR", "Seoul", "Asia/Seoul"],
    ["JPN", "Tokyo", "Asia/Tokyo"],
    ["IND", "Mumbai", "Asia/Kolkata"],
    ["ARE", "Dubai", "Asia/Dubai"],
  ]) {
    assert.equal(resolveEventTimeZone({ country, city }), zone, country);
  }
  assert.equal(resolveEventTimeZone({ country: "USA", city: "Seattle", region: "WA" }), "America/Los_Angeles");
  assert.equal(resolveEventTimeZone({ country: "CAN", city: "London" }), undefined);
});

test("Australia needs a supported region, locality or explicit zone", () => {
  for (const country of ["AU", "Australia", "AUS"]) {
    assert.equal(resolveEventTimeZone({ country }), undefined);
    assert.equal(resolveEventTimeZone({ country, city: "Perth" }), undefined);
    assert.equal(resolveEventTimeZone({ country, region: "WA" }), undefined);
    assert.equal(resolveEventTimeZone({ country, city: "Sydney" }), "Australia/Sydney");
    assert.equal(resolveEventTimeZone({ country, explicit: "Australia/Perth" }), "Australia/Perth");
  }
});

test("Australian split zones require known localities", () => {
  for (const country of ["AU", "AUS", "Australia"]) {
    for (const [region, city, zone] of [
      ["NSW", "Broken Hill", "Australia/Broken_Hill"],
      ["New South Wales", "Lord Howe Island", "Australia/Lord_Howe"],
      ["WA", "Eucla", "Australia/Eucla"],
    ]) {
      assert.equal(resolveEventTimeZone({ country, region, city }), zone);
    }
  }
  assert.equal(resolveEventTimeZone({ country: "US", region: "WA", city: "Eucla" }), "America/Los_Angeles");
  assert.equal(resolveEventTimeZone({ country: "AUS", region: "NSW", city: "Broken Hill", explicit: "UTC" }), "UTC");
});

test("Chatham Islands venue evidence resolves the local zone", () => {
  for (const country of ["NZ", "NZL", "New Zealand"]) {
    assert.equal(resolveEventTimeZone({ country, region: " Chatham Islands ", city: "Waitangi" }), "Pacific/Chatham");
  }
  assert.equal(resolveEventTimeZone({ country: "NZL", region: "Chatham Islands", explicit: "UTC" }), "UTC");
  assert.equal(resolveEventTimeZone({ country: "US", region: "Chatham Islands" }), undefined);
});

test("DE needs US evidence to override a known foreign city", () => {
  assert.equal(resolveEventTimeZone({ region: " de ", city: "Berlin" }), "Europe/Berlin");
  assert.equal(resolveEventTimeZone({ region: "DE", city: "Toronto" }), "America/Toronto");
  assert.equal(resolveEventTimeZone({ country: "USA", region: "DE", city: "Berlin" }), "America/New_York");
});

test("split US states require a matching city or explicit zone", () => {
  for (const country of ["US", "USA", "United States", "United States of America", undefined]) {
    for (const region of ["TX", "Texas"]) {
      assert.equal(resolveEventTimeZone({ country, region, city: "El Paso" }), "America/Denver");
      assert.equal(resolveEventTimeZone({ country, region, city: "Austin" }), "America/Chicago");
      assert.equal(resolveEventTimeZone({ country, region, explicit: "UTC" }), "UTC");
    }
    for (const region of ["TX", "Texas", "FL", "Florida", "OR", "Oregon", "NV", "Nevada", "AZ", "Arizona", "TN", "MI", "AK"]) {
      assert.equal(resolveEventTimeZone({ country, region }), undefined, region);
      assert.equal(resolveEventTimeZone({ country, region, city: "Denver" }), undefined, region);
    }
  }
  assert.equal(resolveEventTimeZone({ country: "CA", region: "TX", city: "El Paso" }), undefined);
});

test("city and state together identify the zone in formerly defaulted US regions", () => {
  for (const [state, code, cities, zone] of [
    ["Alaska", "AK", ["Anchorage"], "America/Anchorage"],
    ["Arizona", "AZ", ["Phoenix", "Tucson"], "America/Phoenix"],
    ["Florida", "FL", ["Miami", "Orlando", "Tampa", "Jacksonville"], "America/New_York"],
    ["Florida", "FL", ["Pensacola"], "America/Chicago"],
    ["Michigan", "MI", ["Detroit"], "America/Detroit"],
    ["Nevada", "NV", ["Las Vegas", "Reno"], "America/Los_Angeles"],
    ["Oregon", "OR", ["Portland", "Eugene"], "America/Los_Angeles"],
    ["Tennessee", "TN", ["Nashville", "Memphis"], "America/Chicago"],
    ["Tennessee", "TN", ["Knoxville"], "America/New_York"],
    ["Texas", "TX", ["Dallas", "Houston", "San Antonio", "Fort Worth"], "America/Chicago"],
  ]) {
    for (const region of [state, code]) {
      for (const city of cities) {
        assert.equal(resolveEventTimeZone({ country: "US", region, city }), zone, `${city}, ${region}`);
        assert.equal(resolveEventTimeZone({ country: "CA", region, city }), undefined);
      }
      assert.equal(resolveEventTimeZone({ country: "US", region, city: "Unknown" }), undefined);
    }
  }
});
