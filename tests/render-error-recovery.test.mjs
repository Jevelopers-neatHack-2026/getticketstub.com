import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import "./analytics-hooks.mjs";

// Capture the route's effect while rendering the real boundary and desk components in Node.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/") && specifier.endsWith(".css")) return { url: new URL(`../src/${specifier.slice(2)}`, import.meta.url).href, shortCircuit: true };
    if (specifier === "next/link" || specifier === "next/navigation") return next(`${specifier}.js`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", shortCircuit: true, source: "export default {}" };
    if (url.endsWith("/src/app/error.tsx")) {
      const source = readFileSync(fileURLToPath(url), "utf8").replace('from "react"', 'from "data:text/javascript,export const useEffect = (fn) => globalThis.__recoveryEffects.push(fn)"');
      return { format: "module", shortCircuit: true, source: ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    }
    return next(url, context);
  },
});
const { default: RouteError } = await import("../src/app/error.tsx");
const { default: GlobalError } = await import("../src/app/global-error.tsx");
const secret = "synthetic private message: do not disclose";

function descendants(element) {
  if (!React.isValidElement(element)) return [];
  return [element, ...React.Children.toArray(element.props.children).flatMap(descendants)];
}

for (const [name, Boundary] of [["route", RouteError], ["root", GlobalError]]) {
  for (const digest of [undefined, "malformed digest " + secret, "x".repeat(1000), "12345"]) {
    test(`${name} recovery keeps private errors out and offers working exits`, () => {
      let retries = 0;
      const errors = [];
      const originalError = console.error;
      console.error = (...args) => errors.push(args);
      globalThis.__recoveryEffects = [];
      const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("Unexpected storage read"); } });
      const error = Object.assign(new Error(secret), { digest });
      try {
        const tree = Boundary({ error, retry: () => retries++ });
        const html = renderToStaticMarkup(tree);
        for (const effect of globalThis.__recoveryEffects) effect();
        assert.match(html, /role="alert"/);
        assert.match(html, /Try again/);
        assert.match(html, /sav(e|ed|ing)/i);
        assert.match(html, /may not|might not|could not|can't|cannot/i);
        assert.doesNotMatch(html, /stubs are safe/i);
        for (const path of ["/make", "/wall", "/help"]) assert.ok(html.includes(`href="${path}"`));
        assert.doesNotMatch(html + JSON.stringify(errors), /synthetic private message|malformed digest/);
        assert.deepEqual(errors, name === "route" ? [["[app] route error"]] : []);
        const retry = descendants(tree).find((node) => node.props.children === "Try again");
        assert.equal(typeof retry?.props.onClick, "function");
        retry.props.onClick();
        assert.equal(retries, 1);
        if (name === "root") {
          assert.equal(tree.type, "html");
          const links = descendants(tree).filter((node) => node.type === "a");
          assert.deepEqual(links.map((link) => link.props.href), ["/make", "/wall", "/help"]);
        }
      } finally {
        console.error = originalError;
        delete globalThis.__recoveryEffects;
        if (storage) Object.defineProperty(globalThis, "localStorage", storage);
        else delete globalThis.localStorage;
      }
    });
  }
}
