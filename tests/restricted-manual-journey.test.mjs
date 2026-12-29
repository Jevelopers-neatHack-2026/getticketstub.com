import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});

test('restricted links lead through the client to customer-entered events offline', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'restricted-journey-'));
  const env = {
    TICKETSTUB_DB: join(scratch, 'test.sqlite'),
    TICKETSTUB_HARNESS_EXPORT: undefined,
    TICKETSTUB_OPS_TELEMETRY: 'off',
    TICKETSTUB_FILES: join(scratch, 'files'),
    TICKETSTUB_RUNTIME_MODE: 'live',
    TICKETSTUB_RESEARCH_PROVIDER: 'anthropic',
    ANTHROPIC_API_KEY: undefined,
    TICKETMASTER_API_KEY: undefined,
    OPEN_METEO_API_KEY: undefined,
  };
  const previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  let setTransport;
  try {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const { POST } = await import('../src/app/api/research/route.ts');
    ({ setTransport } = await import('../src/server/intake-url.ts'));
    const { researchEvent, createManualEvent, failureCopy } = await import('../src/customer/studio/research/client.ts');
    let outbound = 0;
    let localCalls = 0;
    setTransport(async () => { outbound++; throw new Error('Unexpected page transport'); });
    globalThis.fetch = async (input, init) => {
      if (input !== '/api/research') {
        outbound++;
        throw new Error('Unexpected outbound fetch');
      }
      localCalls++;
      return POST(new Request('http://localhost/api/research', {
        ...init,
        headers: { ...init.headers, 'x-real-ip': `198.51.100.${localCalls}` },
      }));
    };

    const cases = [
      ['https://www.zeffy.com/fr-CA/ticketing/123e4567-e89b-12d3-a456-426614174000', 'zeffy', 'Zeffy', ''],
      ['https://seatgeek.ca/our-night-tickets/toronto-2026-10-15-8-pm/concert/987654', 'seatgeek', 'SeatGeek', 'our night'],
      ['https://www.viagogo.com/Concert-Tickets/Rock-and-Pop/Indie-Band-Tickets/E-123456', 'stubhub_na', 'viagogo', 'Indie Band Tickets'],
      ['https://viagogo.co.uk/Summer-Show/E-123', 'stubhub_na', 'viagogo', 'Summer Show'],
      ['https://www.stubhub.ca/our-night/event/42', 'stubhub_na', 'StubHub', 'our night'],
      ['https://www.stubhub.be/fr/concert-nuit/billets/456', 'stubhub_intl', 'StubHub International', 'concert nuit'],
      ['https://billetto.dk/e/farm-halloween-tickets-1977196', 'billetto', 'Billetto', 'farm halloween'],
    ];
    for (const [url, provider, label, title] of cases) {
      let failure;
      try {
        await researchEvent({ url: `${url}?utm_source=tracking-value#fragment-value` });
        assert.fail('Expected restricted research to fail');
      } catch (error) {
        failure = error;
      }
      assert.equal(failure.code, 'access_restricted', provider);
      const expectedCopy = `${label} doesn't let us read this page automatically. Enter the event details to make your stub.`;
      assert.equal(failure.message, expectedCopy, url);
      failure.message = 'Untrusted message';
      assert.equal(failureCopy(failure, 'Fallback'), expectedCopy, url);
      assert.deepEqual(failure.fallback, { kind: 'manual_event', provider, url, title });
      const details = { title: 'Customer corrected title', dateISO: '2028-06-15', venue: 'The Hall', city: '' };
      const event = await createManualEvent(details, failure.fallback.url);
      assert.equal(event.title, details.title);
      assert.equal(event.dateISO, details.dateISO);
      assert.equal(event.venue, details.venue);
      assert.ok(!event.city);
      assert.equal(event.sourceUrl, url);
      assert.ok(!JSON.stringify(event).includes('tracking-value'));
      assert.ok(!JSON.stringify(event).includes('fragment-value'));
      const facts = event.facts.filter((fact) => fact.id !== 'weather');
      assert.ok(facts.some((fact) => fact.id === 'date' && fact.value === details.dateISO));
      assert.ok(facts.some((fact) => fact.id === 'venue' && fact.value === details.venue));
      assert.ok(facts.every((fact) => fact.provenance === 'customer' && fact.source === 'Entered by you'));
      assert.equal(event.facts.find((fact) => fact.id === 'weather')?.provenance, 'pending');
    }
    assert.equal(localCalls, cases.length * 2);
    assert.equal(outbound, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setTransport?.();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(scratch, { recursive: true, force: true });
  }
  assert.equal(process.env.TICKETSTUB_HARNESS_EXPORT, previousEnv.TICKETSTUB_HARNESS_EXPORT);
  assert.equal(process.env.TICKETSTUB_OPS_TELEMETRY, previousEnv.TICKETSTUB_OPS_TELEMETRY);
});
