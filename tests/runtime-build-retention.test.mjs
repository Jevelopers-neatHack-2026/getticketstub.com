import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import yaml from 'js-yaml';

test('the shared runtime build survives the failed-job rerun window', () => {
  const workflow = yaml.load(readFileSync('.github/workflows/runtime.yml', 'utf8'));
  const build = workflow.jobs.build;
  const verify = workflow.jobs.verify;
  const upload = build.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
  const download = verify.steps.find((step) => step.uses?.startsWith('actions/download-artifact@'));

  assert.equal(verify.needs, 'build');
  assert.equal(build.outputs.attempt, '${{ github.run_attempt }}');
  assert.equal(upload.with.name, 'runtime-build-${{ github.run_attempt }}');
  assert.equal(download.with.name, 'runtime-build-${{ needs.build.outputs.attempt }}');
  assert.ok(upload.with['retention-days'] >= 30, 'build artifact must cover the 30-day rerun window');
});
