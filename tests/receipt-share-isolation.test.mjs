import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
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

const { openDatabase, SqliteStorage } = await import("../src/server/sqlite.ts");
const { sendReceipt } = await import("../src/server/receipt.ts");
const db = openDatabase(":memory:");
const storage = new SqliteStorage(db);
globalThis.__ticketstubStorageV9 = { storage, status: { state: "available" } };
process.env.RESEND_API_KEY = "synthetic-key";
const mail = [];
let failMail = false;
globalThis.fetch = async (url, options) => {
  assert.equal(url, "https://api.resend.com/emails");
  mail.push(JSON.parse(options.body));
  if (failMail) throw new Error("synthetic failure");
  return new Response("{}", { status: 200 });
};
const origin = "https://ticketstub.example.invalid";
const email = "customer@example.invalid";
const art = `/api/files/${"a".repeat(64)}.png`;
const shares = () => db.prepare("SELECT * FROM shares ORDER BY token").all().map((row) => ({ ...row }));
const orderFor = (id, stubId) => ({
  id, createdAt: "2026-01-01T00:00:00.000Z", stubIds: [stubId],
  lines: [{ title: "Synthetic show", material: "digital", finish: "matte", size: "file", totalMinor: 900 }],
  totalMinor: 900, currency: "USD", method: "card",
});

for (const scenario of ["unshared", "edited", "revoked", "guest", "failure"]) {
  test(`receipt leaves ${scenario} shares and stored order unchanged`, async () => {
    const account = await storage.findOrCreateAccount(`${scenario}@example.invalid`, 1);
    const stub = { id: `stub-${scenario}`, title: "Private artwork", image: art };
    db.prepare("INSERT INTO wall_stubs (account_id, stub_id, updated_at, data) VALUES (?, ?, ?, ?)")
      .run(account.id, stub.id, 10, JSON.stringify(stub));
    const token = `token-${scenario}`;
    if (["edited", "revoked", "failure"].includes(scenario)) {
      await storage.upsertShare(account.id, { ...stub, title: "Earlier snapshot", image: "earlier-art" }, token, 5);
    }
    if (scenario === "revoked") assert.equal(await storage.revokeShare(account.id, stub.id), true);
    const accountId = scenario === "guest" ? null : account.id;
    const order = orderFor(`order-${scenario}`, stub.id);
    await storage.createOrder(order, accountId, email);
    const beforeShares = shares();
    const beforeOrder = await storage.getOrder(order.id);
    const previousMailCount = mail.length;
    failMail = scenario === "failure";
    await assert.doesNotReject(sendReceipt(order, accountId, email, origin));
    failMail = false;
    assert.equal(mail.length, previousMailCount + 1);
    const sent = mail.at(-1);
    assert.deepEqual(sent.to, [email]);
    assert.equal(sent.subject, "Your TicketStub receipt");
    assert.match(sent.text, /Synthetic show/);
    assert.ok(sent.text.includes(`${origin}/wall`));
    assert.ok(sent.html.includes(`href="${origin}/wall"`));
    assert.ok(sent.html.includes(`src="${origin}/api/stub-image/brand"`));
    for (const privateReference of [art, "earlier-art", token, stub.id]) {
      assert.ok(!sent.html.includes(privateReference));
      assert.ok(!sent.text.includes(privateReference));
    }
    assert.deepEqual(shares(), beforeShares);
    assert.deepEqual(await storage.getOrder(order.id), beforeOrder);
    if (scenario === "edited") assert.equal((await storage.getShare(token)).title, "Earlier snapshot");
    if (scenario === "revoked") assert.equal(await storage.getShare(token), null);
  });
}
