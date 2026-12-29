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
const { openQuestions, requiredBlockers, applyCorrection, undoCorrection } = await import('../src/customer/studio/facts/corrections.ts');
const { setTransport } = await import('../src/server/intake-url.ts');
const { providerForUrl, isRestrictedEvent, isWaitingRoomHost, readManualFallback } = await import('../src/customer/studio/research/access.ts');
const { readManualDetails } = await import('../src/customer/studio/research/manual.ts');
const { memoryCollector, setOpsSink } = await import('../src/server/observability/sink.ts');
const fixtures = JSON.parse(readFileSync(new URL('../fixtures/research/access-challenges.json', import.meta.url)));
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

test('blocked Ticketmaster slug requires title confirmation after date and venue are answered, including after undo', async () => {
  setTransport(async () => new Response('blocked', { status: 403 }));
  const res = await POST(request({ url: 'https://www.ticketmaster.com/the-pale-hours-glasgow/event/1A2B3C4D5E' }));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.facts.find(f => f.id === 'title').provenance, 'pending');
  let stub = { event };
  stub = applyCorrection(stub, { factId: 'date', value: '2026-10-10' });
  stub = applyCorrection(stub, { factId: 'venue', value: 'The Hall' });
  assert.deepEqual(openQuestions(stub).filter(q => q.factId === 'title').map(q => q.required), [true]);
  assert.deepEqual(requiredBlockers(stub).map(q => q.factId), ['title']);
  const guess = stub.event.title;
  stub = applyCorrection(stub, { factId: 'title', value: guess });
  assert.deepEqual(requiredBlockers(stub), []);
  stub = undoCorrection(stub, 'title');
  assert.equal(stub.event.title, guess);
  assert.deepEqual(requiredBlockers(stub).map(q => q.factId), ['title']);
  stub = applyCorrection(stub, { factId: 'title', value: 'A different title' });
  assert.deepEqual(requiredBlockers(stub), []);
});

test('provider recognition uses exact roots and subdomain boundaries', () => {
  for (const [host, id] of [['axs.com','axs'],['www.seatgeek.com','seatgeek'],['seatgeek.ca','seatgeek'],['stubhub.com','stubhub_na'],['www.stubhub.ca','stubhub_na'],['www.viagogo.com','stubhub_na'],['www.viagogo.co.uk','stubhub_na'],['stubhub.co.uk','stubhub_intl'],['www.stubhub.ie','stubhub_intl'],['www.stubhub.de','stubhub_intl'],['www.stubhub.mx','stubhub_intl'],['ra.co','ra'],['www.residentadvisor.net','ra'],['www.eventim.de','eventim'],['www.eventim.at','eventim'],['www.eventim.us','eventim'],['seetickets.us','see_tickets'],['www.seetickets.fr','see_tickets'],['www.seetickets.nl','see_tickets'],['shotgun.live','shotgun'],['etix.com','etix'],['www.tixr.com','tixr'],['www.skiddle.com','skiddle'],['www.zeffy.com','zeffy'],['www.ticketsource.co.uk','ticketsource'],['www.ticketsource.us','ticketsource'],['www.ticketsource.eu','ticketsource'],['premier.ticketek.com.au','ticketek'],['www.ticketek.co.nz','ticketek'],['dubai.platinumlist.net','platinumlist'],['riyadh.platinumlist.net','platinumlist'],['klook.com','klook'],['www.klook.com','klook'],['kkday.com','kkday'],['www.kkday.com','kkday'],['in.bookmyshow.com','bookmyshow'],['billetto.co.uk','billetto'],['www.billetto.dk','billetto'],['billetto.se','billetto'],['go.billetto.com','billetto'],['kktix.com','kktix'],['www.kktix.com','kktix'],['organizer.kktix.cc','kktix'],['fienta.com','fienta'],['www.puntoticket.com','puntoticket'],['milwaukeekrampusnacht.ticketbud.com','ticketbud'],['www.eventbee.com','eventbee'],['www.moshtix.com.au','moshtix'],['world.nol.com','nolworld'],['eplus.jp','eplus'],['www.thaiticketmajor.com','thaiticketmajor'],['www.oztix.com.au','oztix'],['streetfood-arendal.ticketco.events','ticketco'],['ticketpass.org','ticketpass'],['www.sistic.com.sg','sistic'],['www.sympla.com.br','sympla'],['www.showpass.com','showpass'],['t.pia.jp','ticketpia'],['www.ticketmelon.com','ticketmelon'],['loudoun.ticketspice.com','ticketspice'],['springgala.eventcreate.com','eventcreate'],['gardens.simpletix.com','simpletix'],['www.onthestage.tickets','onthestage'],['www.trybooking.co.uk','trybooking'],['www.quicket.co.za','quicket'],['qkt.io','quicket'],['www.ticketino.com','ticketino'],['peatix.com','peatix'],['www.fatsoma.com','fatsoma'],['my.weezevent.com','weezevent'],['www.district.in','district'],['www.district.ae','district']]) {
    assert.equal(providerForUrl(new URL(`https://${host}/`))?.id, id);
    assert.equal(providerForUrl(new URL(`https://${host}.evil.example/`)), undefined);
  }
  for (const host of ['evilra.co','ra.co.evil.com','unverified.ra.co','www.de.ra.co','de.ra.co.evil.com','ja.ra.co.evil.com','notaxs.com','notzeffy.com','ticketsource.com.evil.example','stubhub.com.au','www.stubhub.com.au','support.stubhub.ie','support.stubhub.com','evil.stubhub.com','www.seatgeek.ca','eventim.ch','www.eventim.ch','seetickets.de','www.seetickets.de','queue.platinumlist.net','ticketek.co.uk','evil.ticketek.com.au','notklook.com','evil.klook.com','notkkday.com','evil.kkday.com','www.bookmyshow.com','bookmyshow.evil.com','billetto.co.uk.evil.example','kktix.cc.example.com','notkktix.cc','support.kktix.com','www.organizer.kktix.cc','notticketspice.com','noteventcreate.com','notsimpletix.com','evil.onthestage.tickets','evil.trybooking.co.uk','evil.quicket.co.za','evil.peatix.com','ticketino.ch','ticketino.de','ticketino.at','evil.weezevent.com']) assert.equal(providerForUrl(new URL(`https://${host}/`)), undefined);
});
test('RA numeric event paths are recognised, non-events are not', () => {
  for (const path of ['/events/2200000','/events/2200000/?ref=x']) assert.ok(isRestrictedEvent(new URL(`https://ra.co${path}`)));
  for (const path of ['/','/events/us/newyork','/dj/example','/events/2200000/extra','/events/not-an-id']) assert.equal(isRestrictedEvent(new URL(`https://ra.co${path}`)), false);
});
test('RA event requests return manual fallback without any fetch, including legacy and verified locale hosts', async () => {
  for (const host of ['ra.co','www.ra.co','residentadvisor.net','www.residentadvisor.net','ra.co.','de.ra.co','ja.ra.co','DE.RA.CO','ja.ra.co.']) {
    const res = await POST(request({url:`https://${host}/events/2200000?private=secret#fragment`}));
    assert.equal(res.status,422);
    const body=await res.json();
    assert.equal(body.error.code,'access_restricted'); assert.equal(body.fallback.provider,'ra');
    assert.equal(body.fallback.title,''); assert.ok(!body.fallback.url.includes('private'));
  }
  assert.equal(calls,0);
  assert.ok(sink.events.some(e=>e.fields.code==='access_restricted'&&e.fields.provider==='ra'));
  assert.ok(!JSON.stringify(sink.events).includes('secret'));
});
test('preview keeps demo-only outcome for RA and performs no fetch', async () => {
  process.env.TICKETSTUB_RUNTIME_MODE='demo';
  for (const host of ['ra.co','de.ra.co','ja.ra.co']) {
    const res=await POST(request({url:`https://${host}/events/2200000`}));
    assert.equal((await res.json()).error.code,'demo_only');
  }
  assert.equal(calls,0);
});
test('RA listing, profile and private API paths are rejected without fetching on every verified host',async()=>{
  for (const host of ['ra.co','www.residentadvisor.net','de.ra.co','ja.ra.co']) {
    for (const path of ['/','/events/us/newyork','/dj/example','/club/1','/promoters/1','/api/events','/graphql']) {
      const res=await POST(request({url:`https://${host}${path}`}));
      assert.equal((await res.json()).error.code,'unsupported_url',`${host}${path}`);
    }
  }
  assert.equal(calls,0);
});
test('verified locale fallbacks preserve the event destination but drop tracking parameters',async()=>{
  for (const host of ['de.ra.co','ja.ra.co']) {
    const body=await (await POST(request({url:`https://${host}/events/2200000?private=secret#track`}))).json();
    const fallback=readManualFallback(body.fallback);
    assert.equal(fallback.url,`https://${host}/events/2200000`);
    assert.equal(fallback.provider,'ra');
    assert.equal(fallback.title,'');
  }
  assert.equal(calls,0);
});
test('Shotgun offers manual entry on every path of its two hosts without fetching', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const [url, title] of [
    ['https://shotgun.live/', ''],
    ['https://shotgun.live/events', ''],
    ['https://shotgun.live/artists/dj-x', ''],
    ['https://shotgun.live/venues/club-y', ''],
    ['https://www.shotgun.live/another/path/42', ''],
    ['https://www.shotgun.live/events/night-show', 'night show'],
  ]) {
    const res = await POST(request({ url: `${url}?utm_source=test#details` }));
    assert.equal(res.status, 422, url);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted', url);
    assert.match(body.error.message, /Shotgun.*Enter the event details/, url);
    assert.deepEqual(body.fallback, { kind: 'manual_event', provider: 'shotgun', url, title });
  }
  assert.equal(calls, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('Shotgun excludes other subdomains and lookalikes even with an apparent event slug', () => {
  for (const host of ['tickets.shotgun.live', 'notshotgun.live', 'www.shotgun.live.example']) {
    const url = new URL(`https://${host}/en/events/night-show`);
    assert.equal(providerForUrl(url), undefined, host);
    assert.equal(isRestrictedEvent(url), false, host);
  }
});

for (const fixture of fixtures.cases) test(`${fixture.name} never reaches parsing or retry`, async () => {
  setTransport(async()=>{calls++;return new Response(fixture.body,{status:fixture.status,headers:fixture.headers});});
  const res=await POST(request({url:'https://www.skiddle.com/whats-on/London/The-Hall/our-night/42/?secret=value'}));
  const body=await res.json();
  assert.equal(res.status,422); assert.equal(body.error.code,'access_restricted');
  assert.equal(body.fallback.provider,'skiddle'); assert.equal(body.fallback.title,'');
  assert.equal(calls,1); assert.equal(sink.events.filter(e=>e.name==='source_parse').length,0);
  assert.ok(sink.events.some(e=>e.name==='source_fetch'&&e.fields.outcome==='access_restricted'));
  assert.ok(!JSON.stringify(sink.events).includes('our-night'));
});

test('SeatGeek, EVENTIM, and See Tickets short-circuit pre-fetch, canonicalize migration aliases, and classify resets/timeouts without retries', async () => {
  const sgRes = await POST(request({ url: 'https://seatgeek.ca/our-night-tickets/toronto-2026-10-15-8-pm/concert/987654?aid=1' }));
  assert.equal(sgRes.status, 422);
  const sgBody = await sgRes.json();
  assert.equal(sgBody.error.code, 'access_restricted');
  assert.equal(sgBody.fallback.provider, 'seatgeek');
  assert.equal(sgBody.fallback.title, 'our night');
  assert.ok(!sgBody.fallback.url.includes('aid=1'));

  const evRes = await POST(request({ url: 'https://www.eventim.de/event/indie-band-berlin-123456/?affiliate=foo' }));
  assert.equal(evRes.status, 422);
  const evBody = await evRes.json();
  assert.equal(evBody.fallback.provider, 'eventim');
  assert.equal(evBody.fallback.title, 'indie band berlin');

  const stUs = await POST(request({ url: 'https://www.seetickets.us/event/summer-show/998877?utm=1' }));
  assert.equal(stUs.status, 422);
  const stUsBody = await stUs.json();
  assert.equal(stUsBody.fallback.provider, 'see_tickets');
  assert.equal(stUsBody.fallback.title, 'summer show');
  assert.equal(stUsBody.fallback.url, 'https://www.eventim.us/event/summer-show/998877');

  const stFr = await POST(request({ url: 'https://www.seetickets.fr/event/nuit-blanche/paris-hall/112233' }));
  assert.equal(stFr.status, 422);
  assert.equal((await stFr.json()).fallback.url, 'https://www.seetickets.com/fr/event/nuit-blanche/paris-hall/112233');

  const stNl = await POST(request({ url: 'https://www.seetickets.nl/event/amsterdam-night/paradiso/445566' }));
  assert.equal(stNl.status, 422);
  assert.equal((await stNl.json()).fallback.url, 'https://www.seetickets.com/nl/event/amsterdam-night/paradiso/445566');

  for (const nonEventUrl of [
    'https://seatgeek.com/',
    'https://seatgeek.com/our-night-tickets',
    'https://seatgeek.com/venues/metro',
    'https://www.eventim.com/',
    'https://www.eventim.at/',
    'https://www.eventim.de/artist/indie-band/',
    'https://www.seetickets.com/',
    'https://www.seetickets.com/fr/',
    'https://www.seetickets.com/venues/paradiso',
  ]) {
    const refRes = await POST(request({ url: nonEventUrl }));
    assert.equal(refRes.status, 422, nonEventUrl);
    assert.equal((await refRes.json()).error.code, 'unsupported_url', nonEventUrl);
  }
  assert.equal(calls, 0);

  // Resets and timeouts on a recognised restricted host must not retry or return a stub.
  setTransport(async () => { calls++; throw new TypeError('fetch failed: HTTP/2 stream reset'); });
  const resetRes = await POST(request({ url: 'https://www.skiddle.com/whats-on/London/The-Hall/our-night/42/' }));
  assert.equal(resetRes.status, 422);
  assert.equal((await resetRes.json()).error.code, 'access_restricted');
  assert.equal(calls, 1);

  calls = 0;
  setTransport(async () => { calls++; throw new DOMException('timeout', 'TimeoutError'); });
  const timeoutRes = await POST(request({ url: 'https://www.skiddle.com/whats-on/London/The-Hall/our-night/42/' }));
  assert.equal(timeoutRes.status, 422);
  assert.equal((await timeoutRes.json()).error.code, 'access_restricted');
  assert.equal(calls, 1);
});

test('Ticketek and Platinumlist short-circuit pre-fetch, refuse non-events, and intercept Queue-it redirects before queue token reuse', async () => {
  const tkAu = await POST(request({ url: 'https://premier.ticketek.com.au/shows/show.aspx?sh=TAYLOR26&utm_source=ig' }));
  assert.equal(tkAu.status, 422);
  const tkAuBody = await tkAu.json();
  assert.equal(tkAuBody.error.code, 'access_restricted');
  assert.equal(tkAuBody.fallback.provider, 'ticketek');
  assert.equal(tkAuBody.fallback.title, '');
  assert.equal(tkAuBody.fallback.url, 'https://premier.ticketek.com.au/shows/show.aspx?sh=TAYLOR26');

  const tkNz = await POST(request({ url: 'https://premier.ticketek.co.nz/shows/show.aspx?sh=ALLBLACKS26' }));
  assert.equal(tkNz.status, 422);
  assert.equal((await tkNz.json()).fallback.provider, 'ticketek');

  const plDubai = await POST(request({ url: 'https://dubai.platinumlist.net/event-tickets/95432/desert-beats-live?ref=ad' }));
  assert.equal(plDubai.status, 422);
  const plBody = await plDubai.json();
  assert.equal(plBody.error.code, 'access_restricted');
  assert.equal(plBody.fallback.provider, 'platinumlist');
  assert.equal(plBody.fallback.title, 'desert beats live');
  assert.ok(!plBody.fallback.url.includes('ref=ad'));

  const plRiyadh = await POST(request({ url: 'https://riyadh.platinumlist.net/event-tickets/11223/soundstorm-2026' }));
  assert.equal(plRiyadh.status, 422);
  assert.equal((await plRiyadh.json()).fallback.provider, 'platinumlist');

  for (const nonEventUrl of [
    'https://premier.ticketek.com.au/',
    'https://www.ticketek.com.au/venues/sydney-opera-house',
    'https://premier.ticketek.com.au/shows/show.aspx',
    'https://dubai.platinumlist.net/event',
    'https://dubai.platinumlist.net/attractions/desert-safari',
    'https://riyadh.platinumlist.net/tours/city-tour',
  ]) {
    const refRes = await POST(request({ url: nonEventUrl }));
    assert.equal(refRes.status, 422, nonEventUrl);
    assert.equal((await refRes.json()).error.code, 'unsupported_url', nonEventUrl);
  }
  assert.equal(calls, 0);

  // A Queue-it waiting-room redirect is intercepted before transport (0 requests to queue.platinumlist.net).
  const requested = [];
  setTransport(async (requestedUrl) => {
    requested.push(requestedUrl.href);
    return new Response(null, {
      status: 302,
      headers: { location: 'https://queue.platinumlist.net/?c=platinumlist&e=protectallsite&queueittoken=secret' },
    });
  });
  const queueRes = await POST(request({ url: 'https://example.com/platinumlist-redirect' }));
  assert.equal(queueRes.status, 422);
  assert.equal((await queueRes.json()).error.code, 'access_restricted');
  assert.deepEqual(requested, ['https://example.com/platinumlist-redirect']);
  assert.ok(sink.events.some((e) => e.name === 'source_fetch' && e.fields.outcome === 'access_restricted'));
});

test('isWaitingRoomHost blocks known Queue-it/waiting-room hosts without banning legitimate queue.* tenant subdomains', async () => {
  for (const waitingRoom of [
    'https://queue.platinumlist.net/',
    'https://queue.platinumlist.net./',
    'https://queue.ticketmelon.com/',
    'https://vendor.queue-it.net/?c=vendor&e=sale',
    'https://queue.vendor.example/?c=vendor&e=sale2026',
    'https://queue.vendor.example/?QueueItToken=abc123',
  ]) {
    assert.equal(isWaitingRoomHost(new URL(waitingRoom)), true, waitingRoom);
  }

  for (const legitimate of [
    'https://queue.eventcreate.com/',
    'https://queue.ticketspice.com/fair',
    'https://queue.simpletix.com/e/live-show',
    'https://queue.ticketco.events/no/en/e/my_event',
    'https://queue.vendor.example/?c=onlyone',
    'https://example.com/?c=vendor&e=sale2026',
  ]) {
    assert.equal(isWaitingRoomHost(new URL(legitimate)), false, legitimate);
  }

  // Legitimate `queue.*` EventCreate and TicketSpice pages must fetch and parse normally.
  globalThis.fetch = async () => Response.json({ results: [] });
  setTransport(async () => new Response(readFileSync(new URL('../fixtures/research/eventcreate/charity-gala.synthetic.html', import.meta.url), 'utf8'), { status: 200 }));
  const ecRes = await POST(request({ url: 'https://queue.eventcreate.com/' }));
  assert.equal(ecRes.status, 200);
  assert.equal((await ecRes.json()).title, 'Spring Charity Gala 2026');

  setTransport(async () => new Response(readFileSync(new URL('../fixtures/research/ticketspice/harvest-fair.synthetic.html', import.meta.url), 'utf8'), { status: 200 }));
  const tsRes = await POST(request({ url: 'https://queue.ticketspice.com/fair' }));
  assert.equal(tsRes.status, 200);
  assert.equal((await tsRes.json()).title, 'County Harvest Fair 2026');

  // Real Queue-it redirects on custom `queue.*` hosts with Queue-it query markers are still intercepted pre-hop.
  for (const redirectTarget of [
    'https://vendor.queue-it.net/?c=vendor&e=sale',
    'https://queue.vendor.example/?c=vendor&e=sale2026',
    'https://queue.vendor.example/?queueittoken=secret',
  ]) {
    const requested = [];
    setTransport(async (requestedUrl) => {
      requested.push(requestedUrl.href);
      return new Response(null, { status: 302, headers: { location: redirectTarget } });
    });
    const res = await POST(request({ url: 'https://example.com/drop-redirect' }));
    assert.equal(res.status, 422, redirectTarget);
    assert.equal((await res.json()).error.code, 'access_restricted', redirectTarget);
    assert.deepEqual(requested, ['https://example.com/drop-redirect']);
  }
});

test('StubHub NA / viagogo and StubHub International are disjoint, short-circuit pre-fetch, and exclude .com.au', async () => {
  const naCases = [
    ['https://www.stubhub.com/our-night-tickets/event/42/?secret=value', 'our night tickets', 'StubHub'],
    ['https://www.stubhub.ca/jazz-fest-tickets/event/100', 'jazz fest tickets', 'StubHub'],
    ['https://stubhub.com/viagogo-tickets/E-42', 'viagogo tickets', 'StubHub'],
    ['https://www.viagogo.com/Concert-Tickets/Rock-and-Pop/Indie-Band-Tickets/E-123456?utm=1', 'Indie Band Tickets', 'viagogo'],
    ['https://www.viagogo.co.uk/Sports-Tickets/Football/Arsenal-Tickets/E-999', 'Arsenal Tickets', 'viagogo'],
    ['https://VIAGOGO.COM./our-night/event/42', 'our night', 'viagogo'],
  ];
  for (const [url, title, label] of naCases) {
    const res = await POST(request({ url }));
    assert.equal(res.status, 422, url);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted', url);
    assert.equal(body.error.message, `${label} doesn't let us read this page automatically. Enter the event details to make your stub.`, url);
    assert.equal(body.fallback.provider, 'stubhub_na', url);
    assert.equal(body.fallback.title, title, url);
    assert.ok(!body.fallback.url.includes('secret') && !body.fallback.url.includes('utm'));
  }

  for (const host of ['support.viagogo.com', 'viagogo.com.example', 'viagogo.ca', 'stubhub.com.au']) {
    assert.equal(providerForUrl(new URL(`https://${host}/show/E-123`)), undefined, host);
  }

  const intlHosts = [
    'stubhub.ie', 'stubhub.co.uk', 'stubhub.es', 'stubhub.dk', 'stubhub.fi', 'stubhub.gr',
    'stubhub.fr', 'stubhub.it', 'stubhub.pt', 'stubhub.pl', 'stubhub.se', 'stubhub.nl',
    'stubhub.lu', 'stubhub.cz', 'stubhub.be', 'stubhub.co.at', 'stubhub.de', 'stubhub.mx',
  ];
  for (const host of intlHosts) {
    const res = await POST(request({ url: `https://www.${host}/city-derby-tickets/event/555` }));
    assert.equal(res.status, 422, host);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted', host);
    assert.match(body.error.message, /^StubHub International /, host);
    assert.equal(body.fallback.provider, 'stubhub_intl', host);
    assert.equal(body.fallback.title, 'city derby tickets', host);
  }
  for (const langUrl of [
    'https://www.stubhub.lu/de/summer-show/event/123',
    'https://www.stubhub.be/fr/concert-nuit/billets/456',
    'https://www.stubhub.es/concierto-madrid/entradas/789',
  ]) {
    const res = await POST(request({ url: langUrl }));
    assert.equal(res.status, 422, langUrl);
    assert.equal((await res.json()).fallback.provider, 'stubhub_intl', langUrl);
  }
  for (const sluglessUrl of [
    'https://www.stubhub.de/de/event/123',
    'https://www.stubhub.be/fr/billets/456',
  ]) {
    const res = await POST(request({ url: sluglessUrl }));
    assert.equal(res.status, 422, sluglessUrl);
    const body = await res.json();
    assert.equal(body.fallback.provider, 'stubhub_intl', sluglessUrl);
    assert.equal(body.fallback.title, '', sluglessUrl);
  }

  for (const nonEventUrl of [
    'https://www.stubhub.com/',
    'https://www.stubhub.com/performer/1234',
    'https://www.viagogo.com/Concert-Tickets',
    'https://www.stubhub.co.uk/',
    'https://www.stubhub.de/search?q=berlin',
    'https://www.stubhub.lu/de',
  ]) {
    const res = await POST(request({ url: nonEventUrl }));
    assert.equal(res.status, 422, nonEventUrl);
    assert.equal((await res.json()).error.code, 'unsupported_url', nonEventUrl);
  }
  assert.equal(calls, 0);
});

test('AXS event links offer manual entry and keep confirmed facts customer-entered without requests', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const url of [
    'https://axs.com/events/42/our-night',
    'https://WWW.AXS.COM/au/events/42/our-night',
    'https://www.axs.com/uk/events/42/our-night',
  ]) {
    const res = await POST(request({ url: `${url}?utm_source=test#details` }));
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted');
    assert.equal(body.error.message, "AXS doesn't let us read its event pages automatically. Check these details and we'll make your stub.");
    const fallback = readManualFallback(body.fallback);
    assert.deepEqual(fallback, { kind: 'manual_event', provider: 'axs', url: new URL(url).href, title: 'our night' });

    const submitted = await POST(request({ url: fallback.url, manual }));
    assert.equal(submitted.status, 200);
    const event = await submitted.json();
    assert.equal(event.title, manual.title);
    assert.equal(event.sourceUrl, fallback.url);
    for (const id of ['date', 'venue']) {
      const fact = event.facts.find(f => f.id === id);
      assert.equal(fact.provenance, 'customer');
      assert.equal(fact.source, 'Entered by you');
    }
    assert.equal(event.facts.find(f => f.id === 'weather').provenance, 'pending');
    assert.ok(!event.facts.some(f => f.provenance === 'live'));
  }
  assert.equal(calls, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('AXS guidance excludes lookalikes and non-event links', async () => {
  for (const host of ['axs.com.evil.example', 'notaxs.com']) {
    const url = new URL(`https://${host}/events/42/our-night`);
    assert.equal(providerForUrl(url), undefined);
    assert.equal(isRestrictedEvent(url), false);
  }
  const res = await POST(request({ url: 'https://axs.com/search?q=night' }));
  const body = await res.json();
  assert.equal(body.error.code, 'unsupported_url');
  assert.equal(body.fallback, undefined);
  assert.equal(calls, 0);
});

test('AXS, Shotgun, Etix, and Tixr event links short-circuit before fetch and prefill slugs while non-events refuse', async () => {
  const cases = [
    ['axs', 'https://www.axs.com/uk/events/42/our-night?secret=x', 'our night', [
      'https://www.axs.com/', 'https://www.axs.com/venues/123', 'https://www.axs.com/artists/456',
    ]],
    ['shotgun', 'https://shotgun.live/en/events/midnight-warehouse?utm=1', 'midnight warehouse', []],
    ['etix', 'https://www.etix.com/ticket/p/123456/summer-gala?cobrand=x', 'summer gala', [
      'https://www.etix.com/', 'https://www.etix.com/ticket/online/', 'https://www.etix.com/ticket/v/999/the-hall',
    ]],
    ['tixr', 'https://www.tixr.com/groups/ernestpromotionsuk/events/autumn-jam-98765?ref=abc', 'autumn jam', [
      'https://www.tixr.com/', 'https://www.tixr.com/groups/ernestpromotionsuk', 'https://www.tixr.com/creators/demo',
    ]],
  ];
  for (const [provider, eventUrl, expectedTitle, nonEvents] of cases) {
    const res = await POST(request({ url: eventUrl }));
    assert.equal(res.status, 422, eventUrl);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted', eventUrl);
    assert.equal(body.fallback.provider, provider, eventUrl);
    assert.equal(body.fallback.title, expectedTitle, eventUrl);
    assert.ok(!body.fallback.url.includes('secret') && !body.fallback.url.includes('utm') && !body.fallback.url.includes('ref'));
    for (const nonEventUrl of nonEvents) {
      const refRes = await POST(request({ url: nonEventUrl }));
      assert.equal(refRes.status, 422, nonEventUrl);
      assert.equal((await refRes.json()).error.code, 'unsupported_url', nonEventUrl);
    }
  }
  const etixPerfRes = await POST(request({ url: 'https://www.etix.com/ticket/online/performanceSearch.jsp?performance_id=777&utm=1' }));
  assert.equal(etixPerfRes.status, 422);
  const etixPerfBody = await etixPerfRes.json();
  assert.equal(etixPerfBody.error.code, 'access_restricted');
  assert.equal(etixPerfBody.fallback.url, 'https://www.etix.com/ticket/online/performanceSearch.jsp?performance_id=777');
  assert.equal(calls, 0);
});

test('Zeffy ticketing links in en-US, en-CA and fr-CA offer manual entry without fetching', async () => {
  for (const [path, title] of [
    ['/en-US/ticketing/charity-gala', 'charity gala'],
    ['/en-CA/ticketing/winter-benefit', 'winter benefit'],
    ['/fr-CA/ticketing/gala-solidaire', 'gala solidaire'],
    ['/fr-CA/ticketing/123e4567-e89b-12d3-a456-426614174000', ''],
  ]) {
    const url = `https://www.zeffy.com${path}`;
    const res = await POST(request({ url: `${url}?utm_source=test#details` }));
    assert.equal(res.status, 422, path);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted', path);
    assert.equal(body.error.message, "Zeffy doesn't let us read this page automatically. Enter the event details to make your stub.", path);
    assert.deepEqual(body.fallback, { kind: 'manual_event', provider: 'zeffy', url, title }, path);
    assert.equal(calls, 0, path);
  }
});

test('TicketSource short-circuits before fetch and canonicalizes .us/.eu; both Zeffy and TicketSource refuse non-events', async () => {
  const tsUs = await POST(request({ url: 'https://www.ticketsource.us/the-org/indie-night/t-xyz123?ref=x' }));
  assert.equal(tsUs.status, 422);
  const tsUsBody = await tsUs.json();
  assert.equal(tsUsBody.error.code, 'access_restricted');
  assert.equal(tsUsBody.fallback.provider, 'ticketsource');
  assert.equal(tsUsBody.fallback.title, 'indie night');
  assert.equal(tsUsBody.fallback.url, 'https://www.ticketsource.com/the-org/indie-night/t-xyz123');

  const tsEu = await POST(request({ url: 'https://www.ticketsource.eu/whats-on/london/the-hall/summer-fest/e-abc123' }));
  assert.equal(tsEu.status, 422);
  const tsEuBody = await tsEu.json();
  assert.equal(tsEuBody.fallback.title, 'summer fest');
  assert.equal(tsEuBody.fallback.url, 'https://www.ticketsource.com/whats-on/london/the-hall/summer-fest/e-abc123');

  for (const nonEventUrl of [
    'https://www.zeffy.com/',
    'https://www.zeffy.com/home/',
    'https://www.zeffy.com/en-US/donation-form/annual-fund',
    'https://www.zeffy.com/en-US/fundraising/spring-drive',
    'https://www.zeffy.com/en-US/team/volunteers',
    'https://www.ticketsource.co.uk/',
    'https://www.ticketsource.co.uk/the-org',
    'https://www.ticketsource.co.uk/whats-on/london/the-hall',
    'https://www.ticketsource.com/features',
  ]) {
    const refRes = await POST(request({ url: nonEventUrl }));
    assert.equal(refRes.status, 422, nonEventUrl);
    assert.equal((await refRes.json()).error.code, 'unsupported_url', nonEventUrl);
  }
  assert.equal(calls, 0);
});

test('Klook and KKday short-circuit pre-fetch, canonicalize apex to www, prompt for KKday visit date, and refuse non-events', async () => {
  const klEvent = await POST(request({ url: 'https://klook.com/en-US/event-detail/102000923-bts-world-tour-arirang-sg/?aid=99' }));
  assert.equal(klEvent.status, 422);
  const klEventBody = await klEvent.json();
  assert.equal(klEventBody.error.code, 'access_restricted');
  assert.equal(klEventBody.fallback.provider, 'klook');
  assert.equal(klEventBody.fallback.title, 'bts world tour arirang sg');
  assert.equal(klEventBody.fallback.url, 'https://www.klook.com/en-US/event-detail/102000923-bts-world-tour-arirang-sg/');

  const klAct = await POST(request({ url: 'https://www.klook.com/activity/12345-tokyo-tower-admission/' }));
  assert.equal(klAct.status, 422);
  const klActBody = await klAct.json();
  assert.equal(klActBody.fallback.provider, 'klook');
  assert.equal(klActBody.fallback.title, 'tokyo tower admission');

  const kkProd = await POST(request({ url: 'https://kkday.com/en-us/product/12345-universal-studios-ticket?utm_source=x' }));
  assert.equal(kkProd.status, 422);
  const kkBody = await kkProd.json();
  assert.equal(kkBody.error.code, 'access_restricted');
  assert.match(kkBody.error.message, /visit date|event or visit date/i);
  assert.equal(kkBody.fallback.provider, 'kkday');
  assert.equal(kkBody.fallback.title, 'universal studios ticket');
  assert.equal(kkBody.fallback.url, 'https://www.kkday.com/en-us/product/12345-universal-studios-ticket');

  for (const nonEventUrl of [
    'https://www.klook.com/',
    'https://www.klook.com/en-US/event/2-hong-kong/',
    'https://www.klook.com/en-US/event/coureg/1014-taiwan/',
    'https://www.klook.com/en-US/destination/c124-los-angeles/1-things-to-do/',
    'https://www.klook.com/en-US/attractions/',
    'https://www.klook.com/en-US/hotels/detail/999-hotel-demo/',
    'https://www.klook.com/en-US/rails/detail/888-jr-pass/',
    'https://www.klook.com/en-US/airport-transfers/',
    'https://www.kkday.com/',
    'https://www.kkday.com/en/destination/us-united-states',
    'https://www.kkday.com/en/blog/top-shows',
    'https://www.kkday.com/en/product/99999-japan-esim-5gb',
    'https://www.kkday.com/en/product/88888-narita-airport-transfer',
    'https://www.kkday.com/en/product/77777-jr-rail-pass',
  ]) {
    const refRes = await POST(request({ url: nonEventUrl }));
    assert.equal(refRes.status, 422, nonEventUrl);
    assert.equal((await refRes.json()).error.code, 'unsupported_url', nonEventUrl);
  }
  assert.equal(calls, 0);
});
test('BookMyShow, Billetto, and KKTIX short-circuit pre-fetch, refuse BookMyShow movies, chooser/marketing, and organiser roots', async () => {
  for (const [bmsUrl, bmsTitle] of [
    ['https://in.bookmyshow.com/events/coldplay-mumbai/ET00412345?utm=1', 'coldplay mumbai'],
    ['https://in.bookmyshow.com/plays/the-mousetrap/ET00111222', 'the mousetrap'],
    ['https://in.bookmyshow.com/sports/ipl-qualifier/ET00333444', 'ipl qualifier'],
  ]) {
    const res = await POST(request({ url: bmsUrl }));
    assert.equal(res.status, 422, bmsUrl);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted', bmsUrl);
    assert.equal(body.fallback.provider, 'bookmyshow', bmsUrl);
    assert.equal(body.fallback.title, bmsTitle, bmsUrl);
    assert.ok(!body.fallback.url.includes('utm'), bmsUrl);
  }

  const movieRes = await POST(request({ url: 'https://in.bookmyshow.com/movies/mumbai/dune-part-two/ET00331567' }));
  assert.equal(movieRes.status, 422);
  const movieBody = await movieRes.json();
  assert.equal(movieBody.error.code, 'unsupported_url');
  assert.match(movieBody.error.message, /movies aren't supported yet/i);

  for (const bilHost of ['billetto.co.uk', 'billetto.dk', 'www.billetto.de', 'billetto.nl', 'billetto.fr', 'billetto.ie']) {
    const res = await POST(request({ url: `https://${bilHost}/e/farm-halloween-tickets-1977196?fbclid=1` }));
    assert.equal(res.status, 422, bilHost);
    const body = await res.json();
    assert.equal(body.error.code, 'access_restricted', bilHost);
    assert.equal(body.fallback.provider, 'billetto', bilHost);
    assert.equal(body.fallback.title, 'farm halloween', bilHost);
    assert.ok(!body.fallback.url.includes('fbclid'), bilHost);
  }

  const kktixSub = await POST(request({ url: 'https://demo-org.kktix.cc/events/taipei-indie-night?ref=tw' }));
  assert.equal(kktixSub.status, 422);
  const kktixSubBody = await kktixSub.json();
  assert.equal(kktixSubBody.error.code, 'access_restricted');
  assert.equal(kktixSubBody.fallback.provider, 'kktix');
  assert.equal(kktixSubBody.fallback.title, 'taipei indie night');
  assert.ok(!kktixSubBody.fallback.url.includes('ref=tw'));

  const kktixMain = await POST(request({ url: 'https://kktix.com/events/hk-showcase' }));
  assert.equal(kktixMain.status, 422);
  assert.equal((await kktixMain.json()).fallback.provider, 'kktix');

  for (const nonEventUrl of [
    'https://in.bookmyshow.com/',
    'https://in.bookmyshow.com/explore/home/mumbai',
    'https://billetto.com/',
    'https://billetto.co.uk/',
    'https://go.billetto.com/en-gb/pricing',
    'https://demo-org.kktix.cc/',
    'https://kktix.com/',
    'https://kktix.com/events',
  ]) {
    const refRes = await POST(request({ url: nonEventUrl }));
    assert.equal(refRes.status, 422, nonEventUrl);
    assert.equal((await refRes.json()).error.code, 'unsupported_url', nonEventUrl);
  }
  assert.equal(calls, 0);
});
test('unknown blocked provider gets a generic actionable fallback',async()=>{
  setTransport(async()=>new Response('<title>Access Denied</title>',{status:403}));
  const body=await (await POST(request({url:'https://example.com/event'}))).json();
  assert.equal(body.fallback.provider,'unknown'); assert.match(body.error.message,/This site/);
});
test('ordinary errors and timeouts stay distinct from access restrictions',async()=>{
  setTransport(async()=>{calls++;return new Response('missing',{status:404});});
  let body=await (await POST(request({url:'https://example.com/event'}))).json();
  assert.equal(body.error.code,'unreadable_link'); assert.equal(body.fallback,undefined);
  setTransport(async()=>{throw new DOMException('timeout','TimeoutError');});
  body=await (await POST(request({url:'https://example.com/event'}))).json();
  assert.equal(body.error.code,'unreadable_link');
  assert.ok(sink.events.some(e=>e.name==='source_fetch'&&e.fields.outcome==='timeout'));
});
test('normal HTML mentioning a security company still parses',async()=>{
  setTransport(async()=>new Response('<title>Cloudflare community meetup</title>'));
  const res=await POST(request({url:'https://example.com/event'}));
  assert.equal(res.status,200); assert.equal((await res.json()).title,'Cloudflare community meetup');
});
test('manual validation rejects absent, malformed, oversized and impossible values',()=>{
  for (const value of [null,{}, {...manual,title:' '},{...manual,dateISO:'2024-02-30'},{...manual,title:'a'.repeat(201)},{...manual,city:'x\n'},{...manual,extra:'x'}]) assert.equal(readManualDetails(value),undefined);
  assert.ok(readManualDetails({...manual,dateISO:'2024-02-29'}));
  assert.equal(readManualFallback({kind:'manual_event',url:'javascript:alert(1)',title:''}),undefined);
});
test('manual event never fetches the blocked page and preserves customer provenance',async()=>{
  const res=await POST(request({url:'https://ra.co/events/2200000',manual}));
  assert.equal(res.status,200); const event=await res.json();
  assert.equal(event.title,manual.title); assert.equal(calls,0);
  assert.ok(event.facts.filter(f=>f.id!=='weather').every(f=>f.provenance==='customer'&&f.source==='Entered by you'));
  assert.equal(event.facts.find(f=>f.id==='weather').provenance,'pending');
});
test('manual source URL still passes the public intake boundary',async()=>{
  for (const url of ['http://127.0.0.1/private','https://u:p@ra.co/events/1','file:///etc/passwd']) {
    const res=await POST(request({url,manual})); assert.equal(res.status,422); assert.equal((await res.json()).error.code,'unsupported_url');
  }
  const res=await POST(request({manual:{...manual,dateISO:'2024-02-30'}})); assert.equal(res.status,400);
});
test('weather uses supplied city/date and remains a separate live source',async()=>{
  const seen=[];
  const dateISO = new Date().toISOString().slice(0,10);
  globalThis.fetch=async(url)=>{
    seen.push(url);
    if (url.startsWith('https://geocoding-api.open-meteo.com/')) return Response.json({results:[{latitude:55.86,longitude:-4.25,name:'Glasgow'}]});
    assert.ok(url.startsWith('https://api.open-meteo.com/'));
    return Response.json({daily:{temperature_2m_max:[12],precipitation_sum:[1]}});
  };
  const res=await POST(request({url:'https://ra.co/events/2200000',manual:{...manual,city:'Glasgow',dateISO}}));
  const event=await res.json(); assert.equal(res.status,200); assert.equal(calls,0);
  assert.equal(seen.length,2); assert.match(seen[0],/name=Glasgow/); assert.ok(seen[1].includes(`start_date=${dateISO}`));
  assert.equal(event.facts.find(f=>f.id==='weather').provenance,'live');
  assert.equal(event.facts.find(f=>f.id==='date').provenance,'customer');
});

test('Batch C4a/C4b attributionOnly providers attribute restricted and private_manual fallbacks without short-circuiting', async () => {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };

  for (const [sampleUrl, expectedId] of [
    ['https://loudoun.ticketspice.com/harvest-fair', 'ticketspice'],
    ['https://springgala.eventcreate.com/', 'eventcreate'],
    ['https://gardens.simpletix.com/e/lantern-night-walk-101', 'simpletix'],
    ['https://www.onthestage.tickets/show/civic-theatre/hadestown-teen-edition', 'onthestage'],
    ['https://www.trybooking.co.uk/UK5678', 'trybooking'],
    ['https://www.quicket.co.za/events/284910-cape-town-indie-night', 'quicket'],
    ['https://peatix.com/event/5555555', 'peatix'],
  ]) {
    const spec = providerForUrl(new URL(sampleUrl));
    assert.equal(spec?.id, expectedId, sampleUrl);
    assert.equal(spec?.attributionOnly, true, sampleUrl);
    assert.equal(isRestrictedEvent(new URL(sampleUrl)), false, sampleUrl);
  }

  // private_manual (empty JS shell) attributes fallback.provider instead of emitting "unknown"
  setTransport(async () => new Response('<html><head></head><body><div id="app"></div></body></html>', { status: 200 }));
  const shellRes = await POST(request({ url: 'https://loudoun.ticketspice.com/harvest-fair' }));
  assert.equal(shellRes.status, 422);
  const shellBody = await shellRes.json();
  assert.equal(shellBody.error.code, 'access_restricted');
  assert.equal(shellBody.fallback.provider, 'ticketspice');
  assert.equal(shellBody.fallback.title, 'Harvest Fair');
  assert.ok(sink.events.some((e) => e.fields.code === 'access_restricted' && e.fields.provider === 'ticketspice'));

  // 403 challenge attributes fallback.provider cleanly
  setTransport(async () => new Response('<html><title>Just a moment...</title></html>', {
    status: 403,
    headers: { 'cf-mitigated': 'challenge' },
  }));
  const cfRes = await POST(request({ url: 'https://www.quicket.co.za/events/284910-cape-town-indie-night' }));
  assert.equal(cfRes.status, 422);
  const cfBody = await cfRes.json();
  assert.equal(cfBody.error.code, 'access_restricted');
  assert.equal(cfBody.fallback.provider, 'quicket');
  assert.ok(sink.events.some((e) => e.fields.code === 'access_restricted' && e.fields.provider === 'quicket'));
});
