import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { registerHooks } from "node:module";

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

const { onTheStageEvent } = await import("../src/customer/studio/research/onthestage.ts");
const link = {
  kind: "event",
  org: "civic-theatre",
  show: "hadestown",
  canonicalId: "onthestage:civic-theatre:hadestown",
  canonicalUrl: "https://www.onthestage.com/show/civic-theatre/hadestown",
  url: "https://www.onthestage.com/show/civic-theatre/hadestown",
  fallbackTitle: "Hadestown",
};
const place = {
  "@type": "Place",
  name: "Civic Theatre",
  address: { "@type": "PostalAddress", addressLocality: "Chicago", addressRegion: "IL", addressCountry: "US" },
};
const event = (startDate, name = "Performance", extra = {}) => ({ "@type": "TheaterEvent", name, startDate, ...extra });
const html = (data) => `<!doctype html><html><head><title>Hadestown | On The Stage</title>
  <script type="application/ld+json">${JSON.stringify(data)}</script></head><body></body></html>`;
const outcome = (data, selectedDate) => onTheStageEvent(html(data), {
  ...link,
  ...(selectedDate ? { selectedDate } : {}),
});

test("clock-first labels retain same-day performances without accepting other productions", () => {
  for (const label of ["7:30 PM Performance", "7pm Show", "(7:30 p.m.) Evening Performance", "Hadestown: 7:30 PM Performance"]) {
    const show = event(undefined, "Hadestown", {
      url: link.canonicalUrl, location: place,
      subEvent: [
        event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
        event("2026-11-13T19:30", label, { "@id": "#evening" }),
      ],
    });
    for (const date of [undefined, "2026-11-13"]) {
      assert.match(outcome(show, date).message, /multiple performances/, label);
    }
  }
  const show = event(undefined, "Hadestown", {
    url: link.canonicalUrl, location: place,
    subEvent: [
      event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
      event("2026-11-13T19:30", "Hamlet - 7:30 PM Performance", { "@id": "#other" }),
    ],
  });
  for (const date of [undefined, "2026-11-13"]) {
    assert.equal(outcome(show, date).event?.title, "Hadestown");
  }
});

test("clock-bearing performance labels keep nested same-day starts", () => {
  for (const label of ["Evening Performance (7:30 PM)", "Evening Show 7pm", "Matinee (2:00 p.m.)"]) {
    const show = event(undefined, "Hadestown", {
      url: link.canonicalUrl, location: place,
      subEvent: [
        event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
        event("2026-11-13T19:30", label, { "@id": "#evening" }),
      ],
    });
    for (const date of [undefined, "2026-11-13"]) {
      assert.match(outcome(show, date).message, /multiple performances/);
    }
  }
  const show = event(undefined, "Hadestown", {
    url: link.canonicalUrl, location: place,
    subEvent: [
      event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
      event("2026-11-13T19:30", "Hamlet - Evening Performance (7:30 PM)", { "@id": "#other" }),
    ],
  });
  assert.equal(outcome(show, "2026-11-13").event?.title, "Hadestown");
});

test("generic standalone performances inherit the unqualified production title", () => {
  const donor = event("2026-11-13T14:00", "HadesTown - Matinee", { url: link.canonicalUrl, location: place });
  const selected = event("2026-11-14T19:30", "Evening Performance", { "@id": "#evening", location: place });
  for (const shows of [[donor, selected], [selected, donor]]) {
    assert.equal(outcome(shows, "2026-11-14").event?.title, "HadesTown");
  }
});

test("a canonical child keeps its production title under an unlinked named container", () => {
  const child = event("2026-11-13T19:30", "Hadestown", { url: link.canonicalUrl, location: place });
  const container = { "@type": "TheaterEvent", name: "Civic Theatre 2026 Season", subEvent: [child] };
  assert.equal(outcome(container).event?.title, "Hadestown");
  assert.equal(outcome({ "@type": "TheaterEvent", subEvent: container }).event?.title, "Hadestown");
});

test("production-qualified fragment labels preserve same-day performances", () => {
  for (const label of [
    "Hadestown - Evening Performance", "Hadestown: Friday Show", "Hadestown — Matinee",
    "Hadestown - Evening Performance (7:30 PM)",
  ]) {
    const show = event(undefined, "Hadestown", {
      url: link.canonicalUrl, location: place,
      subEvent: [
        event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
        event("2026-11-13T19:30", label, { "@id": "#evening" }),
      ],
    });
    for (const date of [undefined, "2026-11-13"]) {
      const result = outcome(show, date);
      assert.equal(result.kind, "not_event");
      assert.match(result.message, /multiple performances/);
    }
  }
});

test("parenthesized performance qualifiers preserve matching schedules", () => {
  for (const qualifier of ["Evening Performance", "Matinee", "Friday Show", "Evening Performance 7:30 PM", "7:30 PM Performance"]) {
    const matinee = event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" });
    const evening = event("2026-11-13T19:30", `Hadestown (${qualifier})`, { "@id": "#evening" });
    const nested = event(undefined, "Hadestown", { url: link.canonicalUrl, location: place, subEvent: [matinee, evening] });
    const standalone = [event(matinee.startDate, "Hadestown", { url: link.canonicalUrl, location: place }), evening];
    for (const schedule of [nested, standalone, [...standalone].reverse()]) {
      for (const date of [undefined, "2026-11-13"]) {
        assert.match(outcome(schedule, date).message, /multiple performances/, qualifier);
      }
    }
  }
  for (const name of ["Hamlet (Evening Performance)", "Hadestown (Teen Edition)"]) {
    const own = event("2026-11-13T14:00", "Hadestown", { url: link.canonicalUrl, location: place });
    const other = event("2026-11-13T19:30", name, { "@id": "#other" });
    const nested = event(undefined, "Hadestown", { url: link.canonicalUrl, location: place, subEvent: [event(own.startDate, "Matinee"), other] });
    for (const schedule of [nested, [own, other], [other, own]]) {
      assert.equal(outcome(schedule, "2026-11-13").event?.title, "Hadestown", name);
    }
  }
});

test("standalone titles distinguish production separators from clock colons", () => {
  for (const title of ["Hadestown", "Hadestown: Teen Edition"]) {
    const matinee = event("2026-11-13T14:00", title, { url: link.canonicalUrl, location: place });
    const evening = event("2026-11-13T19:30", title + " - Evening Performance (7:30 PM)", { "@id": "#evening" });
    for (const date of [undefined, "2026-11-13"]) {
      for (const shows of [[matinee, evening], [evening, matinee]]) {
        assert.match(outcome(shows, date).message, /multiple performances/);
      }
    }
  }
});

test("standalone production-qualified labels share a title and equivalent starts", () => {
  const own = event("2026-11-13T19:00-06:00", "Hadestown", { url: link.canonicalUrl, location: place });
  const qualified = event("2026-11-14T01:00Z", "Hadestown - Evening Performance", { "@id": "#evening", location: place });
  for (const shows of [[own, qualified], [qualified, own]]) {
    assert.equal(outcome(shows, "2026-11-13").event?.title, "Hadestown");
    const later = { ...qualified, startDate: "2026-11-14T02:00Z" };
    assert.match(outcome([own, later], "2026-11-13").message, /multiple performances/);
    const other = { ...later, name: "Hamlet - Evening Performance" };
    assert.equal(outcome([own, other], "2026-11-13").event?.title, "Hadestown");
  }
});

test("two qualified standalone titles identify one production across distinct and equivalent starts", () => {
  const matinee = event("2026-11-13T14:00", "Hadestown - Matinee", { url: link.canonicalUrl, location: place });
  const evening = event("2026-11-13T19:30", "Hadestown - Evening Performance", { "@id": "#evening", location: place });
  const nextDay = { ...evening, startDate: "2026-11-14T19:30" };
  assert.equal(outcome([matinee, nextDay], "2026-11-14").event?.title, evening.name);
  const duplicate = { ...evening, name: "Hadestown: Friday Show", startDate: "2026-11-13T20:00Z" };
  for (const date of [undefined, "2026-11-13"]) {
    for (const shows of [[matinee, evening], [evening, matinee]]) {
      const result = outcome(shows, date);
      assert.equal(result.kind, "not_event");
      assert.match(result.message, /multiple performances/);
    }
    for (const shows of [[matinee, duplicate], [duplicate, matinee]]) {
      assert.equal(outcome(shows, date).kind, "ok");
    }
  }
});

test("resolved page fragments require compatible production and venue evidence", () => {
  const show = event("2026-11-13", "Hadestown", { url: link.canonicalUrl, location: place });
  for (const prefix of ["", "/show/civic-theatre/hadestown", link.canonicalUrl]) {
    const fragment = prefix + "#recommendation";
    const sibling = event("2026-11-14", "Hadestown", { "@id": fragment, location: place });
    assert.equal(outcome([show, sibling], sibling.startDate).kind, "ok");
    for (const other of [
      { ...sibling, name: "Hamlet" },
      { ...sibling, location: "Other Theatre" },
      { ...sibling, url: fragment, "@id": "/show/other/hadestown#evening" },
    ]) {
      assert.equal(outcome([show, other], sibling.startDate).kind, "not_event");
      assert.equal(outcome([other, show]).event?.title, "Hadestown");
      const undated = { ...show, startDate: undefined };
      assert.equal(outcome([undated, other]).kind, "not_event");
      assert.equal(outcome({ ...undated, subEvent: other }).kind, "not_event");
    }
  }
});

test("an unnamed container uses its canonical child's title and venue to filter siblings", () => {
  const own = event("2026-11-13T19:00", "Hadestown", { url: link.canonicalUrl, location: place });
  for (const other of [
    event("2026-11-14T19:00", "Hamlet", { "@id": "#recommendation", location: place }),
    event("2026-11-14T19:00", "Hadestown", { "@id": "#other-venue", location: "Other Theatre" }),
    { name: "Hamlet", "@id": "#recommendation", subEvent: { startDate: "2026-11-14T19:00" } },
    event("2026-11-14T19:00", "Hamlet", { location: place }),
    event("2026-11-14T19:00", "Hadestown", { location: "Other Theatre" }),
    { subEvent: event("2026-11-14T19:00", "Hamlet") },
  ]) {
    for (const subEvent of [[own, other], [other, own]]) {
      for (const url of [undefined, link.canonicalUrl]) {
        const show = { "@type": "TheaterEvent", url, subEvent };
        assert.equal(outcome(show).event?.title, "Hadestown");
        assert.equal(outcome(show, "2026-11-13").event?.title, "Hadestown");
        assert.equal(outcome(show, "2026-11-14").kind, "not_event");
      }
    }
  }
  const evening = event("2026-11-14T19:00", "Evening Performance");
  const show = { "@type": "TheaterEvent", subEvent: [own, evening] };
  assert.match(outcome(show).message, /multiple performances/);
  assert.equal(outcome(show, "2026-11-14").event?.title, "Hadestown");
});

test("an unlinked schedule beside a canonical performance must match that production", () => {
  const own = event("2026-11-13T19:00", "Hadestown", { url: link.canonicalUrl, location: place });
  const schedule = { "@type": "TheaterEvent", subEvent: [
    event("2026-11-14T19:00", "Hamlet"),
    event("2026-11-15T19:00", "Evening Performance"),
  ] };
  assert.equal(outcome([own, schedule], "2026-11-14").kind, "not_event");
  assert.equal(outcome([own, schedule], "2026-11-15").event?.title, "Hadestown");
});

test("same-day matinee and evening remain ambiguous in either standalone order", () => {
  const matinee = event("2026-11-13T19:00:00-06:00", "Matinee", { location: place });
  const evening = event("2026-11-14T02:00:00Z", "Evening", { name: "Evening Show" });
  for (const performances of [[matinee, evening], [evening, matinee]]) {
    const result = outcome(performances);
    assert.equal(result.kind, "not_event");
    assert.match(result.message, /multiple performances/i);
    assert.match(result.message, /pick the performance you attended/i);
    assert.match(result.message, /2026-11-13/);
  }
});

test("equivalent timestamps collapse while a later local date remains selectable", () => {
  const parent = {
    "@context": "https://schema.org",
    "@type": "TheaterEvent",
    name: "Hadestown Teen Edition",
    startDate: "2026-11-14T01:30:00Z",
    location: place,
    subEvent: [
      event("2026-11-14T01:30:00Z", "Description A"),
      event("2026-11-13T20:30:00-05:00", "Description B"),
      event("2026-11-15T01:30:00Z", "Next Date"),
    ],
  };

  const ambiguous = outcome(parent);
  assert.equal(ambiguous.kind, "not_event");
  assert.deepEqual(ambiguous.message.match(/2026-11-\d\d/g), ["2026-11-13", "2026-11-14"]);

  const selected = outcome(parent, "2026-11-14");
  assert.equal(selected.kind, "ok");
  assert.equal(selected.event.title, "Hadestown Teen Edition");
  assert.equal(selected.event.dateISO, "2026-11-14");
  assert.equal(selected.event.venue, "Civic Theatre");
  assert.equal(selected.event.city, "Chicago");
});

test("same-day subEvent performances use inherited show and venue details", () => {
  const parent = {
    "@context": "https://schema.org",
    "@type": "TheaterEvent",
    name: "Hadestown Teen Edition",
    startDate: "2026-11-14T15:00:00-06:00",
    location: place,
    subEvent: [
      event("2026-11-14T15:00:00-06:00", "Matinee"),
      event("2026-11-14T20:00:00-06:00", "Evening"),
      event("2026-11-15T15:00:00-06:00", "Next day"),
    ],
  };

  const ambiguous = outcome(parent);
  assert.equal(ambiguous.kind, "not_event");
  assert.match(ambiguous.message, /2026-11-14/);
  assert.match(ambiguous.message, /2026-11-15/);

  const selected = outcome(parent, "2026-11-15");
  assert.equal(selected.kind, "ok");
  assert.equal(selected.event.title, "Hadestown Teen Edition");
  assert.equal(selected.event.dateISO, "2026-11-15");
  assert.equal(selected.event.venue, "Civic Theatre");
  assert.equal(selected.event.city, "Chicago");
});

test("a show summary supplies details without adding an opening performance", () => {
  const show = event("2026-11-12", "Hadestown", {
    location: place,
    subEvent: [event("2026-11-12T19:30"), event("2026-11-13T19:30")],
  });
  const selected = outcome(show, "2026-11-12");
  assert.equal(selected.kind, "ok");
  assert.equal(selected.event.title, show.name);
  assert.equal(selected.event.venue, place.name);
  assert.equal(selected.event.dateISO, "2026-11-12");
});

test("Chicago wall times match the venue offset and stay distinct from UTC clock readings", () => {
  const local = event("2026-11-13T19:00", "Hadestown", { location: place });
  const other = event("2026-11-14T19:00");
  const mixed = outcome([local, event("2026-11-13T19:00:00Z"), other], "2026-11-13");
  assert.equal(mixed.kind, "not_event");
  assert.match(mixed.message, /multiple performances/);
  assert.equal(outcome([local, event("2026-11-13T19:00:00-06:00"), other], "2026-11-13").kind, "ok");
});

test("unknown venues and repeated fall-back hours cannot prove a wall time equivalent", () => {
  for (const [location, start, offset] of [
    [undefined, "2026-11-13T19:00", "Z"],
    [place, "2026-11-01T01:30", "-05:00"],
  ]) {
    const result = outcome([event(start, "Show", { location }), event(start + offset)], start.slice(0, 10));
    assert.equal(result.kind, "not_event");
    assert.match(result.message, /multiple performances/);
  }
});

test("nonzero offsets use the Chicago date for prompts, selection and facts", () => {
  const first = event("2026-11-14T02:30:00+01:00", "Hadestown", {
    location: place, endDate: "2026-11-14T04:30:00+01:00",
  });
  const shows = [first, event("2026-11-14T01:30:00Z"), event("2026-11-15T19:30")];
  assert.deepEqual(outcome(shows).message.match(/2026-11-\d\d/g), ["2026-11-13", "2026-11-15"]);
  assert.equal(outcome(shows, "2026-11-14").kind, "not_event");
  assert.equal(outcome([...shows, event("2026-11-14T19:30")], "2026-11-14").kind, "ok");
  for (const result of [outcome(first), outcome(shows, "2026-11-13"), outcome(shows.slice(0, 2))]) {
    assert.equal(result.kind, "ok");
    assert.equal(result.event.dateISO, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date").value, "2026-11-13");
    assert.equal(result.event.facts.some((fact) => fact.id === "date_range"), false);
  }
});

test("a canonical show with equivalent untyped children maps the performance date", () => {
  const show = event("2026-11-12", "Hadestown", {
    url: link.canonicalUrl,
    location: place,
    subEvent: [{ startDate: "2026-11-13T19:30" }, { startDate: "2026-11-14T02:30+0100" }],
  });
  const result = outcome(show);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-11-13");
  assert.equal(result.event.title, show.name);
});

test("uncertain multi-zone venues preserve local offsets for selection and facts", () => {
  for (const address of [
    { addressLocality: "Phoenix", addressRegion: "AZ", addressCountry: "US" },
    { addressLocality: "Unknown", addressRegion: "AZ", addressCountry: "US" },
    { addressLocality: "Unknown", addressCountry: "CA" },
    { addressLocality: "Unknown", addressCountry: "AU" },
  ]) {
    const first = event("2026-11-13T22:30:00-07:00", "Show", {
      location: { name: "Theatre", address }, endDate: "2026-11-14T00:30:00-07:00",
    });
    const shows = [first, event("2026-11-15T19:00:00-07:00")];
    assert.deepEqual(outcome(shows).message.match(/2026-11-\d\d/g), ["2026-11-13", "2026-11-15"]);
    const result = outcome(shows, "2026-11-13");
    assert.equal(result.kind, "ok");
    assert.equal(result.event.dateISO, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date").value, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date_range").value, "2026-11-13 – 2026-11-14");
  }
});

test("a scheduled child inherits show metadata but not its date range", () => {
  const show = event("2026-11-12", "Hadestown", {
    url: link.canonicalUrl, location: place,
    endDate: "2026-12-30", image: "https://example.com/show.jpg",
    organizer: { name: "Theatre Company" },
    subEvent: [{ startDate: "2026-11-13T19:30" }],
  });
  const result = outcome(show, "2026-11-13");
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-11-13");
  assert.equal(result.event.assets[0].sourceUrl, show.image);
  assert.equal(result.event.facts.find((fact) => fact.id === "organizer").value, "Theatre Company");
  assert.equal(result.event.facts.some((fact) => fact.id === "date_range"), false);
  const child = { startDate: "2026-11-13T19:30", image: "https://example.com/child.jpg", organizer: "Guest Company" };
  const overridden = outcome({ ...show, subEvent: [child] });
  assert.equal(overridden.event.assets[0].sourceUrl, child.image);
  assert.equal(overridden.event.facts.find((fact) => fact.id === "organizer").value, child.organizer);
});

test("a canonical performance includes siblings but excludes recommendations", () => {
  const first = event("2026-11-13T14:00", "Hadestown", { url: link.canonicalUrl, location: place });
  const second = event("2026-11-13T19:00", "Hadestown", { location: place });
  const others = [
    event("2026-11-13T16:00", "Other show", { location: place }),
    event("2026-11-13T17:00", "Hadestown", { location: { ...place, name: "Other theatre" } }),
    event("2026-11-13T18:00", "Hadestown", { location: place, url: "/show/other/hadestown" }),
  ];
  for (const date of [undefined, "2026-11-13"]) {
    assert.equal(outcome([first, ...others], date).kind, "ok");
    assert.match(outcome([first, second, ...others], date).message, /multiple performances/);
    assert.match(outcome([first, { ...second, url: first.url }, ...others], date).message, /multiple performances/);
  }
});

test("an explicit local offset wins over UTC for one instant without a venue", () => {
  const local = event("2026-11-13T19:30-06:00");
  for (const suffix of ["Z", "+00:00"]) {
    const utc = event("2026-11-14T01:30" + suffix, "Performance", { organizer: "Civic Company" });
    for (const shows of [[utc, local], [local, utc]]) {
      const selected = outcome(shows).event;
      assert.equal(selected.dateISO, "2026-11-13");
      assert.equal(selected.facts.find(({ id }) => id === "organizer")?.value, utc.organizer);
      assert.equal(outcome(shows, "2026-11-13").kind, "ok");
      assert.equal(outcome(shows, "2026-11-14").kind, "not_event");
    }
  }
});

test("online siblings and incompatible parents cannot override a physical performance", () => {
  const online = event("2026-11-12T19:00", "Hadestown", {
    location: { "@type": "VirtualLocation" }, eventAttendanceMode: "OnlineEventAttendanceMode",
    organizer: "Guest Company", image: "https://example.com/guest.jpg",
  });
  const live = event("2026-11-13T19:00", "Hadestown", { location: place });
  for (const shows of [[online, live], { ...online, subEvent: [live] }]) {
    const { event } = outcome(shows, "2026-11-13");
    assert.equal(event.venue, place.name);
    assert.equal(event.city, "Chicago");
    assert.equal(event.facts.some((fact) => fact.id === "organizer"), false);
    assert.equal(event.assets?.length ?? 0, 0);
  }
});

test("an unresolved Canadian venue keeps its own offset alongside Chicago", () => {
  const chicago = event("2026-11-12T19:00", "Hadestown", { location: place });
  const canada = event("2026-11-13T23:30-08:00", "Hadestown", {
    location: { name: "Canadian Theatre", address: { addressCountry: "CA" } },
  });
  for (const shows of [[chicago, canada], [canada, chicago], { ...chicago, subEvent: [canada] }]) {
    const result = outcome(shows, "2026-11-13");
    assert.equal(result.kind, "ok");
    assert.equal(result.event.dateISO, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date").value, "2026-11-13");
    assert.equal(outcome(shows, "2026-11-14").kind, "not_event");
  }
});

test("partial child locations retain the parent venue, address and local date", () => {
  for (const location of [place.name, { address: { addressLocality: "Chicago" } }]) {
    const show = event("2026-11-12", "Hadestown", {
      location: place, subEvent: [event("2026-11-14T01:30Z", "Evening", { location })],
    });
    const selected = outcome(show, "2026-11-13").event;
    assert.equal(selected.dateISO, "2026-11-13");
    assert.equal(selected.venue, place.name);
    assert.equal(selected.city, "Chicago");
    assert.equal(selected.facts.find((fact) => fact.id === "country")?.value, "US");
  }
});

test("country and state aliases keep canonical siblings in the schedule", () => {
  const first = event("2026-11-13T14:00", "Hadestown", { url: link.canonicalUrl, location: place });
  for (const [addressCountry, addressRegion] of [["United States", "IL"], ["USA", "Illinois"]]) {
    const location = { ...place, address: { ...place.address, addressCountry, addressRegion } };
    const second = event("2026-11-13T19:00", "Hadestown", { location });
    assert.match(outcome([first, second], "2026-11-13").message, /multiple performances/);
  }
});

test("standalone dates inherit only a clear compatible show title", () => {
  const first = event("2026-11-12T19:00", "Hadestown", {
    location: place, organizer: "Guest Company", eventAttendanceMode: "OfflineEventAttendanceMode",
  });
  for (const name of [undefined, "Evening", "Matinee Show", "Performance"]) {
    const second = event("2026-11-13T19:00", name, { name, location: place });
    for (const shows of [[first, second], [second, first]]) {
      const selected = outcome(shows, "2026-11-13").event;
      assert.equal(selected?.title, first.name);
      assert.ok(!selected.facts.some(({ id }) => id === "organizer" || id === "attendance"));
    }
  }
});

test("equal starts cannot collapse conflicting shows or venues in either order", () => {
  const first = event("2026-11-13T19:00", "Hadestown", { location: place });
  for (const second of [
    { ...first, name: "Hamlet" },
    { ...first, location: { ...place, name: "Other Theatre" } },
    { ...first, name: "Hamlet", location: { ...place, name: "Other Theatre" } },
  ]) {
    for (const shows of [[first, second], [second, first]]) {
      assert.equal(outcome(shows).kind, "not_event");
      assert.equal(outcome(shows, "2026-11-13").kind, "not_event");
    }
  }
});

test("single-zone countries group UTC and wall starts on the local date", () => {
  for (const [addressCountry, utc] of [["SG", "17:30"], ["South Africa", "23:30"]]) {
    const location = { name: "Theatre", address: { addressCountry } };
    const first = event("2026-11-13T" + utc + "Z", "Hadestown", { location });
    const wall = { ...first, startDate: "2026-11-14T01:30" };
    assert.equal(outcome([first, wall]).kind, "ok");
    const selected = outcome(first, "2026-11-14").event;
    assert.equal(selected.dateISO, "2026-11-14");
    assert.equal(selected.facts.find(({ id }) => id === "date").value, "2026-11-14");
  }
});

test("distinct show links remain ambiguous even with identical titles and venues", () => {
  const shows = ["one", "two"].map((org) => event("2026-11-13T19:00", "Hadestown", {
    location: place, url: "/show/" + org + "/hadestown",
  }));
  assert.equal(outcome(shows).kind, "not_event");
});

test("a sparse evening sibling inherits the canonical matinee's Chicago date", () => {
  const matinee = event("2026-11-13T19:00-06:00", "Matinee", { location: place, url: link.canonicalUrl });
  const evening = event("2026-11-14T02:00Z", "Evening Show");
  for (const date of [undefined, "2026-11-13"]) {
    for (const shows of [[matinee, evening], [evening, matinee]]) {
      const result = outcome(shows, date);
      assert.equal(result.kind, "not_event");
      assert.deepEqual(result.message.match(/2026-11-\d\d/g), ["2026-11-13"]);
    }
  }
});

test("generic labels describe one instant while different production titles stay distinct", () => {
  const details = { url: link.canonicalUrl, location: place };
  const local = event("2026-11-13T19:00-06:00", "Evening", details);
  const utc = event("2026-11-14T01:00Z", "Performance", details);
  for (const date of [undefined, "2026-11-13"]) {
    assert.equal(outcome([local, utc], date).kind, "ok");
    assert.equal(outcome([{ ...local, name: "Hamlet" }, { ...utc, name: "Hadestown" }], date).kind, "not_event");
  }
});

test("a conflicting show link or title cannot supply a venue or change the date", () => {
  const selected = event("2026-11-13T00:30+01:00", "Hadestown", { url: "/show/two/hadestown" });
  for (const [name, url] of [["Hamlet", "/show/one/hamlet"], ["Hadestown", "/show/one/hadestown"], ["Hamlet", undefined]]) {
    const other = event("2026-11-10", name, { location: place, url });
    for (const shows of [[other, selected], [selected, other]]) {
      const result = outcome(shows, "2026-11-13");
      assert.equal(result.kind, "ok");
      assert.equal(result.event.dateISO, "2026-11-13");
      assert.ok(!result.event.venue);
      assert.equal(outcome(shows, "2026-11-12").kind, "not_event");
    }
  }
});

test("nested show links distinguish organizations even with a common container", () => {
  const subEvent = ["one", "two"].map((org) => event("2026-11-13T19:00", "Hadestown", {
    location: place, url: "/show/" + org + "/hadestown",
  }));
  for (const url of [undefined, subEvent[0].url]) {
    const show = { "@type": "TheaterEvent", name: "Hadestown", url, subEvent };
    assert.equal(outcome(show).kind, "not_event");
    assert.equal(outcome(show, "2026-11-13").kind, "not_event");
  }
});

test("Perth and Adelaide resolve local dates with or without full state names", () => {
  for (const [addressLocality, time, addressRegion] of [
    ["Perth", "01:30"],
    ["Adelaide", "04:00"],
    ["Perth", "01:30", "Western Australia"],
    ["Adelaide", "04:00", "South Australia"],
  ]) {
    const location = { name: "Theatre", address: { addressCountry: "AU", addressLocality, addressRegion } };
    const utc = event("2026-11-13T17:30Z", "Hadestown", { location });
    const wall = { ...utc, startDate: "2026-11-14T" + time };
    assert.equal(outcome([utc, wall]).kind, "ok");
    for (const date of [undefined, "2026-11-14"]) {
      const result = outcome(utc, date);
      assert.equal(result.event.dateISO, "2026-11-14");
      assert.equal(result.event.facts.find(({ id }) => id === "date").value, "2026-11-14");
    }
    assert.equal(outcome(utc, "2026-11-13").kind, "not_event");
  }
});

test("a canonical parent excludes other productions on separate dates and at equal starts", () => {
  const performance = event("2026-11-13T19:00");
  const show = event("2026-11-12", "Hadestown", { location: place, url: link.canonicalUrl });
  const other = event("2026-11-14T19:00", "Hamlet", { url: "/show/other/hamlet" });
  const schedule = { ...show, subEvent: [performance, other] };
  assert.equal(outcome(schedule, "2026-11-14").kind, "not_event");
  assert.equal(outcome(schedule).event.title, "Hadestown");
  const sameTime = { ...other, startDate: performance.startDate };
  const selected = outcome({ ...show, subEvent: [sameTime, performance] }, "2026-11-13");
  assert.equal(selected.kind, "ok");
  assert.equal(selected.event.title, "Hadestown");
});

test("a canonical child excludes unrelated siblings even under an unlinked parent", () => {
  const show = {
    "@type": "TheaterEvent", name: "Hadestown", location: place,
    subEvent: [
      event("2026-11-13T19:00", "Hadestown", { url: "https://www.onthestage.tickets/show/civic-theatre/hadestown" }),
      event("2026-11-14T19:00", "Hadestown", { "@id": "/show/other/hadestown" }),
    ],
  };
  assert.equal(outcome(show, "2026-11-14").kind, "not_event");
  assert.equal(outcome(show).kind, "ok");
});

test("a page fragment cannot anchor a recommendation with another show URL", () => {
  const own = event("2026-11-13", "Hadestown", { url: link.canonicalUrl });
  const other = event("2026-11-14", "Hamlet", { url: "/show/other/hamlet", "@id": "#recommendation" });
  const nested = { ...other, subEvent: event("2026-11-14", "Hamlet", { "@id": "#evening" }) };
  for (const shows of [[own, other], [other, own], [{ ...own, url: undefined }, other], [own, nested]]) {
    assert.equal(outcome(shows, "2026-11-14").kind, "not_event");
    assert.equal(outcome(shows).event.title, "Hadestown");
  }
});

test("filtering every scheduled child never turns the summary into a performance", () => {
  const other = event("2026-11-14", "Hamlet", { url: "/show/other/hamlet" });
  for (const subEvent of [other, [other, { ...other, startDate: "2026-11-15" }], { subEvent: other }]) {
    const show = event("2026-11-12", "Hadestown", { url: link.canonicalUrl, subEvent });
    for (const date of ["2026-11-14", "2026-11-12", undefined]) {
      assert.equal(outcome(show, date).kind, "not_event");
    }
  }
});

for (const [addressLocality, state, code, time] of [
  ["Newark", "New Jersey", "NJ", "20:30"],
  ["Portland", "Maine", "ME", "20:30"],
  ["Des Moines", "Iowa", "IA", "19:30"],
  ["Helena", "Montana", "MT", "18:30"],
]) {
  test(`${addressLocality} uses the local date for ${state} and ${code}`, () => {
    for (const addressRegion of [state, code]) {
      const location = { name: "Theatre", address: { addressCountry: "US", addressLocality, addressRegion } };
      const utc = event("2026-11-14T01:30Z", "Hadestown", { location });
      const wall = { ...utc, startDate: "2026-11-13T" + time };
      for (const data of [utc, [utc, wall]]) {
        const result = outcome(data, "2026-11-13");
        assert.equal(result.kind, "ok");
        assert.equal(result.event.dateISO, "2026-11-13");
        assert.equal(result.event.facts.find(({ id }) => id === "date").value, "2026-11-13");
        assert.equal(outcome(data, "2026-11-14").kind, "not_event");
      }
      assert.equal(outcome([utc, wall]).kind, "ok");
      const matinee = { ...wall, startDate: "2026-11-13T14:00" };
      const choice = outcome([matinee, utc], "2026-11-13");
      assert.equal(choice.kind, "not_event");
      assert.deepEqual(choice.message.match(/2026-11-\d\d/g), ["2026-11-13"]);
    }
  });
}

test("undated subEvent containers expose same-day starts without adding the show summary", () => {
  const show = event("2026-11-12", "Hadestown", {
    url: link.canonicalUrl, location: place,
    subEvent: { subEvent: [{ startDate: "2026-11-13T14:00" }, { startDate: "2026-11-14T01:30Z" }] },
  });
  for (const date of [undefined, "2026-11-13", "2026-11-12"]) {
    const result = outcome(show, date);
    assert.equal(result.kind, "not_event");
    assert.match(result.message, /multiple performances/);
    assert.deepEqual(result.message.match(/2026-11-\d\d/g), ["2026-11-13"]);
  }
});

test("a typed performance inherits show and venue details through undated containers", () => {
  const leaf = event("2026-11-14T01:30Z", "Evening", {
    url: link.canonicalUrl, subEvent: { subEvent: { startDate: "TBA" } },
  });
  const show = event("2026-11-12", "Hadestown", {
    location: place, image: "https://example.com/show.jpg",
    subEvent: [{ organizer: "Civic Company", subEvent: { subEvent: leaf } }],
  });
  for (const date of [undefined, "2026-11-13"]) {
    const result = outcome(show, date);
    assert.equal(result.kind, "ok");
    assert.equal(result.event.title, show.name);
    assert.equal(result.event.venue, place.name);
    assert.equal(result.event.city, "Chicago");
    assert.equal(result.event.dateISO, "2026-11-13");
    assert.equal(result.event.assets[0].sourceUrl, show.image);
    assert.equal(result.event.facts.find(({ id }) => id === "organizer").value, "Civic Company");
  }
  assert.equal(outcome(show, "2026-11-12").kind, "not_event");
});

test("fragment-only siblings must match the explicit production even when it is undated", () => {
  const show = event(undefined, "Hadestown", { location: place, url: link.canonicalUrl });
  const sibling = event("2026-11-14", "Hadestown", { "@id": "#evening", location: place });
  for (const other of [
    { ...sibling, name: "Hamlet" },
    { ...sibling, location: "Other Theatre" },
    { ...sibling, name: "Hamlet", url: "#recommendation", "@id": "/show/other/hamlet" },
  ]) {
    for (const date of [undefined, sibling.startDate]) {
      assert.equal(outcome([show, other], date).kind, "not_event");
      assert.equal(outcome([other, show], date).kind, "not_event");
      assert.equal(outcome({ ...show, subEvent: other }, date).kind, "not_event");
    }
  }
  const linked = { ...show, startDate: "2026-11-13" };
  const container = { ...show, url: undefined, subEvent: [linked, { ...sibling, name: "Hamlet" }] };
  assert.equal(outcome(container, sibling.startDate).kind, "not_event");
  assert.equal(outcome([show, sibling]).event.title, "Hadestown");
});

test("nested fragment performance labels keep both same-day starts", () => {
  const show = event(undefined, "Hadestown", {
    url: link.canonicalUrl, location: place,
    subEvent: [
      event("2026-11-14T14:00", "Matinee", { "@id": "#matinee" }),
      event("2026-11-14T19:00", "Saturday Closing", { "@id": "#closing" }),
    ],
  });
  for (const date of [undefined, "2026-11-14"]) {
    const result = outcome(show, date);
    assert.equal(result.kind, "not_event");
    assert.match(result.message, /multiple performances/);
  }
});

test("Australian city dates resolve without a country only for compatible regions", () => {
  for (const [city, time, code, state] of [
    ["Perth", "01:30", "WA", "Western Australia"],
    ["Adelaide", "04:00", "SA", "South Australia"],
  ]) {
    for (const region of [undefined, code, state]) {
      const location = { address: { addressLocality: city, addressRegion: region } };
      const utc = event("2026-11-13T17:30Z", "Hadestown", { location });
      const wall = { ...utc, startDate: `2026-11-14T${time}` };
      for (const data of [utc, [utc, wall], [wall, utc]]) {
        assert.equal(outcome(data, "2026-11-14").event.dateISO, "2026-11-14");
        assert.equal(outcome(data, "2026-11-13").kind, "not_event");
      }
    }
    for (const address of [
      { addressLocality: city, addressCountry: "US" },
      { addressLocality: city, addressCountry: "unknown" },
      { addressLocality: city, addressRegion: "NY" },
    ]) {
      const result = outcome(event("2026-11-13T17:30Z", "Hadestown", { location: { address } }));
      assert.equal(result.event.dateISO, "2026-11-13");
    }
  }
});

test("an equivalent start supplies a missing performance label in either order", () => {
  const unnamed = event("2026-11-13T19:00", undefined, { name: undefined, location: place });
  const named = event("2026-11-14T01:00Z", "Evening", { location: place });
  for (const data of [[unnamed, named], [named, unnamed]]) {
    assert.equal(outcome(data).event.title, "Evening");
  }
});

test("equivalent standalone and nested starts retain performance details in either order", () => {
  const sparse = event("2026-11-13T19:00", "Hadestown", { location: place });
  const show = event(undefined, "Hadestown", {
    location: place, organizer: "Civic Company", image: "https://example.com/show.jpg",
    subEvent: { startDate: "2026-11-14T01:00Z", endDate: "2026-11-14T07:00Z" },
  });
  for (const data of [[sparse, show], [show, sparse]]) {
    const result = outcome(data, "2026-11-13").event;
    assert.equal(result.facts.find(({ id }) => id === "organizer")?.value, show.organizer);
    assert.equal(result.assets[0].sourceUrl, show.image);
    assert.equal(result.facts.find(({ id }) => id === "date_range")?.value, "2026-11-13 – 2026-11-14");
  }
});

test("Osaka alone resolves UTC dates and equivalent wall times unless the country conflicts", () => {
  const location = { address: { addressLocality: "Osaka" } };
  const utc = event("2026-11-13T16:00Z", "Hadestown", { location });
  const wall = { ...utc, startDate: "2026-11-14T01:00" };
  for (const data of [utc, [utc, wall], [wall, utc]]) {
    assert.equal(outcome(data).event.dateISO, "2026-11-14");
    assert.equal(outcome(data, "2026-11-14").kind, "ok");
    assert.equal(outcome(data, "2026-11-13").kind, "not_event");
  }
  const conflict = { address: { ...location.address, addressCountry: "US" } };
  assert.equal(outcome({ ...utc, location: conflict }).event.dateISO, "2026-11-13");
});

for (const label of ["Friday Show", "Evening Matinee"]) {
  test(`fragment label "${label}" keeps the evening start alongside the matinee`, () => {
    const show = event(undefined, "Hadestown", {
      url: link.canonicalUrl, location: place,
      subEvent: [
        event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
        event("2026-11-13T19:30", label, { "@id": "#evening" }),
      ],
    });
    for (const date of [undefined, "2026-11-13"]) {
      const result = outcome(show, date);
      assert.equal(result.kind, "not_event");
      assert.match(result.message, /multiple performances/);
    }
  });
}

test("completing London with Canada discards the inferred UK timezone", () => {
  const city = { address: { addressLocality: "London" } };
  const country = { address: { addressCountry: "CA" } };
  const start = "2026-11-13T23:30-05:00";
  const nested = event(undefined, "Hadestown", {
    location: city, subEvent: event(start, "Evening", { location: country }),
  });
  const standalone = [
    event(start, "Hadestown", { location: city }),
    event("2026-11-15", "Hadestown", { location: country }),
  ];
  for (const data of [nested, standalone]) {
    const result = outcome(data, "2026-11-13");
    assert.equal(result.kind, "ok");
    assert.equal(result.event.dateISO, "2026-11-13");
    assert.equal(result.event.facts.find((fact) => fact.id === "date").value, "2026-11-13");
    assert.equal(outcome(data, "2026-11-14").kind, "not_event");
  }
});


test("preview performance labels retain same-day children without admitting other productions", () => {
  for (const label of ["Preview Performance", "Friday Preview", "Hadestown - Preview Performance (7:30 PM)"]) {
    const show = event(undefined, "Hadestown", { url: link.canonicalUrl, location: place, subEvent: [
      event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
      event("2026-11-13T19:30", label, { "@id": "#preview" }),
      event("2026-11-13T20:00", "Hamlet - Preview Performance", { "@id": "#other" }),
    ] });
    for (const date of [undefined, "2026-11-13"]) {
      const result = outcome(show, date);
      assert.equal(result.code, "multiple_performances");
      assert.match(result.message, /multiple performances/);
    }
    show.subEvent.splice(1, 1);
    assert.equal(outcome(show, "2026-11-13").kind, "ok");
  }
});

test("standalone clock names retain performances but clock-bearing other titles do not", () => {
  for (const label of ["7:30 PM", "7pm", "(7:30 p.m.)"]) {
    const show = event(undefined, "Hadestown", { url: link.canonicalUrl, location: place, subEvent: [
      event("2026-11-13T14:00", "Matinee", { "@id": "#matinee" }),
      event("2026-11-13T19:30", label, { "@id": "#evening" }),
    ] });
    for (const date of [undefined, "2026-11-13"]) {
      assert.equal(outcome(show, date).code, "multiple_performances", label);
      show.subEvent[1].name = `Hamlet - ${label}`;
      assert.equal(outcome(show, date).event?.title, "Hadestown");
      show.subEvent[1].name = label;
    }
  }
});

test("page matching resolves canonical links against the HTML document base", async () => {
  const { pageEventMatcher } = await import("../src/customer/studio/research/jsonLd.ts");
  const page = '<base href="https://example.com/venues/"><link rel="canonical" href="show">';
  const matches = pageEventMatcher(page, link.canonicalUrl);
  assert.equal(matches({ url: "https://example.com/venues/show" }), true);
  assert.equal(matches({ url: "https://example.com/show" }), false);
});
