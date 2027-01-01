import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import "./analytics-hooks.mjs";

// The real GA4 adapter and consent store in a fake browser: what is injected, pushed to the dataLayer
// and written to cookies before and after consent, on reload, on withdrawal and when the tag is blocked.
// No network: the "script" is an object the test loads or fails by hand.

const SEEDS = ["SEEDTOKEN7f3a", "SEEDQUERY19c", "Jane Doe", "jane.doe@example.com", "SEEDTITLE88", "SEEDHASH0a1", "private_name_123"];
const HREF = "https://getticketstub.example/s/SEEDTOKEN7f3a?from=SEEDTOKEN7f3a&to=Jane%20Doe&utm_campaign=private_name_123#SEEDHASH0a1";

/** A cookie jar with document.cookie semantics: "a=1; b=2" on read, one Set-Cookie per write. */
function cookieJar() {
  const jar = new Map();
  const writes = [];
  return {
    jar, writes,
    get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join("; "); },
    set cookie(line) {
      writes.push(line);
      const [pair, ...attrs] = line.split(";").map((s) => s.trim());
      const [k, v] = pair.split("=");
      if (attrs.some((a) => /^max-age=0$/i.test(a))) jar.delete(k);
      else jar.set(k, v);
    },
  };
}

let consentModule = null;

function fakeBrowser(storage = new Map()) {
  const listeners = new Map();
  const scripts = [];
  const cookies = cookieJar();
  const document = {
    title: "SEEDTITLE88 · Jane Doe's stub",
    referrer: "https://mail.example.com/inbox/SEEDTOKEN7f3a?to=jane.doe@example.com",
    get cookie() { return cookies.cookie; },
    set cookie(v) { cookies.cookie = v; },
    activeElement: null,
    createElement(tag) {
      assert.equal(tag, "script");
      const el = { tagName: "SCRIPT", dataset: {}, async: false, src: "", onload: null, onerror: null, removed: false };
      el.remove = () => { el.removed = true; };
      return el;
    },
    head: { appendChild(el) { scripts.push(el); return el; } },
  };
  const url = new URL(HREF);
  const window = {
    document,
    location: { href: HREF, origin: url.origin, hostname: url.hostname, pathname: url.pathname, search: url.search, hash: url.hash },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    addEventListener(type, fn) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(e) { listeners.get(e.type)?.forEach((fn) => fn(e)); return true; },
  };
  globalThis.window = window;
  globalThis.document = document;
  consentModule?.resetConsentForTests(); // a new page load has no in-memory answer
  return { window, document, scripts, cookies, storage, listeners };
}

const flush = () => new Promise((r) => setImmediate(r));
const CONFIG = { measurementId: "G-TEST000000", environment: "preview", runtimeMode: "demo", debug: false };

// Modules read `window` lazily, so one import serves every fake browser.
fakeBrowser();
const runtime = await import("../src/customer/analytics/runtime.ts");
const consent = await import("../src/customer/analytics/consent.ts");
consentModule = consent;
const gtag = await import("../src/customer/analytics/gtag.ts");
const { EVENTS, INTERNAL_EVENTS } = await import("../src/customer/analytics/catalog.ts");
const { track } = await import("../src/customer/analytics/track.ts");

/** dataLayer entries: gtag commands (Arguments objects) as plain arrays, GTM pushes as they are. */
const layer = (w) => (w.dataLayer ?? []).map((a) => (Object.prototype.toString.call(a) === "[object Arguments]" ? Array.from(a) : a));
const isEvent = (a) => typeof a.event === "string" && a.event !== "gtm.js";
/** Event pushes as [ "event", name, params ]. */
const events = (w) => layer(w).filter(isEvent).map(({ event, ...params }) => ["event", event, params]);
/** The push the container's Google tag reads its settings from. */
const pagePush = (w) => layer(w).find((a) => "cookie_flags" in a);

/** What the Analytics component does on mount: configure, read the choice, follow it. */
function boot(b, config = CONFIG) {
  runtime.resetAnalyticsForTests();
  runtime.configureAnalytics({ config });
  runtime.updateConsent(consent.readConsent());
  const unsubscribe = consent.subscribeConsent(runtime.updateConsent);
  runtime.recordPageView(b.window.location.pathname, b.window.location.search);
  return unsubscribe;
}

function assertNoSeeds(b) {
  const everything = JSON.stringify({ layer: layer(b.window), scripts: b.scripts.map((s) => s.src), cookies: b.cookies.writes });
  for (const seed of SEEDS) assert.ok(!everything.includes(seed), `leaked ${seed}`);
}

let unsubscribe = () => {};
beforeEach(() => unsubscribe());

describe("before consent", () => {
  test("no script, no dataLayer, no cookie, even with events and navigations", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    track("intake_submit", { entry: "home", input_source: "link", result: "accepted" });
    runtime.recordPageView("/new", "?url=SEEDQUERY19c");
    await flush();
    assert.equal(b.scripts.length, 0);
    assert.equal(b.window.dataLayer, undefined);
    assert.equal(b.window.gtag, undefined);
    assert.equal(b.cookies.writes.length, 0);
  });

  test("an unconfigured deployment never injects anything, whatever the stored choice", async () => {
    const b = fakeBrowser(new Map([[consent.CONSENT_KEY, JSON.stringify({ v: 1, decision: "granted" })]]));
    unsubscribe = boot(b, null);
    track("tear_start");
    await flush();
    assert.equal(b.scripts.length, 0);
    assert.equal(b.window.dataLayer, undefined);
  });
});

describe("accept", () => {
  test("injects gtm.js once, after consent defaults with ads off and the sanitized page", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    track("intake_submit", { entry: "home", input_source: "link", result: "accepted" }); // before consent: gone
    consent.setConsent("granted");
    assert.equal(b.scripts.length, 1);
    const [script] = b.scripts;
    assert.equal(script.src, "https://www.googletagmanager.com/gtm.js?id=GTM-MZ34PVPW");
    assert.equal(script.async, true);

    const l = layer(b.window);
    const consentDefault = l.find((a) => a[0] === "consent" && a[1] === "default")[2];
    assert.equal(consentDefault.analytics_storage, "granted");
    assert.equal(consentDefault.ad_storage, "denied");
    assert.equal(consentDefault.ad_user_data, "denied");
    assert.equal(consentDefault.ad_personalization, "denied");
    assert.deepEqual(pagePush(b.window), {
      page_location: "https://getticketstub.example/s/:token",
      page_referrer: "https://mail.example.com/",
      page_title: "Share page",
      cookie_flags: "SameSite=Lax;Secure",
      debug_mode: undefined,
    });
    // GTM reads the queue in order: consent, then the page, then the start event.
    const start = l.findIndex((a) => a.event === "gtm.js");
    assert.equal(typeof l[start]["gtm.start"], "number");
    assert.equal(l.findIndex((a) => a[0] === "consent"), 0);
    assert.ok(l.findIndex((a) => "cookie_flags" in a) < start);
    assert.ok(!l.some((a) => a[0] === "config" || a[0] === "js"), "the container configures GA, not the page");
    assert.deepEqual(events(b.window), []); // nothing until the tag has loaded

    script.onload();
    await flush();
    const ev = events(b.window);
    assert.deepEqual(ev.map((a) => a[1]), ["page_view"]); // the current page; the earlier intake is not replayed
    assert.equal(ev[0][2].page_location, "https://getticketstub.example/s/:token");

    // page views also update the tag-wide page so gtag's own hits never fall back to document.location
    const sets = layer(b.window).filter((a) => a[0] === "set" && typeof a[1] === "object");
    assert.ok(sets.length >= 1);
    assert.ok(sets.every((a) => a[1].page_location?.startsWith("https://getticketstub.example/")));

    runtime.recordPageView("/studio/SEEDTOKEN7f3a");
    track("studio_open", { status: "ready", device: "phone" });
    track("add_to_cart", { currency: "USD", value: 49, item_id: "print_matte_classic", quantity: 1, context: "checkout" });
    const last = events(b.window).at(-1)[2];
    assert.deepEqual(last.items, [{ item_id: "print_matte_classic", item_category: "print", item_variant: "matte_classic", quantity: 1 }]);
    assert.equal(last.capability, "sandbox");
    assert.equal(last.item_id, undefined);
    assertNoSeeds(b);
  });

  test("debug mode only when configured for DebugView", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b, { ...CONFIG, debug: true });
    consent.setConsent("granted");
    assert.equal(pagePush(b.window).debug_mode, true);
    b.scripts[0].onload();
    await flush();
    assert.equal(events(b.window)[0][2].debug_mode, true);
  });

  test("an event never inherits parameters or items from the one before it", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    b.scripts[0].onload();
    await flush();
    const from = b.window.dataLayer.length;
    track("add_to_cart", { currency: "USD", value: 49, item_id: "print_matte_classic", quantity: 2, context: "checkout" });
    track("begin_checkout", { currency: "USD", value: 49, item_id: "print_matte_classic", item_count: 1, context: "cart" });
    track("tear_start");
    // What GTM's data layer holds at each event: objects and arrays merge, everything else (undefined too) replaces.
    const merge = (into, value) => {
      for (const [k, v] of Object.entries(value)) {
        if (Array.isArray(v)) merge((into[k] = Array.isArray(into[k]) ? into[k] : []), v);
        else if (v && typeof v === "object") merge((into[k] = into[k] && typeof into[k] === "object" ? into[k] : {}), v);
        else into[k] = v;
      }
      return into;
    };
    const model = {};
    const seen = [];
    for (const entry of b.window.dataLayer.slice(from)) {
      merge(model, entry);
      if (entry.event) seen.push(structuredClone(model));
    }
    assert.deepEqual(seen.map((s) => s.event), ["add_to_cart", "begin_checkout", "tear_start"]);
    assert.equal(seen[0].items[0].quantity, 2);
    assert.deepEqual(seen[1].items, [{ item_id: "print_matte_classic", item_category: "print", item_variant: "matte_classic" }]);
    assert.equal(seen[1].item_count, 1);
    for (const key of ["currency", "value", "context", "capability", "item_count", "items"]) assert.equal(seen[2][key], undefined, key);
    // Every key the catalog can send is present on every event push.
    const keys = Object.values({ ...EVENTS, ...INTERNAL_EVENTS }).flatMap((spec) => Object.keys(spec.params));
    for (const [, name, params] of events(b.window)) for (const key of [...keys, "items", "debug_mode"]) assert.ok(key in params, `${name} sets ${key}`);
  });

  test("the choice survives a reload: the next page load starts the tag without asking", async () => {
    const storage = new Map();
    let b = fakeBrowser(storage);
    unsubscribe = boot(b);
    consent.setConsent("granted");
    unsubscribe();
    assert.equal(consent.readConsent(), "granted");

    b = fakeBrowser(storage); // reload: fresh window, same storage
    // The real mount order: configure and the remembered grant first, the page-view observer after.
    runtime.resetAnalyticsForTests();
    runtime.configureAnalytics({ config: CONFIG });
    runtime.updateConsent(consent.readConsent());
    unsubscribe = consent.subscribeConsent(runtime.updateConsent);
    assert.equal(b.scripts.length, 0, "no tag before a sanitized page is known");
    assert.equal(b.window.dataLayer, undefined);
    runtime.recordPageView(b.window.location.pathname, b.window.location.search);
    assert.equal(b.scripts.length, 1);
    const cfg = pagePush(b.window);
    assert.equal(cfg.page_location, "https://getticketstub.example/s/:token");
    assert.equal(cfg.page_title, "Share page");
    assert.equal(cfg.page_referrer, "https://mail.example.com/");
    assertNoSeeds(b);
    b.scripts[0].onload();
    await flush();
    assert.deepEqual(events(b.window).map((a) => a[1]), ["page_view"]);
  });
});

describe("reject and withdraw", () => {
  test("rejecting persists across reload and never loads the tag", async () => {
    const storage = new Map();
    let b = fakeBrowser(storage);
    unsubscribe = boot(b);
    consent.setConsent("denied");
    unsubscribe();
    b = fakeBrowser(storage);
    unsubscribe = boot(b);
    track("tear_start");
    await flush();
    assert.equal(consent.readConsent(), "denied");
    assert.equal(b.scripts.length, 0);
    assert.equal(b.window.dataLayer, undefined);
  });

  test("withdrawal disables the tag, updates consent, clears GA cookies and sends nothing more", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    b.scripts[0].onload();
    await flush();
    // what the Google tag would have written
    b.cookies.jar.set("_ga", "GA1.1.123.456");
    b.cookies.jar.set("_ga_TEST000000", "GS1.1.789");
    b.cookies.jar.set("ticketstub_keep", "1");
    const before = events(b.window).length;

    consent.setConsent("denied");
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    const update = layer(b.window).filter((a) => a[0] === "consent" && a[1] === "update").at(-1);
    assert.deepEqual(update[2], { analytics_storage: "denied" });
    assert.equal(b.cookies.jar.has("_ga"), false);
    assert.equal(b.cookies.jar.has("_ga_TEST000000"), false);
    assert.equal(b.cookies.jar.has("ticketstub_keep"), true);
    assert.ok(b.cookies.writes.some((w) => w.includes("domain=.getticketstub.example")));

    track("tear_start");
    runtime.recordPageView("/wall");
    await flush();
    assert.equal(events(b.window).length, before);
  });

  test("granting again in the same page re-enables the loaded tag without a second script", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    b.scripts[0].onload();
    await flush();
    consent.setConsent("denied");
    runtime.recordPageView("/wall");
    consent.setConsent("granted");
    assert.equal(b.scripts.length, 1);
    assert.equal(b.window["ga-disable-G-TEST000000"], false);
    assert.deepEqual(events(b.window).map((a) => a[2].route_template), ["/s/:token", "/wall"]);
  });

  test("a withdrawal in another tab reaches this one", async () => {
    const storage = new Map();
    const b = fakeBrowser(storage);
    unsubscribe = boot(b);
    consent.setConsent("granted");
    b.scripts[0].onload();
    await flush();
    storage.set(consent.CONSENT_KEY, JSON.stringify({ v: 1, decision: "denied" }));
    b.window.dispatchEvent({ type: "storage", key: consent.CONSENT_KEY });
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    const n = events(b.window).length;
    track("tear_start");
    assert.equal(events(b.window).length, n);
  });

  test("leftover GA cookies are cleared when the visitor has not agreed", () => {
    const b = fakeBrowser(new Map([[consent.CONSENT_KEY, JSON.stringify({ v: 1, decision: "denied" })]]));
    b.cookies.jar.set("_ga", "GA1.1.1.1");
    unsubscribe = boot(b);
    assert.equal(b.cookies.jar.has("_ga"), false);
  });
});

/**
 * What the container does when it finally executes: replay the dataLayer, honour ga-disable-<id> and the latest
 * analytics_storage consent, and only then set the _ga cookie and send hits. Returns the hits it sent.
 */
function runLateGtag(b, id = "G-TEST000000") {
  let storage = "denied";
  const hits = [];
  for (const a of layer(b.window)) {
    if (a[0] === "consent" && a[2]?.analytics_storage) storage = a[2].analytics_storage;
    const collecting = storage === "granted" && b.window[`ga-disable-${id}`] !== true;
    if (!collecting) continue;
    if (isEvent(a)) {
      b.cookies.jar.set("_ga", "GA1.1.late.1");
      hits.push(a.event);
    }
  }
  return hits;
}

describe("staff pages after a public page", () => {
  test("nothing is sent for them, and the page returned to is counted once", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    b.scripts[0].onload();
    await flush();
    runtime.recordPageView("/account");
    const before = layer(b.window).length;
    runtime.recordPageView("/admin/users/SEEDTOKEN7f3a");
    track("tear_start");
    runtime.trackInternal("web_vital", { metric_name: "LCP", metric_value: 100, navigation_type: "navigate" });
    assert.equal(layer(b.window).length, before);
    runtime.recordPageView("/account");
    assert.deepEqual(events(b.window).slice(-1).map((e) => [e[1], e[2].route_template]), [["page_view", "/account"]]);
    assert.equal(events(b.window).filter((e) => e[2].route_template === "/account").length, 2);
    assertNoSeeds(b);
  });

  test("a withdrawal on one stops the loaded tag; allowing again sends nothing until a public page", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    b.scripts[0].onload();
    await flush();
    runtime.recordPageView("/admin");
    const count = events(b.window).length;
    consent.setConsent("denied");
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    assert.deepEqual(layer(b.window).at(-1), ["consent", "update", { analytics_storage: "denied" }]);
    consent.setConsent("granted");
    assert.equal(events(b.window).length, count);
    runtime.recordPageView("/wall");
    assert.deepEqual(events(b.window).slice(count).map((e) => [e[1], e[2].route_template]), [["page_view", "/wall"]]);
  });

  test("a first Allow on one loads the tag only at the next public page", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    runtime.recordPageView("/admin");
    consent.setConsent("granted");
    track("tear_start");
    assert.equal(b.scripts.length, 0);
    assert.equal(b.window.dataLayer, undefined);
    runtime.recordPageView("/wall");
    assert.equal(b.scripts.length, 1);
    b.scripts[0].onload();
    await flush();
    assert.deepEqual(events(b.window).map((e) => [e[1], e[2].route_template]), [["page_view", "/wall"]]);
  });
});

describe("blocked or slow tag", () => {
  test("control: the late-execution model does collect when the tag is enabled and granted", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    b.scripts[0].onload();
    await flush();
    assert.ok(runLateGtag(b).includes("page_view"));
    assert.equal(b.cookies.jar.has("_ga"), true);
  });

  test("a blocked script drops what waited, queues nothing after, and a late run collects nothing", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    track("tear_start");
    b.scripts[0].onerror();
    await flush();
    track("tear_cancel");
    runtime.recordPageView("/wall");
    assert.equal(b.scripts[0].onload, null); // no handler left to resurrect it
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    assert.deepEqual(events(b.window), []);
    assert.deepEqual(runLateGtag(b), []);
    assert.equal(b.cookies.jar.has("_ga"), false);
  });

  test("timeout fails closed: tag disabled, consent denied, script detached; a late run sends nothing", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    track("tear_start");
    t.mock.timers.tick(gtag.LOAD_TIMEOUT_MS + 1);
    t.mock.timers.reset();
    await flush();
    const [script] = b.scripts;
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    assert.deepEqual(layer(b.window).filter((a) => a[0] === "consent").at(-1), ["consent", "update", { analytics_storage: "denied" }]);
    assert.equal(script.onload, null);
    assert.equal(script.onerror, null);
    assert.equal(script.removed, true);
    track("tear_cancel");
    runtime.recordPageView("/wall");
    assert.deepEqual(events(b.window), []);
    assert.deepEqual(runLateGtag(b), []); // the slow script finally executes
    assert.equal(b.cookies.jar.has("_ga"), false);
  });

  test("timeout, then withdrawal, then late execution: nothing is collected and nothing re-enables it", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    t.mock.timers.tick(gtag.LOAD_TIMEOUT_MS + 1);
    t.mock.timers.reset();
    await flush();
    const updatesBefore = layer(b.window).filter((a) => a[0] === "consent" && a[1] === "update").length;

    consent.setConsent("denied"); // withdrawal while the runtime is in its failed phase
    const updates = layer(b.window).filter((a) => a[0] === "consent" && a[1] === "update");
    assert.equal(updates.length, updatesBefore + 1, "withdrawal pauses the transport even after a failed load");
    assert.deepEqual(updates.at(-1)[2], { analytics_storage: "denied" });
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    assert.deepEqual(runLateGtag(b), []);

    consent.setConsent("granted"); // a fresh grant in the same page does not revive a failed tag
    track("tear_start");
    runtime.recordPageView("/cart");
    await flush();
    assert.equal(b.scripts.length, 1);
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    assert.deepEqual(events(b.window), []);
    assert.deepEqual(runLateGtag(b), []);
    assert.equal(b.cookies.jar.has("_ga"), false);
  });

  test("withdrawal while the tag is still loading, then a late load: disabled, nothing sent", async () => {
    const b = fakeBrowser();
    unsubscribe = boot(b);
    consent.setConsent("granted");
    track("tear_start");
    consent.setConsent("denied");
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    b.scripts[0].onload(); // arrives after withdrawal
    await flush();
    assert.deepEqual(events(b.window), []);
    assert.deepEqual(runLateGtag(b), []);
  });
});

describe("consent store", () => {
  test("defaults to unset and ignores malformed or foreign records", () => {
    for (const raw of [null, "", "granted", "{", JSON.stringify({ decision: "granted" }), JSON.stringify({ v: 2, decision: "granted" }), JSON.stringify({ v: 1, decision: "yes" })]) {
      const b = fakeBrowser(new Map(raw === null ? [] : [[consent.CONSENT_KEY, raw]]));
      assert.equal(consent.readConsent(), "unset", String(raw));
      void b;
    }
  });

  test("stores only the decision and a version", () => {
    const b = fakeBrowser();
    consent.setConsent("granted");
    assert.deepEqual(JSON.parse(b.storage.get(consent.CONSENT_KEY)), { v: 1, decision: "granted" });
  });

  test("works for the page when storage is unavailable, and asks again next visit", () => {
    const b = fakeBrowser();
    b.window.localStorage.getItem = () => { throw new Error("SecurityError"); };
    b.window.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    assert.doesNotThrow(() => consent.setConsent("denied"));
    assert.equal(consent.readConsent(), "denied");
    fakeBrowser(); // next visit: nothing was stored, so the question comes back
    assert.equal(consent.readConsent(), "unset");
  });

  test("a denial whose save fails still wins over an older stored grant, on read and on remount", async () => {
    const storage = new Map([[consent.CONSENT_KEY, JSON.stringify({ v: 1, decision: "granted" })]]);
    const b = fakeBrowser(storage);
    unsubscribe = boot(b);
    b.scripts[0].onload();
    await flush();
    b.window.localStorage.setItem = () => { throw new Error("QuotaExceededError"); }; // reads still work
    consent.setConsent("denied");
    assert.equal(storage.get(consent.CONSENT_KEY), JSON.stringify({ v: 1, decision: "granted" })); // the old grant is still stored
    assert.equal(consent.readConsent(), "denied");
    assert.equal(b.window["ga-disable-G-TEST000000"], true);
    const n = events(b.window).length;

    // remount in the same page (as <Analytics> does): it must not regrant from storage
    unsubscribe();
    runtime.configureAnalytics({ config: { ...CONFIG, debug: true } }); // a settings change rebuilds the runtime
    runtime.updateConsent(consent.readConsent());
    unsubscribe = consent.subscribeConsent(runtime.updateConsent);
    track("tear_start");
    runtime.recordPageView("/wall");
    await flush();
    assert.equal(events(b.window).length, n);
    assert.equal(b.scripts.length, 1);
  });

  test("a genuine change in another tab replaces this page's choice", () => {
    const storage = new Map();
    const b = fakeBrowser(storage);
    unsubscribe = boot(b);
    consent.setConsent("denied");
    storage.set(consent.CONSENT_KEY, JSON.stringify({ v: 1, decision: "granted" }));
    b.window.dispatchEvent({ type: "storage", key: consent.CONSENT_KEY });
    assert.equal(consent.readConsent(), "granted");
  });

  test("openConsentPreferences asks the panel to open", () => {
    const b = fakeBrowser();
    let opened = 0;
    b.window.addEventListener(consent.CONSENT_OPEN_EVENT, () => opened++);
    consent.openConsentPreferences();
    assert.equal(opened, 1);
  });

  test("a failing listener does not stop the others", () => {
    fakeBrowser();
    const heard = [];
    const a = consent.subscribeConsent(() => { throw new Error("boom"); });
    const c = consent.subscribeConsent((s) => heard.push(s));
    consent.setConsent("granted");
    a(); c();
    assert.deepEqual(heard, ["granted"]);
  });
});
