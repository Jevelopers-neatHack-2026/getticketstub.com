import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { receiptMail } = await import("../src/server/templates.ts");
const line = { title: "Batch tickets", material: "card", finish: "matte", size: "classic", totalMinor: 2000 };
const base = { id: "order-test", mode: "sandbox", createdAt: "now", stubIds: [], lines: [line], totalMinor: 2600, currency: "USD", method: "organizer-print" };
const shipment = { shipmentId: "ship-1", participantRowIds: ["private-row-id"], recipientLabel: "Private Participant", destination: { recipient: "Private Recipient", line1: "987 Secret Lane", city: "Hidden City", region: "XY", postalCode: "12345", country: "US" }, ticketCount: 2, parcelCount: 1, productionMinor: 2000, shippingMinor: 600, totalMinor: 2600, estimateLabel: "estimate", status: "sandbox_mock" };
const bulk = (deliveryMode, shippingMinor = 600) => ({ deliveryMode, totalParticipants: 2, excludedParticipants: 0, totalTickets: 2, productionMinor: 2000, shippingMinor, totalMinor: 2000 + shippingMinor, shipments: deliveryMode === "participant" ? [{ ...shipment, ticketCount: 1, productionMinor: 1000, shippingMinor: shippingMinor / 2, totalMinor: 1000 + shippingMinor / 2 }, { ...shipment, shipmentId: "ship-2", participantRowIds: ["other-private-row"], recipientLabel: "Other Participant", ticketCount: 1, productionMinor: 1000, shippingMinor: shippingMinor / 2, totalMinor: 1000 + shippingMinor / 2 }] : [{ ...shipment, shippingMinor, totalMinor: 2000 + shippingMinor }] });
const render = (order) => receiptMail(order, "https://example.test/wall", "https://example.test/stub.png");
const htmlRow = (html, label, amount) => {
  const escaped = amount.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(html, new RegExp(`>${label}</td><td[^>]*>${escaped}</td>`));
};
function privateDataAbsent(mail) {
  for (const body of [mail.text, mail.html]) for (const value of ["private-row-id", "other-private-row", "Other Participant", "Private Participant", "Private Recipient", "987 Secret Lane", "Hidden City", "12345"]) assert.ok(!body.includes(value), `exposed ${value}`);
}

for (const mode of ["participant", "shared"]) {
  test(`${mode} bulk receipt includes reconciled shipping and matching total without shipment details`, () => {
    const mail = render({ ...base, bulk: bulk(mode) });
    assert.match(mail.text, /Batch tickets[^\n]*: \$20\nShipping: \$6\n\nTotal: \$26\n/);
    htmlRow(mail.html, "Shipping", "$6");
    htmlRow(mail.html, "Total", "$26");
    privateDataAbsent(mail);
  });

  test(`${mode} bulk receipt separates shipping from a shipping-inclusive line`, () => {
    const mail = render({ ...base, lines: [{ ...line, totalMinor: 2600 }], bulk: bulk(mode) });
    assert.match(mail.text, /Batch tickets[^\n]*: \$20\nShipping: \$6\n\nTotal: \$26\n/);
    htmlRow(mail.html, "Batch tickets · Card · Matte · Classic stub", "$20");
    htmlRow(mail.html, "Shipping", "$6");
    htmlRow(mail.html, "Total", "$26");
  });
}

test("zero shipping bulk receipt and legacy single-line receipt do not add shipping", () => {
  const zero = render({ ...base, totalMinor: 2000, bulk: bulk("shared", 0) });
  const legacy = render({ ...base, method: "card", lines: [{ ...line, totalMinor: 2600 }] });
  assert.match(legacy.text, /Batch tickets[^\n]*: \$26/);
  htmlRow(legacy.html, "Batch tickets · Card · Matte · Classic stub", "$26");
  for (const [mail, total] of [[zero, "$20"], [legacy, "$26"]]) {
    assert.doesNotMatch(mail.text, /Shipping:/);
    assert.doesNotMatch(mail.html, />Shipping<\/td>/);
    assert.ok(mail.text.includes(`Total: ${total}\n`));
    htmlRow(mail.html, "Total", total);
    privateDataAbsent(mail);
  }
});

test("paid bulk receipt keeps confirmed charge and tax in both formats", () => {
  const payment = { provider: "stripe", environment: "test_mode", status: "paid", amountMinor: 2600, chargedMinor: 2850, currency: "USD", checkoutSessionId: "fixture", updatedAt: "now" };
  const mail = render({ ...base, bulk: bulk("participant"), payment });
  assert.match(mail.text, /Shipping: \$6\nTax: \$2\.5\n\nTotal: \$28\.5\nPaid in test mode, no real charge\./);
  htmlRow(mail.html, "Shipping", "$6");
  htmlRow(mail.html, "Tax", "$2.5");
  htmlRow(mail.html, "Total", "$28.5");
  privateDataAbsent(mail);
});
