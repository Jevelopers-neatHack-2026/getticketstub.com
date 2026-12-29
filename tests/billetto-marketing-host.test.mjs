import { networkAttempts } from "./lib/no-network.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadServerModule } from "./lib/load-server.mjs";

test("Billetto offers manual entry for an event path on the UK attendee host but not the marketing host", async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "billetto-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
  process.env.TICKETSTUB_FILES = join(scratch, "files");
  process.env.TICKETSTUB_RUNTIME_MODE = "live";

  const { POST } = await loadServerModule("src/app/api/research/route.ts");
  const { setTransport } = await loadServerModule("src/server/intake-url.ts");
  const { memoryCollector, setOpsSink } = await loadServerModule("src/server/observability/sink.ts");
  setOpsSink(memoryCollector());
  const fetchPage = t.mock.fn(async () => { throw new Error("Unexpected Billetto page request"); });
  setTransport(fetchPage);
  t.after(() => { setTransport(); setOpsSink(undefined); });

  const path = "/e/example-workshop-tickets-1234567";
  async function research(host, pathname = path) {
    const response = await POST(new Request("https://example.test/api/research", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `https://${host}${pathname}` }),
    }));
    assert.equal(response.status, 422, host);
    assert.equal(fetchPage.mock.callCount(), 0, host);
    assert.equal(networkAttempts.count, 0, host);
    return response.json();
  }

  const marketing = await research("go.billetto.com");
  assert.equal(marketing.error.code, "unsupported_url");
  assert.equal(marketing.fallback, undefined);

  const attendee = await research("billetto.co.uk");
  assert.equal(attendee.error.code, "access_restricted");
  assert.match(attendee.error.message, /Billetto.*enter the event details/i);
  assert.equal(attendee.fallback.kind, "manual_event");
  assert.equal(attendee.fallback.provider, "billetto");
  assert.equal(attendee.fallback.title, "example workshop");
  assert.equal(attendee.fallback.url, `https://billetto.co.uk${path}`);

  const danishHomepage = await research("billetto.dk", "/");
  assert.equal(danishHomepage.error.code, "unsupported_url");
  assert.equal(danishHomepage.fallback, undefined);
});
