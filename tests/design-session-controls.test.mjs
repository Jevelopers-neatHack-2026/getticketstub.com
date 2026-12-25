import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Transpile .ts/.tsx and stub .module.css so we can test controls, chat-session, and AgentChat markup directly under Node.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".module.css")) {
      return { url: "data:text/javascript,export default new Proxy({},{get:(_,k)=>String(k)})", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      for (const ext of [".ts", ".tsx", "/index.ts"]) {
        const url = new URL(`../src/${specifier.slice(2)}${ext}`, import.meta.url);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      for (const ext of [".ts", ".tsx", "/index.ts"]) {
        const url = new URL(`${specifier}${ext}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && /\.tsx?$/.test(new URL(url).pathname)) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          fileName: fileURLToPath(url),
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { newStub, PALE_HOURS } = await import("../src/customer/studio/fixtures.ts");
const {
  controlSchemaRejectionCopy,
  defaultControlDraft,
  hasUnsafeControlText,
  parseControlSchema,
  studioControlSchema,
  validateControl,
  validateControlDraft,
} = await import("../src/customer/studio/creative/controls.ts");
const {
  CHAT_SESSION_KEY_PREFIX,
  CHAT_SESSION_VERSION,
  chatSessionStorageKey,
  clearAllChatSessions,
  clearChatSession,
  createEmptyChatSession,
  loadChatSession,
  reconcileChatSessionsForAccount,
  saveChatSession,
} = await import("../src/customer/studio/agent/chat-session.ts");
const { AgentChat, buildLocalControlSchema, executeControlChanges } = await import("../src/customer/studio/agent/AgentChat.tsx");

function makeMemoryStorage({ maxBytes = Infinity, failAllWrites = false } = {}) {
  const map = new Map();
  const totalBytes = () => {
    let n = 0;
    for (const [k, v] of map.entries()) n += k.length + v.length;
    return n;
  };
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      const s = String(v);
      if (failAllWrites) throw new DOMException("Storage disabled", "SecurityError");
      const prev = map.get(k);
      const nextBytes = totalBytes() - (prev ? k.length + prev.length : 0) + k.length + s.length;
      if (nextBytes > maxBytes) throw new DOMException("Quota exceeded", "QuotaExceededError");
      map.set(k, s);
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
    _map: map,
  };
}

function makeValidSchema(stub) {
  return studioControlSchema(
    { tenantId: "tenant-fixture", projectId: "project-fixture" },
    "brief-fixture",
    { brief: "brief-v1", design: stub?.currentVersionId ?? "v1", composition: "comp-v1" },
    stub,
  );
}

// =========================================================================
// 1. GT-04.1 parseControlSchema — Valid schemas
// =========================================================================

test("parseControlSchema accepts valid studioControlSchema output across stub states", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "demo-pale");
  stub.versions[0].art.vibe = "moodier"; // custom non-enum vibe should still normalize cleanly
  stub.personal.hiddenFields = ["facts", "subtitle"];
  const raw = makeValidSchema(stub);
  const parsed = parseControlSchema(raw);
  assert.equal(parsed.ok, true, !parsed.ok ? parsed.reason : "");
  assert.equal(parsed.schema.schema_version, "creative-controls/1.1");
  assert.equal(parsed.schema.approval, false);
  assert.equal(parsed.schema.purchase, false);
  assert.equal(parsed.schema.submit_intent, "apply");
  assert.ok(parsed.schema.controls.length >= 10);

  // Returned schema is an isolated clone (mutating source does not affect validated result).
  raw.controls[0].label = "<script>mutated</script>";
  assert.notEqual(parsed.schema.controls[0].label, "<script>mutated</script>");
});

test("parseControlSchema accepts upstream creative-engine fixture including follow_up_questions and 1.0 version", () => {
  const fixturePath = new URL("../src/customer/studio/creative/fixtures/controls-producer-valid.json", import.meta.url);
  const fx = JSON.parse(readFileSync(fixturePath, "utf8"));
  const parsed11 = parseControlSchema(fx.schema);
  assert.equal(parsed11.ok, true, !parsed11.ok ? parsed11.reason : "");
  assert.equal(parsed11.schema.follow_up_questions.length, 1);
  assert.equal(parsed11.schema.controls.find((c) => c.id === "c03")?.locked, true);

  const v10 = { ...structuredClone(fx.schema), schema_version: "creative-controls/1.0" };
  const parsed10 = parseControlSchema(v10);
  assert.equal(parsed10.ok, true, !parsed10.ok ? parsed10.reason : "");
  assert.equal(parsed10.schema.schema_version, "creative-controls/1.0");
});

test("parseControlSchema accepts a stub with zero facts (empty multi_select options)", () => {
  const stub = newStub({ type: "concert", title: "Empty Facts Show", facts: [] }, "no-facts");
  const parsed = parseControlSchema(makeValidSchema(stub));
  assert.equal(parsed.ok, true, !parsed.ok ? parsed.reason : "");
  const kept = parsed.schema.controls.find((c) => c.id === "kept_facts");
  assert.deepEqual(kept?.options, []);
  assert.deepEqual(kept?.default_value, []);
});

// =========================================================================
// 2. GT-04.1 parseControlSchema — Malformed shapes & unknown versions
// =========================================================================

test("parseControlSchema rejects malformed shapes, non-plain objects, getters, circular refs, and unknown keys", () => {
  for (const bad of [null, undefined, "schema", 42, true, [], {}, new Date(), /regex/]) {
    const res = parseControlSchema(bad);
    assert.equal(res.ok, false);
    assert.equal(res.code, "malformed_schema", `expected malformed_schema for ${String(bad)}`);
  }

  const base = makeValidSchema();
  // Unknown top-level key
  const unknownTop = parseControlSchema({ ...structuredClone(base), random_unknown_key: 123 });
  assert.equal(unknownTop.ok, false);
  assert.equal(unknownTop.code, "malformed_schema");

  // Getter trap
  const getterObj = structuredClone(base);
  Object.defineProperty(getterObj, "tenant_id", {
    enumerable: true,
    get() {
      return "tenant-getter";
    },
  });
  const getterRes = parseControlSchema(getterObj);
  assert.equal(getterRes.ok, false);
  assert.equal(getterRes.code, "malformed_schema");

  // Prototype pollution key from JSON.parse
  const polluted = JSON.parse(`{"__proto__":{"polluted":true},"schema_version":"creative-controls/1.1"}`);
  const pollutedRes = parseControlSchema(polluted);
  assert.equal(pollutedRes.ok, false);
  assert.equal(pollutedRes.code, "malformed_schema");

  // Circular reference
  const circ = structuredClone(base);
  circ.controls.push(circ);
  const circRes = parseControlSchema(circ);
  assert.equal(circRes.ok, false);
  assert.equal(circRes.code, "malformed_schema");

  // Missing expected_versions key
  const badVersions = structuredClone(base);
  delete badVersions.expected_versions.composition;
  const verRes = parseControlSchema(badVersions);
  assert.equal(verRes.ok, false);
  assert.equal(verRes.code, "malformed_schema");

  // Duplicate control id
  const dup = structuredClone(base);
  dup.controls.push(structuredClone(dup.controls[0]));
  const dupRes = parseControlSchema(dup);
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.code, "invalid_control");
});

test("parseControlSchema rejects unknown and unsupported schema versions", () => {
  const base = makeValidSchema();
  for (const version of ["creative-controls/0.9", "creative-controls/2.0", "creative-controls/99.0", "1.1", "", 1.1, null]) {
    const res = parseControlSchema({ ...structuredClone(base), schema_version: version });
    assert.equal(res.ok, false);
    assert.equal(res.code, "unsupported_version", `expected unsupported_version for ${String(version)}`);
  }
});

// =========================================================================
// 3. GT-04.1 parseControlSchema — Unknown kinds & routes
// =========================================================================

test("parseControlSchema rejects unknown control kinds and unknown routes", () => {
  const base = makeValidSchema();
  for (const kind of ["html", "script", "iframe", "button", "custom", "file", "markdown", ""]) {
    const s = structuredClone(base);
    s.controls[0].kind = kind;
    const res = parseControlSchema(s);
    assert.equal(res.ok, false);
    assert.equal(res.code, "unknown_kind", `expected unknown_kind for ${kind}`);
  }

  for (const route of ["unknown.route", "studio.custom", "external.fetch"]) {
    const s = structuredClone(base);
    s.controls[0].route = route;
    const res = parseControlSchema(s);
    assert.equal(res.ok, false);
    assert.equal(res.code, "unknown_route", `expected unknown_route for ${route}`);
  }
});

// =========================================================================
// 4. GT-04.1 parseControlSchema — Privileged flags & non-design side effects
// =========================================================================

test("parseControlSchema rejects privileged approval, purchase, submit_intent, and non-design side-effect fields", () => {
  const base = makeValidSchema();

  const cases = [
    { ...structuredClone(base), approval: true },
    { ...structuredClone(base), approval: "yes" },
    { ...structuredClone(base), purchase: true },
    { ...structuredClone(base), purchase: 1 },
    { ...structuredClone(base), submit_intent: "approve" },
    { ...structuredClone(base), submit_intent: "purchase" },
    { ...structuredClone(base), submit_intent: "checkout" },
    { ...structuredClone(base), auto_apply: true },
    { ...structuredClone(base), checkout: { amountMinor: 2500 } },
    { ...structuredClone(base), billing: { charge: true } },
    { ...structuredClone(base), order_authorization: "oau_fake" },
    { ...structuredClone(base), webhook: "https://evil.example/hook" },
    { ...structuredClone(base), onclick: "alert(1)" },
  ];

  // Missing required safety flags on a versioned schema
  const noApproval = structuredClone(base);
  delete noApproval.approval;
  cases.push(noApproval);
  const noPurchase = structuredClone(base);
  delete noPurchase.purchase;
  cases.push(noPurchase);

  for (const candidate of cases) {
    const res = parseControlSchema(candidate);
    assert.equal(res.ok, false);
    assert.equal(res.code, "privileged_control", `expected privileged_control for ${JSON.stringify(Object.keys(candidate))}`);
  }

  // Privileged control-level fields, routes, ids, and option keys
  const privRoute = structuredClone(base);
  privRoute.controls[0].route = "approval.issue";
  assert.equal(parseControlSchema(privRoute).code, "privileged_control");

  const privPayRoute = structuredClone(base);
  privPayRoute.controls[0].route = "payment.charge";
  assert.equal(parseControlSchema(privPayRoute).code, "privileged_control");

  const privControlField = structuredClone(base);
  privControlField.controls[0].approval = true;
  assert.equal(parseControlSchema(privControlField).code, "privileged_control");

  const privControlEvent = structuredClone(base);
  privControlEvent.controls[0].onClick = "fetch('/api/orders')";
  assert.equal(parseControlSchema(privControlEvent).code, "privileged_control");

  const privControlId = structuredClone(base);
  privControlId.controls[0].id = "purchase_now";
  assert.equal(parseControlSchema(privControlId).code, "privileged_control");

  const privOptionKey = structuredClone(base);
  privOptionKey.controls[0].options[0].href = "javascript:alert(1)";
  assert.equal(parseControlSchema(privOptionKey).code, "privileged_control");
});

// =========================================================================
// 5. GT-04.1 parseControlSchema — HTML / script injection payloads
// =========================================================================

test("parseControlSchema rejects HTML, script, URI scheme, event handler, and control-char payloads everywhere", () => {
  const base = makeValidSchema();
  const payloads = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "<svg/onload=alert(1)>",
    "&lt;script&gt;alert(1)&lt;/script&gt;",
    "&#60;iframe src=evil&#62;",
    "&#x3c;b&#x3e;bold&#x3c;/b&#x3e;",
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "Normal label onclick=alert(1)",
    "eval(document.cookie)",
    "Hello\u0000World",
    "Line\nbreak",
  ];

  for (const payload of payloads) {
    assert.equal(hasUnsafeControlText(payload), true, `hasUnsafeControlText should flag ${JSON.stringify(payload)}`);

    // In control label
    const badLabel = structuredClone(base);
    badLabel.controls[0].label = payload;
    const rLabel = parseControlSchema(badLabel);
    assert.equal(rLabel.ok, false);
    assert.equal(rLabel.code, "unsafe_content", `label should reject ${JSON.stringify(payload)}`);

    // In option label
    const badOptLabel = structuredClone(base);
    badOptLabel.controls[0].options[0].label = payload;
    const rOptLabel = parseControlSchema(badOptLabel);
    assert.equal(rOptLabel.ok, false);
    assert.equal(rOptLabel.code, "unsafe_content", `option label should reject ${JSON.stringify(payload)}`);

    // In option value & matching default
    const badOptVal = structuredClone(base);
    badOptVal.controls[0].options[0].value = payload;
    badOptVal.controls[0].default_value = payload;
    const rOptVal = parseControlSchema(badOptVal);
    assert.equal(rOptVal.ok, false);
    assert.equal(rOptVal.code, "unsafe_content", `option value should reject ${JSON.stringify(payload)}`);

    // In text default_value
    const badDefault = structuredClone(base);
    const note = badDefault.controls.find((c) => c.id === "note");
    note.default_value = payload;
    const rDef = parseControlSchema(badDefault);
    assert.equal(rDef.ok, false);
    assert.equal(rDef.code, "unsafe_content", `default_value should reject ${JSON.stringify(payload)}`);
  }

  // Verify safe studio labels (punctuation, degree symbol, parens, middot) are allowed
  for (const safe of ["17°C · rain", "Title size (pt)", "Night 2 of 3", "Doors 19:30", "70s", "From the art"]) {
    assert.equal(hasUnsafeControlText(safe), false, `safe label should pass: ${safe}`);
  }
});

// =========================================================================
// 6. GT-04.1 parseControlSchema — Malformed options, ranges, defaults & follow-ups
// =========================================================================

test("parseControlSchema rejects malformed options, invalid ranges, out-of-bounds defaults, and broken follow-up questions", () => {
  const base = makeValidSchema();

  // Select with empty options
  const emptyOpts = structuredClone(base);
  emptyOpts.controls[0].options = [];
  assert.equal(parseControlSchema(emptyOpts).code, "invalid_options");

  // Select with duplicate option values
  const dupOpts = structuredClone(base);
  dupOpts.controls[0].options.push({ ...dupOpts.controls[0].options[0] });
  assert.equal(parseControlSchema(dupOpts).code, "invalid_options");

  // Select with default_value not in options
  const badDef = structuredClone(base);
  badDef.controls[0].default_value = "nonexistent";
  assert.equal(parseControlSchema(badDef).code, "invalid_default");

  // Range with min > max
  const badRange = structuredClone(base);
  const seed = badRange.controls.find((c) => c.id === "art_seed");
  seed.min = 100;
  seed.max = 50;
  assert.equal(parseControlSchema(badRange).code, "invalid_range");

  // Range with default outside bounds
  const oobDefault = structuredClone(base);
  const seed2 = oobDefault.controls.find((c) => c.id === "art_seed");
  seed2.min = 10;
  seed2.max = 20;
  seed2.default_value = 25;
  assert.equal(parseControlSchema(oobDefault).code, "invalid_default");

  // Text with max_length <= 0
  const badMaxLen = structuredClone(base);
  const note = badMaxLen.controls.find((c) => c.id === "note");
  note.max_length = 0;
  assert.equal(parseControlSchema(badMaxLen).code, "invalid_range");

  // Toggle with non-boolean default
  const badToggle = structuredClone(base);
  const foil = badToggle.controls.find((c) => c.id === "foil_title");
  foil.default_value = "true";
  assert.equal(parseControlSchema(badToggle).code, "invalid_default");

  // Follow-up referencing unknown parent control
  const badFollowUp = structuredClone(base);
  badFollowUp.follow_up_questions = [
    {
      id: "q01",
      label: "Broken question",
      field: "layout_emphasis",
      route: "composition.update",
      when: { control_id: "missing_control", value: "x" },
      required: true,
      locked: false,
      options: [{ value: "a", label: "A" }],
      default_value: "a",
    },
  ];
  assert.equal(parseControlSchema(badFollowUp).code, "invalid_control");
});

test("validateControl and validateControlDraft enforce locks, ranges, unsafe text, and no_changes", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "draft-check");
  stub.personal.typography = { catalogVersion: "curated-fonts/1", fields: {}, lockedFields: ["title"] };
  const parsed = parseControlSchema(makeValidSchema(stub));
  assert.equal(parsed.ok, true);
  const schema = parsed.schema;

  // Unchanged draft returns no_changes
  const draft = defaultControlDraft(schema);
  const emptyCheck = validateControlDraft(schema, draft);
  assert.equal(emptyCheck.ok, false);
  assert.equal(emptyCheck.code, "no_changes");

  // Locked control change is rejected
  const lockedDraft = { ...draft, title_font: 2 };
  const lockedCheck = validateControlDraft(schema, lockedDraft);
  assert.equal(lockedCheck.ok, false);
  assert.equal(lockedCheck.code, "locked");

  // Unsafe text in note is rejected by validateControl and validateControlDraft
  assert.equal(validateControl(schema.controls, "note", "<script>alert(1)</script>").ok, false);
  const unsafeDraft = { ...draft, note: "<img src=x onerror=alert(1)>" };
  const unsafeCheck = validateControlDraft(schema, unsafeDraft);
  assert.equal(unsafeCheck.ok, false);
  assert.equal(unsafeCheck.code, "invalid_value");

  // Valid draft edits return only the changed controls
  const validDraft = { ...draft, edition: "letterpress", finish: "matte", note: "Encore at midnight." };
  const validCheck = validateControlDraft(schema, validDraft);
  assert.equal(validCheck.ok, true);
  assert.deepEqual(
    validCheck.changes.map((c) => [c.control.id, c.value]),
    [
      ["edition", "letterpress"],
      ["finish", "matte"],
      ["note", "Encore at midnight."],
    ],
  );

  // Rejection copy is static and calm for every code
  for (const code of ["unsupported_version", "privileged_control", "unsafe_content", "unknown_kind", "malformed_schema"]) {
    const copy = controlSchemaRejectionCopy(code);
    assert.ok(copy.length > 20 && !/[<>]/.test(copy));
  }
});

// =========================================================================
// 7. GT-04.4 chat-session.ts — Persistence, isolation, corruption, quota, account clear
// =========================================================================

test("chat-session persists messages, draft, action items, pending question, lastResults, and controlDraft per project", () => {
  const storage = makeMemoryStorage();
  const session = {
    projectId: "proj-alpha",
    messages: [
      { id: "facts", role: "agent", kind: "facts" },
      { id: "u1", role: "user", text: "Fix the date to 11 Oct 2024" },
      {
        id: "a1",
        role: "agent",
        kind: "text",
        text: "Here is what I would change: set the date to 11 Oct 2024.",
        by: "simulated",
        items: [
          { key: "k1", action: { type: "set_fact", field: "date", value: "2024-10-11" } },
          { key: "k2", action: { type: "set_style", edition: "letterpress" } },
        ],
      },
    ],
    draft: "Unsent follow-up message about amber light",
    items: {
      k1: { status: "applied" },
      k2: { status: "applying" }, // transient status must be dropped so reloads never stay stuck
    },
    pending: { field: "date", question: "Which date was it?", options: ["11 Oct 2024", "12 Oct 2024"] },
    lastResults: [{ action: { type: "set_fact", field: "date", value: "2024-10-11" }, status: "applied", ms: 12 }],
    controlDraft: { edition: "letterpress", foil_title: false, note: "Row G" },
    updatedAt: 1700000000000,
  };

  const saved = saveChatSession(session, { storage });
  assert.equal(saved.ok, true);

  const loaded = loadChatSession("proj-alpha", { storage });
  assert.equal(loaded.projectId, "proj-alpha");
  assert.equal(loaded.messages.length, 3);
  assert.equal(loaded.messages[1].text, "Fix the date to 11 Oct 2024");
  assert.equal(loaded.draft, "Unsent follow-up message about amber light");
  assert.deepEqual(loaded.items, { k1: { status: "applied" } }); // k2 "applying" stripped
  assert.deepEqual(loaded.pending, { field: "date", question: "Which date was it?", options: ["11 Oct 2024", "12 Oct 2024"] });
  assert.equal(loaded.lastResults.length, 1);
  assert.deepEqual(loaded.controlDraft, { edition: "letterpress", foil_title: false, note: "Row G" });
});

test("chat-session isolates projects (including special IDs) and leaves unrelated storage keys untouched", () => {
  const storage = makeMemoryStorage();
  storage.setItem("ticketstub.wall.v1", JSON.stringify([{ id: "proj-a" }]));

  saveChatSession({ ...createEmptyChatSession("proj-a"), draft: "Draft A" }, { storage });
  saveChatSession({ ...createEmptyChatSession("proj-b"), draft: "Draft B" }, { storage });
  saveChatSession({ ...createEmptyChatSession("__proto__"), draft: "Draft Proto" }, { storage });

  assert.equal(loadChatSession("proj-a", { storage }).draft, "Draft A");
  assert.equal(loadChatSession("proj-b", { storage }).draft, "Draft B");
  assert.equal(loadChatSession("__proto__", { storage }).draft, "Draft Proto");
  assert.equal(loadChatSession("proj-c", { storage }).draft, "");

  clearChatSession("proj-a", storage);
  assert.equal(loadChatSession("proj-a", { storage }).draft, "");
  assert.equal(loadChatSession("proj-b", { storage }).draft, "Draft B");

  const removed = clearAllChatSessions(storage);
  assert.equal(removed, 2);
  assert.equal(loadChatSession("proj-b", { storage }).draft, "");
  assert.equal(storage.getItem("ticketstub.wall.v1"), JSON.stringify([{ id: "proj-a" }]));
});

test("chat-session recovers cleanly from malformed JSON, wrong version, project mismatch, and invalid stored actions", () => {
  const storage = makeMemoryStorage();
  const key = chatSessionStorageKey("proj-corrupt");

  // Unparseable JSON
  storage.setItem(key, "{not valid json");
  const r1 = loadChatSession("proj-corrupt", { storage });
  assert.equal(r1.messages.length, 1);
  assert.equal(r1.draft, "");
  assert.equal(storage.getItem(key), null, "corrupt entry removed");

  // Wrong version
  storage.setItem(key, JSON.stringify({ version: 99, projectId: "proj-corrupt", draft: "bad" }));
  assert.equal(loadChatSession("proj-corrupt", { storage }).draft, "");

  // Project ID mismatch inside stored record
  storage.setItem(key, JSON.stringify({ version: CHAT_SESSION_VERSION, projectId: "other-project", draft: "leaked" }));
  assert.equal(loadChatSession("proj-corrupt", { storage }).draft, "");

  // Invalid action & malicious pending inside otherwise valid envelope are sanitized out safely
  storage.setItem(
    key,
    JSON.stringify({
      version: CHAT_SESSION_VERSION,
      projectId: "proj-corrupt",
      draft: "kept draft",
      messages: [
        { id: "facts", role: "agent", kind: "facts" },
        {
          id: "a1",
          role: "agent",
          kind: "text",
          text: "Proposal",
          by: "simulated",
          items: [
            { key: "bad", action: { type: "approve_order", approval: true } },
            { key: "good", action: { type: "set_finish", finish: "matte" } },
          ],
        },
      ],
      items: { bad: { status: "applied" }, good: { status: "applied" }, orphan: { status: "failed" } },
      pending: { field: "date", question: "<script>alert(1)</script>" },
      lastResults: [{ action: { type: "evil" }, status: "applied" }],
      updatedAt: 1700000000000,
    }),
  );
  const sanitized = loadChatSession("proj-corrupt", { storage });
  assert.equal(sanitized.draft, "kept draft");
  assert.equal(sanitized.messages[1].items.length, 1);
  assert.equal(sanitized.messages[1].items[0].key, "good");
  assert.deepEqual(sanitized.items, { good: { status: "applied" } });
  assert.equal(sanitized.pending, undefined);
  assert.deepEqual(sanitized.lastResults, []);
});

test("chat-session handles storage quota by evicting oldest peer sessions and trimming history without throwing", () => {
  // 1. Evict oldest peer session when quota is tight
  const tight = makeMemoryStorage({ maxBytes: 1200 });
  saveChatSession({ ...createEmptyChatSession("old-proj"), draft: "x".repeat(350), updatedAt: 1000 }, { storage: tight });
  saveChatSession({ ...createEmptyChatSession("mid-proj"), draft: "y".repeat(350), updatedAt: 2000 }, { storage: tight });
  const res = saveChatSession({ ...createEmptyChatSession("new-proj"), draft: "z".repeat(400), updatedAt: 3000 }, { storage: tight });
  assert.equal(res.ok, true);
  assert.ok((res.evicted ?? 0) >= 1, "oldest peer evicted");
  assert.equal(loadChatSession("old-proj", { storage: tight }).draft, "");
  assert.equal(loadChatSession("new-proj", { storage: tight }).draft, "z".repeat(400));

  // 2. Trim older messages when single session exceeds quota, preserving draft and pending question
  const trimStorage = makeMemoryStorage({ maxBytes: 1400 });
  const bigMessages = [{ id: "facts", role: "agent", kind: "facts" }];
  for (let i = 0; i < 30; i++) bigMessages.push({ id: `u${i}`, role: "user", text: `Message ${i} ${"detail ".repeat(12)}` });
  const trimmed = saveChatSession(
    {
      ...createEmptyChatSession("trim-proj"),
      messages: bigMessages,
      draft: "Keep this unsent draft",
      pending: { field: "venue", question: "Where was it?" },
      updatedAt: 5000,
    },
    { storage: trimStorage },
  );
  assert.equal(trimmed.ok, true);
  assert.equal(trimmed.trimmed, true);
  const afterTrim = loadChatSession("trim-proj", { storage: trimStorage });
  assert.equal(afterTrim.draft, "Keep this unsent draft");
  assert.deepEqual(afterTrim.pending, { field: "venue", question: "Where was it?" });
  assert.ok(afterTrim.messages.length < bigMessages.length);

  // 3. Complete storage failure fails soft without throwing
  const disabled = makeMemoryStorage({ failAllWrites: true });
  const failRes = saveChatSession({ ...createEmptyChatSession("disabled-proj"), draft: "hello" }, { storage: disabled });
  assert.equal(failRes.ok, false);
});

test("chat-session enforces account boundaries and clears signed-in sessions on sign-out or account switch", () => {
  const storage = makeMemoryStorage();
  saveChatSession({ ...createEmptyChatSession("guest-proj"), draft: "Guest draft" }, { storage });
  saveChatSession({ ...createEmptyChatSession("acct-a-proj", "acct-A"), draft: "Account A draft" }, { storage });
  saveChatSession({ ...createEmptyChatSession("acct-b-proj", "acct-B"), draft: "Account B draft" }, { storage });

  // Signing in / loading as acct-A sees acct-A and guest, never acct-B
  assert.equal(loadChatSession("acct-a-proj", { storage, accountId: "acct-A" }).draft, "Account A draft");
  assert.equal(loadChatSession("acct-b-proj", { storage, accountId: "acct-A" }).draft, "");
  assert.equal(storage.getItem(chatSessionStorageKey("acct-b-proj")), null);

  // While auth is unresolved (accountId omitted), signed-in sessions are not leaked and not deleted
  assert.equal(loadChatSession("acct-a-proj", { storage }).draft, "");
  assert.notEqual(storage.getItem(chatSessionStorageKey("acct-a-proj")), null);
  assert.equal(loadChatSession("guest-proj", { storage }).draft, "Guest draft");

  // Re-seed acct-B and test sign-out (accountId: null) clears all signed-in sessions but preserves guest draft
  saveChatSession({ ...createEmptyChatSession("acct-b-proj", "acct-B"), draft: "Account B draft" }, { storage });
  const cleared = reconcileChatSessionsForAccount(null, storage);
  assert.equal(cleared, 2);
  assert.equal(loadChatSession("acct-a-proj", { storage, accountId: null }).draft, "");
  assert.equal(loadChatSession("acct-b-proj", { storage, accountId: null }).draft, "");
  assert.equal(loadChatSession("guest-proj", { storage, accountId: null }).draft, "Guest draft");
  assert.ok(chatSessionStorageKey("guest-proj").startsWith(CHAT_SESSION_KEY_PREFIX));
});

// =========================================================================
// 8. #93 FactInclusion parity & GT-04.1 rejected-schema fallback in AgentChat markup
// =========================================================================

test("AgentChat renders shared FactInclusion (Add to stub / Remove from stub, no aria-pressed, no Keep on stub) and safe rejected-schema fallback", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "ssr-agent");
  const fakeGen = { start: async () => ({ started: false, op: { phase: "failed" } }) };

  const validHtml = renderToStaticMarkup(createElement(AgentChat, { stub, onChange() {}, generation: fakeGen }));
  assert.doesNotMatch(validHtml, /Keep on stub/);
  assert.doesNotMatch(validHtml, />Kept</);
  assert.match(validHtml, /Included by default/);
  assert.match(validHtml, /Add to stub:|Remove from stub:/);
  assert.match(validHtml, /Selected for stub|Not selected/);
  // Inclusion buttons must not use aria-pressed
  for (const m of validHtml.matchAll(/<button[^>]*aria-label="(?:Add to stub|Remove from stub):[^"]*"[^>]*>/g)) {
    assert.doesNotMatch(m[0], /aria-pressed/);
  }
  assert.match(validHtml, /Design controls/);

  // Privileged & XSS schemas render the safe rejection banner without rendering malicious markup
  const maliciousSchema = {
    ...makeValidSchema(stub),
    approval: true,
    purchase: true,
    controls: [
      {
        id: "evil",
        label: "<script>window.__xss=1</script>",
        kind: "select",
        value_type: "string",
        field: "edition",
        route: "composition.update",
        options: [{ value: "a", label: "<img src=x onerror=alert(1)>" }],
        default_value: "a",
        locked: false,
      },
    ],
  };
  const rejectedHtml = renderToStaticMarkup(
    createElement(AgentChat, { stub, onChange() {}, generation: fakeGen, controlSchema: maliciousSchema }),
  );
  assert.match(rejectedHtml, /data-control-schema-state="rejected"/);
  assert.match(rejectedHtml, /data-rejection-code="privileged_control"/);
  assert.doesNotMatch(rejectedHtml, /window\.__xss/);
  assert.doesNotMatch(rejectedHtml, /<script>window/);
  assert.doesNotMatch(rejectedHtml, /onerror=alert/);
});

test("buildLocalControlSchema never self-rejects on multi-line notes, >120-char fact labels, or markup in user data", () => {
  const stub = newStub(structuredClone(PALE_HOURS), "multiline-long-facts");
  stub.personal.note = "Best night\never!\nRow G &lt;encore&gt;";
  stub.event.facts.push({
    id: "long_note",
    label: `Doors & special guest line-up ${"details ".repeat(20)}<script>bad</script>`,
    value: "Special guests",
    source: "fixture",
    confidence: 0.9,
    provenance: "simulated",
    kept: true,
  });

  const localSchema = buildLocalControlSchema(stub);
  const parsed = parseControlSchema(localSchema);
  assert.equal(parsed.ok, true, !parsed.ok ? parsed.reason : "");
  const longOpt = parsed.schema.controls.find((c) => c.id === "kept_facts")?.options?.find((o) => o.value === "long_note");
  assert.ok(longOpt && longOpt.label.length <= 120 && !/[<>]/.test(longOpt.label));

  const fakeGen = { start: async () => ({ started: false, op: { phase: "failed" } }) };
  const html = renderToStaticMarkup(createElement(AgentChat, { stub, onChange() {}, generation: fakeGen }));
  assert.doesNotMatch(html, /data-control-schema-state="rejected"/);
  assert.match(html, /Design controls/);
});

test("executeControlChanges refuses unmapped external control IDs explicitly without claiming Applied", async () => {
  const fixturePath = new URL("../src/customer/studio/creative/fixtures/controls-producer-valid.json", import.meta.url);
  const fx = JSON.parse(readFileSync(fixturePath, "utf8"));
  let current = newStub(structuredClone(PALE_HOURS), "ext-controls");
  let commits = 0;
  let genCalls = 0;

  const outcome = await executeControlChanges({
    rawSchema: fx.schema,
    draft: { ...defaultControlDraft(fx.schema), c01: "large", c04: "vibrant" },
    getStub: () => current,
    commit: (next) => {
      commits++;
      current = next;
    },
    startGeneration: async () => {
      genCalls++;
      return { started: true, op: { phase: "applied" } };
    },
  });

  assert.equal(outcome.ok, false);
  assert.equal(commits, 0, "must not mutate stub for unmapped controls");
  assert.equal(genCalls, 0, "must not start generation for unmapped controls");
  assert.deepEqual(outcome.appliedLabels, []);
  assert.deepEqual(outcome.clearedKeys, []);
  assert.match(outcome.error ?? "", /Name size.*Artwork style/);
  assert.doesNotMatch(outcome.message ?? "", /Applied design controls/);
});

test("executeControlChanges checks requiredBlockers before committing composition edits and reports non-applied art phases truthfully", async () => {
  // 1. Missing required venue blocks the whole batch before committing edition change
  let blockedStub = newStub(
    {
      type: "concert",
      title: "Blocked Show",
      dateISO: "2026-10-12",
      facts: [{ id: "date", label: "12 Oct", value: "2026-10-12", source: "fixture", confidence: 0.95, provenance: "simulated", kept: true }],
    },
    "blocked-batch",
  );
  const blockedSchema = buildLocalControlSchema(blockedStub);
  let commits = 0;
  const blockedOut = await executeControlChanges({
    rawSchema: blockedSchema,
    draft: { ...defaultControlDraft(blockedSchema), edition: "letterpress", art_vibe: "Neon" },
    getStub: () => blockedStub,
    commit: (next) => {
      commits++;
      blockedStub = next;
    },
    startGeneration: async () => ({ started: true, op: { phase: "applied" } }),
  });
  assert.equal(blockedOut.ok, false);
  assert.equal(commits, 0, "composition edit must not commit before requiredBlockers gate");
  assert.match(blockedOut.error ?? "", /Confirm the venue/i);

  // 2. Non-applied generation phases (ready / canceled / interrupted / failed) must never claim artwork was applied
  for (const phase of ["ready", "canceled", "interrupted", "failed"]) {
    let stub = newStub(structuredClone(PALE_HOURS), `phase-${phase}`);
    const schema = buildLocalControlSchema(stub);
    const out = await executeControlChanges({
      rawSchema: schema,
      draft: { ...defaultControlDraft(schema), edition: "letterpress", art_vibe: "Neon" },
      getStub: () => stub,
      commit: (next) => {
        stub = next;
      },
      startGeneration: async () => ({ started: true, op: { phase } }),
    });
    assert.equal(out.ok, false, `${phase} must not report ok: true`);
    assert.deepEqual(out.clearedKeys, ["edition"], `${phase} clears only committed composition key, keeping art_vibe unapplied`);
    assert.doesNotMatch(out.message ?? "", /Applied design controls/, `${phase} must not falsely claim full control apply`);
    if (phase === "ready") {
      assert.match(out.message ?? "", /ready for review/i);
      assert.equal(out.error, undefined);
    } else if (phase === "canceled") {
      assert.match(out.error ?? "", /canceled/i);
    } else if (phase === "interrupted") {
      assert.match(out.error ?? "", /interrupted/i);
    } else {
      assert.match(out.error ?? "", /Could not update the artwork/i);
    }
  }
});
