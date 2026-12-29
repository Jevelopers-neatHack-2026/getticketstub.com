import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const compile = (path, imports) => {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: (name) => { if (!(name in imports)) throw Error(name); return imports[name]; }, Number, Array, Object, String, Set, Error });
  return exports;
};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const path = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(path)) return { url: pathToFileURL(path).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return next(url, context);
  },
});
const { currentVersion, EDITIONS } = await import('../src/customer/studio/types.ts');
const { readableGenerationHistory } = await import('../src/customer/studio/generation/readable-history.ts');
const { decodeStub, readableWall } = await import('../src/customer/studio/store.ts');
const { validateTypographySettings } = await import('../src/customer/studio/stub/fonts.ts');
const sizes = await import('../src/customer/studio/stub/sizes.ts');
const { setFieldFontSize, setStubSize } = await import('../src/customer/studio/editor/ops.ts');
const { publicWallStub } = await import('../src/server/project.ts');
const share = await import('../src/customer/pages/share.ts');
const result = () => compile('../src/app/u/[token]/wall-result.ts', { '@/customer/studio/types': { currentVersion, EDITIONS }, '@/customer/studio/stub/sizes': sizes, '@/customer/studio/store': { readableWall }, '@/customer/studio/stub/fonts': { validateTypographySettings } });
const stub = () => ({ id: 's', event: { title: 'Concert', facts: [], city: 'Paris' }, personal: { hiddenFields: [], friends: [] }, versions: [{ id: 'v', edition: 'classic', createdAt: '', art: { seed: 1, kind: 'procedural', provenance: 'simulated' } }], currentVersionId: 'v', finish: 'matte' });

test('unavailable selection falls back to supported artwork on a mixed wall', async () => {
  const row = { ...stub(), id: 'fallback' };
  row.versions = [
    { ...stub().versions[0], id: 'retired', edition: 'retired' },
    { ...stub().versions[0], id: 'selected', art: { kind: 'image', provenance: 'live', unavailable: true } },
    { ...stub().versions[0], id: 'healthy', art: { kind: 'procedural', seed: 42 } },
  ];
  row.currentVersionId = 'selected';
  const projected = (await publicWallStub(row));
  const wall = result().wallResult({ stubs: [projected, (await publicWallStub(stub()))] });
  assert.equal(wall.status, 'success');
  assert.equal(currentVersion(projected).id, 'healthy');
  assert.deepEqual((await publicWallStub(projected)), projected);
  row.versions.pop();
  const placeholder = (await publicWallStub(row));
  assert.equal(result().wallResult({ stubs: [placeholder, (await publicWallStub(stub()))] }).status, 'success');
  assert.equal(currentVersion(placeholder).art.unavailable, true);
  assert.ok(EDITIONS.includes(currentVersion(placeholder).edition));
});

test('numeric and string IDs survive eligibility and have distinct public IDs', async () => {
  const row = stub();
  row.versions = [
    { ...stub().versions[0], id: 42, edition: 'retired', art: { kind: 'procedural', seed: 2 } },
    { ...stub().versions[0], id: '42', art: { kind: 'procedural', seed: 3 } },
    { ...stub().versions[0], id: 'selected' },
  ];
  row.currentVersionId = 'selected';
  let projected = (await publicWallStub(row));
  assert.deepEqual(projected.versions.map(v => v.art.seed), [3, 1]);
  row.versions[0].edition = 'classic';
  projected = (await publicWallStub(row));
  assert.deepEqual(projected.versions.map(v => v.art.seed), [2, 3, 1]);
  assert.equal(new Set(projected.versions.map(v => v.id)).size, 3);
  assert.deepEqual((await publicWallStub(projected)), projected);
});

test('legacy duplicate IDs preserve first artwork and references on mixed public walls', async () => {
  const row = { ...stub(), id: 'legacy', torn: true };
  row.versions = [
    { ...row.versions[0], id: 'parent' },
    { ...row.versions[0], parentId: 'parent', art: { ...row.versions[0].art, seed: 42 } },
    { ...row.versions[0], parentId: 'parent', art: { ...row.versions[0].art, seed: 99 } },
    { ...row.versions[0], id: 'child', parentId: 'v' },
  ];
  const original = structuredClone(row);
  assert.ok(readableGenerationHistory(row));
  const token = [row, stub()].map(s => share.memoryPath(s).slice(3)).join('.');
  for (const rows of [[(await publicWallStub(row)), (await publicWallStub(stub()))], share.decodeWall(token)]) {
    const wall = result().wallResult({ stubs: rows });
    assert.equal(wall.status, 'success');
    assert.deepEqual(wall.stubs.map(s => s.id), ['legacy', 's']);
    const memory = decodeStub(share.memoryPath(wall.stubs[0]).slice(3));
    assert.ok(readableWall([memory]));
    assert.deepEqual(memory.versions.map(v => v.id), ['parent', 'v', 'child']);
    assert.equal(currentVersion(memory).art.seed, 42);
    assert.equal(currentVersion(memory).parentId, 'parent');
    assert.equal(memory.versions[2].parentId, memory.currentVersionId);
  }
  assert.deepEqual(row, original);
});

test('duplicate IDs do not consume the public history limit or replace an unsupported first selection', async () => {
  const row = stub();
  row.versions = [...Array.from({ length: 50 }, () => ({ ...row.versions[0] })), { ...row.versions[0], id: 'child', parentId: 'v' }];
  const projected = (await publicWallStub(row));
  assert.deepEqual(projected.versions.map(v => v.id), ['v', 'child']);
  assert.equal(projected.versions[1].parentId, 'v');
  row.versions[0] = { ...row.versions[0], edition: 'legacy' };
  assert.equal(result().wallResult({ stubs: [(await publicWallStub(row)), (await publicWallStub(stub()))] }).status, 'error');
  const token = [row, stub()].map(s => share.memoryPath(s).slice(3)).join('.');
  assert.equal(result().wallResult({ stubs: share.decodeWall(token) }).status, 'error');
});

test('legacy facts cannot make a mixed public wall unreadable or print unsupported claims', async () => {
  const { includedExtraFacts } = await import('../src/customer/studio/facts/inclusion.ts');
  const row = { ...stub(), id: 'legacy', torn: true };
  row.event.facts = [
    { id: 'opener', label: 'Opening act', value: 'Band' },
    { id: 'unknown', label: 'Unknown', value: 'Claim', provenance: 'unrecognized', confidence: 4, kept: true },
    { id: 'known', label: 'Known', value: 'Supported', provenance: 'live', confidence: 0.8, kept: true },
  ];
  const pair = [row, stub()];
  for (const token of ['shared', share.encodeWall(pair)]) {
    const h = harness(share);
    h.render(token);
    if (token === 'shared') {
      h.requests[0].resolve({ stubs: await Promise.all(pair.map(async s => (await publicWallStub(s)))) });
      await tick();
      h.render();
    }
    const shown = h.nodes().filter(n => n.type === 'stub').map(n => n.props.stub);
    const memories = h.nodes().filter(n => n.props.href?.startsWith('/s/')).map(n => decodeStub(n.props.href.slice(3)));
    for (const rows of [shown, memories]) {
      assert.deepEqual(rows.map(s => s.id), ['legacy', 's']);
      assert.ok(readableWall(rows));
      const facts = rows[0].event.facts;
      assert.deepEqual(facts.map(f => f.source), ['', '', '']);
      assert.deepEqual(facts.map(f => f.provenance), ['pending', 'pending', 'live']);
      assert.equal(facts[1].confidence, 0);
      assert.deepEqual(includedExtraFacts(rows[0]).map(f => f.id), ['known']);
    }
  }
  assert.equal(row.event.facts[0].provenance, undefined);
});

test('projected researched stubs keep wide title bounds without exposing extra size fields', async () => {
  const row = stub();
  row.versions[0].edition = 'researched';
  row.personal.stubSize = { ...sizes.presetSizeSpec('classic_5_5x2'), extra: 'omit' };
  row.personal.typography = { catalogVersion: '2026-10-12.1', fields: { title: { sizePt: 30 } }, lockedFields: [] };
  const projected = (await publicWallStub(row));
  assert.equal(projected.personal.typography.fields.title.sizePt, 30);
  assert.equal(result().wallResult({ stubs: [projected] }).status, 'success');
  assert.deepEqual(projected.personal.stubSize, sizes.presetSizeSpec('classic_5_5x2'));
});

test('public projection rebuilds custom sizes and omits invalid dimensions', async () => {
  const row = stub();
  const { spec } = sizes.validateCustomSize({ width: 6, height: 3, unit: 'in', orientation: 'landscape' });
  row.personal.stubSize = { ...spec, templateId: 'untrusted' };
  assert.deepEqual((await publicWallStub(row)).personal.stubSize, spec);
  row.personal.stubSize.widthIn = -1;
  assert.equal((await publicWallStub(row)).personal.stubSize, undefined);
});

test('public projection bounds the selected ID like the version ID', async () => {
  const row = stub();
  for (const id of ['x'.repeat(129), ' '.repeat(128) + 'v']) {
    row.currentVersionId = row.versions[0].id = id;
    const projected = (await publicWallStub(row));
    assert.ok(projected.currentVersionId.length <= 128);
    assert.equal(projected.currentVersionId, projected.versions[0].id);
    assert.equal(result().wallResult({ stubs: [projected] }).status, 'success');
  }
});

test('colliding public version IDs keep the selection and parent on a mixed wall', async () => {
  const row = stub();
  row.id = 'other';
  const prefix = 'x'.repeat(128);
  const first = prefix + 'a';
  const second = prefix + 'b';
  row.versions = [
    { ...stub().versions[0], id: first },
    { ...stub().versions[0], id: second, parentId: first },
    { ...stub().versions[0], id: prefix, parentId: second },
  ];
  row.currentVersionId = second;
  const projected = (await publicWallStub(row));
  assert.equal(result().wallResult({ stubs: [stub(), projected] }).status, 'success');
  assert.ok(projected.versions.every(v => v.id.length <= 128));
  const [a, b, c] = projected.versions;
  assert.equal(projected.currentVersionId, b.id);
  assert.equal(b.parentId, a.id);
  assert.equal(c.parentId, b.id);
});

test('public projection preserves selected artwork and parent links for distinct whitespace IDs', async () => {
  const row = { ...stub(), torn: true, currentVersionId: ' ' };
  const first = row.versions[0];
  row.versions.push(
    { ...first, id: ' ', parentId: first.id, art: { ...first.art, seed: 42 } },
    { ...first, id: '\t', parentId: ' ' },
    { ...first, id: 'version', parentId: '\t' },
  );
  assert.ok(readableGenerationHistory(row));
  const projected = (await publicWallStub(row));
  assert.equal(currentVersion(projected).art.seed, 42);
  assert.equal(projected.versions.length, 4);
  assert.ok(readableWall([projected]));
  for (const [index, version] of projected.versions.entries()) {
    assert.ok(version.id.trim() && version.id.length <= 128);
    if (index) assert.equal(version.parentId, projected.versions[index - 1].id);
  }
  assert.equal(projected.currentVersionId, projected.versions[1].id);
  assert.equal(row.versions[1].id, ' ');
});

for (const kind of ['server', 'encoded']) test(`a lone space ID keeps both stubs readable on a mixed ${kind} wall`, async () => {
  const row = { ...stub(), torn: true, id: 'legacy', currentVersionId: ' ' };
  row.versions[0].id = ' ';
  row.versions[0].parentId = '  ';
  const stubs = kind === 'server' ? [(await publicWallStub(row)), stub()] : share.decodeWall(share.encodeWall([row, stub()]));
  const wall = result().wallResult({ stubs });
  assert.equal(wall.status, 'success');
  assert.deepEqual(wall.stubs.map(s => s.id), ['legacy', 's']);
  const memory = decodeStub(share.memoryPath(wall.stubs[0]).slice(3));
  assert.ok(readableWall([memory]));
  const selected = currentVersion(memory);
  assert.ok(selected.parentId.trim());
  assert.notEqual(selected.parentId, selected.id);
});

test('public history keeps the selected version beyond the 50-version limit', async () => {
  const row = stub();
  row.versions = Array.from({ length: 51 }, (_, i) => ({ ...stub().versions[0], id: String(i + 1) }));
  row.currentVersionId = '51';
  const projected = (await publicWallStub(row));
  assert.equal(projected.versions.length, 50);
  assert.equal(result().wallResult({ stubs: [stub(), projected] }).status, 'success');
  assert.equal(projected.currentVersionId, '51');
  assert.equal(projected.versions.at(-1).id, '51');
});

for (const [status, edition] of [['revoked', 'classic'], ['removed', 'legacy']]) {
  test(`a mixed public wall keeps both tiles when a ${status} upload was the only artwork`, async () => {
    const row = { ...stub(), torn: true, id: 'unavailable' };
    const src = `/api/files/${'a'.repeat(64)}.png`;
    const asset = { id: 'inactive-art', src, version: 1, status };
    row.ownAssets = [asset];
    row.personal.assetOverlay = { assetId: asset.id, role: 'artwork' };
    row.versions[0].edition = edition;
    Object.assign(row.versions[0].art, { kind: 'image', src: `${src}#preview` });
    if (status === 'revoked') Object.assign(row.versions[0].art, { assetId: asset.id, assetVersion: 1 });
    row.versions[0].parentId = src;
    if (status === 'removed') row.currentVersionId = row.versions[0].id = src;
    const original = structuredClone(row);
    const healthy = (await publicWallStub({ ...stub(), torn: true }));

    const projected = (await publicWallStub(row));
    const wall = result().wallResult({ stubs: [projected, healthy] });
    assert.equal(wall.status, 'success');
    assert.deepEqual(wall.stubs.map(s => s.id), ['unavailable', 's']);
    assert.deepEqual(structuredClone(wall.stubs[1]), healthy);
    const missing = wall.stubs[0];
    assert.deepEqual(missing.versions.map(v => v.id), [missing.currentVersionId]);
    const selected = currentVersion(missing);
    assert.equal(selected.edition, edition === 'classic' ? 'classic' : 'researched');
    assert.equal(selected.art.kind, 'procedural');
    assert.equal(selected.art.unavailable, true);
    assert.equal(selected.art.src, undefined);
    assert.equal(selected.art.assetId, undefined);
    assert.equal(selected.art.assetVersion, undefined);
    assert.equal(missing.personal.assetOverlay, undefined);
    assert.equal(missing.ownAssets, undefined);
    assert.equal(JSON.stringify(missing).includes(src), false);
    assert.deepEqual((await publicWallStub(projected)), projected);
    assert.deepEqual(row, original);
  });
}

test('reply validation keeps valid public rows and rejects unusable arrays and rows', () => {
  const { wallResult } = result();
  assert.equal(wallResult({ stubs: [] }).status, 'success');
  assert.equal(wallResult({ stubs: [stub()] }).status, 'success');
  for (const reply of [null, [], {}, { stubs: {} }, { stubs: [null] }, { stubs: [stub(), {}] }, { stubs: [{ ...stub(), id: null }] }, { stubs: [{ ...stub(), versions: [{ ...stub().versions[0], edition: 'unknown' }] }] }, { stubs: [{ ...stub(), event: { title: 'x', facts: [null] } }] }]) {
    assert.equal(wallResult(reply).status, 'error');
  }
});

// Exercise the component's effects and rendered controls with a deterministic hook scheduler.
function harness(shareFunctions = { decodeWall: t => t.includes('.') ? [stub()] : [], formatDate: x => x, memoryPath: s => `/s/${s.id}` }) {
  let slots = [], cursor = 0, pending = [], tree, token, requests = [], events = [];
  const depsChanged = (a,b) => !a || a.length !== b.length || a.some((x,i) => x !== b[i]);
  const React = {
    useState(init) { const i=cursor++; if (!(i in slots)) slots[i]=typeof init === 'function' ? init() : init; return [slots[i], v => { slots[i]=typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(init) { const i=cursor++; return slots[i] ??= { current:init }; },
    useMemo(fn,deps) { const i=cursor++; if (!slots[i] || depsChanged(slots[i].deps,deps)) slots[i]={deps,value:fn()}; return slots[i].value; },
    useEffect(fn,deps) { const i=cursor++; if (!slots[i] || depsChanged(slots[i].deps,deps)) pending.push(() => { slots[i]?.cleanup?.(); slots[i]={deps,cleanup:fn()}; }); },
  };
  const node = (type, props) => ({ type, props: props ?? {} });
  const component = compile('../src/app/u/[token]/PublicWall.tsx', {
    react: React, 'react/jsx-runtime': { jsx: node, jsxs: node }, 'next/link': { default:'a' },
    '@/customer/account/api': { api: { publicWall: t => new Promise((resolve,reject) => requests.push({t,resolve,reject})) } },
    '@/customer/desk/Desk': { PaperButton: 'button' }, '@/customer/studio/stub/StubView': { StubView:'stub' },
    '@/customer/pages/share': shareFunctions,
    '@/customer/pages/useMounted': { useMounted: () => true }, '@/customer/pages/ui': { StampLink:'a' },
    '@/app/wall/chrome': { DeskPage:'main', Pin:'pin', chrome:{} }, '@/app/wall/Canvas': { Canvas:'canvas' },
    '@/app/wall/placement': { dealMissing: stubs => ({ stubs }) }, '@/customer/flows/events': { flow: (name, data) => events.push({name,data}) },
    './public.module.css': { default:{} }, './wall-result': result(),
  }).default;
  function render(t=token) { token=t; cursor=0; pending=[]; tree=component({ token }); const effects=pending; pending=[]; effects.forEach(f=>f()); return tree; }
  function nodes() { const walk = n => !n || typeof n !== 'object' ? [] : [n, ...[n.props?.children].flat(Infinity).flatMap(walk)]; return walk(tree); }
  function text() { const walk = n => typeof n === 'string' ? n : n && typeof n === 'object' ? [n.props?.children].flat(Infinity).map(walk).join(' ') : ''; return walk(tree); }
  return { render, nodes, text, requests, events };
}
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };

test('resized typography is normalized on encoded and server public walls without changing saved stubs', async () => {
  let row = setStubSize(stub(), sizes.presetSizeSpec('classic_5_5x2'));
  row = setFieldFontSize(row, 'title', 30);
  row = setStubSize(row, sizes.presetSizeSpec('stamp_2x3'));
  row.personal.typography.defaults = { subtitle: { sizePt: 18 }, facts: { sizePt: 1 } };
  const other = { ...stub(), id: 'other' };
  const token = share.encodeWall([row, other]);
  const h = harness(share);
  h.render(token);
  const displayed = h.nodes().filter(n => n.type === 'stub').map(n => n.props.stub);
  assert.deepEqual(displayed.map(s => s.id), ['s', 'other']);
  assert.equal(displayed[0].personal.typography.fields.title.sizePt, 24);
  assert.equal(displayed[0].personal.typography.defaults.subtitle.sizePt, 14);
  assert.equal(displayed[0].personal.typography.defaults.facts.sizePt, 5);
  const memories = h.nodes().filter(n => n.props.href?.startsWith('/s/')).map(n => decodeStub(n.props.href.slice(3)));
  assert.deepEqual(memories.map(s => s.id), ['s', 'other']);
  assert.equal(memories[0].personal.typography.fields.title.sizePt, 24);
  assert.equal(row.personal.typography.fields.title.sizePt, 30);
  const projected = (await publicWallStub(row));
  assert.equal(projected.personal.typography.fields.title.sizePt, 24);
  const server = harness(share);
  server.render('shared');
  server.requests[0].resolve({ stubs: [row, other] });
  await tick(); server.render();
  assert.equal(server.nodes().filter(n => n.type === 'stub')[0].props.stub.personal.typography.fields.title.sizePt, 24);
  for (const bad of [1.5, '30', null]) {
    const malformed = structuredClone(row);
    malformed.personal.typography.fields.title.sizePt = bad;
    assert.equal(result().wallResult({ stubs: [other, malformed] }).status, 'error');
  }
});

test('loading, success, empty, retry and stale token results remain distinct', async () => {
  const h=harness(); h.render('first1');
  assert.match(h.text(), /loading/i); assert.ok(h.nodes().some(n => n.props.role === 'status'));
  h.requests[0].resolve({ stubs:[stub()] }); await tick(); h.render();
  assert.match(h.text(), /A TicketStub wall/); assert.ok(h.nodes().some(n => n.props.href === '/s/s'));
  h.render('second'); assert.match(h.text(), /loading/i);
  h.requests[1].resolve({ stubs:[] }); await tick(); h.render(); assert.match(h.text(), /empty|no .*stubs/i);
  h.render('third3'); h.requests[2].resolve({ stubs:[null] }); await tick(); h.render();
  assert.match(h.text(), /couldn.t|unable/i); const retry=h.nodes().find(n => n.type === 'button'); assert.ok(retry); retry.props.onClick(); h.render(); assert.match(h.text(), /loading/i);
  h.requests[3].resolve({stubs:[stub()]}); await tick(); h.render(); assert.match(h.text(), /A TicketStub wall/);
  h.render('old123'); h.render('encoded.link'); h.requests.at(-1).resolve({stubs:[{...stub(), event:{title:'stale title', facts:[]}}]}); await tick(); h.render();
  assert.match(h.text(), /A TicketStub wall/); assert.equal(h.events.at(-1).data.result, 'valid'); assert.equal(h.events.at(-1).data.link_kind, 'encoded'); assert.doesNotMatch(h.text(), /stale title/);
  h.render('old123'); assert.match(h.text(), /loading/i);
});

test('404 is missing, transport failure is retryable, and diagnostics never escape', async () => {
  const h=harness(); h.render('missing'); h.requests[0].reject({status:404, code:'secret'}); await tick(); h.render();
  assert.match(h.text(), /link/i); assert.equal(h.nodes().filter(n=>n.type === 'button').length,0); assert.equal(h.events.at(-1).data.result,'not_found');
  h.render('offline'); h.requests[1].reject({code:'secret', message:'private server details'}); await tick(); h.render();
  assert.ok(h.nodes().some(n=>n.type === 'button')); assert.doesNotMatch(h.text(), /secret|private/); assert.equal(h.events.at(-1).data.result,'error');
});


function legacyStub() {
  const row = stub();
  row.id = 'art-1';
  row.currentVersionId = 'art-1-v1';
  row.versions.unshift({ ...row.versions[0], id: 'art-1-v', art: { ...row.versions[0].art, seed: 42 } });
  return row;
}

test('a stale synced selection keeps both wall entries and links to the first design', async () => {
  const row = legacyStub();
  const h = harness(share);
  h.render('shared');
  h.requests[0].resolve({ stubs: [(await publicWallStub(row)), (await publicWallStub(stub()))] });
  await tick();
  h.render();
  const displayed = h.nodes().filter(n => n.type === 'stub').map(n => n.props.stub);
  assert.deepEqual(displayed.map(s => s.id), ['art-1', 's']);
  assert.equal(displayed[0].currentVersionId, 'art-1-v');
  const memories = h.nodes().filter(n => n.props.href?.startsWith('/s/')).map(n => decodeStub(n.props.href.slice(3)));
  const memory = memories.find(s => s.id === row.id);
  assert.equal(memory.currentVersionId, displayed[0].currentVersionId);
  assert.equal(memory.versions.find(v => v.id === memory.currentVersionId).art.seed, 42);
  assert.equal(row.currentVersionId, 'art-1-v1');
});

test('encoded walls carry the first design when the selection is stale', () => {
  const decoded = share.decodeWall(share.encodeWall([legacyStub(), stub()]));
  assert.equal(result().wallResult({ stubs: decoded }).status, 'success');
  assert.equal(decoded[0].currentVersionId, 'art-1-v');
  assert.deepEqual(decoded[0].versions.map(v => v.art.seed), [42]);
});

test('a real single-stub encoded wall opens its memory and records an encoded landing', () => {
  const original = stub();
  const token = share.encodeWall([original]);
  assert.ok(!token.includes('.') && token.length > 64);
  const decoded = share.decodeWall(token);
  assert.equal(decoded.length, 1);
  const h = harness(share);
  h.render(token);
  assert.equal(h.requests.length, 0);
  assert.match(h.text(), /A TicketStub wall/);
  assert.ok(h.nodes().some(n => n.props.href === share.memoryPath(decoded[0])));
  assert.equal(h.events.at(-1).data.result, 'valid');
  assert.equal(h.events.at(-1).data.link_kind, 'encoded');
});

test('only supported server tokens request a wall', () => {
  const h = harness(share);
  for (const token of ['short', 'bad!token', 'x'.repeat(65), 'Ab_9-z', 'x'.repeat(64)]) h.render(token);
  assert.deepEqual(h.requests.map(r => r.t), ['Ab_9-z', 'x'.repeat(64)]);
});

for (const kind of ['single', 'mixed']) test(`truncated ${kind} encoded wall is invalid in full`, () => {
  const token = share.encodeWall(kind === 'single' ? [stub()] : [stub(), { ...stub(), id: 'other' }]);
  const h = harness(share);
  h.render(token.slice(0, -12));
  assert.equal(h.requests.length, 0);
  assert.match(h.text(), /ask for the link again/i);
  assert.equal(h.nodes().some(n => n.type === 'stub' || n.type === 'button'), false);
  assert.equal(h.events.at(-1).data.result, 'invalid');
  assert.equal(h.events.at(-1).data.link_kind, 'encoded');
  h.render(token);
  assert.equal(h.nodes().filter(n => n.type === 'stub').length, kind === 'single' ? 1 : 2);
});

for (const kind of ['scores', 'assets']) test(`malformed ${kind} are rejected and allow retry`, async () => {
  const validScore = { home: 'A', away: 'B', homeScore: 2, awayScore: 1, moments: [] };
  const validOverlay = { assetId: 'asset', role: 'overlay', xPct: 50, yPct: 50, scalePct: 100, crop: { mode: 'cover', x: 50, y: 50, zoom: 100 } };
  const asset = { id: 'asset', status: 'active', src: 'https://example.com/image.png', name: 'image' };
  const scored = score => ({ ...stub(), event: { ...stub().event, type: 'game', score } });
  const withOverlay = overlay => ({ ...stub(), ownAssets: [asset], personal: { ...stub().personal, assetOverlay: overlay } });
  const bad = [
    scored({ ...validScore, homeScore: {} }), scored({ ...validScore, awayScore: NaN }),
    scored({ ...validScore, homeScore: Infinity }), scored({ ...validScore, awayScore: '1' }),
    withOverlay({ ...validOverlay, crop: undefined }), withOverlay({ ...validOverlay, crop: { ...validOverlay.crop, zoom: {} } }),
    { ...stub(), ownAssets: {} }, { ...stub(), ownAssets: [null] },
  ];
  const { wallResult } = result();
  assert.equal(wallResult({ stubs: [scored(validScore), withOverlay(validOverlay)] }).status, 'success');
  for (const row of kind === 'scores' ? bad.slice(0, 4) : bad.slice(4)) {
    assert.equal(wallResult({ stubs: [row] }).status, 'error');
    const h = harness(); h.render('server');
    h.requests[0].resolve({ stubs: [row] }); await tick(); h.render();
    const retry = h.nodes().find(n => n.type === 'button'); assert.ok(retry);
    retry.props.onClick(); h.render(); assert.match(h.text(), /loading/i);
    h.requests[1].resolve({ stubs: [stub()] }); await tick(); h.render();
    assert.match(h.text(), /A TicketStub wall/);
  }
});

test('malformed typography is rejected in encoded walls and server replies can be retried', async () => {
  const withTypography = typography => ({ ...stub(), personal: { ...stub().personal, typography } });
  const valid = { catalogVersion: '2026-10-12.1', fields: {}, lockedFields: ['title'] };
  const bad = [{ ...valid, lockedFields: [{ toString: null }] }, { ...valid, lockedFields: {} }, { ...valid, lockedFields: ['unknown'] }, { ...valid, fields: [] }];
  assert.equal(result().wallResult({ stubs: [withTypography(valid)] }).status, 'success');
  for (const typography of bad) {
    const row = withTypography(typography);
    const encoded = harness(share);
    encoded.render(share.encodeWall([row]));
    assert.match(encoded.text(), /couldn.t open/i);
    assert.match(encoded.text(), /ask for the link again/i);
    assert.doesNotMatch(encoded.text(), /try again/i);
    assert.equal(encoded.events.at(-1).data.result, 'invalid');
    assert.equal(encoded.events.at(-1).data.link_kind, 'encoded');
    assert.equal(encoded.nodes().some(n => n.type === 'stub' || n.type === 'button'), false);
    const h = harness(); h.render('server');
    h.requests[0].resolve({ stubs: [row] }); await tick(); h.render();
    const retry = h.nodes().find(n => n.type === 'button'); assert.ok(retry);
    retry.props.onClick(); h.render(); assert.match(h.text(), /loading/i);
    h.requests[1].resolve({ stubs: [withTypography(valid)] }); await tick(); h.render();
    assert.match(h.text(), /A TicketStub wall/);
  }
});

test('unknown event types are rejected and server replies can be retried', async () => {
  const withType = type => ({ ...stub(), event: { ...stub().event, type } });
  for (const type of ['concert', 'game', 'show', 'generic', undefined]) {
    assert.equal(result().wallResult({ stubs: [withType(type)] }).status, 'success');
  }
  for (const type of ['__proto__', 'other', null, {}]) {
    const h = harness(); h.render('server');
    h.requests[0].resolve({ stubs: [withType(type)] }); await tick(); h.render();
    const retry = h.nodes().find(n => n.type === 'button'); assert.ok(retry);
    retry.props.onClick(); h.render(); assert.match(h.text(), /loading/i);
    h.requests[1].resolve({ stubs: [withType('show')] }); await tick(); h.render();
    assert.match(h.text(), /A TicketStub wall/);
  }
});

async function checkWallRecovery(row) {
  const encoded = harness(share);
  encoded.render(share.encodeWall([row]));
  assert.match(encoded.text(), /ask for the link again/i);
  assert.equal(encoded.events.at(-1).data.result, 'invalid');

  const server = harness();
  server.render('server');
  server.requests[0].resolve({ stubs: [row] });
  await tick();
  server.render();
  assert.match(server.text(), /try again/i);
  server.nodes().find(n => n.type === 'button').props.onClick();
  server.render();
  server.requests[1].resolve({ stubs: [stub()] });
  await tick();
  server.render();
  assert.match(server.text(), /A TicketStub wall/);
}

test('malformed correction histories trigger wall recovery', async () => {
  for (const corrections of [{}, [null], [{}]]) {
    await checkWallRecovery({ ...stub(), corrections });
  }
});

test('wall placement accepts only omitted or finite coordinates and angles', async () => {
  const { wallResult } = result();
  const placed = { ...stub(), wallX: 0, wallY: -12, wallAngle: 1.5 };
  assert.equal(wallResult({ stubs: [placed] }).status, 'success');
  for (const field of ['wallAngle', 'wallX', 'wallY']) {
    await checkWallRecovery({ ...placed, [field]: { toString: null } });
    for (const value of [null, '1', Infinity, NaN]) {
      assert.equal(wallResult({ stubs: [{ ...placed, [field]: value }] }).status, 'error');
    }
  }
});

test('unreadable values used in stub styles and labels trigger wall recovery', async () => {
  const bad = { toString: null };
  const size = sizes.presetSizeSpec('classic_5_5x2');
  await checkWallRecovery({ ...stub(), finish: bad });
  for (const personal of [{ titleColor: bad }, { titleFont: bad },
    ...['widthIn', 'heightIn', 'templateId', 'perforation'].map(key => ({ stubSize: { ...size, [key]: bad } }))]) {
    await checkWallRecovery({ ...stub(), personal: { ...stub().personal, ...personal } });
  }
});

test('mixed encoded walls open both memories and keep unsupported facts off the stub', async () => {
  const { includedExtraFacts } = await import('../src/customer/studio/facts/inclusion.ts');
  const row = { ...stub(), id: 'legacy' };
  row.event.facts = [
    { id: 'opener', label: 'Opening act', value: 'Band', source: 'archive' },
    { id: 'unknown', label: 'Unknown', value: 'Claim', source: '', provenance: 'old', kept: true, confidence: -1 },
    { id: 'known', label: 'Known', value: 'Supported', source: '', provenance: 'live', kept: true, confidence: 0.9 },
  ];
  const h = harness(share);
  h.render(share.encodeWall([row, stub()]));
  const shown = h.nodes().filter(n => n.type === 'stub').map(n => n.props.stub);
  const memories = h.nodes().filter(n => n.props.href?.startsWith('/s/')).map(n => decodeStub(n.props.href.slice(3)));
  for (const rows of [shown, memories]) {
    assert.deepEqual(rows.map(s => s.id), ['legacy', 's']);
    assert.ok(readableWall(rows));
    assert.equal(rows[0].event.facts[0].source, 'archive');
    assert.deepEqual(rows[0].event.facts.map(f => [f.provenance, f.confidence]), [['pending', 0], ['pending', 0], ['live', 0.9]]);
    assert.deepEqual(includedExtraFacts(rows[0]).map(f => f.id), ['known']);
  }
});

for (const [field, value] of Object.entries({
  sourceUrl: 'https://example.com/',
  retrievedAt: '2026-01-02T03:04:05Z',
  kept: false,
  alternatives: ['Another'],
  performances: [{ dateISO: '2026-01-02' }],
})) {
  test(`mixed encoded walls accept null fact ${field} and preserve both memory links`, () => {
    const row = { ...stub(), id: 'legacy' };
    const fact = { source: 'archive', provenance: 'live', confidence: 1 };
    row.event.facts = [
      { ...fact, id: 'null', label: 'One', value: 'First', [field]: null },
      { ...fact, id: 'missing', label: 'Two', value: 'Second' },
      { ...fact, id: 'present', label: 'Three', value: 'Third', [field]: value },
    ];
    assert.equal(readableWall([row]), false);
    const h = harness(share);
    h.render(share.encodeWall([row, stub()]));
    const shown = h.nodes().filter(n => n.type === 'stub').map(n => n.props.stub);
    const memories = h.nodes().filter(n => n.props.href?.startsWith('/s/')).map(n => decodeStub(n.props.href.slice(3)));
    for (const rows of [shown, memories]) {
      assert.deepEqual(rows.map(s => s.id), ['legacy', 's']);
      assert.ok(readableWall(rows));
      assert.deepEqual(rows[0].event.facts.map(f => f[field]), [undefined, undefined, value]);
    }
    assert.equal(row.event.facts[0][field], null);
    row.event.facts[0][field] = 42;
    assert.equal(result().wallResult({ stubs: share.decodeWall(share.encodeWall([row, stub()])) }).status, 'error');
  });
}

test('public walls omit inactive unknown editions but reject an unknown selection', async () => {
  const row = { ...stub(), torn: true, id: 'mixed' };
  row.versions.unshift({ ...row.versions[0], id: 'old', edition: 'legacy' });
  assert.ok(readableGenerationHistory(row));
  const projected = (await publicWallStub(row));
  assert.deepEqual(projected.versions.map(v => v.id), ['v']);
  const { wallResult } = result();
  for (const copy of [projected, share.decodeWall(share.memoryPath(row).slice(3))[0]]) {
    const wall = wallResult({ stubs: [copy, (await publicWallStub(stub()))] });
    assert.equal(wall.status, 'success');
    assert.deepEqual(wall.stubs.map(s => s.id), ['mixed', 's']);
    assert.deepEqual(wall.stubs[0].versions.map(v => v.edition), ['classic']);
  }
  assert.equal(row.versions.length, 2);
  for (const currentVersionId of ['old', 'stale']) {
    const selected = (await publicWallStub({ ...row, currentVersionId }));
    assert.equal(wallResult({ stubs: [selected, (await publicWallStub(stub()))] }).status, currentVersionId === 'old' ? 'error' : 'success');
  }
});
