import { networkAttempts } from "./lib/no-network.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-eventim-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";

const { POST } = await loadServerModule("src/app/api/research/route.ts");
const { setTransport } = await loadServerModule("src/server/intake-url.ts");
const { providerForUrl } = await loadServerModule("src/customer/studio/research/access.ts");
const requests = [];
setTransport(async (url) => {
  requests.push(url.href);
  throw new Error("Unexpected event-page request");
});
after(() => {
  setTransport();
  rmSync(scratch, { recursive: true, force: true });
  assert.deepEqual(requests, []);
  assert.deepEqual(networkAttempts.channels, []);
});

async function checkFallback(url, provider, destination = url) {
  const response = await POST(new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${url}?utm_source=example#details` }),
  }));
  const body = await response.json();
  assert.equal(response.status, 422, url);
  assert.equal(body.error.code, "access_restricted", url);
  assert.match(body.error.message, provider === "eventim" ? /EVENTIM/ : /See Tickets/, url);
  assert.deepEqual(body.fallback, {
    kind: "manual_event", provider, title: "summer show", url: destination,
  }, url);
  assert.equal(body.event, undefined, url);
}

// Synthetic examples of current rules, not evidence of live event pages or redirects.
for (const prefix of ["", "www."]) {
  for (const root of ["eventim.com", "eventim.us", "eventim.de", "eventim.co.uk", "eventim.at"]) {
    const host = `${prefix}${root}`;
    test(`${host} offers EVENTIM manual entry without fetching`, async () => {
      for (const path of ["/event/summer-show-12345/", "/event/summer-show/12345", "/artist/example/summer-show-12345/"]) {
        await checkFallback(`https://${host}${path}`, "eventim");
      }
    });
  }

  test(`${prefix}seetickets.com preserves direct and localized event paths`, async () => {
    for (const locale of ["", "/fr", "/nl"]) {
      await checkFallback(`https://${prefix}seetickets.com${locale}/event/summer-show/the-hall/12345`, "see_tickets");
    }
  });

  test(`${prefix}seetickets.us keeps See Tickets attribution with the EVENTIM destination`, async () => {
    await checkFallback(`https://${prefix}seetickets.us/event/summer-show/12345`, "see_tickets",
      "https://www.eventim.us/event/summer-show/12345");
  });

  for (const locale of ["fr", "nl"]) {
    test(`${prefix}seetickets.${locale} applies the locale exactly once without fetching`, async () => {
      const path = "/event/summer-show/the-hall/12345";
      for (const existing of ["", `/${locale}`]) {
        await checkFallback(`https://${prefix}seetickets.${locale}${existing}${path}`, "see_tickets",
          `https://www.seetickets.com/${locale}${path}`);
      }
    });
  }
}

test("excluded storefronts, unlisted subdomains and lookalikes are not recognized", () => {
  for (const host of [
    "eventim.ch", "www.eventim.ch", "seetickets.de", "www.seetickets.de",
    "tickets.eventim.co.uk", "tickets.seetickets.us", "noteventim.de", "notseetickets.com",
    "www.eventim.co.uk.example", "www.seetickets.fr.example",
  ]) {
    assert.equal(providerForUrl(new URL(`https://${host}/event/summer-show/12345`)), undefined, host);
  }
});
