import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Capture the external-store subscription as a mounted control would.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react") return { url: "data:text/javascript,export const useCallback = f => f; export const useSyncExternalStore = (subscribe, snapshot) => { globalThis.mountStore(subscribe, snapshot); return snapshot(); };", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && new URL(url).pathname.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText,
    };
    return nextLoad(url, context);
  },
});

const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} });
const node = (extra = {}) => ({ connect: (n) => n, disconnect() {}, ...extra });
let sources = [];
let resumes = [];
class FakeAudioContext {
  state = "suspended";
  currentTime = 0;
  sampleRate = 100;
  destination = node();
  constructor() { FakeAudioContext.last = this; }
  resume() { return new Promise((resolve) => resumes.push(() => { this.state = "running"; resolve(); })); }
  createGain() { return node({ gain: param() }); }
  createDynamicsCompressor() { return node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }); }
  createConvolver() { return node(); }
  createBiquadFilter() { return node({ frequency: param(), Q: param() }); }
  createBuffer(channels, len) { const data = Array.from({ length: channels }, () => new Float32Array(len)); return { getChannelData: (c) => data[c] }; }
  createOscillator() { return this.source({ frequency: param() }); }
  createBufferSource() { return this.source({ loop: false }); }
  source(extra) {
    const s = node({ started: false, stopped: false, start() { s.started = true; }, stop() { s.stopped = true; }, ...extra });
    sources.push(s);
    return s;
  }
}
const values = new Map();
let writes = 0;
const storage = { getItem: (key) => values.get(key) ?? null, setItem(key, value) { writes++; values.set(key, value); } };
const handlers = new Map();
globalThis.window = { AudioContext: FakeAudioContext, localStorage: storage, addEventListener(type, cb) { handlers.set(type, cb); }, setInterval, clearInterval, setTimeout, clearTimeout };
let notifications = [];
let unsubscribe;
globalThis.mountStore = (subscribe, snapshot) => { unsubscribe = subscribe(() => notifications.push(snapshot())); };
const feedback = await import("../src/customer/studio/feedback.ts");
function queueChange(key, newValue, storageArea = storage) {
  const oldValue = key === null ? null : values.get(key) ?? null;
  if (storageArea === storage) {
    if (key === null) values.clear();
    else if (newValue === null) values.delete(key);
    else values.set(key, newValue);
  }
  return () => handlers.get("storage")({ key, oldValue, newValue, storageArea });
}
const event = (...args) => queueChange(...args)();
const resume = async () => { const pending = resumes.splice(0); pending.forEach((resolve) => resolve()); await new Promise((resolve) => setImmediate(resolve)); };
const loops = () => sources.filter((s) => s.loop && s.started && !s.stopped).length;

test("storage changes update mounted controls without writing back", () => {
  const [initial, setMuted] = feedback.useMuted();
  assert.equal(initial, false);
  setMuted(true);
  assert.equal(writes, 1);
  assert.deepEqual(notifications, [true]);
  event("other", "0");
  event("ticketstub.muted", "0", {});
  assert.equal(feedback.isMuted(), true);
  assert.deepEqual(notifications, [true]);
  event("ticketstub.muted", "0");
  event("ticketstub.muted", "0"); // unchanged state does not notify
  event("ticketstub.muted", "1");
  event("ticketstub.muted", null);
  event("ticketstub.muted", "1");
  event(null, null);
  assert.equal(feedback.isMuted(), false);
  assert.deepEqual(notifications, [true, false, true, false, true, false]);
  assert.equal(writes, 1);
  unsubscribe();
  event("ticketstub.muted", "1");
  assert.equal(notifications.length, 6);
  event("ticketstub.muted", "0");
});

test("queued changes cannot undo a newer local mute", () => {
  notifications = [];
  const [, setMuted] = feedback.useMuted();
  const before = writes;
  const mute = queueChange("ticketstub.muted", "1");
  const unmute = queueChange("ticketstub.muted", "0");
  setMuted(true);
  try {
    mute();
    unmute();
    assert.equal(feedback.isMuted(), true);
    assert.deepEqual(notifications, [true]);
    assert.equal(writes, before + 1);
  } finally {
    unsubscribe();
    setMuted(false);
  }
});

for (const baseline of ["0:before", "0", null]) {
  test(`queued toggles cannot undo a failed local mute at baseline ${baseline}`, () => {
    notifications = [];
    const [, setMuted] = feedback.useMuted();
    const mute = queueChange("ticketstub.muted", "1");
    const unmute = queueChange("ticketstub.muted", baseline);
    const original = storage.setItem;
    try {
      storage.setItem = () => { throw new Error("quota"); };
      setMuted(true);
      storage.setItem = original;
      mute();
      unmute();
      assert.equal(feedback.isMuted(), true);
      assert.deepEqual(notifications, [true]);

      const laterMute = queueChange("ticketstub.muted", "1");
      const laterUnmute = queueChange("ticketstub.muted", "0:after");
      laterMute();
      laterUnmute();
      assert.equal(feedback.isMuted(), false);
      assert.deepEqual(notifications, [true, false]);
    } finally {
      storage.setItem = original;
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

test("a queued mute cancels pending audio without publishing a stale snapshot", async () => {
  notifications = [];
  feedback.useMuted();
  feedback.play("print");
  assert.equal(resumes.length, 1);
  const mute = queueChange("ticketstub.muted", "1");
  const unmute = queueChange("ticketstub.muted", "0");
  mute();
  unmute();
  await resume();
  unsubscribe();
  assert.equal(loops(), 0);
  assert.deepEqual(notifications, []);
});

for (const pending of [false, true]) {
  test(`a delayed mute preserves a new print after local unmute (${pending ? "pending resume" : "active"})`, async () => {
    const [, setMuted] = feedback.useMuted();
    const mute = queueChange("ticketstub.muted", "1");
    setMuted(true);
    setMuted(false);
    FakeAudioContext.last.state = pending ? "suspended" : "running";
    feedback.play("print");
    if (pending) assert.equal(resumes.length, 1);
    else assert.equal(loops(), 1);
    mute();
    if (pending) await resume();
    assert.equal(feedback.isMuted(), false);
    assert.equal(loops(), 1);
    feedback.stopPrint();
    unsubscribe();
  });
}

for (const pending of [false, true]) {
  test(`queued toggles before local unmute preserve a newer print (${pending ? "pending resume" : "active"})`, async () => {
    const [, setMuted] = feedback.useMuted();
    try {
      setMuted(true);
      const [first, ...rest] = ["0", "1", "0", "1"].map((value) => queueChange("ticketstub.muted", value));
      first();
      assert.equal(feedback.isMuted(), true);
      setMuted(false);
      FakeAudioContext.last.state = pending ? "suspended" : "running";
      feedback.play("print");
      if (pending) assert.equal(resumes.length, 1);
      else assert.equal(loops(), 1);
      for (const deliver of rest) deliver();
      if (pending) await resume();
      assert.equal(feedback.isMuted(), false);
      assert.equal(loops(), 1);
    } finally {
      feedback.stopPrint();
      unsubscribe();
    }
  });
}

for (const pending of [false, true]) {
  test(`a legacy mute cycle cancels a print started at 0 (${pending ? "pending resume" : "active"})`, async () => {
    event("ticketstub.muted", "0");
    FakeAudioContext.last.state = pending ? "suspended" : "running";
    try {
      feedback.play("print");
      if (pending) assert.equal(resumes.length, 1);
      else assert.equal(loops(), 1);
      const mute = queueChange("ticketstub.muted", "1");
      const unmute = queueChange("ticketstub.muted", "0");
      mute();
      unmute();
      if (pending) await resume();
      assert.equal(feedback.isMuted(), false);
      assert.equal(loops(), 0);
    } finally {
      feedback.stopPrint();
      await resume();
    }
  });
}

test("only a remote mute cycle after print start cancels the loop", async () => {
  const localHandler = handlers.get("storage");
  const remote = await import("../src/customer/studio/feedback.ts?remote");
  handlers.set("storage", localHandler);
  const [, setRemoteMuted] = remote.useMuted();
  const toggle = (muted) => {
    const key = "ticketstub.muted";
    const oldValue = storage.getItem(key);
    setRemoteMuted(muted);
    const newValue = storage.getItem(key);
    return () => localHandler({ key, oldValue, newValue, storageArea: storage });
  };
  try {
    const earlier = [toggle(true), toggle(false)];
    feedback.play("print");
    await resume();
    for (const deliver of earlier) deliver();
    assert.equal(loops(), 1);
    const later = [toggle(true), toggle(false)];
    for (const deliver of later) deliver();
    assert.equal(feedback.isMuted(), false);
    assert.equal(loops(), 0);
  } finally {
    feedback.stopPrint();
    unsubscribe();
  }
});

test("a queued mute fades an older loop while a newer print waits for resume", async () => {
  const [, setMuted] = feedback.useMuted();
  try {
    feedback.play("print");
    await resume();
    assert.equal(loops(), 1);
    const mute = queueChange("ticketstub.muted", "1");
    setMuted(false);
    FakeAudioContext.last.state = "suspended";
    feedback.play("print");
    mute();
    assert.equal(loops(), 0);
    await resume();
    assert.equal(loops(), 1);
  } finally {
    feedback.stopPrint();
    await resume();
    unsubscribe();
  }
});

test("a delayed clear reconciles a newer mute and stops active audio", async () => {
  feedback.play("print");
  await resume();
  assert.equal(loops(), 1);
  const clear = queueChange(null, null);
  const mute = queueChange("ticketstub.muted", "1");
  try {
    clear();
    assert.equal(feedback.isMuted(), true);
    assert.equal(loops(), 0);
    mute();
  } finally {
    feedback.stopPrint();
    event("ticketstub.muted", "0");
  }
});

for (const pending of [false, true]) {
  test(`a mute with a failed reread cancels printing and preserves the snapshot (${pending ? "pending" : "running"})`, async () => {
    notifications = [];
    feedback.useMuted();
    const original = storage.getItem;
    try {
      sources = [];
      if (pending && FakeAudioContext.last) FakeAudioContext.last.state = "suspended";
      feedback.play("print");
      if (pending) assert.equal(resumes.length, 1);
      else {
        await resume();
        assert.equal(loops(), 1);
      }

      storage.getItem = () => { throw new Error("blocked"); };
      event("ticketstub.muted", "1");
      assert.equal(feedback.isMuted(), false);
      assert.deepEqual(notifications, []);
      if (pending) {
        await resume();
        assert.equal(sources.some((s) => s.started), false);
      }
      assert.equal(loops(), 0);
      storage.getItem = original;
      event("ticketstub.muted", "0");
      assert.equal(loops(), 0);
    } finally {
      storage.getItem = original;
      feedback.stopPrint();
      await resume();
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

test("external mute stops an active loop and unmute needs a new play", async () => {
  feedback.play("print");
  await resume();
  assert.equal(loops(), 1);
  event("other", "1");
  event("ticketstub.muted", "1", {});
  assert.equal(loops(), 1);
  event("ticketstub.muted", "1");
  assert.equal(loops(), 0);
  event("ticketstub.muted", "0");
  assert.equal(loops(), 0);
  feedback.play("print");
  assert.equal(loops(), 1);
  feedback.stopPrint();
});

test("external mute invalidates a print waiting for resume even after unmute", async () => {
  sources = [];
  FakeAudioContext.last.state = "suspended";
  feedback.play("print");
  assert.equal(resumes.length, 1);
  event("ticketstub.muted", "1");
  event("ticketstub.muted", "0");
  await resume();
  assert.equal(sources.filter((s) => s.started).length, 0);
  feedback.play("print");
  assert.equal(loops(), 1);
  feedback.stopPrint();
});

for (const cycle of [false, true]) {
  test(`resume before storage events stays silent after a remote ${cycle ? "mute cycle" : "mute"}`, async () => {
    event("ticketstub.muted", "0:before");
    FakeAudioContext.last.state = "suspended";
    sources = [];
    feedback.play("print");
    assert.equal(resumes.length, 1);
    const mute = queueChange("ticketstub.muted", "1");
    const unmute = cycle && queueChange("ticketstub.muted", "0:after");
    try {
      await resume();
      assert.equal(sources.some((s) => s.started), false);
    } finally {
      mute();
      if (unmute) unmute();
      event("ticketstub.muted", "0");
      feedback.stopPrint();
    }
  });
}

for (const cue of ["print", "tap"]) {
  test(`${cue} remembers the last sound-on revision if the request read fails`, async () => {
    const original = storage.getItem;
    event("ticketstub.muted", "0:known");
    FakeAudioContext.last.state = "suspended";
    sources = [];
    try {
      storage.getItem = () => { throw new Error("blocked"); };
      feedback.play(cue);
      assert.equal(resumes.length, 1);
      const mute = queueChange("ticketstub.muted", "1");
      const unmute = queueChange("ticketstub.muted", "0:changed");
      storage.getItem = original;
      await resume();
      assert.equal(sources.some((s) => s.started), false);

      mute();
      unmute();
      feedback.play(cue);
      assert.equal(sources.some((s) => s.started), true);
    } finally {
      storage.getItem = original;
      feedback.stopPrint();
      await resume();
      event("ticketstub.muted", "0");
    }
  });
}

test("a running context respects a stored mute before event delivery", () => {
  FakeAudioContext.last.state = "running";
  sources = [];
  const mute = queueChange("ticketstub.muted", "1");
  try {
    feedback.play("print");
    assert.equal(sources.some((s) => s.started), false);
  } finally {
    mute();
    event("ticketstub.muted", "0");
    feedback.stopPrint();
  }
});

test("resume keeps sound on if storage becomes unavailable", async () => {
  FakeAudioContext.last.state = "suspended";
  feedback.play("print");
  const original = storage.getItem;
  storage.getItem = () => { throw new Error("blocked"); };
  try {
    await resume();
    assert.equal(loops(), 1);
  } finally {
    storage.getItem = original;
    feedback.stopPrint();
  }
});

test("storage failures keep the default and local controls working", async () => {
  const original = window.localStorage;
  const originalHandler = handlers.get("storage");
  Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
  try {
    const blocked = await import("../src/customer/studio/feedback.ts?blocked");
    assert.equal(blocked.isMuted(), false);
    event("ticketstub.muted", "1");
    assert.equal(blocked.isMuted(), false);
    const [, setMuted] = blocked.useMuted();
    setMuted(true);
    assert.equal(blocked.isMuted(), true);
    unsubscribe();
  } finally {
    Object.defineProperty(window, "localStorage", { configurable: true, writable: true, value: original });
    handlers.set("storage", originalHandler);
  }
});

for (const pending of [false, true]) {
  test(`failed unmute persistence preserves local sound and observes later changes (${pending ? "pending" : "running"})`, async () => {
    event("ticketstub.muted", "1");
    const [, setMuted] = feedback.useMuted();
    const original = storage.setItem;
    storage.setItem = () => { throw new Error("quota"); };
    try {
      setMuted(false);
      assert.equal(feedback.isMuted(), false);
      FakeAudioContext.last.state = pending ? "suspended" : "running";
      sources = [];
      feedback.play("print");
      if (pending) await resume();
      assert.equal(loops(), 1);
      feedback.stopPrint();
      // A genuinely new stored value ends the local override.
      event("ticketstub.muted", "0:external");
      const mute = queueChange("ticketstub.muted", "1");
      sources = [];
      feedback.play("print");
      assert.equal(sources.some((s) => s.started), false);
      mute();
    } finally {
      storage.setItem = original;
      feedback.stopPrint();
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

for (const [initial, value] of [["0:before", null], ["0:before", "0"], [null, "0"], ["0", null]]) {
  test(`resume cancels when storage changes from ${initial} to ${value}`, async () => {
    event("ticketstub.muted", initial);
    FakeAudioContext.last.state = "suspended";
    sources = [];
    feedback.play("print");
    const mute = queueChange("ticketstub.muted", "1");
    const unmute = queueChange("ticketstub.muted", value);
    try {
      await resume();
      assert.equal(sources.some((s) => s.started), false);
    } finally {
      mute();
      unmute();
      feedback.stopPrint();
      event("ticketstub.muted", "0");
    }
  });
}

test("a changed snapshot cancels a pending print after a failed unmute write", async () => {
  event("ticketstub.muted", "1");
  const [, setMuted] = feedback.useMuted();
  const original = storage.setItem;
  storage.setItem = () => { throw new Error("quota"); };
  try {
    setMuted(false);
    FakeAudioContext.last.state = "suspended";
    sources = [];
    feedback.play("print");
    assert.equal(resumes.length, 1);
    const changed = queueChange("ticketstub.muted", "0:external");
    await resume();
    assert.equal(sources.some((s) => s.started), false);
    changed();
  } finally {
    storage.setItem = original;
    feedback.stopPrint();
    unsubscribe();
    event("ticketstub.muted", "0");
  }
});

test("resume uses the effective local unmute if the request read fails", async () => {
  event("ticketstub.muted", "1");
  const [, setMuted] = feedback.useMuted();
  const originalGet = storage.getItem;
  const originalSet = storage.setItem;
  try {
    storage.setItem = () => { throw new Error("quota"); };
    setMuted(false);
    storage.getItem = () => { throw new Error("blocked"); };
    FakeAudioContext.last.state = "suspended";
    sources = [];
    feedback.play("print");
    assert.equal(resumes.length, 1);
    storage.getItem = originalGet;
    await resume();
    assert.equal(loops(), 1);
  } finally {
    storage.getItem = originalGet;
    storage.setItem = originalSet;
    feedback.stopPrint();
    await resume();
    unsubscribe();
    event("ticketstub.muted", "0");
  }
});

for (const pending of [false, true]) {
  test(`queued remote toggles supersede a failed unmute (${pending ? "pending" : "running"})`, async () => {
    event("ticketstub.muted", "1");
    const [, setMuted] = feedback.useMuted();
    const original = storage.setItem;
    try {
      storage.setItem = () => { throw new Error("quota"); };
      setMuted(false);
      storage.setItem = original;
      notifications = [];
      FakeAudioContext.last.state = pending ? "suspended" : "running";
      sources = [];
      feedback.play("print");
      if (pending) assert.equal(resumes.length, 1);
      else assert.equal(loops(), 1);
      const unmute = queueChange("ticketstub.muted", "0:external");
      const mute = queueChange("ticketstub.muted", "1");
      unmute();
      mute();
      await resume();
      assert.equal(loops(), 0);
      if (pending) assert.equal(sources.some((s) => s.started), false);
      assert.equal(feedback.isMuted(), true);
      assert.deepEqual(notifications, [true]);
    } finally {
      storage.setItem = original;
      feedback.stopPrint();
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

for (const [initial, key, value, readBeforeMute] of [
  ["1", "ticketstub.muted", "0:predecessor"],
  ["0", "ticketstub.muted", "0:predecessor", true],
  ["1", "ticketstub.muted", "0"],
  ["0", "ticketstub.muted", "0"],
  ["1", "ticketstub.muted", null],
  ["1", null, null],
]) {
  test(`queued changes from ${initial} through ${key} = ${value} predate a failed local unmute${readBeforeMute ? " with a failed mute read" : ""}`, async () => {
    event("ticketstub.muted", initial);
    const [, setMuted] = feedback.useMuted();
    const originalGet = storage.getItem;
    const originalSet = storage.setItem;
    try {
      const earlierUnmute = queueChange("ticketstub.muted", "0:earlier");
      const earlierMute = queueChange("ticketstub.muted", "1");
      const predecessor = queueChange(key, value);
      if (readBeforeMute) {
        feedback.play("tap");
        await resume();
        storage.getItem = () => { throw new Error("blocked"); };
      }
      setMuted(true);
      storage.getItem = originalGet;
      storage.setItem = () => { throw new Error("quota"); };
      setMuted(false);
      storage.setItem = originalSet;
      notifications = [];

      if (FakeAudioContext.last) FakeAudioContext.last.state = "suspended";
      sources = [];
      feedback.play("print");
      assert.equal(resumes.length, 1);
      earlierUnmute();
      earlierMute();
      predecessor();
      await resume();
      assert.equal(feedback.isMuted(), false);
      assert.deepEqual(notifications, []);
      assert.equal(loops(), 1);

      const laterUnmute = queueChange("ticketstub.muted", "0:later");
      const laterMute = queueChange("ticketstub.muted", "1");
      laterUnmute();
      laterMute();
      assert.equal(feedback.isMuted(), true);
      assert.deepEqual(notifications, [true]);
      assert.equal(loops(), 0);
    } finally {
      storage.getItem = originalGet;
      storage.setItem = originalSet;
      feedback.stopPrint();
      await resume();
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

test("a local mute can supersede a queued revision on its first successful read", async () => {
  const originalGet = storage.getItem;
  const originalSet = storage.setItem;
  const handler = handlers.get("storage");
  event("ticketstub.muted", "1");
  storage.getItem = () => { throw new Error("blocked"); };
  try {
    const recovering = await import("../src/customer/studio/feedback.ts?first-read-local-mute");
    const [, setMuted] = recovering.useMuted();
    const older = queueChange("ticketstub.muted", "0:first-read");
    storage.getItem = originalGet;
    setMuted(true);
    storage.setItem = () => { throw new Error("quota"); };
    setMuted(false);
    storage.setItem = originalSet;
    notifications = [];

    older();
    assert.equal(recovering.isMuted(), false);
    assert.deepEqual(notifications, []);

    const unmute = queueChange("ticketstub.muted", "0:later");
    const mute = queueChange("ticketstub.muted", "1");
    unmute();
    mute();
    assert.equal(recovering.isMuted(), true);
    assert.deepEqual(notifications, [true]);
  } finally {
    storage.getItem = originalGet;
    storage.setItem = originalSet;
    unsubscribe();
    handlers.set("storage", handler);
    event("ticketstub.muted", "0");
  }
});

for (const local of [false, true]) {
  test(`unmuting while blocked survives recovery after a ${local ? "local" : "remote"} mute`, async () => {
    const [, setMuted] = feedback.useMuted();
    if (local) setMuted(true);
    else event("ticketstub.muted", "1");
    try {
      Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
      setMuted(false);
    } finally {
      Object.defineProperty(window, "localStorage", { configurable: true, writable: true, value: storage });
    }
    try {
      assert.equal(feedback.isMuted(), false);
      FakeAudioContext.last.state = "suspended";
      feedback.play("print");
      await resume();
      assert.equal(loops(), 1);
    } finally {
      feedback.stopPrint();
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

test("a blocked getter cancels a queued mute only for the known storage area", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
  try {
    feedback.play("print");
    await resume();
    assert.equal(loops(), 1);
    const mute = queueChange("ticketstub.muted", "1");
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
    event("ticketstub.muted", "1", {});
    event("other", "1");
    assert.equal(loops(), 1);
    mute();
    assert.equal(loops(), 0);
    assert.equal(feedback.isMuted(), false);
    Object.defineProperty(window, "localStorage", descriptor);
    feedback.play("tap");
    assert.equal(feedback.isMuted(), true);
  } finally {
    Object.defineProperty(window, "localStorage", descriptor);
    feedback.stopPrint();
    event("ticketstub.muted", "0");
  }
});

test("a pending tap stays silent if a remote mute arrives before resume and reads fail", async () => {
  const original = storage.getItem;
  try {
    sources = [];
    FakeAudioContext.last.state = "suspended";
    feedback.play("tap");
    storage.getItem = () => { throw new Error("blocked"); };
    event("ticketstub.muted", "1");
    await resume();
    assert.equal(sources.some((s) => s.started), false);
  } finally {
    storage.getItem = original;
    await resume();
    event("ticketstub.muted", "0");
  }
});

for (const cue of ["print", "tap"]) {
  test(`${cue} stays silent after a remote mute while reads fail, until recovery or a local choice`, async () => {
    const original = storage.getItem;
    const [, setMuted] = feedback.useMuted();
    notifications = [];
    try {
      sources = [];
      storage.getItem = () => { throw new Error("blocked"); };
      event("ticketstub.muted", "1");
      event("ticketstub.muted", "0"); // An unreadable later event does not establish the current value.
      feedback.play(cue);
      await resume();
      assert.equal(sources.some((s) => s.started), false);
      assert.equal(feedback.isMuted(), false);
      assert.deepEqual(notifications, []);

      storage.getItem = original;
      feedback.play(cue);
      await resume();
      assert.equal(sources.some((s) => s.started), true);
      feedback.stopPrint();

      sources = [];
      storage.getItem = () => { throw new Error("blocked"); };
      event("ticketstub.muted", "1");
      setMuted(false);
      feedback.play(cue);
      await resume();
      assert.equal(sources.some((s) => s.started), true);
    } finally {
      storage.getItem = original;
      feedback.stopPrint();
      await resume();
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });

  test(`${cue} reconciles failed mute and unmute reads without another event`, async () => {
    const original = storage.getItem;
    const blocked = () => { throw new Error("blocked"); };
    notifications = [];
    feedback.useMuted();
    sources = [];
    try {
      storage.getItem = blocked;
      event("ticketstub.muted", "1");
      assert.deepEqual(notifications, []);
      storage.getItem = original;
      feedback.play(cue);
      assert.equal(feedback.isMuted(), true);
      feedback.play("tap");
      await resume();
      assert.equal(sources.some((s) => s.started), false);
      assert.deepEqual(notifications, [true]);

      storage.getItem = blocked;
      event("ticketstub.muted", "0");
      assert.equal(feedback.isMuted(), true);
      storage.getItem = original;
      feedback.play(cue);
      await resume();
      assert.equal(feedback.isMuted(), false);
      assert.deepEqual(notifications, [true, false]);
      assert.equal(sources.some((s) => s.started), true);
    } finally {
      storage.getItem = original;
      feedback.stopPrint();
      await resume();
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

for (const mode of ["remote", "local", "queued"]) {
  test(`a ${mode} mute cycle cancels a pending tap but allows a fresh tap`, async () => {
    event("ticketstub.muted", "0:before");
    const [, setMuted] = feedback.useMuted();
    FakeAudioContext.last.state = "suspended";
    sources = [];
    feedback.play("tap");
    assert.equal(resumes.length, 1);
    try {
      if (mode === "local") {
        setMuted(true);
        setMuted(false);
      } else if (mode === "remote") {
        event("ticketstub.muted", "1");
        event("ticketstub.muted", "0");
      } else {
        const mute = queueChange("ticketstub.muted", "1");
        const unmute = queueChange("ticketstub.muted", "0:after");
        await resume();
        mute();
        unmute();
      }
      await resume();
      assert.equal(sources.some((s) => s.started), false);
      feedback.play("tap");
      assert.equal(sources.some((s) => s.started), true);
    } finally {
      unsubscribe();
      event("ticketstub.muted", "0");
    }
  });
}

for (const cue of ["print", "tap"]) {
  test(`first ${cue} reconciles a saved mute after a failed initial read`, async () => {
    const original = storage.getItem;
    const handler = handlers.get("storage");
    values.set("ticketstub.muted", "1");
    storage.getItem = () => { throw new Error("blocked"); };
    notifications = [];
    sources = [];
    try {
      const recovering = await import(`../src/customer/studio/feedback.ts?recover-${cue}`);
      assert.equal(recovering.useMuted()[0], false);
      storage.getItem = original;
      recovering.play(cue);
      assert.equal(recovering.isMuted(), true);
      recovering.play("tap");
      await resume();
      assert.deepEqual(notifications, [true]);
      assert.equal(sources.some((s) => s.started), false);
    } finally {
      storage.getItem = original;
      handlers.set("storage", handler);
      unsubscribe();
      await resume();
      event("ticketstub.muted", "0");
    }
  });
}

test("a delayed mute cancels only the older tap if reads fail at resume", async () => {
  const original = storage.getItem;
  event("ticketstub.muted", "0:before");
  FakeAudioContext.last.state = "suspended";
  sources = [];
  feedback.play("tap");
  const mute = queueChange("ticketstub.muted", "1");
  const unmute = queueChange("ticketstub.muted", "0:after");
  feedback.play("tap");
  assert.equal(resumes.length, 2);
  try {
    mute();
    unmute();
    storage.getItem = () => { throw new Error("blocked"); };
    resumes.shift()();
    await Promise.resolve();
    assert.equal(sources.some((s) => s.started), false);
    await resume();
    assert.equal(sources.some((s) => s.started), true);
  } finally {
    storage.getItem = original;
    await resume();
    event("ticketstub.muted", "0");
  }
});

test("local toggles before the first storage read survive recovery and yield to later changes", async () => {
  const originalGet = storage.getItem;
  const originalSet = storage.setItem;
  const handler = handlers.get("storage");
  const audioContext = FakeAudioContext.last;
  values.set("ticketstub.muted", "1");
  storage.getItem = () => { throw new Error("blocked"); };
  storage.setItem = () => { throw new Error("blocked"); };
  try {
    const recovering = await import("../src/customer/studio/feedback.ts?unknown-baseline");
    const [, setMuted] = recovering.useMuted();
    setMuted(true);
    setMuted(false);
    storage.getItem = originalGet;
    storage.setItem = originalSet;
    sources = [];
    recovering.play("print");
    await resume();
    assert.equal(recovering.isMuted(), false);
    assert.equal(loops(), 1);
    recovering.stopPrint();
    event("ticketstub.muted", "0:external");
    event("ticketstub.muted", "1");
    assert.equal(recovering.isMuted(), true);
    sources = [];
    recovering.play("tap");
    await resume();
    assert.equal(sources.some((s) => s.started), false);
  } finally {
    storage.getItem = originalGet;
    storage.setItem = originalSet;
    handlers.set("storage", handler);
    FakeAudioContext.last = audioContext;
    unsubscribe();
    await resume();
    event("ticketstub.muted", "0");
  }
});

for (const firstRead of ["before", "during", "after"]) {
  test(`a remote mute supersedes a failed unmute with the first read ${firstRead} event delivery`, async () => {
    const originalGet = storage.getItem;
    const originalSet = storage.setItem;
    const handler = handlers.get("storage");
    const audioContext = FakeAudioContext.last;
    values.set("ticketstub.muted", "0");
    storage.getItem = storage.setItem = () => { throw new Error("blocked"); };
    let recovering;
    try {
      recovering = await import(`../src/customer/studio/feedback.ts?remote-mute-${firstRead}`);
      const [, setMuted] = recovering.useMuted();
      setMuted(true);
      setMuted(false);
      notifications = [];
      sources = [];
      storage.setItem = originalSet;
      const deliver = queueChange("ticketstub.muted", "1");
      if (firstRead !== "after") storage.getItem = originalGet;
      if (firstRead === "before") recovering.play("print");
      deliver();
      assert.deepEqual(notifications, firstRead === "after" ? [] : [true]);

      storage.getItem = originalGet;
      recovering.play("tap");
      recovering.play("print");
      await resume();
      assert.equal(recovering.isMuted(), true);
      assert.deepEqual(notifications, [true]);
      assert.equal(sources.some((s) => s.started), false);
    } finally {
      storage.getItem = originalGet;
      storage.setItem = originalSet;
      recovering?.stopPrint();
      await resume();
      unsubscribe();
      handlers.set("storage", handler);
      FakeAudioContext.last = audioContext;
      event("ticketstub.muted", "0");
    }
  });
}

for (const [firstRead, key, value] of [
  ["before", "ticketstub.muted", "0:external"],
  ["during", "ticketstub.muted", "0:external"],
  ["after", "ticketstub.muted", "0:external"],
  ["during", "ticketstub.muted", "0"],
  ["during", "ticketstub.muted", null],
  ["during", null, null],
]) {
  test(`remote unmute (${key}, ${value}) supersedes a failed mute with the first read ${firstRead} event delivery`, async () => {
    const originalGet = storage.getItem;
    const originalSet = storage.setItem;
    const handler = handlers.get("storage");
    const audioContext = FakeAudioContext.last;
    const before = writes;
    const stale = queueChange("ticketstub.muted", "0:older");
    values.set("ticketstub.muted", "1");
    storage.getItem = storage.setItem = () => { throw new Error("blocked"); };
    notifications = [];
    sources = [];
    try {
      const recovering = await import(`../src/customer/studio/feedback.ts?remote-unmute-${firstRead}-${key}-${value}`);
      const [, setMuted] = recovering.useMuted();
      setMuted(true);
      storage.setItem = originalSet;
      const deliver = queueChange(key, value);
      if (firstRead === "before") {
        // An older event requests a retry, but its revision no longer matches.
        stale();
        storage.getItem = originalGet;
        recovering.play("tap");
        await resume();
        assert.equal(recovering.isMuted(), true);
        assert.equal(sources.some((s) => s.started), false);
      }
      if (firstRead !== "after") storage.getItem = originalGet;
      deliver();
      assert.deepEqual(notifications, firstRead === "after" ? [true] : [true, false]);

      storage.getItem = originalGet;
      recovering.play("tap");
      await resume();
      assert.equal(recovering.isMuted(), false);
      assert.deepEqual(notifications, [true, false]);
      assert.equal(sources.some((s) => s.started), true);
      assert.equal(writes, before);
    } finally {
      storage.getItem = originalGet;
      storage.setItem = originalSet;
      await resume();
      unsubscribe();
      handlers.set("storage", handler);
      FakeAudioContext.last = audioContext;
      event("ticketstub.muted", "0");
    }
  });
}

for (const when of ["request", "resume"]) {
  test(`a mute observed at ${when} blocks later cues while reads fail`, async () => {
    const original = storage.getItem;
    event("ticketstub.muted", "0:before-observed");
    FakeAudioContext.last.state = when === "resume" ? "suspended" : "running";
    sources = [];
    let deliver;
    try {
      if (when === "resume") feedback.play("tap");
      deliver = queueChange("ticketstub.muted", "1");
      if (when === "resume") await resume();
      else feedback.play("tap");
      assert.equal(sources.some((s) => s.started), false);
      storage.getItem = () => { throw new Error("blocked"); };
      feedback.play("print");
      await resume();
      assert.equal(sources.some((s) => s.started), false);
      storage.getItem = original;
      values.set("ticketstub.muted", "0:recovered");
      feedback.play("tap");
      await resume();
      assert.equal(sources.some((s) => s.started), true);
    } finally {
      storage.getItem = original;
      if (deliver) deliver();
      feedback.stopPrint();
      await resume();
      event("ticketstub.muted", "0");
    }
  });
}
