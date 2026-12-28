import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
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

const { parseCsv, csvSummary, autoMatchBulkColumns, extractRosterParticipants, buildBulkOrderQuote, SANDBOX_SHARED_ADDRESS } = await import("../src/customer/pages/organizer.ts");

for (const newline of ["\n", "\r\n"]) {
  test(`quoted records retain roster details with ${JSON.stringify(newline)} line endings`, () => {
    const csv = [
      "\uFEFFname,seat,team,quantity,address_line1,address_line2,city,state,postal_code,country,unused",
      ` Alex Kim , A1 ,"North, ${newline}${newline}The ""Stars""",2,"10 Main St${newline}Building A",Suite 1,Austin,TX,78701,US,`,
      'Alex Kim,B2,"South, Team",3,20 Oak St,,Boston,MA,02108,US,',
      "   ",
      "",
    ].join(newline);
    const parsed = parseCsv(csv);
    assert.equal(parsed.rows.length, 2);
    assert.deepEqual(parsed.rows[0], ["Alex Kim", "A1", `North, ${newline}${newline}The "Stars"`, "2", `10 Main St${newline}Building A`, "Suite 1", "Austin", "TX", "78701", "US", ""]);
    assert.equal(parsed.rows[1].at(-1), "");
    const people = extractRosterParticipants(parsed.rows, autoMatchBulkColumns(parsed.headers));
    assert.deepEqual(people.map(({ rowId, name, seat, extra, quantity, address }) => ({ rowId, name, seat, extra, quantity, address })), [
      { rowId: "row_1", name: "Alex Kim", seat: "A1", extra: `North, ${newline}${newline}The "Stars"`, quantity: 2, address: { recipient: undefined, line1: `10 Main St${newline}Building A`, line2: "Suite 1", city: "Austin", region: "TX", postalCode: "78701", country: "US" } },
      { rowId: "row_2", name: "Alex Kim", seat: "B2", extra: "South, Team", quantity: 3, address: { recipient: undefined, line1: "20 Oak St", line2: undefined, city: "Boston", region: "MA", postalCode: "02108", country: "US" } },
    ]);
    // An absent recipient follows the current guest name when the shipment is quoted.
    people[0].included = false;
    people[1].name = "Sam";
    const quote = buildBulkOrderQuote({ participants: people, deliveryMode: "participant", material: "print", finish: "foil", sharedAddress: SANDBOX_SHARED_ADDRESS });
    assert.equal(quote.valid, true);
    assert.deepEqual(quote.shipments.map(s => s.recipientLabel), ["Sam"]);
    assert.deepEqual(quote.shipments[0].participantRowIds, ["row_2"]);
    assert.equal(quote.totalTickets, 3);
  });
}

test("unterminated quoted records reject the entire file through the empty outcome", () => {
  for (const csv of ['"name,seat\nAlex,A1', 'name,seat\nAlex,A1\nBlair,"B2\nB3', 'name,seat\nAlex,A1\nBlair,"B2""']) {
    const parsed = parseCsv(csv);
    assert.deepEqual(parsed, { headers: [], rows: [] });
    assert.equal(csvSummary(parsed).result, "empty");
    assert.deepEqual(extractRosterParticipants(parsed.rows, autoMatchBulkColumns(parsed.headers)), []);
  }
});

test("blank records and empty final columns keep existing behavior", () => {
  assert.deepEqual(parseCsv(" \n\u0020\nname,seat,\nAda,A1,\n,,\n"), { headers: ["name", "seat", ""], rows: [["Ada", "A1", ""]] });
  assert.deepEqual(parseCsv("\uFEFF\n  \n"), { headers: [], rows: [] });
});
