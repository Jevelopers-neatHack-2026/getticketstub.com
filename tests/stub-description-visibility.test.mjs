import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".module.css")) return { url: "data:text/javascript,export default new Proxy({},{get:(_,k)=>String(k)})", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`${specifier}${ext}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts") || url.endsWith(".tsx")) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        fileName: fileURLToPath(url),
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { EDITIONS } = await import("../src/customer/studio/types.ts");

function render(stub, props = {}) {
  const html = renderToStaticMarkup(createElement(StubView, { stub, ...props }));
  const figure = html.match(/<figure\b([^>]*)>/)?.[1];
  assert.ok(figure, "StubView renders a figure");
  const describedBy = figure.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(describedBy, "figure points to its description");
  const target = html.match(new RegExp(`<span id="${describedBy}" hidden(?:="")?>([\\s\\S]*?)<\\/span>`))?.[1];
  assert.ok(target, "aria-describedby resolves to the hidden description");
  return { html, description: target.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">") };
}

function faceHidden(html, face) {
  const tag = html.match(new RegExp(`<div class="[^"]*\\b${face}\\b[^"]*"([^>]*)>`))?.[1];
  assert.notEqual(tag, undefined, `${face} face is rendered`);
  return /aria-hidden="true"/.test(tag);
}

test("description follows displayed field visibility and resolves the active face in every edition", () => {
  for (const edition of EDITIONS) {
    const stub = newStub({
      type: "concert", title: "Silver Current", subtitle: "Opening night",
      venue: "Harbor Room", city: "Northport", dateISO: "2026-10-08",
      facts: [
        { id: "run", label: "Second night", value: "Second night", source: "fixture", confidence: 0.5, provenance: "simulated", kept: true },
        { id: "excluded", label: "Not included", value: "Not included", source: "fixture", confidence: 0.5, provenance: "simulated", kept: false },
      ],
    }, `description-${edition}`);
    stub.versions[0].edition = edition;
    stub.personal.guestName = "Riley Chen";
    const visible = render(stub);
    for (const field of ["Opening night", "Harbor Room", "Northport", "8 Oct 2026", "Admits Riley Chen", "Facts on the stub: Second night", "1 unsure fact to check", "foil finish", "Showing the front"]) {
      assert.ok(visible.description.includes(field), `${edition}: description includes ${field}`);
    }

    assert.ok(!visible.description.includes("Not included"), `${edition}: excluded facts stay excluded`);

    for (const [field, text] of [["subtitle", "Opening night"], ["venue", "Harbor Room"], ["city", "Northport"], ["date", "8 Oct 2026"], ["facts", "Facts on the stub"]]) {
      stub.personal.hiddenFields = [field];
      const hidden = render(stub).description;
      assert.ok(!hidden.includes(text), `${edition}: hidden ${field} is omitted from description`);
      for (const retained of ["Opening night", "Harbor Room", "Northport", "8 Oct 2026", "Admits Riley Chen", "foil finish"]) {
        if (retained !== text) assert.ok(hidden.includes(retained), `${edition}: hiding ${field} retains ${retained}`);
      }
      if (field === "facts") assert.ok(!hidden.includes("unsure fact"), `${edition}: hidden facts do not affect the uncertainty count`);
      stub.personal.hiddenFields = [];
      assert.ok(render(stub).description.includes(text === "Facts on the stub" ? "Facts on the stub: Second night" : text), `${edition}: restored ${field} returns`);
    }

    for (const [props, active] of [[{}, "front"], [{ flipped: true }, "back"], [{ still: "front" }, "front"], [{ still: "back" }, "back"], [{ flipped: true, still: "front" }, "front"], [{ flipped: true, still: "back" }, "back"]]) {
      const { html, description } = render(stub, props);
      assert.equal(faceHidden(html, "front"), active === "back", `${edition}: ${JSON.stringify(props)} front aria-hidden`);
      assert.equal(faceHidden(html, "back"), active === "front", `${edition}: ${JSON.stringify(props)} back aria-hidden`);
      assert.ok(description.includes(`Showing the ${active}`), `${edition}: ${JSON.stringify(props)} description face`);
      const label = html.match(/aria-label="([^"]+)"/)?.[1];
      assert.ok(active === "back" ? label?.endsWith(", back") : label?.endsWith("edition stub"), `${edition}: ${JSON.stringify(props)} figure label face`);
    }
  }
});
