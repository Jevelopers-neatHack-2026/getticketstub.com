import assert from 'node:assert/strict';
import { beforeEach, afterEach, test } from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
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
const scratch = mkdtempSync(join(tmpdir(), 'ticketstub-access-'));
process.env.TICKETSTUB_DB = join(scratch, 'test.sqlite');
process.env.TICKETSTUB_FILES = join(scratch, 'files');
process.env.TICKETSTUB_RUNTIME_MODE = 'live';
process.env.TICKETSTUB_RESEARCH_PROVIDER = 'anthropic';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TICKETMASTER_API_KEY;
delete process.env.OPEN_METEO_API_KEY;
const { POST } = await import('../src/app/api/research/route.ts');
const { setTransport } = await import('../src/server/intake-url.ts');
const { providerForUrl, isRestrictedEvent, readManualFallback } = await import('../src/customer/studio/research/access.ts');
const { memoryCollector, setOpsSink } = await import('../src/server/observability/sink.ts');
const originalFetch = globalThis.fetch;
let calls, sink;
beforeEach(() => {
  calls = 0;
  process.env.TICKETSTUB_RUNTIME_MODE = 'live';
  sink = memoryCollector(); setOpsSink(sink);
  setTransport(async () => { calls++; throw new Error('Unexpected event-page request'); });
  globalThis.fetch = async () => { throw new Error('Unexpected upstream request'); };
});
afterEach(() => { globalThis.fetch = originalFetch; setOpsSink(undefined); });
let ipSeq = 0;
const request = (body) => {
  ipSeq++;
  return new Request('http://localhost/api/research', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': `198.51.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}` },
    body: JSON.stringify(body),
  });
};
const manual = { title: 'Our night', dateISO: '2024-10-12', venue: 'The Hall', city: '' };

test('Facebook event URLs use a blank manual fallback without transport or sensitive telemetry', async () => {
  for (const host of ['facebook.com', 'www.facebook.com', 'm.facebook.com']) {
    for (const path of ['/events/12345', '/events/12345/']) {
      const res = await POST(request({url: `https://${host}${path}?private=secret#fragment`}));
      assert.equal(res.status, 422);
      const body = await res.json();
      assert.equal(body.error.code, 'access_restricted');
      assert.deepEqual(readManualFallback(body.fallback), {kind:'manual_event', provider:'facebook', url:`https://${host}${path}`, title:''});
      assert.match(body.error.message, /enter.*details/i);
    }
  }
  assert.equal(calls, 0);
  assert.ok(sink.events.some(e => e.fields.code === 'access_restricted' && e.fields.provider === 'facebook'));
  assert.ok(!JSON.stringify(sink.events).includes('secret'));
});

test('Facebook non-event paths are refused without transport', async () => {
  for (const path of ['/', '/events', '/events/', '/events/london', '/events/12/extra', '/events/12/34', '/groups/1', '/profile.php', '/login']) {
    const res = await POST(request({url:`https://www.facebook.com${path}`}));
    const body = await res.json();
    assert.equal(res.status, 422, path);
    assert.equal(body.error.code, 'unsupported_url', path);
    assert.match(body.error.message, /Facebook event link/i);
  }
  assert.equal(calls, 0);
});

test('lookalike and unlisted hosts are not classified as Facebook', () => {
  for (const host of ['facebook.com.example.com', 'notfacebook.com', 'business.facebook.com', 'fb.me']) {
    const url = new URL(`https://${host}/events/12345`);
    assert.equal(providerForUrl(url)?.id, undefined);
    assert.equal(isRestrictedEvent(url), false);
  }
});

test('demo mode retains demo-only behavior without transport', async () => {
  process.env.TICKETSTUB_RUNTIME_MODE = 'demo';
  const res = await POST(request({url:'https://m.facebook.com/events/12345'}));
  assert.equal((await res.json()).error.code, 'demo_only');
  const fixtureRes = await POST(request({url:'https://www.facebook.com/events/12345?ref=neathack'}));
  assert.equal(fixtureRes.status, 200);
  const fixture = await fixtureRes.json();
  assert.equal(fixture.title, 'neatHack 2026');
  assert.ok(fixture.facts.filter(f => f.provenance !== 'pending').every(f => f.provenance === 'simulated'));
  assert.equal(calls, 0);
});

test('support matrix states Facebook mode limits and does not claim fb.me refusal', () => {
  const matrix = readFileSync(new URL('../docs/support-matrix.md', import.meta.url), 'utf8');
  const status = matrix.match(/^Facebook status:.*$/m)?.[0] ?? '';
  const facebookRow = matrix.match(/^\| `facebook\.com\/events\/\{numeric-id\}`.*$/m)?.[0] ?? '';
  assert.match(status, /in live mode/);
  assert.match(status, /demo mode.*`demo_only` unless the full URL matches a demo fixture keyword/);
  assert.match(facebookRow, /demo mode returns `demo_only` unless the full URL matches a demo fixture keyword/);
  assert.match(facebookRow, /fixture-keyword query returning its simulated fixture/);
  assert.match(facebookRow, /unlisted and lookalike hosts are not classified/);
  assert.match(facebookRow, /does not prove `fb\.me` is refused or fetched without transport/);
  assert.doesNotMatch(facebookRow, /`fb\.me` refusal/);
});

test('manual submission keeps customer provenance and does not fetch Facebook', async () => {
  const res = await POST(request({url:'https://www.facebook.com/events/12345?track=secret', manual}));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, manual.title);
  assert.ok(event.facts.filter(f => f.id !== 'weather').every(f => f.provenance === 'customer' && f.source === 'Entered by you'));
  assert.equal(event.facts.find(f => f.id === 'weather').provenance, 'pending');
  assert.equal(calls, 0);
});
