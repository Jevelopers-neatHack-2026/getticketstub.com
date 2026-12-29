import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { loadServerModule } from "./lib/load-server.mjs";

const {
  CURATED_FONTS,
  CURATED_FONT_CATALOG_VERSION,
  LEGACY_SYSTEM_FONT_STATUS,
  checkBatchTypography,
  curatedFontById,
  enforceTypographyLocks,
  inspectStubTypography,
  ptToCqwCss,
  resolveFieldTypography,
  searchCuratedFonts,
  typographyBoundsFor,
  validateTypographySettings,
} = await loadServerModule("src/customer/studio/stub/fonts.ts");
const { defaultTypographyForEdition } = await loadServerModule("src/customer/studio/stub/editions.ts");
const {
  approveFieldFallback,
  resetAllTypography,
  resetFieldTypography,
  setFieldFontFamily,
  setFieldFontSize,
  setFont,
} = await loadServerModule("src/customer/studio/editor/ops.ts");
const { studioControls, validateControl } = await loadServerModule("src/customer/studio/creative/controls.ts");
const { compareVersions, contextOf } = await loadServerModule("src/customer/studio/versions/versions.ts");
const { bindStub } = await loadServerModule("src/server/approval-token.ts");
const { defaultDesign, designStub } = await loadServerModule("src/customer/pages/organizer.ts");

function makeStub(overrides = {}) {
  const version = {
    id: "v-1",
    edition: "researched",
    art: { kind: "procedural", seed: 42, provenance: "simulated" },
    createdAt: "2026-10-12T00:00:00.000Z",
  };
  return {
    id: "stub-typo-1",
    createdAt: "2026-10-12T00:00:00.000Z",
    event: {
      type: "concert",
      title: "Midnight Orchestra",
      subtitle: "Autumn Tour",
      venue: "Harbour Hall",
      city: "Glasgow",
      dateISO: "2026-10-12",
      facts: [
        {
          id: "doors",
          label: "Doors 19:30",
          value: "19:30",
          source: "venue",
          confidence: 0.95,
          provenance: "simulated",
          kept: true,
        },
      ],
    },
    versions: [version],
    currentVersionId: "v-1",
    personal: {
      titleFont: 0,
      titleColor: "",
      foilTitle: true,
      hiddenFields: [],
      friends: [],
    },
    material: "print",
    finish: "foil",
    torn: false,
    wallAngle: 0,
    photos: [],
    ...overrides,
  };
}

test("curated font catalog covers all categories with cleared OFL provenance and searchable metadata", () => {
  const categories = new Set(CURATED_FONTS.map((f) => f.category));
  assert.deepEqual([...categories].sort(), ["display", "monospace", "sans", "serif"]);
  assert.ok(CURATED_FONTS.length >= 9);

  for (const font of CURATED_FONTS) {
    assert.equal(font.status, "cleared");
    assert.equal(font.license, "SIL OFL 1.1");
    assert.equal(font.provenance, "next/font/google");
    assert.ok(font.fileVersion === CURATED_FONT_CATALOG_VERSION);
    assert.ok(font.fileRef.startsWith("next/font/google:"));
    assert.ok(font.weights.length >= 1);
    assert.ok(font.scripts.includes("latin"));
    assert.ok(curatedFontById(font.fallbackId), `missing fallback ${font.fallbackId} for ${font.id}`);
  }

  assert.equal(LEGACY_SYSTEM_FONT_STATUS.status, "legacy-system-fallback");
  assert.equal(curatedFontById("didone"), undefined);
  assert.ok(searchCuratedFonts("mono", "monospace").some((f) => f.id === "jetbrains-mono"));
  assert.ok(searchCuratedFonts("baskerville", "serif").some((f) => f.id === "libre-baskerville"));
});

test("point-size bounds, cqw zoom invariance, overrides, and reset behave consistently", () => {
  const compactStub = makeStub(); // researched 2x3 in portrait
  const wideStub = makeStub({
    versions: [{ id: "v-1", edition: "classic", art: { kind: "procedural", seed: 1, provenance: "simulated" }, createdAt: "2026-10-12T00:00:00.000Z" }],
  });

  const compactTitleBounds = typographyBoundsFor(compactStub, "title");
  const wideTitleBounds = typographyBoundsFor(wideStub, "title");
  assert.equal(compactTitleBounds.minPt, 8);
  assert.equal(compactTitleBounds.maxPt, 24);
  assert.equal(compactTitleBounds.stepPt, 1);
  assert.equal(wideTitleBounds.maxPt, 36);
  assert.equal(ptToCqwCss(14, 2), "9.7222cqw");
  assert.equal(ptToCqwCss(18, 5.5), "4.5455cqw");

  // Unknown font and out-of-bounds pt size are refused
  assert.equal(setFieldFontFamily(compactStub, "title", "unapproved-font"), compactStub);
  assert.equal(setFieldFontSize(compactStub, "title", 5), compactStub);
  assert.equal(setFieldFontSize(compactStub, "title", 40), compactStub);

  // Valid family & pt size edit does not create artwork versions
  let edited = setFieldFontFamily(compactStub, "title", "playfair-display");
  edited = setFieldFontSize(edited, "title", 18);
  edited = setFieldFontFamily(edited, "facts", "jetbrains-mono");
  edited = setFieldFontSize(edited, "facts", 6);
  assert.equal(edited.versions.length, 1);

  const resolvedTitle = resolveFieldTypography(edited, "title");
  assert.equal(resolvedTitle.familyId, "playfair-display");
  assert.equal(resolvedTitle.fontVersion, CURATED_FONT_CATALOG_VERSION);
  assert.equal(resolvedTitle.sizePt, 18);
  assert.equal(resolvedTitle.source, "override");

  // Reset single field vs all fields while preserving edition defaults if present
  const withDefaults = {
    ...edited,
    personal: {
      ...edited.personal,
      typography: {
        ...edited.personal.typography,
        defaults: defaultTypographyForEdition("researched").defaults,
      },
    },
  };
  const resetTitle = resetFieldTypography(withDefaults, "title");
  assert.equal(resolveFieldTypography(resetTitle, "title").familyId, "fraunces");
  assert.equal(resolveFieldTypography(resetTitle, "title").source, "default");
  assert.equal(resolveFieldTypography(resetTitle, "facts").familyId, "jetbrains-mono");

  const resetAll = resetAllTypography(withDefaults);
  assert.equal(resolveFieldTypography(resetAll, "facts").familyId, "inter-tight");
  assert.equal(resolveFieldTypography(resetAll, "facts").source, "default");
});

test("organizer defaults reuse across batch and locked fields resist client/control/server mutations", () => {
  const baseDesign = defaultDesign();
  const design = {
    ...baseDesign,
    organizer: "NeatHack",
    title: "NeatHack Finals",
    locks: { ...baseDesign.locks, typographyFields: ["title"] },
    typography: {
      catalogVersion: CURATED_FONT_CATALOG_VERSION,
      fields: {
        title: { familyId: "oswald", fontVersion: CURATED_FONT_CATALOG_VERSION, sizePt: 16 },
        subtitle: { familyId: "space-grotesk", fontVersion: CURATED_FONT_CATALOG_VERSION, sizePt: 8 },
      },
      lockedFields: ["title"],
    },
  };

  const guestA = designStub(design, { id: "g-1", seat: "Seat A12", name: "Priya Raman" });
  const guestB = designStub(design, { id: "g-2", seat: "Seat B04", name: "Tomás Ortega" });
  assert.equal(resolveFieldTypography(guestA, "title").familyId, "oswald");
  assert.equal(resolveFieldTypography(guestA, "title").sizePt, 16);
  assert.equal(resolveFieldTypography(guestA, "title").locked, true);
  assert.equal(resolveFieldTypography(guestB, "subtitle").familyId, "space-grotesk");
  assert.equal(guestA.event.seat, "Seat A12");
  assert.equal(guestB.event.seat, "Seat B04");

  // Locked title cannot be altered via ops or creative controls; unlocked subtitle can
  assert.equal(setFieldFontFamily(guestA, "title", "fraunces"), guestA);
  assert.equal(setFieldFontSize(guestA, "title", 12), guestA);
  assert.equal(setFont(guestA, 2), guestA);
  assert.equal(resetFieldTypography(guestA, "title"), guestA);

  const unlockedEdit = setFieldFontSize(guestA, "subtitle", 9);
  assert.equal(resolveFieldTypography(unlockedEdit, "subtitle").sizePt, 9);

  const controls = studioControls(guestA);
  assert.equal(validateControl(controls, "title_font_family", "fraunces").code, "locked");
  assert.equal(validateControl(controls, "title_size_pt", 12).code, "locked");
  assert.equal(validateControl(controls, "subtitle_size_pt", 9).ok, true);

  // Tampered client payload attempting to unlock or overwrite title is rejected by enforceTypographyLocks
  const tamperedUnlock = {
    ...guestA,
    personal: {
      ...guestA.personal,
      typography: {
        ...guestA.personal.typography,
        lockedFields: [],
        fields: { ...guestA.personal.typography.fields, title: { familyId: "fraunces", sizePt: 12 } },
      },
    },
  };
  assert.equal(enforceTypographyLocks(guestA, tamperedUnlock).ok, false);
  assert.equal(enforceTypographyLocks(guestA, unlockedEdit).ok, true);
});

test("readiness, deterministic fallback, RTL/non-Latin, overflow, and batch verification catch issues per field & row", () => {
  const base = makeStub({
    personal: {
      titleFont: 0,
      titleColor: "",
      foilTitle: true,
      hiddenFields: [],
      friends: [],
      typography: {
        catalogVersion: CURATED_FONT_CATALOG_VERSION,
        fields: {
          title: { familyId: "playfair-display", fontVersion: CURATED_FONT_CATALOG_VERSION, sizePt: 14 },
        },
      },
    },
  });

  // 1. Missing primary font blocks approval until an approved deterministic fallback is recorded & ready
  const missingReport = inspectStubTypography(base, { fontStates: { "playfair-display": "missing", fraunces: "ready" } });
  assert.equal(missingReport.approvalBlocked, true);
  assert.equal(missingReport.findings[0].code, "font_missing");

  const withFallback = approveFieldFallback(base, "title", "fraunces");
  const fallbackReport = inspectStubTypography(withFallback, { fontStates: { "playfair-display": "missing", fraunces: "ready" } });
  assert.equal(fallbackReport.approvalBlocked, false);
  assert.equal(fallbackReport.recordedFallbacks.length, 1);
  assert.equal(fallbackReport.recordedFallbacks[0].fallbackId, "fraunces");

  // 2. Accents & combining marks pass cleanly; RTL/non-Latin script is flagged cleanly
  const accented = makeStub({
    event: { ...base.event, title: "Cafe\u0301 Tomás" },
  });
  assert.equal(inspectStubTypography(accented).approvalBlocked, false);

  const rtl = makeStub({
    event: { ...base.event, title: "حفل موسيقي" },
  });
  const rtlReport = inspectStubTypography(rtl);
  assert.equal(rtlReport.approvalBlocked, true);
  assert.equal(rtlReport.findings[0].code, "rtl_direction");
  assert.equal(rtlReport.findings[0].field, "title");

  // 3. Batch validation reports exact row index, guest name, and field on oversized personalized names
  const guestOk = makeStub({ id: "b-1", personal: { ...base.personal, guestName: "Priya" } });
  const guestOverflow = makeStub({
    id: "b-2",
    personal: {
      ...base.personal,
      guestName: "Supercalifragilisticexpialidocious",
      typography: {
        catalogVersion: CURATED_FONT_CATALOG_VERSION,
        fields: { title: { familyId: "oswald", sizePt: 22 } },
      },
    },
  });
  const batch = checkBatchTypography([guestOk, guestOverflow]);
  assert.equal(batch.ok, false);
  assert.equal(batch.findings[0].rowIndex, 1);
  assert.equal(batch.findings[0].guestName, "Supercalifragilisticexpialidocious");
  assert.equal(batch.findings[0].field, "title");
  assert.equal(batch.findings[0].code, "overflow");
});

test("typography edits preserve art hash, invalidate prior approval bindings, and record version diffs", () => {
  const legacy = makeStub();
  const edited = setFieldFontSize(setFieldFontFamily(legacy, "title", "jetbrains-mono"), "title", 16);

  const bBefore = bindStub(legacy, "classic", { hash: "a".repeat(64), source: "ref" });
  const bAfter = bindStub(edited, "classic", { hash: "a".repeat(64), source: "ref" });
  assert.ok(bBefore && bAfter);
  assert.equal(bBefore.artHash, bAfter.artHash);
  assert.equal(bBefore.factsHash, bAfter.factsHash);
  assert.notEqual(bBefore.compositionHash, bAfter.compositionHash);

  const v1 = { ...legacy.versions[0], context: contextOf(legacy) };
  const v2 = { ...edited.versions[0], id: "v-2", parentId: "v-1", context: contextOf(edited) };
  const stubWithVersions = { ...edited, versions: [v1, v2], currentVersionId: "v-2" };
  const diffs = compareVersions(stubWithVersions, "v-1", "v-2");
  assert.ok(diffs.some((d) => d.field === "personalization" && d.text.includes("per-field typography updated")));
});

// Server persistence, validation, public projection, and SQLite organizer lock enforcement
const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "ticketstub-typo-server-"));
for (const name of Object.keys(process.env)) {
  if (/^(?:CONTEXT_|TICKETSTUB_|ADMIN_EMAILS|OPENAI_|ANTHROPIC_|OPENROUTER_|GEMINI_|GOOGLE_AI_|BRAVE_)/.test(name)) {
    delete process.env[name];
  }
}
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "typography-test-key-at-least-thirty-two-characters",
});

const { getStorage } = await loadServerModule("src/server/index.ts");
const { readStub } = await loadServerModule("src/server/validate.ts");
const { publicStub } = await loadServerModule("src/server/project.ts");
const storage = getStorage();

after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) {
    if (!(name in savedEnv)) delete process.env[name];
  }
  Object.assign(process.env, savedEnv);
});

test("server validate, public projection, and syncWall enforce font catalog, pt bounds, and locks", async () => {
  const now = Date.now();
  const valid = makeStub({
    id: `srv-${randomUUID().slice(0, 8)}`,
    updatedAt: now,
    personal: {
      titleFont: 0,
      titleColor: "",
      foilTitle: true,
      hiddenFields: [],
      friends: [],
      typography: {
        catalogVersion: CURATED_FONT_CATALOG_VERSION,
        fields: { title: { familyId: "libre-baskerville", fontVersion: CURATED_FONT_CATALOG_VERSION, sizePt: 15 } },
        lockedFields: ["title"],
      },
    },
  });

  const validated = readStub(valid, now);
  assert.equal(validated.personal.typography.fields.title.familyId, "libre-baskerville");
  assert.equal(validated.personal.typography.fields.title.sizePt, 15);
  assert.deepEqual((await publicStub(validated)).personal.typography.lockedFields, ["title"]);

  // Invalid catalog font & out-of-range size rejected by readStub
  const badFont = {
    ...valid,
    personal: {
      ...valid.personal,
      typography: { catalogVersion: CURATED_FONT_CATALOG_VERSION, fields: { title: { familyId: "system-unapproved", sizePt: 15 } } },
    },
  };
  assert.throws(() => readStub(badFont, now), /cleared curated catalog/);

  const badSize = {
    ...valid,
    personal: {
      ...valid.personal,
      typography: { catalogVersion: CURATED_FONT_CATALOG_VERSION, fields: { title: { familyId: "fraunces", sizePt: 99 } } },
    },
  };
  assert.throws(() => readStub(badSize, now), /must stay between 8 and 24 pt/);

  const validationDirect = validateTypographySettings(valid.personal.typography, valid);
  assert.equal(validationDirect.ok, true);

  // Sync onto wall, then attempt to overwrite locked title typography on newer timestamp -> rejected
  const acct = await storage.findOrCreateAccount(`typo-${randomUUID()}@example.test`, now);
  await storage.syncWall(acct.id, [validated], [], now);
  const tampered = {
    ...validated,
    updatedAt: now + 1000,
    personal: {
      ...validated.personal,
      typography: {
        catalogVersion: CURATED_FONT_CATALOG_VERSION,
        fields: { title: { familyId: "oswald", sizePt: 18 } },
        lockedFields: ["title"],
      },
    },
  };
  await assert.rejects(() => storage.syncWall(acct.id, [tampered], [], now + 1000), /locked by the organizer/);
});
