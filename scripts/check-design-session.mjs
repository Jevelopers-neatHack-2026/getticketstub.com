// GT-04 & #93 offline Chrome verification for the design session (AgentChat persistence,
// strict schema-driven Apply/Regenerate controls, adversarial schema rejection, and
// shared FactInclusion Add/Remove semantics).
//
// Usage:
//   node scripts/check-design-session.mjs <base-url> [evidence-dir]
//   node scripts/check-design-session.mjs [--base-url <url>] [--evidence-dir <dir>]
//
// When no base URL is supplied, starts its own loopback-only `next start` production server
// with scripts/lib/fixture-network-guard.mjs preloaded and provider keys stripped.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromePath, launchBrowser } from "./lib/cdp.mjs";
import { clickVisibleButton } from "./lib/visible-pointer.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseCli(argv) {
  let baseUrl = null;
  let evidenceDir = null;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") baseUrl = argv[++i] ?? null;
    else if (a.startsWith("--base-url=")) baseUrl = a.slice("--base-url=".length);
    else if (a === "--evidence-dir") evidenceDir = argv[++i] ?? null;
    else if (a.startsWith("--evidence-dir=")) evidenceDir = a.slice("--evidence-dir=".length);
    else if (!a.startsWith("--")) positional.push(a);
  }
  if (!baseUrl && positional[0]) baseUrl = positional[0];
  if (!evidenceDir && positional[1]) evidenceDir = positional[1];
  return {
    baseUrl: baseUrl ? baseUrl.replace(/\/$/, "") : null,
    evidenceDir: evidenceDir ? resolve(evidenceDir) : null,
  };
}

const cli = parseCli(process.argv.slice(2));
const shotDir = cli.evidenceDir ? join(cli.evidenceDir, "design-session-screenshots") : null;
if (shotDir) mkdirSync(shotDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const checks = [];
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failed++;
  checks.push({ name, ok, ...(ok ? {} : { detail: String(detail).slice(0, 300) }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  return ok;
}

function freePort() {
  return new Promise((ok, no) => {
    const s = createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

async function startLocalServer() {
  if (!existsSync(join(root, ".next/BUILD_ID"))) {
    throw new Error("missing .next/BUILD_ID — run `npm run build` before check-design-session.mjs");
  }
  const tmp = mkdtempSync(join(tmpdir(), "ts-design-session-"));
  const netLog = join(tmp, "blocked-network.log");
  writeFileSync(netLog, "");
  const guardUrl = pathToFileURL(join(root, "scripts/lib/fixture-network-guard.mjs")).href;
  const env = { ...process.env };
  for (const k of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "TICKETMASTER_API_KEY",
    "RESEND_API_KEY",
    "TICKETSTUB_RUNTIME_MODE",
    "APP_URL",
  ]) {
    delete env[k];
  }
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: root,
      env: {
        ...env,
        PORT: String(port),
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${guardUrl}`.trim(),
        VERIFY_NET_LOG: netLog,
        TICKETSTUB_DB: join(tmp, "verify.sqlite"),
        TICKETSTUB_FILES: join(tmp, "files"),
        TICKETSTUB_SANDBOX_MAIL: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) {
      rmSync(tmp, { recursive: true, force: true });
      throw new Error(`local server exited early:\n${log.slice(0, 400)}`);
    }
    try {
      if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) })).ok) {
        return {
          base,
          netLog,
          async stop() {
            if (child.exitCode === null && child.signalCode === null) {
              const exited = new Promise((r) => child.once("close", r));
              child.kill();
              await Promise.race([exited, sleep(5000)]);
              if (child.exitCode === null) child.kill("SIGKILL");
            }
            rmSync(tmp, { recursive: true, force: true });
          },
        };
      }
    } catch {
      /* waiting for startup */
    }
    await sleep(500);
  }
  child.kill("SIGKILL");
  rmSync(tmp, { recursive: true, force: true });
  throw new Error(`local server did not answer /api/health within 30s:\n${log.slice(0, 400)}`);
}

const SESSION_PREFIX = "ticketstub.agent.session.v1:";
const sessionKey = (id) => `${SESSION_PREFIX}${encodeURIComponent(id)}`;

const makeFixtureStub = (id, title, dateISO, venue) => ({
  id,
  createdAt: "2026-10-12T12:00:00.000Z",
  updatedAt: Date.now(),
  event: {
    type: "concert",
    title,
    subtitle: "Autumn Tour",
    venue,
    city: "Glasgow",
    dateISO,
    facts: [
      { id: "date", label: "12 Oct", value: dateISO, source: "event fixture", confidence: 0.96, provenance: "simulated", kept: true },
      { id: "venue", label: venue, value: venue, source: "event fixture", confidence: 0.95, provenance: "simulated", kept: true },
      { id: "run", label: "Night 2 of 3", value: "Night 2 of 3", source: "tour fixture", confidence: 0.92, provenance: "simulated", kept: true },
      { id: "opener", label: "Support: Kestrel", value: "Kestrel", source: "tour fixture", confidence: 0.9, provenance: "simulated", kept: false },
      { id: "weather", label: "Weather: pending", value: "", source: "Open-Meteo", confidence: 0.1, provenance: "pending", kept: false },
    ],
  },
  versions: [
    {
      id: `${id}-v1`,
      edition: "researched",
      art: { kind: "procedural", seed: 42, provenance: "simulated" },
      createdAt: "2026-10-12T12:00:00.000Z",
    },
  ],
  currentVersionId: `${id}-v1`,
  personal: { titleFont: 0, titleColor: "", foilTitle: true, hiddenFields: [], friends: [] },
  material: "card",
  finish: "foil",
  torn: false,
  wallAngle: 0,
  photos: [],
});

const ownServer = cli.baseUrl ? null : await startLocalServer();
const base = cli.baseUrl ?? ownServer.base;
const evidence = {
  chrome: chromePath() ? basename(chromePath()) : null,
  mode: "fixture",
  viewports: [],
};

const browser = await launchBrowser();
try {
  const viewports = [
    { name: "phone", width: 390, height: 844, desktop: false, primaryId: "ds-phone-1", secondId: "ds-phone-2" },
    { name: "desktop", width: 1280, height: 900, desktop: true, primaryId: "ds-desk-1", secondId: "ds-desk-2" },
  ];
  for (const vp of viewports) {
    await runViewport(vp);
  }
  if (ownServer) {
    const blocked = readFileSync(ownServer.netLog, "utf8").trim();
    check("offline fixture network guard recorded zero external requests", blocked === "", blocked.slice(0, 200));
  }
} catch (e) {
  check("design-session suite ran to completion", false, e instanceof Error ? e.stack : String(e));
} finally {
  await browser.close();
  if (ownServer) await ownServer.stop();
}

if (cli.evidenceDir) {
  mkdirSync(cli.evidenceDir, { recursive: true });
  writeFileSync(
    join(cli.evidenceDir, "design-session.json"),
    JSON.stringify({ ...evidence, passed, failed, checks }, null, 2),
  );
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

async function runViewport(vp) {
  const T = (s) => `${vp.name} @${vp.width}: ${s}`;
  const page = await browser.newPage({ width: vp.width, height: vp.height, mobile: !vp.desktop });
  const vpLog = { name: vp.name, width: vp.width, height: vp.height, steps: [] };
  evidence.viewports.push(vpLog);

  const shot = async (name) => {
    if (shotDir) await page.screenshot(join(shotDir, `design-session-${vp.width}-${name}.png`));
  };

  const tap = async (text, scope = '[role="dialog"]') => {
    const receipt = await clickVisibleButton(page, { text, scope });
    return receipt.clicked;
  };

  const openAsk = async () => {
    const clicked = (await tap("Ask", "button")) || (await tap("Ask", "[role=toolbar]"));
    return clicked && (await page.waitFor(`!!document.querySelector('[role="dialog"] form input')`, 8000));
  };

  const closeAsk = async () => {
    await page.key("Escape");
    return page.waitFor(`!document.querySelector('[role="dialog"]')`, 6000);
  };

  const readStub = (id) =>
    page.eval(`(() => {
      const w = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
      const s = w.find((x) => x.id === ${JSON.stringify(id)});
      if (!s) return null;
      const v = s.versions.find((x) => x.id === s.currentVersionId) || s.versions[0];
      return {
        id: s.id,
        dateISO: s.event.dateISO,
        edition: v.edition,
        finish: s.finish,
        versions: s.versions.length,
        currentVersionId: s.currentVersionId,
        note: s.personal.note || "",
        kept: Object.fromEntries(s.event.facts.map((f) => [f.id, !!f.kept])),
      };
    })()`);

  const idle = () =>
    page.waitFor(
      `!/Thinking|Remixing|Adding procedural|Checking what happened|Updating artwork|Regenerating/.test(document.querySelector('[role="dialog"]')?.innerText ?? "")`,
      12000,
    );

  const sendMessage = async (text) => {
    const ok = await page.eval(`(() => {
      const el = document.querySelector('[role="dialog"] form input');
      if (!el) return false;
      el.focus();
      el.select?.();
      return true;
    })()`);
    if (!ok) return false;
    await page.type(text);
    return tap("Send");
  };

  try {
    // Seed two isolated fixture stubs into browser storage.
    await page.goto(`${base}/make`, { settle: 300 });
    const stubs = [
      makeFixtureStub(vp.primaryId, "Harbour Lights", "2024-10-12", "Barrowland Ballroom"),
      makeFixtureStub(vp.secondId, "Velvet Echo", "2024-11-03", "King Tut's"),
    ];
    await page.eval(`(() => {
      localStorage.clear();
      localStorage.setItem("ticketstub.wall.v1", ${JSON.stringify(JSON.stringify(stubs))});
      localStorage.setItem("ticketstub.hint.swipe.v1", "1");
    })()`);

    await page.goto(`${base}/studio/${vp.primaryId}`, { settle: 500 });
    check(T("studio opens on primary fixture stub"), await page.waitFor(`!!document.querySelector('figure[data-edition]')`, 15000));
    check(T("Ask opens AgentChat dialog"), await openAsk());
    await sleep(450);

    // ---- 1. #93 FactInclusion parity inside AgentChat ----
    const factAudit = await page.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"]');
      if (!dlg) return null;
      const buttons = [...dlg.querySelectorAll('button')];
      const legacyButtons = buttons.filter((b) => /^(Kept|Keep on stub)$/.test(b.textContent.trim()));
      const incButtons = buttons.filter((b) => /^(Add to stub|Remove from stub):/.test(b.getAttribute('aria-label') || ''));
      const pressedOnInc = incButtons.filter((b) => b.getAttribute('aria-pressed') !== null);
      const smallInc = incButtons.filter((b) => b.getBoundingClientRect().height < 43.5);
      const describedOk = incButtons.every((b) => {
        const id = b.getAttribute('aria-describedby');
        const el = id && document.getElementById(id);
        return !!el && /^(Selected for stub|Not selected)$/.test(el.textContent.trim());
      });
      const text = dlg.innerText;
      return {
        legacyCount: legacyButtons.length,
        incCount: incButtons.length,
        pressedCount: pressedOnInc.length,
        smallCount: smallInc.length,
        describedOk,
        hasIncludedByDefault: text.includes('Included by default'),
        hasExtraCount: /1 extra fact selected/.test(text),
        hasNotKnownYet: text.includes('Not known yet'),
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      };
    })()`);
    check(
      T("#93 AgentChat uses Add to stub / Remove from stub with truthful status, >=44px targets, and zero aria-pressed or Keep on stub"),
      !!factAudit &&
        factAudit.legacyCount === 0 &&
        factAudit.incCount === 2 &&
        factAudit.pressedCount === 0 &&
        factAudit.smallCount === 0 &&
        factAudit.describedOk &&
        factAudit.hasIncludedByDefault &&
        factAudit.hasExtraCount &&
        factAudit.hasNotKnownYet &&
        !factAudit.overflow,
      JSON.stringify(factAudit),
    );

    // Toggle optional fact via AgentChat's shared FactInclusion button
    const removeClicked = await page.eval(`(() => {
      const b = document.querySelector('[role="dialog"] button[aria-label="Remove from stub: Night 2 of 3"]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    check(
      T("#93 clicking Remove from stub in AgentChat excludes the fact and updates label/count"),
      removeClicked &&
        (await page.waitFor(
          `!!document.querySelector('[role="dialog"] button[aria-label="Add to stub: Night 2 of 3"]') && /0 extra facts selected/.test(document.querySelector('[role="dialog"]')?.innerText || '')`,
          5000,
        )) &&
        (await readStub(vp.primaryId))?.kept?.run === false,
    );
    const addClicked = await page.eval(`(() => {
      const b = document.querySelector('[role="dialog"] button[aria-label="Add to stub: Night 2 of 3"]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    check(
      T("#93 clicking Add to stub in AgentChat restores the fact and status"),
      addClicked &&
        (await page.waitFor(
          `!!document.querySelector('[role="dialog"] button[aria-label="Remove from stub: Night 2 of 3"]') && /1 extra fact selected/.test(document.querySelector('[role="dialog"]')?.innerText || '')`,
          5000,
        )) &&
        (await readStub(vp.primaryId))?.kept?.run === true,
    );
    await shot("01-facts-inclusion");

    // ---- 2. GT-04.4 Conversation, proposal status, pendingRef, and draft persistence ----
    check(T("send date correction request"), await sendMessage("Fix the date to 11 Oct 2024"));
    check(
      T("agent proposes date change"),
      await page.waitFor(`/Set the date to 11 Oct 2024/.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 12000),
    );
    await idle();
    check(T("apply proposed date change"), await tap("Apply"));
    check(
      T("follow-up confirms date change"),
      await page.waitFor(`/Done: date set to 11 Oct 2024/.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 12000),
    );
    await idle();

    // Trigger pending question (pendingRef.field = "date")
    check(T("send impossible date to establish pending question"), await sendMessage("fix the date to 2024-02-31"));
    check(
      T("agent asks follow-up question for date"),
      await page.waitFor(`/Which date was it\\?/.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 12000),
    );
    await idle();

    // Type an unsent draft without sending
    const draftText = "Keep the warm amber lighting";
    await page.eval(`(() => {
      const el = document.querySelector('[role="dialog"] form input');
      el.focus();
    })()`);
    await page.type(draftText);
    await sleep(150);

    // Close and reopen Ask sheet
    check(T("close Ask sheet"), await closeAsk());
    check(T("reopen Ask sheet"), await openAsk());
    await sleep(300);

    const afterReopen = await page.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"]');
      const input = dlg?.querySelector('form input');
      const applied = [...(dlg?.querySelectorAll('li[data-status="applied"]') || [])].length;
      const stored = JSON.parse(localStorage.getItem(${JSON.stringify(sessionKey(vp.primaryId))}) || 'null');
      return {
        draft: input?.value ?? "",
        hasFollowup: /Done: date set to 11 Oct 2024/.test(dlg?.innerText ?? ""),
        hasQuestion: /Which date was it\\?/.test(dlg?.innerText ?? ""),
        applied,
        pendingField: stored?.pending?.field ?? null,
      };
    })()`);
    check(
      T("GT-04.4 conversation, applied proposal status, pending question, and unsent draft survive sheet close/reopen"),
      afterReopen.draft === draftText &&
        afterReopen.hasFollowup &&
        afterReopen.hasQuestion &&
        afterReopen.applied >= 1 &&
        afterReopen.pendingField === "date",
      JSON.stringify(afterReopen),
    );
    await shot("02-reopen-persisted");

    // Full page reload
    await page.goto(`${base}/studio/${vp.primaryId}`, { settle: 500 });
    check(T("studio reloads cleanly"), await page.waitFor(`!!document.querySelector('figure[data-edition]')`, 15000));
    check(T("reopen Ask sheet after full page reload"), await openAsk());
    await sleep(300);

    const afterReload = await page.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"]');
      const input = dlg?.querySelector('form input');
      const applied = [...(dlg?.querySelectorAll('li[data-status="applied"]') || [])].length;
      return {
        draft: input?.value ?? "",
        hasFollowup: /Done: date set to 11 Oct 2024/.test(dlg?.innerText ?? ""),
        hasQuestion: /Which date was it\\?/.test(dlg?.innerText ?? ""),
        applied,
      };
    })()`);
    check(
      T("GT-04.4 conversation, applied proposal status, and unsent draft survive full page reload"),
      afterReload.draft === draftText &&
        afterReload.hasFollowup &&
        afterReload.hasQuestion &&
        afterReload.applied >= 1,
      JSON.stringify(afterReload),
    );

    // Prove persisted pendingRef actually drives the next turn after reload (bare date without the word "date")
    await page.eval(`(() => {
      const el = document.querySelector('[role="dialog"] form input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    check(T("answer persisted pending question after reload with bare date"), await sendMessage("14 Oct 2024"));
    check(
      T("persisted pendingRef translates bare date into Set the date to 14 Oct 2024"),
      await page.waitFor(`/Set the date to 14 Oct 2024/.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 12000),
    );
    await idle();

    // ---- 3. GT-04.1 / GT-04.2 / GT-04.3 Schema-driven Design Controls (Apply & Regenerate) ----
    const openControls = await page.eval(`(() => {
      const b = document.querySelector('[role="dialog"] button[data-controls-toggle]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    check(
      T("Design controls panel opens with valid creative-controls/1.1 schema"),
      openControls &&
        (await page.waitFor(
          `document.querySelector('[role="dialog"] [data-control-schema-state="valid"]')?.getAttribute('data-schema-version') === 'creative-controls/1.1'`,
          5000,
        )),
    );
    const applyInitiallyDisabled = await page.eval(`!!document.querySelector('[role="dialog"] button[data-controls-apply]')?.disabled`);
    check(T("Apply controls is disabled before any draft edit"), applyInitiallyDisabled);

    const beforeDraft = await readStub(vp.primaryId);
    // Edit edition -> letterpress and finish -> matte in the local control draft
    const drafted = await page.eval(`(() => {
      const setSelect = (controlId, val) => {
        const sel = document.querySelector('[role="dialog"] [data-control-id="' + controlId + '"] select');
        if (!sel) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, val);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      };
      return setSelect('edition', 'letterpress') && setSelect('finish', 'matte');
    })()`);
    await sleep(150);
    const whileDrafting = await readStub(vp.primaryId);
    const applyEnabled = await page.eval(`!document.querySelector('[role="dialog"] button[data-controls-apply]')?.disabled`);
    check(
      T("GT-04.2 local control draft edits do not mutate the stub until Apply controls is pressed"),
      drafted &&
        applyEnabled &&
        whileDrafting.edition === beforeDraft.edition &&
        whileDrafting.finish === beforeDraft.finish &&
        whileDrafting.versions === beforeDraft.versions,
      JSON.stringify({ beforeDraft, whileDrafting, applyEnabled }),
    );
    await shot("03-controls-draft");

    // Close and reopen Ask before applying to prove unsaved control draft edits survive reopen too
    check(T("close Ask sheet with unsaved control draft"), await closeAsk());
    check(T("reopen Ask sheet with unsaved control draft"), await openAsk());
    await page.eval(`document.querySelector('[role="dialog"] button[data-controls-toggle]')?.click()`);
    await page.waitFor(`!!document.querySelector('[role="dialog"] [data-control-id="edition"] select')`, 5000);
    const persistedDraftValues = await page.eval(`({
      edition: document.querySelector('[role="dialog"] [data-control-id="edition"] select')?.value ?? '',
      finish: document.querySelector('[role="dialog"] [data-control-id="finish"] select')?.value ?? '',
      applyDisabled: !!document.querySelector('[role="dialog"] button[data-controls-apply]')?.disabled,
    })`);
    check(
      T("GT-04.4 unsaved control draft values survive sheet close/reopen"),
      persistedDraftValues.edition === "letterpress" && persistedDraftValues.finish === "matte" && !persistedDraftValues.applyDisabled,
      JSON.stringify(persistedDraftValues),
    );

    // Apply validated controls
    const appliedControls = await page.eval(`(() => {
      const b = document.querySelector('[role="dialog"] button[data-controls-apply]');
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`);
    check(
      T("GT-04.2 Apply controls applies validated edition + finish and states nothing was approved or purchased"),
      appliedControls &&
        (await page.waitFor(`/Nothing was approved or purchased/.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 8000)),
    );
    const afterControls = await readStub(vp.primaryId);
    check(
      T("stub reflects applied schema controls (letterpress + matte)"),
      afterControls.edition === "letterpress" && afterControls.finish === "matte",
      JSON.stringify(afterControls),
    );

    // Explicit Regenerate art creates a new immutable DesignVersion
    const versionsBeforeRegen = afterControls.versions;
    const clickedRegen = await page.eval(`(() => {
      const b = document.querySelector('[role="dialog"] button[data-controls-regenerate]');
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()`);
    check(
      T("GT-04.3 explicit Regenerate art creates a new immutable DesignVersion"),
      clickedRegen &&
        (await page.waitFor(
          `JSON.parse(localStorage.getItem('ticketstub.wall.v1') || '[]').find((x) => x.id === ${JSON.stringify(vp.primaryId)})?.versions?.length > ${versionsBeforeRegen}`,
          12000,
        )),
    );
    await idle();
    await shot("04-controls-applied");

    // ---- 4. GT-04.1 Malformed, privileged, and XSS control schemas are rejected cleanly ----
    const adversarialCases = [
      {
        label: "privileged approval/purchase schema",
        expectedCode: "privileged_control",
        schema: {
          schema_version: "creative-controls/1.1",
          contract_status: "local-consumer-proposal",
          tenant_id: "studio-local",
          project_id: vp.primaryId,
          brief_id: `brief-${vp.primaryId}`,
          expected_versions: { brief: "b1", design: "d1", composition: "c1" },
          controls: [],
          follow_up_questions: [],
          submit_intent: "apply",
          approval: true,
          purchase: true,
        },
      },
      {
        label: "unsupported schema version",
        expectedCode: "unsupported_version",
        schema: {
          schema_version: "creative-controls/9.9",
          contract_status: "local-consumer-proposal",
          tenant_id: "studio-local",
          project_id: vp.primaryId,
          brief_id: `brief-${vp.primaryId}`,
          expected_versions: { brief: "b1", design: "d1", composition: "c1" },
          controls: [],
          follow_up_questions: [],
          submit_intent: "apply",
          approval: false,
          purchase: false,
        },
      },
      {
        label: "HTML/script injection in control label",
        expectedCode: "unsafe_content",
        schema: {
          schema_version: "creative-controls/1.1",
          contract_status: "local-consumer-proposal",
          tenant_id: "studio-local",
          project_id: vp.primaryId,
          brief_id: `brief-${vp.primaryId}`,
          expected_versions: { brief: "b1", design: "d1", composition: "c1" },
          controls: [
            {
              id: "edition",
              label: "<img src=x onerror=window.__designSessionXss=1>",
              kind: "select",
              value_type: "string",
              field: "edition",
              route: "composition.update",
              options: [{ value: "minimal", label: "Minimal" }],
              default_value: "minimal",
              locked: false,
            },
          ],
          follow_up_questions: [],
          submit_intent: "apply",
          approval: false,
          purchase: false,
        },
      },
    ];

    for (const adv of adversarialCases) {
      await closeAsk();
      await page.eval(`(() => {
        const key = ${JSON.stringify(sessionKey(vp.primaryId))};
        const rec = JSON.parse(localStorage.getItem(key) || '{"version":1,"projectId":${JSON.stringify(vp.primaryId)},"messages":[{"id":"facts","role":"agent","kind":"facts"}],"draft":"","items":{},"lastResults":[],"updatedAt":1}');
        rec.controlSchema = ${JSON.stringify(adv.schema)};
        localStorage.setItem(key, JSON.stringify(rec));
      })()`);
      await openAsk();
      await sleep(250);
      const state = await page.eval(`(() => {
        const dlg = document.querySelector('[role="dialog"]');
        const rejected = dlg?.querySelector('[data-control-schema-state="rejected"]');
        const renderedControls = dlg?.querySelectorAll('[data-control-id]').length ?? 0;
        const rawHtmlLeak = (dlg?.innerHTML || '').includes('__designSessionXss');
        return {
          code: rejected?.getAttribute('data-rejection-code') ?? null,
          renderedControls,
          xssFlag: Boolean(window.__designSessionXss),
          rawHtmlLeak,
        };
      })()`);
      check(
        T(`GT-04.1 rejects ${adv.label} safely (${adv.expectedCode}) with zero controls rendered and zero XSS`),
        state.code === adv.expectedCode && state.renderedControls === 0 && !state.xssFlag && !state.rawHtmlLeak,
        JSON.stringify(state),
      );
    }
    await shot("05-schema-rejected");

    // Reset controls recovers cleanly back to valid studio controls
    const resetClicked = await page.eval(`(() => {
      const b = document.querySelector('[role="dialog"] button[data-controls-schema-reset]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
    check(
      T("Reset controls recovers cleanly from rejected schema to valid studio controls"),
      resetClicked && (await page.waitFor(`!!document.querySelector('[role="dialog"] button[data-controls-toggle]')`, 5000)),
    );

    // ---- 5. GT-04.4 Project isolation ----
    await page.goto(`${base}/studio/${vp.secondId}`, { settle: 500 });
    check(T("switch to second project"), await page.waitFor(`!!document.querySelector('figure[data-edition]')`, 15000));
    check(T("open Ask on second project"), await openAsk());
    await sleep(300);
    const secondState = await page.eval(`(() => {
      const dlg = document.querySelector('[role="dialog"]');
      const input = dlg?.querySelector('form input');
      const text = dlg?.innerText ?? '';
      return {
        draft: input?.value ?? '',
        hasFirstProjectMessage: /Done: date set to 11 Oct 2024|Harbour Lights|amber lighting/.test(text),
        hasSecondTitle: text.includes('Velvet Echo'),
      };
    })()`);
    check(
      T("GT-04.4 project switch isolates conversation and draft (zero cross-project bleed)"),
      secondState.draft === "" && !secondState.hasFirstProjectMessage && secondState.hasSecondTitle,
      JSON.stringify(secondState),
    );

    check(
      T("no console errors and no failed network requests"),
      page.consoleErrors.length === 0 && page.failed.length === 0,
      JSON.stringify({ errors: page.consoleErrors.slice(0, 3), failed: page.failed.slice(0, 3) }),
    );
    vpLog.steps.push({ ok: true });
  } finally {
    await page.close();
  }
}
