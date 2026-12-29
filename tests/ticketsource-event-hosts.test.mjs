import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import './backup-hooks.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'ticketstub-ticketsource-'));
process.env.TICKETSTUB_DB = join(scratch, 'test.sqlite');
process.env.TICKETSTUB_FILES = join(scratch, 'files');
process.env.TICKETSTUB_RUNTIME_MODE = 'live';

const { POST } = await import('../src/app/api/research/route.ts');
const { setTransport } = await import('../src/server/intake-url.ts');
const { providerForUrl } = await import('../src/customer/studio/research/access.ts');
const { memoryCollector, setOpsSink } = await import('../src/server/observability/sink.ts');
setOpsSink(memoryCollector());
after(() => {
  setOpsSink(undefined);
  rmSync(scratch, { recursive: true, force: true });
});

async function researchOffline(t, url) {
  const unexpected = async () => { throw new Error('Unexpected network request'); };
  const transport = t.mock.fn(unexpected);
  const fetch = t.mock.method(globalThis, 'fetch', unexpected);
  setTransport(transport);
  t.after(() => setTransport());
  const response = await POST(new Request('http://localhost/api/research', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  }));
  assert.equal(transport.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(response.status, 422);
  return response.json();
}

// Reuse the synthetic .us/.eu paths from research-access.test.mjs, not live URL evidence.
for (const domain of ['ticketsource.co.uk', 'ticketsource.com']) {
  for (const host of [domain, `www.${domain}`]) {
    for (const [path, title] of [
      ['/the-org/indie-night/t-xyz123', 'indie night'],
      ['/whats-on/london/the-hall/summer-fest/e-abc123', 'summer fest'],
    ]) {
      test(`${host}${path} preserves the event URL and offers manual entry without fetching`, async (t) => {
        const url = `https://${host}${path}`;
        const { error, fallback } = await researchOffline(t, `${url}?ref=x#tickets`);
        assert.equal(error.code, 'access_restricted');
        assert.match(error.message, /TicketSource/);
        assert.match(error.message, /enter the event details to make your stub/i);
        assert.deepEqual(fallback, { kind: 'manual_event', provider: 'ticketsource', url, title });
      });
    }
  }

  for (const path of ['/the-org', '/whats-on/london/the-hall']) {
    test(`${domain}${path} is refused without a fetch or event fallback`, async (t) => {
      const { error, fallback } = await researchOffline(t, `https://${domain}${path}`);
      assert.equal(error.code, 'unsupported_url');
      assert.match(error.message, /TicketSource/);
      assert.equal(fallback, undefined);
    });
  }

  test(`${domain} lookalikes do not match TicketSource even with an event path`, () => {
    const url = new URL(`https://${domain}.example/the-org/indie-night/t-xyz123`);
    assert.equal(providerForUrl(url), undefined);
  });
}
