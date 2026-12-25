import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import "./analytics-hooks.mjs";

const fx = await import("../src/customer/studio/facts/corrections.ts");
const commerce = await import("../src/customer/pages/commerce.ts");
const capabilities = await import("../src/customer/pages/capabilities.ts");
const printed = await import("../src/customer/studio/approval/printed.ts");
const retention = await import("../src/customer/studio/versions/retention.ts");
const versions = await import("../src/customer/studio/versions/versions.ts");
const { NEATHACK, PALE_HOURS, newStub } = await import("../src/customer/studio/fixtures.ts");
const types = await import("../src/customer/studio/types.ts");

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

function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  return textOf(node.props?.children);
}

function loadCheckoutModule({
  stub,
  signedIn = false,
  savingOff = false,
  approvalsResponse = [],
  orders = [],
  cartAdds = [],
} = {}) {
  const { react, renderWith } = createHookHost();
  const listeners = new Map();
  let currentStub = stub;
  const exported = {};
  const modules = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@/customer/desk/Desk": primitives,
    "@/customer/studio/stub/StubView": primitives,
    "@/customer/studio/editor/MaterialFrame": primitives,
    "@/customer/studio/editor/MaterialPicker": {
      ...primitives,
      pickMaterial: (s, m) => ({ ...s, material: m }),
      pickFinish: (s, f) => ({ ...s, finish: f }),
    },
    "@/customer/studio/feedback": { haptic() {}, play() {} },
    "@/customer/studio/store": { getStub: () => currentStub, upsertStub: () => true },
    "@/customer/studio/types": types,
    "@/customer/pages/ui": primitives,
    "@/customer/pages/share": { formatDate: (d) => d ?? "" },
    "@/customer/account/Receipt": {
      ...primitives,
      useReceiptEmail: () => ({ status: signedIn ? "in" : "out", savingOff, email: signedIn ? "owner@example.test" : "", signedIn, problem: "" }),
      askToSignIn: () => false,
    },
    "@/customer/account/api": {
      api: {
        approvals: () =>
          approvalsResponse instanceof Error
            ? Promise.reject(approvalsResponse)
            : Promise.resolve(approvalsResponse),
      },
    },
    "@/customer/account/sync": { WALL_SYNCED: "ticketstub:wall-synced" },
    "@/customer/account/useOrderFlow": {
      useOrderFlow: () => ({ placed: null, progress: {}, place: (draft) => orders.push(draft), retry() {} }),
    },
    "@/customer/studio/approval/printed": printed,
    "@/customer/studio/versions/retention": retention,
    "@/customer/studio/versions/versions": versions,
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
    window: {
      setInterval: () => 0,
      clearInterval: () => {},
      addEventListener: (k, fn) => listeners.set(k, fn),
      removeEventListener: (k) => listeners.delete(k),
    },
    document: { getElementById: () => ({ focus() {} }) },
    setInterval: () => 0,
    clearInterval: () => {},
  });
  return {
    exported,
    render: () => renderWith(() => exported.default({ id: currentStub.id })),
    setStub: (next) => { currentStub = next; },
  };
}

function loadDownloadModule({
  renderStubPngImpl,
  deliverPngImpl,
  accountStatus = "out",
  onServer = false,
} = {}) {
  const { react, renderWith } = createHookHost();
  const flows = [];
  const events = [];
  const deliveries = [];
  let progressState = { phase: "idle" };
  const exported = {};
  const modules = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@/customer/desk/Desk": primitives,
    "@/customer/feedback-messages/progress": {
      ProgressNote: "ProgressNote",
      useProgress: () => ({
        state: progressState,
        busy: progressState.phase === "sending",
        reset: () => { progressState = { phase: "idle" }; },
        run: async (fn) => {
          progressState = { phase: "sending" };
          try {
            const val = await fn();
            progressState = { phase: "done" };
            return val;
          } catch (e) {
            progressState = { phase: "failed", code: e?.code ?? "unknown" };
            return undefined;
          }
        },
      }),
    },
    "@/customer/feedback-messages/report": { reportEvent: (...args) => events.push(args) },
    "@/customer/account/sync": { isOnServer: () => onServer },
    "@/customer/account/useAccount": { getAccountState: () => ({ status: accountStatus }) },
    "@/customer/flows/events": {
      flow: (...args) => flows.push(args),
      errorCode: (e) => e?.code ?? "unknown",
    },
    "../feedback": { play() {} },
    "../types": types,
    "./exportStub": {
      renderStubPng: renderStubPngImpl ?? (async () => new Blob([SAMPLE_PNG], { type: "image/png" })),
      deliverPng: deliverPngImpl ?? (async (blob, filename) => { deliveries.push({ blob, filename }); return "download"; }),
      stubFileName: (stub, side) => `ticketstub-${stub.id}-${side}.png`,
    },
  };
  vm.runInNewContext(compileComponent("../src/customer/studio/download/DownloadStub.tsx"), {
    exports: exported,
    require: (name) => (name.endsWith(".css") ? { default: {} } : modules[name] ?? primitives),
    crypto: globalThis.crypto,
    Blob: globalThis.Blob,
    Uint8Array: globalThis.Uint8Array,
    Uint32Array: globalThis.Uint32Array,
    DataView: globalThis.DataView,
    ArrayBuffer: globalThis.ArrayBuffer,
    TextEncoder: globalThis.TextEncoder,
  });
  return {
    exported,
    render: (props) => renderWith(() => exported.DownloadStub(props)),
    flows,
    events,
    deliveries,
  };
}

const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const nodeSha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function makeApproval(stub, overrides = {}) {
  const v = types.currentVersion(stub);
  const material = overrides.material ?? stub.material;
  const finish = overrides.finish ?? stub.finish;
  const size = overrides.size ?? commerce.defaultSize(stub, material);
  return {
    approval: {
      id: overrides.id ?? "apr_gt07test1234",
      purpose: overrides.purpose ?? "print.compose",
      issuedAt: "2026-10-12T00:00:00.000Z",
      expiresAt: overrides.expiresAt ?? "2026-10-19T00:00:00.000Z",
      binding: {
        versionId: overrides.versionId ?? v.id,
        composition: {
          edition: overrides.edition ?? v.edition,
          material,
          finish,
          size,
        },
      },
    },
    status: overrides.status ?? "active",
    revokedAt: overrides.revokedAt ?? null,
    summary: overrides.summary !== undefined ? overrides.summary : { printed: printed.printedLines(stub) },
    drift: overrides.drift ?? { version: false, art: false, design: false, facts: false, composition: false },
  };
}

// =============================================================================
// 1. Version hash display formatting (GT-07.1)
// =============================================================================

test("formatVersionIdentity formats selected immutable version #hash and full identifier", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "gt07-ver");
  const { exported } = loadCheckoutModule({ stub });
  const v1 = types.currentVersion(stub);
  const id1 = exported.formatVersionIdentity(stub);
  const expectedHash1 = versions.versionHash(v1);

  assert.equal(id1.versionId, v1.id);
  assert.equal(id1.shortHash, expectedHash1);
  assert.equal(id1.hashLabel, `#${expectedHash1}`);
  assert.equal(id1.edition, v1.edition);
  assert.match(id1.accessibleLabel, new RegExp(`#${expectedHash1}`));
  assert.match(id1.accessibleLabel, new RegExp(v1.id));

  // Switching currentVersionId changes the formatted hash and full identifier.
  const v2 = {
    ...v1,
    id: "gt07-ver-v2",
    parentId: v1.id,
    edition: "letterpress",
    art: { kind: "procedural", seed: 99, provenance: "simulated" },
  };
  const switched = { ...stub, versions: [v1, v2], currentVersionId: v2.id };
  const id2 = exported.formatVersionIdentity(switched);
  assert.equal(id2.versionId, v2.id);
  assert.equal(id2.shortHash, versions.versionHash(v2));
  assert.notEqual(id2.shortHash, id1.shortHash);

  // Empty versions list falls back safely without throwing.
  const empty = exported.formatVersionIdentity({ versions: [], currentVersionId: "missing-v" });
  assert.equal(empty.versionId, "missing-v");
  assert.equal(empty.hashLabel, "#000000");
});

// =============================================================================
// 2. Signed-in print approval status mapping (approved / unapproved / stale)
// =============================================================================

test("resolvePrintApprovalStatus maps signed-out, unapproved, approved, stale, expired, revoked, and option drift", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "gt07-appr");
  const { exported } = loadCheckoutModule({ stub });
  const size = commerce.defaultSize(stub);

  // Signed out -> unapproved, explicitly separate from purchase
  const signedOut = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: false, approvals: null,
  });
  assert.equal(signedOut.status, "unapproved");
  assert.equal(signedOut.label, "Unapproved");
  assert.match(signedOut.detail, /separate from ordering/i);

  // Loading while account check is still in flight -> loading=true without flashing signed-out copy
  const loadingSignedOut = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: false, loading: true, approvals: null,
  });
  assert.equal(loadingSignedOut.status, "unapproved");
  assert.equal(loadingSignedOut.loading, true);
  assert.equal(loadingSignedOut.label, "Checking…");

  // Loading -> loading=true, never falsely claims approved or stale
  const loading = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: true, loading: true, approvals: null,
  });
  assert.equal(loading.status, "unapproved");
  assert.equal(loading.loading, true);

  // Signed in, not synced (null) -> unapproved
  const unsynced = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: true, approvals: null,
  });
  assert.equal(unsynced.status, "unapproved");
  assert.equal(unsynced.synced, false);

  // Signed in, no print.compose approval (only artifact.download) -> unapproved
  const downloadOnly = exported.resolvePrintApprovalStatus({
    stub,
    material: stub.material,
    finish: stub.finish,
    size,
    signedIn: true,
    approvals: [makeApproval(stub, { purpose: "artifact.download" })],
  });
  assert.equal(downloadOnly.status, "unapproved");

  // Exact active print.compose approval -> approved
  const active = makeApproval(stub, { id: "apr_exact999999", material: stub.material, finish: stub.finish, size });
  const approved = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: true, approvals: [active],
  });
  assert.equal(approved.status, "approved");
  assert.equal(approved.label, "Approved");
  assert.equal(approved.approvalId, "apr_exact999999");
  assert.match(approved.detail, /Separate from purchase/i);

  // Changing checkout material, finish, or size drifts from approved composition -> stale
  const changedMaterial = exported.resolvePrintApprovalStatus({
    stub, material: "framed", finish: stub.finish, size: "framed", signedIn: true, approvals: [active],
  });
  assert.equal(changedMaterial.status, "stale");
  assert.equal(changedMaterial.label, "Stale");

  const changedSize = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size: size === "stamp" ? "classic" : "stamp", signedIn: true, approvals: [active],
  });
  assert.equal(changedSize.status, "stale");

  // Changing printed facts locally while server approval still active -> stale
  const editedStub = { ...stub, event: { ...stub.event, venue: "Different Venue" } };
  const changedFacts = exported.resolvePrintApprovalStatus({
    stub: editedStub, material: stub.material, finish: stub.finish, size, signedIn: true, approvals: [active],
  });
  assert.equal(changedFacts.status, "stale");

  // Selecting another version while older version was approved -> stale
  const v2 = { ...types.currentVersion(stub), id: "v2-other" };
  const switchedStub = { ...stub, versions: [...stub.versions, v2], currentVersionId: v2.id };
  const changedVersion = exported.resolvePrintApprovalStatus({
    stub: switchedStub, material: stub.material, finish: stub.finish, size, signedIn: true, approvals: [active],
  });
  assert.equal(changedVersion.status, "stale");

  // Server reports newest approval stale -> stale
  const serverStale = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: true,
    approvals: [makeApproval(stub, { status: "stale" })],
  });
  assert.equal(serverStale.status, "stale");

  // Server reports newest approval expired -> stale
  const serverExpired = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: true,
    approvals: [makeApproval(stub, { status: "expired" })],
  });
  assert.equal(serverExpired.status, "stale");
  assert.match(serverExpired.detail, /expired/i);

  // Unavailable local placeholder art must never show as approved even when server approval is active
  const vCurrent = types.currentVersion(stub);
  const unavailableArtStub = {
    ...stub,
    versions: stub.versions.map((v) => (v.id === vCurrent.id ? { ...v, art: { ...v.art, kind: "procedural", src: undefined, unavailable: true } } : v)),
  };
  const unavailableStatus = exported.resolvePrintApprovalStatus({
    stub: unavailableArtStub, material: stub.material, finish: stub.finish, size, signedIn: true, approvals: [active],
  });
  assert.equal(unavailableStatus.status, "stale");
  assert.match(unavailableStatus.detail, /unavailable|placeholder/i);

  // Server reports newest approval revoked -> unapproved
  const serverRevoked = exported.resolvePrintApprovalStatus({
    stub, material: stub.material, finish: stub.finish, size, signedIn: true,
    approvals: [makeApproval(stub, { status: "revoked", revokedAt: "2026-10-12T01:00:00.000Z" })],
  });
  assert.equal(serverRevoked.status, "unapproved");
  assert.match(serverRevoked.detail, /revoked/i);
});

// =============================================================================
// 3. Digital vs physical delivery mode & quoteId helpers (GT-07.1 / .4)
// =============================================================================

test("describeDeliveryMode separates digital delivery from physical fulfillment across all four tiers", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "gt07-deliv");
  const { exported } = loadCheckoutModule({ stub });

  const digital = exported.describeDeliveryMode("digital");
  assert.equal(digital.mode, "digital");
  assert.equal(digital.badge, "Digital delivery");
  assert.match(digital.summary, /no shipping/i);

  for (const material of ["card", "print", "framed"]) {
    const phys = exported.describeDeliveryMode(material);
    assert.equal(phys.mode, "physical");
    assert.equal(phys.badge, "Physical fulfillment");
    assert.match(phys.summary, /shipping/i);
    if (material === "framed") assert.match(phys.summary, /framed/i);
  }
});

test("formatQuoteId normalizes non-empty quote IDs and omits empty/missing values", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "gt07-qid");
  const { exported } = loadCheckoutModule({ stub });
  const qid = capabilities.quoteIdFor("print", "foil", "classic", 1);

  assert.equal(exported.formatQuoteId(qid), qid);
  assert.equal(exported.formatQuoteId(`  ${qid}  `), qid);
  assert.equal(exported.formatQuoteId(""), null);
  assert.equal(exported.formatQuoteId("   "), null);
  assert.equal(exported.formatQuoteId(null), null);
  assert.equal(exported.formatQuoteId(undefined), null);
});

// =============================================================================
// 4. Rendered CheckoutClient integration (version hash, approval, delivery, quoteId, blockers)
// =============================================================================

test("CheckoutClient renders version #hash, approval status, delivery badge, and authoritative quoteId", async () => {
  const stub = newStub(structuredClone(PALE_HOURS), "gt07-render");
  const orders = [];
  const defaultSz = commerce.defaultSize(stub);
  const expectedHash = versions.versionHash(types.currentVersion(stub));
  const expectedQuoteId = capabilities.quoteIdFor(stub.material, stub.finish, defaultSz, 1);

  const host = loadCheckoutModule({
    stub,
    signedIn: true,
    approvalsResponse: [makeApproval(stub, { id: "apr_live777777", size: defaultSz })],
    orders,
  });

  host.render();
  // Allow api.approvals promise to resolve, then re-render.
  await Promise.resolve();
  await Promise.resolve();
  const tree = host.render();
  const all = descendants(tree);

  const verNode = all.find((n) => n.props?.["data-handoff-version-hash"] !== undefined);
  assert.ok(verNode, "expected version hash element");
  assert.equal(verNode.props["data-handoff-version-hash"], expectedHash);
  assert.equal(verNode.props["data-handoff-version-id"], stub.currentVersionId);
  assert.equal(textOf(verNode), `#${expectedHash}`);

  const deliveryNode = all.find((n) => n.props?.["data-delivery-mode"] !== undefined);
  assert.ok(deliveryNode, "expected delivery mode badge");
  assert.equal(deliveryNode.props["data-delivery-mode"], "physical");
  assert.equal(textOf(deliveryNode), "Physical fulfillment");

  const approvalNode = all.find((n) => n.props?.["data-handoff-approval"] !== undefined);
  assert.ok(approvalNode, "expected approval badge");
  assert.equal(approvalNode.props["data-handoff-approval"], "approved");
  assert.equal(approvalNode.props["data-approval-id"], "apr_live777777");
  assert.equal(textOf(approvalNode), "Approved");

  const quoteNode = all.find((n) => n.props?.["data-handoff-quote-id"] !== undefined);
  assert.ok(quoteNode, "expected quoteId element");
  assert.equal(quoteNode.props["data-handoff-quote-id"], expectedQuoteId);
  assert.equal(textOf(quoteNode), expectedQuoteId);

  // Switching material to digital updates delivery badge, quoteId, and marks print approval stale.
  const materialTabs = all.find((n) => n.type === "PunchTabs" && n.props?.label === "Material");
  assert.ok(materialTabs, "expected Material PunchTabs");
  materialTabs.props.onChange("digital");
  const afterDigital = descendants(host.render());

  assert.equal(afterDigital.find((n) => n.props?.["data-delivery-mode"])?.props["data-delivery-mode"], "digital");
  assert.equal(textOf(afterDigital.find((n) => n.props?.["data-delivery-mode"])), "Digital delivery");
  assert.equal(
    afterDigital.find((n) => n.props?.["data-handoff-quote-id"])?.props["data-handoff-quote-id"],
    capabilities.quoteIdFor("digital", stub.finish, "file", 1),
  );
  assert.equal(afterDigital.find((n) => n.props?.["data-handoff-approval"])?.props["data-handoff-approval"], "stale");

  // Placing an order passes quoteId and NEVER attaches approval tokens/IDs (GT-06B separation).
  const payBtn = afterDigital.find((n) => n.type === "Stamp");
  payBtn.props.onClick();
  assert.equal(orders.length, 1);
  assert.equal(orders[0].quoteId, capabilities.quoteIdFor("digital", stub.finish, "file", 1));
  assert.equal("approvalId" in orders[0], false);
  assert.equal("approvalToken" in orders[0], false);
});

test("CheckoutClient preserves #12 requiredBlockers hard-gate alongside GT-07 handoff metadata", () => {
  const blockedStub = newStub(structuredClone(NEATHACK), "gt07-blocked");
  const orders = [];
  const host = loadCheckoutModule({ stub: blockedStub, signedIn: false, orders });
  const tree = host.render();
  const all = descendants(tree);

  const payBtn = all.find((n) => n.type === "Stamp");
  const cartBtn = all.find((n) => n.type === "PaperButton" && n.props?.children === "Add to cart");
  assert.equal(payBtn.props.disabled, true);
  assert.equal(cartBtn.props.disabled, true);
  // Handoff metadata stays transparently visible even when fact blockers hold back ordering.
  assert.equal(all.find((n) => n.props?.["data-handoff-version-hash"])?.props["data-handoff-version-hash"], versions.versionHash(types.currentVersion(blockedStub)));
  assert.equal(all.find((n) => n.props?.["data-handoff-approval"])?.props["data-handoff-approval"], "unapproved");
  assert.ok(all.find((n) => n.props?.["data-handoff-quote-id"])?.props["data-handoff-quote-id"]?.startsWith("qt_"));
});

// =============================================================================
// 5. PNG SHA-256 digest computation, fallback & mismatch rejection (GT-07.2)
// =============================================================================

test("computeSha256Hex matches Node crypto SHA-256 via both Web Crypto and pure-JS fallback", async () => {
  const { exported } = loadDownloadModule();
  const vectors = [
    Buffer.alloc(0),
    Buffer.from("abc", "utf8"),
    Buffer.alloc(55, 0x61), // 55-byte padding boundary
    Buffer.alloc(56, 0x62), // 56-byte padding boundary (rolls into 2nd block)
    Buffer.alloc(64, 0x63), // exact 1-block boundary
    Buffer.alloc(128, 0x64), // exact 2-block boundary
    SAMPLE_PNG,
  ];
  for (const buf of vectors) {
    const expected = nodeSha256(buf);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const viaWebCrypto = await exported.computeSha256Hex(bytes);
    assert.equal(viaWebCrypto.method, "webcrypto");
    assert.equal(viaWebCrypto.hex, expected);

    const viaFallback = await exported.computeSha256Hex(bytes, null);
    assert.equal(viaFallback.method, "fallback");
    assert.equal(viaFallback.hex, expected);
  }
});

test("verifyExportPngDigest verifies valid PNG blobs and rejects empty, non-PNG, mismatched, and failing crypto", async () => {
  const { exported } = loadDownloadModule();
  const expectedHex = nodeSha256(SAMPLE_PNG);
  assert.equal(exported.hasPngSignature(new Uint8Array(SAMPLE_PNG)), true);
  assert.equal(exported.hasPngSignature(new Uint8Array(Buffer.from("not-a-png"))), false);
  assert.equal(exported.formatShortDigest(expectedHex), `${expectedHex.slice(0, 12)}…${expectedHex.slice(-8)}`);

  // Valid PNG blob passes and returns bit-identical PNG Blob.
  const ok = await exported.verifyExportPngDigest(new Blob([SAMPLE_PNG], { type: "image/png" }), {
    side: "front",
    expectedSha256: expectedHex,
  });
  assert.equal(ok.digest.sha256, expectedHex);
  assert.equal(ok.digest.side, "front");
  assert.equal(ok.digest.bytes, SAMPLE_PNG.length);
  assert.equal(ok.digest.method, "webcrypto");
  assert.equal(nodeSha256(Buffer.from(await ok.blob.arrayBuffer())), expectedHex);

  // Empty blob rejected
  await assert.rejects(
    () => exported.verifyExportPngDigest(new Blob([], { type: "image/png" }), { side: "front" }),
    (err) => err instanceof exported.ExportDigestError && err.reason === "empty_blob" && err.code === "bad_image",
  );

  // Non-PNG signature rejected
  await assert.rejects(
    () => exported.verifyExportPngDigest(new Blob([Buffer.from("JPEGDATA12345")], { type: "image/png" }), { side: "front" }),
    (err) => err instanceof exported.ExportDigestError && err.reason === "invalid_png" && err.code === "bad_image",
  );

  // Expected SHA-256 mismatch rejected
  await assert.rejects(
    () => exported.verifyExportPngDigest(new Blob([SAMPLE_PNG], { type: "image/png" }), {
      side: "back",
      expectedSha256: "0".repeat(64),
    }),
    (err) => err instanceof exported.ExportDigestError && err.reason === "digest_mismatch" && err.code === "bad_image",
  );

  // Non-deterministic / mutated digest between compute and handoff rejected as digest_mismatch
  let calls = 0;
  const tamperedSubtle = {
    async digest() {
      calls++;
      return new Uint8Array(32).fill(calls).buffer;
    },
  };
  await assert.rejects(
    () => exported.verifyExportPngDigest(new Blob([SAMPLE_PNG], { type: "image/png" }), { side: "front", subtle: tamperedSubtle }),
    (err) => err instanceof exported.ExportDigestError && err.reason === "digest_mismatch" && err.code === "bad_image",
  );

  // Web Crypto digest error caught cleanly as digest_failed
  const throwingSubtle = {
    async digest() { throw new Error("subtle_broken"); },
  };
  await assert.rejects(
    () => exported.verifyExportPngDigest(new Blob([SAMPLE_PNG], { type: "image/png" }), { side: "front", subtle: throwingSubtle }),
    (err) => err instanceof exported.ExportDigestError && err.reason === "digest_failed" && err.code === "bad_image",
  );
});

test("DownloadStub surfaces verified SHA-256 on success and blocks delivery on digest mismatch", async () => {
  const stub = newStub(structuredClone(PALE_HOURS), "gt07-dl");
  const expectedHex = nodeSha256(SAMPLE_PNG);

  // Success path
  const okHost = loadDownloadModule();
  const initialTree = okHost.render({ stub, context: "editor" });
  const frontBtn = descendants(initialTree).find((n) => n.props?.["data-download"] === "front");
  assert.ok(frontBtn, "expected front download button");
  await frontBtn.props.onClick();

  const doneTree = okHost.render({ stub, context: "editor" });
  const doneNodes = descendants(doneTree);
  const root = doneNodes.find((n) => n.props?.["data-download-root"] !== undefined);
  assert.equal(root.props["data-export-sha256"], expectedHex);
  assert.equal(root.props["data-export-verified"], "true");
  const statusLine = doneNodes.find((n) => n.props?.["data-export-digest-status"] === "verified");
  assert.ok(statusLine, "expected verified digest readout");
  assert.match(textOf(statusLine), new RegExp(expectedHex.slice(0, 12)));
  assert.equal(okHost.deliveries.length, 1);

  // Editing rendered fields in-studio (note, title, foil, kept facts, size, typography)
  // WITHOUT bumping stub.updatedAt must still clear the prior verified SHA-256 readout immediately.
  const unchangedNodes = descendants(okHost.render({ stub, context: "editor" }));
  assert.equal(unchangedNodes.find((n) => n.props?.["data-download-root"] !== undefined)?.props["data-export-sha256"], expectedHex);

  const noteEditedSameTimestamp = { ...stub, personal: { ...stub.personal, note: "Encore lasted 20 minutes" } };
  assert.equal(noteEditedSameTimestamp.updatedAt, stub.updatedAt);
  assert.notEqual(okHost.exported.exportContentKey(noteEditedSameTimestamp), okHost.exported.exportContentKey(stub));
  const afterNoteNodes = descendants(okHost.render({ stub: noteEditedSameTimestamp, context: "editor" }));
  const afterNoteRoot = afterNoteNodes.find((n) => n.props?.["data-download-root"] !== undefined);
  assert.equal(afterNoteRoot.props["data-export-sha256"], undefined);
  assert.equal(afterNoteRoot.props["data-export-verified"], undefined);
  assert.equal(afterNoteNodes.find((n) => n.props?.["data-export-digest-status"] === "verified"), undefined);

  // Title, foil, kept facts, and typography edits without updatedAt bumps also change exportContentKey
  const baseKey = okHost.exported.exportContentKey(stub);
  assert.notEqual(okHost.exported.exportContentKey({ ...stub, event: { ...stub.event, title: "Updated Title" } }), baseKey);
  assert.notEqual(okHost.exported.exportContentKey({ ...stub, personal: { ...stub.personal, foilTitle: !stub.personal.foilTitle } }), baseKey);
  assert.notEqual(
    okHost.exported.exportContentKey({
      ...stub,
      event: { ...stub.event, facts: stub.event.facts.map((f, i) => (i === 0 ? { ...f, kept: !f.kept } : f)) },
    }),
    baseKey,
  );
  assert.notEqual(
    okHost.exported.exportContentKey({
      ...stub,
      personal: { ...stub.personal, typography: { catalogVersion: "1", fields: { title: { sizePt: 22 } } } },
    }),
    baseKey,
  );

  // Mismatch path blocks deliverPng completely and never displays Saved
  const badHost = loadDownloadModule();
  const badInitial = badHost.render({ stub, context: "editor", expectedSha256: "f".repeat(64) });
  const badBtn = descendants(badInitial).find((n) => n.props?.["data-download"] === "front");
  await badBtn.props.onClick();

  const failTree = badHost.render({ stub, context: "editor", expectedSha256: "f".repeat(64) });
  const failNodes = descendants(failTree);
  const failRoot = failNodes.find((n) => n.props?.["data-download-root"] !== undefined);
  assert.equal(badHost.deliveries.length, 0, "mismatched PNG must never reach deliverPng");
  assert.equal(failRoot.props["data-export-sha256"], undefined);
  assert.equal(failRoot.props["data-export-verified"], "failed");
  const failStatus = failNodes.find((n) => n.props?.["data-export-digest-status"] === "failed");
  assert.ok(failStatus, "expected failed digest readout");
  assert.match(textOf(failStatus), /digest mismatch/i);
  assert.doesNotMatch(textOf(failRoot), /\bSaved\b/i);
});
