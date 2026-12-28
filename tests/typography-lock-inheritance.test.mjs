import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { loadServerModule } from "./lib/load-server.mjs";

const { enforceTypographyLocks, resolveFieldTypography } = await loadServerModule("src/customer/studio/stub/fonts.ts");

function stub(defaults, fields) {
  return {
    id: "inheritance-test",
    createdAt: "2026-10-12T00:00:00.000Z",
    event: { type: "concert", title: "Example" },
    versions: [{ id: "v1", edition: "researched", art: { kind: "procedural", seed: 1, provenance: "simulated" }, createdAt: "2026-10-12T00:00:00.000Z" }],
    currentVersionId: "v1",
    personal: {
      titleFont: 0, titleColor: "", foilTitle: true, hiddenFields: [], friends: [],
      typography: { catalogVersion: "2026-10-12.1", defaults: { title: defaults }, fields: { title: fields }, lockedFields: ["title"] },
    },
    material: "print", finish: "foil", torn: false, wallAngle: 0, photos: [],
  };
}

function change(stubValue, group, field, entry) {
  const typography = stubValue.personal.typography;
  return { ...stubValue, personal: { ...stubValue.personal, typography: { ...typography, [group]: { ...typography[group], [field]: entry } } } };
}

for (const { name, defaults, override, changed, property } of [
  { name: "family inherited beneath a size override", defaults: { familyId: "fraunces", sizePt: 14 }, override: { sizePt: 16 }, changed: { familyId: "oswald", sizePt: 14 }, property: "familyId" },
  { name: "size inherited beneath a family override", defaults: { familyId: "fraunces", sizePt: 14 }, override: { familyId: "oswald" }, changed: { familyId: "fraunces", sizePt: 18 }, property: "sizePt" },
  { name: "fallback inherited beneath a partial override", defaults: { familyId: "fraunces", fallbackFamilyId: "oswald" }, override: { sizePt: 16 }, changed: { familyId: "fraunces", fallbackFamilyId: "inter-tight" }, property: "fallbackFont" },
]) {
  test(`locked ${name} cannot change`, () => {
    const before = stub(defaults, override);
    const after = change(before, "defaults", "title", changed);
    assert.notDeepEqual(resolveFieldTypography(before, "title")[property], resolveFieldTypography(after, "title")[property]);
    assert.equal(enforceTypographyLocks(before, after).ok, false);
  });
}

test("equivalent values can move between defaults and overrides, and unlocked fields can change", () => {
  const before = stub({ familyId: "fraunces", sizePt: 14, fallbackFamilyId: "oswald" }, { sizePt: 16 });
  const moved = change(change(before, "defaults", "title", { sizePt: 16 }), "fields", "title", { familyId: "fraunces", fallbackFamilyId: "oswald" });
  assert.equal(enforceTypographyLocks(before, moved).ok, true);
  assert.equal(enforceTypographyLocks(before, change(before, "fields", "subtitle", { sizePt: 9 })).ok, true);
  const unlocked = { ...before, personal: { ...before.personal, typography: { ...before.personal.typography, lockedFields: [] } } };
  assert.equal(enforceTypographyLocks(before, unlocked).ok, false);
  assert.equal(enforceTypographyLocks(before, { ...before, personal: { ...before.personal, titleFont: 1 } }).ok, false);
});

const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "ticketstub-inheritance-"));
for (const name of Object.keys(process.env)) {
  if (/^(?:CONTEXT_|TICKETSTUB_|ADMIN_EMAILS|OPENAI_|ANTHROPIC_|OPENROUTER_|GEMINI_|GOOGLE_AI_|BRAVE_)/.test(name)) delete process.env[name];
}
Object.assign(process.env, { NODE_ENV: "test", TICKETSTUB_RUNTIME_MODE: "demo", TICKETSTUB_DB: join(dir, "app.sqlite"), TICKETSTUB_FILES: join(dir, "files"), CONTEXT_SECRET: "typography-test-key-at-least-thirty-two-characters" });
const { getStorage } = await loadServerModule("src/server/index.ts");
const storage = getStorage();
after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
});

test("storage rejects an inherited locked change and preserves the stored design", async () => {
  const now = Date.now();
  const before = { ...stub({ familyId: "fraunces", sizePt: 14 }, { sizePt: 16 }), updatedAt: now };
  const account = await storage.findOrCreateAccount(`inheritance-${randomUUID()}@example.test`, now);
  await storage.syncWall(account.id, [before], [], now);
  const prior = await storage.getWallStub(account.id, before.id);
  const altered = { ...change(before, "defaults", "title", { familyId: "oswald", sizePt: 14 }), updatedAt: now + 1 };
  await assert.rejects(() => storage.syncWall(account.id, [altered], [], now + 1), /locked by the organizer/);
  assert.deepEqual(await storage.getWallStub(account.id, before.id), prior);
});
