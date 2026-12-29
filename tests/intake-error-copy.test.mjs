import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const calls = [];
globalThis.__intakeErrorAnalytics = calls;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/customer/analytics/track") return { url: "test:analytics", shortCircuit: true };
    if (specifier.startsWith("@/")) specifier = pathToFileURL(`${process.cwd()}/src/${specifier.slice(2)}`).href;
    if ((specifier.startsWith(".") && context.parentURL) || specifier.startsWith("file:")) {
      const base = new URL(specifier, context.parentURL);
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`${base.href}${ext}`);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test:analytics") return { format: "module", shortCircuit: true, source: 'export const track = (...args) => globalThis.__intakeErrorAnalytics.push(args);' };
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});

const { createManualEvent, failureCopy, planAgent, remixArtNoted, researchEvent } = await import("../src/customer/studio/research/client.ts");
const diagnostic = "https://internal.example/private\nprovider stack: SECRET_FIXTURE_DIAGNOSTIC";
const localCopy = "We couldn't read that link.";

function respond(body, status = 400) {
  calls.length = 0;
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("an agent reply without actions uses the chat fallback", async () => {
  respond({ reply: "Done" }, 200);
  const fallback = "The agent is unavailable. Try again in a moment.";
  await assert.rejects(planAgent({ message: "Change the title" }), error => {
    assert.equal(error.code, "unavailable");
    assert.equal(failureCopy(error, fallback), fallback);
    return true;
  });
});

test("invalid art JSON uses the caller's fallback", async () => {
  globalThis.fetch = async () => new Response("not json", { status: 200 });
  const stub = { event: { type: "concert", title: "Show", facts: [] }, versions: [] };
  await assert.rejects(remixArtNoted(stub), error => {
    assert.equal(error.code, "unavailable");
    assert.equal(failureCopy(error, "Try remixing again."), "Try remixing again.");
    return true;
  });
});

test("malformed successful responses use the caller's copy and retain parse analytics", async () => {
  for (const body of ["not json", JSON.stringify({ type: "concert" }), JSON.stringify({ error: diagnostic })]) {
    for (const operation of [
      () => researchEvent({ url: "https://example.com/event" }),
      () => createManualEvent({}, "https://example.com/event"),
    ]) {
      calls.length = 0;
      globalThis.fetch = async () => new Response(body, { status: 200 });
      await assert.rejects(operation(), error => {
        assert.equal(error.code, "unavailable");
        assert.equal(failureCopy(error, "Operation-specific fallback"), "Operation-specific fallback");
        return true;
      });
      assert.equal(calls.length, 1);
      assert.equal(calls[0][1].status_class, "2xx");
      assert.equal(calls[0][1].error_code, "parse");
    }
  }
});

for (const [name, body] of [
  ["legacy bare string", { error: diagnostic }],
  ["unknown structured code", { error: { code: "future_private_code", message: diagnostic } }],
]) {
  test(`${name} uses trusted local copy and safe analytics`, async () => {
    respond(body);
    await assert.rejects(researchEvent({ url: "https://example.com/event" }), error => error.message === localCopy);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].error_code, "http_4xx");
    assert.ok(!JSON.stringify(calls).includes("SECRET_FIXTURE_DIAGNOSTIC"));
    assert.ok(!JSON.stringify(calls).includes("internal.example"));
  });
}

test("network failure hides runtime diagnostics and keeps network analytics vocabulary", async () => {
  calls.length = 0;
  globalThis.fetch = async () => { throw new Error(diagnostic); };
  await assert.rejects(researchEvent({ url: "https://example.com/event" }), error => error.code === "network" && !error.message.includes("SECRET_FIXTURE_DIAGNOSTIC"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].status_class, "network");
  assert.equal(calls[0][1].error_code, "network");
  assert.ok(!JSON.stringify(calls).includes("SECRET_FIXTURE_DIAGNOSTIC"));
});

test("known recovery copy, provider manual guidance, and festival choices remain available", async () => {
  respond({ error: { code: "unreadable_link", message: diagnostic } });
  await assert.rejects(researchEvent({ url: "https://example.com/event" }), error =>
    error.code === "unreadable_link" && error.message.includes("Paste the event page address"));

  respond({
    error: { code: "access_restricted", message: diagnostic },
    fallback: { kind: "manual_event", provider: "ra", url: "https://ra.co/events/2200000", title: "" },
  });
  await assert.rejects(researchEvent({ url: "https://example.com/event" }), error =>
    error.code === "access_restricted" && error.message.startsWith("Resident Advisor"));

  const choice = { id: "festival-day", name: "Friday", dateISO: "2026-06-12", url: "https://example.com/friday" };
  respond({ error: { code: "multiple_events", message: diagnostic }, choices: [choice] });
  await assert.rejects(researchEvent({ url: "https://example.com/festival" }), error =>
    error.code === "multiple_events" && error.choices[0].id === choice.id && error.message.includes("Pick one day"));
});

test("batch row errors use safe copy and retain failed-row retry controls", () => {
  const source = readFileSync(new URL("../src/customer/start/BatchIntake.tsx", import.meta.url), "utf8");
  assert.match(source, /errorMessage:\s*.*We couldn't read that link\./);
  assert.match(source, /status:\s*"failed"/);
  assert.match(source, /retryRow\(row\.id\)/);
  assert.ok(!source.includes("err.message ? err.message"));
});

test("rendered batch shows safe failed-row copy, successful row, and retry controls", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const source = ts.transpileModule(readFileSync(new URL("../src/customer/start/BatchIntake.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const button = ({ children, ...props }) => React.createElement("button", props, children);
  const nodeRequire = createRequire(import.meta.url);
  const requireMock = name => {
    if (name === "react") return React;
    if (name === "react/jsx-runtime") return nodeRequire("react/jsx-runtime");
    if (name === "next/navigation") return { useRouter: () => ({ push() {} }) };
    if (name === "@/customer/desk/Desk") return { PaperButton: button, Stamp: button, TearLink: button };
    if (name === "@/customer/flows/events") return { count: value => value, errorCode: () => "unknown", flow() {} };
    if (name === "@/customer/studio/research/client") return { failureCopy, researchEvent: async () => { throw new Error(diagnostic); } };
    if (name === "./make") return { BATCH_LINK_LIMIT: 10, existingStubForUrl: () => null, isMultiLinePaste: () => false, keepStubResult: () => ({}), parseBatchPaste: () => ({}), removeBatchRow: () => ({}), updateBatchRowText: () => ({}), withBatchRows: (_summary, rows) => ({ rows }) };
    if (name.endsWith(".css")) return { default: new Proxy({}, { get: (_target, key) => String(key) }) };
    throw new Error(`Unexpected import ${name}`);
  };
  const testModule = { exports };
  new Function("exports", "require", "module", source)(exports, requireMock, testModule);
  const BatchIntake = testModule.exports.BatchIntake;
  const summary = {
    rows: [
      { id: "bad", lineNumber: 1, status: "failed", originalText: "https://example.com/bad", normalizedUrl: "https://example.com/bad", errorMessage: failureCopy(new Error(diagnostic), localCopy) },
      { id: "good", lineNumber: 2, status: "done", originalText: "https://example.com/good", normalizedUrl: "https://example.com/good", stubId: "stub-1", stubTitle: "Successful show" },
    ],
    validCount: 0, invalidCount: 0, duplicateCount: 0, existingCount: 0, overLimit: false,
  };
  const html = renderToStaticMarkup(React.createElement(BatchIntake, { entry: "make", titleId: "heading", initialSummary: summary, onExitBatch() {} }));
  assert.match(html, /We couldn&#x27;t read that link\.|We couldn’t read that link\./);
  assert.match(html, /Successful show/);
  assert.match(html, /aria-label="Retry line 1"/);
  assert.ok(!html.includes("SECRET_FIXTURE_DIAGNOSTIC"));
  assert.ok(!html.includes("internal.example"));
});


test("performance ambiguity reaches the browser as trusted selection guidance", async () => {
  respond({ error: { code: "multiple_performances", message: diagnostic }, fallback: { kind: "manual_event", url: "https://www.onthestage.com/show/theatre/show", title: "Show" } }, 422);
  await assert.rejects(researchEvent({ url: "https://www.onthestage.com/show/theatre/show" }), error => {
    assert.equal(error.code, "multiple_performances");
    assert.match(error.message, /multiple performances/i);
    assert.equal(error.fallback?.kind, "manual_event");
    assert.equal(error.fallback?.title, "Show");
    assert.match(failureCopy(error, localCopy), /enter.*manually/i);
    assert.ok(!error.message.includes("SECRET_FIXTURE_DIAGNOSTIC"));
    return true;
  });
});


test("manual entry displays the performance guidance", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const source = ts.transpileModule(readFileSync(new URL("../src/customer/start/ManualEvent.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const nodeRequire = createRequire(import.meta.url);
  const requireMock = name => {
    if (name === "react" || name === "react/jsx-runtime" || name === "react-dom") return nodeRequire(name);
    if (name === "@/customer/desk/Desk") return { PaperButton: "button", Stamp: "button" };
    if (name === "@/customer/studio/research/manual") return { MANUAL_LIMITS: { title: 200, venue: 200, city: 200 } };
    if (name === "@/customer/studio/research/client") return { failureCopy, createManualEvent };
    if (name.endsWith(".css")) return { default: {} };
    throw new Error(`Unexpected import ${name}`);
  };
  const mod = { exports: {} };
  new Function("exports", "require", "module", source)(mod.exports, requireMock, mod);
  const markup = renderToStaticMarkup(React.createElement(mod.exports.ManualEvent, {
    fallback: { kind: "manual_event", url: "https://www.onthestage.com/show/theatre/show", title: "Show" },
    guidance: "This show has multiple performances. Enter the details manually for the performance you attended.",
    onDone() {}, onCancel() {},
  }));
  assert.match(markup, /multiple performances/);
  assert.match(markup, /Event date/);
});
