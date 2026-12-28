import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

test("Node entry points with explicit .ts imports typecheck under the app config", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const config = ts.getParsedCommandLineOfConfigFile(root + "tsconfig.json", {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (error) => assert.fail(error.messageText),
  });
  const files = ["src/server/events.ts", "src/customer/studio/research/ticketmaster.ts"];
  const program = ts.createProgram(files.map((file) => root + file), config.options);
  for (const file of files) {
    const source = program.getSourceFile(root + file);
    assert.ok(source, file);
    const errors = program.getSemanticDiagnostics(source);
    assert.equal(errors.length, 0, ts.formatDiagnostics(errors, ts.createCompilerHost(config.options)));
  }
});
