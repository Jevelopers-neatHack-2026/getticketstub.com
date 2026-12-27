import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import "./analytics-hooks.mjs";
const { attemptClaim } = await import("../src/app/claim/[set]/claim-draft.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const { upsertStub, readWall } = await import("../src/customer/studio/store.ts");

function fixture(friends = [{ name: "First", seat: "A1", claimed: true }, { name: "Guest", seat: "A2", claimed: false }]) {
  const source = newStub(structuredClone(PALE_HOURS), "source");
  source.personal.friends = friends;
  const bytes = new Map(), events = [], routes = [], vibrations = [], busy = [], errors = [], announcements = [];
  let blocked = false;
  globalThis.localStorage = {
    getItem: (key) => bytes.get(key) ?? null,
    setItem(key, value) { if (blocked) throw new DOMException("blocked", "SecurityError"); bytes.set(key, String(value)); },
    removeItem(key) { bytes.delete(key); },
  };
  globalThis.window = new EventTarget();
  const lock = { current: false };
  const ports = { save: upsertStub, encode: (s) => JSON.stringify(s), navigate: (url) => routes.push(url), feedback: (v) => vibrations.push(v),
    flow: (name, params) => events.push({ name, params }), setBusy: (v) => busy.push(v), setError: (v) => errors.push(v), announce: (v) => announcements.push(v) };
  const claim = (name) => attemptClaim({ name, set: "sample", event: source.event, source, lock }, ports);
  return { source, bytes, events, routes, vibrations, busy, errors, announcements, claim, lock, ports, block: (v) => { blocked = v; } };
}

test("failed wall write keeps the claim retryable; success preserves seat and design", () => {
  const f = fixture(); const attempts = [];
  f.ports.save = (stub) => { attempts.push(structuredClone(stub)); return upsertStub(stub); };
  f.block(true);
  assert.equal(f.claim("  Ada  "), "storage_failed");
  assert.equal(f.routes.length, 0); assert.equal(f.vibrations.length, 0);
  assert.deepEqual(f.busy, [true, false]); assert.equal(f.lock.current, false);
  assert.match(f.errors.at(-1).message, /sav/i);
  assert.equal(f.events.some((e) => e.name === "claim_complete"), false);
  f.block(false);
  assert.equal(f.claim("  Ada  "), "claimed");
  assert.equal(f.routes.length, 1); assert.deepEqual(f.vibrations, [[20]]);
  const saved = readWall().stubs[0];
  assert.equal(saved.personal.friends[0].name, "Ada"); assert.equal(saved.personal.friends[0].seat, "A2");
  assert.deepEqual(saved.versions, f.source.versions); assert.equal(saved.currentVersionId, f.source.currentVersionId);
  assert.deepEqual(attempts[0].personal.friends, attempts[1].personal.friends);
  assert.deepEqual(attempts[0].versions, attempts[1].versions);
  assert.deepEqual(JSON.parse(f.routes[0].slice(3)).personal.friends, saved.personal.friends);
  assert.equal(f.claim("Ada"), "busy"); assert.equal(readWall().stubs.length, 1);
  assert.equal(JSON.stringify(f.events).includes("Ada"), false);
});

test("blank names do not write or navigate", () => {
  const f = fixture(); assert.equal(f.claim("  "), "invalid");
  assert.equal(f.bytes.size, 0); assert.equal(f.routes.length, 0); assert.equal(f.vibrations.length, 0);
  assert.match(f.errors.at(-1).message, /name/i); assert.equal(f.lock.current, false);
});

test("only a missing name marks the field invalid, including across retries", () => {
  const f = fixture();
  f.block(true);
  assert.equal(f.claim("   "), "invalid");
  assert.equal(f.errors.at(-1).nameInvalid, true);
  assert.equal(f.claim("Ada"), "storage_failed");
  assert.equal(f.errors.at(-1).nameInvalid, false);
  f.block(false);
  assert.equal(f.claim("Ada"), "claimed");
  assert.equal(f.errors.at(-1), null);
});

test("no open seat keeps the existing no-seat claim behavior", () => {
  const f = fixture([{ name: "First", seat: "A1", claimed: true }]);
  assert.equal(f.claim("No Seat"), "claimed");
  const saved = readWall().stubs[0]; assert.equal(saved.personal.friends[0].seat, undefined);
  assert.equal(saved.personal.friends[1].seat, "A1"); assert.equal(f.routes.length, 1);
  assert.equal(JSON.stringify(f.events).includes("No Seat"), false);
});

test("normal claim saves before success feedback and ignores a reentrant submission", () => {
  const f = fixture(); assert.equal(f.claim("Normal"), "claimed");
  assert.equal(readWall().stubs.length, 1); assert.equal(f.routes.length, 1);
  assert.deepEqual(f.events, [{ name: "claim_complete", params: { flow: "set", result: "claimed", storage: "ok" } }]);
  assert.equal(f.claim("Normal"), "busy"); assert.equal(f.routes.length, 1);
});

test("a submission reentered during the wall write cannot save twice", () => {
  const f = fixture(); let nested; let writes = 0;
  f.ports.save = (stub) => { writes++; nested = f.claim("Second"); return upsertStub(stub); };
  assert.equal(f.claim("First"), "claimed"); assert.equal(nested, "busy");
  assert.equal(writes, 1); assert.equal(readWall().stubs.length, 1);
  assert.equal(readWall().stubs[0].personal.friends[0].name, "First");
});


test("each failed submission is announced once, including an identical retry", () => {
  const f = fixture();
  f.block(true);
  assert.equal(f.claim("Ada"), "storage_failed");
  assert.equal(f.claim("Ada"), "storage_failed");
  assert.deepEqual(f.announcements, [f.errors.at(-1).message, f.errors.at(-1).message]);
  assert.equal(f.routes.length, 0);
  f.block(false);
  assert.equal(f.claim("Ada"), "claimed");
  assert.equal(f.announcements.length, 2);
  assert.equal(f.routes.length, 1);
});

test("invalid submissions are announced on every attempt", () => {
  const f = fixture();
  assert.equal(f.claim(" "), "invalid");
  assert.equal(f.claim(" "), "invalid");
  assert.deepEqual(f.announcements, [f.errors.at(-1).message, f.errors.at(-1).message]);
});

test("claim errors stay linked to the input without creating another live region", () => {
  const client = readFileSync(new URL("../src/app/claim/[set]/ClaimClient.tsx", import.meta.url), "utf8");
  assert.match(client, /aria-invalid=\{error\?\.nameInvalid \?\? false\}/);
  assert.match(client, /aria-describedby=\{error \? "claim-error" : undefined\}/);
  assert.match(client, /<p id="claim-error"[^>]*>\{error\.message\}/);
  assert.doesNotMatch(client, /role="(?:alert|status)"|aria-live|data-announce[^>]*claim-error/);
  assert.match(client, /import \{ announce \} from "@\/customer\/a11y\/announce"/);
  assert.match(client, /setBusy: setClaiming, setError, announce/);
});
