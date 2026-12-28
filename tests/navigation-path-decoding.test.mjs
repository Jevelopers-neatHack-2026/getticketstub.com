import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getDynamicParam } from "next/dist/shared/lib/router/utils/get-dynamic-param.js";
import { getRouteMatcher } from "next/dist/shared/lib/router/utils/route-matcher.js";
import { getRouteRegex } from "next/dist/shared/lib/router/utils/route-regex.js";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

// Follow route-matrix's transpiled client module harness, with controllable hook/store stubs.
globalThis.navHarness = { stubs: [], calls: [], decoded: {} };
const source = readFileSync(new URL("../src/customer/nav/routes.ts", import.meta.url), "utf8")
  .replace('import { useEffect, useState } from "react";', 'const useEffect = () => {}; const useState = () => [globalThis.navHarness.stubs, () => {}];')
  .replace('import { WALL_CHANGED, decodeStub, loadWall } from "@/customer/studio/store";', 'const WALL_CHANGED = "wall"; const loadWall = () => []; const decodeStub = (token) => { globalThis.navHarness.calls.push(token); return globalThis.navHarness.decoded[token]; };');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const nav = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

test("only stub routes decode their second segment and malformed IDs fall back to wall", () => {
  for (const bad of ["%", "%A", "%E0%A4%A", "%E0%A4", "%FF"]) {
    for (const route of ["studio", "checkout", "wallet", "friends", "gift"]) {
      assert.deepEqual(nav.locate(`/${route}/${bad}`, []), ["wall"]);
    }
    for (const [route, keys] of [["make", ["make"]], ["cart", ["cart"]], ["organizer", ["organizer"]], ["s", ["wall", "share"]], ["unknown", []]]) {
      assert.deepEqual(nav.locate(`/${route}/${bad}`, []), keys);
    }
  }
  assert.deepEqual(nav.locate("/wallet/h/%", []), ["wall", "wallet"]);
});

test("share lookup ignores unreadable tokens and nests only owned decoded shares", () => {
  const h = globalThis.navHarness;
  h.stubs = [{ id: "owned", title: "Owned" }];
  h.decoded = { "valid/token": { id: "owned" }, other: { id: "someone-else" } };
  for (const token of ["%", "%A", "%E0%A4%A", "%E0%A4", "%FF"]) {
    h.calls = [];
    assert.deepEqual(nav.useLocation(`/s/${token}`).keys, ["wall", "share"]);
    assert.deepEqual(h.calls, []);
  }
  h.calls = [];
  assert.deepEqual(nav.useLocation("/s/valid%2Ftoken").keys, ["wall", "stub:owned", "share:owned"]);
  assert.deepEqual(h.calls, ["valid/token"]);
  assert.deepEqual(nav.useLocation("/s/other").keys, ["wall", "share"]);
  assert.deepEqual(nav.useLocation("/s/%25").keys, ["wall", "share"]);
  assert.equal(h.calls.at(-1), "%");
});

test("decoded IDs remain one encoded segment in all stub links", () => {
  for (const id of ["a/b", "100%", "café"]) {
    const path = `/studio/${encodeURIComponent(id)}`;
    const stubs = [{ id, title: "A stub" }];
    const keys = nav.locate(path, stubs);
    assert.deepEqual(keys, ["wall", `stub:${id}`, `studio:${id}`]);
    const node = nav.chainOf(nav.buildTree({ keys, stubs, cartCount: 0, path }), keys)[1];
    assert.equal(node.href, path);
    for (const child of node.children.filter((item) => item.key !== `share:${id}`)) {
      assert.equal(child.href, `/${child.key.split(":")[0]}/${encodeURIComponent(id)}`);
    }
  }
});

test("cart navigation skips malformed stored IDs and keeps valid wall links", () => {
  const stubs = [
    { id: "first", title: "First" },
    { id: "bad\ud800", title: "Broken" },
    { id: "also\udc00", title: "Broken too" },
    { id: "last/🎟", title: "Last" },
  ];
  const path = "/cart";
  const keys = nav.locate(path, stubs);
  const tree = nav.buildTree({ keys, stubs, cartCount: 2, path });
  const [cart] = nav.chainOf(tree, keys);
  assert.equal(cart.href, path);
  assert.equal(cart.count, 2);
  const [wall] = nav.chainOf(tree, ["wall"]);
  assert.deepEqual(wall.children.map((row) => row.href), [
    "/studio/first", "/studio/last%2F%F0%9F%8E%9F", "/wall",
  ]);
});

// Run the server page up to the client boundary, where the stub lookup receives its ID.
function loadPage(route) {
  const file = new URL(`../src/app/${route}/[id]/page.tsx`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const client = { default: "client", Editor: "client" };
  new Function("exports", "require", outputText)(exports, (name) => name === "react/jsx-runtime" ? jsxRuntime : client);
  return exports.default;
}

test("stub links preserve the stored ID through Next App Router and each destination page", async () => {
  for (const route of ["studio", "checkout", "wallet", "friends", "gift"]) {
    const page = loadPage(route);
    const match = getRouteMatcher(getRouteRegex(`/${route}/[id]`));
    for (const id of ["100%", "a%2Fb", "a/b", "café"]) {
      const keys = ["wall", `stub:${id}`, `${route}:${id}`];
      const tree = nav.buildTree({ keys, stubs: [{ id, title: "Stub" }], cartCount: 0, path: "/wall" });
      const [, , link] = nav.chainOf(tree, keys);
      const matched = match(link.href);
      assert.ok(matched, link.href);
      // The matcher decodes the path, then App Router encodes the segment for page props.
      const segment = getDynamicParam(matched, "id", "d", null, null);
      const element = await page({
        params: Promise.resolve({ [segment.param]: segment.value }),
        searchParams: Promise.resolve({}),
      });
      assert.equal(element.props.id, id, link.href);
    }
  }
});
