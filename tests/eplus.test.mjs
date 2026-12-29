import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { registerHooks } from "node:module";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const base = fileURLToPath(new URL(`../src/${specifier.slice(2)}`, import.meta.url));
      for (const candidate of [`${base}.ts`, `${base}/index.ts`, `${base}.mjs`, base]) {
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    if (specifier.startsWith(".") && context.parentURL) {
      for (const suffix of [".ts", "/index.ts", ""]) {
        const url = new URL(`${specifier}${suffix}`, context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const scratch = mkdtempSync(join(tmpdir(), "ticketstub-eplus-"));
process.env.TICKETSTUB_DB = join(scratch, "test.sqlite");
process.env.TICKETSTUB_FILES = join(scratch, "files");
process.env.TICKETSTUB_RUNTIME_MODE = "live";
process.env.TICKETSTUB_RESEARCH_PROVIDER = "anthropic";
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TICKETMASTER_API_KEY;

const { POST } = await import("../src/app/api/research/route.ts");
const { setTransport } = await import("../src/server/intake-url.ts");
const { eplusEvent, parseEplusUrl } = await import("../src/customer/studio/research/eplus.ts");

const fixture = (name) => readFileSync(new URL(`../fixtures/research/eplus/${name}`, import.meta.url), "utf8");
const request = (url) =>
  new Request("http://localhost/api/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });

const extractPerformances = (dates) => {
  const link = parseEplusUrl("https://eplus.jp/sf/detail/123");
  const events = dates.map((startDate) => ({ "@type": "Event", name: "日本の公演", startDate }));
  const html = `<script type="application/ld+json">${JSON.stringify(events)}</script>`;
  return eplusEvent(html, link)?.event;
};

test("performance labels use Tokyo dates and times for equivalent offset instants", () => {
  const event = extractPerformances([
    "2026-10-24T16:00:00Z",
    "2026-10-24T16:00:00+0000",
    "2026-10-24T16:00:00-00:00",
    "2026-10-25T01:00:00+09:00",
    "2026-10-24T20:00:00+04:00",
    "2026-10-25T01:00",
    "2026-10-25T16:00",
  ]);
  assert.equal(event.dateISO, "2026-10-25");
  assert.deepEqual(event.facts.find((f) => f.id === "performance")?.alternatives, ["2026-10-25 01:00", "2026-10-25 16:00"]);
});

test("unsorted performances have chronological choices and an extreme-to-extreme range", () => {
  const event = extractPerformances([
    "2026-11-03T18:00",
    "2026-11-01T19:00",
    "2026-11-01T13:00",
    "2026-10-31",
    "2026-11-01T13:00",
  ]);
  assert.equal(event.dateISO, "2026-11-03");
  assert.equal(event.facts.find((f) => f.id === "date")?.value, event.dateISO);
  assert.equal(event.facts.find((f) => f.id === "performance")?.value, "2026-11-03 18:00");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2026-10-31", "2026-11-01", "2026-11-03"]);
  assert.equal(event.facts.find((f) => f.id === "date_range")?.value, "2026-10-31 – 2026-11-03");
  assert.deepEqual(event.facts.find((f) => f.id === "performance")?.alternatives, [
    "2026-10-31", "2026-11-01 13:00", "2026-11-01 19:00", "2026-11-03 18:00",
  ]);
});

const oldFetch = globalThis.fetch;
let pageCalls;

beforeEach(() => {
  pageCalls = [];
  process.env.TICKETSTUB_RUNTIME_MODE = "live";
  setTransport(async (u) => {
    pageCalls.push(u.href);
    throw new Error("Unexpected page request");
  });
  globalThis.fetch = async (u) => {
    assert.match(String(u), /^https:\/\/(?:customer-)?geocoding-api\.open-meteo\.com\//);
    return Response.json({ results: [] });
  };
});

afterEach(() => {
  globalThis.fetch = oldFetch;
  setTransport();
});

test("recognizes eplus /sf/detail/ with and without -P{n} and refuses catalogue, ib.eplus.jp, and lookalikes", () => {
  const base = parseEplusUrl("https://www.eplus.jp/sf/detail/0228060001?utm=1");
  assert.equal(base?.kind, "event");
  assert.equal(base.url, "https://eplus.jp/sf/detail/0228060001");

  const perf = parseEplusUrl("https://eplus.jp/sf/detail/4635300001-P0030001");
  assert.equal(perf?.kind, "event");
  assert.equal(perf.perf, "P0030001");

  for (const path of ["/", "/sf/event", "/sf/event/anime", "/sf/genre/music", "/sf/venue/2610040", "/mypage", "/member/login"]) {
    assert.equal(parseEplusUrl(`https://eplus.jp${path}`)?.kind, "not_event", path);
  }
  for (const url of [
    "https://ib.eplus.jp/faq",
    "https://eplus.jp.evil.example/sf/detail/0228060001",
    "https://noteplus.jp/sf/detail/0228060001",
  ]) {
    assert.equal(parseEplusUrl(url), undefined, url);
  }
});

test("four-performance fixture preserves Japanese title and provides explicit choice across all 4 performances", async () => {
  setTransport(async () => new Response(fixture("four-performances.synthetic.html")));
  const res = await POST(request("https://eplus.jp/sf/detail/0228060001"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "米村でんじろう でんじろう先生のドキドキわくわくサイエンスショーPart2");
  assert.equal(event.dateISO, "2026-10-25");
  assert.equal(event.venue, "ザ･ヒロサワ･シティ会館 大ホール");
  assert.equal(event.city, "筑西市");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2026-10-25", "2026-11-01"]);
  assert.deepEqual(event.facts.find((f) => f.id === "performance")?.alternatives, [
    "2026-10-25 13:00",
    "2026-10-25 16:00",
    "2026-11-01 13:00",
    "2026-11-01 16:00",
  ]);
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "eplus" && f.provenance === "live"));
});

test("sanitized live -P0030001 capture maps Tokyo local dates and Chiba city", async () => {
  setTransport(async () => new Response(fixture("arknights-4635300001.html")));
  const res = await POST(request("https://eplus.jp/sf/detail/4635300001-P0030001"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "『アークナイツ:エンドフィールド』 1st Anniversary Festival");
  assert.equal(event.dateISO, "2027-01-10");
  assert.equal(event.venue, "幕張メッセ 国際展示場 展示ホール7&8");
  assert.equal(event.city, "千葉市");
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-10", "2027-01-11"]);
});

test("captured children remain choices with a parent reference or an incomplete parent", async () => {
  const capture = fixture("arknights-4635300001.html");
  const childWithParent = capture.replace(
    '"url": "https://eplus.jp/sf/detail/4635300001-P0030001P021001"',
    '"@id": "https://eplus.jp/sf/detail/4635300001-P0030001#first", "url": "https://eplus.jp/sf/detail/4635300001-P0030001P021001"',
  );
  assert.notEqual(childWithParent, capture);
  const withParent = (fields) => {
    const parent = { "@type": "Event", url: "https://eplus.jp/sf/detail/4635300001-P0030001", ...fields };
    return `${capture}<script type="application/ld+json">${JSON.stringify(parent)}</script>`;
  };
  for (const page of [childWithParent, withParent({ name: "Festival" }), withParent({ startDate: "2027-01-10" })]) {
    setTransport(async () => new Response(page));
    const res = await POST(request("https://eplus.jp/sf/detail/4635300001-P0030001"));
    assert.equal(res.status, 200);
    const event = await res.json();
    assert.equal(event.title, "『アークナイツ:エンドフィールド』 1st Anniversary Festival");
    const date = event.facts.find((f) => f.id === "date");
    assert.deepEqual(date?.alternatives, ["2027-01-10", "2027-01-11"]);
    assert.equal(date.kept, undefined);
  }
});

test("fragment recommendation with a conflicting event ID does not replace captured performances", async () => {
  const recommendation = { "@type": "Event", "@id": "/sf/detail/4635300001-P0030002", url: "#related", name: "Related", startDate: "2027-02-01" };
  setTransport(async () => new Response(`${fixture("arknights-4635300001.html")}<script type="application/ld+json">${JSON.stringify(recommendation)}</script>`));
  const res = await POST(request("https://eplus.jp/sf/detail/4635300001-P0030001"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.deepEqual(event.facts.find((f) => f.id === "date")?.alternatives, ["2027-01-10", "2027-01-11"]);
});

test("slash-ended performance input fetches the canonical Arknights page", async () => {
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response(fixture("arknights-4635300001.html"));
  });
  const res = await POST(request("https://eplus.jp/sf/detail/4635300001-P0030001/"));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).dateISO, "2027-01-10");
  assert.deepEqual(pageCalls, ["https://eplus.jp/sf/detail/4635300001-P0030001"]);
});

test("show redirects resolve parent-relative event URLs against the final page", async () => {
  const base = "https://eplus.jp/sf/detail/1234567890";
  const page = (url) => `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Redirected show", startDate: "2028-03-01", url,
  })}</script>`;
  for (const [target, advertised, expected] of [
    [base + "/", "../1234567890-P0030001", 200],
    [base + "/", "1234567890-P0030001", 422],
  ]) {
    pageCalls = [];
    setTransport(async (u) => {
      pageCalls.push(u.href);
      return pageCalls.length === 1
        ? new Response(null, { status: 302, headers: { location: target } })
        : new Response(page(advertised));
    });
    const res = await POST(request(base));
    assert.equal(res.status, expected, advertised);
    if (expected === 200) assert.equal((await res.json()).dateISO, "2028-03-01");
    assert.equal(pageCalls.length, 2);
  }
});

test("a parent-relative event ID on a redirected show cannot identify another show", async () => {
  const base = "https://eplus.jp/sf/detail/1234567890";
  const event = {
    "@type": "Event", name: "Other show", startDate: "2028-03-01",
    url: "/sf/detail/1234567890-P0030001", "@id": "../9999999999-P0030001",
  };
  setTransport(async (u) => u.href === base
    ? new Response(null, { status: 302, headers: { location: base + "/" } })
    : new Response(`<script type="application/ld+json">${JSON.stringify(event)}</script>`));
  const res = await POST(request(base));
  assert.equal(res.status, 422);
});

test("performance redirects reject a different show or a changed or missing performance", async () => {
  const requested = "https://eplus.jp/sf/detail/1234567890-P0030001";
  const page = `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name: "Redirected performance", startDate: "2028-03-01",
    url: "?ref=detail", location: { "@type": "Place", name: "Wrong venue" },
  })}</script>`;
  for (const target of ["/sf/detail/1234567890-P0030002", "/sf/detail/1234567890", "/sf/detail/9999999999-P0030001"]) {
    pageCalls = [];
    setTransport(async (u) => {
      pageCalls.push(u.href);
      return u.pathname.endsWith("-P0030001")
        ? new Response(null, { status: 302, headers: { location: target } })
        : new Response(page);
    });
    const res = await POST(request(requested));
    assert.equal(res.status, 422, target);
    assert.equal(pageCalls.length, 1, target);
  }

  pageCalls = [];
  setTransport(async (u) => {
    pageCalls.push(u.href);
    return pageCalls.length === 1
      ? new Response(null, { status: 302, headers: { location: "https://www.eplus.jp/sf/detail/1234567890-P0030001?ref=redirect" } })
      : new Response(page);
  });
  const res = await POST(request(requested));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).venue, "Wrong venue");
  assert.equal(pageCalls.length, 2);
});

test("a slash-only performance redirect keeps both captured dates and uses the final URL as the base", async () => {
  const requested = "https://eplus.jp/sf/detail/4635300001-P0030001";
  const target = requested + "/";
  const capture = fixture("arknights-4635300001.html");
  const relative = capture.replaceAll(`${requested}P021`, "../4635300001-P0030001P021");
  assert.notEqual(relative, capture);
  for (const page of [capture, relative]) {
    pageCalls = [];
    setTransport(async (u) => {
      pageCalls.push(u.href);
      return u.href === requested
        ? new Response(null, { status: 302, headers: { location: target } })
        : new Response(page);
    });
    const res = await POST(request(requested));
    assert.equal(res.status, 200);
    const event = await res.json();
    const date = event.facts.find((f) => f.id === "date");
    assert.deepEqual(date?.alternatives, ["2027-01-10", "2027-01-11"]);
    assert.equal(date.kept, undefined);
    assert.deepEqual(pageCalls, [requested, target]);
  }
});

test("sanitized live Denjiro capture maps Tokyo local dates and two performance choices", async () => {
  setTransport(async () => new Response(fixture("denjiro-0228060001.html")));
  const res = await POST(request("https://eplus.jp/sf/detail/0228060001"));
  assert.equal(res.status, 200);
  const event = await res.json();
  assert.equal(event.title, "でんじろう先生のドキドキわくわくサイエンスショー 2027");
  assert.equal(event.dateISO, "2027-02-21");
  assert.equal(event.venue, "東京エレクトロンホール宮城");
  assert.equal(event.city, "宮城県");
  assert.deepEqual(event.facts.find((f) => f.id === "performance")?.alternatives, [
    "2027-02-21 13:30",
    "2027-02-21 16:00",
  ]);
  assert.ok(event.facts.filter((f) => f.id !== "weather").every((f) => f.source === "eplus" && f.provenance === "live"));
});

test("eplus catalogue /sf/event is refused without fetching, saved catalogue HTML never yields a stub, and 404/403 return expected codes", async () => {
  let res = await POST(request("https://eplus.jp/sf/event"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unsupported_url");
  assert.equal(pageCalls.length, 0);

  setTransport(async () => new Response(fixture("sf-event-catalogue.html")));
  res = await POST(request("https://eplus.jp/sf/detail/0000000001"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "unreadable_link");

  setTransport(async () => new Response("Not Found", { status: 404 }));
  res = await POST(request("https://eplus.jp/sf/detail/0817100001-P0030063"));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "not_found");

  setTransport(async (u) => {
    pageCalls.push(u.href);
    return new Response("<title>Access Denied</title>", { status: 403 });
  });
  res = await POST(request("https://eplus.jp/sf/detail/0228060001"));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.code, "access_restricted");
  assert.equal(body.fallback.provider, "eplus");
  assert.equal(pageCalls.length, 1);
});

test("eplus refuses a partial page when the exact performance lies beyond the byte limit", async () => {
  const script = (name, url) => `<script type="application/ld+json">${JSON.stringify({
    "@type": "Event", name, url, startDate: "2028-02-01",
  })}</script>`;
  const page = script("Child", "1234567890-P0030001P021001") + " ".repeat(2_000_000)
    + script("Exact", "1234567890-P0030001");
  setTransport(async () => new Response(page));
  const res = await POST(request("https://eplus.jp/sf/detail/1234567890-P0030001"));
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, "too_large");
});
