import assert from "node:assert/strict";
import { test } from "node:test";
import { renderErrorEvidence } from "../scripts/lib/render-error-evidence.mjs";

const response = (text, status = 500) => ({ status, text });

test("accepts a clean boundary and normal prose and chunk links", () => {
  for (const text of [
    '<h1>The press jammed</h1><script src="/_next/static/chunks/app.js"></script>',
    'Look at the desk, at home, or at render time. <a href="/_next/static/chunks/123.js">chunk</a>',
  ]) assert.deepEqual(renderErrorEvidence(response(text)), { ok: true, detail: "" });
});

test("rejects wrong status and the deliberate message with safe reasons", () => {
  for (const [input, detail] of [
    [response("private page contents", 200), "unexpected status"],
    [response("private deliberate message"), "deliberate message present"],
  ]) assert.deepEqual(renderErrorEvidence(input), { ok: false, detail });
});

test("rejects stack frames in raw and serialized responses without echoing content", () => {
  for (const frame of [
    "    at render (/srv/app/page.js:12:3)",
    "    at Object.render (/srv/app/page.js:12:3)",
    "    at async render (file:///srv/app/page.mjs:42:9)",
    "    at /srv/app/page.js:12:3",
    "    at async file:///srv/app/page.mjs:42:9",
    "    at render (webpack-internal:///(rsc)/./src/page.tsx:3:12)",
    "    at https://example.test/_next/static/chunks/app.js:10:22",
  ]) {
    for (const text of [`secret page\n${frame}\nend`, JSON.stringify({ stack: `Error\n${frame}\nend` })]) {
      assert.deepEqual(renderErrorEvidence(response(text)), { ok: false, detail: "stack frame present" }, frame);
    }
  }
});
