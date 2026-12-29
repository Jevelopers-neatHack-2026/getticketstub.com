import type { EventData } from "../types";

// Brand art prompt (brand-kit/docs/imagery.md): text-free painterly scene, research facts as
// constraints with their opposites as negatives, one Ticket Orange accent, empty dark top third.

const ORANGE = "Ticket Orange #E4572E";

const NEGATION = /\b(?:no|not|without|never|neither)\b/;
const CLAUSE_BREAK = new RegExp(`,|(?=${NEGATION.source})`);
const PHRASE_BREAK = /[;:·!]|(?<!\d)\.|\.(?!\d)|\b(?:but|yet|however|although|though)\b/;
const RAIN = /(?:rain(?:s|y|ed|fall|ing|storms?)?|drizzl(?:e[ds]?|ing|y)|shower[sy]?)/.source;
const RAIN_OBSERVATION = new RegExp(String.raw`\b${RAIN}\b`);
const SNOW_OBSERVATION = /\bsnow(?:s|y|ed|fall|ing|storms?)?\b/;
const MODIFIERS = /(?:(?:light|heavy|scattered|occasional|freezing|blowing|drifting|patchy|moderate|intermittent|persistent|torrential)\s+)*/.source;
const PRECIPITATION = String.raw`(?:snow\w*|${RAIN}|hail|sleet)`;
const MEASURED_SUBJECT = String.raw`${MODIFIERS}${PRECIPITATION}\b`;
const WEATHER_SUBJECT = String.raw`${MODIFIERS}(?:${PRECIPITATION}|dry|(?:clear|sun\w*)(?:\s+sk(?:y|ies))?)\b`;

function subjectList(subject: string): string {
  const join = /(?:\s*,\s*(?:(?:and|or|nor)\s+)?|\s+(?:and|or|nor)\s+)/.source;
  return String.raw`\b(${subject}(?:${join}${subject})*)`;
}

const UNIT = /\s*(?:mm|cm|inches|inch|in)\b/.source;
const AMOUNT = /(?<![\w.])(?:\d+(?:\.\d+)?|\.\d+)/.source + UNIT;
const ZERO_AMOUNT = /(?<![\w.])(?:0+(?:\.0+)?|\.0+)/.source + UNIT;
const BEFORE_SUBJECT = /\s+(?:of\s+)?/.source;
const OPEN_PAREN = /(?:\(\s*)?/.source;
const AFTER_SUBJECT = /\s*(?::\s*)?/.source + OPEN_PAREN;
const ZERO_PERCENT = /(?<![\w.])(?:0+(?:\.0+)?|\.0+)\s*%/.source;
const PROBABILITY_AMOUNT = /(?<![\w.])(?:\d+(?:\.\d+)?|\.\d+)\s*%/.source;
const PROBABILITY_KIND = /(?:chance|probability|risk)/.source;
const PROBABILITY_SUFFIX = String.raw`(?:\s+${PROBABILITY_KIND}\b)?`;
const PROBABILITY_LABEL = String.raw`(?:${PROBABILITY_KIND}\s+of\s+)?${WEATHER_SUBJECT}${PROBABILITY_SUFFIX}`;
const AFTER_PERCENT = String.raw`\s*(?:${PROBABILITY_KIND}\s+)?(?:of\s+)?`;

const AUXILIARY = /(?:is|are|was|were|has|have|had|will|would|shall|should|can|could|may|might|do|does|did)/.source;
const ADVERBS = /(?:(?:[a-z]+ly|just|still|even|ever)\s+)*/.source;
const NEGATIVE_START = String.raw`${ADVERBS}(?:${AUXILIARY}\s+${ADVERBS})?(?:not|never)\b`;
const ANSWER_SEPARATOR = /\s*:\s*/.source;
const MEASUREMENT = String.raw`(?:${AMOUNT}|${PROBABILITY_AMOUNT})`;
const TEXT_ANSWER = String.raw`(?:no|none|yes)\b|${NEGATIVE_START}`;
const ANSWER = new RegExp(String.raw`^(?:${TEXT_ANSWER}|${OPEN_PAREN}${MEASUREMENT})`);
const FORECAST_WORD = /(?:expected|observed|forecast(?:ed)?|predicted|reported|recorded|detected|seen|present|likely|anticipated|possible)\b/.source;
const WEATHER_FIELD = String.raw`\b${PROBABILITY_LABEL}${ANSWER_SEPARATOR}`;
const MEASURED_FIELD = String.raw`\b${PROBABILITY_LABEL}${AFTER_SUBJECT}${MEASUREMENT}`;
const ANSWERED_FIELD = String.raw`(?:${WEATHER_FIELD}(?:${TEXT_ANSWER}|${FORECAST_WORD})|${MEASURED_FIELD})`;
// Plural auxiliaries such as "are" can govern the whole coordinated subject.
const INDEPENDENT_VERB = /(?:is|was|has|had|will|would|can|could|does|did|falls|fell|occurs|occurred)\b/.source;
const TEXT_FORECAST = String.raw`(?:${WEATHER_FIELD}|\b${WEATHER_SUBJECT}\s+${INDEPENDENT_VERB})`;
const WEATHER_LIST = subjectList(PROBABILITY_LABEL);
// "No snow" is its own observation. In "Rain: no Snow: yes", snow has a separate answer.
const DENIED_SUBJECT = String.raw`\s+(?!${TEXT_FORECAST}|${MEASURED_FIELD})(${PROBABILITY_LABEL})`;
const SHORT_DENIAL = String.raw`(?:none|no(?!${DENIED_SUBJECT}))\b`;
const NEGATIVE_ANSWER = new RegExp(
  WEATHER_LIST + ANSWER_SEPARATOR + String.raw`(?:${SHORT_DENIAL}|(?:not|never)(?:\s+at\s+all)?(?=\s*(?:[;,.!]|$)))`,
  "g",
);
const REPEATED_DENIAL = new RegExp(String.raw`\b(${PROBABILITY_LABEL})${ANSWER_SEPARATOR}no${DENIED_SUBJECT}`, "g");
const AFFIRMATIVE_ANSWER = new RegExp(String.raw`\b(${PROBABILITY_LABEL})${ANSWER_SEPARATOR}yes\b`, "g");
const NEGATIVE_SUBJECT = WEATHER_LIST + /(?:\s*:\s*|\s+)/.source + NEGATIVE_START;
const OCCURRENCE = /(?:occurring|occur(?:red)?|fall(?:ing|en)?|fell)\b/.source;
const NEGATIVE_PREDICATE = new RegExp(
  NEGATIVE_SUBJECT +
  String.raw`\s+${ADVERBS}(?:(?:be|been|going\s+to|about\s+to)\s+)*` +
  String.raw`(?:${FORECAST_WORD}(?:\s+to\s+(?:(?:be|have)\s+)?${OCCURRENCE}|(?!\s+to\b))|${OCCURRENCE}|in\s+(?:the\s+)?forecast\b)`,
  "g",
);
const UNCLASSIFIED_NEGATIVE_PREDICATE = new RegExp(
  NEGATIVE_SUBJECT + String.raw`(?:(?!${PHRASE_BREAK.source})[^,])*`, "g",
);
const WEATHER_LIST_ITEM = new RegExp(/^\s*(?:(?:and|or|nor)\s+)?/.source + WEATHER_SUBJECT);
const AFFIRMATIVE_PREDICATE = new RegExp(
  String.raw`^\s+(?:${INDEPENDENT_VERB}|${FORECAST_WORD})`,
);

const INDEPENDENT_ASSERTION = new RegExp(String.raw`\band\s+(?=it\b|${WEATHER_SUBJECT}\s+${INDEPENDENT_VERB})`, "g");
const WEATHER_SENTENCE = String.raw`(?:${WEATHER_SUBJECT}[ \t]+(?!(?:and|or|nor)\b)[a-z]|(?:it|there)[ \t]+)`;
const TIME_INTRODUCTION = /(?:(?:at|by|after|before|during|around|overnight|later|this)(?:[ \t]+[a-z0-9]+)*,?[ \t]+)?/.source;
const TEXT_OBSERVATION_LINE = new RegExp(
  String.raw`(?:\r\n?|\n)[ \t]*(?=${WEATHER_FIELD}|${TIME_INTRODUCTION}${WEATHER_SENTENCE})`,
  "g",
);
const CONTINUED_LINE = /\b(?:and|or|nor|no|without|neither|not|never|of|to|like|than|with)[ \t]*$/;
const STANDALONE_NEGATIVE_ANSWER = /:[ \t]*(?:no|not|never)[ \t]*$/;

// A leading zero measures the next subject only if that subject has no answer of its own.
const ZERO_PROBABILITY_BEFORE = new RegExp(
  String.raw`(?:\b(${PROBABILITY_LABEL})${AFTER_SUBJECT})?${ZERO_PERCENT}${AFTER_PERCENT}(?!${ANSWERED_FIELD})(${WEATHER_SUBJECT})`, "g",
);
const ZERO_PROBABILITY_AFTER = new RegExp(
  WEATHER_LIST + AFTER_SUBJECT + ZERO_PERCENT + PROBABILITY_SUFFIX, "g",
);
const ZERO_BEFORE = new RegExp(
  String.raw`(?:\b(${MEASURED_SUBJECT})${AFTER_SUBJECT})?${ZERO_AMOUNT}${BEFORE_SUBJECT}(?!${ANSWERED_FIELD})(${MEASURED_SUBJECT})`, "g",
);
const ZERO_AFTER = new RegExp(subjectList(MEASURED_SUBJECT) + AFTER_SUBJECT + ZERO_AMOUNT, "g");
// A reading with its own label ends before a separate text forecast.
const LABELED_ZERO_BEFORE_FORECAST = new RegExp(
  String.raw`(?:${ZERO_PROBABILITY_AFTER.source}|${ZERO_AFTER.source})\)?` +
  String.raw`(?:\s+(?=${TEXT_FORECAST})|[ \t]*[\r\n]\s*(?=\b${WEATHER_SUBJECT}))`,
  "g",
);
const PRECIPITATION_READING = String.raw`${MEASURED_SUBJECT}${AFTER_SUBJECT}${AMOUNT}|${AMOUNT}${BEFORE_SUBJECT}${MEASURED_SUBJECT}`;
const PROBABILITY_READING = String.raw`${PROBABILITY_LABEL}${AFTER_SUBJECT}${PROBABILITY_AMOUNT}|${PROBABILITY_AMOUNT}${AFTER_PERCENT}${WEATHER_SUBJECT}`;
const INDEPENDENT_READING = new RegExp(
  String.raw`(?:[,\r\n]|\band\b)\s*(?=${PRECIPITATION_READING}|${PROBABILITY_READING}|${WEATHER_FIELD})`, "g",
);

function sameCondition(label: string, subject: string): boolean {
  const categories = [RAIN_OBSERVATION, SNOW_OBSERVATION, /\b(?:dry|clear|sun(?:ny|shine)?)\b/, /\bhail\b/, /\bsleet\b/];
  return categories.some(pattern => pattern.test(label) && pattern.test(subject));
}

function denyMeasuredSubject(_: string, label: string | undefined, subject: string): string {
  // "Rain: 0 mm of rainfall" repeats the subject. "Snow: 0 mm of rain" does not.
  const repeated = label && sameCondition(label, subject);
  return `${repeated ? "" : label ?? ""}; no ${subject};`;
}

function denyRepeatedSubject(match: string, label: string, subject: string): string {
  return sameCondition(label, subject) ? `no ${subject}` : match;
}

function normalizeWeather(text: string): string {
  // Open-Meteo appends the place name and optional forecast tag after the measurement.
  return text.toLowerCase()
    .replace(/^(-?\d+(?:\.\d+)?°c max, \d+(?:\.\d+)? mm (?:rain|precipitation)) in .+$/, "$1")
    .replace(/\?/g, ":")
    .replace(/\bwon['’]t\b/g, "will not")
    .replace(/\bcan['’]t\b/g, "can not")
    .replace(/n['’]t\b/g, " not");
}

function weatherClause(event: EventData): { weather: string; negatives: string[] } {
  // Treat each recognizable condition as evidence, not a vote: duplicates cannot
  // settle a disagreement, and a pending row is not an observation.
  const conditions = new Set<string>();
  const denied = new Set<string>();
  const temperatures = new Set<string>();
  const facts = Array.isArray(event?.facts) ? event.facts : [];
  for (const fact of facts) {
    if (!fact || fact.id !== "weather" || fact.provenance === "pending") continue;
    const value = typeof fact.value === "string" ? fact.value.trim() : "";
    if (!value || /^(?:not known yet|unknown|pending|n\/a)$/i.test(value)) continue;
    const answer = normalizeWeather(value);
    const label = normalizeWeather(typeof fact.label === "string" ? fact.label : "");
    const question = label.replace(/[\s:;.!?…]+$/, "");
    const report = !question || label === answer ? answer : `${question}${ANSWER.test(answer) ? ":" : ";"} ${answer}`;
    const text = report
      // Treat showers as part of their condition before moving denials ahead of it.
      .replace(/\b(snow|rain)\s+showers?\b/g, "$1")
      .replace(TEXT_OBSERVATION_LINE, (lineBreak, index: number, text: string) => {
        const before = text.slice(0, index);
        return CONTINUED_LINE.test(before) && !STANDALONE_NEGATIVE_ANSWER.test(before) ? lineBreak : "; ";
      })
      .replace(LABELED_ZERO_BEFORE_FORECAST, "$&; ")
      .replace(ZERO_PROBABILITY_BEFORE, denyMeasuredSubject)
      .replace(ZERO_PROBABILITY_AFTER, "; no $1;")
      .replace(ZERO_BEFORE, denyMeasuredSubject)
      .replace(ZERO_AFTER, "; no $1;")
      .replace(AFFIRMATIVE_ANSWER, "; $1;")
      .replace(REPEATED_DENIAL, denyRepeatedSubject)
      .replace(NEGATIVE_PREDICATE, "no $1;")
      .replace(NEGATIVE_ANSWER, "no $1;")
      .replace(INDEPENDENT_ASSERTION, "; ")
      // Separate new readings and fields before splitting at their colons.
      .replace(INDEPENDENT_READING, "; ")
      // The subject of an unclear negative predicate supplies no evidence.
      .replace(UNCLASSIFIED_NEGATIVE_PREDICATE, ";")
      // A suffix denies only its own word, not the rest of the phrase.
      .replace(/\b([a-z]+)-free\b/g, "; no $1;");
    // Contrast starts a new assertion. A denial also leaves earlier observations intact.
    const phrases = text.split(PHRASE_BREAK);
    for (const phrase of phrases) {
      // Carry negation through weather lists, stopping at independent data such as a temperature.
      let negatedList = false;
      for (const clause of phrase.split(CLAUSE_BREAK)) {
        const explicitNegation = NEGATION.test(clause);
        const listItem = WEATHER_LIST_ITEM.exec(clause);
        const independent = listItem && !/^\s*(?:and|or|nor)\b/.test(clause) && AFFIRMATIVE_PREDICATE.test(clause.slice(listItem[0].length));
        const negated: boolean = explicitNegation || (negatedList && !!listItem && !independent);
        negatedList = negated;
        const target = negated ? denied : conditions;
        if (SNOW_OBSERVATION.test(clause)) target.add("snow");
        if (RAIN_OBSERVATION.test(clause)) target.add("rain");
        if (/\b(?:dry|clear|sun(?:ny|shine)?)\b/.test(clause)) target.add("clear");
        if (!negated) {
          for (const match of clause.matchAll(/(-?\d+(?:\.\d+)?)\s*°\s*c\b/g)) {
            const c = Number(match[1]);
            if (c <= 5) temperatures.add("cold");
            else if (c >= 22) temperatures.add("warm");
          }
        }
      }
    }
  }

  // Different reported conditions, or an explicit denial of the reported
  // condition, are unresolved. Do not emit either side's opposite list.
  const condition = conditions.size === 1 ? [...conditions][0] : undefined;
  const supported = condition && !denied.has(condition) ? condition : undefined;
  const negatives: string[] = [];
  let weather = "";
  if (supported === "snow") {
    weather = "snowy";
    negatives.push("rain", "summer heat", "green leaves");
  } else if (supported === "rain") {
    weather = "rainy, wet reflective streets,";
    negatives.push("snow", "clear blue sky", "harsh sunshine", "dry dusty ground");
  } else if (supported === "clear") {
    weather = "dry, clear air,";
    negatives.push("rain", "puddles", "umbrellas open against rain", "snow");
  }
  // A warm temperature and snow would otherwise produce both snowy and
  // "avoid snow". Leave temperature unspecified in that case.
  if (temperatures.size === 1 && conditions.size <= 1 && !(supported === "snow" && temperatures.has("warm"))) {
    if (temperatures.has("cold")) {
      weather = `cold ${weather}`;
      negatives.push("summer clothing", "bare arms");
    } else {
      weather = `warm ${weather}`;
      negatives.push("winter coats");
      if (!(conditions.has("snow") && denied.has("snow"))) negatives.push("snow");
      negatives.push("frost");
    }
  }
  return { weather: weather.trim(), negatives };
}

function seasonFromDate(dateISO?: string): string {
  if (!dateISO) return "";
  const m = Number(dateISO.slice(5, 7));
  if (!m) return "";
  if (m === 12 || m <= 2) return "winter";
  if (m <= 5) return "spring";
  if (m <= 8) return "summer";
  return "autumn";
}

function sceneFor(event: EventData): { place: string; accent: string; light: string } {
  switch (event.type) {
    case "concert":
      return { place: "the street outside a small concert hall, warm stage glow spilling from the doors", accent: `a ${ORANGE} umbrella`, light: "sodium streetlamps and stage-door neon" };
    case "game":
      return { place: "the approach to a football ground, floodlight towers above the terraces", accent: `a ${ORANGE} scarf`, light: "stadium floodlights cutting through the air" };
    case "show":
      return { place: "a theatre facade with a glowing marquee canopy (no lettering)", accent: `a ${ORANGE} coat`, light: "marquee bulbs and warm foyer light" };
    default:
      return { place: "a gathering place lit late into the night, laptops and lamps glowing through tall windows", accent: `a ${ORANGE} lamp`, light: "warm desk lamps and screen glow" };
  }
}

/** Build the image prompt for an event. `vibe` is a remix chip or free text ("moodier", "sunrise"). */
export function buildArtPrompt(event: EventData, vibe?: string): string {
  const { weather, negatives } = weatherClause(event);
  const season = seasonFromDate(typeof event.dateISO === "string" ? event.dateISO : undefined);
  const scene = sceneFor(event);
  const city = typeof event.city === "string" && event.city.toLowerCase() !== "online" ? ` in ${event.city}` : "";
  const venue = typeof event.venue === "string" && event.venue ? `, inspired by the architecture of ${event.venue} (described, not copied)` : "";
  const mood = vibe?.trim() ? ` Mood: ${vibe.trim()}.` : "";

  const lines = [
    `Illustration only, no text, no letters: ${[weather, season, "evening"].filter(Boolean).join(" ")}${city}, ${scene.place}${venue},`,
    `${scene.light}, lone figure with ${scene.accent} as the only saturated element, everything else muted (ink, cream, copper, faded cyan),`,
    `painterly vintage travel-poster style, vertical 2:3 composition with an empty dark sky in the top third for type.${mood}`,
    `Avoid: text, letters, typography, logos, signage lettering, trademarks, real likenesses, crowds with hands up, more than one orange object${negatives.length ? ", " + negatives.join(", ") : ""}.`,
  ];
  return lines.join("\n");
}
