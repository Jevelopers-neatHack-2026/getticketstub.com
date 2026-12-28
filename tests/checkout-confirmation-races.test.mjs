import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import "./analytics-hooks.mjs";

const commerce = await import("../src/customer/pages/commerce.ts");
const capabilities = await import("../src/customer/pages/capabilities.ts");
const types = await import("../src/customer/studio/types.ts");
const { PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");
const fx = await import("../src/customer/studio/facts/corrections.ts");
const source = ts.transpileModule(readFileSync(new URL("../src/app/checkout/[id]/CheckoutClient.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const descendants = (n) => Array.isArray(n) ? n.flatMap(descendants) : !n || typeof n !== "object" ? [] : [n, ...descendants(n.props?.children)];
const text = (n) => typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(text).join("") : n?.props ? text(n.props.children) : "";

async function setup({ serverAuthIds = [], digitalApproval = false, realFlow = false, authorizationReply, standingReply } = {}) {
  let index = 0, dirty = false, now = realFlow ? Date.now() : Date.parse("2026-10-25T00:00:00Z"), interval, unmounted = false, writesAfterUnmount = 0;
  const cells = [], effects = [], requests = [], revocations = [], orders = [];
  let signedIn = true;
  const react = {
    useState(initial) { const i = index++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial; return [cells[i], (v) => { if (unmounted) writesAfterUnmount++; cells[i] = typeof v === "function" ? v(cells[i]) : v; dirty = true; }]; },
    useRef(initial) { const i = index++; return cells[i] ??= { current: initial }; },
    useMemo(fn) { return fn(); },
    useEffect(fn, deps) { const i = index++, prev = cells[i]; if (!prev || !deps || deps.some((v, j) => prev.deps?.[j] !== v)) effects.push(() => { prev?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); },
  };
  const stub = newStub(structuredClone(PALE_HOURS), "race-stub"); stub.material = "print"; stub.finish = "matte";
  const size = commerce.defaultSize(stub);
  const approval = { status: "active", approval: { id: "approval", purpose: "print.compose", binding: { versionId: stub.currentVersionId, composition: { edition: types.currentVersion(stub).edition, material: "print", finish: "matte", size } } } };
  const approvals = [approval];
  if (digitalApproval) {
    const digital = structuredClone(approval);
    digital.approval.id = "digital-approval";
    digital.approval.binding.composition.material = "digital";
    digital.approval.binding.composition.size = commerce.defaultSize(stub, "digital");
    approvals.push(digital);
  }
  const q = commerce.quote(stub.material, stub.finish, size);
  const serverBound = { authorizationId: "server-auth", actionId: "server-action", orderRef: "server-order", token: "fixture",
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), stubId: stub.id,
    versionId: stub.currentVersionId, material: stub.material, finish: stub.finish, size, quantity: 1,
    quoteId: q.quoteId, amountMinor: q.totalMinor, currency: q.currency, capabilityVersion: q.capabilityVersion,
    destination: commerce.buildOrderDestination(stub.id, stub.material, stub.finish, size), designGrantId: approval.approval.id, provider: "sandbox" };
  const serverViews = serverAuthIds.map((id) => ({
    status: "active", authorization: { id }, bound: { ...serverBound, authorizationId: id },
  }));
  let standing = { approvals, authorizations: serverViews };
  const primitives = new Proxy({}, { get: (_, name) => name === "ui" ? {} : name });
  const jsx = (type, props) => ({ type, props });
  const flow = { placed: null, progress: {}, retry() {}, resetAttempt() {}, place: (...args) => orders.push(args), authorize: (args) => { const d = deferred(); requests.push({ ...d, args }); return d.promise; } };
  const modules = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@/customer/desk/Desk": primitives, "@/customer/pages/ui": primitives,
    "@/customer/studio/editor/MaterialPicker": { ...primitives, pickMaterial: (s, material) => ({ ...s, material }), pickFinish: (s, finish) => ({ ...s, finish }) },
    "@/customer/studio/store": { getStub: () => stub, upsertStub() {} }, "@/customer/studio/types": types,
    "@/customer/studio/facts/corrections": fx, "@/customer/pages/commerce": commerce, "@/customer/pages/capabilities": capabilities,
    "@/customer/pages/share": { formatDate: () => "" }, "@/customer/studio/feedback": { haptic() {} },
    "@/customer/cart/cartStore": { addToCartAndFly() {} }, "@/customer/pages/useMounted": { useMounted: () => true, nowMs: () => now },
    "@/customer/flows/events": { flow() {}, major: (n) => n / 100, variantId: (...v) => v.join("_") },
    "@/customer/account/Receipt": { ...primitives, useReceiptEmail: () => ({ email: "owner@example.test", signedIn, savingOff: false, problem: "" }), askToSignIn() {} },
    "@/customer/account/useOrderFlow": { useOrderFlow: () => flow, fetchOrderStanding: async () => { if (standingReply) await standingReply.promise; return standing; }, toBoundAuthorization: (view) => view.bound,
      revokeOrderConfirmation: (...args) => { const d = deferred(); revocations.push({ ...d, args }); return d.promise; } },
  };
  const issued = [], posted = [];
  if (realFlow) {
    let sequence = 0;
    class ApiError extends Error { constructor(code, message) { super(message); this.code = code; } }
    const flowExports = {};
    const flowSource = ts.transpileModule(readFileSync(new URL("../src/customer/account/useOrderFlow.ts", import.meta.url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const flowModules = {
      react,
      "@/customer/feedback-messages/messages": { codeOf: (e) => e.code, messageFor: () => ({ message: "failed" }) },
      "@/customer/feedback-messages/progress": { useProgress: () => ({ state: {}, run: async (fn) => { try { return await fn(); } catch { return undefined; } } }) },
      "@/customer/pages/commerce": { ...commerce, addOrderStored: (draft) => ({ order: { ...draft, id: "local" }, stored: true }), dropOrder() {} },
      "@/customer/flows/events": { flow() {}, count: (n) => n, errorCode: () => "error" },
      "./api": { ApiError },
      "./saving": { isSavingOff: () => false, markSavingOff() {} },
      "./orders": { newAttemptId: () => `attempt_${++sequence}`, isPayable: () => false, goToCheckout: () => false, reportOrder() {} },
    };
    const fetchFlow = async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === "/api/order-authorizations") {
        issued.push(body);
        const reply = Array.isArray(authorizationReply) ? authorizationReply.shift() : authorizationReply;
        if (reply && await reply.promise === "deny") {
          return { ok: false, status: 403, json: async () => ({ error: { code: "authorization_invalid", message: "Pay denied" } }) };
        }
        const a = { id: `auth-${issued.length}`, actionId: "action", provider: body.provider,
          issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(),
          project: { id: body.stubId }, terms: { orderRef: body.orderRef, options: { material: "print", finish: "matte", size, quantity: 1 },
            quote: body.quote, destination: body.destination, design: { versionId: body.expectedVersionId },
            approvalId: body.approvalId, capabilityVersion: q.capabilityVersion } };
        return { ok: true, json: async () => ({ status: "active", token: "token", authorization: a }) };
      }
      if (path === "/api/orders") {
        posted.push(body);
        return { ok: true, json: async () => ({ order: { ...body.order, id: "server" } }) };
      }
      throw new Error(`unexpected request ${path}`);
    };
    vm.runInNewContext(flowSource, { exports: flowExports, require: (name) => flowModules[name] ?? {}, fetch: fetchFlow });
    modules["@/customer/account/useOrderFlow"].useOrderFlow = flowExports.useOrderFlow;
  }
  const exported = {};
  vm.runInNewContext(source, { exports: exported, require: (name) => name.endsWith(".css") ? { default: {} } : modules[name] ?? primitives,
    fetch() {}, Date: Object.assign(function (...args) { return args.length ? new Date(...args) : new Date(now); }, { now: () => now, parse: Date.parse, UTC: Date.UTC }),
    setInterval: (fn) => { interval = fn; return 1; }, clearInterval() {}, document: { getElementById: () => null } });
  let id = stub.id;
  function render() { let tree; do { dirty = false; index = 0; tree = exported.default({ id }); effects.splice(0).forEach((f) => f()); } while (dirty); return tree; }
  render(); await Promise.resolve(); render();
  function find(predicate) { return descendants(render()).find(predicate); }
  function button(label) { return find((n) => (n.type === "PaperButton" || n.type === "TearLink") && text(n).includes(label)); }
  function confirm() { return button("Confirm & authorize order").props.onClick(); }
  function complete(req, name) { const a = req.args; req.resolve({ ok: true, authorization: { authorizationId: name, actionId: name, orderRef: name, token: "fixture", issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), stubId: a.stubId, versionId: a.expectedVersionId, material: a.material, finish: a.finish, size: a.size, quantity: a.quantity, quoteId: a.quote.id, amountMinor: a.quote.amountMinor, currency: a.quote.currency, capabilityVersion: a.capabilityVersion, destination: a.destination, designGrantId: a.approvalId, provider: a.provider } }); }
  return { render, find, button, confirm, complete, requests, revocations, orders, issued, posted,
    change(material) { find((n) => n.type === "PunchTabs" && n.props.label === "Material").props.onChange(material); render(); },
    advance(ms, tick = true) { now += ms; if (tick) interval(); render(); },
    setId(value) { id = value; render(); },
    setSignedIn(value) { signedIn = value; render(); },
    async signInAgain(approvalId) {
      this.setSignedIn(false);
      const current = structuredClone(approval);
      current.approval.id = approvalId;
      standing = approvalId ? { approvals: [current], authorizations: [] } : { approvals: null, authorizations: null };
      this.setSignedIn(true);
      await Promise.resolve();
      render();
    },
    unmount() { unmounted = true; for (const c of cells) c?.cleanup?.(); },
    writesAfterUnmount: () => writesAfterUnmount,
  };
}
const active = (env) => env.find((n) => n.props?.["data-order-auth-status"] === "active");
const pageText = (env) => text(env.render());

test("normal confirmation and revocation update the current quote", async () => {
  const e = await setup(); const pending = e.confirm(); e.complete(e.requests[0], "first"); await pending;
  assert.ok(active(e)); assert.match(pageText(e), /Ready to place/);
  const revoke = e.button("Revoke confirmation").props.onClick(); e.revocations[0].resolve(); await revoke;
  assert.equal(active(e), undefined); assert.match(pageText(e), /Order confirmation revoked/); assert.equal(e.orders.length, 0);
});

test("late success after changing away and back cannot announce or apply confirmation", async () => {
  const e = await setup(); const pending = e.confirm(); e.change("digital"); e.change("print"); e.complete(e.requests[0], "old"); await pending;
  assert.equal(active(e), undefined); assert.doesNotMatch(pageText(e), /Ready to place/); assert.equal(e.orders.length, 0);
});

test("older failure cannot clear a newer confirmation", async () => {
  const e = await setup(); const old = e.confirm(); e.change("digital"); e.change("print"); const newer = e.confirm(); e.complete(e.requests[1], "new"); await newer;
  e.requests[0].resolve({ ok: false, message: "old failure" }); await old;
  assert.match(text(active(e)), /new/); assert.doesNotMatch(pageText(e), /old failure/);
});

test("older revocation cannot clear a newer confirmation", async () => {
  const e = await setup(); const first = e.confirm(); e.complete(e.requests[0], "first"); await first;
  const revoke = e.button("Revoke confirmation").props.onClick(); e.change("digital"); e.change("print"); const newer = e.confirm(); e.complete(e.requests[1], "new"); await newer;
  e.revocations[0].resolve(); await revoke; assert.match(text(active(e)), /new/); assert.doesNotMatch(pageText(e), /confirmation revoked/);
  assert.equal(e.find((n) => n.type === "Stamp").props.disabled, false);
  e.find((n) => n.type === "Stamp").props.onClick(); assert.equal(e.orders.length, 1);
});

test("expiry before the clock tick, stub changes and unmount discard pending replies", async () => {
  for (const condition of ["expiry", "stub", "unmount"]) {
    const e = await setup(); const pending = e.confirm();
    if (condition === "expiry") e.advance(900001, false); else if (condition === "stub") e.setId("another-stub"); else e.unmount();
    e.complete(e.requests[0], "late"); await pending;
    if (condition !== "unmount") { assert.equal(active(e), undefined, condition); assert.doesNotMatch(pageText(e), /Ready to place/, condition); }
    else assert.equal(e.writesAfterUnmount(), 0);
  }
});


test("a newer attempt on the same quote wins and a mismatched response is never announced", async () => {
  const e = await setup(); const old = e.confirm(); const newer = e.confirm();
  e.complete(e.requests[1], "new"); await newer; e.complete(e.requests[0], "old"); await old;
  assert.match(text(active(e)), /new/);
  const f = await setup(); const pending = f.confirm(); f.requests[0].args.quote.id = "different"; f.complete(f.requests[0], "mismatch"); await pending;
  assert.equal(active(f), undefined); assert.doesNotMatch(pageText(f), /Ready to place/);
});

test("late revoke failure does not overwrite the newer confirmation", async () => {
  const e = await setup(); const first = e.confirm(); e.complete(e.requests[0], "first"); await first;
  const revoke = e.button("Revoke confirmation").props.onClick(); e.change("digital"); e.change("print");
  const newer = e.confirm(); e.complete(e.requests[1], "new"); await newer; e.revocations[0].reject(new Error("offline")); await revoke;
  assert.match(text(active(e)), /new/); assert.doesNotMatch(pageText(e), /couldn't revoke/);
});

test("refresh after expiry invalidates the old confirmation even when the terms match", async () => {
  const e = await setup(); const old = e.confirm(); e.advance(900001);
  e.button("Refresh the quote").props.onClick(); e.render();
  const newer = e.confirm(); e.complete(e.requests[1], "new"); await newer;
  e.complete(e.requests[0], "old"); await old; assert.match(text(active(e)), /new/);
});

test("revoke failure on the current quote reports the failure and keeps confirmation", async () => {
  const e = await setup(); const pending = e.confirm(); e.complete(e.requests[0], "first"); await pending;
  const revoke = e.button("Revoke confirmation").props.onClick(); e.revocations[0].reject(new Error("offline")); await revoke;
  assert.match(text(active(e)), /first/); assert.match(pageText(e), /couldn't revoke/); assert.equal(e.orders.length, 0);
});


test("successful stale revocation removes a server-loaded confirmation after returning to its quote", async () => {
  const e = await setup({ serverAuthIds: ["server-auth"] });
  assert.match(text(active(e)), /server-auth/);
  const revoke = e.button("Revoke confirmation").props.onClick();
  e.change("digital"); e.revocations[0].resolve(); await revoke; e.change("print");
  assert.equal(active(e), undefined);
  assert.doesNotMatch(pageText(e), /Order confirmation revoked/);
  const pay = e.find((n) => n.type === "Stamp");
  assert.equal(pay.props.disabled, true);
  pay.props.onClick();
  assert.equal(e.orders.length, 0);
  const fresh = e.confirm(); e.complete(e.requests[0], "fresh"); await fresh;
  assert.equal(e.find((n) => n.type === "Stamp").props.disabled, false);
  e.find((n) => n.type === "Stamp").props.onClick();
  assert.equal(e.orders.length, 1);
  assert.equal(e.orders[0][2].existing.authorizationId, "fresh");
});

test("confirming another approved quote leaves the revoked quote blocked", async () => {
  const e = await setup({ serverAuthIds: ["server-auth"], digitalApproval: true });
  const revoke = e.button("Revoke confirmation").props.onClick();
  e.revocations[0].resolve();
  await revoke;
  e.change("digital");
  assert.equal(e.find((n) => n.type === "Stamp").props.disabled, false);
  const confirm = e.confirm();
  e.complete(e.requests[0], "digital-auth");
  await confirm;
  assert.match(text(active(e)), /digital-auth/);
  e.change("print");
  const pay = e.find((n) => n.type === "Stamp");
  assert.equal(pay.props.disabled, true);
  pay.props.onClick();
  assert.equal(e.orders.length, 0);
});

test("an older cached confirmation cannot substitute for explicit reconfirmation", async () => {
  const e = await setup({ serverAuthIds: ["server-auth", "older-server-auth"] });
  assert.match(text(active(e)), /server-auth/);
  const revoke = e.button("Revoke confirmation").props.onClick();
  e.revocations[0].resolve();
  await revoke;
  assert.equal(active(e), undefined);
  assert.ok(e.button("Confirm & authorize order"));
  const pay = e.find((n) => n.type === "Stamp");
  assert.equal(pay.props.disabled, true);
  pay.props.onClick();
  assert.equal(e.orders.length, 0);
});

test("duplicate revocations for the same confirmation are coalesced", async () => {
  const e = await setup(); const pending = e.confirm(); e.complete(e.requests[0], "first"); await pending;
  const click = e.button("Revoke confirmation").props.onClick;
  const first = click(); const second = click();
  assert.equal(e.revocations.length, 1);
  e.revocations[0].resolve(); await Promise.all([first, second]);
  assert.equal(active(e), undefined); assert.match(pageText(e), /Order confirmation revoked/);
  assert.doesNotMatch(pageText(e), /couldn't revoke/);
});


test("a pending revocation hides the ready notice on sign-out and after success", async () => {
  const e = await setup(); const confirmation = e.confirm(); e.complete(e.requests[0], "first"); await confirmation;
  assert.match(pageText(e), /Ready to place/);
  const revoke = e.button("Revoke confirmation").props.onClick();
  e.setSignedIn(false);
  assert.doesNotMatch(pageText(e), /Ready to place/);
  e.revocations[0].resolve(); await revoke;
  assert.doesNotMatch(pageText(e), /Ready to place/);
  e.setSignedIn(true);
  assert.equal(active(e), undefined);
  assert.doesNotMatch(pageText(e), /Ready to place/);
  const fresh = e.confirm(); e.complete(e.requests[1], "fresh"); await fresh;
  assert.match(text(active(e)), /fresh/);
  assert.match(pageText(e), /Ready to place/);
});

test("signing back in after a failed stale revocation shows the still valid notice", async () => {
  const e = await setup(); const confirmation = e.confirm(); e.complete(e.requests[0], "first"); await confirmation;
  const revoke = e.button("Revoke confirmation").props.onClick();
  e.setSignedIn(false);
  assert.doesNotMatch(pageText(e), /Ready to place/);
  e.revocations[0].reject(new Error("offline")); await revoke;
  e.setSignedIn(true);
  assert.match(text(active(e)), /first/);
  assert.match(pageText(e), /Ready to place/);
});

for (const recovery of ["independent approval", "fresh confirmation"]) {
  test(`failed standing reads keep a revoked quote blocked until ${recovery}`, async () => {
    const e = await setup({ serverAuthIds: ["server-auth"] });
    const revoke = e.button("Revoke confirmation").props.onClick();
    e.revocations[0].resolve();
    await revoke;
    assert.match(pageText(e), /No order will be placed until you confirm again/);
    await e.signInAgain();
    const pay = () => e.find((n) => n.type === "Stamp").props;
    const blocked = pay();
    blocked.onClick();
    assert.deepEqual([blocked.disabled, e.orders.length], [true, 0]);

    const independent = recovery === "independent approval";
    const approvalId = independent ? "replacement" : "approval";
    await e.signInAgain(approvalId);
    if (!independent) {
      assert.equal(pay().disabled, true);
      const pending = e.confirm();
      e.complete(e.requests[0], "fresh");
      await pending;
    }
    assert.equal(pay().disabled, false);
    assert.doesNotMatch(pageText(e), /Order confirmation revoked|No order will be placed until you confirm again/);
    pay().onClick();
    assert.equal(e.orders.length, 1);
    assert.equal(e.orders[0][2].approvalId, approvalId);
    if (!independent) assert.equal(e.orders[0][2].existing.authorizationId, "fresh");
  });
}


test("stale successful revocation frees the revoked attempt before replacement approval pays", async () => {
  const e = await setup({ realFlow: true });
  await e.confirm();
  const revoke = e.button("Revoke confirmation").props.onClick();
  e.setSignedIn(false);
  e.revocations[0].resolve();
  await revoke;
  await e.signInAgain("replacement");
  assert.equal(e.find((n) => n.type === "Stamp").props.disabled, false);
  e.find((n) => n.type === "Stamp").props.onClick();
  for (let i = 0; i < 20 && !e.posted.length; i++) await Promise.resolve();
  assert.equal(e.issued.length, 2);
  assert.equal(e.issued[1].approvalId, "replacement");
  assert.notEqual(e.issued[1].idempotencyKey, e.issued[0].idempotencyKey);
  assert.equal(e.posted.length, 1);
  assert.equal(e.posted[0].orderAuthorization.authorizationId, "auth-2");
});

test("a stale revocation does not reset a newer confirmation's attempt", async () => {
  const e = await setup({ realFlow: true });
  await e.confirm();
  const revoke = e.button("Revoke confirmation").props.onClick();
  e.change("digital"); e.change("print");
  await e.confirm();
  e.revocations[0].resolve(); await revoke;
  e.find((n) => n.type === "Stamp").props.onClick();
  for (let i = 0; i < 20 && !e.posted.length; i++) await Promise.resolve();
  assert.equal(e.issued.length, 2);
  assert.equal(e.posted.length, 1);
  assert.equal(e.posted[0].attemptId, e.issued[1].orderRef.slice(4));
  assert.equal(e.posted[0].orderAuthorization.authorizationId, "auth-2");
});

for (const condition of ["material", "expiry", "unmount", "denial", "expired denial", "current denial"]) {
  test(`Pay checks the current quote after authorization resolves (${condition})`, async () => {
    const authorizationReply = deferred();
    const e = await setup({ realFlow: true, authorizationReply });
    const pay = () => e.find((n) => n.type === "Stamp");
    pay().props.onClick();
    assert.equal(e.issued.length, 1);
    if (condition === "material" || condition === "denial") e.change("digital");
    if (condition === "expiry" || condition === "expired denial") e.advance(900000, false);
    if (condition === "unmount") e.unmount();
    authorizationReply.resolve(condition.includes("denial") ? "deny" : "allow");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(e.posted.length, 0);
    if (condition === "unmount") return;
    assert.ok(pay(), "checkout must remain unpaid");
    assert.equal(active(e), undefined);
    assert.equal(pageText(e).includes("Pay denied"), condition === "current denial");
  });
}

for (const changed of [true, false]) {
  test(`Pay waiting for approval data respects the initiating quote (changed=${changed})`, async () => {
    const standingReply = deferred();
    const e = await setup({ realFlow: true, standingReply });
    e.find((n) => n.type === "Stamp").props.onClick();
    if (changed) e.change("digital");
    standingReply.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(e.issued.length, changed ? 0 : 1);
    assert.equal(e.posted.length, changed ? 0 : 1);
  });
}

test("Pay after a change of approval starts a fresh attempt", async () => {
  const authorizationReply = deferred();
  const e = await setup({ realFlow: true, authorizationReply });
  const pay = () => e.find((n) => n.type === "Stamp").props.onClick();
  pay();
  await e.signInAgain("replacement");
  authorizationReply.resolve("allow");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(e.posted.length, 0);
  pay();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(e.posted.length, 1);
  assert.equal(e.issued[1].approvalId, "replacement");
  assert.notEqual(e.issued[1].idempotencyKey, e.issued[0].idempotencyKey);
});

test("an older Pay reply cannot release a newer request sharing its attempt key", async () => {
  const first = deferred(), second = deferred();
  const e = await setup({ realFlow: true, authorizationReply: [first, second] });
  const pay = () => e.find((n) => n.type === "Stamp");
  const click = pay().props.onClick;
  click();
  click();
  assert.equal(e.issued[0].idempotencyKey, e.issued[1].idempotencyKey);
  first.resolve("deny");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pay().props.disabled, true);
  assert.doesNotMatch(pageText(e), /Pay denied/);
  second.resolve("allow");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(e.posted.length, 1);
  assert.equal(pay(), undefined);
});
