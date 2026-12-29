// The deterministic planner: rules over the message and the stub's state summary. It answers in demo/fixture mode
// (no provider needed, same input -> same plan) and when a live server has no model. Pure, so tests run it directly.
// It proposes; the owner applies. Every plan it returns passes parsePlan.
import { EDITIONS, MATERIALS } from "../types";
import type { Edition, Material } from "../types";
import { FINISHES, LIMITS, describeAction, describeDone, editionLabel, isRealDate, parsePlan } from "./protocol";
import type { Action, ActionResult, AgentPlan, AgentRequest, AskField, PendingQuestion, StateSummary } from "./protocol";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** A month name or its three-letter short form ("sept" too); anything else is not a month. */
const monthIndex = (w: string) => MONTHS.findIndex((m) => w === m || w === m.slice(0, 3) || (m === "september" && w === "sept"));
const pad = (n: number) => String(n).padStart(2, "0");

/** The first date in the text: yyyy-mm-dd, "12 Oct 2024" or "October 12, 2024". The year defaults to the stub's. Null when none is found. */
export function findDate(t: string, fallbackYear?: number, fallbackMonth?: number): { iso: string; real: boolean } | null {
  const r = locateDate(t, fallbackYear, fallbackMonth);
  return r && { iso: r.iso, real: r.real };
}

const relativeMonthBefore = /\b(next|following|last|previous|this)\s+month\s*,?\s*(?:(?:on|for)\s+)?(?:the\s+)?$/i;

/** True when the text holds a date candidate: an ISO date, a bare ordinal, or a day beside a month name. */
function hasDateCandidate(t: string, atStart = false): boolean {
  const numeric = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}(?:st|nd|rd|th)\b/i.exec(t);
  if (numeric && (!atStart || numeric.index === 0 || relativeMonthBefore.exec(t.slice(0, numeric.index))?.index === 0)) return true;
  const named = [...t.matchAll(/\b\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?\s+([a-z]{3,9})\b/gi), ...t.matchAll(/\b([a-z]{3,9})\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/gi)];
  return named.some((m) => (!atStart || m.index === 0) && monthIndex(m[1].toLowerCase()) >= 0);
}

type Located = { iso: string; real: boolean; span: { start: number; end: number } };
/** Positions also apply to the original message because masking preserves string length. */
const without = (t: string, { start, end }: Located["span"]) => t.slice(0, start) + " " + t.slice(end);
const dateSpan = (match: RegExpExecArray, extra = "") => ({ start: match.index, end: match.index + match[0].length + extra.length });
const REL_SHIFT: Record<string, number> = { next: 1, following: 1, last: -1, previous: -1, this: 0 };
/** "next year" / "last year" / "this year" right after a date: the year it moves to. */
const yearQualifier = (after: string) => {
  const m = /^\s*,?\s*(?:of\s+)?(next|following|last|previous|this)\s+year\b/i.exec(after);
  return m ? { shift: REL_SHIFT[m[1].toLowerCase()], text: m[0] } : null;
};

/**
 * findDate, plus `span`: the words the date was read from, so a caller can plan what else was said. Nothing is guessed:
 * a second candidate date ("12 Oct 2024 or the 13th") or a qualifier left over that was not used ("or", "week", "month",
 * "year") reads as no date, so the caller asks and no qualifier is dropped silently.
 */
function locateDate(t: string, fallbackYear?: number, fallbackMonth?: number): Located | null {
  const r = locateFirst(t, fallbackYear, fallbackMonth);
  if (!r?.iso) return null;
  const rest = without(t, r.span);
  if (hasDateCandidate(rest) || /\b(or|month|week|weekend|year|tomorrow|yesterday)\b/i.test(rest)) return null;
  return { iso: r.iso, real: isRealDate(r.iso), span: r.span };
}

// A complete candidate has a span even when the stub lacks the year or month
// needed to resolve it. Only locateDate can turn it into a proposed date.
function locateFirst(t: string, fallbackYear?: number, fallbackMonth?: number): { iso: string | null; span: Located["span"] } | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(t);
  if (iso) return { iso: iso[0], span: dateSpan(iso) };
  const dayFirst = /\b(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?\s+([a-z]{3,9})\b\.?(?:,?\s+(\d{4})\b)?/i.exec(t);
  const monthFirst = /\b([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i.exec(t);
  // a named month, with "next year" / "last year" honoured when it follows
  const named = (m: RegExpExecArray, day: string, mon: string, year: string | undefined) => {
    const mi = monthIndex(mon.toLowerCase());
    if (mi < 0) return null;
    const yq = year ? null : yearQualifier(t.slice(m.index + m[0].length));
    const y = year ? Number(year) : fallbackYear && fallbackYear + (yq?.shift ?? 0);
    const iso = y ? `${y}-${pad(mi + 1)}-${pad(Number(day))}` : null;
    return { iso, span: dateSpan(m, yq?.text) };
  };
  if (dayFirst) {
    const r = named(dayFirst, dayFirst[1], dayFirst[2], dayFirst[3]);
    if (r) return r;
  }
  if (monthFirst) {
    const r = named(monthFirst, monthFirst[2], monthFirst[1], monthFirst[3]);
    if (r) return r;
  }
  // A day alone is in the stub's own month and year only when it is genuinely bare ("the 12th", "on the 17th, and ...").
  // "next month" / "last month" next to it, before or after, move the month; anything else beside it ("or 13th",
  // "12th-ish", "next week", "of this year") is not guessed, so the caller asks.
  const ordinals = t.match(/\b\d{1,2}(?:st|nd|rd|th)\b/gi) ?? [];
  const ordinal = /\b(\d{1,2})(?:st|nd|rd|th)\b/i.exec(t);
  if (!ordinal || ordinals.length !== 1) return null;
  const before = t.slice(0, ordinal.index);
  const after = t.slice(ordinal.index + ordinal[0].length);
  // "the 12th in November [next year]" / "the 12th of November 2025": an explicit month
  const month = /^\s+(?:in|of)\s+([a-z]{3,9})\b\.?(?:,?\s+(\d{4})\b)?/i.exec(after);
  const monthAt = month ? monthIndex(month[1].toLowerCase()) : -1;
  if (month && monthAt >= 0) {
    const yq = month[2] ? null : yearQualifier(after.slice(month[0].length));
    const span = dateSpan(ordinal, month[0] + (yq?.text ?? ""));
    if (!fallbackYear || !fallbackMonth) return { iso: null, span };
    const out = `${month[2] ?? fallbackYear + (yq ? yq.shift : 0)}-${pad(monthAt + 1)}-${pad(Number(ordinal[1]))}`;
    return { iso: out, span };
  }
  const relAfter = /^\s*,?\s*(?:(?:of|in|on)\s+)?(?:the\s+)?(next|following|last|previous|this)\s+month\b/i.exec(after);
  const relBefore = relativeMonthBefore.exec(before);
  if (relAfter && relBefore) return null;
  const rel = relAfter ?? relBefore;
  const bare = /^\s*(?:$|[.,;!?]|(?:and|then|please|also|but|instead|make|remix|switch|show|use|change|keep)\b)/i.test(after);
  if (!rel && !bare) return null;
  const span = { start: relBefore?.index ?? ordinal.index, end: ordinal.index + ordinal[0].length + (relAfter?.[0].length ?? 0) };
  if (!fallbackYear || !fallbackMonth) return { iso: null, span };
  const zero = fallbackYear * 12 + (fallbackMonth - 1) + (rel ? REL_SHIFT[rel[1].toLowerCase()] : 0);
  const out = `${Math.floor(zero / 12)}-${pad((zero % 12) + 1)}-${pad(Number(ordinal[1]))}`;
  return { iso: out, span };
}
const stateYear = (state: StateSummary) => (state.dateISO ? Number(state.dateISO.slice(0, 4)) : undefined);
const stubMonth = (state: StateSummary) => (state.dateISO ? Number(state.dateISO.slice(5, 7)) || undefined : undefined);

const tidy = (s: string) => s.trim().replace(/^["'“”‘’]+|["'“”‘’.!?]+$/g, "").trim();

const EDIT_VERB = "fix|set|change|correct|update|switch";
const VERB = String.raw`(?:${EDIT_VERB}|make|remix|regenerate|redo|show|see|flip|view|turn|keep|include|add|print|unkeep|drop|remove|hide|use|try|go|frame\s+it|simulate|force)\b`;
const CONJUNCTION = "(?:and|then|also|but)";
const LEAD = String.raw`(?:(?:hi|hey|hello|ok(?:ay)?|so|well|actually|oh|u+m+|uh+|sorry|${CONJUNCTION}|please|pls|kindly|(?:can|could|would|will) you(?: please)?|i'd like you to|i want you to|i (?:want|need|would like) to|i'd like to|let's|lets)\b[\s,.:;!-]*)*`;
const SEPARATOR = String.raw`(?:[,:;.!?]\s*|\s+${CONJUNCTION}\s+)`;
const FIELD = String.raw`(?:title|subtitle|venue|date|note)`;
// Words like "show" can be nouns inside a description. A new field or clause ends it.
const description = String.raw`(?:(?!\b(?:${FIELD}|but)\b|${SEPARATOR})[^"])*?`;
const connector = String.raw`(?::\s*|\b(?:from\s+"\s+to|to\s+be(?=\s+")|should\s+be|to|is|was|be|as)\b\s+)`;
const fieldIntro = (field: string, details = description) => String.raw`\b${field}\b${details}${connector}`;
const styleLabel = "(?:style|edition|look)";
const CHOICE = `(?:finish|${styleLabel}|material)`;
const assignment = fieldIntro(`(?:${FIELD}|${CHOICE})`);
const assignedValue = new RegExp(String.raw`${assignment}(?:the\s+)?$`, "i");
// Allow descriptive words such as "the show's" without crossing into another clause or field.
const fieldModifier = String.raw`(?!(?:${FIELD}|${CHOICE}|${CONJUNCTION}|keep|at|for)\s)[\p{L}\p{N}'’-]+\s+`;
const possessiveModifier = new RegExp(String.raw`^\s+(?:${fieldModifier})*(?:${FIELD}|${CHOICE})\b`, "iu");
const editTarget = String.raw`(?:${EDIT_VERB})\s+(?:${fieldModifier})*`;
const dateValueIntro = fieldIntro("date");
const dateAssignment = new RegExp(dateValueIntro, "i");
const dateCue = new RegExp(String.raw`\b(?:${EDIT_VERB}|wrong|should|was|is|to)\b`, "i");
const dateCommand = new RegExp(String.raw`^${LEAD}(?:(?:${editTarget}|wrong\s+|(?:the\s+)?)(?:${dateValueIntro}|date\b\s*)|(?:make|use)\s+(?:${fieldModifier})*${dateValueIntro})`, "iu");
const venueError = String.raw`(?:wrong|incorrect)\b`;
const venueStatement = String.raw`venue\s+(?:is|was)\s+${venueError}(?=\s*(?:$|[,:;.!?]|\b${CONJUNCTION}\b))`;
const venueDeterminer = String.raw`(?:(?:the|my|our)\s+)?`;
const venueReport = String.raw`(?:${venueError}\s+venue\b|${venueStatement})`;
const reportedVenue = new RegExp(`^${venueStatement}`, "i");
const venueRequest = new RegExp(String.raw`\b(?:(?<!\bkeep\s+${venueDeterminer})${venueReport}|${editTarget}venue\b)`, "iu");

const EDITION_WORDS: Record<string, Edition> = { letterpress: "letterpress", risograph: "risograph", riso: "risograph", minimal: "minimal", classic: "classic", researched: "researched" };
const editionWord = `(?:${Object.keys(EDITION_WORDS).join("|")})`;
const finishWord = `(?:${FINISHES.join("|")}|holographic)`;
const bareMaterial = "(?:framed|digital)";
const paperMaterial = "(?:card|print)";
const materialWord = `(?:${bareMaterial}|${paperMaterial})`;
const choicePair = (value: string, label: string) => String.raw`(?:${value}\s+${label}|${label}\s+${value})`;
const choiceRequest = String.raw`(?:(?:a|the)\s+)?(?:${choicePair(editionWord, styleLabel)}|${choicePair(finishWord, "finish")}|${choicePair(materialWord, "material")}|${paperMaterial}\s+stock|as\s+a\s+${materialWord})\b`;
// Bare finishes and materials can start a separate clause, but can also be a whole pending text answer.
const bareChoice = String.raw`(?:${finishWord}|${bareMaterial})\b(?=\s*(?:$|${SEPARATOR}))`;
const requestStart = String.raw`(?:${VERB}|(?:new\s+art|another\s+version|wrong\s+date)\b|${venueDeterminer}${venueReport}|${choiceRequest})`;
// Art words mark boundaries after quoted values, but can themselves be pending text answers.
const bareArt = String.raw`(?:moodier|neon|70s|vibe|mood|summer|retro)\b`;
const COMMAND = String.raw`${LEAD}(?:${requestStart}|${bareArt}|${bareChoice}|(?:the\s+)?${assignment})`;
const commandStart = new RegExp(String.raw`(?:^|${SEPARATOR})${COMMAND}`, "i");
const nextCommand = new RegExp(String.raw`${SEPARATOR}(?=${COMMAND})`, "i");
const quotedSuffix = new RegExp(String.raw`^\s*${nextCommand.source}`, "i");

const answerSeparator = String.raw`(?:[,:;.!?]\s*(?:${CONJUNCTION}\s+)?|\b${CONJUNCTION}\s+)(?:the\s+)?`;
const beforeAnswer = new RegExp(`${answerSeparator}$`, "i");
const afterValue = new RegExp(String.raw`^\s*${answerSeparator}`, "i");

const namedChoice = String.raw`(?:(?:set|change|update|switch|make)\s+)?(?:the\s+)?${fieldIntro(`(${CHOICE})`)}`;
const directChoice = String.raw`(?:switch\s+to|change\s+to|go\s+(?:with|for)|try|use|make\s+it)\s+(?:(?:a|the)\s+)?`;
const choiceIntro = new RegExp(String.raw`(?:^|${SEPARATOR})${LEAD}(?:${namedChoice}|${directChoice})$`, "i");
const quotedDateIntro = new RegExp(`${dateValueIntro}"$`, "i");
const materialPattern = new RegExp(String.raw`\b(?:${bareMaterial}|frame\s+it)\b|\b(?:as\s+a\s+|${fieldIntro("material")}(?:(?:a|the)\s+)?|material\s+|${directChoice})\b(${paperMaterial})\b|\b(${paperMaterial})\s+(?:stock|material)\b`, "g");
const styleCue = new RegExp(String.raw`\b(?:${styleLabel}|switch|use|change|make it|go|try)\b`);
const finishPattern = new RegExp(String.raw`\b${finishWord}\b`, "g");
const choiceLabel = new RegExp(String.raw`^\s+(${CHOICE})\b`, "i");
type Choices = Partial<Pick<StateSummary, "edition" | "finish" | "material">>;

// Bind the entire literal to a supported choice. Its words stay masked for all other rules.
function quotedChoice(value: string, label?: string): Choices | undefined {
  const word = value.trim().toLowerCase();
  if (!label || /^(style|edition|look)$/i.test(label)) {
    const edition = EDITION_WORDS[word];
    if (EDITIONS.includes(edition)) return { edition };
  }
  if (!label || label.toLowerCase() === "finish") {
    const finish = FINISHES.find((f) => f === word || (f === "holo" && word === "holographic"));
    if (finish) return { finish };
  }
  if (!label || label.toLowerCase() === "material") {
    const material = MATERIALS.find((m) => m.id === word);
    if (material) return { material: material.id };
  }
}

// Process the plain text between quoted choices in message order. Compare with
// the stub only after all corrections, including changes back to the original.
function readPlainChoices(text: string, choices: Choices) {
  const t = text.toLowerCase();
  for (const clause of t.split(nextCommand)) {
    if (styleCue.test(clause)) {
      for (const [word] of clause.matchAll(/\b[a-z]+\b/g)) {
        if (Object.hasOwn(EDITION_WORDS, word)) choices.edition = EDITION_WORDS[word];
      }
    }
  }
  for (const m of t.matchAll(materialPattern)) {
    choices.material = (m[1] ?? m[2] ?? (m[0] === "digital" ? "digital" : "framed")) as Material;
  }
  for (const [word] of t.matchAll(finishPattern)) {
    choices.finish = word === "matte" || word === "foil" ? word : "holo";
  }
}

type QuotedField = "title" | "subtitle" | "venue" | "note";

/** Leave a marker at each opening quote and preserve offsets for pending dates. */
function maskQuotes(raw: string) {
  const spans = new Map<number, { value: string; closing: string; end: number }>();
  const chars = raw.split("");
  const singleClosings = new Set<string>();
  const start = /["“”‘]|(?<![\p{L}\p{N}])['’]|['’](?![\p{L}\p{N}])/gu;
  let match: RegExpExecArray | null;
  while ((match = start.exec(raw))) {
    const opening = match[0];
    const closing = opening === "“" ? "”" : opening === "‘" ? "’" : opening;
    const single = closing === "'" || closing === "’";
    const begin = start.lastIndex;
    // Only a matching mark can close an earlier literal. In "the artists' venue"
    // the apostrophe belongs to the field description even after a single quote.
    if (single && opening !== "‘" && /[\p{L}\p{N}]/u.test(raw[match.index - 1] ?? "")) {
      if (!singleClosings.has(closing) || possessiveModifier.test(raw.slice(begin))) continue;
    }
    if (single) singleClosings.add(closing);
    let end = begin;
    while (end < raw.length) {
      if (raw[end] === closing && !(single && /[\p{L}\p{N}]/u.test(raw[end - 1] ?? "") && /[\p{L}\p{N}]/u.test(raw[end + 1] ?? ""))) break;
      end++;
    }
    // A possessive apostrophe followed by more literal text is not the closing mark.
    if (single && end < raw.length && !/^\s*(?:$|[.!?]*\s*$)/.test(raw.slice(end + 1)) && !quotedSuffix.test(raw.slice(end + 1))) {
      const later = raw.indexOf(closing, end + 1);
      if (later >= 0) end = later;
    }
    spans.set(match.index, { value: raw.slice(begin, end), closing, end });
    chars[match.index] = '"';
    chars.fill(" ", begin, end + 1);
    start.lastIndex = end + 1;
  }
  return { masked: chars.join(""), spans };
}

function quotedValues(raw: string, pendingDate = false, includeNote = false) {
  const values: Partial<Record<QuotedField, string>> = {};
  const { masked, spans } = maskQuotes(raw);
  let hasQuotedAssignment = false;
  let standaloneQuotedDate = false;
  const choices: Choices = {};
  let choiceStart = 0;
  let unresolvedDate = false;
  const factArguments: { verb: string; value: string; index: number }[] = [];
  let remixArgument: string | undefined;
  const boundaries = new Map<string, { field: QuotedField; index: number }>();
  const fields = includeNote || pendingDate ? "(title|subtitle|venue|note)" : "(title|subtitle|venue)";
  // Match assignments or any leftover quote. A replacement consumes the old marker too.
  const start = new RegExp(`${fieldIntro(fields, `(${description})`)}("?)|"`, "gi");
  let commands = masked.replaceAll('"', " ");
  const completeDate = (index: number) => {
    const span = spans.get(index);
    if (!span || span.end === raw.length) return;
    const date = locateFirst(span.value);
    if (!date || span.value.slice(date.span.end).trim()) return;
    const before = span.value.slice(0, date.span.start).trim();
    if (!before || (/^the$/i.test(before) && /^\d{1,2}(?:st|nd|rd|th)\b/i.test(span.value.slice(date.span.start)))) return span.value;
  };
  const clearSuffix = (suffix: string) => {
    if (/^\s*[.!?]*\s*$/.test(suffix) || quotedSuffix.test(suffix)) return true;
    // A pending date can also be a separate bare answer after the quoted edit.
    const separator = pendingDate && afterValue.exec(suffix);
    if (!separator) return false;
    const rest = suffix.slice(separator[0].length);
    return rest.startsWith('"') || locateFirst(rest)?.span.start === 0;
  };
  const unclear = (index: number, ambiguous: QuotedField | "unknown") => {
    const prefix = commands.slice(0, index);
    let dateCount = 0;
    // Find boundaries on the masked text so even an unfinished quote hides its contents.
    if (pendingDate) {
      if (hasDateCandidate(prefix)) dateCount++;
      // Field colons and periods in month abbreviations do not start answers.
      const separators = [...masked.matchAll(new RegExp(answerSeparator, "gi"))].filter(({ index: at, 0: separator }) => {
        if (at < index) return false;
        const end = at + separator.length;
        if (separator.startsWith(":")) return !assignedValue.test(masked.slice(0, end));
        if (separator.startsWith(".") && /^\d/.test(masked.slice(end))) {
          const word = /[a-z]+$/i.exec(masked.slice(0, at));
          if (word && monthIndex(word[0].toLowerCase()) >= 0) return false;
        }
        return true;
      });
      for (const [i, separator] of separators.entries()) {
        const begin = separator.index + separator[0].length;
        const clause = masked.slice(begin, separators[i + 1]?.index);
        const intro = dateCommand.exec(clause)?.[0] ?? /^(?:(?:or|on)\s+)+(?:the\s+)?/i.exec(clause)?.[0] ?? "";
        const value = clause.slice(intro.length);
        if (value.startsWith('"')) {
          if (!completeDate(begin + intro.length)) continue;
          if (!intro) standaloneQuotedDate = true;
          dateCount++;
        } else {
          // A bare candidate must start the clause. It can compete even if
          // the stub has no year or month to resolve it against.
          if (hasDateCandidate(value.split('"')[0], !intro)) dateCount++;
        }
      }
    }
    return { commands: prefix, unresolvedDate, competingDates: dateCount > 1, values, choices, factArguments, remixArgument, hasQuotedAssignment, standaloneQuotedDate, ambiguous };
  };
  let match: RegExpExecArray | null;
  while ((match = start.exec(masked))) {
    if (!match[1]) {
      const span = spans.get(match.index)!;
      const prefix = masked.slice(0, match.index);
      const unfinished = new RegExp(String.raw`\b${fields}\b${description}$`, "i").exec(prefix);
      if (unfinished) return unclear(match.index, unfinished[1].toLowerCase() as QuotedField);
      const intro = choiceIntro.exec(prefix);
      if (intro) {
        hasQuotedAssignment = true;
        const suffix = masked.slice(span.end + 1);
        const label = intro[1] ? null : choiceLabel.exec(suffix);
        const choice = quotedChoice(span.value, intro[1] || label?.[1]);
        if (span.end === raw.length || !choice || !clearSuffix(suffix.slice(label?.[0].length))) return unclear(match.index, "unknown");
        readPlainChoices(commands.slice(choiceStart, match.index), choices);
        Object.assign(choices, choice);
        choiceStart = span.end + 1;
        continue;
      }
      // Only restore a date literal when the date parser accounts for the entire span.
      const explicitDate = quotedDateIntro.test(masked.slice(0, match.index + 1));
      if (pendingDate || explicitDate) {
        const value = completeDate(match.index);
        if (value) {
          if (!prefix.trim() || (beforeAnswer.test(prefix) && (hasQuotedAssignment || commandStart.test(prefix) || hasDateCandidate(prefix)))) standaloneQuotedDate = true;
          commands = commands.slice(0, match.index + 1) + value + commands.slice(span.end);
          continue;
        }
        // An explicit date owns its literal even when we cannot parse it.
        if (explicitDate) {
          unresolvedDate = true;
          continue;
        }
      }
      const clause = prefix.split(nextCommand).at(-1) ?? "";
      const factIntro = /\b(keep|include|add|print|unkeep|drop|remove|hide)\s+(?:the\s+)?$/i.exec(clause);
      const vibeIntro = /\b(?:feel|look)(?:s)?\s+(?:like|more)\s+$/i.test(clause) && /\b(?:remix|regenerate|redo|art|make it)\b/i.test(prefix);
      if ((factIntro || vibeIntro) && span.end < raw.length && clearSuffix(masked.slice(span.end + 1))) {
        if (factIntro) factArguments.push({ verb: factIntro[1].toLowerCase(), value: span.value, index: match.index });
        else remixArgument = span.value;
        continue;
      }
      const previous = boundaries.get(span.closing);
      if (previous) return unclear(previous.index, previous.field);
      const named = [...prefix.matchAll(new RegExp(String.raw`\b${fields}\b`, "gi"))].at(-1);
      return unclear(match.index, named ? named[1].toLowerCase() as QuotedField : "unknown");
    }
    const field = match[1].toLowerCase() as QuotedField;
    const clausePrefix = masked.slice(0, match.index).split(new RegExp(SEPARATOR, "i")).at(-1) ?? "";
    const originalTarget = new RegExp(String.raw`\b${editTarget}(${fields})\b`, "iu").exec(clausePrefix);
    if (originalTarget && originalTarget[1].toLowerCase() !== field) return unclear(match.index, originalTarget[1].toLowerCase() as QuotedField);
    // Leave "venue is wrong" for the correction prompt. A quoted name stays literal.
    if (field === "venue" && reportedVenue.test(masked.slice(match.index))) continue;
    if (field === "note" && !includeNote) return unclear(match.index, "unknown");
    // Keep descriptive words ("of the remix") out of command matching without shifting offsets.
    const descriptionStart = match.index + field.length;
    const width = match[2].length;
    commands = commands.slice(0, descriptionStart) + " ".repeat(width) + commands.slice(descriptionStart + width);
    if (match[3]) hasQuotedAssignment = true;
    if (values[field] !== undefined) return unclear(match.index, field);
    if (!match[3]) {
      // An unquoted value must finish the message. Keep it out of every command rule.
      const tail = masked.slice(start.lastIndex);
      if (match[0].includes('"') || tail.includes('"') || nextCommand.test(tail)) return unclear(match.index, field);
      // A separate bare date after this value can compete with an earlier answer.
      // Use the same masked clause scan as other unclear field boundaries.
      if (pendingDate) {
        const boundary = unclear(match.index, field);
        if (boundary.competingDates) return boundary;
      }
      values[field] = tidy(raw.slice(start.lastIndex));
      commands = commands.slice(0, start.lastIndex);
      break;
    }
    const { value, closing, end } = spans.get(start.lastIndex - 1)!;
    if (end === raw.length) return unclear(match.index, field);
    boundaries.set(closing, { field, index: match.index });
    if (!clearSuffix(masked.slice(end + 1))) return unclear(match.index, field);
    values[field] = value;
    start.lastIndex = end + 1;
  }
  readPlainChoices(commands.slice(choiceStart), choices);
  return { commands, unresolvedDate, values, choices, factArguments, remixArgument, hasQuotedAssignment, standaloneQuotedDate, competingDates: false, ambiguous: undefined };
}

const VIBES = ["neon", "70s", "moodier", "minimal", "risograph"] as const;

const ask = (question: string, options?: string[], field?: AskField): Action => ({ type: "ask_user", question, ...(options?.length ? { options } : {}), ...(field ? { field } : {}) });

// Budget the complete reply, including any clarification or recovery instructions.
// The action cards still show each full value if the summary has to be shorter.
function summarize(count: number, details: string, render: (summary: string) => string): string {
  const reply = render(details);
  return reply.length <= LIMITS.reply ? reply : render(`${count} ${count === 1 ? "change" : "changes"}`);
}

function proposal(actions: Action[], state: StateSummary, clarification = ""): AgentPlan {
  const questions = actions.filter((a) => a.type === "ask_user");
  const kept = actions.filter((a) => a.type !== "ask_user").slice(0, LIMITS.actions - questions.length);
  const list = kept.map((a) => describeAction(a, state).replace(/^./, (c) => c.toLowerCase()));
  const joined = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0];
  const reply = kept.length ? summarize(kept.length, joined, (summary) =>
    `Here is what I would change: ${summary}. Nothing changes until you apply it.${clarification ? " " + clarification : ""}`
  ) : clarification;
  return { reply, actions: [...kept, ...questions] };
}

function fromMessage(message: string, state: StateSummary): AgentPlan {
  return planCommands(quotedValues(message.trim()), state);
}

function planCommands(quoted: ReturnType<typeof quotedValues>, state: StateSummary, includeNote = false): AgentPlan {
  if (quoted.ambiguous === "unknown") return { reply: "I could not place the quoted text.", actions: [ask("Which field should I change?")] };
  if (quoted.ambiguous) return { reply: `I could not tell where the ${quoted.ambiguous} ends.`, actions: [ask(`What should the ${quoted.ambiguous} be?`, undefined, quoted.ambiguous)] };
  for (const field of (includeNote ? ["title", "subtitle", "note"] as const : ["title", "subtitle"] as const)) {
    const value = quoted.values[field];
    const max = field === "title" ? LIMITS.title : field === "note" ? LIMITS.note : LIMITS.subtitle;
    if (value !== undefined && (!value.trim() || value.length > max || /[<>]/.test(value))) return { reply: `I need a usable ${field} to propose it.`, actions: [ask(`What should the ${field} be?`, undefined, field)] };
  }
  const raw = quoted.commands;
  const t = raw.toLowerCase();
  const actions: Action[] = [];
  const year = stateYear(state);
  let dateAsk: AgentPlan | undefined;

  // a demo-only switch so the failure and recovery path is reproducible without a provider
  if (/\bsimulate\b.*\b(fail|failure)\b|\bforce\b.*\bfail/.test(t)) {
    return { reply: "I will try to remix the art, and this run is set to fail so you can see how recovery works. Nothing changes until you apply it.", actions: [{ type: "remix_art", simulate: "failure" }] };
  }

  // date
  if (quoted.unresolvedDate || t.split(nextCommand).some((clause) => /\bdate\s*:/.test(clause) || /\bdate\b/.test(clause) && dateCue.test(clause))) {
    const intro = dateAssignment.exec(raw);
    const found = quoted.unresolvedDate ? null : findDate(intro ? raw.slice(intro.index + intro[0].length) : raw, year, stubMonth(state));
    if (found?.real) actions.push({ type: "set_fact", field: "date", value: found.iso });
    else
      dateAsk = {
        reply: found ? `${found.iso} is not a real calendar date.` : "I could not find a date in that.",
        actions: [ask("Which date was it? Give a day, month and year, like 12 Oct 2024.", undefined, "date")],
      };
  }
  // A mention such as "keep the venue" needs no follow-up.
  const venue = quoted.values.venue;
  const venueEdit = venueRequest.test(t) || /^(?:the\s+)?venue[.?!]?$/.test(t);
  const usableVenue = venue && venue.trim() && venue.length <= LIMITS.value && !/[<>]/.test(venue) ? venue : undefined;
  if (usableVenue) actions.push({ type: "set_fact", field: "venue", value: usableVenue });
  // title and subtitle
  for (const field of (includeNote ? ["title", "subtitle", "note"] as const : ["title", "subtitle"] as const)) {
    const v = quoted.values[field];
    if (v) actions.push({ type: "set_text", field, value: v });
  }
  // keep / unkeep a fact by its label
  const factRequests = new Map<string, "keep" | "unkeep">();
  const factEvents: { index: number; id: string; keep: boolean; kept: boolean }[] = [];
  let factNeedsClarification = false;
  let offset = 0;
  const factClauses = t.split(nextCommand);
  for (const [clauseNumber, clause] of factClauses.entries()) {
    const index = t.indexOf(clause, offset);
    offset = index + clause.length;
    const intents = [...clause.matchAll(/\b(keep|include|add|print|unkeep|drop|remove|hide)\b/g)].map(([verb]) => /^(keep|include|add|print)$/.test(verb) ? "keep" as const : "unkeep" as const);
    if (intents.length && !/\b(date|venue|title|subtitle)\b/.test(clause)) {
      let match = requestedFact(clause, state.facts);
      // Conjunctions split "keep and remove Encore" into a verb-only clause
      // and a target clause. Let both verbs apply to that same named row.
      const next = factClauses[clauseNumber + 1];
      if (!match.fact && !match.ambiguous && next && /\b(keep|include|add|print|unkeep|drop|remove|hide)\b/.test(next)) {
        match = requestedFact(next, state.facts);
      }
      if (match.ambiguous) factNeedsClarification = true;
      else if (match.fact) for (const keep of intents) factEvents.push({ index, id: match.fact.id, keep: keep === "keep", kept: match.fact.kept });
    }
  }
  for (const { verb, value, index } of quoted.factArguments) {
    const match = requestedFact(value.toLowerCase(), state.facts);
    if (match.ambiguous) factNeedsClarification = true;
    else if (match.fact) factEvents.push({ index, id: match.fact.id, keep: /^(keep|include|add|print)$/.test(verb), kept: match.fact.kept });
  }
  for (const id of new Set(factEvents.map(({ id }) => id))) {
    if (new Set(factEvents.filter((event) => event.id === id).map(({ keep }) => keep)).size > 1) factNeedsClarification = true;
  }
  for (const event of factEvents.sort((a, b) => a.index - b.index)) {
    if (factNeedsClarification && new Set(factEvents.filter((candidate) => candidate.id === event.id).map(({ keep }) => keep)).size > 1) continue;
    if (event.kept === event.keep) factRequests.delete(event.id);
    else factRequests.set(event.id, event.keep ? "keep" : "unkeep");
  }
  for (const [value, field] of factRequests) actions.push({ type: "set_fact", field, value });
  // style, material, finish
  const { edition, material, finish } = quoted.choices;
  if (edition && edition !== state.edition) actions.push({ type: "set_style", edition });
  if (material && material !== state.material) actions.push({ type: "set_material", material });
  if (finish && finish !== state.finish) actions.push({ type: "set_finish", finish });

  // art
  const remixCue = /\b(remix|regenerate|redo|new art|another version|moodier|neon|70s|vibe|mood|summer|retro)\b|\bmake it (feel|look|moodier|brighter|darker)\b|\bfeel like\b/.test(t);
  if (remixCue) {
    const chip = VIBES.find((v) => t.includes(v));
    const feel = /\b(?:feel|look)(?:s)?\s+(?:like|more)\s+(.+)$/i.exec(raw)?.[1];
    const rest = /\bmake it\s+(.+)$/i.exec(raw)?.[1];
    const vibe = quoted.remixArgument ?? chip ?? (feel ? tidy(feel) : undefined) ?? (rest ? tidy(rest) : undefined);
    const clean = vibe && vibe.length <= LIMITS.vibe && !/[<>]/.test(vibe) && !/\b(remix|art)\b/i.test(vibe) ? vibe : undefined;
    actions.push({ type: "remix_art", ...(clean ? { vibe: clean } : {}) });
  }
  if (/\b(show|flip|see|view|turn)\b.*\b(back|reverse)\b|\bback of\b/.test(t)) actions.push({ type: "show_back" });

  // Chat stores one pending field. Ask for the venue first, as on a venue-only turn.
  if (!usableVenue && (venue !== undefined || venueEdit)) {
    return proposal([...actions, ask("Where was it?", undefined, "venue")], state, "I need the venue's name to change it.");
  }
  if (factNeedsClarification) {
    return proposal([...actions, ask("Which optional fact should I keep or remove, and what should I do with it?")], state, "Please clarify which optional fact to keep or remove.");
  }
  if (dateAsk) {
    return proposal([...actions, ...dateAsk.actions], state, dateAsk.reply + (actions.length ? " The date stays as it is until you give it." : ""));
  }
  if (!actions.length) {
    const question = raw.endsWith("?");
    return {
      reply: question
        ? "I can only answer from the facts on your stub. Ask me to change something and I will propose it."
        : "I can fix a fact, change the style, material or finish, remix the art or show the back. Try “switch to letterpress and remix the art”.",
      actions: [],
    };
  }
  return proposal(actions, state);
}

const REASON_WORDS: Record<string, string> = {
  art_limit: "the daily art limit was reached",
  rate_limited: "there were too many requests",
  provider_unavailable: "the art service did not respond",
  network: "the connection dropped",
  invalid_value: "that value did not pass validation",
  not_found: "that fact is not on this stub",
  unchanged: "it was already set that way",
  unavailable: "that is not available from here",
};

/** Core corrections can only return not_found when the matching rows are ambiguous. */
export function ambiguousCoreField(result: ActionResult): "date" | "venue" | "title" | undefined {
  if (result.status === "applied" || result.code !== "not_found") return undefined;
  const a = result.action;
  if (a.type === "set_fact" && (a.field === "date" || a.field === "venue")) return a.field;
  if (a.type === "set_text" && a.field === "title") return a.field;
  return undefined;
}

/** Avoid suggesting a retry after cancellation or when the saved version is uncertain. */
export function needsRemixCheck({ action, status, code }: ActionResult): boolean {
  return action.type === "remix_art" && status !== "applied" && (code === "version_conflict" || code === "commit_unknown" || code === "canceled");
}

function remixFollowUp({ action, status, code }: ActionResult): AgentPlan | undefined {
  if (action.type !== "remix_art") return undefined;
  if (code === "canceled") {
    return { reply: "You canceled the remix. The art service may still finish, but the app will ignore the result locally.", actions: [] };
  }
  if (code === "commit_unknown") {
    return { reply: "I couldn't confirm whether the new art was applied or saved. Check the open design and your wall before generating again.", actions: [] };
  }
  if (code === "version_conflict") {
    return { reply: "The draft and saved project histories differ. Please reopen the project from your wall.", actions: [] };
  }
  if (status === "rejected") {
    let reply = "The art remix was declined.";
    if (code === "review_required") reply = "Review the required details in Facts before remixing the art.";
    if (code === "needs_review") reply = "Your new art is ready for review. You can apply it to your stub.";
    if (code === "art_unverifiable") reply = "I cannot compare the two copies of an earlier picture, so the new art is on hold. Discard it and try again, or reopen the project.";
    if (code === "project_removed") reply = "This project was removed from this device. This open draft cannot start another art generation request.";
    if (code === "project_changed") reply = "The project changed or was removed, so the new art was not applied. Check your wall and reopen the project if available.";
    if (code === "busy") reply = "Art generation is already in progress.";
    return { reply, actions: [] };
  }
  if (status !== "failed" || action.procedural) return undefined;
  const reason = REASON_WORDS[code ?? ""] ?? "something went wrong";
  const retry: Action = { type: "remix_art", ...(action.vibe ? { vibe: action.vibe } : {}) };
  return {
    reply: `The art was not remixed: ${reason}. I can use procedural art instead, which needs no art service, or try the remix again.`,
    actions: [{ ...retry, procedural: true }, retry],
  };
}

function fromResults(results: ActionResult[], state: StateSummary): AgentPlan {
  const done = results.filter((r) => r.status === "applied");
  const failed = results.filter((r) => r.status !== "applied");
  const where = `Your stub is ${editionLabel(state.edition)}, ${state.material}, ${state.finish}, with ${state.versions} ${state.versions === 1 ? "version" : "versions"}.`;
  const summary = done.map((r) => describeDone(r.action, state)).join("; ");
  const report = (render: (details: string) => string) => summarize(done.length, summary, render);
  if (!failed.length) {
    const recovered = done.some((r) => r.action.type === "remix_art" && r.action.procedural);
    if (recovered) return { reply: report((details) => `Recovered: ${details}. It is procedural art, labelled simulated. ${where} Say “remix the art” to try generated art again.`), actions: [] };
    return { reply: report((details) => `Done: ${details}. ${where}`), actions: [] };
  }
  const conflicts = [...new Set(failed.map(ambiguousCoreField).filter((field) => field !== undefined))];
  const applied = done.length ? ` ${summary} went through.` : "";
  const check = failed.find(needsRemixCheck);
  if (conflicts.length || check) {
    const remix = check ?? failed.find((r) => r.action.type === "remix_art" && (r.status === "rejected" || !r.action.procedural));
    const fields = conflicts.join(", ");
    const conflict = fields ? `I could not identify a unique ${fields} fact to change. Please review the conflicting ${fields} rows on your stub.` : "";
    const otherFailures = failed.some((r) => r !== remix && !ambiguousCoreField(r)) ? "Other changes also could not be applied." : "";
    const followUp = remix && remixFollowUp(remix);
    const reply = [conflict, otherFailures, followUp?.reply].filter(Boolean).join(" ");
    const progress = reply.length + applied.length <= LIMITS.reply ? applied : " Other changes went through.";
    return { reply: reply + progress, actions: followUp?.actions ?? [] };
  }
  const first = failed[0];
  const followUp = remixFollowUp(first);
  if (followUp) {
    const reply = report((details) => {
      if (done.length) return `${followUp.reply} ${details} went through.`;
      return first.status === "failed" ? `${followUp.reply} Your stub is unchanged.` : followUp.reply;
    });
    return { ...followUp, reply };
  }
  const reason = REASON_WORDS[first.code ?? ""] ?? "something went wrong";
  const failure = (message: string) => report((details) => `${message} ${done.length ? `${details} went through.` : "Your stub is unchanged."}`);
  const a = first.action;
  if (a.type === "set_fact" || a.type === "set_text") {
    return { reply: failure(`I could not apply that: ${reason}.`), actions: [a.type === "set_fact" ? (a.field === "date" || a.field === "venue" ? ask(a.field === "date" ? "Which date was it? Give a day, month and year." : "Where was it?", undefined, a.field) : ask("What should it say instead?")) : ask("What should it say instead?", undefined, a.field)] };
  }
  return { reply: failure(`I could not apply ${describeAction(a, state).replace(/^./, (c) => c.toLowerCase())}: ${reason}.`), actions: [] };
}

const FIELD_LABEL: Record<AskField, string> = { date: "date", venue: "venue", title: "title", subtitle: "subtitle", note: "note" };
const FIELD_MAX: Record<AskField, number> = { date: LIMITS.value, venue: LIMITS.value, title: LIMITS.title, subtitle: LIMITS.subtitle, note: LIMITS.note };

function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Find an optional fact only when its ID or a meaningful label prefix is named as a whole phrase. */
function requestedFact(clause: string, facts: StateSummary["facts"]): { fact?: StateSummary["facts"][number]; ambiguous: boolean } {
  const eligible = facts.filter((fact) => fact.provenance !== "pending");
  const idMatches = eligible.filter((fact) => fact.id.length > 0 && new RegExp(`(?<![\\p{L}\\p{N}])${escaped(fact.id)}(?![\\p{L}\\p{N}])`, "iu").test(clause));
  // IDs with an ID-like marker (for example, "show-2") are explicit references.
  // Plain words can be IDs too, but only when no label text also matches.
  const ids = idMatches.filter((fact) => /[-_\d]/.test(fact.id));
  if (ids.length === 1) return { fact: ids[0], ambiguous: false };
  if (ids.length > 1) return { ambiguous: true };

  const labels = eligible.flatMap((fact) => {
    const prefix = fact.label.toLowerCase().split(/[:(]/)[0].trim();
    if (prefix.length < 3) return [];
    const words = prefix.split(/\s+/);
    for (let count = words.length; count > 0; count--) {
      const phrase = words.slice(0, count).map(escaped).join("\\s+");
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?![\\p{L}\\p{N}])`, "iu");
      if (pattern.test(clause)) return [{ fact, length: count }];
    }
    return [];
  });
  if (labels.length === 0 && idMatches.length === 1) return { fact: idMatches[0], ambiguous: false };
  if (labels.length === 0 && idMatches.length > 1) return { ambiguous: true };
  if (!labels.length) return { ambiguous: false };
  const longest = Math.max(...labels.map(({ length }) => length));
  const best = labels.filter(({ length }) => length === longest);
  return best.length === 1 ? { fact: best[0].fact, ambiguous: false } : { ambiguous: true };
}

/**
 * A request can open a new instruction.
 * A bare field word is not enough. "The Venue" or "Title Bar" can be a literal answer.
 */
export const INSTRUCTION = new RegExp(String.raw`(?:^|[,:;]|\b${CONJUNCTION}\b)[\s,.:;!-]*${LEAD}${requestStart}`, "i");
const FIELD_STATEMENT = new RegExp(fieldIntro("(?:date|venue|title|subtitle)"), "i");
const FIELDS = ["date", "venue", "title", "subtitle"];
/** An explicit instruction naming a field other than the one being asked about, wherever it sits in the message. */
export function namesOtherField(raw: string, field?: string): boolean {
  if (field !== "venue" && venueRequest.test(raw)) return true;
  return FIELDS.filter((f) => f !== field).some((f) => new RegExp(String.raw`\b(?:${EDIT_VERB})\s+(?:the\s+)?${f}\b|\bthe\s+${f}\s+(?:is|was|should be)\b`, "i").test(raw));
}
function isInstruction(raw: string, state: StateSummary, parsed: ReturnType<typeof quotedValues>, field?: string): boolean {
  if (parsed.hasQuotedAssignment) return true;
  return (INSTRUCTION.test(raw) || FIELD_STATEMENT.test(raw) || namesOtherField(raw, field)) && planCommands(parsed, state).actions.length > 0;
}

/**
 * Translates an answer to the pending question into a typed proposal. Returns undefined when the message is a change
 * of topic (the caller plans it as a new request, which clears the pending question). An answer that can't be used
 * asks again, with a reason: it never goes quiet. The result is a proposal only; the owner still taps Apply.
 */
export function resolvePending(message: string, pending: PendingQuestion, state: StateSummary): AgentPlan | undefined {
  const raw = message.trim();
  const isOption = !!pending.options?.some((o) => o.toLowerCase() === raw.toLowerCase());
  const again = (why: string): AgentPlan => ({ reply: why, actions: [ask(pending.question, pending.options, pending.field)] });
  if (!isOption && (pending.field === "title" || pending.field === "subtitle" || pending.field === "venue" || pending.field === "note") && /^["'“‘]/.test(raw)) {
    return planCommands(quotedValues(`set ${pending.field} to ${raw}`, false, pending.field === "note"), state, pending.field === "note");
  }
  const parsed = isOption ? undefined : quotedValues(raw, pending.field === "date");
  const dateInput = pending.field === "date" ? parsed : undefined;
  if (dateInput?.competingDates) return again("I found more than one possible date.");
  if (!isOption && raw.endsWith("?") && !dateInput?.standaloneQuotedDate) return undefined;
  const answer = isOption ? pending.options!.find((o) => o.toLowerCase() === raw.toLowerCase())! : tidy(dateInput?.commands ?? raw);
  const found = pending.field === "date" && !dateInput?.unresolvedDate ? locateDate(answer, stateYear(state), stubMonth(state)) : null;
  // Even an ambiguous date ("the 12th or 13th") is an answer, not a change of topic.
  const attempt = dateInput && (found || hasDateCandidate(answer));
  if (parsed && !attempt && isInstruction(raw, state, parsed, pending.field)) return undefined;
  if (pending.field === "date") {
    // whatever else was said alongside the date answer ("the 12th and make it moodier") is planned too, minus the date's own words
    const others = (): Action[] => {
      if (!dateInput) return [];
      const commands = found ? without(answer, found.span) : answer;
      return planCommands({ ...dateInput, commands }, state).actions.filter((a) => !(a.type === "ask_user" && a.field === "date") && !(a.type === "set_fact" && a.field === "date"));
    };
    const reask = (why: string): AgentPlan => {
      const kept = others().filter((a) => a.type !== "ask_user");
      return kept.length ? proposal([...kept, ask(pending.question, pending.options, pending.field)], state, `${why} The date stays as it is until you give it.`) : again(why);
    };
    if (!found) return reask("I could not find a date in that.");
    if (!found.real) return reask(`${found.iso} is not a real calendar date.`);
    const dateAction: Action = { type: "set_fact", field: "date", value: found.iso };
    return proposal([dateAction, ...others()], state);
  }
  const label = FIELD_LABEL[pending.field];
  if (!answer) return again(`I need a ${label} to propose it.`);
  if (answer.length > FIELD_MAX[pending.field] || /[<>]/.test(answer)) return again(`That ${label} is too long or has characters I cannot use, so nothing is proposed.`);
  const action: Action = pending.field === "venue" ? { type: "set_fact", field: "venue", value: answer } : { type: "set_text", field: pending.field, value: answer };
  return proposal([action], state);
}

/** One turn: a plan for a new message, or the follow-up to results. Always valid. */
export function planDemo(req: AgentRequest): AgentPlan {
  const answered = req.message !== undefined && req.pending ? resolvePending(req.message, req.pending, req.state) : undefined;
  const plan = answered ?? (req.message !== undefined ? fromMessage(req.message, req.state) : fromResults(req.results ?? [], req.state));
  const checked = parsePlan(plan, { allowSimulate: true });
  return checked.ok ? checked.value : { reply: "I could not turn that into a safe change.", actions: [] };
}
