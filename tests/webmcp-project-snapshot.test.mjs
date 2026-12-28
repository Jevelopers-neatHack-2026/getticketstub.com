import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import "./analytics-hooks.mjs";

// Exercise the real hook with a minimal effect scheduler, including dependency cleanup.
let effects = [];
let cursor = 0;
globalThis.snapshotTestEffect = (effect, deps) => {
  const index = cursor++;
  const previous = effects[index];
  if (!previous || deps.some((dep, i) => !Object.is(dep, previous.deps[i]))) {
    previous?.cleanup?.();
    effects[index] = { deps, cleanup: effect() };
  }
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react" && context.parentURL?.endsWith("/webmcp/context.ts")) {
      return { url: "data:text/javascript,export const useEffect=globalThis.snapshotTestEffect; export const useSyncExternalStore=()=>{}", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { projectSnapshotOf, useRegisterWebMcpProject, getWebMcpBridgeState, resetWebMcpBridgeForTests } = await import("../src/customer/studio/webmcp/context.ts");
const { buildWebMcpTools } = await import("../src/customer/studio/webmcp/tools.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const fact = (id, key, overrides = {}) => ({ id, clientEntityKey: key, label: "Private label", value: "Private fact text", kept: true, provenance: "simulated", ...overrides });
const makeStub = (id = "snapshot") => {
  const stub = newStub(structuredClone(PALE_HOURS), id);
  stub.event.facts = [
    fact("repeat", "ce_one"), fact("repeat", "ce_two"),
    fact("pending", "ce_pending", { provenance: "pending" }),
    fact("blank", "ce_blank", { value: "  " }),
    fact("date", "ce_date", { kept: false }),
  ];
  stub.event.dateISO = "2026-01-01";
  stub.personal.hiddenFields = ["ce_two"];
  return stub;
};
const Render = (stub) => { cursor = 0; useRegisterWebMcpProject(stub); };
const unmount = () => { for (const effect of effects) effect.cleanup?.(); effects = []; };

test("counts source rows and effective inclusion independently for repeated identities and hidden groups", () => {
  const stub = makeStub();
  assert.equal(projectSnapshotOf(stub).factCount, 5);
  assert.equal(projectSnapshotOf(stub).keptFactCount, 2);
  stub.personal.hiddenFields = ["facts"];
  assert.equal(projectSnapshotOf(stub).keptFactCount, 1, "visible unkept core detail survives hidden optional group");
  stub.personal.hiddenFields = ["repeat"];
  assert.equal(projectSnapshotOf(stub).keptFactCount, 1, "legacy source ID hides both repeated rows");
  stub.event.dateISO = "";
  assert.equal(projectSnapshotOf(stub).keptFactCount, 0);
});

test("requested project counts optional rows with non-string values but excludes them from kept facts", async () => {
  const stub = makeStub();
  stub.event.facts.push(
    fact("note", "ce_note", { value: null }),
    fact("price", "ce_price", { value: 42 }),
  );
  const [status] = buildWebMcpTools({
    config: { enabled: true, runtimeMode: "demo" },
    pathname: "/make",
    accountStatus: "out",
    accountId: null,
    signal: new AbortController().signal,
    getWall: () => [stub],
    getStubById: (id) => id === stub.id ? stub : undefined,
  });
  const result = await status.execute({ stubId: stub.id });
  assert.equal(result.ok, true);
  assert.equal(result.requestedProject.factCount, 7);
  assert.equal(result.requestedProject.keptFactCount, 2);
});

test("same-project edits refresh status without departure; replacement and unmount advance lifecycle", async () => {
  resetWebMcpBridgeForTests();
  const stub = makeStub();
  stub.updatedAt = 1;
  Render(stub);
  const generation = getWebMcpBridgeState().generation;
  const status = buildWebMcpTools({ config: { enabled: true, runtimeMode: "demo" }, pathname: "/studio/snapshot", accountStatus: "out", accountId: null, signal: new AbortController().signal, getWall: () => [stub], getStubById: () => stub })[0];
  let result = await status.execute({ stubId: stub.id });
  assert.equal(result.activeProject.keptFactCount, 2);
  assert.equal(result.requestedProject.keptFactCount, 2);
  assert.doesNotMatch(JSON.stringify(result), /Private fact text|Private label/);
  Render({ ...stub, updatedAt: 2 });
  assert.equal(getWebMcpBridgeState().generation, generation);
  assert.equal((await status.execute({})).activeProject.updatedAt, 2);
  const edited = structuredClone(stub);
  edited.personal.hiddenFields.push("ce_one");
  Render(edited);
  result = await status.execute({});
  assert.equal(result.activeProject.keptFactCount, 1);
  assert.equal(getWebMcpBridgeState().generation, generation);
  Render(makeStub("replacement"));
  assert.equal(getWebMcpBridgeState().activeProject.stubId, "replacement");
  assert.equal(getWebMcpBridgeState().generation, generation + 1);
  unmount();
  assert.equal(getWebMcpBridgeState().activeProject, null);
  assert.equal(getWebMcpBridgeState().generation, generation + 2);
});
