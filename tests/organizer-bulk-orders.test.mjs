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

const dir = mkdtempSync(join(tmpdir(), "ticketstub-bulk-test-"));
Object.assign(process.env, {
  TICKETSTUB_DB: join(dir, "ticketstub.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  APP_URL: "https://getticketstub.test",
  TICKETSTUB_RUNTIME_MODE: "sandbox",
});
delete process.env.RESEND_API_KEY;
delete process.env.DODO_PAYMENTS_API_KEY;
delete process.env.STRIPE_SECRET_KEY;

const { parseCsv, SAMPLE_BULK_CSV } = await import("../src/customer/pages/organizer.ts");
const {
  MAX_BULK_TICKETS,
  MAX_PARCEL_UNITS,
  SANDBOX_SHARED_ADDRESS,
  autoMatchBulkColumns,
  buildBulkOrderQuote,
  extractRosterParticipants,
  initialRosterMapping,
  patchRosterParticipant,
  remapRosterParticipants,
  quoteBulkShipmentShipping,
  sanitizeBulkSummaryForLog,
  splitParcels,
  validateShippingAddress,
} = await import("../src/customer/pages/bulk-orders.ts");
const { POST, PATCH } = await import("../src/app/api/orders/route.ts");
const { getStorage } = await import("../src/server/index.ts");
const { startSession, COOKIE } = await import("../src/server/auth.ts");

const SAMPLE_CARD_ADDRESS_US = {
  recipient: "Priya Patel",
  line1: "250 Congress Ave",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
  country: "US",
};

const SAMPLE_CARD_ADDRESS_GB = {
  recipient: "Liam O'Connor",
  line1: "14 Clerkenwell Green",
  city: "London",
  region: "",
  postalCode: "EC1R 0DP",
  country: "GB",
};

test("name remapping recomputes automatic inclusion and retains explicit choices and edits", () => {
  const rows = [["Alex", "Alex"], ["", "Sam"], ["Pat", ""], ["", "Lee"]];
  const initial = initialRosterMapping(["name", "attendee"], rows);
  const edited = initial.participants.map((p, i) => i === 0 ? patchRosterParticipant(p, { included: false, seat: "B2" }) : i === 3 ? patchRosterParticipant(p, { included: true }) : p);
  const next = { ...initial.bulkMap, name: 1 };
  const remapped = remapRosterParticipants(JSON.parse(JSON.stringify(edited)), rows, initial.map, next);
  assert.deepEqual(remapped.map(p => [p.name, p.included]), [["Alex", false], ["Sam", true], ["", false], ["Lee", true]]);
  assert.equal(remapped[0].seat, "B2");
  const back = remapRosterParticipants(remapped, rows, next, initial.bulkMap);
  assert.deepEqual(back.map(p => p.included), [false, false, true, true]);
});

test("participant shipment uses remapped name unless an explicit recipient exists", () => {
  const headers = ["name", "attendee", "recipient", "address", "city", "state", "zip", "country"];
  const rows = [["Alex", "Sam", "", "100 Market St", "San Francisco", "CA", "94105", "US"], ["Pat", "Lee", "Taylor", "100 Market St", "San Francisco", "CA", "94105", "US"]];
  const initial = initialRosterMapping(headers, rows);
  assert.equal(initial.participants[0].address.recipient, undefined);
  initial.participants[0].address.line1 = "200 Market St";
  const participants = remapRosterParticipants(initial.participants, rows, initial.map, { ...initial.bulkMap, name: 1 });
  const quote = buildBulkOrderQuote({ participants, deliveryMode: "participant", sharedAddress: SANDBOX_SHARED_ADDRESS, material: "print", finish: "foil" });
  assert.equal(quote.valid, true);
  assert.deepEqual(quote.shipments.map(s => s.recipientLabel), ["Sam", "Taylor"]);
  assert.equal(quote.shipments[0].destination.line1, "200 Market St");
});

test("initial visible extra mapping matches extracted roster values", () => {
  const initial = initialRosterMapping(["name", "seat", "quantity", "team"], [["Alex", "A1", "2", "Blue"]]);
  assert.equal(initial.map.extra, 3);
  assert.equal(initial.map.extra, initial.bulkMap.extra);
  assert.equal(initial.participants[0].extra, "Blue");
  assert.equal(initial.participants[0].quantity, 2);
});

test("parses organizer bulk CSV and preserves distinct rows even with shared names or addresses", () => {
  const { headers, rows } = parseCsv(SAMPLE_BULK_CSV);
  const map = autoMatchBulkColumns(headers);
  assert.ok(map.name >= 0 && map.line1 >= 0 && map.city >= 0 && map.postalCode >= 0 && map.country >= 0);

  const duplicateCsv = [
    "name,seat,quantity,address_line1,city,state,postal_code,country",
    "Alex Rivera,Row A1,2,100 Market St,San Francisco,CA,94105,US",
    "Alex Rivera,Row A2,3,100 Market St,San Francisco,CA,94105,US",
  ].join("\n");
  const parsedDup = parseCsv(duplicateCsv);
  const participants = extractRosterParticipants(parsedDup.rows, autoMatchBulkColumns(parsedDup.headers));
  assert.equal(participants.length, 2);
  assert.notEqual(participants[0].rowId, participants[1].rowId);
  assert.deepEqual(participants.map((p) => p.quantity), [2, 3]);

  const sampleParticipants = extractRosterParticipants(rows, map);
  assert.ok(sampleParticipants.length >= 2);

  // Blank-name CSV rows default to excluded so existing 4-row/1-blank-name organizer CSVs stay printable
  const withBlank = extractRosterParticipants(
    [["Ada", "A1"], ["Ben", "B2"], ["Cy", "C3"], ["", "D4"]],
    autoMatchBulkColumns(["name", "seat"]),
  );
  assert.deepEqual(withBlank.map((p) => p.included), [true, true, true, false]);
  const blankQuote = buildBulkOrderQuote({
    participants: withBlank,
    deliveryMode: "shared",
    sharedAddress: SANDBOX_SHARED_ADDRESS,
    material: "card",
    finish: "matte",
  });
  assert.equal(blankQuote.valid, true);
  assert.equal(blankQuote.includedCount, 3);
  assert.equal(blankQuote.excludedCount, 1);
  assert.equal(blankQuote.totalTickets, 3);
});

test("validates CSV and edited quantities consistently across delivery modes and after corrections", () => {
  const headers = ["name", "quantity", "address_line1", "city", "state", "postal_code", "country"];
  const map = autoMatchBulkColumns(headers);
  const imported = extractRosterParticipants(
    [["Fraction", "1.5", "", "", "", "", ""], ["Blank", "", "", "", "", "", ""], ["Too many", "51", "", "", "", "", ""]],
    map,
  );
  assert.equal(imported[0].quantity, 1.5);
  assert.equal(imported[1].quantity, 1);
  assert.equal(imported[2].quantity, 51);

  const participants = [
    ...imported,
    { rowId: "row_4", name: "", quantity: 2, included: true, address: { line1: "", city: "", region: "", postalCode: "", country: "" } },
    { rowId: "row_5", name: "Blank edit", quantity: 0, included: true, address: { line1: "", city: "", region: "", postalCode: "", country: "" } },
  ];
  const shared = buildBulkOrderQuote({ participants, deliveryMode: "shared", sharedAddress: SANDBOX_SHARED_ADDRESS, material: "card", finish: "matte" });
  assert.deepEqual(shared.rowErrors.map(({ rowId, reason }) => [rowId, reason]), [
    ["row_1", "invalid_quantity"], ["row_3", "invalid_quantity"], ["row_4", "invalid_name"], ["row_5", "invalid_quantity"],
  ]);

  const excluded = participants.map((p) => ["row_3", "row_5"].includes(p.rowId) ? { ...p, included: false } : p);
  const participantMode = buildBulkOrderQuote({ participants: excluded, deliveryMode: "participant", sharedAddress: SANDBOX_SHARED_ADDRESS, material: "card", finish: "matte" });
  assert.deepEqual(participantMode.rowErrors.map(({ rowId, reason }) => [rowId, reason]), [
    ["row_1", "invalid_quantity"], ["row_2", "missing_fields"], ["row_4", "invalid_name"],
  ]);
  assert.equal(shared.rowErrors.some((err) => err.rowId === "row_2"), false);
  assert.deepEqual(participantMode.rowErrors.find((err) => err.rowId === "row_2").fields, ["line1", "city", "postalCode", "country"]);

  const corrected = excluded.map((p) => p.rowId === "row_1" ? patchRosterParticipant(p, { quantity: 2 }) : p);
  assert.deepEqual(
    buildBulkOrderQuote({ participants: corrected, deliveryMode: "shared", sharedAddress: SANDBOX_SHARED_ADDRESS, material: "card", finish: "matte" }).rowErrors.map((e) => e.rowId),
    ["row_4"],
  );
  const fullyCorrected = corrected.map((p) => ({
    ...p,
    ...(p.rowId === "row_4" ? { name: "Corrected", quantity: 2 } : {}),
    ...(p.included ? { address: SAMPLE_CARD_ADDRESS_US } : {}),
  }));
  const quote = buildBulkOrderQuote({ participants: fullyCorrected, deliveryMode: "participant", sharedAddress: SANDBOX_SHARED_ADDRESS, material: "card", finish: "matte" });
  assert.equal(quote.rowErrors.length, 0);
  assert.equal(quote.valid, true);
});

test("validates shipping addresses across supported destinations and rejects malformed or unsupported ones", () => {
  for (const [label, addr, wantCountry] of [
    ["US", SAMPLE_CARD_ADDRESS_US, "US"],
    ["CA", { line1: "200 Wellington St W", city: "Toronto", region: "ON", postalCode: "M5V 3C7", country: "Canada" }, "CA"],
    ["GB", SAMPLE_CARD_ADDRESS_GB, "GB"],
    ["DE", { line1: "Friedrichstrasse 123", city: "Berlin", region: "", postalCode: "10117", country: "DE" }, "DE"],
    ["AU", { line1: "1 Martin Pl", city: "Sydney", region: "NSW", postalCode: "2000", country: "Australia" }, "AU"],
  ]) {
    const res = validateShippingAddress(addr);
    assert.equal(res.ok, true, label);
    assert.equal(res.country, wantCountry);
  }

  const missing = validateShippingAddress({ line1: "", city: "Austin", region: "TX", postalCode: "78701", country: "US" });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "missing_fields");
  assert.ok(missing.fields.includes("line1"));

  const missingRegion = validateShippingAddress({ line1: "100 Main St", city: "Austin", region: "", postalCode: "78701", country: "US" });
  assert.equal(missingRegion.ok, false);
  assert.equal(missingRegion.reason, "missing_fields");
  assert.ok(missingRegion.fields.includes("region"));

  const badPostal = validateShippingAddress({ ...SAMPLE_CARD_ADDRESS_US, postalCode: "ABCDE" });
  assert.equal(badPostal.ok, false);
  assert.equal(badPostal.reason, "invalid_postal");

  const unsupported = validateShippingAddress({ line1: "123 Example Rd", city: "Tokyo", region: "", postalCode: "100-0001", country: "JP" });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.reason, "unsupported_destination");
});

test("computes shared vs participant quotes, parcel splits, explicit exclusions, and strict minor reconciliation", () => {
  const participants = [
    { rowId: "row_1", name: "Maya", quantity: 2, included: true, address: SAMPLE_CARD_ADDRESS_US },
    { rowId: "row_2", name: "Noel", quantity: 1, included: true, address: SAMPLE_CARD_ADDRESS_GB },
    { rowId: "row_3", name: "Invalid Row", quantity: 1, included: true, address: { ...SAMPLE_CARD_ADDRESS_US, country: "BR" } },
  ];

  // With invalid row included, participant mode blocks cleanly without silently dropping row_3
  const blocked = buildBulkOrderQuote({
    participants,
    deliveryMode: "participant",
    sharedAddress: SANDBOX_SHARED_ADDRESS,
    material: "card",
    finish: "matte",
  });
  assert.equal(blocked.valid, false);
  assert.equal(blocked.rowErrors.length, 1);
  assert.equal(blocked.rowErrors[0].rowId, "row_3");

  // Explicitly exclude row_3 -> quote becomes valid and reports excludedCount === 1
  const cleanList = participants.map((p) => (p.rowId === "row_3" ? { ...p, included: false } : p));
  const perParticipant = buildBulkOrderQuote({
    participants: cleanList,
    deliveryMode: "participant",
    sharedAddress: SANDBOX_SHARED_ADDRESS,
    material: "card",
    finish: "matte",
  });
  assert.equal(perParticipant.valid, true);
  assert.equal(perParticipant.includedCount, 2);
  assert.equal(perParticipant.excludedCount, 1);
  assert.equal(perParticipant.totalTickets, 3);
  assert.equal(perParticipant.shipments.length, 2);
  assert.match(perParticipant.taxesNote, /unknown/i);
  assert.equal(perParticipant.productionMinor + perParticipant.shippingMinor, perParticipant.totalMinor);
  assert.equal(perParticipant.shippingMinor, quoteBulkShipmentShipping("card", "US", 1) + quoteBulkShipmentShipping("card", "GB", 1));

  // Switching the same roster to shared consolidates shipments into 1 and preserves roster state
  const shared = buildBulkOrderQuote({
    participants: cleanList,
    deliveryMode: "shared",
    sharedAddress: SANDBOX_SHARED_ADDRESS,
    material: "card",
    finish: "matte",
  });
  assert.equal(shared.valid, true);
  assert.equal(shared.shipments.length, 1);
  assert.equal(shared.shipments[0].ticketCount, 3);
  assert.equal(shared.shippingMinor, quoteBulkShipmentShipping("card", "US", 1));
  assert.ok(shared.shippingMinor < perParticipant.shippingMinor);

  // Parcel split edge cases (> 50 tickets per shipment -> multiple parcels)
  assert.deepEqual(splitParcels(51), [MAX_PARCEL_UNITS, 1]);
  assert.equal(splitParcels(MAX_BULK_TICKETS).reduce((a, b) => a + b, 0), MAX_BULK_TICKETS);
  const twoParcelShipping = quoteBulkShipmentShipping("print", "US", 2);
  assert.equal(twoParcelShipping, quoteBulkShipmentShipping("print", "US", 1) * 2);

  // Log projection strips street/postal/recipient PII
  const log = sanitizeBulkSummaryForLog({
    deliveryMode: "participant",
    totalParticipants: 2,
    excludedParticipants: 1,
    totalTickets: 3,
    productionMinor: perParticipant.productionMinor,
    shippingMinor: perParticipant.shippingMinor,
    totalMinor: perParticipant.totalMinor,
    shipments: perParticipant.shipments.map((s) => ({ ...s, status: "sandbox_mock" })),
  });
  const serialized = JSON.stringify(log);
  assert.doesNotMatch(serialized, /250 Congress Ave/);
  assert.doesNotMatch(serialized, /78701/);
  assert.doesNotMatch(serialized, /Maya/);
});

test("POST /api/orders stores reconciled organizer bulk shipments and rejects tampered totals or invalid addresses", async () => {
  const participants = [
    { rowId: "row_1", name: "Priya", quantity: 2, included: true, address: SAMPLE_CARD_ADDRESS_US },
    { rowId: "row_2", name: "Liam", quantity: 1, included: true, address: SAMPLE_CARD_ADDRESS_GB },
  ];
  const quote = buildBulkOrderQuote({
    participants,
    deliveryMode: "participant",
    sharedAddress: SANDBOX_SHARED_ADDRESS,
    material: "card",
    finish: "matte",
  });
  assert.equal(quote.valid, true);

  const validPayload = {
    order: {
      stubIds: ["stub_bulk_1"],
      lines: [{ title: "Summer Gala", material: "card", finish: "matte", size: "classic", totalMinor: quote.productionMinor }],
      totalMinor: quote.totalMinor,
      method: "organizer-print",
      email: "organizer@example.test",
      bulk: {
        deliveryMode: "participant",
        totalParticipants: 2,
        excludedParticipants: 0,
        totalTickets: quote.totalTickets,
        productionMinor: quote.productionMinor,
        shippingMinor: quote.shippingMinor,
        totalMinor: quote.totalMinor,
        shipments: quote.shipments.map((s) => ({ ...s, status: "sandbox_mock" })),
      },
    },
  };

  const okRes = await POST(
    new Request("https://getticketstub.test/api/orders", {
      method: "POST",
      headers: { origin: "https://getticketstub.test", "content-type": "application/json" },
      body: JSON.stringify(validPayload),
    }),
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.order.bulk.shipments.length, 2);
  assert.equal(okJson.order.bulk.totalMinor, quote.totalMinor);
  assert.ok(okJson.order.bulk.shipments.every((s) => s.status === "sandbox_mock" && typeof s.mockTrackingCode === "string"));

  // Tampered shipping amount -> 422 amount_mismatch
  const tampered = structuredClone(validPayload);
  tampered.order.bulk.shipments[0].shippingMinor = 0;
  tampered.order.bulk.shipments[0].totalMinor -= quote.shipments[0].shippingMinor;
  const tamperedRes = await POST(
    new Request("https://getticketstub.test/api/orders", {
      method: "POST",
      headers: { origin: "https://getticketstub.test", "content-type": "application/json" },
      body: JSON.stringify(tampered),
    }),
  );
  assert.equal(tamperedRes.status, 422);
  assert.equal((await tamperedRes.json()).error.code, "amount_mismatch");

  // Unsupported shipping destination -> 422 invalid_address
  const badDest = structuredClone(validPayload);
  badDest.order.bulk.shipments[1].destination.country = "JP";
  const badDestRes = await POST(
    new Request("https://getticketstub.test/api/orders", {
      method: "POST",
      headers: { origin: "https://getticketstub.test", "content-type": "application/json" },
      body: JSON.stringify(badDest),
    }),
  );
  assert.equal(badDestRes.status, 422);
  assert.equal((await badDestRes.json()).error.code, "invalid_address");

  // Existing standard single-item order without bulk continues working cleanly
  const stdRes = await POST(
    new Request("https://getticketstub.test/api/orders", {
      method: "POST",
      headers: { origin: "https://getticketstub.test", "content-type": "application/json" },
      body: JSON.stringify({
        order: {
          stubIds: ["stub_single_1"],
          lines: [{ title: "Solo Show", material: "digital", finish: "matte", size: "file", totalMinor: 900 }],
          totalMinor: 900,
          method: "organizer-print",
          email: "solo@example.test",
        },
      }),
    }),
  );
  assert.equal(stdRes.status, 200);
  const stdJson = await stdRes.json();
  assert.equal(stdJson.order.bulk, undefined);
});

test("PATCH /api/orders recovers a failed shipment without duplicating succeeded ones and blocks cross-account recovery; deleteAccount redacts addresses", async () => {
  const storage = getStorage();
  const owner = await storage.findOrCreateAccount("owner@example.test", Date.now());
  const other = await storage.findOrCreateAccount("other@example.test", Date.now());
  const ownerSession = await startSession(owner.id);
  const otherSession = await startSession(other.id);

  const participants = [
    { rowId: "row_1", name: "Priya", quantity: 1, included: true, address: SAMPLE_CARD_ADDRESS_US },
    { rowId: "row_2", name: "Liam", quantity: 1, included: true, address: SAMPLE_CARD_ADDRESS_GB },
  ];
  const quote = buildBulkOrderQuote({
    participants,
    deliveryMode: "participant",
    sharedAddress: SANDBOX_SHARED_ADDRESS,
    material: "card",
    finish: "matte",
  });

  const postRes = await POST(
    new Request("https://getticketstub.test/api/orders", {
      method: "POST",
      headers: {
        origin: "https://getticketstub.test",
        "content-type": "application/json",
        cookie: `${COOKIE}=${ownerSession}`,
      },
      body: JSON.stringify({
        order: {
          stubIds: ["stub_partial_1"],
          lines: [{ title: "Partial Failure Gala", material: "card", finish: "matte", size: "classic", totalMinor: quote.productionMinor }],
          totalMinor: quote.totalMinor,
          method: "organizer-print",
          bulk: {
            deliveryMode: "participant",
            totalParticipants: 2,
            excludedParticipants: 0,
            totalTickets: quote.totalTickets,
            productionMinor: quote.productionMinor,
            shippingMinor: quote.shippingMinor,
            totalMinor: quote.totalMinor,
            shipments: quote.shipments.map((s, idx) =>
              idx === 1 ? { ...s, status: "failed", lastError: "Carrier sandbox timeout" } : { ...s, status: "sandbox_mock" },
            ),
          },
        },
      }),
    }),
  );
  assert.equal(postRes.status, 200);
  const created = (await postRes.json()).order;
  const okBefore = created.bulk.shipments[0];
  const failedId = created.bulk.shipments[1].shipmentId;
  assert.equal(okBefore.status, "sandbox_mock");
  assert.equal(created.bulk.shipments[1].status, "failed");

  // Other account cannot recover owner's failed shipment
  const otherRes = await PATCH(
    new Request("https://getticketstub.test/api/orders", {
      method: "PATCH",
      headers: {
        origin: "https://getticketstub.test",
        "content-type": "application/json",
        cookie: `${COOKIE}=${otherSession}`,
      },
      body: JSON.stringify({ orderId: created.id, recoverShipmentId: failedId }),
    }),
  );
  assert.equal(otherRes.status, 404);

  // Owner recovers only the failed shipment; succeeded shipment tracking code stays identical
  const recoverRes = await PATCH(
    new Request("https://getticketstub.test/api/orders", {
      method: "PATCH",
      headers: {
        origin: "https://getticketstub.test",
        "content-type": "application/json",
        cookie: `${COOKIE}=${ownerSession}`,
      },
      body: JSON.stringify({ orderId: created.id, recoverShipmentId: failedId }),
    }),
  );
  assert.equal(recoverRes.status, 200);
  const recoveredOrder = (await recoverRes.json()).order;
  assert.equal(recoveredOrder.bulk.shipments[0].mockTrackingCode, okBefore.mockTrackingCode);
  assert.equal(recoveredOrder.bulk.shipments[1].status, "sandbox_mock");
  assert.ok(recoveredOrder.bulk.shipments[1].mockTrackingCode);
  assert.equal(recoveredOrder.bulk.shipments[1].lastError, undefined);

  // deleteAccount redacts shipping PII inside retained orders
  await storage.deleteAccount(owner.id, owner.email);
  const storedAfterDelete = await storage.getOrder(created.id);
  assert.ok(storedAfterDelete);
  for (const s of storedAfterDelete.order.bulk.shipments) {
    assert.equal(s.recipientLabel, "redacted");
    assert.equal(s.destination.line1, "redacted");
    assert.equal(s.destination.city, "redacted");
    assert.equal(s.destination.postalCode, "");
  }
});
