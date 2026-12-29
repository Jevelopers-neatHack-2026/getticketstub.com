import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { registerHooks } from 'node:module';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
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
    if (url.endsWith('.ts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const scratch = mkdtempSync(join(tmpdir(), 'ticketstub-klook-scope-'));
process.env.TICKETSTUB_DB = join(scratch, 'test.sqlite');
process.env.TICKETSTUB_FILES = join(scratch, 'files');
process.env.TICKETSTUB_RUNTIME_MODE = 'live';
process.env.TICKETSTUB_RESEARCH_PROVIDER = 'anthropic';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TICKETMASTER_API_KEY;
delete process.env.OPEN_METEO_API_KEY;

const { POST } = await import('../src/app/api/research/route.ts');
const { setTransport } = await import('../src/server/intake-url.ts');
const originalFetch = globalThis.fetch;
let fetchCalls = 0;
let requestSequence = 0;

beforeEach(() => {
  fetchCalls = 0;
  process.env.TICKETSTUB_RUNTIME_MODE = 'live';
  setTransport(async () => {
    fetchCalls++;
    throw new Error('Unexpected Klook request');
  });
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new Error('Unexpected upstream request');
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function request(url) {
  requestSequence++;
  return new Request('http://localhost/api/research', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-real-ip': `198.51.${Math.floor(requestSequence / 250)}.${(requestSequence % 250) + 1}`,
    },
    body: JSON.stringify({ url }),
  });
}

test('Klook activity product types refuse explicit travel products before fetch', async () => {
  const excluded = [
    ['https://klook.com/activity/101-japan-esim-5gb/?utm_source=synthetic&private=secret#frag', /SIM|Wi-?Fi/i],
    ['https://www.klook.com/en-US/activity/102-taiwan-sim-card/?ref=synthetic', /SIM|Wi-?Fi/i],
    ['https://www.klook.com/en-HK/activity/103-narita-airport-transfer/', /airport transfer/i],
    ['https://klook.com/activity/104-jr-rail-pass/', /rail pass/i],
  ];

  for (const [url, guidance] of excluded) {
    const response = await POST(request(url));
    assert.equal(response.status, 422, url);
    const body = await response.json();
    assert.equal(body.error.code, 'unsupported_url', url);
    assert.match(body.error.message, guidance, url);
    assert.match(body.error.message, /Klook/i, url);
  }
  assert.equal(fetchCalls, 0);
});

test('localized and unprefixed Klook event and attraction links stay on manual fallback and ask for a date', async () => {
  const accepted = [
    [
      'https://klook.com/event-detail/201-city-concert-ticket/?aid=99&private=secret#track',
      'city concert ticket',
      'https://www.klook.com/event-detail/201-city-concert-ticket/',
    ],
    [
      'https://www.klook.com/en-US/event-detail/202-harbour-night-show/',
      'harbour night show',
      'https://www.klook.com/en-US/event-detail/202-harbour-night-show/',
    ],
    [
      'https://klook.com/en-HK/activity/203-tokyo-tower-admission/?utm_campaign=test',
      'tokyo tower admission',
      'https://www.klook.com/en-HK/activity/203-tokyo-tower-admission/',
    ],
    [
      'https://www.klook.com/activity/204-railway-museum-admission/',
      'railway museum admission',
      'https://www.klook.com/activity/204-railway-museum-admission/',
    ],
    [
      'https://www.klook.com/en-US/activity/205-airport-express-observation-deck/',
      'airport express observation deck',
      'https://www.klook.com/en-US/activity/205-airport-express-observation-deck/',
    ],
  ];

  for (const [url, title, cleanUrl] of accepted) {
    const response = await POST(request(url));
    assert.equal(response.status, 422, url);
    const body = await response.json();
    assert.equal(body.error.code, 'access_restricted', url);
    assert.match(body.error.message, /Klook/i, url);
    assert.match(body.error.message, /visit or event date|event or visit date|date/i, url);
    assert.equal(body.fallback.provider, 'klook', url);
    assert.equal(body.fallback.title, title, url);
    assert.equal(body.fallback.url, cleanUrl, url);
  }
  assert.equal(fetchCalls, 0);
});

test('Klook hubs and non-activity routes refuse without fetching', async () => {
  for (const url of [
    'https://www.klook.com/',
    'https://www.klook.com/en-US/event/2-hong-kong/',
    'https://www.klook.com/en-US/destination/c124-los-angeles/1-things-to-do/',
    'https://www.klook.com/en-US/attractions/',
    'https://www.klook.com/en-US/hotels/detail/999-hotel-demo/',
    'https://www.klook.com/en-US/rails/detail/888-jr-pass/',
    'https://www.klook.com/en-US/airport-transfers/',
  ]) {
    const response = await POST(request(url));
    assert.equal(response.status, 422, url);
    const body = await response.json();
    assert.equal(body.error.code, 'unsupported_url', url);
    assert.match(body.error.message, /Klook/i, url);
  }
  assert.equal(fetchCalls, 0);
});
