import { networkAttempts } from "./lib/no-network.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// Use the same local TypeScript loader as the other commerce regression tests.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const file = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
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

const commerce = await import("../src/customer/pages/commerce.ts");
const { EDITION_META } = await import("../src/customer/studio/stub/editions.ts");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");

function withMode(mode, run) {
  const names = ["TICKETSTUB_RUNTIME_MODE", "NEXT_PUBLIC_TICKETSTUB_RUNTIME_MODE"];
  const previous = names.map((name) => process.env[name]);
  try {
    delete process.env.NEXT_PUBLIC_TICKETSTUB_RUNTIME_MODE;
    process.env.TICKETSTUB_RUNTIME_MODE = mode;
    run();
  } finally {
    names.forEach((name, i) => {
      if (previous[i] === undefined) delete process.env[name];
      else process.env[name] = previous[i];
    });
  }
}

function checkSelection(material, size, finish, status, mode) {
  const label = `${mode}: ${material}/${size}/${finish}`;
  const mark = { orderable: undefined, preview: "preview", unavailable: "blocked" }[status];
  assert.equal(commerce.finishMarks(material, size)[finish], mark, `${label} mark`);
  const quoted = commerce.quote(material, finish, size, 2);
  assert.equal(quoted.variantStatus, status, `${label} quote status`);
  assert.equal(quoted.material, material, label);
  assert.equal(quoted.size, size, label);
  assert.equal(quoted.finish, finish, label);
  const gate = commerce.gateFor(material, finish, size);
  if (status === "unavailable") {
    assert.equal(gate.ok, false, label);
    assert.equal(gate.reason, "unavailable", label);
  } else if (status === "preview" && mode === "live") {
    assert.equal(gate.ok, false, label);
    assert.equal(gate.reason, "preview-in-live", label);
  } else {
    assert.deepEqual(gate, { ok: true, sandbox: true }, label);
    if (material === "digital") assert.equal(quoted.shippingMinor, 0, `${label} shipping`);
  }
}

test("active edition drives default sizes and commerce choices agree in both modes", () => {
  const stub = newStub(PALE_HOURS, "material-choice");
  const portrait = stub.versions[0];
  const landscape = { ...portrait, id: "landscape-version", edition: "letterpress" };
  stub.versions.push(landscape);
  assert.equal(EDITION_META[portrait.edition].orientation, "portrait");
  assert.equal(EDITION_META[landscape.edition].orientation, "landscape");

  // Switch the same stub in both directions, including the default material argument.
  for (const [version, expected] of [[portrait, "stamp"], [landscape, "classic"], [portrait, "stamp"]]) {
    stub.currentVersionId = version.id;
    for (const material of ["card", "print", "framed", "digital"]) {
      const size = material === "framed" ? "framed" : material === "digital" ? "file" : expected;
      stub.material = material;
      assert.equal(commerce.defaultSize(stub), size, `${version.edition}/${material}`);
      assert.equal(commerce.defaultSize(stub, material), size, `${version.edition}/${material} override`);
      for (const mode of ["demo", "live"]) withMode(mode, () => {
        for (const finish of ["matte", "foil", "holo"]) {
          const status = material === "digital"
            ? finish === "holo" ? "preview" : "orderable"
            : finish === "holo" ? "unavailable" : "preview";
          checkSelection(material, size, finish, status, mode);
        }
      });
    }
  }
});

test("invalid material and size pair is blocked and quoted unavailable in either mode", () => {
  for (const mode of ["demo", "live"]) withMode(mode, () => {
    for (const finish of ["matte", "foil", "holo"]) {
      assert.equal(commerce.finishMarks("digital", "stamp")[finish], "blocked");
      assert.equal(commerce.quote("digital", finish, "stamp").variantStatus, "unavailable");
      const gate = commerce.gateFor("digital", finish, "stamp");
      assert.equal(gate.ok, false);
      assert.equal(gate.reason, "unknown-variant");
    }
  });
});

test("commerce checks make no network attempts", () => {
  assert.deepEqual(networkAttempts.channels, []);
  assert.equal(networkAttempts.count, 0);
});
