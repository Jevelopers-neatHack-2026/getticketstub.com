import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const base = fileURLToPath(new URL(`../src/${specifier.slice(2)}`, import.meta.url));
      for (const candidate of [`${base}.ts`, `${base}/index.ts`, `${base}.mjs`, base]) {
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const suffix of [".ts", "/index.ts", ""]) {
        const url = new URL(`${specifier}${suffix}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-research-origin-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;
let pageCalls = 0;

beforeEach(() => {
  pageCalls = 0;
  setTransport(async () => {
    pageCalls++;
    throw new Error("Unexpected page fetch");
  });
  globalThis.fetch = async () => {
    throw new Error("Unexpected network fetch");
  };
});

afterEach(() => {
  process.env = { ...originalEnv };
  globalThis.fetch = originalFetch;
  setTransport();
});

const postResearch = (body, { origin, url = "http://localhost/api/research", headers = {} } = {}) =>
  POST(
    new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(origin === undefined ? {} : { origin }),
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );

test("POST /api/research rejects cross-origin, opaque, malformed, and untrusted Origin headers fail-closed", async () => {
  process.env.APP_URL = "https://ticketstub.example";
  for (const badOrigin of [
    "https://attacker.example",
    "http://ticketstub.example",
    "https://ticketstub.example:8443",
    "https://ticketstub.example/path",
    "https://user:pw@ticketstub.example",
    "null",
    "not-a-url",
  ]) {
    const res = await postResearch(
      { query: "neathack" },
      { origin: badOrigin, url: "https://ticketstub.example/api/research", headers: { host: "ticketstub.example" } },
    );
    assert.equal(res.status, 403, `expected 403 for origin ${badOrigin}`);
    const body = await res.json();
    assert.equal(body.error?.code, "bad_origin");
  }

  // Missing/invalid APP_URL on a public host fails closed when Origin is sent.
  for (const appUrl of [undefined, "not-a-url", "http://ticketstub.example"]) {
    if (appUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = appUrl;
    const res = await postResearch(
      { query: "neathack" },
      { origin: "https://ticketstub.example", url: "https://ticketstub.example/api/research" },
    );
    assert.equal(res.status, 403, `expected fail-closed 403 for APP_URL=${String(appUrl)}`);
    assert.equal((await res.json()).error?.code, "bad_origin");
  }

  // Loopback fallback rejects cross-port and foreign origins.
  delete process.env.APP_URL;
  for (const badOrigin of ["http://localhost:4444", "http://127.0.0.1:3000", "https://attacker.example"]) {
    const res = await postResearch(
      { query: "neathack" },
      { origin: badOrigin, url: "http://localhost:3000/api/research" },
    );
    assert.equal(res.status, 403, `expected 403 for loopback mismatch ${badOrigin}`);
    assert.equal((await res.json()).error?.code, "bad_origin");
  }
  assert.equal(pageCalls, 0);
});

test("POST /api/research allows matching same-origin and non-browser missing-Origin requests", async () => {
  process.env.APP_URL = "https://ticketstub.example";
  const sameOrigin = await postResearch(
    { query: "neathack" },
    { origin: "https://ticketstub.example", url: "http://internal.example/api/research" },
  );
  assert.equal(sameOrigin.status, 200);
  assert.ok((await sameOrigin.json()).results.length > 0);

  delete process.env.APP_URL;
  const loopback = await postResearch(
    { query: "neathack" },
    { origin: "http://127.0.0.1:3000", url: "http://127.0.0.1:3000/api/research" },
  );
  assert.equal(loopback.status, 200);

  const noOrigin = await postResearch({ query: "neathack" });
  assert.equal(noOrigin.status, 200);
  assert.equal(pageCalls, 0);
});

test("verify:product --suite versions aliases review and passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "ticketstub-versions-alias-"));
  try {
    const res = spawnSync(
      process.execPath,
      ["scripts/verify-product.mjs", "--suite", "versions", "--mode", "fixture", "--evidence-dir", dir],
      { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /review \(fixture\):/);
    const files = readdirSync(dir).filter((name) => name.startsWith("review-") && name.endsWith(".json"));
    assert.equal(files.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify:product --suite handoff dispatches order-auth", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ticketstub-handoff-alias-"));
  try {
    for (const file of ["scripts/verify-product.mjs", "scripts/lib/fixture-network-guard.mjs", "scripts/lib/check-result.mjs", "scripts/lib/render-error-evidence.mjs"]) {
      mkdirSync(dirname(join(sandbox, file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(sandbox, file));
    }
    const evidenceDir = join(sandbox, "evidence");
    const res = spawnSync(
      process.execPath,
      [join(sandbox, "scripts/verify-product.mjs"), "--suite", "handoff", "--mode", "fixture", "--evidence-dir", evidenceDir],
      { cwd: sandbox, encoding: "utf8", timeout: 15_000 },
    );
    assert.equal(res.status, 1);
    assert.match(res.stdout, /order-auth \(fixture\):/);
    assert.match(res.stdout, /scripts\/check-order-auth\.mjs/);
    const files = readdirSync(evidenceDir).filter((name) => name.startsWith("order-auth-") && name.endsWith(".json"));
    assert.equal(files.length, 1);
    const receipt = JSON.parse(readFileSync(join(evidenceDir, files[0]), "utf8"));
    assert.equal(receipt.suite, "order-auth");
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
