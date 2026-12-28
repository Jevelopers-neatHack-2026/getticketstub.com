import assert from "node:assert/strict";
import test from "node:test";
import { openGenerationEditor } from "../scripts/lib/generation-editor.mjs";

test("generation setup seeds the wall before waiting for a usable editor", async () => {
  const calls = [];
  const page = {
    goto: async (url, options) => calls.push([url, options.settle]),
    eval: async () => calls.push("seed"),
    waitFor: async () => { calls.push("ready"); return true; },
  };
  await openGenerationEditor(page, "", { id: "s1" });
  assert.deepEqual(calls, [["/wall", 0], "seed", ["/studio/s1", 0], "ready"]);
});

test("an editor that never becomes interactive fails setup", async () => {
  const page = { goto() {}, eval() {}, waitFor: async () => false };
  await assert.rejects(openGenerationEditor(page, "", { id: "s1" }), /editor/i);
});
