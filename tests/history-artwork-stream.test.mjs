import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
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
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const retention = await import("../src/customer/studio/versions/retention.ts");
const pngHeader = Buffer.from("89504e470d0a1a0a", "hex");
const validPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHhgCAh6X4CYAAAAASUVORK5CYII=", "base64");
const png = (size) => Buffer.concat([pngHeader, Buffer.alloc(Math.max(0, size - pngHeader.length), 0x41)]);
const refFor = (bytes) => `/api/files/${createHash("sha256").update(bytes).digest("hex")}.png`;
const responseStream = (bytes, headers = {}) => new Response(new ReadableStream({
  start(controller) { controller.enqueue(bytes); controller.close(); },
}), { status: 200, headers: { "content-type": "image/png", ...headers } });
const fetchResult = (bytes, headers) => retention.fetchAuthorizedArtifactFile(
  refFor(bytes), "stub-1", "v1", async () => responseStream(bytes, headers),
);

describe("authorized artwork streamed byte limits", () => {
  test("accepts a valid image split across chunks", async () => {
    const bytes = validPng;
    const response = await retention.fetchAuthorizedArtifactFile(refFor(bytes), "stub-1", "v1", async () =>
      new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 3));
          controller.enqueue(bytes.subarray(3, 21));
          controller.enqueue(bytes.subarray(21));
          controller.close();
        },
      }), { headers: { "content-type": "image/png" } }),
    );
    assert.equal(response.status, "resolved");
    assert.match(response.src, /^data:image\/png;base64,/);
  });

  test("accepts exactly the byte limit and rejects overflow with no display URL", async () => {
    const exact = png(retention.MAX_ARTIFACT_BYTES);
    const accepted = await fetchResult(exact);
    assert.equal(accepted.status, "resolved", accepted.reason);
    assert.equal((await fetchResult(png(retention.MAX_ARTIFACT_BYTES + 1))).status, "invalid");
    assert.equal((await fetchResult(png(retention.MAX_ARTIFACT_BYTES + 1))).src, undefined);
  });

  test("rejects oversized declared lengths early and enforces actual length for misleading headers", async () => {
    let cancelled = false;
    const tooLong = png(16);
    const early = await retention.fetchAuthorizedArtifactFile(refFor(tooLong), "stub-1", "v1", async () =>
      new Response(new ReadableStream({
        pull() {},
        cancel() { cancelled = true; },
      }), {
        headers: { "content-type": "image/png", "content-length": String(retention.MAX_ARTIFACT_BYTES + 1) },
      }),
    );
    assert.equal(early.status, "invalid");
    assert.equal(early.src, undefined);
    assert.equal(cancelled, true);
    assert.equal((await fetchResult(png(retention.MAX_ARTIFACT_BYTES + 1), { "content-length": "1" })).status, "invalid");
    assert.equal((await fetchResult(png(64), { "content-length": String(retention.MAX_ARTIFACT_BYTES + 1) })).status, "invalid");
  });

  test("returns an error without a display URL when the stream fails", async () => {
    const bytes = png(64);
    const response = await retention.fetchAuthorizedArtifactFile(refFor(bytes), "stub-1", "v1", async () =>
      new Response(new ReadableStream({
        start(controller) { controller.enqueue(bytes); controller.error(new Error("interrupted")); },
      }), { headers: { "content-type": "image/png" } }),
    );
    assert.equal(response.status, "error");
    assert.equal(response.src, undefined);
  });

  test("cancels/releases a pending body when the request is aborted", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const bytes = png(64);
    const response = await retention.fetchAuthorizedArtifactFile(refFor(bytes), "stub-1", "v1", async () => {
      controller.abort();
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }), {
        headers: { "content-type": "image/png" },
      });
    }, controller.signal);
    assert.equal(response.status, "error");
    assert.equal(response.src, undefined);
    assert.equal(cancelled, true);
  });

  test("cancels a read that is pending when the request is aborted", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const bytes = png(64);
    const response = await retention.fetchAuthorizedArtifactFile(refFor(bytes), "stub-1", "v1", async () => {
      setTimeout(() => controller.abort(), 0);
      return new Response(new ReadableStream({
        pull() { return new Promise(() => {}); },
        cancel() { cancelled = true; },
      }), { headers: { "content-type": "image/png" } });
    }, controller.signal);
    assert.equal(response.status, "error");
    assert.equal(response.src, undefined);
    assert.equal(cancelled, true);
  });
});
