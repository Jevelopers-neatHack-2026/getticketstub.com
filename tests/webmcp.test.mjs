import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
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

const { webMcpConfigFromEnv, isWebMcpConfig } = await import("../src/customer/studio/webmcp/config.ts");
const { buildWebMcpTools, detectModelContext, mountWebMcpTools } = await import("../src/customer/studio/webmcp/tools.ts");
const { projectSnapshotOf, resetWebMcpBridgeForTests } = await import("../src/customer/studio/webmcp/context.ts");
const { newStub, PALE_HOURS, NEATHACK } = await import("../src/customer/studio/fixtures.ts");

const originalDoc = globalThis.document;
const originalNav = globalThis.navigator;

afterEach(() => {
  resetWebMcpBridgeForTests();
  if (originalDoc === undefined) delete globalThis.document;
  else Object.defineProperty(globalThis, "document", { value: originalDoc, configurable: true });
  if (originalNav === undefined) delete globalThis.navigator;
  else Object.defineProperty(globalThis, "navigator", { value: originalNav, configurable: true });
});

test("rollout switch is off by default and in NODE_ENV=test, and enables cleanly when configured", () => {
  assert.deepEqual(webMcpConfigFromEnv({}), { enabled: false, runtimeMode: "demo" });
  assert.deepEqual(webMcpConfigFromEnv({ TICKETSTUB_WEBMCP_ENABLED: "1", NODE_ENV: "test" }), { enabled: false, runtimeMode: "demo" });
  assert.deepEqual(webMcpConfigFromEnv({ TICKETSTUB_WEBMCP_ENABLED: "1", NODE_ENV: "production", TICKETSTUB_RUNTIME_MODE: "live" }), {
    enabled: true,
    runtimeMode: "live",
  });
  assert.equal(isWebMcpConfig({ enabled: true, runtimeMode: "demo" }), true);
  assert.equal(isWebMcpConfig({ enabled: "yes", runtimeMode: "demo" }), false);

  const disabledTools = buildWebMcpTools({
    config: { enabled: false, runtimeMode: "demo" },
    pathname: "/make",
    accountStatus: "out",
    accountId: null,
    signal: new AbortController().signal,
  });
  assert.deepEqual(disabledTools, []);
});

test("feature detection handles unsupported browsers without error and supports document/navigator modelContext", () => {
  delete globalThis.document;
  delete globalThis.navigator;
  assert.equal(detectModelContext(), null);

  Object.defineProperty(globalThis, "document", { value: {}, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
  assert.equal(detectModelContext(), null);

  const navMc = { registerTool() {} };
  Object.defineProperty(globalThis, "navigator", { value: { modelContext: navMc }, configurable: true });
  assert.equal(detectModelContext()?.target, "navigator");

  const docMc = { registerTool() {} };
  Object.defineProperty(globalThis, "document", { value: { modelContext: docMc }, configurable: true });
  assert.equal(detectModelContext()?.target, "document");
});

test("tool registration, schema boundaries, intake submission, and session/project guards work end-to-end", async () => {
  const ownedStub = newStub(PALE_HOURS, "owned-1");
  ownedStub.photos = ["data:image/png;base64,SECRET_PHOTO"];
  ownedStub.personal.guestName = "Secret Guest";

  const controller = new AbortController();
  const submittedUrls = [];
  const tools = buildWebMcpTools({
    config: { enabled: true, runtimeMode: "demo" },
    pathname: "/make",
    accountStatus: "in",
    accountId: "acct-1",
    signal: controller.signal,
    getWall: () => [ownedStub],
    getStubById: (id) => (id === ownedStub.id ? ownedStub : undefined),
    getActiveProject: () => null,
    getIntakeHandler: () => async (url) => {
      submittedUrls.push(url);
      if (url.includes("neathack")) {
        return { ok: true, stubId: "stub-nh", title: NEATHACK.title, created: true, stored: true };
      }
      return { ok: false, error: { code: "demo_only", message: "This preview only knows its demo events." } };
    },
    verifySession: async () => true,
  });

  assert.deepEqual(
    tools.map((t) => t.name),
    ["get_studio_status", "submit_event_link"],
  );

  const statusTool = tools[0];
  const submitTool = tools[1];

  // 1. Read studio status (never leaks photos or guestName).
  const statusRes = await statusTool.execute({ stubId: "owned-1" });
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.wallCount, 1);
  assert.equal(statusRes.requestedProject.stubId, "owned-1");
  assert.equal(JSON.stringify(statusRes).includes("SECRET_PHOTO"), false);
  assert.equal(JSON.stringify(statusRes).includes("Secret Guest"), false);

  // 2. Accessing another user's / missing stub is rejected.
  const otherRes = await statusTool.execute({ stubId: "other-users-stub" });
  assert.equal(otherRes.ok, false);
  assert.equal(otherRes.error.code, "not_found");

  // 3. Invalid inputs and extra parameters are rejected before intake runs.
  for (const badArgs of [
    null,
    { url: "https://example.com", extra: true },
    { url: "" },
    { url: "ftp://example.com/e" },
    { url: "javascript:alert(1)" },
    { url: "http://localhost/admin" },
    { url: "http://10.0.0.1/secret" },
    { url: "https://user:pw@example.com/e" },
    { url: "https://example.com:8080/e" },
    { url: `https://example.com/${"a".repeat(2050)}` },
    { url: "https://a.com\nhttps://b.com" },
  ]) {
    const res = await submitTool.execute(badArgs);
    assert.equal(res.ok, false, JSON.stringify(badArgs));
  }
  assert.deepEqual(submittedUrls, []);

  // 4. Demo mode allows fixture URL and refuses non-fixture URL without live provider bypass.
  const demoBlocked = await submitTool.execute({ url: "https://nonfixture.example.com/show" });
  assert.equal(demoBlocked.ok, false);
  assert.equal(demoBlocked.error.code, "demo_only");

  const validRes = await submitTool.execute({ url: "neathack.example.com/2026" });
  assert.deepEqual(validRes, { ok: true, stubId: "stub-nh", title: "neatHack 2026", created: true, stored: true });
  assert.deepEqual(submittedUrls, ["https://nonfixture.example.com/show", "https://neathack.example.com/2026"]);
});

test("route changes, project switches, expired sessions, and sign-out abort stale tools", async () => {
  const registered = new Map();
  const unregistered = [];
  const surface = {
    target: "document",
    api: {
      registerTool(tool, opts) {
        registered.set(tool.name, { tool, signal: opts?.signal });
      },
      unregisterTool(name) {
        unregistered.push(name);
        registered.delete(name);
      },
    },
  };

  // Mount on /make with intake active.
  const c1 = new AbortController();
  const cleanup1 = mountWebMcpTools(
    surface,
    {
      config: { enabled: true, runtimeMode: "demo" },
      pathname: "/make",
      accountStatus: "in",
      accountId: "acct-1",
      signal: c1.signal,
      getWall: () => [],
      getIntakeHandler: () => async () => ({ ok: true, stubId: "s1", title: "Show", created: true, stored: true }),
      verifySession: async () => false, // simulate expired session!
    },
    c1,
  );
  assert.equal(registered.has("submit_event_link"), true);
  // Expired session rejects tool execution.
  const expiredRes = await registered.get("get_studio_status").tool.execute({});
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.error.code, "unauthorized");

  // Navigate to /studio/s1 -> cleanup aborts c1 and unregisters submit_event_link.
  const oldStatusTool = registered.get("get_studio_status").tool;
  const oldSignal = registered.get("get_studio_status").signal;
  cleanup1();
  assert.equal(oldSignal.aborted, true);
  assert.deepEqual(unregistered.sort(), ["get_studio_status", "submit_event_link"]);

  // Stale reference to old tool refuses to run after abort.
  const staleRes = await oldStatusTool.execute({});
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.error.code, "cancelled");

  // Re-mount on /studio/s1 with active project snapshot.
  const stub1 = newStub(PALE_HOURS, "s1");
  const c2 = new AbortController();
  mountWebMcpTools(
    surface,
    {
      config: { enabled: true, runtimeMode: "demo" },
      pathname: "/studio/s1",
      accountStatus: "out",
      accountId: null,
      signal: c2.signal,
      getWall: () => [stub1],
      getActiveProject: () => projectSnapshotOf(stub1),
      getIntakeHandler: () => null,
    },
    c2,
  );
  assert.equal(registered.has("submit_event_link"), false);
  assert.equal(registered.has("get_studio_status"), true);
  const studioRes = await registered.get("get_studio_status").tool.execute({});
  assert.equal(studioRes.ok, true);
  assert.equal(studioRes.studioStatus, "ready");
  assert.equal(studioRes.activeProject.stubId, "s1");
});

test("status returns safe route templates without changing project, account, or intake behavior", async () => {
  const stub = newStub(PALE_HOURS, "owned-route-test");
  const snapshot = projectSnapshotOf(stub);
  const cases = [
    ["/s/SHARE_SECRET_encoded_payload", "/s/:token", "idle", "SHARE_SECRET_encoded_payload"],
    ["/u/WALL_SECRET_token", "/u/:token", "idle", "WALL_SECRET_token"],
    ["/claim/g/CLAIM_SECRET_token", "/claim/g/:token", "idle", "CLAIM_SECRET_token"],
    ["/claim/SET_SECRET_token", "/claim/:set", "idle", "SET_SECRET_token"],
    ["/wallet/h/HANDOFF_SECRET_token", "/wallet/h/:token", "idle", "HANDOFF_SECRET_token"],
    ["/studio/STUDIO_SECRET_id", "/studio/:id", "ready", "STUDIO_SECRET_id"],
    ["/unrecognized/UNKNOWN_SECRET_value", "/unknown", "idle", "UNKNOWN_SECRET_value"],
    ["/help", "/help", "idle", null],
    ["/", "/", "idle", null],
    ["/make", "/make", "idle", null],
  ];
  for (const [pathname, route, studioStatus, secret] of cases) {
    const submissions = [];
    const tools = buildWebMcpTools({
      config: { enabled: true, runtimeMode: "demo" },
      pathname,
      accountStatus: "in",
      accountId: "acct-route-test",
      signal: new AbortController().signal,
      getWall: () => [stub],
      getStubById: (id) => id === stub.id ? stub : undefined,
      getActiveProject: () => snapshot,
      getIntakeHandler: () => async (url) => {
        submissions.push(url);
        return { ok: true, stubId: stub.id, title: stub.event.title, created: true, stored: true };
      },
      verifySession: async () => true,
    });
    const response = await tools[0].execute({ stubId: stub.id });
    assert.equal(response.ok, true, pathname);
    assert.equal(response.route, route, pathname);
    assert.equal(response.studioStatus, studioStatus, pathname);
    assert.equal(response.accountStatus, "in", pathname);
    assert.equal(response.wallCount, 1, pathname);
    assert.deepEqual(response.activeProject, snapshot, pathname);
    assert.deepEqual(response.requestedProject, snapshot, pathname);
    assert.equal(response.stubs[0].id, stub.id, pathname);
    if (secret) assert.equal(JSON.stringify(response).includes(secret), false, pathname);
    const intake = tools.find((tool) => tool.name === "submit_event_link");
    assert.equal(Boolean(intake), pathname === "/" || pathname === "/make", pathname);
    if (intake) {
      assert.equal((await intake.execute({ url: "https://example.com/event" })).ok, true);
      assert.deepEqual(submissions, ["https://example.com/event"]);
    }
  }
});
