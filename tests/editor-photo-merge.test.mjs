import { test } from 'node:test';
import assert from 'node:assert/strict';
import './analytics-hooks.mjs';
import { MemoryPhotoBatch } from '../src/customer/studio/editor/memory-photo-batch.ts';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup() {
  const batch = new MemoryPhotoBatch();
  const changes = [], events = [];
  let draft = { id: 'one', photos: ['old'], personal: { note: 'before' }, versions: ['v1'], event: { facts: ['old'] } };
  const commit = (next) => { draft = next; changes.push(next); batch.commit(next, commit); };
  const handlers = { pending: () => events.push('pending'), success: (count) => events.push(`success:${count}`), error: () => events.push('error'), settled: () => events.push('settled') };
  batch.mount(); batch.commit(draft, commit);
  return { batch, changes, events, handlers, commit, get draft() { return draft; } };
}

test('delayed photos merge into the latest committed draft and preserve existing photos', async () => {
  const s = setup(), file = deferred();
  const job = s.batch.add(['file'], () => file.promise, s.handlers);
  s.commit({ ...s.draft, personal: { note: 'edited' }, versions: ['v1', 'v2'], event: { facts: ['new'] } });
  file.resolve('new photo'); await job;
  assert.deepEqual(s.draft.photos, ['old', 'new photo']);
  assert.equal(s.draft.personal.note, 'edited');
  assert.deepEqual(s.draft.versions, ['v1', 'v2']);
  assert.deepEqual(s.draft.event.facts, ['new']);
  assert.deepEqual(s.events, ['pending', 'success:2', 'settled']);
});

test('a second rapid selection is refused while the first is pending', async () => {
  const s = setup(), file = deferred(); let reads = 0;
  const job = s.batch.add(['first'], () => { reads++; return file.promise; }, s.handlers);
  await s.batch.add(['second'], () => { reads++; return Promise.resolve('second'); }, s.handlers);
  assert.equal(reads, 1); file.resolve('first'); await job;
  assert.deepEqual(s.draft.photos, ['old', 'first']);
});

test('a rejected file leaves the draft unchanged and permits retry', async () => {
  const s = setup();
  await s.batch.add(['good', 'bad'], (file) => file === 'bad' ? Promise.reject(new Error('bad')) : Promise.resolve('good'), s.handlers);
  assert.equal(s.changes.length, 0); assert.deepEqual(s.events, ['pending', 'error', 'settled']);
  await s.batch.add(['retry'], () => Promise.resolve('retry'), s.handlers);
  assert.deepEqual(s.draft.photos, ['old', 'retry']);
});

test('project replacement and unmount discard late successes and errors', async () => {
  for (const mode of ['replace', 'unmount', 'replace-back', 'reject']) {
    const s = setup(), file = deferred();
    const job = s.batch.add(['file'], () => file.promise, s.handlers);
    if (mode === 'unmount') s.batch.unmount();
    else { s.commit({ ...s.draft, id: 'two', photos: [] }); if (mode === 'replace-back') s.commit({ ...s.draft, id: 'one' }); }
    const changes = s.changes.length, events = s.events.length;
    if (mode === 'reject') file.reject(new Error('bad')); else file.resolve('late');
    await job;
    assert.equal(s.changes.length, changes, mode); assert.equal(s.events.length, events, mode);
  }
});
