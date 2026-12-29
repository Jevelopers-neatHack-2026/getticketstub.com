import { networkAttempts } from "./lib/no-network.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-ticketek-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";

const { POST } = await loadServerModule("src/app/api/research/route.ts");
const { setTransport } = await loadServerModule("src/server/intake-url.ts");
const { memoryCollector, setOpsSink } = await loadServerModule("src/server/observability/sink.ts");
const { providerForUrl } = await loadServerModule("src/customer/studio/research/access.ts");

let transportCalls = 0;
setOpsSink(memoryCollector());
setTransport(async () => {
  transportCalls++;
  throw new Error("Unexpected event-page request");
});
afterEach(() => {
  assert.equal(transportCalls, 0);
  assert.equal(networkAttempts.count, 0, networkAttempts.channels.join(", "));
});
after(() => {
  setTransport();
  setOpsSink(undefined);
  rmSync(scratch, { recursive: true, force: true });
});

async function research(url) {
  const response = await POST(new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  }));
  assert.equal(response.status, 422, url);
  return response.json();
}

for (const [host, code] of [["ticketek.com.au", "SHOW_AU"], ["ticketek.co.nz", "SHOW-NZ"]]) {
  test(`${host} offers Ticketek manual entry with only the show code and no fetch`, async () => {
    const show = `https://${host}/shows/show.aspx`;
    const body = await research(`${show}?utm_source=share&sh=${code}&ref=campaign#details`);
    assert.equal(body.error.code, "access_restricted");
    assert.match(body.error.message, /Ticketek/);
    assert.deepEqual(body.fallback, {
      kind: "manual_event", provider: "ticketek", url: `${show}?sh=${code}`, title: "",
    });
  });

  test(`${host} requires both the show path and a show code`, async () => {
    for (const path of ["/shows/show.aspx?utm_source=share", `/shows/?sh=${code}`]) {
      const body = await research(`https://${host}${path}`);
      assert.equal(body.error.code, "unsupported_url", path);
      assert.equal(body.fallback, undefined, path);
    }
  });

  test(`${host} as a hostname prefix does not identify Ticketek`, () => {
    const lookalike = new URL(`https://${host}.example/shows/show.aspx?sh=${code}`);
    assert.equal(providerForUrl(lookalike), undefined);
  });
}
