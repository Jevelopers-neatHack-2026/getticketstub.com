import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunTracker, runPlayback } from '../src/customer/pages/organizer-run.ts';

test('a delayed order plays the submitted roster but cannot mark edited data ordered', async () => {
  const tracker = createRunTracker();
  const stubs = [{ id: 'one' }, { id: 'two' }];
  const names = ['One', 'Two'];
  const submitted = tracker.capture(stubs, names);
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const result = pending.then(id => tracker.complete(submitted, { id }));
  tracker.invalidate();
  stubs.pop();
  names.pop();
  resolve('old-order');
  const { playback, current } = await result;
  assert.equal(current, false);
  assert.deepEqual(playback, { orderId: 'old-order', stubs: [{ id: 'one' }, { id: 'two' }], names: ['One', 'Two'], problem: undefined });
  assert.deepEqual(playback.stubs.map(s => s.id), ['one', 'two']); // replay uses the same snapshot
  const next = tracker.capture(stubs, names);
  assert.equal(tracker.complete(next, { id: 'new-order' }).current, true);
  assert.equal(tracker.isCurrent(next.revision), true);
  tracker.invalidate(); // editing back to an earlier value still invalidates the attempt
  assert.equal(tracker.isCurrent(next.revision), false);
});

test('replay after a successful resend keeps the submitted guests and clears the local failure', () => {
  const tracker = createRunTracker();
  const submitted = tracker.capture([{ id: 'a' }], ['Alex']);
  const failed = tracker.complete(submitted, { id: 'sbx_local', problem: 'timeout' });
  const replay = runPlayback(failed.playback, { id: 'server-order' });
  assert.deepEqual(replay, { orderId: 'server-order', problem: undefined, stubs: [{ id: 'a' }], names: ['Alex'] });
  assert.equal(runPlayback(failed.playback, { id: 'sbx_local', problem: 'offline' }).problem, 'offline');
});
