// GT-06A offline browser verifier for version states, comparison enhancements, pagination, cross-tab conflict guard,
// and zero-network version browse/compare/restore.
//   node scripts/check-versions.mjs --evidence-dir <dir>
//   node scripts/check-versions.mjs <base-url> [evidence-dir]
//   node scripts/check-versions.mjs --base-url <url> --evidence-dir <dir>
// When no base URL is given, starts its own loopback-only `next start` server (requires `.next/BUILD_ID`) with
// provider keys stripped and `scripts/lib/fixture-network-guard.mjs` preloaded. Runs real headless Chrome over CDP
// (loopback only). Exits nonzero on any failed check, unexpected network request, or serious/critical axe violation.
import { spawn } from "node:child_process";
import { createRequire, registerHooks } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchBrowser } from "./lib/cdp.mjs";

process.removeAllListeners("warning"); // .ts sources have no package "type"; reparse warning is noise here
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "src");
registerHooks({
  resolve(specifier, context, next) {
    let spec = specifier;
    if (spec.startsWith("@/")) spec = pathToFileURL(join(srcDir, spec.slice(2))).href;
    try {
      return next(spec, context);
    } catch (err) {
      if (!/^(\.|file:)/.test(spec)) throw err;
      for (const ext of [".ts", "/index.ts"]) {
        try { return next(spec + ext, context); } catch { /* try next */ }
      }
      throw err;
    }
  },
});
const { versionHash } = await import(pathToFileURL(join(srcDir, "customer/studio/versions/versions.ts")).href);
const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseCli(argv) {
  let baseUrl = null;
  let evidenceDir = null;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--evidence-dir" && argv[i + 1]) {
      evidenceDir = argv[++i];
    } else if (arg.startsWith("--evidence-dir=")) {
      evidenceDir = arg.slice("--evidence-dir=".length);
    } else if ((arg === "--base-url" || arg === "--base") && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length);
    } else if (!arg.startsWith("--")) {
      positional.push(arg);
    }
  }
  if (!baseUrl && positional[0]) baseUrl = positional[0];
  if (!evidenceDir && positional[1]) evidenceDir = positional[1];
  return {
    baseUrl: baseUrl ? baseUrl.replace(/\/$/, "") : null,
    evidenceDir: evidenceDir ? resolve(evidenceDir) : null,
  };
}

const cli = parseCli(process.argv.slice(2));
const evidenceDir = cli.evidenceDir;
if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });

let passed = 0;
let failed = 0;
const checks = [];
function check(name, ok, detail = "") {
  const pass = Boolean(ok);
  if (pass) passed++;
  else failed++;
  checks.push({ name, ok: pass, ...(pass || !detail ? {} : { detail: String(detail).slice(0, 300) }) });
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || !detail ? "" : ` ${String(detail).slice(0, 240)}`}`);
  return pass;
}

function freePort() {
  return new Promise((ok, no) => {
    const s = createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      s.close(() => ok(addr.port));
    });
  });
}

async function startOwnServer() {
  if (!existsSync(join(root, ".next/BUILD_ID"))) {
    throw new Error("missing production build (.next/BUILD_ID) — run `npm run build` first");
  }
  const tmp = mkdtempSync(join(tmpdir(), "ts-ver-"));
  const netLog = join(tmp, "net.log");
  writeFileSync(netLog, "");
  const port = await freePort();
  const guardUrl = pathToFileURL(join(root, "scripts/lib/fixture-network-guard.mjs")).href;
  const env = { ...process.env };
  for (const k of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "TICKETMASTER_API_KEY",
    "RESEND_API_KEY",
    "TICKETSTUB_RUNTIME_MODE",
    "APP_URL",
    "APPROVAL_SIGNING_KEYS",
    "ORDER_AUTH_SIGNING_KEYS",
  ]) {
    delete env[k];
  }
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
    if (child.exitCode !== null) throw new Error(`server exited early: ${log.slice(0, 400)}`);
    try {
      if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) })).ok) {
        return {
          base,
          netLog,
          async stop() {
            if (child.exitCode === null && child.signalCode === null) {
              const done = new Promise((r) => child.once("close", r));
              child.kill();
              await done;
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
  child.kill();
  rmSync(tmp, { recursive: true, force: true });
  throw new Error(`server did not answer /api/health within 30s: ${log.slice(0, 300)}`);
}

const PNG_1PX = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const EDITIONS = ["researched", "letterpress", "risograph", "minimal", "classic"];

function buildFixtureStub(id = "gt06a-versions-fixture") {
  // 8 parent-linked versions spanning 2 pages (5 on page 1, 3 on page 2).
  // v0..v7 oldest -> newest; v1 has unavailable art; v0 has rev 0 facts; v7 (selected) has rev 2 facts and distinct note.
  const versions = Array.from({ length: 8 }, (_, idx) => {
    const vid = `v${idx}`;
    const createdAt = new Date(Date.UTC(2026, 9, 1, 10, idx * 5)).toISOString();
    const isUnavailable = idx === 1;
    return {
      id: vid,
      ...(idx > 0 ? { parentId: `v${idx - 1}` } : {}),
      edition: EDITIONS[idx % EDITIONS.length],
      art: isUnavailable
        ? { kind: "procedural", seed: 100 + idx, provenance: "live", unavailable: true }
        : { kind: "procedural", seed: 100 + idx, vibe: idx === 0 ? undefined : `Vibe ${idx}`, provenance: "simulated" },
      createdAt,
      context: {
        material: idx >= 4 ? "card" : "print",
        finish: idx % 2 === 0 ? "matte" : "foil",
        keptFacts: idx >= 4 ? ["Night 2 of 3", "Opener: Velvet Coast"] : ["Night 2 of 3"],
        personal: {
          titleFont: idx % 2,
          titleColor: "",
          foilTitle: idx % 2 === 1,
          hiddenFields: [],
          ...(idx === 7 ? { note: "Encore under the lights" } : idx === 0 ? { note: "Original front note" } : {}),
        },
      },
    };
  });

  return {
    id,
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: Date.parse("2026-10-01T10:40:00.000Z"),
    event: {
      type: "concert",
      title: "The Pale Hours",
      subtitle: "Autumn Run",
      venue: "Harbour Hall",
      city: "Glasgow",
      dateISO: "2024-10-13",
      setlist: [{ title: "Lanterns", starred: true }, { title: "Midnight Pier" }],
      facts: [
        { id: "run", label: "Night 2 of 3", value: "Night 2 of 3", source: "tour poster", confidence: 0.95, provenance: "live", kept: true },
        { id: "opener", label: "Opener: Velvet Coast", value: "Velvet Coast", source: "bill", confidence: 0.92, provenance: "live", kept: true },
        { id: "date", label: "13 Oct 2024", value: "2024-10-13", source: "you", confidence: 1, provenance: "customer", kept: false },
      ],
    },
    versions,
    currentVersionId: "v7",
    personal: {
      titleFont: 1,
      titleColor: "",
      foilTitle: true,
      hiddenFields: [],
      note: "Encore under the lights",
      friends: [],
    },
    material: "card",
    finish: "foil",
    torn: false,
    wallAngle: 0,
    photos: [],
    corrections: [
      {
        id: "corr-1",
        factId: "date",
        kind: "correct",
        original: { value: "2024-10-12", label: "12 Oct 2024", source: "ticket", provenance: "simulated", confidence: 0.62 },
        corrected: { value: "2024-10-13", label: "13 Oct 2024" },
        by: "you",
        at: "2026-10-01T10:12:00.000Z",
      },
      {
        id: "corr-2",
        factId: "venue",
        kind: "confirm",
        original: { value: "Harbour Hall", label: "Venue", source: "page", provenance: "live", confidence: 0.72 },
        corrected: { value: "Harbour Hall", label: "Harbour Hall" },
        by: "you",
        at: "2026-10-01T10:28:00.000Z",
      },
    ],
  };
}

function buildUnrelatedStub() {
  const s = buildFixtureStub("project-b-unrelated");
  s.event.title = "Unrelated Project B";
  s.versions = s.versions.slice(0, 2);
  s.currentVersionId = "v1";
  return s;
}

const clickButton = (page, matcherJs) =>
  page.eval(`(() => {
    const b = [...document.querySelectorAll("button")].find((el) =>
      !el.disabled && !el.closest("[inert]") && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && (${matcherJs})
    );
    if (!b) return false;
    b.scrollIntoView({ block: "center", inline: "center" });
    b.click();
    return true;
  })()`);

async function openVersionsSurface(page, isDesktop) {
  if (isDesktop) {
    const opened = await clickButton(page, `/^Versions/.test((el.textContent || "").trim()) && el.getAttribute("aria-expanded") === "false"`);
    if (opened) await sleep(300);
    return page.waitFor(`!!document.querySelector('[aria-label="Design versions, newest first"]') && !document.querySelector('[aria-label="Design versions, newest first"]').closest("[inert]")`, 5000);
  }
  const opened = await clickButton(page, `/^Versions/.test((el.textContent || "").trim())`);
  if (!opened) return false;
  return page.waitFor(`!!document.querySelector('[role="dialog"] [aria-label="Design versions, newest first"]')`, 5000);
}

const ownServer = cli.baseUrl ? null : await startOwnServer();
const base = cli.baseUrl ?? ownServer.base;
const evidence = { mode: "fixture", viewports: [], networkCounts: {}, checks };

let browser;
try {
  browser = await launchBrowser();

  // ---- Phase 1: Zero-network browse, pagination, compare (front/back + fact revisions), restore & cross-tab conflict ----
  for (const vp of [
    { name: "desktop", width: 1280, height: 900, mobile: false },
    { name: "phone", width: 390, height: 844, mobile: true },
  ]) {
    const tag = (m) => `[${vp.name} @${vp.width}] ${m}`;
    const stub = buildFixtureStub(`gt06a-${vp.name}`);
    const projectB = buildUnrelatedStub();
    const h = Object.fromEntries(stub.versions.map((v) => [v.id, versionHash(v)]));

    const page = await browser.newPage(vp);
    const peer = await browser.newPage({ width: 1280, height: 800, mobile: false });
    try {
      await page.goto(`${base}/wall`, { settle: 400 });
      await page.eval(`(() => {
        localStorage.clear();
        localStorage.setItem("ticketstub.hint.swipe.v1", "1");
        localStorage.setItem("ticketstub.wall.v1", ${JSON.stringify(JSON.stringify([stub, projectB]))});
      })()`);
      await peer.goto(`${base}/wall`, { settle: 400 });

      await page.goto(`${base}/studio/${stub.id}`, { settle: 1200 });
      check(tag("studio renders seeded multi-version stub"), await page.waitFor(`!!document.querySelector("figure[data-edition]")`, 10000));
      // Allow initial /api/auth/me check to settle before arming the zero-network assertion window.
      await sleep(700);

      // Arm BOTH window.fetch recorder AND CDP Network.requestWillBeSent monitor.
      const cdpRequests = [];
      const stopCdpNet = browser.conn.on((m) => {
        if (m.sessionId === page.sid && m.method === "Network.requestWillBeSent") {
          const url = m.params?.request?.url ?? "";
          if (!url.startsWith("data:")) cdpRequests.push({ method: m.params?.request?.method, url });
        }
      });
      await page.eval(`(() => {
        window.__gt06aFetches = [];
        const orig = window.fetch.bind(window);
        window.fetch = (...args) => {
          const u = typeof args[0] === "string" ? args[0] : (args[0]?.url || String(args[0]));
          window.__gt06aFetches.push({ url: u, method: args[1]?.method || "GET" });
          return orig(...args);
        };
      })()`);

      // Test Editor-level banner when Versions is closed on phone/desktop: skip closing on first pass, test before opening Versions!
      // Verify cross-tab banner appears when Versions is closed and "Review in Versions" opens Versions
      await peer.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(stub.id)});
        st.currentVersionId = "v6";
        st.updatedAt = Date.now();
        localStorage.setItem("ticketstub.wall.v1", JSON.stringify(wall));
      })()`);
      const bannerShown = await page.waitFor(`!!document.querySelector('[data-cross-tab-banner="true"]')`, 5000);
      const bannerText = await page.eval(`document.querySelector('[data-cross-tab-banner="true"]')?.textContent?.trim() || ""`);
      check(
        tag("cross-tab selection change while Versions is closed shows accessible editor banner without switching"),
        bannerShown && bannerText.includes(`#${h.v6}`) && bannerText.includes(`#${h.v7}`),
        bannerText,
      );
      check(tag("click Review in Versions on editor banner to open Versions"), await clickButton(page, `(el.textContent || "").trim() === "Review in Versions"`));
      check(
        tag("Review in Versions opens Versions with conflict notice intact"),
        await page.waitFor(`!!document.querySelector('[data-cross-tab-conflict="true"]') && !document.querySelector('[data-cross-tab-conflict="true"]').closest("[inert]")`, 5000),
      );
      check(tag("Keep #v7 dismisses initial banner-opened conflict and preserves v7"), (await clickButton(page, `(el.textContent || "").trim() === "Keep #${h.v7}"`)) && (await page.waitFor(`!document.querySelector('[data-cross-tab-conflict="true"]')`, 5000)));
      await sleep(200);

      // Pagination page 1
      const p1Info = await page.eval(`(() => ({
        summary: document.querySelector('[data-version-page-summary="true"]')?.textContent?.trim() || "",
        rows: [...document.querySelectorAll('[aria-label="Design versions, newest first"] > li[data-version-id]')].map((li) => li.getAttribute("data-version-id")),
        selectedBadge: !!document.querySelector('[data-version-id="v7"] [data-status="selected"]'),
      }))()`);
      check(
        tag("page 1 renders 5 newest versions (1–5 of 8) with Selected badge"),
        /Showing 1–5 of 8 · Page 1 of 2/.test(p1Info.summary) &&
          p1Info.rows.join(",") === "v7,v6,v5,v4,v3" &&
          p1Info.selectedBadge,
        JSON.stringify(p1Info),
      );

      // Pick v7 on page 1 for comparison
      check(tag("pick v7 on page 1 for comparison"), await clickButton(page, `el.getAttribute("aria-label") === "Compare version ${h.v7}"`));
      await sleep(150);

      // Paginate to page 2 ("Older")
      check(tag("paginate to page 2 (Older)"), await clickButton(page, `(el.textContent || "").trim() === "Older"`));
      await sleep(250);
      const p2Info = await page.eval(`(() => ({
        summary: document.querySelector('[data-version-page-summary="true"]')?.textContent?.trim() || "",
        rows: [...document.querySelectorAll('[aria-label="Design versions, newest first"] > li[data-version-id]')].map((li) => li.getAttribute("data-version-id")),
        unavailBadge: document.querySelector('[data-version-id="v1"] [data-status="unavailable"]')?.textContent?.trim() || "",
      }))()`);
      check(
        tag("page 2 renders remaining 3 versions (6–8 of 8) and Art unavailable badge on v1"),
        /Showing 6–8 of 8 · Page 2 of 2/.test(p2Info.summary) &&
          p2Info.rows.join(",") === "v2,v1,v0" &&
          p2Info.unavailBadge === "Art unavailable",
        JSON.stringify(p2Info),
      );

      // Pick v0 on page 2 to compare against v7 from page 1
      check(tag("pick v0 on page 2 to compare with v7 across pages"), await clickButton(page, `el.getAttribute("aria-label") === "Compare version ${h.v0}"`));
      await sleep(250);

      // Verify fact-revision summary and front/back toggle in comparison view
      const cmpFront = await page.eval(`(() => {
        const factBox = document.querySelector('[data-fact-revision-summary="true"]');
        const pair = document.querySelector('[data-compare-face]');
        const frontRadio = document.querySelector('[aria-label="Comparison side"] [role="radio"][data-value="front"]');
        const backRadio = document.querySelector('[aria-label="Comparison side"] [role="radio"][data-value="back"]');
        return {
          factText: factBox?.textContent?.trim() || "",
          face: pair?.getAttribute("data-compare-face") || "",
          frontChecked: frontRadio?.getAttribute("aria-checked"),
          backChecked: backRadio?.getAttribute("aria-checked"),
        };
      })()`);
      check(
        tag("comparison shows fact-revision count/summary (rev 2 → rev 0) and defaults to Front"),
        /rev 2 → rev 0/.test(cmpFront.factText) &&
          /2 fact updates/.test(cmpFront.factText) &&
          cmpFront.face === "front" &&
          cmpFront.frontChecked === "true" &&
          cmpFront.backChecked === "false",
        JSON.stringify(cmpFront),
      );

      // Toggle Back in comparison view
      check(tag("toggle comparison side to Back"), await clickButton(page, `el.closest('[aria-label="Comparison side"]') && el.getAttribute("data-value") === "back"`));
      await sleep(250);
      const cmpBack = await page.eval(`(() => {
        const fig = document.querySelector('figure[data-compare-face]');
        const backRadio = document.querySelector('[aria-label="Comparison side"] [role="radio"][data-value="back"]');
        const stubFig = fig?.querySelector('figure[data-edition]');
        return {
          face: fig?.getAttribute("data-compare-face") || "",
          backChecked: backRadio?.getAttribute("aria-checked"),
          captionText: fig?.querySelector("figcaption")?.textContent || "",
          stubLabel: stubFig?.getAttribute("aria-label") || "",
          frontAriaHidden: stubFig?.querySelector('[aria-hidden="true"]')?.className || "",
        };
      })()`);
      check(
        tag("comparison switches previews to Back with accessible state"),
        cmpBack.face === "back" &&
          cmpBack.backChecked === "true" &&
          /Back preview/.test(cmpBack.captionText) &&
          /, back$/.test(cmpBack.stubLabel),
        JSON.stringify(cmpBack),
      );

      // Toggle back to Front
      check(tag("toggle comparison side back to Front"), await clickButton(page, `el.closest('[aria-label="Comparison side"]') && el.getAttribute("data-value") === "front"`));
      await sleep(150);

      // Restore v0 (on page 2) and verify no overwrite / no generation
      check(tag("restore earlier version v0"), await clickButton(page, `el.getAttribute("aria-label") === "Select version ${h.v0}"`));
      await sleep(250);
      const afterRestore = await page.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(stub.id)});
        return {
          current: st?.currentVersionId,
          count: st?.versions?.length,
          selectedBadge: !!document.querySelector('[data-version-id="v0"] [data-status="selected"]'),
        };
      })()`);
      check(
        tag("restore updates selection to v0 without mutating or duplicating version history"),
        afterRestore.current === "v0" && afterRestore.count === 8 && afterRestore.selectedBadge,
        JSON.stringify(afterRestore),
      );

      // Cross-tab conflict: unrelated project B write must NOT trigger notice
      await peer.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const b = wall.find((x) => x.id === "project-b-unrelated");
        b.currentVersionId = "v0";
        b.updatedAt = Date.now();
        localStorage.setItem("ticketstub.wall.v1", JSON.stringify(wall));
      })()`);
      await sleep(300);
      check(
        tag("unrelated Project B selection change causes zero cross-project conflict notice"),
        await page.eval(`!document.querySelector('[data-cross-tab-conflict="true"]') && !document.querySelector('[data-cross-tab-banner="true"]')`),
      );

      // Real cross-tab conflict #1: Peer tab changes same stub's selection to v5 -> NO silent overwrite!
      await peer.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(stub.id)});
        st.currentVersionId = "v5";
        st.updatedAt = Date.now();
        localStorage.setItem("ticketstub.wall.v1", JSON.stringify(wall));
      })()`);
      const conflictShown = await page.waitFor(`!!document.querySelector('[data-cross-tab-conflict="true"]')`, 5000);
      const conflictInfo = await page.eval(`(() => ({
        text: document.querySelector('[data-cross-tab-conflict="true"]')?.textContent?.trim() || "",
        stillSelectedV0: !!document.querySelector('[data-version-id="v0"][data-current="true"]'),
      }))()`);
      check(
        tag("cross-tab selection change shows explicit notice without silently switching from v0"),
        conflictShown &&
          conflictInfo.stillSelectedV0 &&
          conflictInfo.text.includes(`#${h.v5}`) &&
          conflictInfo.text.includes(`#${h.v0}`) &&
          /Nothing was switched automatically/.test(conflictInfo.text),
        JSON.stringify(conflictInfo),
      );

      // Horizontal overflow + axe-core while badges, pagination, compare, and conflict notice are ALL visible!
      const noOverflow = await page.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
      check(tag("no horizontal overflow with badges, pagination, comparison, and conflict notice visible"), noOverflow);
      await page.eval(axeSource);
      const axeViolations = await page.eval(`axe.run(document, { resultTypes: ["violations"], runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }).then((r) => r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id + ":" + v.nodes.length))`);
      check(tag("axe-core: zero serious or critical violations in Versions view"), axeViolations.length === 0, JSON.stringify(axeViolations));

      // Keep local selection (#v0)
      check(tag("click Keep #v0 to preserve local selection"), await clickButton(page, `(el.textContent || "").trim() === "Keep #${h.v0}"`));
      await sleep(250);
      const afterKeep = await page.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(stub.id)});
        return {
          current: st?.currentVersionId,
          conflictGone: !document.querySelector('[data-cross-tab-conflict="true"]'),
        };
      })()`);
      check(tag("Keep dismisses conflict notice and preserves v0"), afterKeep.current === "v0" && afterKeep.conflictGone, JSON.stringify(afterKeep));

      // Real cross-tab conflict #2: Peer tab creates a new immutable version v-peer and selects it -> explicit Use adopts it!
      const peerVer = {
        id: "v-peer",
        parentId: "v5",
        edition: "minimal",
        art: { kind: "procedural", seed: 777, vibe: "Peer vibe", provenance: "simulated" },
        createdAt: "2026-10-01T11:00:00.000Z",
      };
      const peerHash = versionHash(peerVer);
      await peer.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(stub.id)});
        st.versions = [...st.versions, ${JSON.stringify(peerVer)}];
        st.currentVersionId = "v-peer";
        st.updatedAt = Date.now();
        localStorage.setItem("ticketstub.wall.v1", JSON.stringify(wall));
      })()`);
      check(tag("second cross-tab conflict triggers for newly created peer version"), await page.waitFor(`!!document.querySelector('[data-cross-tab-conflict="true"]')`, 5000));
      check(tag("click Use #<peerHash> to explicitly adopt peer selection"), await clickButton(page, `(el.textContent || "").trim() === "Use #${peerHash}"`));
      await sleep(250);
      const afterAdopt = await page.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(stub.id)});
        return {
          current: st?.currentVersionId,
          count: st?.versions?.length,
          conflictGone: !document.querySelector('[data-cross-tab-conflict="true"]'),
        };
      })()`);
      check(
        tag("Use adopts v-peer and preserves all 9 immutable versions"),
        afterAdopt.current === "v-peer" && afterAdopt.count === 9 && afterAdopt.conflictGone,
        JSON.stringify(afterAdopt),
      );

      // ZERO-NETWORK ASSERTION across the ENTIRE Phase 1 browse/paginate/compare/flip/restore/conflict flow!
      stopCdpNet();
      const fetchLog = await page.eval(`window.__gt06aFetches`);
      evidence.networkCounts[vp.name] = { fetchCalls: fetchLog.length, cdpRequests: cdpRequests.length };
      check(
        tag("ZERO window.fetch calls during version browse, paginate, compare, front/back toggle, restore, and conflict resolution"),
        fetchLog.length === 0,
        JSON.stringify(fetchLog),
      );
      check(
        tag("ZERO CDP network requests during version browse, paginate, compare, front/back toggle, restore, and conflict resolution"),
        cdpRequests.length === 0,
        JSON.stringify(cdpRequests),
      );
      check(
        tag("zero console/runtime exceptions"),
        page.consoleErrors.length === 0,
        JSON.stringify(page.consoleErrors.slice(0, 3)),
      );
      evidence.viewports.push({ name: vp.name, width: vp.width, noOverflow, axeViolations: axeViolations.length });
    } finally {
      await peer.close();
      await page.close();
    }
  }

  // ---- Phase 2: Pending & Failed generation candidate status badges (offline page-local deferred /api/art) ----
  {
    const page = await browser.newPage({ width: 1280, height: 900, mobile: false });
    try {
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          window.__artCalls = [];
          const real = window.fetch.bind(window);
          window.fetch = (url, init) => {
            if (!String(url).includes("/api/art")) return real(url, init);
            return new Promise((resolve) => {
              window.__artCalls.push({
                fail: () => resolve(new Response(JSON.stringify({ error: { code: "provider_unavailable", message: "The art service is unavailable." } }), { status: 500, headers: { "content-type": "application/json" } })),
              });
            });
          };
        })()`,
      });
      const stub = buildFixtureStub("gt06a-gen-badges");
      await page.goto(`${base}/wall`, { settle: 400 });
      await page.eval(`(() => {
        localStorage.clear();
        localStorage.setItem("ticketstub.hint.swipe.v1", "1");
        localStorage.setItem("ticketstub.wall.v1", ${JSON.stringify(JSON.stringify([stub]))});
      })()`);
      await page.goto(`${base}/studio/${stub.id}`, { settle: 1200 });
      await page.waitFor(`!!document.querySelector("figure[data-edition]")`, 10000);

      check("[gen badges] open Remix sheet and start generation", (await clickButton(page, `(el.textContent || "").trim() === "Remix"`)) && (await sleep(400), await clickButton(page, `(el.textContent || "").trim() === "Remix the art"`)));
      check("[gen badges] deferred /api/art request captured", await page.waitFor(`window.__artCalls.length === 1`, 5000));
      await page.key("Escape");
      await sleep(300);
      check("[gen badges] open Versions panel while pending", await openVersionsSurface(page, true));
      const pendingBadge = await page.eval(`(() => ({
        row: document.querySelector('[data-candidate-status="pending"]')?.textContent?.trim() || "",
        badge: document.querySelector('[data-candidate-status="pending"] [data-status="pending"]')?.textContent?.trim() || "",
      }))()`);
      check(
        "[gen badges] Pending candidate status badge renders cleanly with parent hash and no fake %/ETA",
        pendingBadge.badge === "Pending" &&
          pendingBadge.row.includes(`#${versionHash(stub.versions[7])}`) &&
          !/%|ETA/i.test(pendingBadge.row),
        JSON.stringify(pendingBadge),
      );

      // Fail the deferred generation -> Failed candidate badge renders without changing saved versions
      await page.eval(`window.__artCalls[0].fail(); true`);
      check(
        "[gen badges] Failed candidate status badge renders after failure",
        await page.waitFor(`document.querySelector('[data-candidate-status="failed"] [data-status="failed"]')?.textContent?.trim() === "Failed"`, 5000),
      );
      const countAfterFail = await page.eval(`JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]")[0]?.versions?.length`);
      check("[gen badges] failed generation leaves saved versions unchanged", countAfterFail === 8, String(countAfterFail));
    } finally {
      await page.close();
    }
  }

  // ---- Phase 3: Approved, Stale superseded approval, and blocked placeholder approval (signed-in local sandbox) ----
  {
    const page = await browser.newPage({ width: 1280, height: 900, mobile: false });
    try {
      const stub = buildFixtureStub("gt06a-approval-badges");
      // Make v7 carry a real 1px inline PNG so approval binds bytes; v1 remains artUnavailable = true.
      stub.versions[7].art = { kind: "image", src: PNG_1PX, seed: 107, provenance: "simulated" };
      stub.versions[6].art = { kind: "image", src: PNG_1PX, seed: 106, provenance: "simulated" };

      await page.goto(`${base}/wall`, { settle: 400 });
      const signedIn = await page.eval(`(async () => {
        const email = "versions-gt06a-" + Date.now() + "@example.com";
        const link = await (await fetch("/api/auth/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, returnTo: "/wall", reason: "save" }) })).json();
        if (!link.devLink) return false;
        const token = new URL(link.devLink).searchParams.get("token");
        const res = await fetch("/api/auth/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
        return res.status === 200;
      })()`);
      check("[approval badges] signed in via local sandbox link", signedIn);

      await page.eval(`(async () => {
        localStorage.setItem("ticketstub.hint.swipe.v1", "1");
        localStorage.setItem("ticketstub.wall.v1", ${JSON.stringify(JSON.stringify([stub]))});
        const syncRes = await fetch("/api/wall/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stubs: [${JSON.stringify(stub)}], deleted: [] }) });
        const synced = await syncRes.json();
        localStorage.setItem("ticketstub.wall.v1", JSON.stringify(synced.stubs));
        const apRes = await fetch("/api/approvals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stubId: ${JSON.stringify(stub.id)}, purpose: "print.compose", expectedVersionId: "v7" }) });
        return apRes.status;
      })()`);

      await page.goto(`${base}/studio/${stub.id}`, { settle: 1200 });
      check("[approval badges] open Versions panel signed in", await openVersionsSurface(page, true));
      check(
        "[approval badges] Approved badge renders on approved selected version v7",
        await page.waitFor(`document.querySelector('[data-version-id="v7"] [data-status="approved"]')?.textContent?.trim() === "Approved"`, 6000),
      );

      // Track fetches during restore -> v7 approval becomes Stale IMMEDIATELY without calling /api/art or /api/approvals
      await page.eval(`(() => {
        window.__signedFetches = [];
        const orig = window.fetch.bind(window);
        window.fetch = (...args) => {
          const u = typeof args[0] === "string" ? args[0] : (args[0]?.url || String(args[0]));
          window.__signedFetches.push(u);
          return orig(...args);
        };
      })()`);
      check("[approval badges] select v6 to supersede v7 approval", await clickButton(page, `!!el.closest('[data-version-id="v6"]') && (el.textContent || "").trim() === "Select"`));
      await sleep(300);
      const staleInfo = await page.eval(`(() => ({
        v7StaleBadge: document.querySelector('[data-version-id="v7"] [data-status="stale"]')?.textContent?.trim() || "",
        v7ApprovedGone: !document.querySelector('[data-version-id="v7"] [data-status="approved"]'),
        approvalText: document.querySelector('[aria-label="Selected version"]')?.textContent || "",
        artOrApprovalFetches: window.__signedFetches.filter((u) => u.includes("/api/art") || u.includes("/api/approvals")),
      }))()`);
      check(
        "[approval badges] Stale approval badge immediately replaces Approved on v7 with zero /api/art or /api/approvals calls",
        staleInfo.v7StaleBadge === "Stale approval" &&
          staleInfo.v7ApprovedGone &&
          /Out of date/.test(staleInfo.approvalText) &&
          staleInfo.artOrApprovalFetches.length === 0,
        JSON.stringify(staleInfo),
      );

      // Navigate to page 2 and select unavailable version v1 -> Approve for print must be disabled (no placeholder approval)
      check("[approval badges] paginate to page 2 and select unavailable v1", (await clickButton(page, `(el.textContent || "").trim() === "Older"`)) && (await sleep(200), await clickButton(page, `!!el.closest('[data-version-id="v1"]') && (el.textContent || "").trim() === "Select"`)));
      await sleep(250);
      const unavailBlock = await page.eval(`(() => {
        const approveBtn = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "Approve for print");
        const boxText = document.querySelector('[aria-label="Selected version"]')?.textContent || "";
        return {
          disabled: approveBtn ? approveBtn.disabled : null,
          warning: /Unavailable artwork/.test(boxText),
          hasDataApproved: !!document.querySelector('[data-approved="true"]'),
          hasApprovedBadge: !!document.querySelector('[data-version-id="v1"] [data-status="approved"]'),
        };
      })()`);
      check(
        "[approval badges] unavailable placeholder artwork disables Approve for print with explicit warning and no approved marker",
        unavailBlock.disabled === true && unavailBlock.warning && !unavailBlock.hasDataApproved && !unavailBlock.hasApprovedBadge,
        JSON.stringify(unavailBlock),
      );
    } finally {
      await page.close();
    }
  }

  if (ownServer) {
    const blocked = readFileSync(ownServer.netLog, "utf8").split("\n").filter(Boolean);
    check("fixture network guard: zero outbound host attempts", blocked.length === 0, blocked.join("; "));
  }
} catch (err) {
  check("versions verification ran to completion", false, err instanceof Error ? err.stack : String(err));
} finally {
  if (browser) await browser.close();
  if (ownServer) await ownServer.stop();
}

if (evidenceDir) {
  writeFileSync(
    join(evidenceDir, "versions-evidence.json"),
    JSON.stringify({ passed, failed, ...evidence }, null, 2) + "\n",
  );
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
