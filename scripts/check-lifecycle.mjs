// GT-02 (#10): Offline lifecycle persistence & server-restart verifier against a real built Next.js server.
//   node scripts/check-lifecycle.mjs --evidence-dir <dir>
// Boots Next.js server #1 backed by a persistent SQLite database and files directory inside an ephemeral
// directory (derived from TMPDIR or --evidence-dir; never hardcoded /tmp), runs the full customer project
// lifecycle + deliberate CAS/incarnation conflict checks, gracefully stops server #1, verifies SQLite
// integrity on disk, starts a brand-new Next.js server #2 pointing at the EXACT SAME SQLite DB and files
// directory, resumes the existing session without re-login, asserts 100% parity across restart, executes
// post-restart conflict rejections and clean follow-up mutations, and writes sanitized `result.json`.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { summarizeNetworkProbe } from "./lib/check-result.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD_PATH = join(ROOT, "scripts", "lib", "fixture-network-guard.mjs");
const GUARD_URL = pathToFileURL(GUARD_PATH).href;

const STRIP_ENV_KEYS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "TICKETMASTER_API_KEY",
  "RESEND_API_KEY",
  "TICKETSTUB_RUNTIME_MODE",
  "APP_URL",
  "DODO_PAYMENTS_API_KEY",
  "DODO_PAYMENTS_WEBHOOK_KEY",
  "DODO_PAYMENTS_PRODUCT_ID",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "APPROVAL_SIGNING_KEYS",
  "ORDER_AUTH_SIGNING_KEYS",
  "ORDER_AUTH_CONSUMER_KEY",
  "CONTEXT_SECRET",
];

// Minimal valid 1x1 PNG bytes (used for externalized art and stub-image rendering).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const uniquePngDataUrl = () => {
  const bytes = Buffer.concat([PNG_1X1, randomBytes(8)]);
  return {
    dataUrl: `data:image/png;base64,${bytes.toString("base64")}`,
    bytes,
    sha: sha256(bytes),
  };
};
const validPngDataUrl = () => ({
  dataUrl: `data:image/png;base64,${PNG_1X1.toString("base64")}`,
  bytes: PNG_1X1,
  sha: sha256(PNG_1X1),
});

function parseArgs(argv) {
  let evidenceDir = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--evidence-dir") {
      const next = argv[++i];
      if (!next || next.startsWith("--")) {
        console.error("check-lifecycle: --evidence-dir requires a path");
        process.exit(2);
      }
      evidenceDir = resolve(next);
    } else if (arg.startsWith("--evidence-dir=")) {
      const val = arg.slice("--evidence-dir=".length);
      if (!val) {
        console.error("check-lifecycle: --evidence-dir requires a path");
        process.exit(2);
      }
      evidenceDir = resolve(val);
    } else if (arg.startsWith("--")) {
      console.error(`check-lifecycle: unexpected argument "${arg}"`);
      process.exit(2);
    } else if (!evidenceDir) {
      evidenceDir = resolve(arg);
    } else {
      console.error(`check-lifecycle: unexpected positional argument "${arg}"`);
      process.exit(2);
    }
  }
  return { evidenceDir };
}

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function freePort() {
  return new Promise((ok, no) => {
    const srv = createServer();
    srv.once("error", no);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => ok(port));
    });
  });
}

function runNode(nodeArgs, env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, nodeArgs, {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
  });
}

function makeServerEnv({ port, dbFile, filesDir, netLog, keys }) {
  const env = { ...process.env };
  for (const k of STRIP_ENV_KEYS) delete env[k];
  const existingNodeOptions = env.NODE_OPTIONS ?? "";
  const nodeOptions = existingNodeOptions.includes("fixture-network-guard.mjs")
    ? existingNodeOptions.trim()
    : `${existingNodeOptions} --import ${GUARD_URL}`.trim();
  return {
    ...env,
    PORT: String(port),
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS: nodeOptions,
    VERIFY_NET_LOG: netLog,
    TICKETSTUB_DB: dbFile,
    TICKETSTUB_FILES: filesDir,
    TICKETSTUB_SANDBOX_MAIL: "1",
    TICKETSTUB_BACKUP_EVERY_DAYS: "off",
    CONTEXT_SECRET: keys.contextSecret,
    APPROVAL_SIGNING_KEYS: keys.approvalKeysJson,
    ORDER_AUTH_SIGNING_KEYS: keys.orderAuthKeysJson,
    ORDER_AUTH_CONSUMER_KEY: keys.orderAuthConsumerKey,
  };
}

async function startServerOnce(label, opts) {
  const port = await freePort();
  const env = makeServerEnv({ ...opts, port });
  const nextBin = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) {
      throw new Error(`${label} exited early (code ${child.exitCode}):\n${log.slice(0, 600)}`);
    }
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const health = await res.json();
        return { label, pid: child.pid, port, base, child, health, log: () => log };
      }
    } catch {
      /* server starting */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill("SIGKILL");
  throw new Error(`${label} did not answer /api/health within 30s:\n${log.slice(0, 600)}`);
}

async function startServer(label, opts) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await startServerOnce(label, opts);
    } catch (e) {
      if (attempt >= 3 || !(e instanceof Error) || !/EADDRINUSE/.test(e.message)) throw e;
    }
  }
}

async function stopServer(srv) {
  if (!srv || srv.child.exitCode !== null || srv.child.signalCode !== null) return true;
  const exited = new Promise((done) => srv.child.once("close", () => done(true)));
  srv.child.kill("SIGTERM");
  const graceful = await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 10_000))]);
  if (!graceful) {
    srv.child.kill("SIGKILL");
    await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 5_000))]);
  }
  return srv.child.exitCode !== null || srv.child.signalCode !== null;
}

/** HTTP client retaining cookies across server restarts (retargetable via `at(base)`). */
function createClient(label, ipOctet, capturedCookies, capturedResponses) {
  const jar = new Map();
  // RFC 5737 TEST-NET-2 address for rate-limit bucket isolation (not RFC1918 private space).
  const ip = `198.51.100.${ipOctet}`;

  const at = (baseUrl) => {
    const base = baseUrl.replace(/\/$/, "");
    const api = async (method, path, body, opts = {}) => {
      const headers = {
        "x-real-ip": ip,
        ...(opts.origin === null ? {} : { origin: opts.origin ?? base }),
        ...(opts.headers ?? {}),
      };
      if (body !== undefined) headers["content-type"] = "application/json";
      if (jar.size && !opts.noCookie) {
        headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      }
      const res = await fetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
      });
      for (const c of res.headers.getSetCookie()) {
        const [pair, ...attrs] = c.split(";");
        const eq = pair.indexOf("=");
        if (eq < 0) continue;
        const k = pair.slice(0, eq).trim();
        const v = pair.slice(eq + 1).trim();
        if (/max-age=0/i.test(attrs.join(";")) || v === "") jar.delete(k);
        else {
          jar.set(k, v);
          if (v.length > 16) capturedCookies.add(v);
        }
      }
      const text = await res.text();
      if (!opts.skipLeakCapture) capturedResponses.push(text);
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: res.status, json, text, headers: res.headers };
    };

    const raw = (path, opts = {}) => {
      const headers = { "x-real-ip": ip, ...(opts.headers ?? {}) };
      if (jar.size && !opts.noCookie) {
        headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      }
      return fetch(base + path, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
      });
    };

    const signIn = async (email) => {
      const link = await api("POST", "/api/auth/link", { email, returnTo: "/wall", reason: "save" });
      if (!link.json?.devLink) {
        throw new Error(`${label}: sign-in link failed (${link.status} ${link.text.slice(0, 120)})`);
      }
      const token = new URL(link.json.devLink).searchParams.get("token");
      const confirm = await api("POST", "/api/auth/confirm", { token });
      return { link, confirm };
    };

    return { api, raw, signIn };
  };

  return { label, jar, at };
}

function makeFixtureStub({ id, title, venue, dateISO, facts, versions, currentVersionId, personal, material, finish, torn, updatedAt, corrections }) {
  return {
    id,
    createdAt: "2026-10-12T00:00:00.000Z",
    event: {
      type: "concert",
      title,
      venue,
      city: "Seattle",
      dateISO,
      seat: "Sec 104 · Row B",
      facts,
    },
    versions,
    currentVersionId,
    personal: {
      titleFont: 0,
      titleColor: "#141414",
      foilTitle: false,
      hiddenFields: [],
      friends: [],
      ...personal,
    },
    material: material ?? "print",
    finish: finish ?? "matte",
    torn: torn ?? true,
    wallAngle: 0,
    photos: [],
    updatedAt,
    ...(corrections ? { corrections } : {}),
  };
}

function inspectSqliteOnDisk(dbFile, accountId) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check).join("; ");
    const countOf = (table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n);
    const acc = db.prepare("SELECT wall_revision, membership_revision FROM accounts WHERE id = ?").get(accountId);
    return {
      integrity,
      wallRevision: acc ? Number(acc.wall_revision) : null,
      membershipRevision: acc ? Number(acc.membership_revision) : null,
      tables: {
        accounts: countOf("accounts"),
        sessions: countOf("sessions"),
        wall_stubs: countOf("wall_stubs"),
        approvals: countOf("approvals"),
        approval_summaries: countOf("approval_summaries"),
        orders: countOf("orders"),
        shares: countOf("shares"),
        events: countOf("events"),
      },
    };
  } finally {
    db.close();
  }
}

async function main() {
  const startedAt = new Date();
  const { evidenceDir: parsedEvidenceDir } = parseArgs(process.argv.slice(2));
  const fallbackBase = process.env.TMPDIR?.trim() ? resolve(process.env.TMPDIR.trim()) : tmpdir();
  mkdirSync(fallbackBase, { recursive: true });
  const evidenceDir = parsedEvidenceDir ?? mkdtempSync(join(fallbackBase, "ts-lifecycle-ev-"));
  mkdirSync(evidenceDir, { recursive: true });

  // Ephemeral runtime storage for SQLite DB & externalized files (never hardcoded /tmp).
  const ephemeralParent = process.env.TMPDIR?.trim() ? resolve(process.env.TMPDIR.trim()) : evidenceDir;
  mkdirSync(ephemeralParent, { recursive: true });
  const workDir = mkdtempSync(join(ephemeralParent, "ts-lifecycle-"));
  const dbFile = join(workDir, "lifecycle.sqlite");
  const filesDir = join(workDir, "files");
  const inheritedNetLog = process.env.VERIFY_NET_LOG?.trim() || null;
  const netLog = inheritedNetLog ?? join(workDir, "blocked-network.log");
  if (!inheritedNetLog) writeFileSync(netLog, "");
  const initialNetLogLines = existsSync(netLog) ? readFileSync(netLog, "utf8").split("\n").filter(Boolean).length : 0;

  const checks = [];
  let passed = 0;
  let failed = 0;
  function check(name, ok, detail = "") {
    const entry = { name, ok: Boolean(ok), ...(ok ? {} : { detail: String(detail || "failed") }) };
    checks.push(entry);
    if (ok) passed++;
    else failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${entry.detail}`}`);
    return Boolean(ok);
  }

  // Fresh per-run random signing keys (shared between server #1 and server #2; never published fixture keys).
  const runId = randomBytes(4).toString("hex");
  const activatedAt = new Date(Date.now() - 60_000).toISOString();
  const approvalKey = randomBytes(32).toString("base64url");
  const orderAuthKey = randomBytes(32).toString("base64url");
  const keys = {
    contextSecret: randomBytes(24).toString("hex"),
    approvalKey,
    orderAuthKey,
    orderAuthConsumerKey: randomBytes(24).toString("hex"),
    approvalKeysJson: JSON.stringify({
      v: 1,
      keys: [{ kid: `lifecycle-apr-g${randomBytes(2).readUInt16BE()}`, state: "active", activatedAt, key: approvalKey }],
    }),
    orderAuthKeysJson: JSON.stringify({
      v: 1,
      keys: [{ kid: `lifecycle-oa-g${randomBytes(2).readUInt16BE()}`, state: "active", activatedAt, key: orderAuthKey }],
    }),
  };

  const capturedCookies = new Set();
  const capturedResponses = [];
  const emailA = `lifecycle-a-${runId}@example.com`;
  const emailB = `lifecycle-b-${runId}@example.com`;
  const parity = {};
  const servers = {};
  let server1 = null;
  let server2 = null;
  let blockedNetwork = [];
  let approvalTokenS1 = null;
  let contextTokenS1 = null;

  try {
    // 0. Build presence + network-guard self-probe
    const hasBuild = existsSync(join(ROOT, ".next", "BUILD_ID"));
    check("setup: production build (.next/BUILD_ID) exists", hasBuild, "run npm run build first");
    if (!hasBuild) throw new Error("missing .next/BUILD_ID");

    const probeLog = join(workDir, "probe-net.log");
    const probe = await runNode(
      ["--import", GUARD_URL, "--input-type=module", "-e", "try { await fetch('https://example.com/'); console.log('REACHED'); } catch (e) { console.log(e.code); }"],
      { ...process.env, VERIFY_NET_LOG: probeLog },
    );
    const probeSummary = summarizeNetworkProbe(probe.code, probe.stdout, probe.stderr);
    check("guard: fixture network guard blocks outbound requests", probeSummary.ok, `exit=${probe.code} out=${probe.stdout.trim()}`);

    const serverOpts = { dbFile, filesDir, netLog, keys };

    // =========================================================================
    // PHASE 1: Boot Server #1 and execute complete customer project lifecycle
    // =========================================================================
    server1 = await startServer("server1", serverOpts);
    servers.server1Pid = server1.pid;
    check(
      "server1: production build boots healthy with configured SQLite persistence",
      server1.health?.ok === true &&
        server1.health?.storage === "ok" &&
        server1.health?.persistence === "configured" &&
        server1.health?.mode === "demo" &&
        typeof server1.pid === "number",
      JSON.stringify(server1.health),
    );

    const ownerA = createClient("ownerA", 11, capturedCookies, capturedResponses);
    const ownerB = createClient("ownerB", 12, capturedCookies, capturedResponses);
    const consumer = createClient("consumer", 13, capturedCookies, capturedResponses);
    const anon = createClient("anon", 14, capturedCookies, capturedResponses);

    const a1 = ownerA.at(server1.base);
    const b1 = ownerB.at(server1.base);
    const c1 = consumer.at(server1.base);
    const an1 = anon.at(server1.base);

    const signA = await a1.signIn(emailA);
    const meA1 = await a1.api("GET", "/api/auth/me");
    check(
      "s1/auth: owner A signs in via sandbox confirm flow with session cookie",
      signA.confirm.status === 303 &&
        ownerA.jar.has("ts_session") &&
        meA1.status === 200 &&
        meA1.json?.account?.email === emailA &&
        typeof meA1.json?.account?.id === "string",
      `status=${signA.confirm.status} me=${meA1.status}`,
    );
    const accountAId = meA1.json.account.id;

    const signB = await b1.signIn(emailB);
    const meB1 = await b1.api("GET", "/api/auth/me");
    check(
      "s1/auth: peer owner B signs in cleanly with distinct account id",
      signB.confirm.status === 303 &&
        meB1.status === 200 &&
        typeof meB1.json?.account?.id === "string" &&
        meB1.json.account.id !== accountAId,
      `status=${signB.confirm.status}`,
    );
    const accountBId = meB1.json.account.id;

    const ctxBase1 = await a1.api("GET", "/api/context");
    check(
      "s1/context: owner A receives signed context with account role and membershipRevision",
      ctxBase1.status === 200 &&
        ctxBase1.json?.context?.actor?.kind === "account" &&
        ctxBase1.json?.context?.tenant?.id === accountAId &&
        Number.isInteger(ctxBase1.json?.context?.membershipRevision) &&
        typeof ctxBase1.json?.token === "string",
      `status=${ctxBase1.status}`,
    );

    // 1. Create initial project S1 & sync (revision 0 -> 1)
    const stubId = `lc-stub-${runId}`;
    const v1Id = `${stubId}-v1`;
    const v2Id = `${stubId}-v2`;
    const v2PeerId = `${stubId}-v2-peer`;
    const v3Id = `${stubId}-v3`;
    const delStubId = `lc-del-${runId}`;
    const privStubId = `lc-priv-${runId}`;
    const shareStubId = `lc-share-${runId}`;
    const bPubStubId = `lc-bpub-${runId}`;

    const pngV1 = uniquePngDataUrl();
    const pngV2 = uniquePngDataUrl();
    const pngV3 = uniquePngDataUrl();
    const pngPriv = uniquePngDataUrl();
    const pngShare = validPngDataUrl();

    const baseTime = Date.now() - 120_000;
    const initialStub = makeFixtureStub({
      id: stubId,
      title: "Midnight Harbour Live",
      venue: "Old Harbour Hall",
      dateISO: "2026-11-04",
      facts: [
        {
          id: "opener",
          label: "Opening song",
          value: "Lanterns",
          source: "fixture",
          provenance: "simulated",
          confidence: 0.94,
          kept: true,
        },
      ],
      versions: [
        {
          id: v1Id,
          edition: "classic",
          art: { kind: "image", src: pngV1.dataUrl, seed: 101, provenance: "simulated" },
          createdAt: "2026-10-12T00:01:00.000Z",
        },
      ],
      currentVersionId: v1Id,
      updatedAt: baseTime,
    });
    const privStub = makeFixtureStub({
      id: privStubId,
      title: "Private Unshared Draft",
      venue: "Vault Studio",
      dateISO: "2026-11-09",
      facts: [],
      versions: [
        {
          id: `${privStubId}-v1`,
          edition: "minimal",
          art: { kind: "image", src: pngPriv.dataUrl, seed: 109, provenance: "simulated" },
          createdAt: "2026-10-12T00:01:30.000Z",
        },
      ],
      currentVersionId: `${privStubId}-v1`,
      torn: false,
      updatedAt: baseTime,
    });

    const createSync = await a1.api("POST", "/api/wall/sync", {
      stubs: [initialStub, privStub],
      deleted: [],
      expectedRevision: 0,
      incarnations: { [stubId]: 1, [privStubId]: 1 },
    });
    const createdStub = createSync.json?.stubs?.find((s) => s.id === stubId);
    const createdPriv = createSync.json?.stubs?.find((s) => s.id === privStubId);
    const v1ArtUrl = createdStub?.versions?.[0]?.art?.src;
    const privArtUrl = createdPriv?.versions?.[0]?.art?.src;
    const v1FileRes = v1ArtUrl ? await a1.raw(v1ArtUrl) : null;
    const v1FileBytes = v1FileRes ? Buffer.from(await v1FileRes.arrayBuffer()) : Buffer.alloc(0);
    const privFileRes = privArtUrl ? await a1.raw(privArtUrl) : null;
    const privFileBytes = privFileRes ? Buffer.from(await privFileRes.arrayBuffer()) : Buffer.alloc(0);
    const v1AnonBlocked = v1ArtUrl ? (await an1.raw(v1ArtUrl, { noCookie: true })).status === 404 : false;
    const privAnonBlocked = privArtUrl ? (await an1.raw(privArtUrl, { noCookie: true })).status === 404 : false;
    check(
      "s1/create: initial wall sync creates S1 and private draft at revision 1 with externalized PNG art",
      createSync.status === 200 &&
        createSync.json?.revision === 1 &&
        createSync.json?.incarnations?.[stubId] === 1 &&
        createSync.json?.incarnations?.[privStubId] === 1 &&
        v1ArtUrl === `/api/files/${pngV1.sha}.png` &&
        v1FileRes?.status === 200 &&
        sha256(v1FileBytes) === pngV1.sha &&
        privArtUrl === `/api/files/${pngPriv.sha}.png` &&
        privFileRes?.status === 200 &&
        sha256(privFileBytes) === pngPriv.sha &&
        v1AnonBlocked &&
        privAnonBlocked,
      `status=${createSync.status} rev=${createSync.json?.revision} url=${v1ArtUrl}`,
    );

    // 2. Edit facts/design, record immutable correction, create parent-linked v2 (revision 1 -> 2)
    const cor1 = {
      id: `cor-${runId}-1`,
      factId: "venue",
      kind: "correct",
      original: {
        value: "Old Harbour Hall",
        label: "Venue",
        source: "fixture",
        provenance: "simulated",
        confidence: 0.7,
        kept: true,
      },
      corrected: { value: "Grand Harbour Theatre", label: "Venue" },
      by: "you",
      at: "2026-10-12T00:05:00.000Z",
      reason: "Corrected venue name from programme",
    };
    const editedStub = makeFixtureStub({
      id: stubId,
      title: "Midnight Harbour Live",
      venue: "Grand Harbour Theatre",
      dateISO: "2026-11-04",
      facts: [
        {
          id: "opener",
          label: "Opening song",
          value: "Lanterns (Acoustic)",
          source: "fixture",
          provenance: "customer",
          confidence: 1,
          kept: true,
        },
        {
          id: "encore",
          label: "Encore",
          value: "Harbour Lights",
          source: "fixture",
          provenance: "simulated",
          confidence: 0.91,
          kept: true,
        },
      ],
      versions: [
        createdStub.versions[0],
        {
          id: v2Id,
          parentId: v1Id,
          edition: "letterpress",
          art: { kind: "image", src: pngV2.dataUrl, seed: 202, vibe: "moody-ink", provenance: "simulated" },
          createdAt: "2026-10-12T00:06:00.000Z",
        },
      ],
      currentVersionId: v2Id,
      personal: { titleFont: 2, titleColor: "#1f3a52", foilTitle: true, note: "Front row with old friends" },
      material: "print",
      finish: "matte",
      corrections: [cor1],
      updatedAt: baseTime + 5_000,
    });

    const editSync = await a1.api("POST", "/api/wall/sync", {
      stubs: [editedStub],
      deleted: [],
      expectedRevision: 1,
      incarnations: { [stubId]: 1 },
    });
    const s1AfterEdit = editSync.json?.stubs?.find((s) => s.id === stubId);
    const v2ArtUrl = s1AfterEdit?.versions?.find((v) => v.id === v2Id)?.art?.src;
    const v2FileRes = v2ArtUrl ? await a1.raw(v2ArtUrl) : null;
    const v2FileBytes = v2FileRes ? Buffer.from(await v2FileRes.arrayBuffer()) : Buffer.alloc(0);
    check(
      "s1/edit: fact correction, design edit and parent-linked v2 retain v1 and sync at revision 2",
      editSync.status === 200 &&
        editSync.json?.revision === 2 &&
        s1AfterEdit?.currentVersionId === v2Id &&
        s1AfterEdit?.versions?.length === 2 &&
        s1AfterEdit?.versions?.[0]?.id === v1Id &&
        s1AfterEdit?.versions?.[1]?.parentId === v1Id &&
        s1AfterEdit?.event?.venue === "Grand Harbour Theatre" &&
        s1AfterEdit?.corrections?.length === 1 &&
        s1AfterEdit?.corrections?.[0]?.id === cor1.id &&
        v2ArtUrl === `/api/files/${pngV2.sha}.png` &&
        v2FileRes?.status === 200 &&
        sha256(v2FileBytes) === pngV2.sha,
      `status=${editSync.status} rev=${editSync.json?.revision}`,
    );

    // 3. Record sanitized client lifecycle events with idempotency deduplication
    const eventDedupKey = `lc-apply-${runId}-v2`;
    const evFact = await a1.api("POST", "/api/events", {
      type: "fact_corrected",
      project: stubId,
      idempotencyKey: `lc-fact-${runId}-1`,
      fields: { fact: "venue", kind: "correct", durationMs: 44 },
    });
    const evApply1 = await a1.api("POST", "/api/events", {
      type: "art_applied",
      project: stubId,
      idempotencyKey: eventDedupKey,
      fields: { version: v2Id, via: "manual", versions: 2, durationMs: 120 },
    });
    const evApplyDup = await a1.api("POST", "/api/events", {
      type: "art_applied",
      project: stubId,
      idempotencyKey: eventDedupKey,
      fields: { version: v2Id, via: "manual", versions: 2, durationMs: 120 },
    });
    const evSelect = await a1.api("POST", "/api/events", {
      type: "version_selected",
      project: stubId,
      idempotencyKey: `lc-sel-${runId}-v2`,
      fields: { version: v2Id, versions: 2 },
    });
    check(
      "s1/events: lifecycle events record and duplicate idempotencyKey deduplicates cleanly",
      evFact.status === 200 &&
        evApply1.status === 200 &&
        evApply1.json?.deduplicated === false &&
        evApplyDup.status === 200 &&
        evApplyDup.json?.deduplicated === true &&
        evSelect.status === 200 &&
        evSelect.json?.deduplicated === false,
      JSON.stringify([evFact.status, evApply1.json, evApplyDup.json, evSelect.json]),
    );

    // 4. Approve v2 for print.compose (idempotent repeat + live consumer verification)
    const ap1Res = await a1.api("POST", "/api/approvals", {
      stubId,
      purpose: "print.compose",
      expectedVersionId: v2Id,
    });
    const ap1Again = await a1.api("POST", "/api/approvals", {
      stubId,
      purpose: "print.compose",
      expectedVersionId: v2Id,
    });
    const ap1 = ap1Res.json?.approval;
    approvalTokenS1 = ap1Res.json?.token ?? null;
    const bindingContent = (b) => ({
      designHash: b.designHash,
      artHash: b.artHash,
      factsHash: b.factsHash,
      compositionHash: b.compositionHash,
    });
    const apVerify1 = ap1 && approvalTokenS1
      ? await c1.api(
          "POST",
          "/api/approvals/verify",
          {
            token: approvalTokenS1,
            expect: {
              tenant: ap1.tenant.id,
              project: `stub:${stubId}`,
              purpose: "print.compose",
              content: bindingContent(ap1.binding),
            },
          },
          { origin: null, noCookie: true },
        )
      : { status: 0, json: null };
    check(
      "s1/approve: v2 print.compose approval binds exact bytes, repeats idempotently and verifies live",
      ap1Res.status === 200 &&
        ap1Res.json?.created === true &&
        ap1Res.json?.status === "active" &&
        ap1?.binding?.versionId === v2Id &&
        ap1?.binding?.artSource === "bytes" &&
        ap1?.binding?.artHash === pngV2.sha &&
        ap1Again.status === 200 &&
        ap1Again.json?.created === false &&
        isDeepStrictEqual(ap1Again.json?.approval, ap1) &&
        apVerify1.status === 200 &&
        apVerify1.json?.ok === true &&
        apVerify1.json?.approval?.id === ap1.id,
      `issue=${ap1Res.status} verify=${apVerify1.status}`,
    );

    // 5. Project-scoped context token verification
    const ctxProj1 = await a1.api("GET", `/api/context?project=stub:${stubId}`);
    contextTokenS1 = ctxProj1.json?.token ?? null;
    const ctxVerify1 = contextTokenS1
      ? await c1.api("POST", "/api/context/verify", { token: contextTokenS1 }, { origin: null, noCookie: true })
      : { status: 0, json: null };
    check(
      "s1/context-project: project-scoped context token verifies live for owner A",
      ctxProj1.status === 200 &&
        ctxProj1.json?.context?.role === "owner" &&
        ctxProj1.json?.context?.project?.id === stubId &&
        ctxVerify1.status === 200 &&
        ctxVerify1.json?.ok === true,
      `ctx=${ctxProj1.status} verify=${ctxVerify1.status}`,
    );

    // 6. Create & record sandbox order with deterministic attemptId + idempotent replay
    const attemptId = `att_lc_${runId}_00000001`;
    const orderPayload = {
      attemptId,
      order: {
        stubIds: [stubId],
        lines: [
          {
            title: "Midnight Harbour Live",
            material: "print",
            finish: "matte",
            size: "classic",
            totalMinor: 4900,
          },
        ],
        totalMinor: 4900,
        method: "card",
      },
    };
    const ord1 = await a1.api("POST", "/api/orders", orderPayload);
    const ordReplay1 = await a1.api("POST", "/api/orders", orderPayload);
    const ordList1 = await a1.api("GET", "/api/orders");
    check(
      "s1/order: sandbox order created with deterministic attemptId and idempotent replay",
      ord1.status === 200 &&
        /^ord_/.test(ord1.json?.order?.id ?? "") &&
        ord1.json?.order?.mode === "sandbox" &&
        ord1.json?.order?.stubIds?.includes(stubId) &&
        ordReplay1.status === 200 &&
        isDeepStrictEqual(ordReplay1.json?.order, ord1.json?.order) &&
        ordList1.status === 200 &&
        ordList1.json?.orders?.length === 1,
      `ord1=${ord1.status} replay=${ordReplay1.status} count=${ordList1.json?.orders?.length}`,
    );

    // 7. Share snapshot (separate stub so S1's private art stays 404 to strangers) + Owner B public wall
    const shareStub = makeFixtureStub({
      id: shareStubId,
      title: "Midnight Harbour Shared",
      venue: "Grand Harbour Theatre",
      dateISO: "2026-11-04",
      facts: [],
      versions: [
        {
          id: `${shareStubId}-v1`,
          edition: "classic",
          art: { kind: "image", src: pngShare.dataUrl, seed: 77, provenance: "simulated" },
          createdAt: "2026-10-12T00:07:00.000Z",
        },
      ],
      currentVersionId: `${shareStubId}-v1`,
      updatedAt: baseTime + 6_000,
    });
    const shareRes1 = await a1.api("POST", "/api/share", { stub: shareStub });
    const shareToken = shareRes1.json?.token;
    const shareGet1 = shareToken ? await an1.api("GET", `/api/share/${shareToken}`, undefined, { noCookie: true }) : { status: 0 };

    await b1.api("POST", "/api/wall/sync", {
      stubs: [
        makeFixtureStub({
          id: bPubStubId,
          title: "Peer Public Show",
          venue: "North Stage",
          dateISO: "2026-11-08",
          facts: [],
          versions: [
            {
              id: `${bPubStubId}-v1`,
              edition: "minimal",
              art: { kind: "procedural", seed: 55, provenance: "simulated" },
              createdAt: "2026-10-12T00:07:30.000Z",
            },
          ],
          currentVersionId: `${bPubStubId}-v1`,
          updatedAt: baseTime + 6_000,
        }),
      ],
      deleted: [],
    });
    const bPubRes1 = await b1.api("PUT", "/api/wall/public", { isPublic: true });
    const bPublicToken = bPubRes1.json?.token;
    check(
      "s1/share: share snapshot and public wall token persist cleanly",
      shareRes1.status === 200 &&
        typeof shareToken === "string" &&
        shareGet1.status === 200 &&
        shareGet1.json?.stub?.event?.title === "Midnight Harbour Shared" &&
        bPubRes1.status === 200 &&
        typeof bPublicToken === "string",
      `share=${shareRes1.status} bpub=${bPubRes1.status}`,
    );

    // 8. Deliberate CAS conflict on Server #1 (stale expectedRevision=1 vs current 2)
    const staleOverwrite = makeFixtureStub({
      id: stubId,
      title: "STALE CLOBBER ATTEMPT",
      venue: "Clobbered Venue",
      dateISO: "2020-01-01",
      facts: [],
      versions: [createdStub.versions[0]],
      currentVersionId: v1Id,
      updatedAt: baseTime + 99_000,
    });
    const casConflict1 = await a1.api("POST", "/api/wall/sync", {
      stubs: [staleOverwrite],
      deleted: [],
      expectedRevision: 1,
      incarnations: { [stubId]: 1 },
    });
    const casSnap1 = casConflict1.json?.stubs?.find((s) => s.id === stubId);
    check(
      "s1/cas-conflict: stale expectedRevision returns 409 conflict without clobbering S1",
      casConflict1.status === 409 &&
        casConflict1.json?.error?.code === "conflict" &&
        casConflict1.json?.revision === 2 &&
        casSnap1?.event?.venue === "Grand Harbour Theatre" &&
        casSnap1?.currentVersionId === v2Id &&
        casSnap1?.versions?.length === 2,
      `status=${casConflict1.status} code=${casConflict1.json?.error?.code} rev=${casConflict1.json?.revision}`,
    );

    // 9. Concurrent peer-edit merge (older updatedAt adds v2-peer & peer correction while keeping v2 active & approval valid)
    const cPeer = {
      id: `cor-${runId}-peer`,
      factId: "opener",
      kind: "confirm",
      original: {
        value: "Lanterns",
        label: "Opening song",
        source: "fixture",
        provenance: "simulated",
        confidence: 0.94,
        kept: true,
      },
      corrected: { value: "Lanterns", label: "Opening song" },
      by: "you",
      at: "2026-10-12T00:05:30.000Z",
    };
    const peerConcurrentStub = makeFixtureStub({
      id: stubId,
      title: "Older Peer Title",
      venue: "Old Harbour Hall",
      dateISO: "2026-11-04",
      facts: initialStub.event.facts,
      versions: [
        createdStub.versions[0],
        {
          id: v2PeerId,
          parentId: v1Id,
          edition: "risograph",
          art: { kind: "procedural", seed: 303, vibe: "peer-warm", provenance: "simulated" },
          createdAt: "2026-10-12T00:06:30.000Z",
        },
      ],
      currentVersionId: v2PeerId,
      corrections: [cPeer],
      updatedAt: baseTime + 2_000, // strictly older than editedStub (baseTime + 5_000)
    });
    const peerMergeSync = await a1.api("POST", "/api/wall/sync", {
      stubs: [peerConcurrentStub],
      deleted: [],
      expectedRevision: 2,
      incarnations: { [stubId]: 1 },
    });
    const s1AfterPeer = peerMergeSync.json?.stubs?.find((s) => s.id === stubId);
    const apAfterPeer = await a1.api("GET", `/api/approvals?project=stub:${stubId}`);
    check(
      "s1/peer-merge: concurrent older peer edit preserves peer version and correction without clobbering winner or staling approval",
      peerMergeSync.status === 200 &&
        peerMergeSync.json?.revision === 3 &&
        s1AfterPeer?.event?.venue === "Grand Harbour Theatre" &&
        s1AfterPeer?.currentVersionId === v2Id &&
        isDeepStrictEqual(
          s1AfterPeer?.versions?.map((v) => v.id),
          [v1Id, v2Id, v2PeerId],
        ) &&
        isDeepStrictEqual(
          s1AfterPeer?.corrections?.map((c) => c.id),
          [cor1.id, cPeer.id],
        ) &&
        apAfterPeer.json?.approvals?.[0]?.status === "active",
      `status=${peerMergeSync.status} rev=${peerMergeSync.json?.revision} versions=${JSON.stringify(s1AfterPeer?.versions?.map((v) => v.id))}`,
    );

    // 10. Tombstone + incarnation fence on Server #1 (rev 3 -> 4 create S_DEL, 4 -> 5 delete S_DEL, stale inc=1 blocked)
    const delStub = makeFixtureStub({
      id: delStubId,
      title: "Disposable Draft",
      venue: "Side Room",
      dateISO: "2026-11-05",
      facts: [],
      versions: [
        {
          id: `${delStubId}-old-v1`,
          edition: "classic",
          art: { kind: "procedural", seed: 11, provenance: "simulated" },
          createdAt: "2026-10-12T00:08:00.000Z",
        },
      ],
      currentVersionId: `${delStubId}-old-v1`,
      updatedAt: baseTime + 7_000,
    });
    const addDel = await a1.api("POST", "/api/wall/sync", {
      stubs: [delStub],
      deleted: [],
      expectedRevision: 3,
      incarnations: { [delStubId]: 1 },
    });
    const rmDel = await a1.api("POST", "/api/wall/sync", {
      stubs: [],
      deleted: [delStubId],
      expectedRevision: 4,
      incarnations: { [delStubId]: 1 },
    });
    const staleResurrect1 = await a1.api("POST", "/api/wall/sync", {
      stubs: [{ ...delStub, updatedAt: Date.now() + 60_000 }],
      deleted: [],
      expectedRevision: 5,
      incarnations: { [delStubId]: 1 },
    });
    check(
      "s1/incarnation-fence: tombstoned stub blocks stale incarnation=1 resurrection even with future updatedAt",
      addDel.status === 200 &&
        addDel.json?.revision === 4 &&
        rmDel.status === 200 &&
        rmDel.json?.revision === 5 &&
        staleResurrect1.status === 200 &&
        staleResurrect1.json?.revision === 5 &&
        staleResurrect1.json?.deleted?.includes(delStubId) &&
        !staleResurrect1.json?.stubs?.some((s) => s.id === delStubId) &&
        staleResurrect1.json?.incarnations?.[delStubId] === 1,
      `add=${addDel.status} rm=${rmDel.status} resurrect=${staleResurrect1.status} rev=${staleResurrect1.json?.revision}`,
    );

    // 11. Cross-tenant isolation on Server #1 (privArtUrl is never shared/ordered, so it stays 404 to peer B and anon)
    const bForeignApprovals1 = await b1.api("GET", `/api/approvals?project=stub:${stubId}`);
    const bForeignEvents1 = await b1.api("GET", `/api/events?project=stub:${stubId}`);
    const bForeignContext1 = await b1.api("GET", `/api/context?project=stub:${stubId}`);
    const bForeignFile1 = await b1.raw(privArtUrl);
    check(
      "s1/isolation: peer owner B is denied (404) on owner A project approvals, events, context and private unshared art",
      bForeignApprovals1.status === 404 &&
        bForeignEvents1.status === 404 &&
        bForeignContext1.status === 404 &&
        bForeignFile1.status === 404,
      JSON.stringify([bForeignApprovals1.status, bForeignEvents1.status, bForeignContext1.status, bForeignFile1.status]),
    );

    // Snapshot authoritative pre-restart state from Server #1
    const preWall = (await a1.api("POST", "/api/wall/sync", { stubs: [], deleted: [] })).json;
    const preApprovals = (await a1.api("GET", `/api/approvals?project=stub:${stubId}`)).json;
    const preOrders = (await a1.api("GET", "/api/orders")).json;
    const preEvents = (await a1.api("GET", `/api/events?project=stub:${stubId}`)).json;
    const preContext = (await a1.api("GET", `/api/context?project=stub:${stubId}`)).json.context;
    const preS1 = preWall.stubs.find((s) => s.id === stubId);

    // =========================================================================
    // PHASE 2: Gracefully STOP Server #1 -> Verify SQLite on disk -> START Server #2
    // =========================================================================
    const stopped1 = await stopServer(server1);
    check("restart/stop: server #1 stopped gracefully", stopped1);

    const diskFacts = inspectSqliteOnDisk(dbFile, accountAId);
    check(
      "restart/db-on-disk: SQLite file passes integrity_check and retains all lifecycle tables while stopped",
      diskFacts.integrity === "ok" &&
        diskFacts.wallRevision === preWall.revision &&
        diskFacts.membershipRevision === preContext.membershipRevision &&
        diskFacts.tables.accounts >= 2 &&
        diskFacts.tables.sessions >= 2 &&
        diskFacts.tables.wall_stubs >= 2 &&
        diskFacts.tables.approvals === 1 &&
        diskFacts.tables.approval_summaries === 1 &&
        diskFacts.tables.orders === 1 &&
        diskFacts.tables.shares >= 1 &&
        diskFacts.tables.events >= 4,
      JSON.stringify(diskFacts),
    );

    server2 = await startServer("server2", serverOpts);
    servers.server2Pid = server2.pid;
    servers.restartedWithDistinctProcess = server2.pid !== server1.pid;
    servers.dbIntegrityBetweenRestarts = diskFacts.integrity;
    check(
      "restart/start: brand-new server #2 boots with distinct PID against the exact same SQLite DB",
      server2.pid !== server1.pid &&
        server2.health?.ok === true &&
        server2.health?.storage === "ok" &&
        server2.health?.persistence === "configured",
      `pid1=${server1.pid} pid2=${server2.pid}`,
    );

    // =========================================================================
    // PHASE 3: Resume session & assert 100% parity on Server #2 (ZERO re-login)
    // =========================================================================
    const a2 = ownerA.at(server2.base);
    const b2 = ownerB.at(server2.base);
    const c2 = consumer.at(server2.base);
    const an2 = anon.at(server2.base);

    const meA2 = await a2.api("GET", "/api/auth/me");
    check(
      "s2/resume-session: existing session cookie from server #1 resumes owner A without re-login",
      meA2.status === 200 && meA2.json?.account?.id === accountAId && meA2.json?.account?.email === emailA,
      `status=${meA2.status}`,
    );

    const ctxProj2 = await a2.api("GET", `/api/context?project=stub:${stubId}`);
    const ctxVerify2 = await c2.api("POST", "/api/context/verify", { token: contextTokenS1 }, { origin: null, noCookie: true });
    check(
      "s2/resume-context: context projection and server #1 context token verify identically after restart",
      ctxProj2.status === 200 &&
        ctxProj2.json?.context?.tenant?.id === preContext.tenant.id &&
        ctxProj2.json?.context?.role === preContext.role &&
        ctxProj2.json?.context?.membershipRevision === preContext.membershipRevision &&
        isDeepStrictEqual(ctxProj2.json?.context?.capabilities, preContext.capabilities) &&
        ctxVerify2.status === 200 &&
        ctxVerify2.json?.ok === true &&
        ctxVerify2.json?.context?.tenant?.id === accountAId,
      `ctx2=${ctxProj2.status} verify2=${ctxVerify2.status}`,
    );

    const postWallRes = await a2.api("POST", "/api/wall/sync", { stubs: [], deleted: [] });
    const postWall = postWallRes.json;
    const postS1 = postWall?.stubs?.find((s) => s.id === stubId);
    check(
      "s2/parity-wall: wall revision, incarnations, tombstones and full S1 stub state match 100% across restart",
      postWallRes.status === 200 &&
        postWall.revision === preWall.revision &&
        isDeepStrictEqual(postWall.incarnations, preWall.incarnations) &&
        isDeepStrictEqual(postWall.deleted, preWall.deleted) &&
        isDeepStrictEqual(postS1, preS1),
      `rev=${postWall?.revision} vs ${preWall.revision}`,
    );

    const v1AfterRes = await a2.raw(v1ArtUrl);
    const v1AfterBytes = Buffer.from(await v1AfterRes.arrayBuffer());
    const v2AfterRes = await a2.raw(v2ArtUrl);
    const v2AfterBytes = Buffer.from(await v2AfterRes.arrayBuffer());
    const privAfterRes = await a2.raw(privArtUrl);
    const privAfterBytes = Buffer.from(await privAfterRes.arrayBuffer());
    const privAnonAfter = await an2.raw(privArtUrl, { noCookie: true });
    check(
      "s2/parity-art-files: stored v1, v2 and private art files serve byte-for-byte with identical SHA-256 and private art stays 404 to strangers",
      v1AfterRes.status === 200 &&
        sha256(v1AfterBytes) === pngV1.sha &&
        v2AfterRes.status === 200 &&
        sha256(v2AfterBytes) === pngV2.sha &&
        privAfterRes.status === 200 &&
        sha256(privAfterBytes) === pngPriv.sha &&
        privAnonAfter.status === 404,
      `v1=${v1AfterRes.status} v2=${v2AfterRes.status} priv=${privAfterRes.status} anonPriv=${privAnonAfter.status}`,
    );

    const postApprovalsRes = await a2.api("GET", `/api/approvals?project=stub:${stubId}`);
    const postApprovals = postApprovalsRes.json;
    const apVerify2 = await c2.api(
      "POST",
      "/api/approvals/verify",
      {
        token: approvalTokenS1,
        expect: {
          tenant: ap1.tenant.id,
          project: `stub:${stubId}`,
          purpose: "print.compose",
          content: bindingContent(ap1.binding),
        },
      },
      { origin: null, noCookie: true },
    );
    check(
      "s2/parity-approval: approval record, status, summary, drift and server #1 token verify 100% across restart",
      postApprovalsRes.status === 200 &&
        postApprovals.approvals.length === preApprovals.approvals.length &&
        isDeepStrictEqual(postApprovals.approvals[0].approval, preApprovals.approvals[0].approval) &&
        postApprovals.approvals[0].status === "active" &&
        isDeepStrictEqual(postApprovals.approvals[0].summary, preApprovals.approvals[0].summary) &&
        isDeepStrictEqual(postApprovals.approvals[0].drift, preApprovals.approvals[0].drift) &&
        apVerify2.status === 200 &&
        apVerify2.json?.ok === true &&
        isDeepStrictEqual(apVerify2.json?.approval, ap1),
      `list=${postApprovalsRes.status} verify2=${apVerify2.status} reason=${apVerify2.json?.reason}`,
    );

    const postOrdersRes = await a2.api("GET", "/api/orders");
    const ordReplay2 = await a2.api("POST", "/api/orders", orderPayload);
    const postOrdersAfterReplay = await a2.api("GET", "/api/orders");
    check(
      "s2/parity-orders: orders list and cross-restart attemptId idempotency match 100%",
      postOrdersRes.status === 200 &&
        isDeepStrictEqual(postOrdersRes.json?.orders, preOrders.orders) &&
        ordReplay2.status === 200 &&
        isDeepStrictEqual(ordReplay2.json?.order, ord1.json.order) &&
        postOrdersAfterReplay.json?.orders?.length === 1,
      `orders=${postOrdersRes.status} replay=${ordReplay2.status} count=${postOrdersAfterReplay.json?.orders?.length}`,
    );

    const postEventsRes = await a2.api("GET", `/api/events?project=stub:${stubId}`);
    const evApplyReplay2 = await a2.api("POST", "/api/events", {
      type: "art_applied",
      project: stubId,
      idempotencyKey: eventDedupKey,
      fields: { version: v2Id, via: "manual", versions: 2, durationMs: 120 },
    });
    const postEventsAfterReplay = await a2.api("GET", `/api/events?project=stub:${stubId}`);
    check(
      "s2/parity-events: sanitized event history and event deduplication match 100% across restart",
      postEventsRes.status === 200 &&
        isDeepStrictEqual(postEventsRes.json, preEvents) &&
        evApplyReplay2.status === 200 &&
        evApplyReplay2.json?.deduplicated === true &&
        isDeepStrictEqual(postEventsAfterReplay.json, preEvents),
      `events=${postEventsRes.status} pre=${preEvents.events.length} post=${postEventsRes.json?.events?.length}`,
    );

    // Public wall, share link, stub-image PNG, and SSR rendered app routes on Server #2
    const shareGet2 = await an2.api("GET", `/api/share/${shareToken}`, undefined, { noCookie: true });
    const stubImg2 = await an2.raw(`/api/stub-image/${shareToken}`, { noCookie: true });
    const bPubGet2 = await an2.api("GET", `/api/u/${bPublicToken}`, undefined, { noCookie: true });
    const ssrChecks = [];
    for (const [routePath, expectNoIndex] of [
      ["/wall", false],
      [`/studio/${stubId}`, false],
      [`/checkout/${stubId}`, false],
      ["/account", true],
      [`/s/${shareToken}`, true],
      [`/u/${bPublicToken}`, true],
    ]) {
      const r = await a2.api("GET", routePath, undefined, { skipLeakCapture: true });
      const ok =
        r.status === 200 &&
        !/press jammed/i.test(r.text) &&
        (!expectNoIndex || /noindex/i.test(r.text));
      ssrChecks.push({ routePath, status: r.status, ok });
    }
    check(
      "s2/parity-shares-and-rendered: share snapshot, stub-image PNG, public wall and SSR app routes render cleanly on server #2",
      shareGet2.status === 200 &&
        shareGet2.json?.stub?.event?.title === "Midnight Harbour Shared" &&
        stubImg2.status === 200 &&
        stubImg2.headers.get("content-type") === "image/png" &&
        bPubGet2.status === 200 &&
        bPubGet2.json?.stubs?.some((s) => s.id === bPubStubId) &&
        ssrChecks.every((x) => x.ok),
      JSON.stringify({ share: shareGet2.status, img: stubImg2.status, bpub: bPubGet2.status, ssr: ssrChecks }),
    );

    // Peer owner B resume + isolation after restart
    const meB2 = await b2.api("GET", "/api/auth/me");
    const bForeignApprovals2 = await b2.api("GET", `/api/approvals?project=stub:${stubId}`);
    const bForeignEvents2 = await b2.api("GET", `/api/events?project=stub:${stubId}`);
    const bForeignFile2 = await b2.raw(privArtUrl);
    check(
      "s2/isolation: peer owner B resumes cleanly and stays denied (404) on owner A resources after restart",
      meB2.status === 200 &&
        meB2.json?.account?.id === accountBId &&
        bForeignApprovals2.status === 404 &&
        bForeignEvents2.status === 404 &&
        bForeignFile2.status === 404,
      JSON.stringify([meB2.status, bForeignApprovals2.status, bForeignEvents2.status, bForeignFile2.status]),
    );

    // =========================================================================
    // PHASE 4: Post-restart conflict rejection & clean follow-up mutations
    // =========================================================================
    const casConflict2 = await a2.api("POST", "/api/wall/sync", {
      stubs: [staleOverwrite],
      deleted: [],
      expectedRevision: 1,
      incarnations: { [stubId]: 1 },
    });
    check(
      "s2/cas-conflict: stale expectedRevision after restart is rejected with 409 conflict and zero mutation",
      casConflict2.status === 409 &&
        casConflict2.json?.error?.code === "conflict" &&
        casConflict2.json?.revision === preWall.revision &&
        isDeepStrictEqual(
          casConflict2.json?.stubs?.find((s) => s.id === stubId),
          preS1,
        ),
      `status=${casConflict2.status} rev=${casConflict2.json?.revision}`,
    );

    const staleResurrect2 = await a2.api("POST", "/api/wall/sync", {
      stubs: [{ ...delStub, updatedAt: Date.now() + 120_000 }],
      deleted: [],
      expectedRevision: preWall.revision,
      incarnations: { [delStubId]: 1 },
    });
    check(
      "s2/incarnation-fence: tombstoned S_DEL still rejects stale incarnation=1 resurrection after restart",
      staleResurrect2.status === 200 &&
        staleResurrect2.json?.revision === preWall.revision &&
        staleResurrect2.json?.deleted?.includes(delStubId) &&
        !staleResurrect2.json?.stubs?.some((s) => s.id === delStubId),
      `status=${staleResurrect2.status} rev=${staleResurrect2.json?.revision}`,
    );

    // Clean follow-up mutation after resume: append parent-linked v3 + fact edit at exact current expectedRevision
    const followupStub = makeFixtureStub({
      id: stubId,
      title: "Midnight Harbour Live",
      venue: "Grand Harbour Theatre",
      dateISO: "2026-11-04",
      facts: [
        ...preS1.event.facts,
        {
          id: "weather",
          label: "Weather",
          value: "Clear coastal night",
          source: "fixture",
          provenance: "customer",
          confidence: 1,
          kept: true,
        },
      ],
      versions: [
        ...preS1.versions,
        {
          id: v3Id,
          parentId: v2Id,
          edition: "letterpress",
          art: { kind: "image", src: pngV3.dataUrl, seed: 404, vibe: "post-restart", provenance: "simulated" },
          createdAt: "2026-10-12T00:12:00.000Z",
        },
      ],
      currentVersionId: v3Id,
      personal: { ...preS1.personal, note: "Updated cleanly after server restart" },
      material: "print",
      finish: "matte",
      corrections: preS1.corrections,
      updatedAt: Date.now(),
    });
    const followupSync = await a2.api("POST", "/api/wall/sync", {
      stubs: [followupStub],
      deleted: [],
      expectedRevision: preWall.revision,
      incarnations: { [stubId]: 1 },
    });
    const s1AfterFollowup = followupSync.json?.stubs?.find((s) => s.id === stubId);
    const v3ArtUrl = s1AfterFollowup?.versions?.find((v) => v.id === v3Id)?.art?.src;
    const v3FileRes = v3ArtUrl ? await a2.raw(v3ArtUrl) : null;
    const v3FileBytes = v3FileRes ? Buffer.from(await v3FileRes.arrayBuffer()) : Buffer.alloc(0);
    check(
      "s2/followup-mutation: clean post-restart mutation advances revision, keeps all prior versions and stores v3 art",
      followupSync.status === 200 &&
        followupSync.json?.revision === preWall.revision + 1 &&
        s1AfterFollowup?.currentVersionId === v3Id &&
        isDeepStrictEqual(
          s1AfterFollowup?.versions?.map((v) => v.id),
          [v1Id, v2Id, v2PeerId, v3Id],
        ) &&
        s1AfterFollowup?.versions?.find((v) => v.id === v3Id)?.parentId === v2Id &&
        v3ArtUrl === `/api/files/${pngV3.sha}.png` &&
        v3FileRes?.status === 200 &&
        sha256(v3FileBytes) === pngV3.sha,
      `status=${followupSync.status} rev=${followupSync.json?.revision}`,
    );

    // Prior approval from Server #1 is now stale (403) while immutable in history; fresh v3 approval verifies active
    const staleVerifyAfterEdit = await c2.api(
      "POST",
      "/api/approvals/verify",
      {
        token: approvalTokenS1,
        expect: {
          tenant: ap1.tenant.id,
          project: `stub:${stubId}`,
          purpose: "print.compose",
          content: bindingContent(ap1.binding),
        },
      },
      { origin: null, noCookie: true },
    );
    const ap2Res = await a2.api("POST", "/api/approvals", {
      stubId,
      purpose: "print.compose",
      expectedVersionId: v3Id,
    });
    const ap2 = ap2Res.json?.approval;
    const ap2Verify = ap2 && ap2Res.json?.token
      ? await c2.api(
          "POST",
          "/api/approvals/verify",
          {
            token: ap2Res.json.token,
            expect: {
              tenant: ap2.tenant.id,
              project: `stub:${stubId}`,
              purpose: "print.compose",
              content: bindingContent(ap2.binding),
            },
          },
          { origin: null, noCookie: true },
        )
      : { status: 0, json: null };
    const apListAfterFollowup = await a2.api("GET", `/api/approvals?project=stub:${stubId}`);
    check(
      "s2/followup-approval: server #1 approval becomes stale (403) while retained in history, and fresh v3 approval verifies active",
      staleVerifyAfterEdit.status === 403 &&
        staleVerifyAfterEdit.json?.reason === "stale" &&
        ap2Res.status === 200 &&
        ap2Res.json?.created === true &&
        ap2?.id !== ap1.id &&
        ap2?.binding?.versionId === v3Id &&
        ap2?.binding?.artHash === pngV3.sha &&
        ap2Verify.status === 200 &&
        ap2Verify.json?.ok === true &&
        apListAfterFollowup.json?.approvals?.length === 2 &&
        apListAfterFollowup.json?.approvals?.[0]?.status === "active" &&
        apListAfterFollowup.json?.approvals?.[1]?.approval?.id === ap1.id &&
        apListAfterFollowup.json?.approvals?.[1]?.status === "stale",
      `stale=${staleVerifyAfterEdit.status}/${staleVerifyAfterEdit.json?.reason} new=${ap2Res.status} verify=${ap2Verify.status}`,
    );

    // Explicit same-ID recreate of S_DEL with bumped incarnation=2 after restart
    const recreatedStub = makeFixtureStub({
      id: delStubId,
      title: "Recreated Independent Draft",
      venue: "New Venue",
      dateISO: "2026-12-01",
      facts: [],
      versions: [
        {
          id: `${delStubId}-fresh-v0`,
          edition: "minimal",
          art: { kind: "procedural", seed: 88, provenance: "simulated" },
          createdAt: "2026-10-12T00:15:00.000Z",
        },
      ],
      currentVersionId: `${delStubId}-fresh-v0`,
      updatedAt: baseTime, // intentionally older than deletion timestamp; incarnation=2 authorizes it
    });
    const recreateRes = await a2.api("POST", "/api/wall/sync", {
      stubs: [recreatedStub],
      deleted: [],
      expectedRevision: followupSync.json.revision,
      incarnations: { [delStubId]: 2 },
    });
    const recreatedOnServer = recreateRes.json?.stubs?.find((s) => s.id === delStubId);
    check(
      "s2/followup-reincarnation: explicit same-ID recreate with bumped incarnation=2 succeeds cleanly without old history",
      recreateRes.status === 200 &&
        recreateRes.json?.revision === followupSync.json.revision + 1 &&
        recreateRes.json?.incarnations?.[delStubId] === 2 &&
        !recreateRes.json?.deleted?.includes(delStubId) &&
        isDeepStrictEqual(
          recreatedOnServer?.versions?.map((v) => v.id),
          [`${delStubId}-fresh-v0`],
        ),
      `status=${recreateRes.status} inc=${recreateRes.json?.incarnations?.[delStubId]}`,
    );

    // Populate sanitized parity receipt (IDs, revisions, incarnations, hashes, counts only — zero PII/secrets/paths).
    Object.assign(parity, {
      accountId: accountAId,
      projectId: stubId,
      preRestart: {
        wallRevision: preWall.revision,
        incarnations: preWall.incarnations,
        deleted: preWall.deleted,
        versionIds: preS1.versions.map((v) => v.id),
        selectedVersionId: preS1.currentVersionId,
        correctionIds: preS1.corrections.map((c) => c.id),
        approvalId: ap1.id,
        approvalStatus: preApprovals.approvals[0].status,
        approvalBinding: ap1.binding,
        orderId: ord1.json.order.id,
        orderCount: preOrders.orders.length,
        eventCount: preEvents.events.length,
        artDigests: { v1: pngV1.sha, v2: pngV2.sha },
      },
      postRestart: {
        wallRevision: postWall.revision,
        incarnations: postWall.incarnations,
        deleted: postWall.deleted,
        versionIds: postS1.versions.map((v) => v.id),
        selectedVersionId: postS1.currentVersionId,
        correctionIds: postS1.corrections.map((c) => c.id),
        approvalId: postApprovals.approvals[0].approval.id,
        approvalStatus: postApprovals.approvals[0].status,
        approvalBinding: postApprovals.approvals[0].approval.binding,
        orderId: postOrdersRes.json.orders[0].id,
        orderCount: postOrdersRes.json.orders.length,
        eventCount: postEventsRes.json.events.length,
        artDigests: { v1: sha256(v1AfterBytes), v2: sha256(v2AfterBytes) },
      },
      postFollowup: {
        wallRevision: recreateRes.json.revision,
        incarnations: recreateRes.json.incarnations,
        versionIds: s1AfterFollowup.versions.map((v) => v.id),
        selectedVersionId: s1AfterFollowup.currentVersionId,
        approvalHistoryCount: apListAfterFollowup.json.approvals.length,
        activeApprovalId: ap2.id,
        supersededApprovalId: ap1.id,
        artV3Digest: sha256(v3FileBytes),
      },
      diskBetweenRestarts: diskFacts,
    });

    // =========================================================================
    // PHASE 5: Network isolation & evidence privacy hygiene
    // =========================================================================
    const allNetLines = existsSync(netLog) ? readFileSync(netLog, "utf8").split("\n").filter(Boolean) : [];
    blockedNetwork = allNetLines.slice(initialNetLogLines);
    check(
      "network: zero outbound network requests attempted across both servers",
      blockedNetwork.length === 0,
      blockedNetwork.join("; "),
    );

    const sensitiveInApi = [
      keys.contextSecret,
      keys.approvalKey,
      keys.orderAuthKey,
      keys.orderAuthConsumerKey,
      "FIXTURE-ONLY",
      "__ticketstubKeyringFallback",
      "__ticketstubContextKey",
      ...capturedCookies,
    ];
    const joinedResponses = capturedResponses.join("\n");
    const apiLeaks = sensitiveInApi.filter((s) => s && joinedResponses.includes(s));

    const sensitiveInEvidence = [
      ...sensitiveInApi,
      emailA,
      emailB,
      approvalTokenS1,
      contextTokenS1,
      ap2Res.json?.token,
      workDir,
      ROOT,
      evidenceDir,
    ].filter(Boolean);
    const previewEvidence = JSON.stringify({ parity, servers, checks });
    const hasUserPath = /\/(?:home|Users)\/|[A-Za-z]:\\Users\\/.test(previewEvidence);
    const evidenceLeaks = sensitiveInEvidence.filter((s) => previewEvidence.includes(s));
    check(
      "hygiene: API responses and structured evidence leak zero emails, cookies, tokens, signing keys or host paths",
      apiLeaks.length === 0 && evidenceLeaks.length === 0 && !hasUserPath,
      `apiLeaks=${apiLeaks.length} evidenceLeaks=${evidenceLeaks.length} hasUserPath=${hasUserPath}`,
    );
  } catch (e) {
    check("lifecycle verifier completed without uncaught error", false, e instanceof Error ? e.message : String(e));
  } finally {
    if (server1) await stopServer(server1).catch(() => {});
    if (server2) await stopServer(server2).catch(() => {});
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* best-effort temp cleanup */
    }
    const exitCode = failed === 0 && passed > 0 ? 0 : 1;
    const resultDoc = {
      suite: "lifecycle",
      mode: "fixture",
      ok: exitCode === 0,
      exitCode,
      counts: { passed, failed, skipped: 0 },
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      gitSha: git("rev-parse", "HEAD"),
      node: process.version,
      servers,
      parity,
      blockedNetwork,
      checks,
    };
    writeFileSync(join(evidenceDir, "result.json"), JSON.stringify(resultDoc, null, 2) + "\n");
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(exitCode);
  }
}

main();
