import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('the offline journey cannot write to an inherited harness outbox', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'journey-isolation-'));
  const outbox = join(scratch, 'outbox.sqlite');
  try {
    const stub = 'data:text/javascript,globalThis.__ticketstubHarnessFetch=async()=>{throw%20new%20Error(%22Unexpected%20delivery%22)}';
    const childEnv = { ...process.env };
    for (const key of ['NODE_TEST_CONTEXT', 'NEATLOGS_READ_TOKEN', 'NEATLOGS_PROJECT_ID', 'NEATLOGS_ENDPOINT', 'NEATLOGS_HOST', 'NEATLOGS_API_KEY', 'NEATLOGS_TOKEN']) delete childEnv[key];
    const child = spawnSync(process.execPath, ['--import', stub, '--test', '--test-concurrency=1', 'tests/restricted-manual-journey.test.mjs'], {
      encoding: 'utf8',
      env: {
        ...childEnv,
        TICKETSTUB_HARNESS_EXPORT: 'neatlogs',
        TICKETSTUB_OPS_TELEMETRY: 'neatlogs',
        TICKETSTUB_HARNESS_DB: outbox,
        AGENT_HARNESS_TELEMETRY_KEY: 'ab'.repeat(32),
        NEATLOGS_INGEST_KEY: 'offline-ingest-key-0123456789',
      },
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.match(child.stdout, /restricted links lead through the client/);
    assert.equal(existsSync(outbox), false, 'the journey created an outbox outside its scratch directory');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
