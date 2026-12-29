import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL) {
      for (const suffix of [".ts", "/index.ts", ""]) {
        const url = new URL(`${specifier}${suffix}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});

const { ticketpiaEvent, parseTicketPiaUrl } = await import("../src/customer/studio/research/ticketpia.ts");
const { applyCorrection, factGroup, openQuestions, requiredBlockers, undoCorrection } = await import("../src/customer/studio/facts/corrections.ts");
const link = parseTicketPiaUrl("https://t.pia.jp/en/pia/event/event.do?eventBundleCd=b2451557");
const extract = (html) => {
  const result = ticketpiaEvent(html, link);
  assert.equal(result?.kind, "ok");
  return result.event;
};
const fact = (event, id) => event.facts.find((f) => f.id === id);
const card = (date, venue, city) => `<li itemtype="http://schema.org/Event"><time itemprop="startDate" datetime="${date}T00:00:00+09:00"></time>${venue ? `<span class="ticketSalesCard-2024__place">${venue}</span>` : ""}${city ? `<span class="ticketSalesCard-2024__region">${city}</span>` : ""}</li>`;
const page = (...cards) => `<title>日本の公演</title>${cards.join("")}`;

function checkChoice(event, expected) {
  const venue = fact(event, "venue");
  assert.deepEqual(venue.alternatives, expected);
  assert.equal(venue.confidence, 0.7);
  assert.equal(venue.source, "Ticket Pia");
  assert.equal(venue.sourceUrl, link.canonicalUrl);
  assert.equal(factGroup({}, venue), "unsure");
  assert.deepEqual(openQuestions({ event }).find((q) => q.factId === "venue").alternatives, expected);
}

test("captured tour retains preview and date evidence while asking which venue", () => {
  const event = extract(readFileSync(new URL("../fixtures/research/ticketpia/bundle-b2451557.html", import.meta.url), "utf8"));
  assert.equal(event.title, "「おかあさんといっしょ」ファンターネ！がやってきた");
  assert.equal(event.venue, "Ｊ：ＣＯＭホール八王子");
  checkChoice(event, ["Ｊ：ＣＯＭホール八王子", "宇都宮市文化会館 大ホール"]);
  assert.equal(event.city, undefined);
  assert.equal(fact(event, "city"), undefined);
  assert.equal(event.sourceUrl, link.canonicalUrl);
  assert.deepEqual(fact(event, "date").alternatives, ["2027-01-24", "2027-01-30"]);
  assert.equal(fact(event, "date_range").value, "2027-01-24 – 2027-01-30");
});

test("reversed cards preserve first preview and chronological range", () => {
  const event = extract(page(card("2027-01-30", "会場Ｂ", "栃木県"), card("2027-01-24", "会場Ａ", "東京都")));
  assert.equal(event.dateISO, "2027-01-30");
  assert.equal(event.venue, "会場Ｂ");
  checkChoice(event, ["会場Ｂ", "会場Ａ"]);
  assert.equal(event.city, undefined);
  assert.equal(fact(event, "date_range").value, "2027-01-24 – 2027-01-30");
});

test("repeated identical locations remain confident and shared", () => {
  const event = extract(page(card("2027-01-24", "会場Ａ", "東京都"), card("2027-01-30", "会場Ａ", "東京都")));
  assert.equal(fact(event, "venue").confidence, 0.9);
  assert.equal(fact(event, "venue").alternatives, undefined);
  assert.equal(factGroup({}, fact(event, "venue")), "source");
  assert.equal(event.city, "東京都");
  assert.equal(fact(event, "city").confidence, 0.9);
  assert.equal(openQuestions({ event }).some((q) => q.factId === "venue"), false);
});

test("missing locations do not become shared confident evidence", () => {
  const event = extract(page(card("2027-01-24", "会場Ａ", "東京都"), card("2027-01-30")));
  assert.equal(event.venue, "会場Ａ");
  assert.equal(fact(event, "venue").confidence, 0.7);
  assert.equal(factGroup({}, fact(event, "venue")), "unsure");
  assert.equal(event.city, undefined);
  assert.equal(fact(event, "city"), undefined);
  const missingFirst = extract(page(card("2027-01-24"), card("2027-01-30", "会場Ａ", "東京都")));
  assert.equal(missingFirst.venue, undefined);
  assert.equal(factGroup({}, fact(missingFirst, "venue")), "missing");
  assert.equal(missingFirst.city, undefined);
  assert.deepEqual(openQuestions({ event: missingFirst }).find((q) => q.factId === "venue").alternatives, ["会場Ａ"]);
  const allMissing = extract(page(card("2027-01-24"), card("2027-01-30")));
  assert.equal(fact(allMissing, "venue"), undefined);
  assert.ok(openQuestions({ event: allMissing }).some((q) => q.factId === "venue"));
});

test("same-day different venues still require a choice; shared region stays confident", () => {
  const event = extract(page(card("2027-01-24", "会場Ａ", "東京都"), card("2027-01-24", "会場Ｂ", "東京都"), card("2027-01-24", "会場Ａ", "東京都")));
  checkChoice(event, ["会場Ａ", "会場Ｂ"]);
  assert.equal(fact(event, "date").confidence, 0.9);
  assert.equal(fact(event, "date_range"), undefined);
  assert.equal(event.city, "東京都");
});

test("confirming incompatible tour answers leaves a blocking choice until either answer matches", () => {
  const event = extract(readFileSync(new URL("../fixtures/research/ticketpia/bundle-b2451557.html", import.meta.url), "utf8"));
  const dated = applyCorrection({ event }, { factId: "date", value: "2027-01-24" });
  const conflict = applyCorrection(dated, { factId: "venue", value: "宇都宮市文化会館 大ホール" });
  const blockers = requiredBlockers(conflict);
  assert.deepEqual(blockers.map(q => [q.factId, q.alternatives]), [
    ["date", ["2027-01-30"]], ["venue", ["Ｊ：ＣＯＭホール八王子"]],
  ]);
  assert.match(blockers[0].text, /doesn't list/);
  for (const q of blockers) {
    const fixed = applyCorrection(conflict, { factId: q.clientEntityKey, value: q.alternatives[0] });
    assert.deepEqual(requiredBlockers(fixed), []);
    assert.equal(openQuestions(fixed).some(q => q.required), false);
    assert.equal(requiredBlockers(undoCorrection(fixed, q.clientEntityKey)).length, 2);
  }
});

test("venue-first review preserves repeated stops, missing locations and manual answers", () => {
  const event = extract(page(card("2027-01-01"), card("2027-01-03", "A"), card("2027-01-02", "A"),
    card("2027-01-02", "A"), card("2027-01-02", "B"), card("2027-01-04", "C")));
  const chosen = applyCorrection({ event }, { factId: "venue", value: "A" });
  assert.deepEqual(requiredBlockers(chosen)[0]?.alternatives, ["2027-01-02", "2027-01-03"]);
  const wrong = applyCorrection(chosen, { factId: "date", value: "2027-01-04" });
  assert.deepEqual(requiredBlockers(wrong)[1]?.alternatives, ["C"]);
  const right = applyCorrection(chosen, { factId: "date", value: "2027-01-02" });
  for (const value of ["A", "B", "Manual venue"]) {
    assert.deepEqual(requiredBlockers(applyCorrection(right, { factId: "venue", value })), []);
  }
});

test("a missing card venue needs a fresh customer confirmation for the selected date", () => {
  const event = extract(page(card("2027-01-30", "Hall A"), card("2027-01-24"), card("2027-02-01", "Hall B")));
  const venueFirst = applyCorrection({ event }, { factId: "venue", value: "Hall A" });
  assert.deepEqual(requiredBlockers(venueFirst), []);
  const dated = applyCorrection(venueFirst, { factId: "date", value: "2027-01-24" });
  assert.equal(requiredBlockers(dated).length, 2);
  const confirmed = applyCorrection(dated, { factId: "venue", value: "Hall A" });
  assert.deepEqual(requiredBlockers(confirmed), []);
  assert.equal(requiredBlockers(undoCorrection(confirmed, "venue")).length, 2);
  const otherDate = applyCorrection(confirmed, { factId: "date", value: "2027-02-01" });
  assert.equal(requiredBlockers(otherDate).length, 2);
  const back = applyCorrection(otherDate, { factId: "date", value: "2027-01-24" });
  assert.equal(requiredBlockers(back).length, 2);
  assert.deepEqual(requiredBlockers(applyCorrection(back, { factId: "venue", value: "Hall A" })), []);
  const fullySpecified = applyCorrection(otherDate, { factId: "venue", value: "Hall A" });
  assert.equal(requiredBlockers(fullySpecified).length, 2);
});

test("a venue entered after selecting a date with no venue confirms that pairing", () => {
  const event = extract(page(card("2027-01-24"), card("2027-01-30", "Hall A")));
  const dated = applyCorrection({ event }, { factId: "date", value: "2027-01-24" });
  const confirmed = applyCorrection(dated, { factId: "venue", value: "Hall A" });
  assert.deepEqual(requiredBlockers(confirmed), []);
  assert.equal(requiredBlockers(undoCorrection(confirmed, "venue")).length > 0, true);
});
