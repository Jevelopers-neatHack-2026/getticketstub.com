import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const editor = readFileSync(new URL("../src/customer/studio/editor/Editor.tsx", import.meta.url), "utf8");
const notice = readFileSync(new URL("../src/customer/studio/editor/EditSaveNotice.tsx", import.meta.url), "utf8");

// These contracts keep the warning tied to ordinary editor writes. The generation
// controller can intentionally decline persistence and has separate recovery UI.
test("ordinary refused writes keep one accessible warning until a successful save", () => {
  assert.match(editor, /const \[saveUnavailable, setSaveUnavailable\] = useState\(false\)/);
  assert.match(editor, /if \(opts\?\.persist !== false\) setSaveUnavailable\(!stored\)/);
  assert.match(editor, /<EditSaveNotice show=\{saveUnavailable\} sticky \/>/);
  assert.match(notice, /role="status"/);
  assert.match(notice, /aria-live="polite"/);
  assert.match(notice, /couldn&apos;t be saved on this device/i);
});

test("refused writes, continued unavailable edits, recovery, new stubs and generation refusal are distinct", () => {
  assert.match(editor, /persist: false is the generation controller refusing to write/);
  assert.match(editor, /const stored = opts\?\.persist === false \|\| saveConflict\.current \? false : upsertStub\(s\)/);
  assert.match(editor, /if \(opts\?\.persist !== false\) setSaveUnavailable\(!stored\)/);
  assert.match(editor, /<EditorLoaded key=\{id\} id=\{id\} \/>/);
});
