import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/') || specifier.startsWith('.')) {
      const url = specifier.startsWith('@/')
        ? new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url)
        : new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return next(url, context);
  },
});
const { buildArtPrompt } = await import('../src/customer/studio/research/artPrompt.ts');
const fact = (value, extra = {}) => ({ id: 'weather', label: value, value, provenance: 'live', ...extra });
const prompt = (facts, vibe) => buildArtPrompt({ type: 'game', city: 'Leeds', venue: 'Ground', dateISO: '2026-03-01', facts }, vibe);
const weatherWords = /\b(?:rainy|snowy|dry, clear air|cold |warm |puddles|bare arms|winter coats)\b/i;

test('conflicts are unresolved in either order, including duplicates', () => {
  const rain = fact('rain'); const clear = fact('clear');
  for (const rows of [[rain, clear], [clear, rain], [rain, rain, clear]]) assert.equal(prompt(rows), prompt([]));
});

test('compatible repetitions and clear single sources retain their constraints', () => {
  assert.match(prompt([fact('rain'), fact('rain')]), /rainy, wet reflective streets/);
  assert.match(prompt([fact('snow, 2°C')]), /cold snowy/);
  assert.match(prompt([fact('sunny, 25°C')]), /warm dry, clear air/);
});

test('negation does not assert the negated condition or conflict with positive evidence', () => {
  for (const text of ['no rain', 'without snow', 'not sunny', 'rain-free', 'no rain or snow']) assert.equal(prompt([fact(text)]), prompt([]));
  for (const rows of [[fact('rain'), fact('no rain')], [fact('snow'), fact('no snow')]]) assert.equal(prompt(rows), prompt([]));
});

test('colon answers deny their condition without losing later observations', () => {
  for (const condition of ['Rain', 'Snow', 'Sunshine', 'Snow showers', 'Snow shower', 'Rain showers']) {
    const denial = fact(`${condition}: no`, { label: 'Weather' });
    const affirmative = fact(condition.split(' ')[0]);
    assert.equal(prompt([denial]), prompt([]), condition);
    for (const rows of [[denial, affirmative], [affirmative, denial]]) assert.equal(prompt(rows), prompt([]), condition);
    const splitPair = fact('no', { label: condition });
    assert.equal(prompt([splitPair]), prompt([]), condition);
    for (const rows of [[splitPair, affirmative], [affirmative, splitPair]]) assert.equal(prompt(rows), prompt([]), condition);
  }
  assert.equal(prompt([fact('Rain: no; snow', { label: 'Weather' })]), prompt([fact('snow')]));
});

test('negative predicates deny the preceding weather condition in either report order', () => {
  for (const [text, condition] of [
    ['Rain is not in the forecast', 'rain'],
    ['Snow showers were not in the forecast', 'snow'],
    ['Rain: none', 'rain'],
    ['Rain is not expected', 'rain'],
    ['Snow was not observed', 'snow'],
    ['Snow showers are not forecast', 'snow'],
    ['Rain has never been recorded', 'rain'],
    ["Sunshine isn't expected", 'sunny'],
    ['Rain not detected', 'rain'],
    ['Rain: not expected', 'rain'],
    ["Snow won't fall", 'snow'],
  ]) {
    const denial = fact(text, { label: 'Weather' });
    const positive = fact(condition);
    for (const rows of [[denial], [denial, positive], [positive, denial]]) {
      assert.equal(prompt(rows), prompt([]), text);
    }
  }
  assert.equal(prompt([fact('not expected', { label: 'Snow showers' }), fact('snow')]), prompt([]));
  assert.equal(prompt([fact('Rain is not expected, snow is likely')]), prompt([fact('snow')]));
  assert.equal(prompt([fact('Rain, not snow')]), prompt([fact('rain')]));
});

test('shared negative predicates deny every condition in a coordinated subject', () => {
  for (const text of ['Rain and snow: no', 'Snow and rain: no', 'Rain, heavy snow, and sunshine: none', 'Rain and snow are not expected', 'Snow and rain are not expected',
    'Rain, snow, and sunshine are not forecast', 'Snow or rain will not fall']) {
    const denial = fact(text, { label: 'Weather' });
    assert.equal(prompt([denial]), prompt([]), text);
    for (const condition of ['rain', 'snow']) {
      const positive = fact(condition, { label: 'Weather' });
      for (const rows of [[denial, positive], [positive, denial]]) assert.equal(prompt(rows), prompt([]), text);
    }
  }
});

test('independent affirmative predicates end comma-separated negation', () => {
  for (const text of ['No rain, snow: yes', 'Without rain, heavy snow: yes', 'No rain, snow is expected', 'No rain, snow will fall', 'No rain, snow falls', 'Without rain, heavy snow was observed']) {
    const mixed = fact(text, { label: 'Weather' });
    const snow = fact('snow', { label: 'Weather' });
    const clear = fact('clear', { label: 'Weather' });
    assert.equal(prompt([mixed]), prompt([snow]), text);
    for (const rows of [[mixed, clear], [clear, mixed]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('free suffix denies only its own condition', () => {
  for (const text of ['Snow-free with rain', 'snow-free and rain', 'rain-free with snow']) {
    const mixed = fact(text, { label: 'Weather' });
    const positive = fact(text.startsWith('rain') ? 'snow' : 'rain');
    const clear = fact('clear');
    assert.equal(prompt([mixed]), prompt([positive]), text);
    for (const rows of [[mixed, clear], [clear, mixed]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('comma-separated negated weather lists do not assert later items', () => {
  for (const text of ['No rain, snow, or hail', 'no rain, heavy snow, or hail', 'no rain, snow, showers', 'without snow, rain or sunshine',
    'No snow, sleet, or freezing rain', 'No rain, sleet, or blowing snow']) {
    assert.equal(prompt([fact(text)]), prompt([]), text);
  }
  assert.match(prompt([fact('no rain, 25°C')]), /warm /);
});

test('contrasting phrases keep affirmative rain separate from denied snow', () => {
  for (const text of ['Rain but no snow', 'No snow, but rain', 'Rain without snow', 'Rain and no snow']) {
    const mixed = fact(text);
    const clear = fact('clear');
    assert.equal(prompt([mixed]), prompt([fact('rain')]), text);
    for (const rows of [[mixed, clear], [clear, mixed]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('rainstorms imply rain and conflict with sunny reports in either order', () => {
  for (const text of ['rainstorm', 'rainstorms']) {
    const storm = fact(text);
    const sunny = fact('sunny');
    assert.match(prompt([storm]), /rainy, wet reflective streets/, text);
    for (const rows of [[storm, sunny], [sunny, storm]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('Open-Meteo place names contribute no weather evidence', () => {
  const source = 'Open-Meteo.com · place: GeoNames';
  const wet = fact('17°C max, 4 mm rain in Sunshine Coast', { label: '17°C · rain', source });
  const dry = fact('24.5°C max, 0 mm precipitation in Snow Hill (forecast)', { label: '25°C · dry', source });
  assert.equal(prompt([wet]), prompt([fact('rain')]));
  assert.equal(prompt([dry]), prompt([fact('25°C · dry')]));
});

test('warm weather does not exclude disputed snow in either order', () => {
  const snow = fact('snow'); const denied = fact('no snow, 25°C');
  for (const rows of [[snow, denied], [denied, snow]]) {
    assert.doesNotMatch(prompt(rows).split('\n').find(line => line.startsWith('Avoid:')), /\bsnow\b/);
  }
});

test('snow compounds are snowy on their own and unresolved against rain', () => {
  for (const text of ['snowstorm', 'snowstorms', 'snow showers', 'snow shower']) {
    const snow = fact(text); const rain = fact('rain');
    assert.match(prompt([snow]), /snowy/, text);
    for (const rows of [[snow, rain], [rain, snow]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('pending and uninformative rows do not mask usable evidence', () => {
  const pending = fact('rain', { provenance: 'pending' });
  assert.doesNotMatch(prompt([pending]), weatherWords);
  assert.match(prompt([pending, fact('clear')]), /dry, clear air/);
  assert.doesNotMatch(prompt([fact('Not known yet')]), weatherWords);
});

test('contradictory temperatures and weather do not create opposite instructions', () => {
  assert.doesNotMatch(prompt([fact('rain, 2°C'), fact('rain, 25°C')]), /cold |warm |winter coats|bare arms/);
  const result = prompt([fact('snow, 25°C')]);
  assert.ok(!(result.includes('snowy') && result.includes('winter coats, snow')));
});

test('scene styling, season, location and user mood remain intact', () => {
  const result = prompt([], 'moodier');
  for (const text of ['spring evening in Leeds', 'football ground', 'Ground', 'Ticket Orange #E4572E scarf', 'painterly vintage travel-poster', 'Mood: moodier.']) assert.ok(result.includes(text), text);
});

test('split weather answers apply to the whole label', () => {
  for (const value of ['no', 'none', 'not in the forecast']) {
    const denial = fact(value, { label: 'Rain and snow' });
    assert.equal(prompt([denial]), prompt([]), value);
    for (const positive of [fact('rain'), fact('snow')]) {
      assert.equal(prompt([positive, denial]), prompt([]), value);
      assert.equal(prompt([denial, positive]), prompt([]), value);
    }
  }
});

test('research validates performance cards and keeps them when remixing corrected weather', async t => {
  const { applyCorrection } = await import('../src/customer/studio/facts/corrections.ts');
  const { researchEvent, remixArtNoted } = await import('../src/customer/studio/research/client.ts');
  const card = { dateISO: '2026-03-01', venue: 'Hall' };
  const date = { id: 'date', label: 'Date', value: card.dateISO, source: 'Ticket Pia', provenance: 'live', confidence: 1 };
  const weather = fact('Not known yet', { source: 'Open-Meteo.com', provenance: 'pending', confidence: 0 });
  let performances = [{ ...card, venue: null }];
  let facts;
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    if (url === '/api/research') return Response.json({
      type: 'concert', title: 'Tour', facts: [{ ...date, performances }, weather],
    });
    facts = JSON.parse(request.body).event.facts;
    return Response.json({ kind: 'procedural', provenance: 'simulated' });
  });

  const input = { url: 'https://example.com/tour' };
  await assert.rejects(researchEvent(input), { code: 'unavailable' });
  performances = [card];
  const event = await researchEvent(input);
  const corrected = applyCorrection({ event, versions: [] }, { factId: event.facts[1].clientEntityKey, value: 'Rain' });
  await remixArtNoted(corrected);
  assert.deepEqual(facts[0], { ...date, performances: [card] });
  assert.equal(prompt(facts), prompt([fact('Rain')]));
});

test('quota fallback preserves corrected weather and removes upload markers from new art', async t => {
  const { applyCorrection } = await import('../src/customer/studio/facts/corrections.ts');
  const { remixArtNoted } = await import('../src/customer/studio/research/client.ts');
  const weather = fact('Not known yet', { provenance: 'pending', clientEntityKey: 'ce_weather' });
  const stub = { event: { type: 'game', facts: [weather] }, versions: [] };
  const corrected = applyCorrection(stub, { factId: 'ce_weather', value: 'Rain' });
  let requestBody;
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    requestBody = JSON.parse(request.body);
    return Response.json({ error: { code: 'art_limit' } }, { status: 429 });
  });
  const result = await remixArtNoted(corrected, 'own-asset');
  assert.equal(requestBody.vibe, 'own-asset');
  assert.equal(prompt(requestBody.event.facts), prompt([fact('Rain')]));
  assert.equal(requestBody.event.facts[0].provenance, 'customer');
  assert.equal(result.art.kind, 'procedural');
  assert.notEqual(result.art.vibe, 'own-asset');
  assert.equal(result.art.provenance, 'simulated');
  assert.ok(result.limitNote);
});

test('remix uses only the corrected pending row until undo', async t => {
  const { applyCorrection, undoCorrection } = await import('../src/customer/studio/facts/corrections.ts');
  const { remixArtNoted } = await import('../src/customer/studio/research/client.ts');
  const pending = { provenance: 'pending', confidence: 0, source: 'Open-Meteo.com' };
  const facts = [
    fact('Snow', { ...pending, clientEntityKey: 'ce_other' }),
    fact('Not known yet', { ...pending, clientEntityKey: 'ce_target' }),
  ];
  const stub = { event: { type: 'game', facts }, versions: [] };
  let rows;
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    rows = JSON.parse(request.body).event.facts;
    return Response.json({ kind: 'procedural', provenance: 'simulated' });
  });
  await remixArtNoted(stub);
  assert.equal(prompt(rows), prompt([]));
  const corrected = applyCorrection(stub, { factId: 'ce_target', value: 'Rain' });
  await remixArtNoted(corrected);
  assert.deepEqual(rows.map(row => row.provenance), ['pending', 'customer']);
  assert.ok(rows.every(row => !('clientEntityKey' in row)));
  assert.equal(prompt(rows), prompt([fact('Rain')]));
  assert.equal(corrected.event.facts[1].provenance, 'pending');
  await remixArtNoted(undoCorrection(corrected, 'ce_target'));
  assert.equal(rows[1].provenance, 'pending');
  assert.equal(rows[1].value, 'Not known yet');
  assert.equal(prompt(rows), prompt([]));
});

for (const [text, condition, conflict] of [
  ['It snowed', 'snow', 'rain'],
  ['It snows', 'snow', 'rain'],
  ['It rains', 'rain', 'sunny'],
  ['It drizzles', 'rain', 'sunny'],
  ['It rained', 'rain', 'sunny'],
  ['It drizzled', 'rain', 'sunny'],
  ['No rain, clear skies expected', 'clear', 'snow'],
  ['No rain, clear sky is forecast', 'clear', 'snow'],
  ['No snow, sunny skies expected', 'clear', 'rain'],
]) {
  test(`${text} supplies evidence and leaves conflicts unresolved`, () => {
    const observation = fact(text, { label: 'Weather' });
    const other = fact(conflict);
    assert.equal(prompt([observation]), prompt([fact(condition)]));
    for (const rows of [[observation, other], [other, observation]]) assert.equal(prompt(rows), prompt([]));
  });
}

for (const [label, value, condition] of [
  ['Rain', 'No.', 'rain'],
  ['Snow', 'None.', 'snow'],
  ['Rain and snow', 'No!', 'snow'],
  ['Weather', 'Rain has not fallen', 'rain'],
  ['Weather', 'Snow has not fallen', 'snow'],
  ['Weather', 'Clear skies are not expected', 'clear'],
]) {
  test(`${label}: ${value} denies only the reported condition(s)`, () => {
    const denial = fact(value, { label });
    const positive = fact(condition);
    const compatible = fact(condition === 'clear' ? 'rain' : 'sunny');
    assert.equal(prompt([denial]), prompt([]));
    for (const rows of [[denial, positive], [positive, denial]]) assert.equal(prompt(rows), prompt([]));
    for (const rows of [[denial, compatible], [compatible, denial]]) assert.equal(prompt(rows), prompt([compatible]));
  });
}

test('or and nor keep shared forecast predicates under negation', () => {
  for (const text of ['No rain, sleet, or snow expected', 'No rain, sleet, nor snow is expected']) {
    const denial = fact(text, { label: 'Weather' });
    const snow = fact('snow');
    const clear = fact('clear');
    assert.equal(prompt([denial]), prompt([]), text);
    for (const rows of [[denial, snow], [snow, denial]]) assert.equal(prompt(rows), prompt([]), text);
    for (const rows of [[denial, clear], [clear, denial]]) assert.equal(prompt(rows), prompt([clear]), text);
  }
});

test('weather confirmation preserves the summary through remix and undo', async t => {
  const { applyCorrection, undoCorrection } = await import('../src/customer/studio/facts/corrections.ts');
  const { remixArtNoted } = await import('../src/customer/studio/research/client.ts');
  const measurement = '24.5°C max, 0 mm precipitation in Snow Hill (forecast)';
  const weather = fact(measurement, { label: '25°C · dry', source: 'Open-Meteo.com', clientEntityKey: 'ce_weather' });
  const stub = { event: { type: 'game', facts: [weather] }, versions: [] };
  let rows;
  t.mock.method(globalThis, 'fetch', async (_, request) => {
    rows = JSON.parse(request.body).event.facts;
    return Response.json({ kind: 'procedural', provenance: 'simulated' });
  });
  const expected = prompt([weather]);
  assert.match(expected, /warm dry, clear air/);
  const confirmed = applyCorrection(stub, { factId: 'ce_weather', value: measurement });
  assert.equal(confirmed.event.facts[0].label, weather.label);
  await remixArtNoted(confirmed);
  assert.equal(prompt(rows), expected);
  await remixArtNoted(undoCorrection(confirmed, 'ce_weather'));
  assert.equal(prompt(rows), expected);
  assert.equal(rows[0].label, weather.label);
  assert.equal(prompt([fact(measurement, { label: measurement })]), prompt([fact('24.5°C max, 0 mm precipitation')]));
});

test('punctuated labels and auxiliary answers match inline denials', () => {
  for (const [label, answer, inline, condition] of [
    ['Rain', 'is not expected', 'Rain is not expected', 'rain'],
    ['Snow?', 'No.', 'Snow: no', 'snow'],
    ['Rain: ', "wasn’t observed", 'Rain was not observed', 'rain'],
    ['Snow showers?', 'have never been recorded', 'Snow showers have never been recorded', 'snow'],
    ['Clear skies?', 'are not forecast', 'Clear skies are not forecast', 'clear'],
  ]) {
    const denial = fact(answer, { label });
    assert.equal(prompt([denial]), prompt([fact(inline)]), label);
    for (const rows of [[denial, fact(condition)], [fact(condition), denial]]) assert.equal(prompt(rows), prompt([]), label);
  }
});

test('and starts an independent assertion but preserves shared denials', () => {
  for (const text of ['It did not rain and it snowed', 'No rain and snow fell', 'It never rains and it snows']) {
    const mixed = fact(text);
    const clear = fact('clear');
    assert.equal(prompt([mixed]), prompt([fact('snow')]), text);
    for (const rows of [[mixed, clear], [clear, mixed]]) assert.equal(prompt(rows), prompt([]), text);
  }
  for (const text of ['no rain and snow', 'no rain and snow expected']) {
    for (const positive of ['rain', 'snow']) assert.equal(prompt([fact(text), fact(positive)]), prompt([]), text);
  }
});

test('zero precipitation amounts deny only the measured condition', () => {
  for (const [text, condition] of [['0 mm rain', 'rain'], ['0.00mm of rainfall', 'rain'], ['Rain: 0 mm', 'rain'], ['0 cm snow', 'snow']]) {
    const zero = fact(text, { provenance: 'customer' });
    const positive = fact(condition);
    assert.equal(prompt([zero]), prompt([]), text);
    for (const rows of [[zero, positive], [positive, zero]]) assert.equal(prompt(rows), prompt([]), text);
    assert.equal(prompt([zero, fact('dry')]), prompt([fact('dry')]), text);
  }
  const split = fact('0.0 mm', { label: 'Rain?' });
  assert.equal(prompt([split]), prompt([]));
  assert.equal(prompt([split, fact('rain')]), prompt([]));
  for (const text of ['0.5 mm rain', '10.0 mm rain', 'Rain: 1 mm']) assert.equal(prompt([fact(text)]), prompt([fact('rain')]), text);
  assert.equal(prompt([fact('0 mm rain and snow')]), prompt([fact('snow')]));
});

test('split answers bind the leading response and keep later observations', () => {
  for (const [answer, remaining] of [
    ['No, 12°C', []],
    ['0 mm (forecast)', []],
    ['None expected, 2°C', [fact('2°C')]],
    ['None; 25°C', [fact('25°C')]],
    ['0.00 mm, snow: 2 cm', [fact('snow')]],
    ['No. Snow expected', [fact('snow')]],
  ]) {
    const inline = fact(`Rain: ${answer}`, { label: 'Weather' });
    const split = fact(answer, { label: 'Rain?' });
    for (const row of [inline, split]) {
      assert.equal(prompt([row]), prompt(remaining), answer);
      for (const rows of [[row, fact('rain')], [fact('rain'), row]]) {
        assert.equal(prompt(rows), prompt([...remaining, fact('no rain'), fact('rain')]), answer);
      }
    }
  }
});

test('inline and split answers keep no with the following weather subject', () => {
  for (const [label, value, expected] of [
    ['Rain', 'No snow', 'rain'],
    ['Snow', 'No heavy rain', 'snow'],
    ['Sunshine', 'No snow showers', 'clear'],
  ]) {
    const split = fact(value, { label });
    assert.equal(prompt([split]), prompt([fact(expected)]), value);
    for (const separator of [':', '?']) {
      const inline = fact(`${label}${separator} ${value}`);
      assert.equal(prompt([inline]), prompt([split]), inline.value);
    }
  }
});

test('inline weather questions bind answers just like split labels', () => {
  for (const [label, answer, condition] of [
    ['Rain?', 'No.', 'rain'],
    ['Snow?', 'None.', 'snow'],
    ['Rain and snow?', 'No!', 'rain'],
    ['Rain and snow?', 'No!', 'snow'],
    ['Clear skies?', 'Not expected.', 'clear'],
  ]) {
    const positive = fact(condition);
    for (const row of [fact(`${label} ${answer}`, { provenance: 'customer' }), fact(answer, { label })]) {
      for (const rows of [[row], [row, positive], [positive, row]]) assert.equal(prompt(rows), prompt([]), label);
    }
  }
  assert.equal(prompt([fact('No rain, snow? Yes.')]), prompt([fact('snow')]));
});

function assertZeroReading(row, condition) {
  const dry = fact('dry');
  const positive = fact(condition);
  for (const rows of [[row, dry], [dry, row]]) assert.equal(prompt(rows), prompt([dry]), row.value);
  for (const rows of [[row], [row, positive], [positive, row]]) assert.equal(prompt(rows), prompt([]), row.value);
}

test('a zero reading that repeats its subject leaves compatible dry reports intact', () => {
  for (const [label, value, condition] of [
    ['Rain', '0 mm of rainfall', 'rain'],
    ['Snow showers', '0.0 cm snowfall', 'snow'],
    ['Light rain', '0 inches of rain', 'rain'],
  ]) {
    for (const row of [fact(value, { label: `${label}?` }), fact(`${label}: ${value}`), fact(`${label}? ${value}`)]) {
      assertZeroReading(row, condition);
    }
  }
  assert.equal(prompt([fact('0 cm of snowfall', { label: 'Rain' })]), prompt([fact('rain')]));
});

test('parenthesized readings bind to precipitation and preserve positive amounts', () => {
  for (const [label, amount, condition] of [['Rain', '0.0 mm', 'rain'], ['Snow', '0 cm', 'snow']]) {
    for (const row of [fact(`${label} (${amount})`), fact(`(${amount})`, { label: `${label}?` })]) {
      assertZeroReading(row, condition);
    }
  }
  assert.equal(prompt([fact('Rain (0.5 mm)')]), prompt([fact('rain')]));
  assert.equal(prompt([fact('No rain, snow (2 cm)')]), prompt([fact('snow')]));
});

test('a trailing zero amount denies the whole precipitation list', () => {
  for (const label of ['Rain and snow', 'Snow or rain', 'Light rain, sleet, and heavy snow', 'Rainfall and snowfall']) {
    for (const row of [fact(`${label}: 0 mm`), fact('0.0 inches (forecast)', { label })]) {
      assert.equal(prompt([row]), prompt([]), label);
      for (const other of [fact('snow'), fact('rain')]) {
        for (const rows of [[row, other], [other, row]]) assert.equal(prompt(rows), prompt([]), label);
      }
    }
  }
  assert.equal(prompt([fact('0 mm snow and rain')]), prompt([fact('rain')]));
  assert.equal(prompt([fact('Clear, rain: 0 mm')]), prompt([fact('clear')]));
});

test('a positive measurement starts an independent observation after a denial', () => {
  for (const [text, condition] of [
    ['No rain, snow: 2 cm', 'snow'],
    ['No rain and heavy snow: 0.5 inches', 'snow'],
    ['Without snow, rainfall 1.2 mm', 'rain'],
    ['No snow and 2 mm of rain', 'rain'],
  ]) {
    const mixed = fact(text, { label: 'Weather' });
    const clear = fact('clear');
    assert.equal(prompt([mixed]), prompt([fact(condition)]), text);
    for (const rows of [[mixed, clear], [clear, mixed]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('shower and drizzle forms count as rain in observations and denials', () => {
  for (const form of ['Showery', 'Drizzling', 'Drizzly']) {
    const observation = fact(form);
    const sunny = fact('sunny');
    assert.equal(prompt([observation]), prompt([fact('rain')]), form);
    for (const rows of [[observation, sunny], [sunny, observation]]) assert.equal(prompt(rows), prompt([]), form);
    for (const denial of [fact('No', { label: form }), fact(`${form} is not expected`), fact(`No snow, ${form}`)]) {
      assert.equal(prompt([denial]), prompt([]), form);
      for (const rows of [[denial, fact('rain')], [fact('rain'), denial]]) assert.equal(prompt(rows), prompt([]), form);
    }
  }
});

test('standalone negative replies deny the question in inline and split forms', () => {
  for (const answer of ['Never', 'Not', 'Not at all', 'Never, 12°C']) {
    for (const row of [fact(`Rain? ${answer}`, { label: 'Weather' }), fact(answer, { label: 'Rain?' })]) {
      assertZeroReading(row, 'rain');
    }
  }
});

test('exclamation marks end negation before a separate observation', () => {
  for (const text of ['No rain! It snowed.', 'Without rain! Snow is expected.']) {
    const row = fact(text, { label: 'Weather' });
    assert.equal(prompt([row]), prompt([fact('snow')]), text);
    for (const rows of [[row, fact('clear')], [fact('clear'), row]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('a repeated denied subject consumes its question but a different one does not', () => {
  for (const [label, answer, condition] of [['Rain', 'No rain', 'rain'], ['Snow', 'No snow', 'snow'], ['Sunshine', 'No sunshine', 'clear']]) {
    for (const row of [fact(answer, { label: `${label}?` }), fact(`${label}? ${answer}`, { label: 'Weather' })]) {
      const compatible = fact(condition === 'clear' ? 'rain' : 'dry');
      assert.equal(prompt([row]), prompt([]), answer);
      for (const rows of [[row, compatible], [compatible, row]]) assert.equal(prompt(rows), prompt([compatible]), answer);
      for (const rows of [[row, fact(condition)], [fact(condition), row]]) assert.equal(prompt(rows), prompt([]), answer);
    }
  }
  assert.equal(prompt([fact('Rain? No rain. Sunny.', { label: 'Weather' })]), prompt([fact('sunny')]));
  assert.equal(prompt([fact('Rain: No snow', { label: 'Weather' })]), prompt([fact('rain')]));
  assertZeroReading(fact('Rain: No\nrain', { label: 'Weather' }), 'rain');
});

test('zero probability denies the named condition before or after it', () => {
  for (const [label, value, condition] of [
    ['Rain', '0%', 'rain'], ['Snow', '0.0% chance', 'snow'],
    ['Chance of rain', '0%', 'rain'], ['Probability of snow', '0.0%', 'snow'],
    ['Weather', '0% chance of rain', 'rain'], ['Weather', '0.00% probability of snow', 'snow'],
    ['Rain', '0% chance of rainfall', 'rain'],
  ]) {
    for (const row of [fact(value, { label }), fact(`${label}: ${value}`, { label: 'Weather' })]) assertZeroReading(row, condition);
  }
  const noSun = fact('Sunshine: 0% chance of sunshine', { label: 'Weather' });
  for (const rows of [[noSun], [noSun, fact('sunny')], [fact('sunny'), noSun]]) assert.equal(prompt(rows), prompt([]));
  assert.equal(prompt([fact('Rain: 10%')]), prompt([fact('rain')]));
  assert.equal(prompt([fact('Snow: 0% chance of rain')]), prompt([fact('snow')]));
});

test('a zero percentage directly before a condition denies only that condition', () => {
  for (const [value, condition] of [['0% rain', 'rain'], ['0.00 % heavy snow', 'snow'], ['.0% showers', 'rain']]) {
    for (const row of [fact(value, { label: 'Weather' }), fact(value), fact(value, { label: condition })]) {
      assertZeroReading(row, condition);
    }
  }
  assert.equal(prompt([fact('0% rain and snow')]), prompt([fact('snow')]));
  assert.equal(prompt([fact('0% rain: dry')]), prompt([fact('dry')]));
  assert.equal(prompt([fact('0% rain', { label: 'Snow' })]), prompt([fact('snow')]));
  assert.equal(prompt([fact('0.5% rain')]), prompt([fact('rain')]));
});

test('a zero percentage answers inline and split probability labels', () => {
  for (const [label, condition] of [['Rain chance', 'rain'], ['Snow probability', 'snow'], ['Risk of rain', 'rain']]) {
    for (const row of [fact('0%', { label }), fact(`${label}: 0%`, { label: 'Weather' })]) {
      assertZeroReading(row, condition);
    }
  }
});

test('positive probabilities after a denial start independent observations', () => {
  for (const [text, condition, other] of [
    ['No rain, snow: 80%', 'snow', 'clear'],
    ['No rain and heavy snow (0.5%)', 'snow', 'clear'],
    ['No snow, rain chance: 10%', 'rain', 'clear'],
    ['No snow and chance of rain: 60%', 'rain', 'clear'],
    ['No rain and 80% snow', 'snow', 'clear'],
    ['No snow and 20% chance of rain', 'rain', 'clear'],
    ['No rain, clear skies: 90%', 'clear', 'snow'],
  ]) {
    const mixed = fact(text, { label: 'Weather' });
    const conflict = fact(other);
    assert.equal(prompt([mixed]), prompt([fact(condition)]), text);
    for (const rows of [[mixed, conflict], [conflict, mixed]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('a trailing zero percentage stays with its label before another forecast', () => {
  for (const text of ['Rain: 0%\nSnow: 80%', 'Rain: 0% Snow (80%)', 'Rain: 0% Snow probability: 80%']) {
    const mixed = fact(text, { label: 'Weather' });
    assert.equal(prompt([mixed]), prompt([fact('snow')]), text);
  }
  assert.equal(prompt([fact('Rain: 0% Snow: 0%')]), prompt([]));
});

test('adjacent precipitation readings keep each amount with its own label', () => {
  for (const [first, second, condition] of [
    ['Rain: 0 mm', 'Snow: 2 cm', 'snow'],
    ['Snow: 2 cm', 'Rain: 0 mm', 'snow'],
    ['Snow: 0 cm', 'Rain 2 mm', 'rain'],
    ['Rain: 0 mm', 'Heavy snow (2 cm)', 'snow'],
  ]) {
    for (const separator of [' ', '\n']) {
      const row = fact(`${first}${separator}${second}`, { label: 'Weather' });
      assert.equal(prompt([row]), prompt([fact(condition)]), row.value);
    }
  }
  for (const text of ['Rain: 0 mm Snow: 0 cm', 'Snow: 0 cm\nRain: 0 mm']) {
    const row = fact(text, { label: 'Weather' });
    assertZeroReading(row, 'rain');
    assertZeroReading(row, 'snow');
  }
});

test('a zero reading leaves the next field to parse its own answer', () => {
  for (const [first, second, condition] of [
    ['Rain: 0%', 'Snow: yes', 'snow'],
    ['Rain: 0%', 'Snow: no', null],
    ['Rain: 0%', 'Snow 80%', 'snow'],
    ['Rain: 0%', 'Snow chance: yes', 'snow'],
    ['Snow: 0%', 'Clear skies: yes', 'clear'],
    ['Rain: 0 mm', 'Snow: yes', 'snow'],
    ['Rain: 0 mm', 'Snow: none', null],
    ['Rain: 0%', 'Snow 2 cm', 'snow'],
    ['Rain: 0 mm', 'Snow 80%', 'snow'],
  ]) {
    const row = fact(`${first} ${second}`, { label: 'Weather' });
    assert.equal(prompt([row]), prompt(condition ? [fact(condition)] : []), row.value);
    if (!condition) {
      assertZeroReading(row, 'rain');
      assertZeroReading(row, 'snow');
    }
  }
});

test('negative answers to probability labels work like zero percentages', () => {
  for (const [label, answer, condition] of [
    ['Rain chance', 'No', 'rain'],
    ['Snow probability', 'None', 'snow'],
    ['Rain risk', 'Never', 'rain'],
    ['Heavy snow chance', 'Not expected', 'snow'],
    ['Rain chance', 'No rainfall', 'rain'],
    ['Risk of snow', 'No', 'snow'],
  ]) {
    const zero = fact('0%', { label });
    for (const row of [fact(answer, { label }), fact(`${label}: ${answer}`, { label: 'Weather' })]) {
      assertZeroReading(row, condition);
      for (const other of [fact('clear'), fact(condition)]) {
        assert.equal(prompt([row, other]), prompt([zero, other]), row.value);
      }
    }
  }
  const adjacent = fact('Rain chance: No Snow probability: None', { label: 'Weather' });
  assertZeroReading(adjacent, 'rain');
  assertZeroReading(adjacent, 'snow');
});

test('a new line ends negation before an independent measured observation', () => {
  for (const [text, condition] of [
    ['No rain\nSnow: 2 cm', 'snow'],
    ['Without rain\r\n2 cm of snow', 'snow'],
    ['No snow\nRain (0.5 mm)', 'rain'],
    ['No rain\nSnow chance: 80%', 'snow'],
    ['No snow\n60% chance of rain', 'rain'],
  ]) {
    const row = fact(text, { label: 'Weather' });
    const clear = fact('clear');
    assert.equal(prompt([row]), prompt([fact(condition)]), text);
    for (const rows of [[row, clear], [clear, row]]) assert.equal(prompt(rows), prompt([]), text);
  }
  assert.equal(prompt([fact('No rain,\nheavy snow, or hail')]), prompt([]));
});

test('shared plural predicates keep coordinated subjects under negation', () => {
  const clear = fact('clear');
  for (const text of [
    'No rain and snow are expected',
    'No snow and heavy rain were observed',
    'No rain, sleet, and snow have fallen',
    'No rain, and snow do occur',
    'No rain, sleet, and snow expected',
  ]) {
    const row = fact(text, { label: 'Weather' });
    assert.equal(prompt([row]), prompt([]), text);
    for (const rows of [[row, clear], [clear, row]]) assert.equal(prompt(rows), prompt([clear]), text);
    for (const condition of ['rain', 'snow']) {
      const reported = fact(condition);
      for (const rows of [[row, reported], [reported, row]]) assert.equal(prompt(rows), prompt([]), text);
    }
  }
  for (const text of ['No rain and snow fell', 'No rain, snow is expected']) {
    const row = fact(text, { label: 'Weather' });
    assert.equal(prompt([row]), prompt([fact('snow')]), text);
    for (const rows of [[row, clear], [clear, row]]) assert.equal(prompt(rows), prompt([]), text);
  }
});

test('multiword negative predicates bind to their weather subjects', () => {
  for (const [text, conditions] of [
    ['Rain is not going to fall.', ['rain']],
    ["Snow isn't going to be observed.", ['snow']],
    ['Rain and heavy snow are not going to occur.', ['rain', 'snow']],
    ['Rain will not be falling.', ['rain']],
    ['Rain is not expected to fall.', ['rain']],
    ['Rain simply is not going to fall.', ['rain']],
  ]) {
    const dry = fact('dry');
    for (const row of [fact(text), fact(text, { label: 'Weather' })]) {
      assert.equal(prompt([row]), prompt([]), text);
      for (const rows of [[row, dry], [dry, row]]) {
        assert.equal(prompt(rows), prompt([dry]), text);
      }
      for (const condition of conditions) {
        const observed = fact(condition);
        for (const rows of [[row, observed], [observed, row]]) {
          assert.equal(prompt(rows), prompt([]), text);
        }
      }
    }
  }
  assertZeroReading(fact('Not going to fall.', { label: 'Rain?' }), 'rain');
  assert.equal(prompt([fact('Rain is not easy to predict. It snowed.')]), prompt([fact('snow')]));
});

test('unclassified negative predicates leave only their own assertion unresolved', () => {
  for (const row of [
    fact('Rain is not easy to predict'),
    fact('Rain is definitely not easy to predict'),
    fact('Rain is just not easy to predict'),
    fact('Rain does not look like snow'),
    fact('Rain does not look like\nheavy snow overnight'),
    fact('Rain is not expected to stop'),
    fact('Not suitable for travel', { label: 'Rain?' }),
  ]) {
    assert.equal(prompt([row]), prompt([]), row.value);
    for (const condition of ['dry', 'snow', 'rain']) {
      const observed = fact(condition);
      for (const rows of [[row, observed], [observed, row]]) {
        assert.equal(prompt(rows), prompt([observed]), row.value);
      }
    }
  }
});

test('a labeled zero leaves a following text forecast with its own subject', () => {
  for (const [reading, forecast, condition, denied] of [
    ['Rain: 0%', 'Snow: likely', 'snow', 'rain'],
    ['Rain: 0 mm', 'Snow: expected', 'snow', 'rain'],
    ['Rain: 0%', 'Heavy snow is likely', 'snow', 'rain'],
    ['Snow (0 cm)', 'Rain chance: slight', 'rain', 'snow'],
    ['Snow: 0.0%', 'Clear skies: all day', 'clear', 'snow'],
  ]) {
    for (const separator of [' ', '\n', '\r\n']) {
      const text = `${reading}${separator}${forecast}`;
      for (const row of [fact(text), fact(text, { label: 'Weather' })]) {
        assert.equal(prompt([row]), prompt([fact(condition)]), text);
        const contradictory = fact(denied);
        for (const rows of [[row, contradictory], [contradictory, row]]) {
          assert.equal(prompt(rows), prompt([]), text);
        }
      }
    }
  }
  assert.equal(prompt([fact('Rain: 0% chance\nSnow')]), prompt([fact('snow')]));
  const split = fact('0 mm\nSnow: expected', { label: 'Rain' });
  assert.equal(prompt([split]), prompt([fact('snow')]));
});

test('a new line ends negation before independent text and preserves wrapped lists', () => {
  const clear = fact('clear');
  for (const text of [
    'No rain\nIt snowed',
    'Without rain\r\nHeavy snow was observed',
    'No rain\nSnow fell',
    'No rain\nSnow: likely',
    'No rain,\nIt snowed',
    'No rain\nOvernight it snowed',
    'No rain\nSnow developed overnight',
    'No rain\nAt dusk, it snowed',
    'Rain: no\nSnow is likely',
  ]) {
    const row = fact(text, { label: 'Weather' });
    assert.equal(prompt([row]), prompt([fact('snow')]), text);
    for (const rows of [[row, clear], [clear, row]]) assert.equal(prompt(rows), prompt([]), text);
  }
  for (const text of [
    'No rain,\nheavy snow, or hail',
    'No rain\nor snow',
    'No rain and\nsnow',
    'No rain,\nsleet,\nand snow are expected',
  ]) {
    const row = fact(text, { label: 'Weather' });
    assertZeroReading(row, 'snow');
    assertZeroReading(row, 'rain');
  }
});

test('a separate text field stays independent after a comma or short answer', () => {
  for (const text of [
    'No rain, Snow: likely',
    'No rain and Snow: likely',
    'Rain: no Snow: likely',
    'Rain: no Snow is likely',
  ]) {
    assert.equal(prompt([fact(text)]), prompt([fact('snow')]), text);
  }
});
