import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPhotoActions } from '../src/app/s/[token]/memory-photos.ts';

function fixture() {
  let incarnation = 1, wall = { id: 'a', photos: ['old'], title: 'original' }, displayed = structuredClone(wall), active = true, reject = false, unreadable = false;
  const messages = [], events = [], writes = [];
  const actions = createPhotoActions({
    id: 'a', incarnation: 1, isActive: () => active,
    read: () => unreadable ? null : wall && ({ stub: structuredClone(wall), incarnation }),
    retire: replaced => { active = false; messages.push({ replaced, ok: false }); },
    write: next => { writes.push(next); if (reject) return false; wall = structuredClone(next); return true; },
    display: next => { displayed = next; },
    say: (text, ok, retry, operation) => messages.push({ text, ok: !!ok, retry, operation }),
    addedEvent: (result, count) => events.push({ result, count }),
    removedEvent: (storage, count) => events.push({ storage, count }),
    added: () => {},
    decode: file => file(),
  });
  return { actions, messages, events, writes, get wall() { return wall; }, set wall(v) { wall = v; }, get displayed() { return displayed; }, set active(v) { active = v; }, set reject(v) { reject = v; }, set unreadable(v) { unreadable = v; }, set incarnation(v) { incarnation = v; } };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

for (const failure of ['write', 'read', 'changed photos']) {
  test(`a ${failure} failure during removal does not discard a pending addition`, async () => {
    const f = fixture(), d = deferred();
    const pending = f.actions.add([() => d.promise]);
    if (failure === 'write') f.reject = true;
    if (failure === 'read') f.unreadable = true;
    f.actions.remove(0, failure === 'changed photos' ? ['stale'] : ['old']);
    if (failure !== 'changed photos') assert.equal(f.messages.at(-1).retry.kind, 'remove');
    else assert.match(f.messages.at(-1).text, /photos changed/i);
    f.reject = false; f.unreadable = false;
    d.resolve('new'); await pending;
    assert.deepEqual(f.wall.photos, ['old', 'new']);
    assert.equal(f.messages.at(-1).ok, true);
  });
}

test('refused additions and removals preserve saved display and allow retry', async () => {
  const f = fixture(); f.reject = true;
  await f.actions.add([async () => 'new']);
  assert.deepEqual(f.displayed.photos, ['old']); assert.deepEqual(f.wall.photos, ['old']);
  assert.match(f.messages.at(-1).text, /try again/i); assert.equal(f.messages.some(m => m.ok), false);
  f.actions.remove(0, f.displayed.photos); assert.deepEqual(f.displayed.photos, ['old']); assert.deepEqual(f.wall.photos, ['old']);
  assert.match(f.messages.at(-1).text, /try again/i); assert.equal(f.messages.some(m => m.ok), false);
  f.reject = false; await f.actions.add([async () => 'new']);
  assert.deepEqual(f.wall.photos, ['old', 'new']); assert.equal(f.messages.at(-1).ok, true);
  f.actions.remove(0, f.displayed.photos); assert.deepEqual(f.wall.photos, ['new']); assert.equal(f.messages.at(-1).ok, true);
});

test('mixed reads save readable files, report unreadable files, and respect limits', async () => {
  const f = fixture(); f.wall.photos = Array.from({length: 11}, (_, i) => `p${i}`);
  let calls = 0;
  await f.actions.add([() => { calls++; return 'a'; }, () => { calls++; return null; }, () => { calls++; throw Error('unreadable'); }, ...Array.from({length: 5}, (_, i) => () => { calls++; return `n${i}`; })]);
  assert.equal(calls, 6); assert.equal(f.wall.photos.length, 12);
  assert.match(f.messages.at(-1).text, /couldn.t read/i); assert.equal(f.messages.at(-1).ok, true);
  const writes = f.writes.length; await f.actions.add([async () => null]);
  assert.equal(f.writes.length, writes); assert.equal(f.messages.at(-1).ok, false);
});

test('navigation and removal cancel pending reads, while newer wall edits survive', async () => {
  const f = fixture(); let d = deferred(); let pending = f.actions.add([() => d.promise]);
  f.active = false; d.resolve('late'); await pending;
  assert.equal(f.writes.length, 0); assert.deepEqual(f.displayed.photos, ['old']);
  f.active = true; d = deferred(); pending = f.actions.add([() => d.promise]);
  f.actions.remove(0, f.displayed.photos); d.resolve('late'); await pending;
  assert.deepEqual(f.wall.photos, []); assert.equal(f.writes.length, 1);
  d = deferred(); pending = f.actions.add([() => d.promise]);
  f.wall = { ...f.wall, title: 'newer', photos: ['peer'] }; d.resolve('new'); await pending;
  assert.equal(f.wall.title, 'newer'); assert.deepEqual(f.wall.photos, ['peer', 'new']);
});

test('missing or unreadable wall is never recreated by a delayed read', async () => {
  const f = fixture(), d = deferred(); const pending = f.actions.add([() => d.promise]);
  f.wall = undefined; d.resolve('new'); await pending;
  assert.equal(f.writes.length, 0); assert.equal(f.messages.at(-1).replaced, false);
});

test('the file picker clears its value before starting the read so the same file can be chosen again', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../src/app/s/[token]/MemoryPage.tsx', import.meta.url), 'utf8');
  assert.match(page, /const files = Array\.from\(ev\.currentTarget\.files \?\? \[\]\); ev\.currentTarget\.value = ""; void photoScope\.current\?\.add\(files\)/);
});

test('out-of-order additions use the most recent saved wall', async () => {
  const f = fixture(), first = deferred(), second = deferred();
  const a = f.actions.add([() => first.promise]), b = f.actions.add([() => second.promise]);
  second.resolve('second'); await b; first.resolve('first'); await a;
  assert.deepEqual(f.wall.photos, ['old', 'second', 'first']);
});

test('a failed decode reports a count only when the wall is readable', async () => {
  const f = fixture(), d = deferred();
  const pending = f.actions.add([() => d.promise]);
  f.unreadable = true;
  d.resolve(null); await pending;
  assert.deepEqual(f.events, [{ result: 'error', count: undefined }]);
  assert.deepEqual(f.wall.photos, ['old']);

  f.unreadable = false;
  await f.actions.add([async () => null]);
  assert.deepEqual(f.events.at(-1), { result: 'error', count: 1 });
  f.wall.photos = [];
  await f.actions.add([async () => null]);
  assert.deepEqual(f.events.at(-1), { result: 'error', count: 0 });
  assert.equal(f.writes.length, 0);
});

test('a saved row without photos during decoding supports additions and error counts', async () => {
  const f = fixture(), d = deferred();
  const pending = f.actions.add([() => d.promise]);
  f.wall = { id: 'a', title: 'newer' };
  d.resolve('new'); await pending;
  assert.deepEqual(f.wall.photos, ['new']);
  assert.equal(f.wall.title, 'newer');
  assert.deepEqual(f.events.at(-1), { result: 'success', count: 1 });
  assert.equal(f.messages.at(-1).ok, true);

  f.wall = { id: 'a', title: 'newer' }; f.reject = true;
  await f.actions.add([async () => 'new']);
  assert.deepEqual(f.events.at(-1), { result: 'error', count: 0 });
  assert.match(f.messages.at(-1).text, /try again/i);
  await f.actions.add([async () => null]);
  assert.deepEqual(f.events.at(-1), { result: 'error', count: 0 });
  assert.match(f.messages.at(-1).text, /couldn't read/i);
  const writes = f.writes.length;
  f.actions.remove(0, ['old']);
  assert.equal(f.writes.length, writes);
  assert.match(f.messages.at(-1).text, /photos changed/i);
});


test('a replacement with the same id cannot receive a pending addition', async () => {
  const f = fixture(), d = deferred();
  const pending = f.actions.add([() => d.promise]);
  f.wall = { id: 'a', title: 'replacement', photos: ['old'] };
  f.incarnation = 2;
  d.resolve('late'); await pending;
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.wall.photos, ['old']);
  assert.equal(f.displayed.title, 'original');
  assert.equal(f.messages.at(-1).replaced, true);
  assert.equal(f.messages.some(m => m.ok), false);
});

test('a replacement with the same id cannot lose a matching photo', () => {
  const f = fixture();
  f.wall = { id: 'a', title: 'replacement', photos: ['old'] };
  f.incarnation = 2;
  f.actions.remove(0, ['old']);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.wall.photos, ['old']);
  assert.equal(f.displayed.title, 'original');
  assert.equal(f.messages.at(-1).replaced, true);
  assert.equal(f.messages.some(m => m.ok), false);
});
