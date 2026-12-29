import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "next/link" || specifier === "next/navigation") return nextResolve(`${specifier}.js`, context);
    if (specifier.endsWith(".css")) return { url: "data:text/javascript,export default {}", shortCircuit: true };
    const candidates = specifier.startsWith("@/")
      ? [new URL(`../src/${specifier.slice(2)}`, import.meta.url)]
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:")
        ? [new URL(specifier, context.parentURL)]
        : [];
    for (const base of candidates) {
      for (const ext of ["", ".ts", ".tsx", ".mjs", "/index.ts"]) {
        const u = new URL(`${base.href}${ext}`);
        if (statSync(fileURLToPath(u), { throwIfNoEntry: false })?.isFile()) return { url: u.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");

const savedEnv = { ...process.env };
const dir = mkdtempSync(join(tmpdir(), "ticketstub-versions-refs-"));
for (const k of Object.keys(process.env)) {
  if (/^(?:CONTEXT_|TICKETSTUB_|ADMIN_EMAILS|OPENAI_|ANTHROPIC_|OPENROUTER_|GEMINI_|GOOGLE_AI_|BRAVE_)/.test(k)) delete process.env[k];
}
Object.assign(process.env, {
  NODE_ENV: "test",
  TICKETSTUB_RUNTIME_MODE: "demo",
  TICKETSTUB_DB: join(dir, "app.sqlite"),
  TICKETSTUB_FILES: join(dir, "files"),
  CONTEXT_SECRET: "versions-refs-integration-test-key-32-chars",
  ADMIN_EMAILS: "",
});

const { getStorage } = await import("../src/server/index.ts");
const { hashToken } = await import("../src/server/crypto.ts");
const { GET: GET_FILE } = await import("../src/app/api/files/[name]/route.ts");
const { POST: POST_WALL_SYNC } = await import("../src/app/api/wall/sync/route.ts");
const { POST: POST_SHARE } = await import("../src/app/api/share/route.ts");
const { POST: POST_REVOKE_SHARE } = await import("../src/app/api/share/revoke/route.ts");
const { POST: POST_CREATIVE } = await import("../src/app/api/creative/route.ts");

const retention = await import("../src/customer/studio/versions/retention.ts");
const versions = await import("../src/customer/studio/versions/versions.ts");
const { VersionsPanel } = await import("../src/customer/studio/versions/VersionsPanel.tsx");

const storage = getStorage();
const ORIGIN = "http://127.0.0.1:3000";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHhgCAh6X4CYAAAAASUVORK5CYII=",
  "base64",
);
const dataUrlFor = (buf) => `data:image/png;base64,${buf.toString("base64")}`;
const shaOf = (buf) => createHash("sha256").update(buf).digest("hex");

function apiReq(path, method, body, cookieHeader) {
  const headers = new Headers({ origin: ORIGIN });
  if (cookieHeader) headers.set("cookie", cookieHeader);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function makeAccount() {
  const now = Date.now();
  const acc = await storage.findOrCreateAccount(`acc-${randomUUID()}@example.com`, now);
  const raw = randomBytes(24).toString("base64url");
  await storage.createSession(hashToken(raw), acc.id, now, now + 3600_000);
  return { account: acc, cookieHeader: `ts_session=${raw}` };
}

function makeStub(id, v0Data, v1Data) {
  return {
    id,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: 1000,
    event: {
      type: "concert",
      title: "Integration Stub",
      venue: "Hall A",
      dateISO: "2026-10-12",
      facts: [{ id: "venue", label: "Hall A", value: "Hall A", source: "page", confidence: 0.95, provenance: "live", kept: true }],
    },
    versions: [
      { id: `${id}-v0`, edition: "researched", art: { kind: "image", src: v0Data, seed: 10, provenance: "live" }, createdAt: "2026-10-01T00:01:00.000Z" },
      { id: `${id}-v1`, parentId: `${id}-v0`, edition: "letterpress", art: { kind: "image", src: v1Data, seed: 20, provenance: "live" }, createdAt: "2026-10-01T00:02:00.000Z" },
    ],
    currentVersionId: `${id}-v1`,
    personal: { titleFont: 0, titleColor: "", foilTitle: false, hiddenFields: [], friends: [] },
    material: "card",
    finish: "matte",
    torn: false,
    wallAngle: 0,
    photos: [],
  };
}

/** Routes client fetch calls directly to the real Next.js API route handlers with the caller's cookie. */
function routeFetch(cookieHeader) {
  return async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    if (path === "/api/wall/sync" && method === "POST") {
      return POST_WALL_SYNC(apiReq(path, method, body, cookieHeader));
    }
    if (path === "/api/creative" && method === "POST") {
      return POST_CREATIVE(apiReq(path, method, body, cookieHeader));
    }
    const fm = /^\/api\/files\/([^/?#]+)$/.exec(path);
    if (fm && method === "GET") {
      return GET_FILE(apiReq(path, method, undefined, cookieHeader), { params: Promise.resolve({ name: fm[1] }) });
    }
    return new Response("not found", { status: 404 });
  };
}

beforeEach(() => {
  retention.forgetArtifactRefs();
});

after(() => {
  storage.db.close();
  process.env = savedEnv;
  rmSync(dir, { recursive: true, force: true });
});

test("real /api/wall/sync + /api/files/[name]: owner hydrates pruned inline art; stranger and deleted/revoked refs are refused", async () => {
  const owner = await makeAccount();
  const stranger = await makeAccount();
  const stubId = `rt-${randomUUID()}`;
  const v0Data = dataUrlFor(PNG_1X1);
  const v1Data = dataUrlFor(PNG_2X2);
  const localFull = makeStub(stubId, v0Data, v1Data);

  // 1. Owner syncs stub to server -> server externalizes inline data: art to /api/files/<sha256>.png
  const syncRes = await POST_WALL_SYNC(apiReq("/api/wall/sync", "POST", { stubs: [localFull], deleted: [] }, owner.cookieHeader));
  assert.equal(syncRes.status, 200);
  const serverStub = (await syncRes.json()).stubs.find((s) => s.id === stubId);
  assert.equal(serverStub.versions[0].art.src, `/api/files/${shaOf(PNG_1X1)}.png`);

  // 2. Local device prunes v0 under storage pressure (forget in-memory cache to emulate reload)
  const pruned = retention.releaseOldest([localFull], 1)[0];
  assert.equal(retention.artUnavailable(pruned.versions[0].art), true);
  assert.equal(pruned.versions[0].art.src, undefined);
  retention.forgetArtifactRefs();

  // 3. Owner resolves pruned v0 from real /api/wall/sync + GET /api/files/[name]
  const ownerResolved = await retention.resolveStubVersionArtifacts(pruned, {
    signedIn: true,
    fetchImpl: routeFetch(owner.cookieHeader),
  });
  assert.equal(ownerResolved[`${stubId}-v0`].status, "resolved");
  assert.equal(ownerResolved[`${stubId}-v0`].src, v0Data);
  const view = retention.applyResolvedArtifacts(pruned, ownerResolved);
  assert.equal(view.currentVersionId, `${stubId}-v1`, "never alters selected version");
  assert.equal(view.versions[0].art.src, v0Data);

  // 4. Stranger cannot access owner's wall or /api/files ref (404 missing/not authorized, zero leakage)
  retention.forgetArtifactRefs();
  const strangerResolved = await retention.resolveStubVersionArtifacts(serverStub, {
    signedIn: true,
    fetchImpl: routeFetch(stranger.cookieHeader),
  });
  assert.equal(strangerResolved[`${stubId}-v0`].status, "missing");
  assert.equal(strangerResolved[`${stubId}-v0`].src, undefined);
  assert.equal(strangerResolved[`${stubId}-v1`].status, "missing");

  // 5. Unconfigured /api/creative fails closed (503) without inventing or leaking art
  const creativeAttempt = await POST_CREATIVE(
    apiReq("/api/creative", "POST", { projectId: stubId, operation: "list", actionId: randomUUID(), payload: { brief_id: `brief-${stubId}` } }, owner.cookieHeader),
  );
  assert.equal(creativeAttempt.status, 503);

  // 6. After owner tombstones the stub on the server wall, GET /api/files/[name] is refused (404 -> missing)
  const delRes = await POST_WALL_SYNC(apiReq("/api/wall/sync", "POST", { stubs: [], deleted: [stubId] }, owner.cookieHeader));
  assert.equal(delRes.status, 200);
  const afterDelete = await retention.resolveStubVersionArtifacts(serverStub, {
    signedIn: true,
    fetchImpl: routeFetch(owner.cookieHeader),
  });
  assert.equal(afterDelete[`${stubId}-v0`].status, "missing");
  assert.equal(afterDelete[`${stubId}-v0`].src, undefined);
});

test("real /api/share + /api/share/revoke: guest-shared /api/files ref works while active and refuses once revoked", async () => {
  const guestCookie = "ts_device=guest_versions_ref_test_01";
  const stubId = `gshare-${randomUUID()}`;
  const v0Data = dataUrlFor(PNG_1X1);
  const v1Data = dataUrlFor(PNG_2X2);
  const localFull = makeStub(stubId, v0Data, v1Data);

  const shareRes = await POST_SHARE(apiReq("/api/share", "POST", { stub: localFull }, guestCookie));
  assert.equal(shareRes.status, 200);
  const { token } = await shareRes.json();
  const sharedStub = await storage.getShare(token);
  assert.ok(sharedStub);

  // Active share: /api/files ref resolves cleanly for viewer
  const activeRes = await retention.resolveStubVersionArtifacts(sharedStub, {
    signedIn: false,
    fetchImpl: routeFetch(undefined),
  });
  assert.equal(activeRes[`${stubId}-v0`].status, "resolved");
  assert.equal(activeRes[`${stubId}-v0`].src, v0Data);

  // Revoke share -> GET /api/files returns 404 and resolver refuses with status "missing"
  const revRes = await POST_REVOKE_SHARE(apiReq("/api/share/revoke", "POST", { stubId }, guestCookie));
  assert.equal(revRes.status, 200);
  const revokedRes = await retention.resolveStubVersionArtifacts(sharedStub, {
    signedIn: false,
    fetchImpl: routeFetch(undefined),
  });
  assert.equal(revokedRes[`${stubId}-v0`].status, "missing");
  assert.equal(revokedRes[`${stubId}-v0`].src, undefined);
});

test("VersionsPanel SSR renders unavailable art honestly and preserves version selection/comparison markup", () => {
  const s = retention.releaseOldest([makeStub("ssr-stub", dataUrlFor(PNG_1X1), dataUrlFor(PNG_2X2))], 1)[0];
  const html = renderToStaticMarkup(
    React.createElement(VersionsPanel, {
      stub: s,
      onChange: () => {},
      layout: "side",
      resolutions: {},
      retryArtifacts: () => {},
    }),
  );
  assert.match(html, /Selected for print/);
  assert.match(html, new RegExp(`#${versions.versionHash(s.versions[1])}`));
  assert.match(html, /Design versions, newest first/);
  assert.match(html, /Generated art, image not kept on this device \(sample shown\)/);
  assert.match(html, /Art unavailable/);
});

test("a recovered candidate cannot replace the current inline image with a sample", async () => {
  const { previewEdition, setEdition } = await import("../src/customer/studio/editor/ops.ts");
  const src = dataUrlFor(PNG_1X1);
  const full = makeStub("recovered", src, src);
  full.versions[0].art.seed = full.versions[1].art.seed;
  const input = retention.releaseOldest([full], 1)[0];
  const snapshot = structuredClone(input);
  const resolutions = await retention.resolveStubVersionArtifacts(input, {
    fetchImpl: async () => new Response(PNG_1X1, { headers: { "content-type": "image/png" } }),
  });
  assert.equal(resolutions["recovered-v0"].src, src);
  assert.equal(input.versions[0].art.unavailable, true);
  for (const switchStyle of [previewEdition, setEdition]) {
    const next = switchStyle(input, "researched", resolutions);
    const selected = next.versions.find((v) => v.id === next.currentVersionId);
    assert.equal(selected.edition, "researched");
    assert.deepEqual(selected.art, full.versions[1].art);
    assert.deepEqual(next.versions.slice(0, 2), snapshot.versions);
  }
  assert.deepEqual(input, snapshot);
});

test("version IDs stay tied to saved art through verification and revalidation", () => {
  const src = `/api/files/${shaOf(PNG_1X1)}.png`;
  const stub = makeStub("stable", src, src);
  const [parent, selected] = stub.versions.map(versions.versionHash);
  const verified = Object.fromEntries(stub.versions.map(({ id }) => [
    id, { stubId: stub.id, versionId: id, status: "resolved", src: dataUrlFor(PNG_1X1) },
  ]));
  for (const resolutions of [{}, verified, {}]) {
    const html = renderToStaticMarkup(React.createElement(VersionsPanel, {
      stub, resolutions, layout: "side", onChange() {}, retryArtifacts() {},
    }));
    assert.equal(html.split(`#${selected}`).length - 1, 2);
    assert.ok(html.includes(`Made from #${parent}`));
    assert.ok(html.includes(`Select version ${parent}`));
    assert.ok(html.includes(`Compare version ${selected}`));
    assert.equal(html.includes("Art unavailable"), resolutions !== verified);
  }
});

// Mount the hook and inspect the panel's React elements without rendering the desk controls.
async function mountHistory(t, stub = makeStub("history", `/api/files/${shaOf(PNG_1X1)}.png`, dataUrlFor(PNG_2X2)), pageSize) {
  const { createRoot } = await import("react-dom/client");
  const { useArtifactResolutions } = await import("../src/customer/studio/versions/useArtifactResolutions.ts");
  const { refreshAccount } = await import("../src/customer/account/useAccount.ts");
  const { api } = await import("../src/customer/account/api.ts");
  const requests = [];
  let accountId = "a";
  t.mock.method(api, "me", async () => ({ id: accountId }));
  t.mock.method(globalThis, "fetch", (url, { signal }) => new Promise((resolve) => {
    requests.push({ signal, succeed: () => resolve(new Response(PNG_1X1, { headers: { "content-type": "image/png" } })),
      refuse: () => resolve(new Response(null, { status: 403 })) });
  }));
  await refreshAccount();
  globalThis.window = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot({ nodeType: 1, tagName: "DIV", addEventListener() {}, ownerDocument: new EventTarget() });
  t.after(async () => {
    await React.act(async () => root.unmount());
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    return React.isValidElement(node) ? [node.props, ...elements(node.props.children)] : [];
  }
  const history = { requests, switchTo: (id) => React.act(async () => { accountId = id; await refreshAccount(); }) };
  function Probe() {
    const [current, onChange] = React.useState(stub);
    const lookup = useArtifactResolutions(current);
    const props = elements(VersionsPanel({ stub: current, onChange, layout: "side", pageSize, ...lookup }));
    history.summary = props.find((p) => p["data-version-page-summary"]);
    history.jump = props.find((p) => p.children === "Jump to selected")?.onClick;
    history.select = props.find((p) => p["aria-label"]?.startsWith("Select version "))?.onClick;
    history.message = props.find((p) => p["data-announce"] === "change").children;
    history.setStub = onChange;
    history.retry = lookup.retryArtifacts;
    history.resolutions = lookup.resolutions;
    history.result = lookup.resolutions["history-v0"];
    return null;
  }
  await React.act(async () => root.render(React.createElement(Probe)));
  return history;
}

test("history growth retains verified art and resolves only new or changed versions", async (t) => {
  const src = `/api/files/${shaOf(PNG_1X1)}.png`;
  const stub = makeStub("history", src, dataUrlFor(PNG_2X2));
  const h = await mountHistory(t, stub);
  await React.act(async () => h.requests[0].succeed());
  assert.equal(h.result.status, "resolved");
  const added = { ...stub.versions[0], id: "new-version" };
  await React.act(async () => h.setStub({ ...stub, versions: [...stub.versions, added] }));
  assert.equal(h.result.status, "resolved");
  assert.equal(h.requests.length, 2);
  await React.act(async () => h.requests[1].refuse());
  assert.equal(h.result.status, "resolved");
  assert.equal(h.resolutions[added.id].status, "forbidden");
  const changed = { ...stub.versions[0], art: { ...stub.versions[0].art, seed: 99 } };
  await React.act(async () => h.setStub({ ...stub, versions: [changed, stub.versions[1], added] }));
  assert.equal(h.result, undefined);
  assert.equal(h.resolutions[added.id].status, "forbidden");
  assert.equal(h.requests.length, 3);
  await React.act(async () => h.requests[2].succeed());
  await React.act(async () => h.retry());
  assert.equal(h.result, undefined);
  assert.equal(h.requests.length, 5);
});

test("signed-in account changes cancel pending verification and discard completed artwork", async (t) => {
  const h = await mountHistory(t);
  await h.switchTo("b");
  assert.equal(h.requests[0].signal.aborted, true);
  assert.equal(h.requests.length, 2);
  await React.act(async () => h.requests[0].succeed());
  assert.equal(h.result, undefined);
  await React.act(async () => h.requests[1].succeed());
  assert.equal(h.result.status, "resolved");
  await h.switchTo("c");
  assert.equal(h.result, undefined);
  assert.equal(h.requests.length, 3);
  await React.act(async () => h.requests[2].refuse());
  assert.equal(h.result.status, "forbidden");
});

test("returning to an account waits for fresh verification before showing or reusing artwork", async (t) => {
  const { setEdition } = await import("../src/customer/studio/editor/ops.ts");
  const src = `/api/files/${shaOf(PNG_1X1)}.png`;
  const stub = makeStub("history", src, src);
  stub.versions[0].art.seed = stub.versions[1].art.seed;
  const h = await mountHistory(t, stub);
  const selected = () => setEdition(stub, "researched", h.resolutions).currentVersionId;
  const [firstCandidate, firstCurrent] = h.requests;
  await React.act(async () => { firstCandidate.succeed(); firstCurrent.succeed(); });
  assert.equal(h.result.status, "resolved");
  assert.equal(selected(), "history-v0");

  await h.switchTo("b");
  await h.switchTo("a");
  assert.equal(h.requests.length, 6);
  const [, , lateCandidate, lateCurrent, freshCandidate, freshCurrent] = h.requests;
  assert.equal(lateCandidate.signal.aborted, true);
  assert.equal(lateCurrent.signal.aborted, true);
  assert.equal(h.result, undefined);
  assert.notEqual(selected(), "history-v0");
  await React.act(async () => { lateCandidate.succeed(); lateCurrent.succeed(); });
  assert.equal(h.result, undefined);
  await React.act(async () => { freshCandidate.refuse(); freshCurrent.refuse(); });
  assert.equal(h.result.status, "forbidden");
  assert.notEqual(selected(), "history-v0");
});

test("reopening phone Versions rechecks guest artwork before display and edition reuse", async (t) => {
  const { JSDOM } = await import("jsdom");
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
  const { Editor } = await import("../src/customer/studio/editor/Editor.tsx");
  const { getStub, WALL_STORAGE_KEY } = await import("../src/customer/studio/store.ts");
  const { currentVersion } = await import("../src/customer/studio/types.ts");
  const { refreshAccount } = await import("../src/customer/account/useAccount.ts");
  const { api } = await import("../src/customer/account/api.ts");
  t.mock.method(api, "me", async () => null);
  await refreshAccount();

  const dom = new JSDOM('<div id="content"><div id="root"></div></div>', {
    url: "https://example.com", pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document, localStorage } = window;
  window.matchMedia = () => Object.assign(new window.EventTarget(), { matches: false });
  const globals = {
    window, document, localStorage, Event: window.Event, Element: window.Element,
    HTMLElement: window.HTMLElement, SVGElement: window.SVGElement, HTMLAreaElement: window.HTMLAreaElement,
    HTMLButtonElement: window.HTMLButtonElement,
    CSS: { escape: String }, ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
  };
  const originals = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) {
      if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
      else delete globalThis[key];
    }
  });

  const inline = dataUrlFor(PNG_1X1);
  const ref = `/api/files/${shaOf(PNG_1X1)}.png`;
  const stub = makeStub("phone-history", ref, inline);
  stub.versions[0].art.seed = stub.versions[1].art.seed;
  localStorage.setItem(WALL_STORAGE_KEY, JSON.stringify([stub]));

  const requests = [];
  t.mock.method(globalThis, "fetch", (url) => {
    assert.equal(url, ref);
    return new Promise((resolve) => requests.push(resolve));
  });
  await React.act(async () => root.render(React.createElement(AppRouterContext.Provider, {
    value: { push() {}, prefetch() {} },
  }, React.createElement(Editor, { id: stub.id }))));
  const openButton = [...document.querySelectorAll("button")].find((button) => button.textContent.trim().startsWith("Versions"));
  const dialog = () => document.querySelector('[role="dialog"]');
  const status = (value) => dialog().querySelector(`[data-artifact-status="${value}"]`);
  const click = (button) => React.act(async () => button.click());

  await click(openButton);
  const firstOpening = requests.length;
  await React.act(async () => requests.at(-1)(new Response(PNG_1X1, { headers: { "content-type": "image/png" } })));
  assert.ok(status("resolved"));
  await click(dialog().querySelector('[aria-label="Close Versions"]'));
  assert.equal(dialog(), null);
  assert.equal(requests.length, firstOpening);

  await click(openButton);
  assert.equal(requests.length, firstOpening + 1, "opening Versions again must verify the server image again");
  assert.equal(status("resolved"), null);
  await React.act(async () => requests.at(-1)(new Response(null, { status: 404 })));
  assert.ok(status("missing")?.hasAttribute("data-sample"));
  await click(dialog().querySelector('[aria-label="Close Versions"]'));
  await click(document.querySelector('[aria-label="Researched style"]'));
  const selected = currentVersion(getStub(stub.id));
  assert.equal(selected.edition, "researched");
  assert.notEqual(selected.id, stub.versions[0].id);
  assert.equal(selected.art.src, inline);
});

test("selecting during verification announces the latest artwork result", async (t) => {
  const h = await mountHistory(t);
  await React.act(async () => h.select());
  assert.match(h.message, /checking|verifying/i);
  assert.doesNotMatch(h.message, /not kept/);
  await React.act(async () => h.requests[0].succeed());
  assert.match(h.message, /^Selected #/);
  assert.doesNotMatch(h.message, /sample|checking|verifying/i);
  await h.switchTo("b");
  await React.act(async () => h.requests[1].refuse());
  assert.match(h.message, /refused.*sample/);
});

test("jumping during artwork verification announces the saved ID and focuses the page summary once", async (t) => {
  const stub = makeStub("history", `/api/files/${shaOf(PNG_1X1)}.png`, dataUrlFor(PNG_2X2));
  stub.currentVersionId = stub.versions[0].id;
  const hash = versions.versionHash(stub.versions[0]);
  const h = await mountHistory(t, stub, 1);
  const focus = t.mock.fn();
  assert.equal(h.summary.tabIndex, -1);
  h.summary.ref.current = { focus };
  await React.act(async () => h.jump());
  assert.equal(focus.mock.callCount(), 1);
  assert.equal(h.message, `Jumped to page 2, showing selected version #${hash}.`);
  await React.act(async () => h.requests[0].succeed());
  assert.equal(h.result.status, "resolved");
  assert.equal(focus.mock.callCount(), 1);
  assert.equal(h.message, `Jumped to page 2, showing selected version #${hash}.`);
});
