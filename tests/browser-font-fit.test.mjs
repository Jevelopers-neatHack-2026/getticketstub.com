import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import "./analytics-hooks.mjs";

// Keep the actual StubView markup, proof, and PNG path. Model browser geometry
// from the rendered title stack so measuring before a font swap fails the test.
registerHooks({ resolve(specifier, context, next) {
  const source = specifier.endsWith(".module.css") ? "export default new Proxy({}, { get: (_, key) => String(key) })"
    : specifier === "react-dom/client" ? "export const createRoot = host => host"
    : specifier === "modern-screenshot" ? "export const domToBlob = node => node.capture()"
    : null;
  if (source) return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  return next(specifier, context);
} });
const { newStub } = await import("../src/customer/studio/fixtures.ts");
const { checkTypographyFit } = await import("../src/customer/studio/facts/fitProof.tsx");
const { renderStubPng } = await import("../src/customer/studio/download/exportStub.tsx");

function browser(initial) {
  const stub = newStub({ type: "generic", title: "Proof", facts: [] }, "proof");
  stub.personal.typography = { defaults: { title: { familyId: "fraunces", fallbackFamilyId: "playfair-display" } } };
  const primary = { family: "__Fraunces_abc", status: "error" };
  const fallback = { family: "__Playfair_Display_def", status: initial };
  const requests = [], measurements = [], captures = [];
  const fonts = Object.assign([primary, fallback], {
    ready: Promise.resolve(),
    async load(descriptor, text) {
      requests.push([descriptor, text]);
      const face = fonts.find((f) => descriptor.endsWith(f.family));
      if (!face || face.status === "error") throw new Error("unavailable");
      face.status = "loaded";
      return [face];
    },
  });
  const box = () => ({ width: 360, height: 540, left: 0, top: 0, right: 360, bottom: 540 });
  const title = {
    textContent: "Proof", childNodes: [{ nodeType: 3, textContent: "Proof" }], clientWidth: 50, clientHeight: 20, scrollHeight: 20, getBoundingClientRect: box,
    get scrollWidth() {
      measurements.push(figure.family);
      return figure.family.includes("--font-serif-editorial") ? 60 : 40;
    },
  };
  const subtitle = { childNodes: [{ nodeType: 3, textContent: "Šum" }], getBoundingClientRect: box, clientWidth: 50, clientHeight: 20, scrollWidth: 50, scrollHeight: 20 };
  const figure = {
    getBoundingClientRect: box, querySelector: () => null,
    querySelectorAll: (selector) => selector === '[data-typo-field="title"]' ? [title] : selector === '[data-typo-field="subtitle"]' && stub.event.subtitle ? [subtitle] : [],
    async capture() {
      captures.push(this.family);
      return new Blob([new Uint8Array(1001)]);
    },
  };
  globalThis.requestAnimationFrame = (fn) => fn();
  globalThis.getComputedStyle = () => ({
    fontStyle: "italic", fontWeight: "700",
    getPropertyValue: (key) => key === "--font-display" ? primary.family + ", __Fraunces_Fallback_abc" : fallback.family,
  });
  globalThis.document = {
    fonts, body: { appendChild() {} },
    createElement: () => ({
      style: {}, setAttribute() {}, remove() {}, unmount() {}, querySelectorAll: () => [], getBoundingClientRect: box,
      render(element) {
        const html = renderToStaticMarkup(element);
        figure.family = html.match(/--title-font:([^;]+)/)[1];
        this.firstElementChild = figure;
      },
    }),
  };
  return { stub, title, requests, measurements, captures, primary };
}

for (const status of ["unloaded", "loaded"]) {
  test(`${status} approved fallback is measured before approval and captured in the PNG`, async () => {
    const { stub, title, requests, measurements, captures } = browser(status);
    const report = await checkTypographyFit(stub);
    assert.deepEqual(requests, [["italic 700 16px __Fraunces_abc", "Proof"], ["italic 700 16px __Playfair_Display_def", "Proof"]]);
    assert.equal(report.recordedFallbacks[0].fallbackId, "playfair-display");
    assert.match(measurements[0], /^var\(--font-serif-editorial\)/);
    assert.ok(report.findings.some((f) => f.code === "overflow" && f.field === "title"));
    assert.equal(report.approvalBlocked, true);
    await assert.rejects(renderStubPng(stub), { code: "fact_layout_overflow" });
    title.clientWidth = 70;
    await renderStubPng(stub);
    assert.deepEqual(captures, [measurements[0], measurements[0]]);
  });
}

test("a ready primary skips the fallback and two failed faces block", async () => {
  const { stub, primary, requests } = browser("error");
  assert.ok((await checkTypographyFit(stub)).findings.some((f) => f.code === "font_missing"));
  primary.status = "loaded";
  requests.length = 0;
  const report = await checkTypographyFit(stub);
  assert.equal(report.approvalBlocked, false);
  assert.deepEqual(report.recordedFallbacks, []);
  assert.equal(requests.length, 1);
});

test("a loaded subtitle subset cannot satisfy a failed title in the same family", async () => {
  const { stub, primary, title } = browser("loaded");
  stub.event.subtitle = "Šum";
  const defaults = stub.personal.typography.defaults;
  defaults.subtitle = defaults.title;
  title.clientWidth = 70;
  const load = document.fonts.load;
  document.fonts.load = async (descriptor, text) => {
    if (text === stub.event.subtitle) return [{ ...primary, status: "loaded" }];
    return load(descriptor, text);
  };
  const report = await checkTypographyFit(stub);
  assert.equal(report.approvalBlocked, false);
  assert.deepEqual(report.recordedFallbacks.map((f) => f.field), ["title"]);
});

test("a failed uppercase subset selects the fallback for the displayed title", async () => {
  const { stub, title, requests, primary } = browser("loaded");
  stub.event.title = title.textContent = title.childNodes[0].textContent = "Haÿ";
  title.clientWidth = 70;
  const style = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (element) => ({ ...style(element), textTransform: "uppercase" });
  const load = document.fonts.load;
  document.fonts.load = (descriptor, text) => {
    primary.status = text.includes("Ÿ") ? "error" : "loaded";
    return load(descriptor, text);
  };
  const report = await checkTypographyFit(stub);
  assert.deepEqual(report.recordedFallbacks.map((f) => f.field), ["title"]);
  assert.deepEqual(requests.map(([, text]) => text), ["HAŸ", "HAŸ"]);
  assert.equal(report.approvalBlocked, false);
});

test("only confirmed facts use the field font alongside independently styled chips", async () => {
  const { JSDOM } = await import("jsdom");
  const { createElement } = await import("react");
  const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
  const { loadFieldFonts } = await import("../src/customer/studio/facts/browser-fonts.ts");
  const { stub, requests } = browser("loaded");
  stub.personal.typography.defaults = { facts: { familyId: "fraunces", fallbackFamilyId: "playfair-display" } };
  const chip = { id: "opener", label: "Maybe", value: "Maybe", kept: true, confidence: 0.5 };
  stub.event.facts = [chip];
  async function probe(onChipTap) {
    const html = renderToStaticMarkup(createElement(StubView, { stub, onChipTap }));
    const figure = JSDOM.fragment(html).querySelector("figure");
    assert.match(figure.querySelector('[data-typo-field="facts"]').textContent, /Maybe\?/);
    requests.length = 0;
    return (await loadFieldFonts(stub, figure)).facts;
  }
  assert.equal(await probe(), undefined);
  stub.event.facts.push({ ...chip, id: "score", label: "Final", value: "Final", confidence: 1 });
  assert.deepEqual(await probe(() => {}), { fraunces: "missing", "playfair-display": "ready" });
  assert.deepEqual(requests.map(([, text]) => text).filter((text) => text !== "Proof"), ["Final", "Final"]);
});

test("the active face stays accessible and editing on the back prepares the front font fallback", async () => {
  const { JSDOM } = await import("jsdom");
  const { act, createElement } = await import("react");
  const { StubView } = await import("../src/customer/studio/stub/StubView.tsx");
  const { stub } = browser("loaded");
  const dom = new JSDOM("<main></main>");
  const style = globalThis.getComputedStyle;
  dom.window.document.fonts = document.fonts;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // Model the settled visibility inherited from the flipped face.
  globalThis.getComputedStyle = (element) => ({
    ...style(element),
    visibility: element.closest('[aria-hidden="true"]') ? "hidden" : "visible",
  });
  const root = createRoot(document.querySelector("main"));
  const render = (value, flipped, still) => act(async () => {
    root.render(createElement(StubView, { stub: value, flipped, still }));
  });
  function assertActiveFace(active) {
    assert.equal(document.querySelector(".front").getAttribute("aria-hidden"), active === "back" ? "true" : null);
    assert.equal(document.querySelector(".back").getAttribute("aria-hidden"), active === "front" ? "true" : null);
  }
  try {
    const original = { ...stub, personal: { ...stub.personal, typography: undefined } };
    await render(original, false, "back");
    assertActiveFace("back");
    await render(original, true, "front");
    assertActiveFace("front");
    await render(original, true);
    assertActiveFace("back");
    await render(stub, true);
    await render(stub, false);
    assertActiveFace("front");
    assert.match(document.querySelector("figure").style.getPropertyValue("--title-font"), /^var\(--font-serif-editorial\)/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.getComputedStyle;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
