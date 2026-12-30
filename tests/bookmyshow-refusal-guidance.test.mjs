import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/customer/analytics/track") return { url: "test:analytics", shortCircuit: true };
    if (specifier.startsWith("@/")) specifier = pathToFileURL(`${process.cwd()}/src/${specifier.slice(2)}`).href;
    if ((specifier.startsWith(".") && context.parentURL) || specifier.startsWith("file:")) {
      const base = new URL(specifier, context.parentURL);
      for (const ext of [".ts", ".tsx"]) {
        const url = new URL(`${base.href}${ext}`);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test:analytics") return { format: "module", shortCircuit: true, source: "export const track = () => {};" };
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});

const { failureCopy, researchEvent } = await import("../src/customer/studio/research/client.ts");
const serverMessage = "SECRET_SERVER_DIAGNOSTIC arbitrary response text";
const genericMessage = "That link can't be read. Paste the full address of a public event webpage, with no username or password.";
function refuse() {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "unsupported_url", message: serverMessage } }), { status: 400 });
}

for (const [name, url, expected] of [
  ["movie", "https://in.bookmyshow.com/movies/mumbai/dune-part-two/ET00331567", /Movies aren't supported yet on BookMyShow.*Use a live event/i],
  ["bare movie", "in.bookmyshow.com/movies/mumbai/dune/ET123", /Movies aren't supported yet on BookMyShow.*Use a live event/i],
  ["cinema", "https://in.bookmyshow.com/cinemas/mumbai/pvr", /Movies aren't supported yet on BookMyShow.*Use a live event/i],
  ["city listing", "https://in.bookmyshow.com/explore/home/mumbai", /BookMyShow live event.*not a home, city, or listing page/i],
  ["bare listing", "in.bookmyshow.com/explore/home/mumbai", /BookMyShow live event.*not a home, city, or listing page/i],
]) {
  test(`unsupported BookMyShow ${name} link gets local guidance`, async () => {
    refuse();
    await assert.rejects(researchEvent({ url }), error => {
      assert.equal(error.code, "unsupported_url");
      assert.match(error.message, expected);
      assert.ok(!error.message.includes("SECRET_SERVER_DIAGNOSTIC"));
      assert.equal(failureCopy(error, genericMessage), error.message);
      assert.ok(!failureCopy(error, genericMessage).includes("arbitrary response text"));
      return true;
    });
  });
}

test("a valid BookMyShow live event keeps the generic unsupported response", async () => {
  refuse();
  await assert.rejects(researchEvent({ url: "https://in.bookmyshow.com/events/coldplay-mumbai/ET00412345" }), error => {
    assert.equal(error.code, "unsupported_url");
    assert.equal(error.message, genericMessage);
    return true;
  });
});

test("a valid BookMyShow live event preserves its manual-entry fallback", async () => {
  const url = "https://in.bookmyshow.com/events/coldplay-mumbai/ET00412345";
  const fallback = { kind: "manual_event", provider: "bookmyshow", url, title: "coldplay mumbai" };
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: { code: "access_restricted", message: serverMessage },
    fallback,
  }), { status: 403 });
  await assert.rejects(researchEvent({ url }), error => {
    assert.equal(error.code, "access_restricted");
    assert.equal(error.fallback.kind, "manual_event");
    assert.equal(error.fallback.provider, "bookmyshow");
    assert.equal(error.fallback.url, url);
    assert.equal(error.fallback.title, "coldplay mumbai");
    assert.match(error.message, /BookMyShow doesn't let us read this page automatically.*Enter the event details/i);
    assert.ok(!error.message.includes("SECRET_SERVER_DIAGNOSTIC"));
    return true;
  });
});

test("unrelated host keeps the generic unsupported response", async () => {
  refuse();
  await assert.rejects(researchEvent({ url: "https://example.com/movies/mumbai/dune/ET123" }), error => {
    assert.equal(error.code, "unsupported_url");
    assert.equal(error.message, genericMessage);
    return true;
  });
});

test("malformed submitted URL keeps the generic unsupported response", async () => {
  refuse();
  await assert.rejects(researchEvent({ url: "https://in.bookmyshow.com:bad/movies" }), error => {
    assert.equal(error.code, "unsupported_url");
    assert.equal(error.message, genericMessage);
    return true;
  });
});

for (const [name, url] of [
  ["credentials", "https://user:pass@in.bookmyshow.com/movies/mumbai/dune"],
  ["nonstandard port", "https://in.bookmyshow.com:8080/movies/mumbai/dune"],
]) {
  test(`BookMyShow movie URL with ${name} keeps the generic unsupported response`, async () => {
    refuse();
    await assert.rejects(researchEvent({ url }), error => {
      assert.equal(error.code, "unsupported_url");
      assert.equal(error.message, genericMessage);
      return true;
    });
  });
}

test("timeout keeps the network error and does not show response text", async () => {
  globalThis.fetch = async () => { throw new Error(serverMessage); };
  await assert.rejects(researchEvent({ url: "https://in.bookmyshow.com/movies/mumbai/dune/ET123" }), error => {
    assert.equal(error.code, "network");
    assert.ok(!error.message.includes("SECRET_SERVER_DIAGNOSTIC"));
    return true;
  });
});
