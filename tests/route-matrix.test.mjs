import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import {
  checkNavigationAlignment,
  checkPaymentReturnBoundary,
  checkRouteBoundaries,
  checkRouteInventory,
  checkRouteMatrix,
  listAppRoutes,
} from "../scripts/check-routes.mjs";
import { loadServerModule } from "./lib/load-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Load client nav route helper purely in Node with minimal React/store stubs so
// locate(), NAV_FREE, and buildTree() are verified directly without colliding with loadServerModule hooks.
const rawNavSource = readFileSync(join(root, "src/customer/nav/routes.ts"), "utf8")
  .replace('import { useEffect, useState } from "react";', "const useEffect = () => {}; const useState = (v) => [v, () => {}];")
  .replace('import { WALL_CHANGED, decodeStub, loadWall } from "@/customer/studio/store";', 'const WALL_CHANGED = "ts-wall-changed"; const decodeStub = () => null; const loadWall = () => [];');
const transpiledNav = ts.transpileModule(rawNavSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText;
const navRoutes = await import(`data:text/javascript;base64,${Buffer.from(transpiledNav).toString("base64")}`);

test("app routes and API handlers align 1:1 with docs/architecture/routes.md", () => {
  const { pageCount, apiCount } = checkRouteInventory(root);
  assert.ok(pageCount >= 28, `expected >= 28 page routes, got ${pageCount}`);
  assert.ok(apiCount >= 45, `expected >= 45 API routes, got ${apiCount}`);
});

test("/stub-lab, /payment/return, and /wallet/h/[token] are discovered in src/app", () => {
  const { pages, apis } = listAppRoutes(root);
  const pagePaths = new Set(pages.map((p) => p.path));
  const apiPaths = new Set(apis.map((a) => a.path));
  for (const requiredPage of ["/stub-lab", "/payment/return", "/wallet/h/[token]", "/map", "/parts"]) {
    assert.ok(pagePaths.has(requiredPage), `expected page ${requiredPage} in src/app`);
  }
  for (const requiredApi of ["/api/wallet/handoff/[token]", "/api/creative", "/api/approvals", "/api/order-authorizations"]) {
    assert.ok(apiPaths.has(requiredApi), `expected API route ${requiredApi} in src/app/api`);
  }
});

test("NAV_FREE and navigation alignment match docs/architecture/routes.md", () => {
  const { navFree } = checkNavigationAlignment(root);
  assert.deepEqual(navRoutes.NAV_FREE, navFree);
});

test("locate() resolves every sidebar and sub-route path without unknown fallbacks", () => {
  const stubs = [{ id: "stub-1", title: "Midnight Show" }];
  const cases = [
    ["/make", ["make"]],
    ["/search", ["make", "search"]],
    ["/new", ["make", "new"]],
    ["/wall", ["wall"]],
    ["/studio/stub-1", ["wall", "stub:stub-1", "studio:stub-1"]],
    ["/checkout/stub-1", ["wall", "stub:stub-1", "checkout:stub-1"]],
    ["/wallet/stub-1", ["wall", "stub:stub-1", "wallet:stub-1"]],
    ["/wallet/h/tok123", ["wall", "wallet"]],
    ["/friends/stub-1", ["wall", "stub:stub-1", "friends:stub-1"]],
    ["/gift/stub-1", ["wall", "stub:stub-1", "gift:stub-1"]],
    ["/s/tok123", ["wall", "share"]],
    ["/u/tok123", ["wall", "public"]],
    ["/claim/set1", ["wall", "claim"]],
    ["/claim/g/tok123", ["wall", "claim"]],
    ["/cart", ["cart"]],
    ["/cart/unclaimed/stub-1", ["cart", "unclaimed"]],
    ["/organizer", ["organizer"]],
    ["/organizer/claim", ["organizer", "guests"]],
    ["/account", ["account"]],
    ["/help", ["account", "help"]],
    ["/map", ["account", "help"]],
    ["/privacy", ["account", "privacy"]],
    ["/terms", ["account", "terms"]],
    ["/admin", ["admin"]],
    ["/admin/x/y", ["admin"]],
  ];
  for (const [path, expected] of cases) {
    assert.deepEqual(navRoutes.locate(path, stubs), expected, `locate(${path})`);
  }
  assert.deepEqual(navRoutes.locate("/stub-lab", stubs), []);
  assert.deepEqual(navRoutes.locate("/parts", stubs), []);
  assert.deepEqual(navRoutes.locate("/definitely-not-a-route", stubs), []);

  const staffTree = navRoutes.buildTree({ keys: ["admin"], stubs, cartCount: 0, path: "/admin", staff: true });
  assert.ok(staffTree.some((node) => node.key === "admin" && node.href === "/admin"));
  const nonStaffTree = navRoutes.buildTree({ keys: ["make"], stubs, cartCount: 0, path: "/make", staff: false });
  assert.equal(nonStaffTree.some((node) => node.key === "admin"), false);
});

test("route-state matrix covers every documented page and static boundary contracts", () => {
  const { matrixRows } = checkRouteMatrix(root);
  assert.ok(matrixRows >= 20, `expected >= 20 route-state matrix rows, got ${matrixRows}`);
  checkRouteBoundaries(root);
});

test("payment return boundary requires unconfirmed guidance and each recovery link", () => {
  const source = readFileSync(join(root, "src/app/payment/return/page.tsx"), "utf8");
  checkPaymentReturnBoundary(source);
  for (const text of [
    "index: false",
    "Your payment status is not confirmed here.",
    "Before paying again, check your email for a receipt or contact your payment provider.",
    'href="/cart"',
    'href="/account"',
    'href="/wall"',
  ]) {
    assert.ok(source.includes(text), `fixture must contain ${text}`);
    assert.throws(() => checkPaymentReturnBoundary(source.replace(text, "")), `missing ${text} must fail`);
  }
});

// Offline server handler checks for route-state matrix failure/unauthorized/health boundaries.
const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "ticketstub-route-matrix-"));
for (const name of Object.keys(process.env)) {
  if (/^(?:CONTEXT_|TICKETSTUB_|ADMIN_EMAILS|OPENAI_|ANTHROPIC_|OPENROUTER_|GEMINI_|GOOGLE_AI_|BRAVE_)/.test(name)) {
    delete process.env[name];
  }
}
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "route-matrix-test-key-at-least-thirty-two-characters",
  ADMIN_EMAILS: "",
});

const { getStorage } = await loadServerModule("src/server/index.ts");
const { hashToken } = await loadServerModule("src/server/crypto.ts");
const { openAdminDashboard } = await loadServerModule("src/server/dashboard-host.ts");
const adminDashboardRoute = await loadServerModule("src/app/api/admin/dashboard/route.ts");
const authMeRoute = await loadServerModule("src/app/api/auth/me/route.ts");
const shareTokenRoute = await loadServerModule("src/app/api/share/[token]/route.ts");
const handoffTokenRoute = await loadServerModule("src/app/api/wallet/handoff/[token]/route.ts");
const storage = getStorage();

after(() => {
  storage.db.close();
  delete globalThis.__ticketstubStorageV9;
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) {
    if (!(name in savedEnv)) delete process.env[name];
  }
  Object.assign(process.env, savedEnv);
});

test("route boundaries enforce concealed admin 404, missing share/handoff 404, and uncached session state", async () => {
  const anonMe = await authMeRoute.GET(new Request("https://example.test/api/auth/me"));
  assert.equal(anonMe.status, 200);
  assert.equal(anonMe.headers.get("cache-control"), "no-store");
  assert.deepEqual(await anonMe.json(), { account: null, storage: "ok" });

  assert.deepEqual(await openAdminDashboard(new Headers()), { state: "denied" });
  const anonDash = await adminDashboardRoute.GET(new Request("https://example.test/api/admin/dashboard"));
  assert.equal(anonDash.status, 404);

  const nonStaffEmail = `nonstaff-${randomUUID()}@example.test`;
  const user = await storage.findOrCreateAccount(nonStaffEmail, Date.now());
  const cookie = `cookie-${randomUUID()}`;
  await storage.createSession(hashToken(cookie), user.id, Date.now(), Date.now() + 3_600_000);
  const memberHeaders = new Headers({ cookie: `ts_session=${cookie}` });
  assert.deepEqual(await openAdminDashboard(memberHeaders), { state: "denied" });
  const memberDash = await adminDashboardRoute.GET(new Request("https://example.test/api/admin/dashboard", { headers: memberHeaders }));
  assert.equal(memberDash.status, 404);

  const signedMe = await authMeRoute.GET(
    new Request("https://example.test/api/auth/me", { headers: { cookie: `ts_session=${cookie}` } }),
  );
  assert.equal(signedMe.status, 200);
  const signed = await signedMe.json();
  assert.equal(signed.account.id, user.id);
  assert.equal(signed.account.email, nonStaffEmail);
  assert.equal(signed.storage, "ok");
  assert.match(signed.account.sessionMarker, /^[a-f0-9]{64}$/);
  assert.notEqual(signed.account.sessionMarker, hashToken(cookie));
  const secondCookie = `cookie-${randomUUID()}`;
  await storage.createSession(hashToken(secondCookie), user.id, Date.now(), Date.now() + 3_600_000);
  const secondMe = await authMeRoute.GET(new Request("https://example.test/api/auth/me", { headers: { cookie: `ts_session=${secondCookie}` } }));
  assert.notEqual((await secondMe.json()).account.sessionMarker, signed.account.sessionMarker);

  const missingShare = await shareTokenRoute.GET(
    new Request("https://example.test/api/share/missing_share_token_0001"),
    { params: Promise.resolve({ token: "missing_share_token_0001" }) },
  );
  assert.equal(missingShare.status, 404);

  const missingHandoff = await handoffTokenRoute.GET(
    new Request("https://example.test/api/wallet/handoff/missing_handoff_token_0001"),
    { params: Promise.resolve({ token: "missing_handoff_token_0001" }) },
  );
  assert.equal(missingHandoff.status, 404);
});
