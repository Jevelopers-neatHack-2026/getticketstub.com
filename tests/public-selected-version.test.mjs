import assert from "node:assert/strict";
import { globSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { sep, join } from "node:path";
import { tmpdir } from "node:os";
import { test, after } from "node:test";
import "./analytics-hooks.mjs";

const filesDir = mkdtempSync(join(tmpdir(), "public-art-"));
process.env.TICKETSTUB_FILES = filesDir;
for (const name of ["ab".repeat(32) + ".png", "ab".repeat(32) + ".jpg", "ab".repeat(32) + ".webp", "cd".repeat(32) + ".png"]) {
  writeFileSync(join(filesDir, name), "stored image");
}
after(() => rmSync(filesDir, { recursive: true, force: true }));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (spec === "next/server") return next("next/server.js", ctx);
    if (spec.endsWith(".module.css")) return { url: "data:text/javascript,export default new Proxy({}, {get: (_, key) => key})", shortCircuit: true };
    return next(spec, ctx);
  },
});

const { publicStub, publicWallStub } = await import("../src/server/project.ts");
const { currentVersion } = await import("../src/customer/studio/types.ts");
const { EDITION_META } = await import("../src/customer/studio/stub/editions.ts");
const { releaseArt } = await import("../src/customer/studio/versions/retention.ts");

function makeStub(selected = 0) {
  const versions = Array.from({ length: 75 }, (_, i) => ({
    id: `version-${i}`, edition: "classic", createdAt: "2026-01-01",
    art: { kind: "image", src: `https://example.com/${i}.png`, seed: i, provenance: "simulated", privatePrompt: "secret art context" },
    privateContext: "secret version context",
  }));
  return {
    id: "stub", createdAt: "2026-01-01", event: { type: "generic", title: "Event", facts: [] },
    versions, currentVersionId: versions[selected].id,
    personal: { titleFont: 0, titleColor: "#000000", friends: ["secret guest"], note: "secret note" },
    material: "paper", finish: "matte", torn: false, wallAngle: 0, photos: ["secret photo"],
  };
}

for (const [name, project] of [["share", publicStub], ["wall", publicWallStub]]) {
  test(`${name} respects the first duplicate even when its artwork is unusable`, async () => {
    for (const bad of [{ kind: "image", unavailable: true }, null, {}]) {
      const stub = makeStub();
      stub.versions.length = 3;
      stub.versions[1].id = stub.versions[2].id = "duplicate";
      stub.versions[1].art = bad;
      stub.currentVersionId = "duplicate";
      const before = structuredClone(stub);
      const projected = await project(stub);
      assert.equal(currentVersion(projected).art.seed, 0);
      assert.deepEqual(projected.versions.map(v => v.art.seed), [0]);
      assert.deepEqual(await project(projected), projected);
      assert.deepEqual(stub, before);
    }
  });

  test(`${name} preserves parent identity through mixed ID collisions`, async () => {
    for (const excluded of [false, true]) {
      const stub = makeStub();
      stub.versions.length = 4;
      stub.versions[0].id = 42;
      stub.versions[1].id = "42";
      stub.versions[2].id = "42-1";
      if (excluded) stub.versions[2].art.unavailable = true;
      stub.versions[3].id = "child";
      stub.versions[3].parentId = "42-1";
      stub.currentVersionId = "child";
      const projected = await project(stub);
      const child = currentVersion(projected);
      const parent = projected.versions.find(v => v.art.seed === 2);
      assert.notEqual(child.parentId, projected.versions.find(v => v.art.seed === 1).id);
      if (excluded) assert.ok(!projected.versions.some(v => v.id === child.parentId));
      else assert.equal(child.parentId, parent.id);
      assert.deepEqual(await project(projected), projected);
    }
    const stub = makeStub();
    stub.versions.length = 3;
    stub.versions[0].id = 42;
    stub.versions[1].id = "42";
    stub.versions[2].id = "child";
    stub.versions[2].parentId = "42";
    stub.currentVersionId = "child";
    const projected = await project(stub);
    assert.equal(currentVersion(projected).parentId, projected.versions.find(v => v.art.seed === 1).id);

    stub.versions[1].art.unavailable = true;
    const missingParent = await project(stub);
    assert.ok(!missingParent.versions.some(v => v.id === currentVersion(missingParent).parentId));
    assert.deepEqual(await project(missingParent), missingParent);
  });
}

test("missing stored selection cannot evict an intact image", async () => {
  const stub = makeStub(50);
  stub.versions.length = 51;
  stub.versions[50].art = { kind: "image", src: `/api/files/${"ef".repeat(32)}.png`, seed: 50, provenance: "live" };
  const before = structuredClone(stub);
  const projected = (await publicStub(stub));
  assert.deepEqual(projected.versions.map(v => v.id), stub.versions.slice(0, 50).map(v => v.id));
  assert.equal(currentVersion(projected).art.src, stub.versions[0].art.src);
  assert.deepEqual((await publicStub(projected)), projected);
  assert.deepEqual(stub, before);
});

for (const selected of [0, 49, 50, 74]) {
  test(`retains selection ${selected} in a capped public history`, async () => {
    const stub = makeStub(selected);
    const before = structuredClone(stub);
    const projected = (await publicStub(stub));
    const expected = selected < 50 ? stub.versions.slice(0, 50) : [...stub.versions.slice(0, 49), stub.versions[selected]];
    assert.deepEqual(projected.versions.map((v) => v.id), expected.map((v) => v.id));
    assert.equal(currentVersion(projected).art.src, stub.versions[selected].art.src);
    assert.equal(projected.currentVersionId, currentVersion(projected).id);
    assert.deepEqual((await publicStub(projected)), projected);
    assert.deepEqual(stub, before);
    assert.doesNotMatch(JSON.stringify(projected), /secret/);
  });
}

test("filters malformed versions before the cap and selection", async () => {
  const stub = makeStub(74);
  stub.versions.splice(2, 0, null, {}, { id: "bad", art: null }, "bad");
  const projected = (await publicStub(stub));
  assert.equal(projected.versions.length, 50);
  assert.deepEqual(projected.versions.map((v) => v.id), [...Array.from({ length: 49 }, (_, i) => `version-${i}`), "version-74"]);
  assert.equal(currentVersion(projected).art.seed, 74);
});

test("keeps a selected artwork and its parent when IDs collide after truncation", async () => {
  const stub = makeStub(74);
  const prefix = "x".repeat(128);
  stub.versions[0].id = `${prefix}-other`;
  stub.versions[74].id = `${prefix}-selected`;
  stub.versions[74].parentId = stub.versions[0].id;
  stub.currentVersionId = stub.versions[74].id;
  const projected = (await publicStub(stub));
  assert.equal(projected.currentVersionId, prefix);
  assert.equal(currentVersion(projected).art.seed, 74);
  assert.equal(currentVersion(projected).parentId, projected.versions[0].id);
  assert.notEqual(projected.versions[0].id, prefix);
  assert.equal(projected.versions.length, 50);
  assert.deepEqual((await publicStub(projected)), projected);
});

test("keeps legacy empty history and points a stale selection to the first usable design", async () => {
  const empty = makeStub();
  empty.versions = [];
  empty.currentVersionId = "legacy";
  assert.deepEqual((await publicStub(empty)).versions, []);
  assert.equal((await publicStub(empty)).currentVersionId, "legacy");
  const missing = makeStub();
  missing.currentVersionId = "missing";
  const projected = (await publicStub(missing));
  assert.equal(projected.currentVersionId, projected.versions[0].id);
  assert.equal(currentVersion(projected).art.seed, 0);
});

test("skips malformed version IDs even beyond the history cap", async () => {
  const stub = makeStub();
  stub.versions.splice(1, 0, { id: { toString: null }, art: {} }, { art: {} }, { id: 42, art: {} }, { id: "", art: {} });
  stub.versions.push({ id: { toString: null }, art: {} });
  const projected = (await publicStub(stub));
  assert.equal(projected.versions.length, 50);
  assert.equal(currentVersion(projected).art.seed, 0);
  assert.deepEqual(projected.versions.map((v) => v.id), Array.from({ length: 50 }, (_, i) => `version-${i}`));
  assert.deepEqual((await publicStub(projected)), projected);
});

test("missing selection still falls back when a retained ID truncates to it", async () => {
  const stub = makeStub();
  const missing = "x".repeat(128);
  stub.currentVersionId = missing;
  stub.versions.splice(1, 0, { id: "bad", art: null });
  stub.versions[50].id = `${missing}-suffix`;
  // A duplicate of the fallback ID must remain stable on repeated projection too.
  stub.versions[2].id = stub.versions[0].id;
  const projected = (await publicStub(stub));
  assert.equal(currentVersion(projected).art.seed, 0);
  assert.equal(projected.currentVersionId, projected.versions[0].id);
  assert.deepEqual((await publicStub(projected)), projected);
});

test("an empty ID beyond the cap cannot override the first artwork when selection is absent", async () => {
  const stub = makeStub();
  delete stub.currentVersionId;
  stub.versions[50].id = "";
  const projected = (await publicStub(stub));
  assert.equal(currentVersion(projected).art.seed, 0);
  assert.deepEqual(projected.versions.map((v) => v.id), stub.versions.slice(0, 50).map((v) => v.id));
  assert.deepEqual((await publicStub(projected)), projected);
});

test("a malformed date on the selected 51st version leaves its artwork usable", async () => {
  const stub = makeStub(50);
  stub.versions[50].createdAt = { toString: null };
  const projected = (await publicStub(stub));
  assert.equal(currentVersion(projected).art.seed, 50);
  assert.equal(currentVersion(projected).createdAt, "");
  assert.deepEqual((await publicStub(projected)), projected);
});

test("the selected 51st version keeps its artwork with a supported edition", async () => {
  const stub = makeStub(50);
  stub.versions[50].edition = "retired";
  const projected = (await publicStub(stub));
  const selected = currentVersion(projected);
  assert.equal(selected.art.src, stub.versions[50].art.src);
  assert.equal(selected.edition, "researched");
  assert.ok(EDITION_META[selected.edition].orientation);
  assert.equal(projected.versions[0].edition, "classic");
  assert.deepEqual((await publicStub(projected)), projected);
});

test("unselected retired editions leave room for supported share artwork", async () => {
  const stub = makeStub();
  stub.versions.length = 51;
  for (const version of stub.versions.slice(1, 50)) version.edition = "retired";

  const projected = (await publicStub(stub));
  assert.deepEqual(projected.versions.map(({ id }) => id), ["version-0", "version-50"]);
  assert.equal(projected.versions[1].art.src, stub.versions[50].art.src);
  assert.equal(projected.currentVersionId, "version-0");
  assert.deepEqual((await publicStub(projected)), projected);
});

test("share edition filtering keeps first-match behavior for legacy duplicate IDs", async () => {
  const stub = makeStub();
  stub.versions.length = 3;
  stub.versions[1].edition = "retired";
  stub.versions[1].id = stub.versions[2].id;

  const projected = (await publicStub(stub));
  assert.deepEqual(projected.versions.map(({ id }) => id), ["version-0"]);
});

test("private or unsupported art metadata on the selected 51st version stays out of shares", async () => {
  for (const invalid of [{ note: "secret" }, ["secret"], "secret"]) {
    const stub = makeStub(50);
    Object.assign(stub.versions[50].art, { kind: invalid, provenance: invalid });
    const projected = (await publicStub(stub));
    assert.doesNotMatch(JSON.stringify(projected), /secret/);
    const { art } = currentVersion(projected);
    assert.equal(art.seed, 50);
    assert.equal(art.kind, "procedural");
    assert.equal(art.src, undefined);
    assert.equal(art.provenance, "simulated");
    assert.deepEqual((await publicStub(projected)), projected);
  }
});

test("public history preserves supported image provenance", async () => {
  const stub = makeStub();
  const values = ["live", "sandbox", "simulated", "estimated", "pending", "customer"];
  values.forEach((value, i) => { stub.versions[i].art.provenance = value; });
  const projected = (await publicStub(stub));
  assert.deepEqual(projected.versions.slice(0, values.length).map((v) => v.art.provenance), values);
  assert.equal(currentVersion(projected).art.kind, "image");
});

test("array art before the cap leaves space for the 50th usable version", async () => {
  const stub = makeStub();
  stub.versions[1].art = [];
  const projected = (await publicStub(stub));
  assert.equal(projected.versions.length, 50);
  assert.equal(projected.versions.at(-1).art.seed, 50);
});

test("selected array art beyond the cap falls back to the first usable artwork", async () => {
  const stub = makeStub(50);
  stub.versions[50].art = [];
  const projected = (await publicStub(stub));
  assert.equal(currentVersion(projected).art.src, stub.versions[0].art.src);
  assert.deepEqual(projected.versions.map((v) => v.id), stub.versions.slice(0, 50).map((v) => v.id));
  assert.deepEqual((await publicStub(projected)), projected);
});

test("a sole numeric legacy ID keeps its image through share write, read and render", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
  const stub = makeStub();
  stub.versions = [{ ...stub.versions[0], id: 42 }];
  stub.currentVersionId = "42";
  const written = (await publicStub(stub));
  const read = (await publicStub(written));
  const html = renderToStaticMarkup(createElement(StubView, { stub: read, still: true }));
  assert.ok(html.includes(`src="${stub.versions[0].art.src}"`));
  assert.equal(read.versions.length, 1);
  assert.equal(typeof read.currentVersionId, "string");
  assert.ok(read.currentVersionId.length > 0);
  assert.equal(read.versions[0].id, read.currentVersionId);
  assert.equal(stub.versions[0].id, 42);
  assert.deepEqual(read, written);
  assert.doesNotMatch(JSON.stringify(read), /secret/);
});

test("legacy fallback picks the first public image without coercing invalid IDs", async () => {
  const stub = makeStub();
  stub.versions = [
    null, { art: [] }, { art: {} },
    { art: { kind: "image", src: "data:secret" } },
    { ...stub.versions[1], id: { toString: null, note: "secret" } },
    { ...stub.versions[2], id: "" },
  ];
  const projected = (await publicStub(stub));
  assert.equal(projected.versions.length, 1);
  assert.equal(currentVersion(projected).art.src, stub.versions[4].art.src);
  assert.doesNotMatch(JSON.stringify(projected), /secret/);
  assert.deepEqual((await publicStub(projected)), projected);
});

test("legacy procedural artwork with a missing ID keeps its seed", async () => {
  const stub = makeStub();
  stub.versions = [{ art: { kind: "procedural", seed: 17 } }];
  const projected = (await publicStub(stub));
  assert.equal(currentVersion(projected).art.seed, 17);
  assert.deepEqual((await publicStub(projected)), projected);
});

test("empty artwork cannot consume a history slot or displace a selected image", async () => {
  const early = makeStub();
  early.versions.splice(1, 0, { id: "bad", art: {} });
  const first = (await publicStub(early));
  assert.deepEqual(first.versions.map((v) => v.id), early.versions.filter((v) => v.id !== "bad").slice(0, 50).map((v) => v.id));
  assert.deepEqual((await publicStub(first)), first);

  const late = makeStub();
  late.versions[50] = { id: "bad", art: {} };
  late.currentVersionId = "bad";
  const projected = (await publicStub(late));
  assert.deepEqual(projected.versions.map((v) => v.id), late.versions.slice(0, 50).map((v) => v.id));
  assert.equal(currentVersion(projected).art.src, late.versions[0].art.src);
  assert.deepEqual((await publicStub(projected)), projected);
});

test("numeric and mixed legacy histories retain the selected numeric image", async () => {
  for (const firstId of [41, "41"]) {
    const stub = makeStub();
    stub.versions = [{ ...stub.versions[0], id: firstId }, { ...stub.versions[1], id: 42 }];
    stub.currentVersionId = "42";
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.deepEqual(read.versions.map((v) => v.id), ["41", "42"]);
    assert.equal(currentVersion(read).art.src, stub.versions[1].art.src);
    assert.deepEqual(read, written);
  }
});

test("source-less legacy image with a seed remains renderable", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
  const stub = makeStub();
  stub.versions = [{ id: 42, edition: "classic", art: { kind: "image", seed: 17 } }];
  stub.currentVersionId = "42";
  const written = (await publicStub(stub));
  const read = (await publicStub(written));
  assert.equal(currentVersion(read).art.kind, "procedural");
  assert.equal(currentVersion(read).art.seed, 17);
  assert.ok(renderToStaticMarkup(createElement(StubView, { stub: read, still: true })).length > 0);
  assert.deepEqual(read, written);
  stub.versions[0].id = { toString: null };
  const fallback = (await publicStub(stub));
  assert.equal(currentVersion(fallback).art.seed, 17);
  assert.ok(renderToStaticMarkup(createElement(StubView, { stub: fallback, still: true })).length > 0);
  assert.deepEqual((await publicStub(fallback)), fallback);
});

for (const [first, second, requested] of [
  [41, 42, 42], [41, "42", 42], [42, "42", "42"], ["42", 42, 42], [1, 0, 0],
]) {
  test(`selects ${JSON.stringify(requested)} from ${JSON.stringify([first, second])} before normalizing IDs`, async () => {
    const stub = makeStub();
    stub.versions = [{ ...stub.versions[0], id: first }, { ...stub.versions[1], id: second }];
    stub.currentVersionId = requested;
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.equal(currentVersion(read).art.src, stub.versions[1].art.src);
    assert.equal(read.currentVersionId, String(requested));
    assert.deepEqual(read, written);
  });
}

async function renderShare(stub) {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
  return renderToStaticMarkup(createElement(StubView, { stub, still: true }));
}

for (const src of [
  "https://example.com/Show Poster.png", "https://example.com/art.png?show=My Show#front cover", "/brand/wordmark.svg?v=My Show#front cover",
  "/brand/wordmark.svg?show=My\u00a0Show", "/brand/wordmark.svg#front\u00a0cover",
]) {
  test(`preserves selected live art with spaces in ${src} through both projections`, async () => {
    const stub = makeStub(50);
    Object.assign(stub.versions[50].art, { src, provenance: "live" });
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    for (const projected of [written, read]) {
      assert.equal(currentVersion(projected).art.src, src);
      assert.equal(currentVersion(projected).id, stub.currentVersionId);
    }
    assert.deepEqual(read, written);
  });
}

test("missing and released art use the same padded centered status outside the moving layer", async () => {
  for (const missing of [true, false]) {
    const stub = makeStub();
    stub.versions = missing ? [] : [releaseArt(stub.versions[0])];
    const html = await renderShare((await publicStub((await publicStub(stub)))));
    assert.match(html, /<div class="artBox"><div class="artInner"><\/div><div class="artStatus">Art unavailable<\/div>/);
    assert.equal((html.match(/Art unavailable/g) ?? []).length, 1);
  }
  const css = readFileSync(new URL("../src/customer/studio/stub/StubView.module.css", import.meta.url), "utf8");
  const status = css.match(/\.artStatus\s*\{([^}]*)\}/)?.[1] ?? "";
  for (const declaration of [/position:\s*absolute/, /inset:\s*0/, /display:\s*flex/, /align-items:\s*center/, /justify-content:\s*center/, /padding:\s*2cqw/, /font-size:\s*3cqw/, /box-sizing:\s*border-box/, /text-align:\s*center/]) assert.match(status, declaration);
  // At 100px and 600px stub widths the narrowest standard art box (27cqw)
  // retains 23cqw for text after padding; the two words can wrap within it.
  for (const width of [100, 600]) {
    const contentWidth = width * (0.27 - 0.04);
    const fontSize = width * 0.03;
    assert.ok(contentWidth / fontSize >= "unavailable".length * 0.6);
  }
});

test("empty legacy art renders with seed zero after share write and read", async () => {
  const stub = makeStub();
  stub.versions = [{ ...stub.versions[0], art: {} }];
  const written = (await publicStub(stub));
  const read = (await publicStub(written));
  assert.ok((await renderShare(read)).length > 0);
  assert.equal(currentVersion(read).art.kind, "procedural");
  assert.equal(currentVersion(read).art.seed, 0);
  assert.deepEqual(read, written);
});


for (const [requested, other] of [["42", 42], [42, "42"]]) {
  for (const [exactIndex, otherIndex] of [[1, 51], [51, 1]]) {
    test(`released ${JSON.stringify(requested)} at index ${exactIndex} falls back despite a different ID type`, async () => {
      const stub = makeStub();
      stub.currentVersionId = requested;
      stub.versions[exactIndex] = releaseArt({ ...stub.versions[exactIndex], id: requested });
      stub.versions[otherIndex].id = other;
      const expected = stub.versions.filter((_, i) => i !== exactIndex).slice(0, 50);
      const written = (await publicStub(stub));
      assert.equal(written.currentVersionId, expected[0].id);
      assert.equal(currentVersion(written).art.src, expected[0].art.src);
      assert.deepEqual(written.versions.map((v) => v.art.src), expected.map((v) => v.art.src));
      assert.deepEqual((await publicStub(written)), written);
    });
  }
}

test("an exact ID with missing art blocks selection of its numeric counterpart", async () => {
  const stub = makeStub();
  stub.currentVersionId = "42";
  stub.versions[1].id = 42;
  stub.versions.push({ id: "42", art: null });
  const written = (await publicStub(stub));
  assert.equal(written.currentVersionId, stub.versions[0].id);
  assert.deepEqual((await publicStub(written)), written);
});

for (const index of [1, 50]) {
  test(`released version at index ${index} cannot displace an intact image`, async () => {
    const stub = makeStub(index);
    stub.versions.length = 51;
    stub.versions[index] = releaseArt(stub.versions[index]);
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.deepEqual(read.versions.map((v) => v.id), stub.versions.filter((_, i) => i !== index).map((v) => v.id));
    assert.equal(currentVersion(read).art.src, stub.versions[0].art.src);
    assert.deepEqual(read, written);
  });
}

test("the public brand image list matches the bundled assets", async () => {
  const { BRAND_IMAGES } = await import("../src/server/brand-images.ts");
  const files = globSync("brand/**/*.{avif,gif,jpg,jpeg,png,svg,webp}", { cwd: new URL("../public/", import.meta.url) });
  assert.deepEqual(BRAND_IMAGES, new Set(files.map((file) => "/" + file.split(sep).join("/"))));
});

for (const suffix of ["?v=2", "#preview", "?v=2#preview"]) {
  test(`stored live artwork with ${suffix} remains selected and publicly readable`, async (t) => {
    const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
    const db = openDatabase(":memory:");
    t.after(() => db.close());
    const storage = new SqliteStorage(db);
    const stub = makeStub(50);
    const name = `${"ab".repeat(32)}.png`;
    const path = `/api/files/${name}`;
    Object.assign(stub.versions[50].art, { src: path + suffix, provenance: "live" });
    // Existing shares may still contain the original URL.
    await storage.upsertShare("owner", stub, "share-token", 1);
    assert.equal(await storage.canReadFile(name, null), true);
    const written = (await publicStub(stub));
    assert.equal(currentVersion(written).art.src, path);
    const read = (await publicStub(written));
    assert.deepEqual(read, written);
    assert.ok((await renderShare(read)).includes(`src="${path}"`));
  });
}

for (const credentials of ["test-user:test-pass", "test-user", ":test-pass"]) {
  test(`a selected HTTPS image with ${credentials} in its authority stays private`, async () => {
    const stub = makeStub(50);
    stub.versions[50].art.src = `https://${credentials}@example.com/art.png`;
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    for (const projection of [written, read]) {
      assert.doesNotMatch(JSON.stringify(projection), /test-user|test-pass/);
      assert.equal(currentVersion(projection).art.src, undefined);
    }
    assert.deepEqual(read, written);
  });
}

for (const src of ["/api/files/old.png", "https://", "/brand/", "/brand/wordmark.png", "/brand/wordmark.png?v=2"]) {
  for (const index of [1, 50]) {
    test(`invalid image "${src}" at index ${index} leaves room for all 50 intact images`, async () => {
      const stub = makeStub(index);
      stub.versions.length = 51;
      stub.versions[index].art = { kind: "image", src };
      const expected = stub.versions.filter((_, i) => i !== index).map((v) => v.art.src);
      const written = (await publicStub(stub));
      const read = (await publicStub(written));
      assert.deepEqual(written.versions.map((v) => v.art.src), expected);
      assert.equal(currentVersion(written).art.src, expected[0]);
      assert.deepEqual(read, written);
      assert.ok((await renderShare(read)).includes(`src="${expected[0]}"`));
    });
  }
}

test("public art keeps valid image sources and drops invalid sources even with a usable seed", async () => {
  const stub = makeStub();
  const hash = "ab".repeat(32);
  const valid = [
    ...["png", "jpg", "webp"].map((ext) => `/api/files/${hash}.${ext}`),
    "https://example.com:8443/image?id=42", "https://example.com/@art.png", "/brand/mockup-art-glasgow.webp",
    "/brand/wordmark.svg", "/brand/wordmark.svg?v=2#preview",
  ];
  const invalid = [
    `/api/files/${hash}.gif`, `/api/files/${hash.toUpperCase()}.png`, `/api/files/sub/${hash}.jpg`,
    `/api/files/sub/../${hash}.png?v=2`, "/brand/wordmark.png",
    "https://bad host/art.png", "https://example.com:bad/art.png", "https:///art.png",
    "/brand/?v=1", "/brand/folder/", "/brand/../art.png", "/brand/%2e%2e/art.png", "/brand/file.txt",
  ];
  stub.versions = [...valid, ...invalid].map((src, i) => ({
    ...stub.versions[i], art: { kind: "image", src, seed: i },
  }));
  const written = (await publicStub(stub));
  assert.deepEqual(written.versions.slice(0, valid.length).map((v) => v.art.src), valid);
  assert.deepEqual(written.versions.slice(valid.length).map((v) => v.art), invalid.map((_, i) => ({
    kind: "procedural", seed: i + valid.length, provenance: "simulated",
  })));
  assert.deepEqual((await publicStub(written)), written);
});

test("a released image yields to legacy art even without usable IDs", async () => {
  const stub = makeStub();
  stub.versions = [releaseArt(stub.versions[0]), { art: stub.versions[1].art }];
  const written = (await publicStub(stub));
  assert.equal(currentVersion(written).art.src, stub.versions[1].art.src);
  assert.deepEqual((await publicStub(written)), written);
});

test("a released-only share shows unavailable artwork", async () => {
  const stub = makeStub();
  stub.versions = [releaseArt(stub.versions[0])];
  const written = (await publicStub(stub));
  const read = (await publicStub(written));
  assert.match(await renderShare(read), /Art unavailable/);
  assert.deepEqual(read, written);
});

for (const art of [
  { kind: "image", seed: 17, provenance: "live" },
  { kind: "image", seed: 17, vibe: "photo", src: "/api/files/old.png" },
  { kind: "procedural", seed: 0, provenance: "live" },
  { kind: "procedural", seed: 0, provenance: "simulated", vibe: "photo" },
]) {
  test(`unavailable ${art.vibe ?? art.provenance} art (kind ${art.kind}) preserves intact images and is marked when alone`, async () => {
    const stub = makeStub(50);
    stub.versions.length = 51;
    stub.versions[50].art = art;
    const before = structuredClone(stub);
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.deepEqual(read.versions.map((v) => v.id), stub.versions.slice(0, 50).map((v) => v.id));
    assert.deepEqual(written.versions.map((v) => v.art.src), stub.versions.slice(0, 50).map((v) => v.art.src));
    assert.match(await renderShare(read), /src="https:\/\/example.com\/0.png"/);
    assert.deepEqual(read, written);
    assert.deepEqual(stub, before);

    stub.versions = [stub.versions[50]];
    const only = (await publicStub(stub));
    const reread = (await publicStub(only));
    assert.equal(currentVersion(reread).art.unavailable, true);
    assert.match(await renderShare(reread), /Art unavailable/);
    assert.deepEqual(reread, only);
  });
}

test("a malformed-only or genuinely empty history renders after two projections", async () => {
  for (const versions of [[{ id: "v", edition: "classic", art: [] }], []]) {
    const stub = makeStub();
    stub.versions = versions;
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.deepEqual(read.versions, []);
    assert.deepEqual(read, written);
    assert.match(await renderShare(read), /Art unavailable/);
  }
});

function uploadedArtwork() {
  const name = `${"cd".repeat(32)}.png`;
  const path = `/api/files/${name}`;
  return { id: "asset-1", version: 1, assetHash: "hash", name: "upload", mime: "image/png", width: 100, height: 100, bytes: 100, hasTransparency: false, src: path, origin: "user_provided", usagePermission: { granted: true, ownerDeclaredRights: true, scope: "personal_stub", recordedAt: "2026-01-01", generativeRefAllowed: false }, lowPrintRes: false, status: "active", createdAt: "2026-01-01" };
}

for (const [label, art, usableSeed] of [
  ["unsupported artwork", { kind: "retired" }, true],
  ["procedural artwork", { kind: "procedural" }, true],
  ["explicitly unavailable image", { unavailable: true }, false],
  ["legacy live artwork", { kind: "procedural", provenance: "live" }, false],
  ["legacy photo artwork", { kind: "procedural", vibe: "photo" }, false],
]) {
  test(`${label} beyond the cap does not publish its stale image file`, async (t) => {
    const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
    const db = openDatabase(":memory:");
    t.after(() => db.close());
    const storage = new SqliteStorage(db);
    const stub = makeStub(50);
    const { src } = uploadedArtwork();
    const name = src.split("/").at(-1);
    const selected = stub.versions[50];
    Object.assign(selected.art, art, { src });

    const written = (await publicStub(stub));
    const token = await storage.upsertShare("owner", written, "share-token", 1);
    const read = (await publicStub(await storage.getShare(token)));
    assert.equal(await storage.canReadFile(name, null), false);
    for (const projected of [written, read]) {
      assert.equal(currentVersion(projected).id, usableSeed ? selected.id : stub.versions[0].id);
      assert.ok(projected.versions.every((version) => version.art.src !== src));
    }
    assert.deepEqual(read, written);

    await storage.upsertShare("owner", stub, token, 2);
    assert.equal(await storage.canReadFile(name, null), false);
    if (!usableSeed) {
      const releasedStub = { ...stub, versions: [selected] };
      await storage.upsertShare("owner", releasedStub, token, 3);
      assert.equal(await storage.canReadFile(name, null), false);
      const only = (await publicStub(releasedStub));
      assert.equal(currentVersion(only).art.unavailable, true);
      assert.equal(currentVersion(only).art.src, undefined);
      assert.deepEqual((await publicStub(only)), only);
      assert.match(await renderShare(only), /Art unavailable/);
    }
  });
}

for (const status of ["removed", "active"]) {
  test(`shares the selected 51st version with the 21st upload's crop after 20 ${status} uploads`, async (t) => {
    const { applyOwnAsset } = await import("../src/customer/studio/assets/assets.ts");
    const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
    const { readStub } = await import("../src/server/validate.ts");
    const db = openDatabase(":memory:");
    t.after(() => db.close());
    const storage = new SqliteStorage(db);
    const base = makeStub();
    const portrait = { ...uploadedArtwork(), width: 100, height: 300 };
    base.versions.length = 50;
    base.ownAssets = Array.from({ length: 20 }, (_, index) => ({
      ...portrait,
      id: `earlier-${index}`,
      src: status === "removed" && index === 0 ? portrait.src : `/api/files/${String(index).padStart(64, "0")}.png`,
      status,
    }));
    const crop = { mode: "contain", x: 32, y: 73, zoom: 125 };
    const stub = applyOwnAsset(base, portrait, "artwork", { crop });
    const written = (await publicStub(readStub(stub, 1)));
    const token = await storage.upsertShare("owner", written, "share-token", 1);
    const read = (await publicStub(await storage.getShare(token)));
    assert.deepEqual(read, written);
    for (const projected of [written, read]) {
      assert.equal(projected.versions.length, 50);
      assert.equal(currentVersion(projected).id, stub.currentVersionId);
      assert.deepEqual(projected.personal.assetOverlay?.crop, crop);
      assert.deepEqual(projected.ownAssets?.map((asset) => asset.id), [
        ...(status === "active" ? base.ownAssets.slice(0, 19).map((asset) => asset.id) : []),
        portrait.id,
      ]);
    }
    const html = await renderShare(read);
    assert.ok(html.includes(`src="${portrait.src}" style="object-fit:contain;object-position:32% 73%;transform:scale(1.25)"`));
  });
}

test("a placement beyond the cap cannot publish an inactive or mismatched upload", async () => {
  const stub = makeStub();
  const asset = uploadedArtwork();
  const earlier = Array.from({ length: 20 }, (_, index) => ({
    ...asset, id: `old-${index}`, src: "/brand/wordmark.svg", status: "removed",
  }));
  stub.personal.assetOverlay = {
    assetId: asset.id, assetVersion: asset.version, assetHash: asset.assetHash, role: "artwork",
    xPct: 50, yPct: 50, scalePct: 100, crop: { mode: "contain", x: 50, y: 50, zoom: 100 },
  };
  Object.assign(stub.versions[0].art, { src: asset.src, assetId: asset.id, assetVersion: asset.version });
  for (const patch of [
    { status: "removed" }, { status: "revoked" }, { version: 2 }, { assetHash: "other" }, { src: "/brand/wordmark.svg" },
  ]) {
    stub.ownAssets = [...earlier, { ...asset, ...patch }];
    const written = (await publicStub(stub));
    assert.equal(written.personal.assetOverlay, undefined);
    assert.equal(written.ownAssets, undefined);
    assert.deepEqual((await publicStub(written)), written);
  }
});

for (const role of ["background", "overlay"]) {
  test(`shares a placed ${role} whose upload falls beyond the asset cap`, async () => {
    const { applyOwnAsset } = await import("../src/customer/studio/assets/assets.ts");
    const base = makeStub();
    const asset = uploadedArtwork();
    base.ownAssets = Array.from({ length: 20 }, (_, index) => ({
      ...asset, id: `old-${index}`, status: "removed",
    }));
    const stub = applyOwnAsset(base, asset, role);
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.deepEqual(read, written);
    assert.deepEqual(read.ownAssets?.map(({ id }) => id), [asset.id]);
    assert.deepEqual(read.personal.assetOverlay, stub.personal.assetOverlay);
    assert.ok((await renderShare(read)).includes(`data-own-asset="${asset.id}" data-own-role="${role}"`));
  });
}

for (const action of ["removeOwnAsset", "revokeOwnAsset"]) {
  test(`${action} allows a new upload of the same file only for a matching active link`, async () => {
    const assets = await import("../src/customer/studio/assets/assets.ts");
    const first = uploadedArtwork();
    const second = { ...first, id: "asset-2" };
    const base = makeStub();
    base.versions.length = 1;
    const inactive = assets[action](assets.applyOwnAsset(base, first, "artwork"), first.id);
    const stub = assets.applyOwnAsset(inactive, second, "artwork");
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.deepEqual(read, written);
    assert.deepEqual(read.versions.map(v => v.id), [base.currentVersionId, stub.currentVersionId]);
    assert.equal(currentVersion(read).art.assetId, second.id);
    assert.ok((await renderShare(read)).includes(`src="${second.src}"`));

    const art = currentVersion(stub).art;
    art.src += "?preview#art";
    assert.equal(currentVersion((await publicStub(stub))).art.assetId, second.id);
    for (const patch of [{ assetId: undefined }, { assetId: "unknown" }, { assetVersion: 2 }, { assetVersion: undefined }]) {
      const invalid = structuredClone(stub);
      Object.assign(currentVersion(invalid).art, patch);
      assert.equal((await publicStub(invalid)).versions.length, 1);
    }
    stub.ownAssets[1].src = `/api/files/${"ab".repeat(32)}.png`;
    assert.equal((await publicStub(stub)).versions.length, 1);
    stub.ownAssets.push(first);
    assert.equal((await publicStub(stub)).versions.length, 1);
  });

  test(`${action} excludes linked artwork from public projections and anonymous file access`, async (t) => {
    const { applyOwnAsset, removeOwnAsset, revokeOwnAsset } = await import("../src/customer/studio/assets/assets.ts");
    const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
    const db = openDatabase(":memory:");
    t.after(() => db.close());
    const storage = new SqliteStorage(db);
    const asset = uploadedArtwork();
    const name = asset.src.split("/").at(-1);
    const base = makeStub();
    base.versions.length = 50;
    const applied = applyOwnAsset(base, asset, "artwork");
    const stub = (action === "removeOwnAsset" ? removeOwnAsset : revokeOwnAsset)(applied, asset.id);
    const before = structuredClone(stub);
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.deepEqual(read, written);
    assert.equal(currentVersion(read).id, "version-0");
    assert.equal(read.versions.length, 50);
    assert.doesNotMatch(JSON.stringify(read), new RegExp(name));
    assert.deepEqual(stub, before);
    await storage.upsertShare("owner", written, "share-token", 1);
    assert.equal(await storage.canReadFile(name, null), false);
    // Old rows are projected again by the anonymous access check.
    await storage.upsertShare("owner", stub, "share-token", 2);
    assert.equal(await storage.canReadFile(name, null), false);
    // No legacy fallback may restore an inactive asset, including an older asset version.
    stub.versions = [{ ...stub.versions[50], id: "", art: { ...stub.versions[50].art, assetVersion: 0 } }];
    assert.deepEqual((await publicStub(stub)).versions, []);
    // A legacy version without an asset ID still links to the inactive file.
    delete stub.versions[0].art.assetId;
    stub.versions[0].art.src += "#preview";
    assert.deepEqual((await publicStub(stub)).versions, []);
  });
}

for (const suffix of ["#folder\\preview", "?folder\\preview#image"]) {
  test(`HTTPS artwork with backslash in ${suffix} stays selected`, async () => {
    const stub = makeStub(50);
    stub.versions[50].art.src = `https://example.com/poster.png${suffix}`;
    stub.versions[50].art.provenance = "live";
    const written = (await publicStub(stub));
    const read = (await publicStub(written));
    assert.equal(currentVersion(written).art.src, stub.versions[50].art.src);
    assert.equal(currentVersion(read).art.src, stub.versions[50].art.src);
    assert.deepEqual(read, written);
  });
}

test("multi-image public projections and anonymous file requests never read image bytes", async (t) => {
  const fs = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const storage = new SqliteStorage(db);
  const stub = makeStub(49);
  stub.versions.length = 50;
  const names = stub.versions.map((v, i) => {
    const name = `${i.toString(16).padStart(64, "0")}.png`;
    writeFileSync(join(filesDir, name), "image bytes");
    v.art.src = `/api/files/${name}`;
    v.art.provenance = "live";
    return name;
  });
  await storage.upsertShare("owner", stub, "many-images", 1);
  const spy = t.mock.method(fs.default, "readFileSync");
  syncBuiltinESMExports();
  try {
    const projected = await publicStub(stub);
    assert.equal(projected.versions.length, 50);
    assert.equal(currentVersion(projected).art.src, stub.versions[49].art.src);
    for (const name of names) assert.equal(await storage.canReadFile(name, null), true);
    assert.equal(spy.mock.calls.filter(({ arguments: args }) => typeof args[0] === "string" && args[0].startsWith(filesDir + sep)).length, 0);
    rmSync(join(filesDir, names[49]));
    assert.equal(currentVersion(await publicStub(stub)).id, "version-0");
    assert.equal(await storage.canReadFile(names[49], null), false);
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
});
