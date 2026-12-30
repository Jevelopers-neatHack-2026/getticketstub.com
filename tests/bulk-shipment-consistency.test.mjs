import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url));
        if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const dir = mkdtempSync(join(tmpdir(), "ticketstub-bulk-consistency-"));
Object.assign(process.env, {
  TICKETSTUB_DB: join(dir, "ticketstub.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  APP_URL: "https://getticketstub.test",
  TICKETSTUB_RUNTIME_MODE: "sandbox",
});
delete process.env.RESEND_API_KEY;
delete process.env.DODO_PAYMENTS_API_KEY;
delete process.env.STRIPE_SECRET_KEY;

const { POST } = await import("../src/app/api/orders/route.ts");
const { getStorage } = await import("../src/server/index.ts");
const { buildBulkOrderQuote, SANDBOX_SHARED_ADDRESS } = await import("../src/customer/pages/bulk-orders.ts");

const address = { recipient: "Ari Stone", line1: "123 Example Street", city: "Austin", region: "TX", postalCode: "78701", country: "US" };
const participants = [
  { rowId: "row-a", name: "Ari", quantity: 2, included: true, address },
  { rowId: "row-b", name: "Bo", quantity: 3, included: true, address: { ...address, recipient: "Bo Lane" } },
  { rowId: "row-c", name: "Excluded", quantity: 4, included: false, address },
];

function payload({ deliveryMode = "participant", material = "card", people = participants, batchLineAmount, mutate } = {}) {
  const quote = buildBulkOrderQuote({ participants: people, deliveryMode, sharedAddress: SANDBOX_SHARED_ADDRESS, material, finish: "matte" });
  assert.equal(quote.valid, true);
  const bulk = {
    deliveryMode,
    totalParticipants: quote.includedCount,
    excludedParticipants: quote.excludedCount,
    totalTickets: quote.totalTickets,
    productionMinor: quote.productionMinor,
    shippingMinor: quote.shippingMinor,
    totalMinor: quote.totalMinor,
    shipments: quote.shipments.map((shipment) => ({ ...shipment, status: "sandbox_mock" })),
  };
  mutate?.(bulk);
  return {
    order: {
      stubIds: [`stub-${Math.random().toString(36).slice(2)}`],
      lines: [{ title: "Batch", material, finish: "matte", size: material === "digital" ? "file" : "classic", totalMinor: batchLineAmount ?? quote.productionMinor }],
      totalMinor: quote.totalMinor,
      method: "organizer-print",
      email: `buyer-${Math.random().toString(36).slice(2)}@example.test`,
      bulk,
    },
  };
}

async function submit(value) {
  return POST(new Request("https://getticketstub.test/api/orders", {
    method: "POST",
    headers: { origin: "https://getticketstub.test", "content-type": "application/json" },
    body: JSON.stringify(value),
  }));
}

test("bulk summary enforces shipment and participant identities without storing rejected orders", async () => {
  const invalidCases = [
    ["duplicate shipment IDs", (b) => { b.shipments[1].shipmentId = b.shipments[0].shipmentId; }],
    ["duplicate participant row IDs across shipments", (b) => { b.shipments[1].participantRowIds = [...b.shipments[1].participantRowIds, b.shipments[0].participantRowIds[0]]; }],
    ["empty participant row IDs", (b) => { b.shipments[0].participantRowIds = [""]; }],
    ["blank participant row IDs", (b) => { b.shipments[0].participantRowIds = ["   "]; }],
    ["participant count that differs from included rows", (b) => { b.totalParticipants += 1; }],
    ["more than one row in a physical participant shipment", (b) => { b.shipments[0].participantRowIds.push("extra-row"); }],
    ["batch line production amount that differs from shipment production", undefined, 1],
  ];

  for (const [label, mutate, lineAmount] of invalidCases) {
    const value = payload({ mutate, batchLineAmount: lineAmount });
    const response = await submit(value);
    assert.equal(response.status, lineAmount === undefined ? 400 : 422, label);
    assert.deepEqual(await getStorage().listOrders("", value.order.email), [], `${label} must leave no order behind`);
  }
});

test("shared and digital orders reject multiple groups and repeated rows", async () => {
  const sharedMultiple = payload({ mutate: (b) => { b.deliveryMode = "shared"; } });
  const sharedDuplicate = payload({ deliveryMode: "shared", mutate: (b) => { b.shipments[0].participantRowIds = ["row-a", "row-a"]; } });
  const digitalMultiple = payload({ material: "digital", mutate: (b) => {
    const original = b.shipments[0];
    const unit = original.productionMinor / original.ticketCount;
    b.shipments = [2, 3].map((count, i) => ({ ...original, shipmentId: `digital-${i}`, participantRowIds: [i ? "row-b" : "row-a"], ticketCount: count, productionMinor: unit * count, totalMinor: unit * count }));
  } });
  for (const value of [sharedMultiple, sharedDuplicate, digitalMultiple]) {
    const response = await submit(value);
    assert.equal(response.status, 400);
    assert.deepEqual(await getStorage().listOrders("", value.order.email), []);
  }
});

test("valid multi-ticket participants, exclusions, shared delivery and one digital group remain accepted", async () => {
  const physical = payload();
  assert.deepEqual(physical.order.bulk.shipments.map((s) => [s.ticketCount, s.participantRowIds]), [[2, ["row-a"]], [3, ["row-b"]]]);
  const physicalResponse = await submit(physical);
  assert.equal(physicalResponse.status, 200);
  assert.equal((await physicalResponse.json()).order.bulk.excludedParticipants, 1);

  const shared = payload({ deliveryMode: "shared" });
  assert.equal(shared.order.bulk.shipments.length, 1);
  assert.deepEqual(shared.order.bulk.shipments[0].participantRowIds, ["row-a", "row-b"]);
  assert.equal((await submit(shared)).status, 200);

  const digital = payload({ deliveryMode: "participant", material: "digital" });
  assert.equal(digital.order.bulk.shipments.length, 1);
  assert.deepEqual(digital.order.bulk.shipments[0].participantRowIds, ["row-a", "row-b"]);
  assert.equal((await submit(digital)).status, 200);
});
