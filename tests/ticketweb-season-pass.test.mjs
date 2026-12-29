import { networkAttempts } from "./lib/no-network.mjs";
import { loadServerModule } from "./lib/load-server.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketweb-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await loadServerModule("src/app/api/research/route.ts");
const { setTransport } = await loadServerModule("src/server/intake-url.ts");
const { newStub } = await loadServerModule("src/customer/studio/fixtures.ts");
const { requiredBlockers } = await loadServerModule("src/customer/studio/facts/corrections.ts");

async function research(t, url, html) {
  const requests = [];
  setTransport(async (page) => {
    requests.push(page.href);
    return new Response(html);
  });
  t.after(() => setTransport());
  const response = await POST(new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  }));
  assert.deepEqual(requests, [url]);
  assert.deepEqual(networkAttempts.channels, []);
  assert.equal(response.status, 200);
  return response.json();
}

const seasonPass = readFileSync(new URL("../fixtures/research/generic/ticketweb-season-pass.synthetic.html", import.meta.url), "utf8");

for (const [title, host, expected] of [
  ["Lantern Hall 2026 Season Pass", "www.ticketweb.com", undefined],
  ["Lantern Hall Season Tickets – Season Pass Members Only", "ticketweb.ca", undefined],
  ["New Year Matinee – Season Pass & Ticket Holders Only", "www.ticketweb.com", "2026-01-01"],
  ["Lantern Hall 2026 Season Pass", "ticketweb.com.evil.example", "2026-01-01"],
]) {
  test(`title fallback handles ${title} on ${host}`, async (t) => {
    const event = await research(t, `https://${host}/event/lantern-hall/123456`, `
      <meta property="og:title" content="${title}">
      <meta property="og:description" content="Valid January 1 – December 31, 2026">`);
    assert.equal(event.dateISO, expected);
    const date = event.facts.find((fact) => fact.id === "date");
    assert.equal(date?.provenance, expected ? "live" : "pending");
    if (!expected) {
      assert.ok(!event.facts.some((fact) => fact.id === "date_range"));
      assert.ok(requiredBlockers(newStub(event)).some((q) => q.factId === "date"));
    }
  });
}

test("TicketWeb season passes require date review instead of keeping the January 1 placeholder", async (t) => {
  const event = await research(t, "https://www.ticketweb.com/event/lantern-hall-season-pass/123456", seasonPass);
  assert.equal(event.title, "Lantern Hall 2026 Season Pass");
  assert.equal(event.venue, "Lantern Hall");
  assert.equal(event.dateISO, undefined);
  const dates = event.facts.filter((fact) => fact.id === "date");
  assert.equal(dates.length, 1);
  assert.equal(dates[0].provenance, "pending");
  assert.equal(dates[0].value, "pending");
  assert.ok(!dates[0].kept);
  assert.deepEqual(requiredBlockers(newStub(event)).map((q) => q.factId), ["date"]);
});

test("TicketWeb season ticket validity dates are not performance dates", async (t) => {
  const event = await research(t, "https://ticketweb.ca/event/lantern-hall/123458", `
    <script type="application/ld+json">
      {"@type":"Event","name":"Lantern Hall Season Tickets","startDate":"2026-09-01","endDate":"2026-12-31"}
    </script>`);
  assert.equal(event.dateISO, undefined);
  assert.equal(event.facts.find((fact) => fact.id === "date")?.provenance, "pending");
  assert.ok(!event.facts.some((fact) => fact.id === "date_range"));
});

test("TicketWeb season pass handling does not change generic events on lookalike hosts", async (t) => {
  const event = await research(t, "https://ticketweb.com.evil.example/event/lantern-hall/123459", seasonPass);
  assert.equal(event.dateISO, "2026-01-01");
  assert.equal(event.facts.find((fact) => fact.id === "date")?.kept, true);
});

test("TicketWeb keeps January 1 for a single performance", async (t) => {
  const event = await research(t, "https://www.ticketweb.com/event/new-year-matinee/123457", `
    <script type="application/ld+json">
      {"@type":"Event","name":"New Year Matinee","startDate":"2026-01-01","location":"Lantern Hall"}
    </script>`);
  assert.equal(event.dateISO, "2026-01-01");
  assert.equal(event.facts.find((fact) => fact.id === "date")?.kept, true);
  assert.deepEqual(requiredBlockers(newStub(event)), []);
});

for (const qualifier of ["Season Pass Holders Only", "Season Ticket Holders Only", "Season Pass Members Only", "Season Ticket Member-Only", "Season Pass and Ticket Members Only"]) {
  test(`TicketWeb keeps the single performance date for New Year Matinee – ${qualifier}`, async (t) => {
    const event = await research(t, "https://www.ticketweb.com/event/new-year-matinee/123457", `
      <script type="application/ld+json">
        {"@type":"TheaterEvent","name":"New Year Matinee – ${qualifier}",
         "startDate":"2026-01-01T14:00:00","endDate":"2026-01-01T16:00:00","location":"Lantern Hall"}
      </script>`);
    assert.equal(event.dateISO, "2026-01-01");
    assert.equal(event.facts.find((fact) => fact.id === "date")?.kept, true);
    assert.deepEqual(requiredBlockers(newStub(event)), []);
  });
}

for (const qualifier of [
  "Season Pass and Season Ticket Holders Only",
  "Season Ticket and Season Pass Holders Only",
  "Season Pass or Season Ticket Holders Only",
  "Season Ticket or Season Pass Holders Only",
  "Season Pass and Ticket Holders Only",
  "Season Ticket and Pass Holders Only",
  "Season Pass or Ticket Holders Only",
  "Season Ticket or Pass Holders Only",
  "Season Pass & Ticket Holders Only",
  "Season Ticket & Season Pass Holders Only",
]) {
  test(`TicketWeb keeps the single performance date for New Year Matinee – ${qualifier}`, async (t) => {
    const event = await research(t, "https://www.ticketweb.com/event/new-year-matinee/123457", `
      <script type="application/ld+json">
        {"@type":"TheaterEvent","name":"New Year Matinee – ${qualifier}",
         "startDate":"2026-01-01T14:00:00","endDate":"2026-01-01T16:00:00","location":"Lantern Hall"}
      </script>`);
    assert.equal(event.dateISO, "2026-01-01");
    assert.equal(event.facts.find((fact) => fact.id === "date")?.kept, true);
    assert.deepEqual(requiredBlockers(newStub(event)), []);
  });
}

for (const title of [
  "Lantern Hall 2026 Season Pass Renewal – Season Pass Holders Only",
  "Lantern Hall Season Tickets – Season Pass & Ticket Holders Only",
  "Season Pass Holders Only – Lantern Hall Season Pass Renewal",
  "Lantern Hall Season Pass Renewal – Season Pass Members Only",
  "Season Ticket Members Only – Lantern Hall Season Tickets",
]) {
  test(`TicketWeb leaves the product date pending for ${title}`, async (t) => {
    const event = await research(t, "https://www.ticketweb.com/event/season-renewal/123460", `
      <script type="application/ld+json">
        {"@type":"Event","name":"${title}","startDate":"2026-01-01","location":"Lantern Hall"}
      </script>`);
    assert.equal(event.dateISO, undefined);
    assert.equal(event.facts.find((fact) => fact.id === "date")?.provenance, "pending");
    assert.deepEqual(requiredBlockers(newStub(event)).map((q) => q.factId), ["date"]);
  });
}
