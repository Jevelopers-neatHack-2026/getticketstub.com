import assert from 'node:assert/strict';

export async function assertManualGuidance(page) {
  const text = await page.eval('document.querySelector("input[name=title]").closest("section").innerText');
  assert.match(text, /We couldn’t find all the event details/);
}
