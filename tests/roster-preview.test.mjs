import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batchRowLabel, claimGuestError, projectRoster, previewIndex } from '../src/customer/pages/roster-preview.ts';

const rows = [
  { rowId: 'row_1', name: 'Alex', seat: 'A1', extra: 'one', quantity: 2, included: true },
  { rowId: 'row_2', name: 'Alex', seat: 'A2', quantity: 3, included: true },
];

test('projects included rows in order with stable identities and edited fields', () => {
  const both = projectRoster(rows, 'set');
  assert.deepEqual(both.map(g => [g.id, g.name, g.seat, g.quantity]), [['set-row_1', 'Alex', 'A1', 2], ['set-row_2', 'Alex', 'A2', 3]]);
  const edited = [{ ...rows[0], included: false }, { ...rows[1], name: 'Sam', seat: 'B4', quantity: 4 }];
  assert.deepEqual(projectRoster(edited, 'set').map(g => [g.id, g.name, g.seat, g.quantity]), [['set-row_2', 'Sam', 'B4', 4]]);
  assert.equal(projectRoster([{ ...edited[0], included: true }, edited[1]], 'set')[1].id, both[1].id);
  assert.deepEqual(projectRoster(edited.map(r => ({ ...r, included: false })), 'set'), []);
});

test('preview follows row identity and clamps when the selected last row is removed', () => {
  const both = projectRoster(rows, 'set');
  assert.equal(previewIndex(both, 'row_2', 1), 1);
  assert.equal(previewIndex(both.slice(1), 'row_2', 1), 0);
  assert.equal(previewIndex(both.slice(0, 1), 'row_2', 1), 0);
  assert.equal(previewIndex([], 'row_2', 1), -1);
});

test('the quoted ticket quantity prices the run while identities stay per participant', async () => {
  const { registerHooks } = await import('node:module');
  const { existsSync } = await import('node:fs');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  } });
  const { buildBulkOrderQuote, SANDBOX_SHARED_ADDRESS } = await import('../src/customer/pages/bulk-orders.ts');
  const { quote } = await import('../src/customer/pages/commerce.ts');
  const participants = rows.map(row => ({ ...row, address: SANDBOX_SHARED_ADDRESS }));
  const bulk = buildBulkOrderQuote({ participants, deliveryMode: 'shared', sharedAddress: SANDBOX_SHARED_ADDRESS, material: 'print', finish: 'foil' });
  assert.equal(bulk.valid, true);
  assert.equal(bulk.includedCount, 2);
  assert.equal(bulk.totalTickets, 5);
  assert.deepEqual(bulk.shipments[0].participantRowIds, rows.map(r => r.rowId));
  const run = quote('print', 'foil', 'classic', bulk.totalTickets);
  const single = quote('print', 'foil', 'classic', 1);
  assert.equal(run.itemMinor, 5 * single.itemMinor);
  assert.equal(run.finishMinor, 5 * single.finishMinor);
  assert.notEqual(run.quoteId, single.quoteId);
});

test('blank and padded seats are normalized for previews and guest claim data', () => {
  const projected = projectRoster([{ ...rows[0], seat: '  ' }, { ...rows[1], seat: ' B4 ' }], 'set');
  assert.deepEqual(projected.map(g => g.seat), [undefined, 'B4']);
  const claims = projected.map(g => ({ name: g.name, seat: g.seat }));
  assert.deepEqual(JSON.parse(JSON.stringify(claims)), [{ name: 'Alex' }, { name: 'Alex', seat: 'B4' }]);
});

test('claim limits apply to normalized included guests and report the original roster row', () => {
  const excluded = { ...rows[0], included: false, name: '', seat: 'x'.repeat(61) };
  const project = patch => projectRoster([excluded, { ...rows[1], ...patch }], 'set');
  const name = 'a'.repeat(120);
  const seat = 's'.repeat(60);
  const boundary = project({ name: ' ' + name + ' ', seat: ' ' + seat + ' ' });
  assert.equal(boundary[0].name, name);
  assert.equal(boundary[0].seat, seat);
  assert.equal(claimGuestError(boundary), null);
  assert.match(claimGuestError(project({ name: name + 'a' })), /row 2.*name.*120/);
  assert.match(claimGuestError(project({ name: '   ' })), /row 2.*name/);
  assert.match(claimGuestError(project({ seat: seat + 's' })), /row 2.*60.*seat/);
  assert.equal(claimGuestError(Array(500).fill(boundary[0])), null);
  assert.match(claimGuestError(Array(501).fill(boundary[0])), /500/);
});

test('batch warnings identify the original row after excluding a namesake', async () => {
  const { loadServerModule } = await import('./lib/load-server.mjs');
  const { defaultDesign, designStub } = await loadServerModule('src/customer/pages/organizer.ts');
  const { checkBatchTypography } = await loadServerModule('src/customer/studio/stub/fonts.ts');
  const { validateBatchOwnAssets } = await loadServerModule('src/customer/studio/assets/assets.ts');
  const guests = projectRoster([
    { ...rows[0], included: false },
    { ...rows[1], rowId: 'stable-id', seat: '東京' },
  ], 'set');
  const design = { ...defaultDesign(), assetOverlay: { assetId: 'missing' } };
  const stubs = guests.map(g => designStub(design, g));
  const typography = checkBatchTypography(stubs).findings.find(f => f.field === 'meta' && f.code === 'unsupported_glyph');
  const [asset] = validateBatchOwnAssets(stubs).blocked;
  assert.equal(typography.rowIndex, 0);
  assert.equal(asset.rowIndex, 0);
  assert.equal(guests[0].rowNumber, 2);
  assert.equal(batchRowLabel(guests, typography), 'Row 2 (Alex)');
  assert.equal(batchRowLabel(guests, asset), 'Row 2 (Alex)');
  const unnamed = [{ ...guests[0], name: '' }];
  assert.equal(batchRowLabel(unnamed, asset), 'Row 2');
  assert.match(claimGuestError(unnamed), /row 2/);
});
