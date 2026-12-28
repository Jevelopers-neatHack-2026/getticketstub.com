import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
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

const { parseSymplaUrl, symplaEvent } = await import("../src/customer/studio/research/sympla.ts");
const link = parseSymplaUrl("https://www.sympla.com.br/evento/exemplo/123");
const extract = (text, extra = "") => symplaEvent(`<html><head><meta property="og:title" content="Festival Exemplo">${extra}</head><body><p>${text}</p><p>Evento presencial em Casa Azul, Mendes - RJ</p></body></html>`, link);

for (const [text, start, end] of [
  ["20 a 22 de novembro de 2026", "2026-11-20", "2026-11-22"],
  ["28 de fevereiro a 2 de março de 2028", "2028-02-28", "2028-03-02"],
  ["29 de fevereiro a 2 de março de 2028", "2028-02-29", "2028-03-02"],
  ["20 de novembro de 2026 até 22 de novembro de 2026", "2026-11-20", "2026-11-22"],
  ["De 20 de novembro de 2026, às 09h00; até 22 de novembro de 2026, às 16h00.", "2026-11-20", "2026-11-22"],
  ["20 de novembro de 2026. Vendas encerram em 25 de novembro de 2026", "2026-11-20", undefined],
  ["20 de novembro de 2026", "2026-11-20", undefined],
  ["28 a 29 de fevereiro de 2027", "2027-02-28", undefined],
  ["22 a 20 de novembro de 2026", "2026-11-22", undefined],
]) {
  test(`visible Portuguese date: ${text}`, () => {
    const result = extract(text);
    assert.equal(result.kind, "ok");
    const { event } = result;
    assert.equal(event.dateISO, start);
    assert.equal(event.venue, "Casa Azul");
    assert.equal(event.city, "Mendes");
    assert.equal(event.facts.find((f) => f.id === "date")?.value, start);
    assert.equal(event.facts.find((f) => f.id === "date_range")?.value, end ? `${start} – ${end}` : undefined);
    assert.ok(event.facts.every((f) => f.source === "Sympla" && f.sourceUrl === link.url && f.provenance === "live"));
  });
}

test("invalid range start does not turn its end into an event date", () => {
  assert.equal(extract("29 de fevereiro a 2 de março de 2027").kind, "access_restricted");
  assert.equal(extract("29 a 30 de fevereiro de 2027").kind, "access_restricted");
});

test("structured event dates take precedence over visible ranges", () => {
  const json = JSON.stringify({ "@context": "https://schema.org", "@type": "Event", name: "Festival Exemplo", startDate: "2026-10-01", endDate: "2026-10-03", location: { "@type": "Place", name: "Teatro" } });
  const result = extract("20 a 22 de novembro de 2026", `<script type="application/ld+json">${json}</script>`);
  assert.equal(result.kind, "ok");
  assert.equal(result.event.dateISO, "2026-10-01");
  assert.equal(result.event.facts.find((f) => f.id === "date_range")?.value, "2026-10-01 – 2026-10-03");
  assert.equal(result.event.venue, "Teatro");
});
