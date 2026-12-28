import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/customer/studio/stub/useTilt.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function harness(permission) {
  let index = 0, reduced = false, frameId = 0, adds = 0;
  const cells = [], effects = [], frames = new Map(), windowListeners = new Map(), listeners = new Map(), values = new Map();
  const react = {
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useCallback(fn, deps) { const i = index++, old = cells[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) cells[i] = { fn, deps }; return cells[i].fn; },
    useEffect(effect, deps) { const i = index++, old = cells[i]; if (!old || deps.some((v, j) => v !== old.deps[j])) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: effect() }; }); },
  };
  const node = {
    style: { setProperty(k, v) { values.set(k, v); } },
    addEventListener(k, v) { listeners.set(k, v); },
    removeEventListener(k, v) { if (listeners.get(k) === v) listeners.delete(k); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  };
  node.parentElement = node;
  const ref = { current: node }, exports = {};
  const window = {
    addEventListener(k, v) { adds++; windowListeners.set(k, v); },
    removeEventListener(k, v) { if (windowListeners.get(k) === v) windowListeners.delete(k); },
  };
  vm.runInNewContext(code, { exports, window, DeviceOrientationEvent: Object.assign(class {}, { requestPermission: permission }),
    requestAnimationFrame(cb) { frames.set(++frameId, cb); return frameId; }, cancelAnimationFrame(id) { frames.delete(id); },
    require(name) { return name === 'react' ? react : { useReducedMotion: () => reduced }; },
  });
  return {
    render(enabled = true, motion = false) { reduced = motion; index = 0; const result = exports.useTilt(ref, enabled); effects.splice(0).forEach(run => run()); return result; },
    cleanup() { for (const c of cells) c?.cleanup?.(); },
    orient(beta, gamma) { windowListeners.get('deviceorientation')?.({ beta, gamma }); },
    pointer() { listeners.get('pointermove')?.({ pointerType: 'touch', clientX: 95, clientY: 10 }); },
    tick(now) { for (const [id, cb] of [...frames]) { frames.delete(id); cb(now); } },
    frames, values, windowListeners, adds: () => adds,
  };
}

for (const interruption of ['disable', 'reduced', 'unmount']) {
  test(`pending permission is deduplicated and invalidated by ${interruption}`, async () => {
    const first = deferred(); let calls = 0;
    const env = harness(() => { calls++; return first.promise; });
    const control = env.render();
    const a = control.requestGyro(), b = control.requestGyro();
    assert.equal(calls, 1);
    if (interruption === 'disable') { env.render(false); env.render(true); }
    if (interruption === 'reduced') { env.render(true, true); assert.equal(env.values.get('--glow'), '0.4500'); env.render(); }
    if (interruption === 'unmount') env.cleanup();
    const c = control.requestGyro();
    assert.equal(calls, 1);
    const framesBeforeGrant = env.frames.size;
    first.resolve('granted'); await Promise.all([a, b, c]);
    assert.equal(env.windowListeners.size, 0); assert.equal(env.adds(), 0);
    assert.equal(env.frames.size, framesBeforeGrant);
    env.cleanup();
  });
}

for (const outcome of ['denied', 'rejected', 'invalidated']) {
  test(`${outcome} permission preserves pointer and permits a later fresh activation`, async () => {
    const first = deferred(), second = deferred(); let calls = 0;
    const env = harness(() => (++calls === 1 ? first.promise : second.promise));
    const control = env.render(); const pending = control.requestGyro();
    if (outcome === 'invalidated') { env.render(false); env.render(); }
    if (outcome === 'rejected') first.reject(new Error('denied')); else first.resolve(outcome === 'denied' ? 'denied' : 'granted');
    await pending; assert.equal(env.windowListeners.size, 0);
    env.pointer(); assert.equal(env.frames.size, 1); env.tick(100);
    assert.notEqual(env.values.get('--ry'), '0.000deg');
    const fresh = control.requestGyro(); assert.equal(calls, 2); second.resolve('granted'); await fresh;
    assert.equal(env.windowListeners.size, 1); assert.equal(env.adds(), 1);
    env.orient(20, 30); env.tick(116);
    // A fresh gesture calibrates the first valid sample as neutral.
    for (let i = 0; i < 500 && env.frames.size; i++) env.tick(133 + i * 17);
    assert.ok(Math.abs(parseFloat(env.values.get('--ry'))) < 0.02);
    env.orient(30, 40); env.tick(10000); assert.notEqual(env.values.get('--ry'), '0.000deg');
    env.cleanup(); assert.equal(env.windowListeners.size, 0); assert.equal(env.frames.size, 0);
  });
}

test('nonfinite and missing orientation readings cannot poison calibration or animation', async () => {
  const env = harness(async () => 'granted'); const control = env.render(); await control.requestGyro();
  for (const [beta, gamma] of [[NaN, 1], [1, Infinity], [-Infinity, 0], [null, 2]]) env.orient(beta, gamma);
  assert.equal(env.frames.size, 0);
  env.orient(20, 30); env.tick(100);
  assert.equal(env.values.get('--rx'), '0.000deg'); assert.equal(env.values.get('--ry'), '0.000deg');
  env.orient(NaN, 0); env.orient(25, 35);
  for (let i = 0; i < 500 && env.frames.size; i++) env.tick(117 + i * 17);
  assert.equal(env.frames.size, 0);
  for (const value of env.values.values()) assert.doesNotMatch(value, /NaN|Infinity/);
  assert.notEqual(env.values.get('--ry'), '0.000deg');
  env.cleanup();
});
