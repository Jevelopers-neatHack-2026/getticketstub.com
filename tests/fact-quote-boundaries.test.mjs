import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/customer/studio/research/factEvidence.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { supportsEnrichedFact } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

const roles = [
  ['opener', ['Opener', 'Support Act', 'Opening Act']],
  ['tour', ['Tour', 'Tour Name']],
  ['run', ['Run', 'Performance Run']],
];
const claim = (id, field, evidence = `${field}: Alpha`) => ({ id, label: `${field}: Alpha`, value: 'Alpha', evidence });

for (const [id, aliases] of roles) {
  for (const field of aliases) {
    test(`${id}: ${field} supports a single complete literal quote`, () => {
      const varied = field.replaceAll(' ', '\t\u00a0');
      const evidence = `${varied}: Alpha`;
      assert.equal(supportsEnrichedFact(`Venue: Hall; ${evidence}; Doors: Seven`, claim(id, field, evidence)), true);
      assert.equal(supportsEnrichedFact(evidence.toUpperCase(), claim(id, field, evidence)), true);
      if (field.includes(' ')) assert.equal(supportsEnrichedFact(evidence, claim(id, field)), false);
    });
    for (const competing of aliases) {
      test(`${id}: ${field} conflicts with whitespace-varied ${competing}`, () => {
        const other = competing.toUpperCase().replaceAll(' ', '  \t\u00a0');
        for (const separator of ['; ', '\n', '. ']) {
          assert.equal(supportsEnrichedFact(`${field}: Alpha${separator}${other}: Beta`, claim(id, field)), false);
        }
      });
    }
  }
}

test('unrelated fields do not count as competing assignments', () => {
  assert.equal(supportsEnrichedFact('Tour Name: Beta; Opener: Alpha; Performance Run: Gamma', claim('opener', 'Opener')), true);
});

test('quotes must include the whole value and be literal despite normalization', () => {
  assert.equal(supportsEnrichedFact('Opener: Alpha Band; Venue: Hall', claim('opener', 'Opener')), false);
  assert.equal(supportsEnrichedFact('Support  Act: Alpha', claim('opener', 'Support Act')), false);
  assert.equal(supportsEnrichedFact('A notable Opener: Alpha; Venue: Hall', claim('opener', 'Opener')), false);
});

test('uncertainty and the evidence length limit remain conservative', () => {
  assert.equal(supportsEnrichedFact('Opener: Alpha; Venue: unconfirmed', claim('opener', 'Opener')), false);
  const evidence = `Opener: ${'A'.repeat(2001)}`;
  assert.equal(supportsEnrichedFact(evidence, { id: 'opener', label: evidence, value: 'A'.repeat(2001), evidence }), false);
});
