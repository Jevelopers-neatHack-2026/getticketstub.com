// Offline smoke check for Luma URL recognition and saved fixtures (#142).
// Runs with no network access: `node scripts/smoke-luma.mjs`
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { parseLumaUrl, lumaEvent } = await import(pathToFileURL(path.join(root, "src/customer/studio/research/luma.ts")).href);
const loadFixture = (name) => readFileSync(path.join(root, "fixtures/research/luma", name), "utf8");

let passed = 0;
const check = (name, fn) => {
  fn();
  passed++;
  console.log(`ok  ${name}`);
};

check("canonicalizes lu.ma and evt ids to luma.com without query strings", () => {
  const short = parseLumaUrl("lu.ma/s5blr882?utm_source=twitter#top");
  assert.equal(short.kind, "event");
  assert.equal(short.url, "https://luma.com/s5blr882");
  const evt = parseLumaUrl("https://www.lu.ma/e/evt-Abc12345?tk=secret");
  assert.equal(evt.kind, "event");
  assert.equal(evt.url, "https://luma.com/e/evt-Abc12345");
});

check("refuses join, short-links, calendars, and lookalikes offline", () => {
  assert.equal(parseLumaUrl("https://luma.com/join/abc123")?.kind, "private");
  assert.equal(parseLumaUrl("https://luma.link/abc123")?.kind, "private");
  assert.equal(parseLumaUrl("https://o.lu.ma/abc123")?.kind, "private");
  assert.equal(parseLumaUrl("https://luma.com/discover")?.kind, "not_event");
  assert.equal(parseLumaUrl("https://luma.com/user/usr-123")?.kind, "not_event");
  assert.equal(parseLumaUrl("https://luma.ai/s5blr882"), undefined);
});

check("extracts live 2026-12-24 online hackathon fixture cleanly with no city weather leak", () => {
  const link = parseLumaUrl("https://luma.com/s5blr882");
  const res = lumaEvent(loadFixture("online-neathack.html"), link);
  assert.equal(res.kind, "ok");
  assert.equal(res.event.title, "neatHack");
  assert.equal(res.event.dateISO, "2026-10-10");
  assert.equal(res.event.city, undefined);
  assert.equal(res.event.facts.find((f) => f.id === "attendance")?.value, "Online");
  assert.equal(res.event.facts.find((f) => f.id === "date_range")?.value, "2026-10-10 – 2026-10-12");
  assert.equal(res.event.facts.find((f) => f.id === "organizer")?.label, "Hosted by neatlogs");
  assert.equal(res.event.facts.find((f) => f.id === "price")?.label, "Free · Sold out");
});

check("extracts synthetic in-person, cancelled, and hidden-venue fixtures", () => {
  const inPerson = lumaEvent(loadFixture("in-person.synthetic.html"), parseLumaUrl("https://luma.com/synth-jam"));
  assert.equal(inPerson.kind, "ok");
  assert.equal(inPerson.event.title, "Late Night Synth Jam");
  assert.equal(inPerson.event.city, "Brooklyn");
  assert.equal(inPerson.event.facts.find((f) => f.id === "price")?.label, "$25");

  const cancelled = lumaEvent(loadFixture("cancelled.synthetic.html"), parseLumaUrl("https://luma.com/roof-party"));
  assert.equal(cancelled.kind, "ok");
  assert.equal(cancelled.event.facts.find((f) => f.id === "status")?.label, "Cancelled");

  const hidden = lumaEvent(loadFixture("hidden-venue.synthetic.html"), parseLumaUrl("https://luma.com/secret-loft"));
  assert.equal(hidden.kind, "ok");
  assert.equal(hidden.event.venue, undefined);
  assert.equal(hidden.event.facts.find((f) => f.id === "venue")?.provenance, "pending");
});

console.log(`smoke-luma: ${passed} passed`);
