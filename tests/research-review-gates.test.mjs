import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import "./analytics-hooks.mjs";

const fx = await import("../src/customer/studio/facts/corrections.ts");
const identity = await import("../src/customer/studio/facts/identity.ts");
const inclusion = await import("../src/customer/studio/facts/inclusion.ts");
const commerce = await import("../src/customer/pages/commerce.ts");
const capabilities = await import("../src/customer/pages/capabilities.ts");
const { NEATHACK, PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");
const types = await import("../src/customer/studio/types.ts");
const { mergePeerStub } = await import("../src/customer/studio/wall-merge.ts");

test("requiredBlockers gates unresolved date/venue/title while allowing optional unknown facts", () => {
  const hack = newStub(structuredClone(NEATHACK), "nh-gate");
  assert.deepEqual(fx.requiredBlockers(hack).map((q) => q.factId), ["venue"]);
  assert.match(fx.blockerMessage(fx.requiredBlockers(hack)) ?? "", /Confirm the venue in Facts/);

  const resolvedHack = fx.applyCorrection(hack, { factId: "venue", value: "Online" });
  assert.deepEqual(fx.requiredBlockers(resolvedHack), []);
  assert.equal(fx.blockerMessage(fx.requiredBlockers(resolvedHack)), null);
  // Optional pending facts remain unknown without blocking remix/print.
  assert.ok(resolvedHack.event.facts.some((f) => f.id === "teams" && f.provenance === "pending"));

  const missingAll = {
    ...hack,
    event: {
      ...hack.event,
      title: "   ",
      dateISO: undefined,
      venue: undefined,
      facts: [
        { id: "date", label: "Date", value: "pending", source: "page", confidence: 0.4, alternatives: ["2026-10-10", "2026-10-11"], provenance: "pending" },
        { id: "venue", label: "Venue", value: "pending", source: "page", confidence: 0.4, provenance: "pending" },
      ],
    },
  };
  assert.deepEqual(fx.requiredBlockers(missingAll).map((q) => q.factId), ["date", "venue", "title"]);
  assert.match(fx.blockerMessage(fx.requiredBlockers(missingAll)) ?? "", /date, venue and title/);

  // Undoing a resolved required blocker re-engages the gate.
  const undone = fx.undoCorrection(resolvedHack, "venue");
  assert.deepEqual(fx.requiredBlockers(undone).map((q) => q.factId), ["venue"]);

  // PALE_HOURS retains a valid dateISO and venue alongside its date alternatives question.
  const pale = newStub(structuredClone(PALE_HOURS), "pale-gate");
  assert.deepEqual(fx.requiredBlockers(pale), []);
  assert.deepEqual(fx.openQuestions(pale).map((q) => q.factId), ["date"]);
});

test("peer answers only resolve the displayed pending or unsure fact", () => {
  for (const id of ["title", "date", "venue"]) {
    const event = structuredClone(PALE_HOURS);
    event.facts = event.facts.filter(f => f.id !== id);
    const value = id === "title" ? "The Pale Hours Glasgow" : id === "date" ? "2026-10-10" : "The Hall";
    if (id === "title") event.title = value;
    if (id === "date") event.dateISO = value;
    if (id === "venue") event.venue = value;
    event.facts.push({ id, value, label: value, source: "URL guess", confidence: 0, provenance: "pending" });
    const pending = newStub(event, `pending-${id}`);
    const replacement = id === "date" ? "2026-10-11" : "Another answer";
    const answered = fx.applyCorrection(pending, { factId: id, value: replacement, id: `answer-${id}` });
    const merged = mergePeerStub({ ...pending, updatedAt: 2 }, { ...answered, updatedAt: 1 });
    assert.ok(fx.openQuestions(merged).some(q => q.factId === id && q.required));
    assert.ok(fx.requiredBlockers(merged).some(q => q.factId === id));
    assert.match(fx.blockerMessage(fx.requiredBlockers(merged)), /remixing art or printing/);
    const winningAnswer = mergePeerStub({ ...answered, updatedAt: 2 }, { ...pending, updatedAt: 1 });
    assert.ok(!fx.requiredBlockers(winningAnswer).some(q => q.factId === id));
    const resolved = fx.applyCorrection(merged, { factId: id, value, id: `confirm-${id}` });
    assert.ok(!fx.requiredBlockers(resolved).some(q => q.factId === id));

    // An answer with the same value but a different displayed label is stale too.
    const row = answered.event.facts.find(f => f.id === id);
    const differentLabel = { ...answered, event: { ...answered.event, facts: answered.event.facts.map(f => f === row ? { ...f, label: "stale label", provenance: "pending" } : f) } };
    assert.notEqual(fx.factGroup(differentLabel, differentLabel.event.facts.find(f => f.id === id)), "corrected");
    assert.ok(fx.requiredBlockers(differentLabel).some(q => q.factId === id));
    const unsure = { ...pending, event: { ...pending.event, facts: pending.event.facts.map(f => f.id === id ? { ...f, provenance: "simulated", confidence: 0.4 } : f) } };
    const unsureAnswer = fx.applyCorrection(unsure, { factId: id, value: replacement, id: `unsure-${id}` });
    const unsureMerge = mergePeerStub({ ...unsure, updatedAt: 2 }, { ...unsureAnswer, updatedAt: 1 });
    assert.ok(fx.openQuestions(unsureMerge).some(q => q.factId === id));
  }
});

test("verify:product --suite research-review --mode fixture aliases review and passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "gt05-research-review-"));
  try {
    const res = spawnSync(
      process.execPath,
      ["scripts/verify-product.mjs", "--suite", "research-review", "--mode", "fixture", "--evidence-dir", dir],
      { cwd: process.cwd(), encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /review \(fixture\):/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const compileComponent = (relPath) =>
  ts.transpileModule(readFileSync(new URL(relPath, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;

const jsx = (type, props) => ({ type, props });
const primitives = new Proxy({}, { get: (_, name) => (name === "ui" ? {} : name) });

function createHookHost() {
  let index = 0;
  let dirty = false;
  const cells = [];
  const effects = [];
  const react = {
    useState(initial) {
      const i = index++;
      if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], (next) => { cells[i] = typeof next === "function" ? next(cells[i]) : next; dirty = true; }];
    },
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useMemo(fn) { return fn(); },
    useEffect(fn, deps) {
      const i = index++;
      const prev = cells[i];
      if (!prev || !deps || deps.some((v, j) => prev.deps?.[j] !== v)) {
        effects.push(() => { prev?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; });
      }
    },
  };
  const renderWith = (fn) => {
    let tree;
    do {
      dirty = false;
      index = 0;
      tree = fn();
      effects.splice(0).forEach((eff) => eff());
    } while (dirty);
    return tree;
  };
  return { react, renderWith };
}

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (!node || typeof node !== "object") return [];
  return [node, ...descendants(node.props?.children)];
}

test("AgentNotes gates the art remix note on requiredBlockers and unlocks once resolved", () => {
  const { react, renderWith } = createHookHost();
  const starts = [];
  const exported = {};
  const modules = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "../facts/corrections": fx,
    "../facts/identity": identity,
    "../facts/inclusion": inclusion,
    "../types": types,
    "../generation/useGeneration": { useGenerationOp: () => undefined },
    "../generation/producers": { remixProducer: (...args) => () => args },
    "@/customer/studio/stub/editions": { EDITION_META: { first: { label: "first" } } },
    "@/customer/studio/feedback": { haptic() {}, play() {} },
    "@/customer/desk/Desk": primitives,
    "@/customer/desk/icons": primitives,
    "../editor/ops": { toggleKept: (s) => s },
    "../facts/FactsReview": { FactQuestion: "FactQuestion" },
  };
  vm.runInNewContext(compileComponent("../src/customer/studio/agent/AgentNotes.tsx"), {
    exports: exported,
    require: (name) => (name.endsWith(".css") ? { default: {} } : modules[name] ?? primitives),
    window: { setTimeout: () => 0 },
  });

  const hack = newStub(structuredClone(NEATHACK), "nh-notes");
  const generation = { start: (req) => { starts.push(req); return Promise.resolve({ started: true, op: { phase: "applied" } }); } };

  const blockedTree = renderWith(() => exported.AgentNotes({
    stub: hack,
    onChange() {},
    generation,
    onAsk() {},
    onShowBack() {},
    variant: "pin",
    skipQuestions: true,
  }));
  const findNoteCard = (tree) => descendants(tree).find((n) => typeof n.type === "function" && n.type.name === "NoteCard");
  let card = findNoteCard(blockedTree);
  assert.ok(card, "expected NoteCard in AgentNotes");
  // Step to the "art" note via Next button
  for (let steps = 0; steps < 6 && card.props.note.id !== "art"; steps++) {
    card.props.nav.next();
    const nextTree = renderWith(() => exported.AgentNotes({
      stub: hack,
      onChange() {},
      generation,
      onAsk() {},
      onShowBack() {},
      variant: "pin",
      skipQuestions: true,
    }));
    card = findNoteCard(nextTree);
  }
  assert.equal(card.props.note.id, "art");
  const moodier = card.props.note.answers.find((a) => a.label === "Make it moodier");
  assert.equal(moodier.disabled, true);
  moodier.run();
  assert.equal(starts.length, 0, "blocked remix() must not call generation.start");

  const resolved = fx.applyCorrection(hack, { factId: "venue", value: "Online" });
  const unblockedTree = renderWith(() => exported.AgentNotes({
    stub: resolved,
    onChange() {},
    generation,
    onAsk() {},
    onShowBack() {},
    variant: "pin",
    skipQuestions: true,
  }));
  const unblockedCard = findNoteCard(unblockedTree);
  assert.equal(unblockedCard.props.note.id, "art");
  const moodierReady = unblockedCard.props.note.answers.find((a) => a.label === "Make it moodier");
  assert.equal(moodierReady.disabled, false);
  moodierReady.run();
  assert.equal(starts.length, 1);
});

test("CheckoutClient gates Pay and Add to cart on requiredBlockers until resolved", () => {
  const { react, renderWith } = createHookHost();
  const orders = [];
  const cartAdds = [];
  let currentStub = newStub(structuredClone(NEATHACK), "nh-co");
  const exported = {};
  const modules = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@/customer/desk/Desk": primitives,
    "@/customer/studio/stub/StubView": primitives,
    "@/customer/studio/editor/MaterialFrame": primitives,
    "@/customer/studio/editor/MaterialPicker": primitives,
    "@/customer/studio/feedback": { haptic() {}, play() {} },
    "@/customer/studio/store": { getStub: () => currentStub, upsertStub: () => true },
    "@/customer/studio/types": types,
    "@/customer/pages/ui": primitives,
    "@/customer/pages/share": { formatDate: (d) => d ?? "" },
    "@/customer/account/Receipt": { ...primitives, useReceiptEmail: () => ({ email: "a@example.test", signedIn: true, problem: "" }), askToSignIn: () => false },
    "@/customer/account/useOrderFlow": { useOrderFlow: () => ({ placed: null, progress: {}, place: (draft) => orders.push(draft), retry() {} }) },
    "@/customer/pages/commerce": commerce,
    "@/customer/pages/capabilities": capabilities,
    "@/customer/cart/cartStore": { addToCartAndFly: (...args) => cartAdds.push(args) },
    "@/customer/pages/useMounted": { useMounted: () => true, nowMs: () => Date.now() },
    "@/customer/flows/events": { flow() {}, major: (n) => n / 100, variantId: (...v) => v.join("_") },
    "@/customer/studio/facts/corrections": fx,
  };
  vm.runInNewContext(compileComponent("../src/app/checkout/[id]/CheckoutClient.tsx"), {
    exports: exported,
    require: (name) => (name.endsWith(".css") ? { default: {} } : modules[name] ?? primitives),
    window: { setInterval, clearInterval },
    document: { getElementById: () => ({ focus() {} }) },
    setInterval: () => 0,
    clearInterval: () => {},
  });

  const blockedTree = renderWith(() => exported.default({ id: currentStub.id }));
  const payBtn = descendants(blockedTree).find((n) => n.type === "Stamp");
  const cartBtn = descendants(blockedTree).find((n) => n.type === "PaperButton" && n.props.children === "Add to cart");
  assert.equal(payBtn.props.disabled, true);
  assert.equal(cartBtn.props.disabled, true);
  payBtn.props.onClick();
  cartBtn.props.onClick({ currentTarget: null });
  assert.equal(orders.length, 0);
  assert.equal(cartAdds.length, 0);
  assert.ok(descendants(blockedTree).some((n) => n.type === "PaperLink" && n.props.href === `/studio/${currentStub.id}`));

  const resolvedHost = createHookHost();
  currentStub = fx.applyCorrection(currentStub, { factId: "venue", value: "Online" });
  const modules2 = { ...modules, react: resolvedHost.react };
  const exported2 = {};
  vm.runInNewContext(compileComponent("../src/app/checkout/[id]/CheckoutClient.tsx"), {
    exports: exported2,
    require: (name) => (name.endsWith(".css") ? { default: {} } : modules2[name] ?? primitives),
    window: { setInterval, clearInterval },
    document: { getElementById: () => ({ focus() {} }) },
    setInterval: () => 0,
    clearInterval: () => {},
  });
  const readyTree = resolvedHost.renderWith(() => exported2.default({ id: currentStub.id }));
  const readyPay = descendants(readyTree).find((n) => n.type === "Stamp");
  const readyCart = descendants(readyTree).find((n) => n.type === "PaperButton" && n.props.children === "Add to cart");
  assert.equal(readyPay.props.disabled, false);
  assert.equal(readyCart.props.disabled, false);
  readyCart.props.onClick({ currentTarget: null });
  assert.equal(cartAdds.length, 1);
  readyPay.props.onClick();
  assert.equal(orders.length, 1);
});
