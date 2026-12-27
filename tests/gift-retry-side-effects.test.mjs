import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GiftAttempt, prepareGift } from '../src/app/gift/[id]/gift-attempt.ts';

const input = { recipient: 'A', message: 'hello', wrap: true, delivery: 'print' };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(overrides = {}) {
  const calls = [];
  const deps = { check: () => calls.push('check'), prepare: async x => { calls.push(`prepare:${x.recipient}:${x.message}:${x.wrap}`); return { link: 'link', token: null }; }, print: () => { calls.push('print'); return true; }, seat: () => { calls.push('seat'); return true; }, ...overrides };
  return { calls, deps, attempt: new GiftAttempt() };
}
test('late completion after retry cannot commit', async () => {
  const first = deferred(); let n = 0; const f = fixture({ prepare: () => ++n === 1 ? first.promise : Promise.resolve({ link: 'new', token: null }) });
  const old = f.attempt.run(input, f.deps); const current = await f.attempt.run({ ...input, recipient: 'B' }, f.deps);
  first.resolve({ link: 'old', token: null }); assert.equal(await old, undefined); assert.equal(current.link, 'new'); assert.deepEqual(f.calls, ['check', 'check', 'print', 'seat']);
});
test('message failure followed by success has no premature effects', async () => {
  let n = 0; const f = fixture({ prepare: async () => { if (!n++) throw Error('message'); return { link: 'ready', token: 't' }; } });
  await assert.rejects(f.attempt.run(input, f.deps)); assert.deepEqual(f.calls, ['check']);
  assert.equal((await f.attempt.run(input, f.deps)).link, 'ready'); assert.deepEqual(f.calls, ['check', 'check', 'print', 'seat']);
});
test('blocked print does not prepare or write', async () => {
  const f = fixture({ check: () => { throw Error('blocked'); } }); await assert.rejects(f.attempt.run(input, f.deps), /blocked/); assert.deepEqual(f.calls, []);
});
test('storage refusal preserves link and retries only the missing step', async () => {
  let n = 0; const f = fixture({ seat: () => { f.calls.push('seat'); return ++n > 1; } });
  const first = await f.attempt.run(input, f.deps); assert.equal(first.link, 'link'); assert.equal(first.failed, 'seat');
  const second = await f.attempt.run(input, f.deps); assert.equal(second.failed, null); assert.deepEqual(f.calls, ['check', 'prepare:A:hello:true', 'print', 'seat', 'check', 'seat']);
});
test('print refusal blocks seat until recovery', async () => {
  let n = 0; const f = fixture({ print: () => { f.calls.push('print'); return ++n > 1; } });
  assert.equal((await f.attempt.run(input, f.deps)).failed, 'print'); assert.deepEqual(f.calls, ['check', 'prepare:A:hello:true', 'print']);
  assert.equal((await f.attempt.run(input, f.deps)).failed, null); assert.deepEqual(f.calls, ['check', 'prepare:A:hello:true', 'print', 'check', 'print', 'seat']);
});
test('link delivery and changed settings use their own submitted values', async () => {
  const f = fixture(); const a = { ...input, delivery: 'link', wrap: false, message: '' }; const r = await f.attempt.run(a, f.deps);
  assert.equal(r.link, 'link'); assert.deepEqual(f.calls, ['check', 'prepare:A::false', 'seat']);
});
test('changed settings invalidate an in-flight completion', async () => {
  const d = deferred(); const f = fixture({ prepare: () => d.promise }); const old = f.attempt.run(input, f.deps); f.attempt.invalidate(); d.resolve({link:'old',token:null}); assert.equal(await old, undefined); assert.deepEqual(f.calls,['check']);
});
test('a changed submission never reuses a prepared link', async () => {
  const f = fixture({ print: () => false });
  const first = await f.attempt.run(input, f.deps);
  const second = await f.attempt.run({ ...input, message: 'changed', wrap: false }, f.deps);
  assert.equal(first.newlyPrepared, true); assert.equal(second.newlyPrepared, true);
  assert.deepEqual(f.calls, ['check', 'prepare:A:hello:true', 'check', 'prepare:A:changed:false']);
});

test('message API failure prevents commits, then a retry attaches the submitted message', async () => {
  const calls = []; let n = 0; const attempt = new GiftAttempt();
  const deps = { check() {}, prepare: values => prepareGift({ id: 'gift' }, values, {
    share: async () => '/s/abc', create: async (_gift, recipient, message) => { calls.push([recipient, message]); if (!n++) throw Error('offline'); return { giftToken: 'token', sharePath: '/g/token?gift=1' }; }, serverResult() {}, offline: () => Error('offline'),
  }), print: () => { calls.push('print'); return true; }, seat: () => { calls.push('seat'); return true; } };
  await assert.rejects(attempt.run(input, deps)); assert.deepEqual(calls, [['A', 'hello']]);
  const result = await attempt.run(input, deps); assert.equal(result.link, '/g/token?gift=1'); assert.deepEqual(calls, [['A', 'hello'], ['A', 'hello'], 'print', 'seat']);
});
test('ordinary offline link falls back without exposing a message', async () => {
  const result = await prepareGift({}, { ...input, delivery: 'link', message: '', recipient: 'A B' }, { share: async () => '/local', create: async () => { throw Error('unexpected'); }, serverResult() {}, offline: () => Error('offline') });
  assert.equal(result.link, '/local?gift=1&to=A%20B');
  await assert.rejects(prepareGift({}, input, { share: async () => '/local', create: async () => { throw Error('unexpected'); }, serverResult() {}, offline: () => Error('offline') }), /offline/);
});
