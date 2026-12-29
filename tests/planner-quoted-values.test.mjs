import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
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
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return nextLoad(url, context);
  },
});
const { planDemo } = await import("../src/customer/studio/agent/planner.ts");
const { AGENT_SCHEMA, LIMITS, parseRequest } = await import("../src/customer/studio/agent/protocol.ts");
const state = { title: "Old", dateISO: "2024-10-11", facts: [], edition: "classic", material: "card", finish: "matte", art: "procedural", versions: 1 };
const plan = (message) => planDemo({ schema: "ticketstub.agent-action/1", state, message });

test("quoted text is preserved and does not trigger commands", () => {
  for (const [field, value] of [["title", "Neon Summer: Foil!"], ["subtitle", "Digital, Don't Remix?"], ["venue", "The Date's Place."]]) {
    const type = field === "venue" ? "set_fact" : "set_text";
    assert.deepEqual(plan(`set the ${field} to “${value}”`).actions, [{ type, field, value }]);
  }
  assert.deepEqual(plan("set title to 'Don't Stop!' ").actions, [{ type: "set_text", field: "title", value: "Don't Stop!" }]);
});

test("separate quoted fields and an explicit trailing remix", () => {
  assert.deepEqual(plan('set title to "Digital Foil" and set venue to "Date Hall", then remix the art').actions, [
    { type: "set_fact", field: "venue", value: "Date Hall" },
    { type: "set_text", field: "title", value: "Digital Foil" },
    { type: "remix_art" },
  ]);
});

test("ambiguous or unfinished quote boundaries ask instead of proposing the value or hidden commands", () => {
  for (const message of ['set title to "Neon" Summer remix', 'set venue to "Date Hall and remix the art']) {
    const actions = plan(message).actions;
    assert.equal(actions.length, 1, message);
    assert.equal(actions[0].type, "ask_user", message);
  }
});

test("quoted answers to pending questions preserve punctuation and allow a separate instruction", () => {
  const pending = { field: "title", question: "What title?" };
  const actions = planDemo({ schema: "ticketstub.agent-action/1", state, pending, message: '"Neon Summer!", then remix the art' }).actions;
  assert.deepEqual(actions, [{ type: "set_text", field: "title", value: "Neon Summer!" }, { type: "remix_art" }]);
});

test("an unquoted field followed by a possible command asks for its boundary", () => {
  const actions = plan("set title to Neon Summer and remix the art").actions;
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, "ask_user");
  assert.equal(actions[0].field, "title");
});

test("smart single quotes keep apostrophes and empty values ask", () => {
  assert.deepEqual(plan("set subtitle to ‘Don’t Stop!’").actions, [{ type: "set_text", field: "subtitle", value: "Don’t Stop!" }]);
  assert.equal(plan('set title to ""').actions[0].type, "ask_user");
});

test("a quoted date in a new title is not an answer to a pending date", () => {
  const pending = { field: "date", question: "Which date?" };
  assert.deepEqual(planDemo({ schema: "ticketstub.agent-action/1", state, pending, message: 'set title to "2024-10-12"' }).actions, [{ type: "set_text", field: "title", value: "2024-10-12" }]);
});

test("field descriptions before the connector preserve quoted punctuation and mask commands", () => {
  for (const field of ["title", "subtitle", "venue"]) {
    const type = field === "venue" ? "set_fact" : "set_text";
    assert.deepEqual(plan(`change the ${field} of the stub to “Foil!”`).actions, [{ type, field, value: "Foil!" }]);
  }
});

test("pending dates use only unquoted candidates in either clause order", () => {
  const pending = { field: "date", question: "Which date?" };
  for (const message of [
    '2024-10-12 and set title to "2024-10-13"',
    'set title to "2024-10-13" and 2024-10-12',
    'set title to "2024-10-13" and set date to 2024-10-12',
  ]) {
    assert.deepEqual(planDemo({ state, pending, message }).actions, [
      { type: "set_fact", field: "date", value: "2024-10-12" },
      { type: "set_text", field: "title", value: "2024-10-13" },
    ], message);
  }
});

test("removing a pending date leaves identical words in a preceding quoted value intact", () => {
  const pending = { field: "date", question: "Which date?" };
  const message = 'set title to "Next month the 12th!" and set date to Next month the 12th';
  assert.deepEqual(planDemo({ state, pending, message }).actions, [
    { type: "set_fact", field: "date", value: "2024-11-12" },
    { type: "set_text", field: "title", value: "Next month the 12th!" },
  ]);
});

test("keep and hide match facts within their own clause after quoted assignments and answers", () => {
  for (const [verb, field, kept] of [["keep", "keep", false], ["hide", "unkeep", true]]) {
    const facts = ["Encore", "Opener"].map((label) => ({ id: label.toLowerCase(), label, kept, provenance: "verified" }));
    for (const pending of [undefined, { field: "title", question: "What title?" }]) {
      const message = `${pending ? "" : "set title to "}"Encore", then ${verb} Opener`;
      assert.deepEqual(planDemo({ state: { ...state, facts }, pending, message }).actions, [
        { type: "set_text", field: "title", value: "Encore" },
        { type: "set_fact", field, value: "opener" },
      ]);
    }
  }
});

test("unquoted values ask before other recognized instructions", () => {
  for (const suffix of ["and flip the stub to the back", ", then please hide Opener", "; try letterpress", "and see the reverse"]) {
    const actions = plan(`set title to Encore ${suffix}`).actions;
    assert.deepEqual(actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]], suffix);
  }
});

test("compound and unrecognized connectors cannot expose quoted commands", () => {
  for (const field of ["title", "subtitle", "venue"]) {
    const type = field === "venue" ? "set_fact" : "set_text";
    assert.deepEqual(plan(`set the ${field} to be “Foil!”`).actions, [{ type, field, value: "Foil!" }]);
    const actions = plan(`set the ${field} to become “Foil!”`).actions;
    assert.deepEqual(actions.map(({ type, field }) => [type, field]), [["ask_user", field]]);
  }
});

test("a competing single quote makes a command-like suffix ambiguous", () => {
  for (const message of ["set title to ‘Artists’ and Remix Night!’", "set title to 'Artists' and Remix Night!'"]) {
    assert.deepEqual(plan(message).actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]]);
  }
});

test("polite command introductions share the same value boundaries", () => {
  for (const lead of ["could you", "would you please", "kindly", "I want you to"]) {
    assert.deepEqual(plan(`set title to Encore and ${lead} remix the art`).actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]]);
    assert.deepEqual(plan(`set title to "Encore" and ${lead} remix the art`).actions, [
      { type: "set_text", field: "title", value: "Encore" }, { type: "remix_art" },
    ]);
  }
});

test("a pending date retains another field's question and permits its follow-up", () => {
  const pending = { field: "date", question: "Which date?" };
  for (const tail of ["set title to Encore and remix the art", 'set title to ""']) {
    const actions = planDemo({ state, pending, message: `2024-10-12 and ${tail}` }).actions;
    assert.deepEqual(actions.map(({ type, field }) => [type, field]), [["set_fact", "date"], ["ask_user", "title"]]);
    const question = actions[1];
    assert.deepEqual(planDemo({ state, pending: question, message: '"Encore!"' }).actions, [{ type: "set_text", field: "title", value: "Encore!" }]);
  }
});

test("quoted pending notes keep literal instructions and accept separate commands", () => {
  const pending = { field: "note", question: "What note?" };
  for (const value of ["Encore and remix the art!", "Meet me and see the back"]) {
    assert.deepEqual(planDemo({ state, pending, message: `“${value}”` }).actions, [{ type: "set_text", field: "note", value }]);
    assert.deepEqual(planDemo({ state, pending, message: `“${value}”, then remix the art` }).actions, [{ type: "set_text", field: "note", value }, { type: "remix_art" }]);
  }
  assert.deepEqual(planDemo({ state, pending, message: `"${"a".repeat(120)}"` }).actions, [{ type: "set_text", field: "note", value: "a".repeat(120) }]);
  assert.deepEqual(planDemo({ state, pending, message: `"${"a".repeat(121)}"` }).actions.map(({ type, field }) => [type, field]), [["ask_user", "note"]]);
});

test("stray double quotes outside later assignments make the boundary ambiguous", () => {
  for (const message of [
    'set title to "Encore" and remix the art"',
    'set venue to “Hall” and remix the art”',
    'set title to "Encore" and remix the art" and set venue to "Hall"',
    'set title to "Encore" and set venue to ‘Hall’ and remix the art"',
  ]) {
    const field = message.startsWith("set venue") ? "venue" : "title";
    assert.deepEqual(plan(message).actions.map(({ type, field }) => [type, field]), [["ask_user", field]], message);
  }
  assert.deepEqual(plan('set title to "Encore" and set venue to ‘Hall 12"’ and remix the art').actions, [
    { type: "set_fact", field: "venue", value: 'Hall 12"' },
    { type: "set_text", field: "title", value: "Encore" },
    { type: "remix_art" },
  ]);
});

test("frame it needs a clear field boundary", () => {
  assert.deepEqual(plan('set title to "Encore" and frame it').actions, [
    { type: "set_text", field: "title", value: "Encore" },
    { type: "set_material", material: "framed" },
  ]);
  assert.deepEqual(plan("set title to Encore and frame it").actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]]);
});

test("mixed assignments to one field ask before interpreting the conflicting text", () => {
  for (const field of ["title", "subtitle", "venue"]) {
    for (const [first, second] of [['"Encore"', "Neon"], ["Neon", '"Encore"']]) {
      const message = `set ${field} to ${first} and set ${field} to ${second}`;
      assert.deepEqual(plan(message).actions.map(({ type, field }) => [type, field]), [["ask_user", field]], message);
    }
  }
  const pending = { field: "note", question: "What note?" };
  const message = '"Encore" and set note to Neon';
  assert.deepEqual(planDemo({ state, pending, message }).actions.map(({ type, field }) => [type, field]), [["ask_user", "note"]]);
});

test("only the final request per fact counts toward the action limit", () => {
  for (const [verb, field, kept] of [["keep", "keep", false], ["hide", "unkeep", true]]) {
    const facts = [{ id: "support", label: "Opener", kept, provenance: "verified" }];
    const run = (message) => planDemo({ state: { ...state, facts }, message }).actions;
    assert.deepEqual(run(`set title to "Encore" and set venue to "Hall" and ${verb} Opener and ${verb} support and flip the stub to the back`), [
      { type: "set_fact", field: "venue", value: "Hall" },
      { type: "set_text", field: "title", value: "Encore" },
      { type: "set_fact", field, value: "support" },
      { type: "show_back" },
    ]);
    assert.deepEqual(run(`${verb} Opener and ${kept ? "keep" : "hide"} support and show the back`), [{ type: "show_back" }]);
  }
});

test("colon assignments and replacements isolate both old and new quoted text", () => {
  for (const field of ["title", "subtitle", "venue"]) {
    const type = field === "venue" ? "set_fact" : "set_text";
    assert.deepEqual(plan(`set ${field}: "Digital Foil!"`).actions, [{ type, field, value: "Digital Foil!" }]);
    assert.deepEqual(plan(`change the ${field} from “Neon” to "Encore"`).actions, [{ type, field, value: "Encore" }]);
  }
});

test("unassigned quoted commands require clarification", () => {
  for (const message of ['set title = "Digital Foil!"', 'change title from "Neon"', '“remix the art”', "set venue called 'Digital'"]) {
    assert.deepEqual(plan(message).actions.map((a) => a.type), ["ask_user"], message);
  }
});

test("Be starts an unquoted value after to", () => {
  assert.deepEqual(plan("set title to Be My Guest").actions, [{ type: "set_text", field: "title", value: "Be My Guest" }]);
});

test("a colon separates commands only after a clear value boundary", () => {
  assert.deepEqual(plan("set title to Encore: remix the art").actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]]);
  assert.deepEqual(plan('set title to "Encore": remix the art').actions, [
    { type: "set_text", field: "title", value: "Encore" }, { type: "remix_art" },
  ]);
});

test("a pending date survives an unfinished or ambiguous quoted edit", () => {
  const pending = { field: "date", question: "Which date?" };
  for (const tail of ['set title to "Encore', 'set title: “2024-10-13 and remix', 'set title to "Neon" Summer']) {
    const message = `2024-10-12 and ${tail}`;
    assert.deepEqual(planDemo({ state, pending, message }).actions.map(({ type, field, value }) => [type, field, value]), [
      ["set_fact", "date", "2024-10-12"], ["ask_user", "title", undefined],
    ], message);
  }
});

test("only a complete quoted date can answer a date request", () => {
  const pending = { field: "date", question: "Which date?" };
  const expected = [{ type: "set_fact", field: "date", value: "2024-10-12" }];
  assert.deepEqual(plan('set date to "2024-10-12"').actions, expected);
  assert.deepEqual(planDemo({ state, pending, message: '“October 12”' }).actions, expected);
  assert.deepEqual(plan('set date to "2024-10-12 and remix"').actions.map((a) => a.type), ["ask_user"]);
});

test("a trailing possessive quote can still close a longer single-quoted title", () => {
  assert.deepEqual(plan("set title to 'Artists' and Remix Night'").actions.map((a) => a.type), ["ask_user"]);
});

test("colon assignments need a clear end to the preceding value", () => {
  for (const [field, type] of [["venue", "set_fact"], ["subtitle", "set_text"], ["title", "set_text"]]) {
    const first = field === "title" ? "venue" : "title";
    const tail = field === "subtitle" ? 'and the subtitle : "Hall"' : `and ${field}: "Hall"`;
    assert.deepEqual(plan(`set ${first} to Encore ${tail}`).actions.map(({ type, field }) => [type, field]), [["ask_user", first]]);
    const actions = plan(`set ${first} to "Encore" ${tail}`).actions;
    assert.equal(actions.length, 2);
    assert.deepEqual(actions.find((a) => a.field === field), { type, field, value: "Hall" });
    assert.equal(actions.find((a) => a.field === first).value, "Encore");
  }
});

test("a quoted assignment switches topics before a pending answer is cleaned up", () => {
  for (const field of ["venue", "date", "note", "subtitle"]) {
    const pending = { field, question: "What should it be?" };
    assert.deepEqual(planDemo({ state, pending, message: 'title: "Encore!"' }).actions, [
      { type: "set_text", field: "title", value: "Encore!" },
    ]);
    assert.deepEqual(planDemo({ state, pending, message: 'title: "Encore' }).actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]]);
  }
});

test("a trailing question preserves a complete leading quoted date and the next command", () => {
  const pending = { field: "date", question: "Which date?" };
  for (const message of ['"2024-10-12", then show the back?', "‘October 12’ and show the back?"]) {
    assert.deepEqual(planDemo({ state, pending, message }).actions, [
      { type: "set_fact", field: "date", value: "2024-10-12" }, { type: "show_back" },
    ]);
  }
  for (const message of ['"2024-10-12 and remix", then show the back?', "Was it 2024-10-12?"]) {
    assert.deepEqual(planDemo({ state, pending, message }), plan(message));
  }
});

test("a field mention cannot take the next instruction's value", () => {
  for (const tail of ['set subtitle to "Encore!"', 'subtitle is "Encore!"', "set subtitle to Encore"]) {
    assert.deepEqual(plan("keep the title and " + tail).actions, [
      { type: "set_text", field: "subtitle", value: tail.includes('"') ? "Encore!" : "Encore" },
    ]);
  }
  for (const field of ["venue", "date"]) {
    assert.deepEqual(plan(`keep the ${field} and set title to "Encore!"`).actions, [{ type: "set_text", field: "title", value: "Encore!" }]);
  }
  assert.deepEqual(plan("keep the title and flip to the back").actions, [{ type: "show_back" }]);
});

test("pending dates count standalone literals anywhere but skip field values", () => {
  const pending = { field: "date", question: "Which date?" };
  for (const message of ['"2024-10-12" and "2024-10-13"', '2024-10-12, “October 13”']) {
    assert.deepEqual(planDemo({ state, pending, message }).actions, [{ type: "ask_user", ...pending }]);
  }
  const title = { type: "set_text", field: "title", value: "2024-10-14" };
  const message = 'title: "2024-10-14" and "2024-10-12"';
  assert.deepEqual(planDemo({ state, pending, message }).actions, [
    { type: "set_fact", field: "date", value: "2024-10-12" }, title,
  ]);
  assert.deepEqual(planDemo({ state, pending, message: message + ' and "2024-10-13"' }).actions, [title, { type: "ask_user", ...pending }]);
});

test("bare field statements separate quoted edits and flag unquoted boundaries", () => {
  for (const connector of ["is", "was", "should be", "to", "of the stub is"]) {
    const tail = ` and venue ${connector} "Hall"`;
    assert.deepEqual(plan("set title to Encore" + tail).actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]]);
    assert.deepEqual(plan('set title to "Encore"' + tail).actions, [
      { type: "set_fact", field: "venue", value: "Hall" },
      { type: "set_text", field: "title", value: "Encore" },
    ]);
  }
});

test("unquoted colon values stay out of command matching and ask before a suffix", () => {
  const message = 'set title to "Encore" and set subtitle: Foil and show the back';
  assert.deepEqual(plan(message).actions.map(({ type, field }) => [type, field]), [["ask_user", "subtitle"]]);
  const pending = { field: "title", question: "What title?" };
  assert.deepEqual(planDemo({ state, pending, message: '"Encore" and subtitle: Foil' }).actions, [
    { type: "set_text", field: "title", value: "Encore" },
    { type: "set_text", field: "subtitle", value: "Foil" },
  ]);
  assert.deepEqual(plan("venue:Digital Neon").actions, [{ type: "set_fact", field: "venue", value: "Digital Neon" }]);
});

const pendingDate = { field: "date", question: "Which date?" };
const dateReply = (message) => planDemo({ state, pending: pendingDate, message }).actions;
const october12 = { type: "set_fact", field: "date", value: "2024-10-12" };
const encore = { type: "set_text", field: "title", value: "Encore" };

test("an incomplete field replacement cannot answer a pending date", () => {
  for (const field of ["title", "subtitle", "venue"]) {
    for (const tail of ["", ' and set venue to "October 13"']) {
      const message = `change the ${field} from "2024-10-12"${tail}`;
      assert.deepEqual(dateReply(message).map(({ type, field }) => [type, field]), [["ask_user", field]], message);
    }
  }
  assert.deepEqual(dateReply('change title from "October 13" to "Encore" and "October 12"'), [october12, encore]);
});

test("pending dates still compete across an unclear field boundary", () => {
  const prefix = "2024-10-12 and set title to Encore";
  assert.deepEqual(dateReply('set title to Encore and date: October 12 and date: "October 13"'), [{ type: "ask_user", ...pendingDate }]);
  for (const tail of [' and set date to "2024-10-13"', '; date: October 13', ' and fix the date October 13', ' and set venue to "Hall" then change the date to ‘October 13’']) {
    assert.deepEqual(dateReply(prefix + tail), [{ type: "ask_user", ...pendingDate }], tail);
  }
  for (const tail of [' and venue: "October 13"', ' and set venue to "Hall and set date to October 13', ' and date: "October 13', ' and set venue to October 13']) {
    const actions = dateReply(prefix + tail);
    assert.deepEqual(actions[0], october12, tail);
    assert.deepEqual(actions.slice(1).map(({ type, field }) => [type, field]), [["ask_user", "title"]], tail);
  }
});

test("standalone quoted dates compete beyond an unclear assignment", () => {
  for (const message of [
    '2024-10-12 and set title to Encore and "October 13"',
    '2024-10-12 and set title to Encore, then “October 13”?',
    '“October 12” and set subtitle to Live and venue: "Hall"; ‘the 13th’',
    'set venue to Hall and "October 12" and "October 13"',
    'set title to Encore and date: "October 12" then "October 13"',
  ]) {
    assert.deepEqual(dateReply(message), [{ type: "ask_user", ...pendingDate }], message);
  }
});

test("only complete, separate date answers compete beyond an unclear assignment", () => {
  for (const tail of [
    ' and "October 13', ' and "October 13 and remix"', ' with "October 13"',
    ' and set subtitle to "October 13"', ' and venue of the stub: "October 13"',
    ' and finish: "October 13"', ' and change venue from "October 13" to "October 14"',
  ]) {
    const actions = dateReply("2024-10-12 and set title to Encore" + tail);
    assert.deepEqual(actions[0], october12, tail);
    assert.deepEqual(actions.slice(1).map(({ type, field }) => [type, field]), [["ask_user", "title"]], tail);
  }
});

test("a trailing date colon assignment needs no other date cue", () => {
  for (const tail of ["date: 2024-10-12", 'the date : "October 12"']) {
    assert.deepEqual(plan('set title to "Encore" and ' + tail).actions, [october12, encore], tail);
  }
});

test("a standalone quoted date and assignment survive a question mark in either order", () => {
  for (const message of ['set title to "Encore" and "October 12"?', '"October 12" and set title to "Encore"?']) {
    assert.deepEqual(dateReply(message), [october12, encore], message);
  }
  for (const message of ['Was it "October 12"?', 'set title to "Encore" and was it "October 12"?']) {
    assert.deepEqual(dateReply(message), plan(message).actions, message);
  }
});

const venueQuestion = { type: "ask_user", field: "venue", question: "Where was it?" };

test("a separate venue edit asks for a name after a title proposal or answer", () => {
  const pending = { field: "title", question: "What title?" };
  for (const tail of ["and change the venue", ", then please correct venue", "and set venue to \"\""]) {
    const message = '"Encore" ' + tail;
    assert.deepEqual(plan("set title to " + message).actions, [encore, venueQuestion], message);
    assert.deepEqual(planDemo({ state, pending, message }).actions, [encore, venueQuestion], message);
  }
  assert.deepEqual(plan('update the venue and title: "Encore"').actions, [encore, venueQuestion]);
  assert.deepEqual(plan('title: "Encore" and keep the venue').actions, [encore]);
  assert.deepEqual(plan("keep the venue and show the back").actions, [{ type: "show_back" }]);
  assert.deepEqual(dateReply('"October 12" and change venue'), [october12, venueQuestion]);
});

test("descriptive venue edits interrupt pending answers and survive quoted edits", () => {
  const pending = { field: "title", question: "What title?" };
  for (const message of ["fix the event venue", "please update our new concert venue", "change the show venue", "correct the show's venue"]) {
    assert.deepEqual(planDemo({ state, pending, message }).actions, [venueQuestion], message);
    assert.deepEqual(plan('set title to "Encore" and ' + message).actions, [encore, venueQuestion], message);
    assert.deepEqual(planDemo({ state, pending, message: '"Encore", then ' + message }).actions, [encore, venueQuestion], message);
  }
  assert.deepEqual(planDemo({ state, pending, message: "I need you to fix the event venue" }).actions, [venueQuestion]);
  assert.deepEqual(dateReply("October 12 and fix the event venue"), [october12, venueQuestion]);
  assert.deepEqual(plan('set title to "fix the event venue"').actions, [{ ...encore, value: "fix the event venue" }]);
  for (const tail of ["and keep the event venue", "and change the finish to matte at the venue", "and switch to matte, keep the venue"]) {
    assert.deepEqual(plan('set title to "Encore" ' + tail).actions, [encore], tail);
  }
});

test("a venue question has room even when there are four proposals", () => {
  const message = 'title: "Encore", subtitle: "Live", use foil, show the back and change the venue';
  assert.deepEqual(plan(message).actions, [
    encore, { type: "set_text", field: "subtitle", value: "Live" }, { type: "set_finish", finish: "foil" }, venueQuestion,
  ]);
});

test("explicit quoted choices work alone and alongside quoted fields", () => {
  const foil = { type: "set_finish", finish: "foil" };
  const letterpress = { type: "set_style", edition: "letterpress" };
  for (const message of ['set the finish to "foil"', 'finish: “FOIL”', "use a 'foil' finish"]) {
    assert.deepEqual(plan(message).actions, [foil], message);
  }
  assert.deepEqual(plan('set title to "Encore" and switch to "letterpress"').actions, [encore, letterpress]);
  assert.deepEqual(plan('title: "Encore", style: "riso", finish: "holographic"').actions, [
    encore, { type: "set_style", edition: "risograph" }, { type: "set_finish", finish: "holo" },
  ]);
  assert.deepEqual(plan('set the material to "print" and set edition to "minimal"').actions, [
    { type: "set_style", edition: "minimal" }, { type: "set_material", material: "print" },
  ]);
  assert.deepEqual(plan('switch to "classic" and set finish to "matte"').actions, []);
  assert.deepEqual(planDemo({ state, pending: { field: "title", question: "What title?" }, message: '"Encore" and try “letterpress”' }).actions, [encore, letterpress]);
});

test("quoted choices must be complete, supported and in the right field", () => {
  for (const tail of ['set finish to "foil and remix"', 'switch to "letterpress', 'set style to "foil"', 'use "neon"', 'set finish to "foil" confetti']) {
    const actions = plan('title: "Encore" and ' + tail).actions;
    assert.deepEqual(actions.map(({ type, field }) => [type, field]), [["ask_user", undefined]], tail);
  }
  assert.deepEqual(plan('“foil”').actions.map((a) => a.type), ["ask_user"]);
  assert.deepEqual(plan('set title to "letterpress" and set finish to "foil"').actions, [
    { type: "set_text", field: "title", value: "letterpress" }, { type: "set_finish", finish: "foil" },
  ]);
  assert.deepEqual(dateReply('set finish to "October 12"').map((a) => a.type), ["ask_user"]);
});

test("a quoted pending date with a question mark can precede or follow a separate command", () => {
  for (const message of ['show the back and "October 12"?', '“October 12” and show the back?', 'please flip to the back, then “October 12”?']) {
    assert.deepEqual(dateReply(message), [october12, { type: "show_back" }], message);
  }
  assert.deepEqual(dateReply('switch to "letterpress" and "October 12"?'), [october12, { type: "set_style", edition: "letterpress" }]);
  assert.deepEqual(dateReply('finish: foil and "October 12"?'), [october12, { type: "set_finish", finish: "foil" }]);
  for (const message of ['Was it "October 12"?', 'show the back and was it "October 12"?', 'Was it, "October 12"?', 'show the back and "October 12 and remix"?']) {
    assert.deepEqual(dateReply(message), plan(message).actions, message);
  }
});

const fullFields = [
  { type: "set_fact", field: "venue", value: "C".repeat(LIMITS.value) },
  { type: "set_text", field: "title", value: "A".repeat(LIMITS.title) },
  { type: "set_text", field: "subtitle", value: "B".repeat(LIMITS.subtitle) },
];
const fullMessage = fullFields.map(({ field, value }) => `${field}: "${value}"`).join(", ");

test("long proposals keep their full values and date question within the reply limit", () => {
  for (const [pending, message] of [[undefined, fullMessage + ", fix date"], [pendingDate, "2024-02-31 and " + fullMessage]]) {
    const request = parseRequest({ schema: AGENT_SCHEMA, state, message, pending });
    assert.equal(request.ok, true);
    const result = planDemo(request.value);
    assert.deepEqual(result.actions.slice(0, 3), fullFields);
    assert.equal(result.actions[3].type, "ask_user");
    assert.equal(result.actions[3].field, "date");
    assert.ok(result.reply.length <= LIMITS.reply);
    assert.match(result.reply, /date/i);
  }
});

test("long proposals keep the recovery actions when the remix fails", () => {
  const results = fullFields.map((action) => ({ action, status: "applied" }));
  const remix = { type: "remix_art" };
  results.push({ action: remix, status: "failed", code: "provider_unavailable" });
  const result = planDemo({ state, results });
  assert.deepEqual(result.actions, [{ ...remix, procedural: true }, remix]);
  assert.match(result.reply, /art service did not respond/);
  assert.doesNotMatch(result.reply, /unchanged/);
  assert.ok(result.reply.length <= LIMITS.reply);
});

test("long applied edits keep the reason a remix was declined", () => {
  const applied = fullFields.map((action) => ({ action, status: "applied" }));
  const refusal = { action: { type: "remix_art" }, status: "rejected", code: "art_unverifiable" };
  const { reply, actions } = planDemo({ state, results: [...applied, refusal] });
  assert.match(reply, /the new art is on hold/);
  assert.match(reply, /3 changes went through/);
  assert.ok(reply.length <= LIMITS.reply);
  assert.deepEqual(actions, []);
});

test("long successful follow-ups still report what happened", () => {
  const applied = fullFields.map((action) => ({ action, status: "applied" }));
  const recovered = { type: "remix_art", procedural: true };
  const result = planDemo({ state, results: [...applied, { action: recovered, status: "applied" }] });
  assert.match(result.reply, /labelled simulated/);
  assert.ok(result.reply.length <= LIMITS.reply);
});

test("possessive venue edits interrupt a pending answer but passive mentions do not", () => {
  const pending = { field: "title", question: "What title?" };
  for (const message of ["fix my venue", "change our venue"]) {
    assert.deepEqual(planDemo({ state, pending, message }).actions, [venueQuestion]);
    assert.deepEqual(plan('title: "Encore" and ' + message).actions, [encore, venueQuestion]);
  }
  assert.deepEqual(plan('title: "Encore" and keep my venue').actions, [encore]);
});

test("a quoted ordinal with an article answers or competes for a date", () => {
  assert.deepEqual(dateReply('"the 12th"'), [october12]);
  assert.deepEqual(plan('date: "the 12th of October"').actions, [october12]);
  assert.deepEqual(dateReply('"October 12" and set title to "Encore" and date: "the 13th"'),
    [encore, { type: "ask_user", ...pendingDate }]);
  assert.deepEqual(dateReply('October 12 and set title to Encore and date: "the 13th"'),
    [{ type: "ask_user", ...pendingDate }]);
});

test("an unresolved explicit quoted date stays masked and keeps independent edits", () => {
  for (const clause of ['set date to "tomorrow"', 'the date of the stub should be "tomorrow"', 'date: "foil and remix"', 'change the date to "October 12 and show back"']) {
    for (const message of ['set title to "Encore" and ' + clause, clause + ' and title: "Encore"']) {
      const [edit, question, ...extra] = plan(message).actions;
      assert.deepEqual(edit, encore, message);
      assert.equal(question.type, "ask_user");
      assert.equal(question.field, "date");
      assert.deepEqual(extra, []);
      assert.deepEqual(planDemo({ state, pending: question, message: "October 12" }).actions, [october12]);
    }
  }
});

test("later choices override earlier choices across quote boundaries", () => {
  assert.deepEqual(plan('switch to "digital" then switch to card').actions, []);
  assert.deepEqual(plan('use "framed" then use print').actions, [{ type: "set_material", material: "print" }]);
  for (const [field, key, first, last, original] of [
    ["finish", "finish", "foil", "holo", "matte"],
    ["style", "edition", "letterpress", "minimal", "classic"],
    ["material", "material", "framed", "print", "card"],
  ]) {
    for (const value of [last, original]) {
      const expected = value === original ? [] : [{ type: "set_" + field, [key]: value }];
      for (const [a, b] of [[`"${first}"`, value], [first, `"${value}"`]]) {
        const message = `set the ${field} to ${a} then change the ${field} to ${b}`;
        assert.deepEqual(plan(message).actions, expected, message);
      }
    }
  }
});

test("the only question shown for missing venue and date accepts the next venue answer", () => {
  for (const message of ["change the venue and fix date", "fix date and change the venue"]) {
    const { actions } = plan(message);
    assert.deepEqual(actions, [venueQuestion]);
    assert.deepEqual(planDemo({ state, pending: actions[0], message: "Hall" }).actions,
      [{ type: "set_fact", field: "venue", value: "Hall" }]);
  }
});

test("nouns in field descriptions keep date-like values with their field", () => {
  for (const [field, description] of [["title", "of the show"], ["subtitle", "of the remix"], ["venue", "for the live show"]]) {
    const message = `change the ${field} ${description} to "October 12"`;
    const expected = [{ type: field === "venue" ? "set_fact" : "set_text", field, value: "October 12" }];
    assert.deepEqual(plan(message).actions, expected, message);
    assert.deepEqual(dateReply(message), expected, message);
    const unfinished = `change the ${field} ${description} from "October 12"`;
    assert.deepEqual(dateReply(unfinished).map((a) => [a.type, a.field]), [["ask_user", field]]);
  }
});

test("printing a fact leaves the preceding material choice intact", () => {
  const facts = [{ id: "opener", label: "Opener", kept: false, provenance: "verified" }];
  const keep = { type: "set_fact", field: "keep", value: "opener" };
  const message = 'print Opener and title of the show is "Encore"';
  assert.deepEqual(planDemo({ state: { ...state, facts }, message }).actions, [encore, keep]);
  for (const [instruction, material] of [["to digital and", "digital"], ["to framed, then", "framed"], [": print and", "print"], ["to digital then use card and", "card"]]) {
    const message = `set title to "Encore" and set material ${instruction} print Opener`;
    assert.deepEqual(planDemo({ state: { ...state, facts }, message }).actions, [
      encore,
      keep,
      ...(material === state.material ? [] : [{ type: "set_material", material }]),
    ], message);
  }
});

test("a possessive in a later instruction leaves the venue edit visible", () => {
  const hall = { type: "set_fact", field: "venue", value: "Hall" };
  const pending = { field: "title", question: "What title?" };
  for (const message of [
    `"Encore" and change the artists' venue to "Hall"`,
    "“Encore”, then update the artists’ venue to ‘Hall’",
    "'Encore' and change the artists' concert venue to 'Hall'",
    "‘Encore’ and set the artists’ venue to Hall",
  ]) {
    assert.deepEqual(plan("set title to " + message).actions, [hall, encore], message);
    assert.deepEqual(planDemo({ state, pending, message }).actions, [hall, encore], message);
  }
  assert.deepEqual(plan(`title: "Encore" and fix the artists' venue`).actions, [encore, venueQuestion]);
  assert.deepEqual(dateReply(`"October 12" and change the artists' venue to "Hall"`), [october12, hall]);
});

test("a matching single quote can still compete after another quoted field", () => {
  const message = `title: 'Encore' and venue: "Hall" and remix the art'`;
  assert.deepEqual(plan(message).actions.map(({ type, field }) => [type, field]), [["ask_user", "title"]]);
});

test("standalone unquoted dates compete beyond an unclear edit", () => {
  for (const message of [
    "2024-10-12 and set title to Encore and show the back, 2024-10-13",
    '"October 12" and set subtitle to Live, then flip the stub and the 13th',
    "2024-10-12 and set venue to Hall and remix the art; October 13, 2024",
    "2024-10-12 and set venue to Hall and show the back. 13 October?",
    "2024-10-12 and set title to Encore and show the back, Oct. 13",
    "2024-10-12 and set title to Encore and show the back, next month the 13th",
    '2024-10-12 and set title to "Encore" Live, 13 Oct 2024',
    'set title to Encore and show the back, October 12 and 2024-10-13',
    'set title to Encore and date: "October 12" then the 13th',
  ]) {
    assert.deepEqual(dateReply(message), [{ type: "ask_user", ...pendingDate }], message);
  }
});

test("unquoted dates owned by other fields do not compete beyond an unclear edit", () => {
  for (const tail of [
    "venue: 2024-10-13", "set subtitle to October 13", "venue of the show: the 13th",
    "venue: Oct. 13th", "finish: October 13", 'set venue to "Hall, 2024-10-13', "show the back, keep October 13",
  ]) {
    const actions = dateReply("2024-10-12 and set title to Encore and " + tail);
    assert.deepEqual(actions[0], october12, tail);
    assert.deepEqual(actions.slice(1).map(({ type, field }) => [type, field]), [["ask_user", "title"]], tail);
  }
});

test("a competing bare date needs no year from the stub", () => {
  for (const date of ["October 13, 2024", "October 13", "the 13th"]) {
    const message = "2024-10-12 and set title to Encore and show the back, " + date;
    const actions = planDemo({ state: { ...state, dateISO: undefined }, pending: pendingDate, message }).actions;
    assert.deepEqual(actions, [{ type: "ask_user", ...pendingDate }], date);
  }
});

test("complete quoted dates compete even when the stub has no date", () => {
  const undated = { ...state, dateISO: undefined };
  for (const date of ['"October 13"', '“13 Oct”', '"13 Oct."', "'the 13th'", '"13th"', '"next month the 13th"']) {
    for (const message of [
      "2024-10-12 and " + date,
      date + " and 2024-10-12",
      "2024-10-12 and set title to Encore and " + date,
      "2024-10-12 and set title to Encore and date: " + date,
    ]) {
      assert.deepEqual(planDemo({ state: undated, pending: pendingDate, message }).actions,
        [{ type: "ask_user", ...pendingDate }], message);
    }
  }
  const message = '2024-10-12 and title: "October 13"';
  assert.deepEqual(planDemo({ state: undated, pending: pendingDate, message }).actions,
    [october12, { ...encore, value: "October 13" }]);
});

test("a question mark keeps competing date answers with the pending date", () => {
  const message = '2024-10-12 and "October 13"?';
  for (const dateISO of [state.dateISO, undefined]) {
    assert.deepEqual(planDemo({ state: { ...state, dateISO }, pending: pendingDate, message }).actions,
      [{ type: "ask_user", ...pendingDate }]);
  }
});

test("an unresolved quoted date keeps separate edits without guessing a date", () => {
  const undated = { ...state, dateISO: undefined };
  for (const message of ['"October 13" and title: "Encore"', 'title: "Encore" and "the 13th"', 'title: "Encore" and October 13']) {
    assert.deepEqual(planDemo({ state: undated, pending: pendingDate, message }).actions,
      [encore, { type: "ask_user", ...pendingDate }], message);
  }
});

test("but separates commands after a quoted value and flags an unquoted boundary", () => {
  for (const field of ["title", "subtitle", "venue"]) {
    const type = field === "venue" ? "set_fact" : "set_text";
    const prefix = "set " + field + " to ";
    assert.deepEqual(plan(prefix + "Encore but show the back").actions.map((a) => [a.type, a.field]), [["ask_user", field]]);
    assert.deepEqual(plan(prefix + '"Encore" but show the back').actions, [{ type, field, value: "Encore" }, { type: "show_back" }]);
    assert.deepEqual(plan(prefix + '"Encore but show the back"').actions, [{ type, field, value: "Encore but show the back" }]);
  }
  assert.deepEqual(plan("title: Last but Not Least").actions, [{ ...encore, value: "Last but Not Least" }]);
});

test("but also separates commands and answers in pending questions", () => {
  const pending = { field: "title", question: "What title?" };
  assert.deepEqual(planDemo({ state, pending, message: "Encore but show the back" }).actions, [{ type: "show_back" }]);
  assert.deepEqual(dateReply('title: "Encore" but "October 12"?'), [october12, encore]);
  assert.deepEqual(dateReply('2024-10-12 and title: Encore but "October 13"'), [{ type: "ask_user", ...pendingDate }]);
});

test("a wrong venue report asks for a name and accepts the next answer", () => {
  for (const message of ["wrong venue", "Incorrect venue!", "the venue is wrong", "my venue was incorrect"]) {
    const { actions } = plan(message);
    assert.deepEqual(actions, [venueQuestion], message);
    assert.deepEqual(planDemo({ state, pending: actions[0], message: "Hall" }).actions,
      [{ type: "set_fact", field: "venue", value: "Hall" }]);
    assert.deepEqual(planDemo({ state, pending: pendingDate, message }).actions, [venueQuestion], message);
  }
  assert.deepEqual(plan("keep the venue").actions, []);
  assert.deepEqual(plan("keep the wrong venue").actions, []);
  assert.deepEqual(plan('title: "wrong venue"').actions, [{ ...encore, value: "wrong venue" }]);
  assert.deepEqual(plan('the venue is "Wrong"').actions, [{ type: "set_fact", field: "venue", value: "Wrong" }]);
  assert.deepEqual(plan("the venue is Wrong Way").actions, [{ type: "set_fact", field: "venue", value: "Wrong Way" }]);
});

test("a separate wrong venue report stays outside the preceding field", () => {
  for (const tail of ["but wrong venue", "and the venue is wrong"]) {
    assert.deepEqual(plan('title: "Encore" ' + tail).actions, [encore, venueQuestion], tail);
    assert.deepEqual(plan("title: Encore " + tail).actions.map((a) => [a.type, a.field]), [["ask_user", "title"]], tail);
  }
});

test("bare dates beyond an unquoted assignment compete for a pending date", () => {
  for (const field of ["title", "subtitle", "venue"]) {
    for (const date of ["2024-10-13", '"2024-10-13"', "October 13", "the 13th"]) {
      const message = `2024-10-12 and set ${field} to Encore, then ${date}`;
      assert.deepEqual(dateReply(message), [{ type: "ask_user", ...pendingDate }], message);
    }
    const type = field === "venue" ? "set_fact" : "set_text";
    assert.deepEqual(dateReply(`2024-10-12 and set ${field} to "Encore, then 2024-10-13"`), [
      october12, { type, field, value: "Encore, then 2024-10-13" },
    ]);
  }
});

test("standalone art and date requests have the same boundaries as other commands", () => {
  for (const request of ["new art", "another version", "wrong date"]) {
    for (const field of ["title", "subtitle", "venue"]) {
      const type = field === "venue" ? "set_fact" : "set_text";
      const standalone = plan(request).actions;
      assert.ok(standalone.length, request);
      assert.deepEqual(plan(`${field}: "Encore", then ${request}`).actions, [{ type, field, value: "Encore" }, ...standalone], request);
      assert.deepEqual(plan(`${field}: Encore, then ${request}`).actions.map(({ type, field }) => [type, field]), [["ask_user", field]], request);
      assert.deepEqual(plan(`${field}: "Encore, then ${request}"`).actions, [{ type, field, value: `Encore, then ${request}` }], request);
    }
  }
});

test("date edits compete across an unclear assignment for every correction verb", () => {
  const introductions = [
    ...["fix", "set", "change", "correct", "update", "switch"].map((verb) => `${verb} the date to`),
    "please switch our show's date to",
    "switch the date:",
    "use the date:",
    "wrong date:",
  ];
  for (const intro of introductions) {
    for (const date of ["October 13", '"October 13"']) {
      const edit = `${intro} ${date}`;
      assert.deepEqual(plan(edit).actions, [{ ...october12, value: "2024-10-13" }], edit);
      for (const [field, value] of [["title", "Encore"], ["subtitle", "Live"], ["venue", "Hall"]]) {
        const message = `2024-10-12 and set ${field} to ${value}, then ${edit}`;
        assert.deepEqual(dateReply(message), [{ type: "ask_user", ...pendingDate }], message);
      }
    }
  }
});

test("standalone choices stay outside quoted assignments and pending answers", () => {
  const cases = [
    ["foil finish", { type: "set_finish", finish: "foil" }],
    ["the holographic finish", { type: "set_finish", finish: "holo" }],
    ["finish holo", { type: "set_finish", finish: "holo" }],
    ["letterpress style", { type: "set_style", edition: "letterpress" }],
    ["riso look", { type: "set_style", edition: "risograph" }],
    ["edition minimal", { type: "set_style", edition: "minimal" }],
    ["digital material", { type: "set_material", material: "digital" }],
    ["material framed", { type: "set_material", material: "framed" }],
    ["print stock", { type: "set_material", material: "print" }],
    ["foil", { type: "set_finish", finish: "foil" }],
    ["framed", { type: "set_material", material: "framed" }],
    ["as a print", { type: "set_material", material: "print" }],
  ];
  for (const [request, action] of cases) {
    assert.deepEqual(plan(request).actions, [action], request);
    for (const field of ["title", "subtitle", "venue", "note"]) {
      const type = field === "venue" ? "set_fact" : "set_text";
      const edit = { type, field, value: "Encore" };
      const pending = { field, question: `What should the ${field} be?` };
      const quoted = `"Encore", then ${request}`;
      const literal = `"Encore, then ${request}"`;
      assert.deepEqual(planDemo({ state, pending, message: quoted }).actions, [edit, action], quoted);
      assert.deepEqual(planDemo({ state, pending, message: literal }).actions, [{ ...edit, value: `Encore, then ${request}` }], literal);
      if (field === "note") continue;
      assert.deepEqual(plan(`${field}: ${quoted}`).actions, [edit, action], quoted);
      assert.deepEqual(plan(`${field}: Encore, then ${request}`).actions.map(({ type, field }) => [type, field]), [["ask_user", field]], request);
      assert.deepEqual(plan(`${field}: ${literal}`).actions, [{ ...edit, value: `Encore, then ${request}` }], literal);
    }
  }
  assert.deepEqual(plan("title: Foil Finish at Midnight").actions, [{ ...encore, value: "Foil Finish at Midnight" }]);
  assert.deepEqual(planDemo({ state, pending: { field: "title", question: "What title?" }, message: "Foil" }).actions,
    [{ ...encore, value: "Foil" }]);
});

test("pending date alternatives after a quoted edit are not truncated", () => {
  for (const intro of ["or", "on"]) {
    assert.deepEqual(dateReply(`2024-10-12 and title: "Encore", ${intro} October 13`), [{ type: "ask_user", ...pendingDate }]);
  }
});

test("field mentions in an edit description cannot steal the target", () => {
  for (const [target, other] of [["title", "venue"], ["venue", "subtitle"], ["subtitle", "title"]]) {
    const actions = plan(`set the ${target} on the ${other} ticket to "Encore"`).actions;
    assert.ok(actions.some((a) => a.field === target), target);
    assert.ok(!actions.some((a) => a.field === other), other);
  }
});

test("quoted fact labels and art vibes belong to their commands", () => {
  const facts = [{ id: "opener", label: "Opener", kept: false, provenance: "confirmed" }];
  assert.deepEqual(planDemo({ state: { ...state, facts }, message: 'show the back and keep "Opener"' }).actions, [
    { type: "set_fact", field: "keep", value: "opener" }, { type: "show_back" },
  ]);
  assert.deepEqual(plan('remix the art and make it feel like "retro"').actions, [{ type: "remix_art", vibe: "retro" }]);
  assert.deepEqual(plan('remix the art and make it feel like "show the back"').actions, [{ type: "remix_art", vibe: "show the back" }]);
});

test("edition requests are scoped away from later fact labels", () => {
  const facts = [{ id: "attendance", label: "Classic Attendance", kept: false, provenance: "confirmed" }];
  assert.deepEqual(planDemo({ state: { ...state, facts }, message: "switch to letterpress and keep Classic Attendance" }).actions, [
    { type: "set_fact", field: "keep", value: "attendance" }, { type: "set_style", edition: "letterpress" },
  ]);
  assert.deepEqual(plan("switch to letterpress and switch to minimal").actions, [{ type: "set_style", edition: "minimal" }]);
});

test("single-quoted values can contain possessive apostrophes", () => {
  for (const [open, close] of [["‘", "’"], ["'", "'"]]) {
    assert.deepEqual(plan(`set title to ${open}Artists${close} Night${close}`).actions, [{ type: "set_text", field: "title", value: `Artists${close} Night` }]);
  }
});

test("standalone art requests after quotes stay separate from literal words", () => {
  for (const word of ["moodier", "neon", "70s", "vibe", "mood", "summer", "retro"]) {
    assert.deepEqual(plan(`title: "Encore", then ${word}`).actions, [{ type: "set_text", field: "title", value: "Encore" }, ...plan(word).actions], word);
    assert.deepEqual(plan(`title: "Encore, then ${word}"`).actions, [{ type: "set_text", field: "title", value: `Encore, then ${word}` }], word);
  }
});

test("art words in pending text answers need an explicit command to interrupt", () => {
  for (const field of ["title", "subtitle", "venue", "note"]) {
    const pending = { field, question: `What ${field}?` };
    const type = field === "venue" ? "set_fact" : "set_text";
    for (const value of ["moodier", "neon", "70s", "vibe", "mood", "summer", "retro", "Neon Summer", "A retro evening"]) {
      assert.deepEqual(planDemo({ state, pending, message: value }).actions, [{ type, field, value }], `${field}: ${value}`);
    }
    assert.deepEqual(planDemo({ state, pending, message: "remix the art" }).actions, [{ type: "remix_art" }]);
  }
});
