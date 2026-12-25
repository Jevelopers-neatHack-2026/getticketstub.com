// GT-07 unified handoff verifier (issue #16), offline in headless Chrome over CDP.
// Supports both standalone execution and invocation from verify:product:
//   node scripts/check-handoff.mjs --evidence-dir <dir>
//   node scripts/check-handoff.mjs <base-url> [evidence-dir]
// Proves on phone (390x844) and desktop (1280x900):
//  1. Checkout displays the selected immutable version #hash + accessible full version ID.
//  2. Checkout displays signed-in print approval status (unapproved -> approved -> stale on option drift & server edit)
//     while preserving the #12 requiredBlockers hard-gate.
//  3. Checkout distinguishes digital delivery vs physical fulfillment clearly and updates dynamically.
//  4. Checkout surfaces the authoritative quoteId (q.quoteId) matching the selected capability variant.
//  5. Studio PNG export computes and verifies the SHA-256 digest before delivery, matching the actual saved PNG bytes
//     bit-for-bit, and blocks delivery cleanly when digest verification fails.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromePath, launchBrowser } from "./lib/cdp.mjs";
import { DownloadReceipts } from "./lib/download-receipts.mjs";
import { quoteIdFor } from "../src/customer/pages/capabilities.ts";
import { MESSAGES } from "../src/customer/feedback-messages/messages.ts";

function expectedVersionHash(v) {
  const src = v.art.src ?? "";
  const art = src.startsWith("data:") ? `data:${src.length}:${src.slice(-24)}` : src;
  const text = [v.id, v.parentId ?? "", v.edition, v.art.kind, art, v.art.seed, v.art.vibe ?? ""].join("|");
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
let baseArg = null;
let evidenceArg = null;

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--evidence-dir") evidenceArg = argv[++i];
  else if (a.startsWith("--evidence-dir=")) evidenceArg = a.slice("--evidence-dir=".length);
  else if (a === "--base-url") baseArg = argv[++i];
  else if (a.startsWith("--base-url=")) baseArg = a.slice("--base-url=".length);
  else if (a.startsWith("--")) throw new Error(`Unknown argument: ${a}`);
  else if (!baseArg && /^https?:\/\//i.test(a)) baseArg = a;
  else if (!evidenceArg) evidenceArg = a;
  else throw new Error(`Unexpected argument: ${a}`);
}

const evidenceDir = resolve(evidenceArg ?? "out/gt-evidence");
const outDir = join(evidenceDir, "handoff");
mkdirSync(outDir, { recursive: true });

const VIEWPORTS = [
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "1280", width: 1280, height: 900, mobile: false },
];

const DEMO_KEY = "pale";
const DEMO_ID = `demo-${DEMO_KEY}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

let passed = 0;
let failed = 0;
const checks = [];
function check(name, ok, detail = "") {
  const pass = Boolean(ok);
  if (pass) passed++;
  else failed++;
  checks.push({ name, ok: pass, ...(pass ? {} : { detail: String(detail) }) });
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : ` ${detail}`}`);
  return pass;
}

async function freePort() {
  return new Promise((ok, no) => {
    const s = createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

async function startFixtureServer() {
  if (!existsSync(join(ROOT, ".next/BUILD_ID"))) {
    throw new Error("A production build (.next/BUILD_ID) is required before running check-handoff.mjs.");
  }
  const scratch = mkdtempSync(join(tmpdir(), "ticketstub-handoff-"));
  const netLog = join(scratch, "blocked-network.log");
  writeFileSync(netLog, "");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {};
  for (const k of ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "SystemRoot", "WINDIR"]) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  Object.assign(env, {
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    TICKETSTUB_RUNTIME_MODE: "demo",
    TICKETSTUB_DB: join(scratch, "handoff.sqlite"),
    TICKETSTUB_FILES: join(scratch, "files"),
    TICKETSTUB_SANDBOX_MAIL: "1",
    APP_URL: base,
    CONTEXT_SECRET: randomBytes(32).toString("hex"),
    TICKETSTUB_ANALYTICS_ENV: "off",
    TICKETSTUB_OPS_ENVIRONMENT: "test",
    NODE_OPTIONS: `--import ${pathToFileURL(join(ROOT, "scripts/lib/fixture-network-guard.mjs")).href}`,
    VERIFY_NET_LOG: netLog,
  });
  const child = spawn(
    process.execPath,
    [join(ROOT, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let serverLog = "";
  child.stdout.on("data", (d) => { serverLog += d; });
  child.stderr.on("data", (d) => { serverLog += d; });
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`Fixture server exited ${child.exitCode}:\n${serverLog}`);
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return { base, child, scratch, netLog, log: () => serverLog };
    } catch {
      /* waiting for startup */
    }
    await sleep(400);
  }
  child.kill("SIGKILL");
  throw new Error(`Fixture server did not answer /api/health within 24s:\n${serverLog}`);
}

async function stopFixtureServer(srv) {
  if (!srv) return;
  if (srv.child.exitCode === null && srv.child.signalCode === null) {
    const exited = new Promise((r) => srv.child.once("exit", r));
    srv.child.kill("SIGTERM");
    await Promise.race([exited, sleep(8000).then(() => srv.child.kill("SIGKILL"))]);
  }
  srv.child.stdout.destroy();
  srv.child.stderr.destroy();
  rmSync(srv.scratch, { recursive: true, force: true });
}

let server = null;
let browser = null;
let downloadScratch = null;
const detectedChrome = chromePath();
const evidence = {
  suite: "handoff",
  mode: "fixture",
  chrome: detectedChrome ? basename(detectedChrome) : null,
  viewports: [],
  blockedBrowserRequests: 0,
  blockedServerRequests: 0,
  checks,
};

try {
  const base = baseArg ? baseArg.replace(/\/$/, "") : (server = await startFixtureServer()).base;
  downloadScratch = mkdtempSync(join(tmpdir(), "ticketstub-handoff-dl-"));
  browser = await launchBrowser();
  evidence.browser = await browser.conn.send("Browser.getVersion");

  for (const vp of VIEWPORTS) {
    const vpRec = { viewport: vp.name, width: vp.width, height: vp.height, mobile: vp.mobile };
    evidence.viewports.push(vpRec);
    const label = (msg) => `${vp.name}px: ${msg}`;
    const page = await browser.newPage({ width: vp.width, height: vp.height, mobile: vp.mobile, reducedMotion: true });
    const offFetch = browser.conn.on((m) => {
      if (m.sessionId !== page.sid || m.method !== "Fetch.requestPaused") return;
      const { requestId, request } = m.params;
      const url = new URL(request.url);
      const allowed = url.origin === base || ["data:", "blob:", "about:"].includes(url.protocol);
      if (!allowed) evidence.blockedBrowserRequests++;
      page
        .send(allowed ? "Fetch.continueRequest" : "Fetch.failRequest", allowed ? { requestId } : { requestId, errorReason: "BlockedByClient" })
        .catch(() => {});
    });
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });

    const runId = randomBytes(4).toString("hex");
    const email = `handoff-${vp.name}-${runId}@example.com`;
    const receipts = new DownloadReceipts(browser, join(downloadScratch, `vp-${vp.name}`), { timeoutMs: 30_000 });
    await receipts.start();
    let dlPage = null;

    try {
      // 1. Start each viewport clean (signed out + empty localStorage), then seed demo stub via /new?demo=pale
      await page.goto(`${base}/make`, { settle: 200 });
      await page.eval(`(async () => { await fetch("/api/auth/signout", { method: "POST" }); localStorage.clear(); return true; })()`);
      await page.goto(`${base}/new?demo=${DEMO_KEY}`, { settle: 300 });
      const seeded = await page.waitFor(`location.pathname === "/studio/${DEMO_ID}"`, 30_000);
      check(label("seeded demo stub in studio"), seeded, await page.eval("location.pathname"));
      if (!seeded) continue;

      const seededStub = await page.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        return wall.find((x) => x.id === ${JSON.stringify(DEMO_ID)}) ?? null;
      })()`);
      const currentV = seededStub.versions.find((v) => v.id === seededStub.currentVersionId) ?? seededStub.versions[0];
      const expectedHash = expectedVersionHash(currentV);
      vpRec.versionHash = expectedHash;
      vpRec.versionId = currentV.id;

      // 2. Signed-out checkout: version #hash, delivery badge, unapproved status, authoritative quoteId
      await page.eval(`fetch("/api/auth/signout", { method: "POST" }).then((r) => r.status)`);
      await page.goto(`${base}/checkout/${DEMO_ID}`, { settle: 700 });
      await page.waitFor(`!!document.querySelector('[data-handoff-version-hash]') && !document.querySelector('[data-approval-loading="true"]')`, 10_000);

      const readHandoff = () => page.eval(`(() => {
        const ver = document.querySelector('[data-handoff-version-hash]');
        const del = document.querySelector('[data-delivery-mode]');
        const appr = document.querySelector('[data-handoff-approval]');
        const qid = document.querySelector('[data-handoff-quote-id]');
        const pay = [...document.querySelectorAll('button')].find((b) => /^Pay\\s/.test(b.textContent.trim()));
        const cart = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add to cart');
        return {
          versionHash: ver?.getAttribute('data-handoff-version-hash') ?? null,
          versionId: ver?.getAttribute('data-handoff-version-id') ?? null,
          versionText: ver?.textContent?.trim() ?? null,
          versionAria: ver?.getAttribute('aria-label') ?? null,
          deliveryMode: del?.getAttribute('data-delivery-mode') ?? null,
          deliveryText: del?.textContent?.trim() ?? null,
          approvalStatus: appr?.getAttribute('data-handoff-approval') ?? null,
          approvalId: appr?.getAttribute('data-approval-id') ?? null,
          approvalLoading: appr?.getAttribute('data-approval-loading') ?? null,
          approvalText: appr?.textContent?.trim() ?? null,
          quoteId: qid?.getAttribute('data-handoff-quote-id') ?? null,
          quoteText: qid?.textContent?.trim() ?? null,
          payDisabled: pay?.disabled ?? null,
          cartDisabled: cart?.disabled ?? null,
        };
      })()`);

      const initial = await readHandoff();
      const expectedInitialQuote = quoteIdFor(seededStub.material, seededStub.finish, "stamp", 1);
      check(
        label("checkout displays selected immutable version #hash and accessible full identifier"),
        initial.versionHash === expectedHash
          && initial.versionId === currentV.id
          && initial.versionText === `#${expectedHash}`
          && (initial.versionAria ?? "").includes(`#${expectedHash}`)
          && (initial.versionAria ?? "").includes(currentV.id),
        JSON.stringify(initial),
      );
      check(
        label("checkout starts in physical fulfillment mode with explicit badge"),
        initial.deliveryMode === "physical" && initial.deliveryText === "Physical fulfillment",
        JSON.stringify(initial),
      );
      check(
        label("checkout displays signed-out print approval status as unapproved"),
        initial.approvalStatus === "unapproved" && initial.approvalText === "Unapproved",
        JSON.stringify(initial),
      );
      check(
        label("checkout surfaces authoritative quoteId matching selected variant"),
        initial.quoteId === expectedInitialQuote && initial.quoteText === expectedInitialQuote,
        JSON.stringify({ got: initial.quoteId, want: expectedInitialQuote }),
      );

      // Switch to Digital and verify delivery mode + quoteId update cleanly
      await page.eval(`document.querySelector('[aria-label="Material"] [data-value="digital"]').click(); true`);
      await page.waitFor(`document.querySelector('[data-delivery-mode]')?.getAttribute('data-delivery-mode') === 'digital'`, 5000);
      const digitalState = await readHandoff();
      const expectedDigitalQuote = quoteIdFor("digital", seededStub.finish, "file", 1);
      check(
        label("switching to Digital updates delivery badge and quoteId cleanly"),
        digitalState.deliveryMode === "digital"
          && digitalState.deliveryText === "Digital delivery"
          && digitalState.quoteId === expectedDigitalQuote,
        JSON.stringify({ got: digitalState, wantQuote: expectedDigitalQuote }),
      );

      // Switch back to Print and switch size to Classic stub
      await page.eval(`document.querySelector('[aria-label="Material"] [data-value="print"]').click(); true`);
      await page.waitFor(`document.querySelector('[data-delivery-mode]')?.getAttribute('data-delivery-mode') === 'physical'`, 5000);
      await page.eval(`document.querySelector('[aria-label="Size"] [data-value="classic"]').click(); true`);
      const expectedClassicQuote = quoteIdFor("print", seededStub.finish, "classic", 1);
      await page.waitFor(`document.querySelector('[data-handoff-quote-id]')?.getAttribute('data-handoff-quote-id') === ${JSON.stringify(expectedClassicQuote)}`, 5000);
      const classicState = await readHandoff();
      check(
        label("switching back to Print and Classic size updates physical badge and quoteId"),
        classicState.deliveryMode === "physical" && classicState.quoteId === expectedClassicQuote,
        JSON.stringify(classicState),
      );

      // 3. Sign in, sync stub, verify unapproved -> approved -> option-drift stale -> server-edit stale
      const authStatus = await page.eval(`(async () => {
        const l = await fetch("/api/auth/link", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: ${JSON.stringify(email)}, returnTo: "/wall", reason: "save" }),
        }).then((r) => r.json());
        if (!l.devLink) return { ok: false, step: "link" };
        const token = new URL(l.devLink).searchParams.get("token");
        const c = await fetch("/api/auth/confirm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(DEMO_ID)});
        const syncRes = await fetch("/api/wall/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ stubs: [st], deleted: [] }),
        });
        return { ok: c.status === 200 && syncRes.status === 200, confirm: c.status, sync: syncRes.status };
      })()`);
      check(label("signed in via sandbox link and synced stub to server"), authStatus.ok, JSON.stringify(authStatus));

      // Before approval -> unapproved
      await page.goto(`${base}/checkout/${DEMO_ID}`, { settle: 700 });
      await page.waitFor(`document.querySelector('[data-handoff-approval]') && !document.querySelector('[data-approval-loading="true"]')`, 10_000);
      const beforeApprove = await readHandoff();
      check(
        label("signed-in checkout without approval shows unapproved"),
        beforeApprove.approvalStatus === "unapproved",
        JSON.stringify(beforeApprove),
      );

      // Issue print.compose approval bound to current version & checkout default size ("stamp")
      const issued = await page.eval(`(async () => {
        const r = await fetch("/api/approvals", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            stubId: ${JSON.stringify(DEMO_ID)},
            purpose: "print.compose",
            expectedVersionId: ${JSON.stringify(currentV.id)},
            size: "stamp",
          }),
        });
        return { status: r.status, body: await r.json() };
      })()`);
      check(label("issued signed print.compose approval on server"), issued.status === 200 && !!issued.body?.approval?.id, JSON.stringify(issued));

      await page.goto(`${base}/checkout/${DEMO_ID}`, { settle: 700 });
      const sawApproved = await page.waitFor(`document.querySelector('[data-handoff-approval]')?.getAttribute('data-handoff-approval') === 'approved'`, 10_000);
      const approvedState = await readHandoff();
      check(
        label("signed-in checkout shows approved print status bound to exact version and options"),
        sawApproved && approvedState.approvalStatus === "approved" && approvedState.approvalId === issued.body?.approval?.id,
        JSON.stringify(approvedState),
      );
      await page.screenshot(join(outDir, `handoff-${vp.name}-approved.png`));

      // Changing checkout option (Framed) moves approval status immediately to stale
      await page.eval(`document.querySelector('[aria-label="Material"] [data-value="framed"]').click(); true`);
      const driftStale = await page.waitFor(`document.querySelector('[data-handoff-approval]')?.getAttribute('data-handoff-approval') === 'stale'`, 5000);
      check(label("changing checkout print tier transitions approval status to stale"), driftStale, JSON.stringify(await readHandoff()));

      // Server-side fact edit stales approval even on original print options
      const editedVenue = `Edited Venue Hall ${vp.name} ${runId}`;
      const syncedEdit = await page.eval(`(async () => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(DEMO_ID)});
        st.event.venue = ${JSON.stringify(editedVenue)};
        st.updatedAt = Date.now() + 5000;
        localStorage.setItem("ticketstub.wall.v1", JSON.stringify(wall));
        const r = await fetch("/api/wall/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ stubs: [st], deleted: [] }),
        });
        return r.status;
      })()`);
      await page.goto(`${base}/checkout/${DEMO_ID}`, { settle: 700 });
      const serverStale = await page.waitFor(`document.querySelector('[data-handoff-approval]')?.getAttribute('data-handoff-approval') === 'stale' && !document.querySelector('[data-approval-loading="true"]')`, 10_000);
      check(
        label("editing printed facts on server shows stale print approval status on checkout"),
        syncedEdit === 200 && serverStale,
        JSON.stringify(await readHandoff()),
      );
      await page.screenshot(join(outDir, `handoff-${vp.name}-stale.png`));

      // 4. Verify #12 requiredBlockers hard-gate stays intact alongside GT-07 checkout transparency
      await page.eval(`(() => {
        const wall = JSON.parse(localStorage.getItem("ticketstub.wall.v1") || "[]");
        const st = wall.find((x) => x.id === ${JSON.stringify(DEMO_ID)});
        st.event.venue = "";
        st.event.facts = [...(st.event.facts || []).filter((f) => f.id !== "venue"), { id: "venue", label: "Venue", value: "pending", source: "fixture", confidence: 0.4, provenance: "pending" }];
        localStorage.setItem("ticketstub.wall.v1", JSON.stringify(wall));
        return true;
      })()`);
      await page.goto(`${base}/checkout/${DEMO_ID}`, { settle: 700 });
      await page.waitFor(`!!document.querySelector('[data-handoff-version-hash]') && !document.querySelector('[data-approval-loading="true"]')`, 10_000);
      const blockedState = await readHandoff();
      const blockerText = await page.eval(`document.body.innerText.includes("Confirm the venue in Facts")`);
      check(
        label("requiredBlockers hard-gate disables Pay & Add to cart while keeping handoff metadata visible"),
        blockedState.payDisabled === true
          && blockedState.cartDisabled === true
          && blockerText
          && blockedState.versionHash === expectedHash
          && !!blockedState.quoteId,
        JSON.stringify({ blockedState, blockerText }),
      );

      // 5. Export PNG SHA-256 digest verification end-to-end in real Chrome
      dlPage = await browser.newPage({ width: vp.width, height: vp.height, dpr: 2, mobile: vp.mobile, reducedMotion: true });
      await receipts.install(dlPage);
      const offDlNet = browser.conn.on((m) => {
        if (m.sessionId !== dlPage.sid || m.method !== "Network.requestWillBeSent") return;
        const url = new URL(m.params.request.url);
        const allowed = url.origin === base || ["data:", "blob:", "about:"].includes(url.protocol);
        if (!allowed) evidence.blockedBrowserRequests++;
      });

      try {
        // Sign out and restore clean demo-pale stub in localStorage before studio download
        await dlPage.goto(`${base}/make`, { settle: 200 });
        await dlPage.eval(`(async () => { await fetch("/api/auth/signout", { method: "POST" }); localStorage.clear(); return true; })()`);
        await dlPage.goto(`${base}/new?demo=${DEMO_KEY}`, { settle: 300 });
        await dlPage.waitFor(`location.pathname === "/studio/${DEMO_ID}"`, 30_000);
        await dlPage.goto(`${base}/studio/${DEMO_ID}`, { settle: 1200 });
        await dlPage.waitFor(`!!document.querySelector('[data-download="front"]')`, 10_000);

        const frontAction = await receipts.arm(dlPage, "front", `${vp.name}px front export`);
        await dlPage.eval(`(() => {
          const btn = [...document.querySelectorAll('[data-download="front"]')].find((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
          });
          if (!btn) throw new Error("missing visible front download button");
          btn.scrollIntoView({ block: "center" });
          btn.click();
          return true;
        })()`);
        const frontFile = await receipts.download(frontAction);
        const frontVerifiedUi = await dlPage.waitFor(`!!document.querySelector('[data-download-root][data-export-verified="true"]')`, 10_000);
        const frontDom = await dlPage.eval(`(() => {
          const root = document.querySelector('[data-download-root][data-export-verified="true"]');
          const status = root?.querySelector('[data-export-digest-status="verified"]');
          return {
            sha256: root?.getAttribute('data-export-sha256') ?? null,
            side: root?.getAttribute('data-export-side') ?? null,
            statusSha: status?.getAttribute('data-export-sha256') ?? null,
            statusText: status?.textContent?.trim() ?? null,
          };
        })()`);
        const actualFrontSha = sha256(frontFile.buf);
        const frontIsPng = frontFile.buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
        vpRec.frontExportSha256 = actualFrontSha;
        vpRec.frontExportBytes = frontFile.buf.length;
        check(
          label("front PNG export verifies SHA-256 matching downloaded file bytes bit-for-bit"),
          frontVerifiedUi
            && frontIsPng
            && /^[a-f0-9]{64}$/.test(frontDom.sha256 ?? "")
            && frontDom.sha256 === actualFrontSha
            && frontDom.statusSha === actualFrontSha
            && frontDom.side === "front"
            && (frontDom.statusText ?? "").includes(actualFrontSha.slice(0, 12))
            && (frontDom.statusText ?? "").includes(actualFrontSha.slice(-8)),
          JSON.stringify({ frontDom, actualFrontSha, frontIsPng }),
        );

        // On desktop, verify back-side export produces a distinct verified SHA-256 matching its saved file
        if (vp.name === "1280") {
          await dlPage.goto(`${base}/studio/${DEMO_ID}`, { settle: 1200 });
          await dlPage.waitFor(`!!document.querySelector('[data-download="back"]')`, 10_000);
          const backAction = await receipts.arm(dlPage, "back", "1280px back export");
          await dlPage.eval(`(() => {
            const btn = [...document.querySelectorAll('[data-download="back"]')].find((e) => {
              const r = e.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
            });
            if (!btn) throw new Error("missing visible back download button");
            btn.scrollIntoView({ block: "center" });
            btn.click();
            return true;
          })()`);
          const backFile = await receipts.download(backAction);
          const backVerifiedUi = await dlPage.waitFor(`!!document.querySelector('[data-download-root][data-export-verified="true"][data-export-side="back"]')`, 10_000);
          const backDomSha = await dlPage.eval(`document.querySelector('[data-download-root][data-export-side="back"]')?.getAttribute('data-export-sha256') ?? null`);
          const actualBackSha = sha256(backFile.buf);
          vpRec.backExportSha256 = actualBackSha;
          check(
            label("back PNG export verifies distinct SHA-256 matching downloaded back PNG bytes"),
            backVerifiedUi && backDomSha === actualBackSha && actualBackSha !== actualFrontSha,
            JSON.stringify({ backDomSha, actualBackSha, actualFrontSha }),
          );
        }

        // On phone, verify digest verification failure blocks download cleanly with no file delivered
        if (vp.name === "390") {
          await dlPage.goto(`${base}/studio/${DEMO_ID}`, { settle: 1200 });
          await dlPage.waitFor(`!!document.querySelector('[data-download="front"]')`, 10_000);
          await dlPage.eval(`(() => {
            Object.defineProperty(crypto.subtle, "digest", {
              configurable: true,
              value: async () => { throw new Error("synthetic_digest_fault"); },
            });
            return true;
          })()`);
          const faultAction = await receipts.arm(dlPage, "front", "390px digest verification failure");
          await dlPage.eval(`(() => {
            const btn = [...document.querySelectorAll('[data-download="front"]')].find((e) => {
              const r = e.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
            });
            btn.scrollIntoView({ block: "center" });
            btn.click();
            return true;
          })()`);
          const sawDigestFail = await dlPage.waitFor(`!!document.querySelector('[data-export-digest-status="failed"]')`, 15_000);
          const sawFailureMsg = await receipts.waitForFailure(dlPage, faultAction, MESSAGES.bad_image.message, 15_000);
          const noDl = sawFailureMsg && await receipts.noDownload(dlPage, faultAction, "failed", { failureMessage: MESSAGES.bad_image.message });
          const rootText = await dlPage.eval(`document.querySelector('[data-download-root][data-export-verified="failed"]')?.textContent ?? ""`);
          check(
            label("failed SHA-256 verification blocks file delivery and surfaces retryable error without Saved text"),
            sawDigestFail && noDl && !/\bSaved\b/i.test(rootText),
            JSON.stringify({ sawDigestFail, sawFailureMsg, noDl, rootText: rootText.slice(0, 120) }),
          );
        }

        check(label("download receipts had zero native-download violations"), receipts.audit().length === 0, JSON.stringify(receipts.audit()));
        check(label("zero browser runtime exceptions"), page.consoleErrors.length === 0 && dlPage.consoleErrors.length === 0, JSON.stringify([...page.consoleErrors, ...dlPage.consoleErrors]));
      } finally {
        offDlNet();
      }
    } finally {
      receipts.stop();
      offFetch();
      if (dlPage) await dlPage.close();
      await page.close();
    }
  }

  check("browser made zero external network requests", evidence.blockedBrowserRequests === 0, String(evidence.blockedBrowserRequests));
} catch (err) {
  check("handoff suite ran to completion", false, err instanceof Error ? err.stack : String(err));
} finally {
  if (browser) await browser.close();
  if (server) {
    const lines = readFileSync(server.netLog, "utf8").trim().split(/\r?\n/).filter(Boolean);
    evidence.blockedServerRequests = lines.length;
    check("server made zero external network requests", lines.length === 0, lines.join("; "));
    await stopFixtureServer(server);
  }
  if (downloadScratch) rmSync(downloadScratch, { recursive: true, force: true });
}

evidence.passed = passed;
evidence.failed = failed;
writeFileSync(join(outDir, "handoff-evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
console.log(`\nhandoff: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
