import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the landscape and portrait audit appends to the editor rotation evidence", () => {
  const source = readFileSync(new URL("../scripts/check-a11y.mjs", import.meta.url), "utf8");
  assert.match(source, /evidence\.orientation\.push\(\{ label, .*factsCutOff/);
  assert.match(source, /evidence\.orientation\.push\(\{ url, orientation: "landscape"/);
  assert.match(source, /evidence\.orientation\.push\(\{ url: .*orientation: "portrait"/);
  assert.doesNotMatch(source, /evidence\.orientation\s*=/);
});
