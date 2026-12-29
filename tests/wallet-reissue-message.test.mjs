import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/app/wallet/[id]/WalletClient.tsx", import.meta.url), "utf8");

test("reissue status gives neutral guidance only when needed", () => {
  assert.match(source, /Status: <strong>\{status\}<\/strong>/, "use the selected pass status, including local revocations");
  const conditional = source.match(/activePass\.needsReissue\s*\?\s*("[^"\n]*")\s*:\s*("[^"\n]*")/);
  assert.ok(conditional, "the saved pass status should check needsReissue");
  assert.equal(JSON.parse(conditional[1]), " · Reissue this pass to bring it up to date");
  assert.equal(JSON.parse(conditional[2]), "");
});
