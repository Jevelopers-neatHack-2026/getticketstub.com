import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const { buildWebMcpTools } = await import("../src/customer/studio/webmcp/tools.ts");

const url = "https://example.com/event?private=SUBMITTED_SECRET";
const cancelled = { ok: false, error: { code: "cancelled", message: "Studio context changed before this tool finished. Refresh status and try again." } };
const failure = { ok: false, error: { code: "unreadable_link", message: "Intake could not be completed. Check your wall before submitting again." } };

function setup(handler) {
  const controller = new AbortController();
  let calls = 0;
  const tools = buildWebMcpTools({
    config: { enabled: true, runtimeMode: "demo" }, pathname: "/make", accountStatus: "out", accountId: null,
    signal: controller.signal,
    getIntakeHandler: () => (input) => { calls++; return handler(input); },
  });
  return { controller, execute: () => tools.find((tool) => tool.name === "submit_event_link").execute({ url }), calls: () => calls };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("synchronous handler throw returns a safe error without resubmission", async () => {
  const fixture = setup(() => { throw new Error(`EXCEPTION_SECRET ${url}`); });
  const result = await fixture.execute();
  assert.deepEqual(result, failure);
  assert.equal(fixture.calls(), 1);
  assert.doesNotMatch(JSON.stringify(result), /EXCEPTION_SECRET|SUBMITTED_SECRET|example\.com/);
});

test("deferred rejection returns a safe error without resubmission", async () => {
  const pending = deferred();
  const fixture = setup(() => pending.promise);
  const result = fixture.execute();
  await Promise.resolve();
  assert.equal(fixture.calls(), 1);
  pending.reject(new Error(`EXCEPTION_SECRET ${url}`));
  assert.deepEqual(await result, failure);
  assert.equal(fixture.calls(), 1);
});

test("cancellation while pending wins over rejection and completion", async () => {
  for (const rejects of [true, false]) {
    const pending = deferred();
    const fixture = setup(() => pending.promise);
    const result = fixture.execute();
    await Promise.resolve();
    assert.equal(fixture.calls(), 1);
    fixture.controller.abort();
    if (rejects) pending.reject(new Error("EXCEPTION_SECRET"));
    else pending.resolve({ ok: true, stubId: "s1", title: "Show", created: true, stored: true });
    assert.deepEqual(await result, cancelled);
    assert.equal(fixture.calls(), 1);
  }
});

test("successful completion and ordinary refusal remain unchanged", async () => {
  for (const outcome of [
    { ok: true, stubId: "s1", title: "Show", created: true, stored: true },
    { ok: false, error: { code: "conflict", message: "Already printing." } },
  ]) {
    const fixture = setup(async () => outcome);
    assert.deepEqual(await fixture.execute(), outcome);
    assert.equal(fixture.calls(), 1);
  }
});
