import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (/\/src\/.*\.ts$/.test(url)) return {
      format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});
const { PUBLIC_PATHS } = await import("../src/app/site.ts");
const { default: robots } = await import("../src/app/robots.ts");
const { default: sitemap } = await import("../src/app/sitemap.ts");

test("robots allows crawling and names the public sitemap", () => {
  assert.deepEqual(robots(), { rules: { userAgent: "*", allow: "/" }, sitemap: "https://getticketstub.com/sitemap.xml" });
});

test("the sitemap lists exactly the public pages on the public origin", () => {
  assert.deepEqual(sitemap().map(({ url }) => url), [
    "https://getticketstub.com",
    ...["make", "search", "organizer", "help", "privacy", "terms"].map((path) => `https://getticketstub.com/${path}`),
  ]);
});

test("every sitemap page is indexable and declares its own canonical address", () => {
  for (const path of PUBLIC_PATHS) {
    const source = readFileSync(new URL(`../src/app${path === "/" ? "" : path}/page.tsx`, import.meta.url), "utf8");
    assert.ok(source.includes(`alternates: canonical("${path}")`), path);
    assert.doesNotMatch(source, /robots:\s*\{/, path);
  }
});
