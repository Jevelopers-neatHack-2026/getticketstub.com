import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { assertManualGuidance } from '../scripts/lib/manual-entry-guidance.mjs';

test('browser guidance assertion checks the manual section for the current copy', async () => {
  let sectionText = 'We couldn’t find all the event details. You can still make a stub by entering them here.';
  const document = {
    body: { innerText: sectionText },
    querySelector(selector) {
      assert.equal(selector, 'input[name=title]');
      return { closest(tag) { assert.equal(tag, 'section'); return { innerText: sectionText }; } };
    },
  };
  const page = { eval: async expression => runInNewContext(expression, { document }) };
  await assertManualGuidance(page);
  sectionText = 'Resident Advisor blocks automated page reads';
  await assert.rejects(assertManualGuidance(page), /We couldn’t find all the event details/);
});
