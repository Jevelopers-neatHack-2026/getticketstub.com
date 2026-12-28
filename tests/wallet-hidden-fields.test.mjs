import test from "node:test";
import assert from "node:assert/strict";
import { loadServerModule } from "./lib/load-server.mjs";

const { buildKeepsakePassModel, KEEPSAKE_DISCLAIMER } = await loadServerModule("src/server/wallet-pass.ts");

function stub() {
  const artwork = "https://example.com/poster.png";
  return {
    id: "synthetic", currentVersionId: "v1", material: "digital", finish: "matte",
    versions: [{ id: "v1", edition: "classic", art: { kind: "image", src: artwork, seed: 1, provenance: "live" } }],
    event: {
      type: "concert", title: "Example show", subtitle: "Evening set", venue: "Example hall", city: "Example city",
      dateISO: "2020-02-02", seat: "Row A", assets: [{ id: "poster", label: "Poster", sourceUrl: artwork, status: "allowed" }],
      facts: ["city", "venue", "date", "seat"].map((id) => ({ id, clientEntityKey: `ce_${id}` })),
    },
    personal: { titleColor: "#123456", foilTitle: false, hiddenFields: [] },
  };
}

test("hidden subtitle, city and artwork are omitted independently and restored", () => {
  const s = stub();
  const visible = buildKeepsakePassModel(s);
  assert.equal(visible.subtitle, "Evening set");
  assert.equal(visible.venueDisplay, "Example hall, Example city");
  assert.equal(visible.publicArtworkUrl, "https://example.com/poster.png");
  for (const [field, property, expected] of [["subtitle", "subtitle", undefined], ["city", "venueDisplay", "Example hall"], ["ce_city", "venueDisplay", "Example hall"], ["art", "publicArtworkUrl", undefined]]) {
    s.personal.hiddenFields = [field];
    const hidden = buildKeepsakePassModel(s);
    assert.equal(hidden[property], expected, field);
    assert.equal(JSON.stringify(hidden).includes(field === "subtitle" ? "Evening set" : field.includes("city") ? "Example city" : "https://example.com/poster.png"), false);
    assert.equal(hidden.title, visible.title);
    assert.equal(hidden.dateDisplay, visible.dateDisplay);
    assert.equal(hidden.seatDisplay, visible.seatDisplay);
    assert.equal(hidden.disclaimer, KEEPSAKE_DISCLAIMER);
    s.personal.hiddenFields = [];
    assert.deepEqual(buildKeepsakePassModel(s), visible);
  }
});

test("legacy and local references hide date, venue and seat without exposing their values", () => {
  const s = stub();
  for (const field of ["date", "venue", "seat"]) {
    for (const ref of [field, `ce_${field}`]) {
      s.personal.hiddenFields = [ref];
      const model = buildKeepsakePassModel(s);
      if (field === "date") assert.equal(model.dateDisplay, "Date hidden");
      if (field === "venue") assert.equal(model.venueDisplay, "Example city", ref);
      if (field === "seat") assert.equal(model.seatDisplay, undefined);
      assert.equal(model.subtitle, "Evening set");
      assert.equal(model.publicArtworkUrl, "https://example.com/poster.png");
    }
  }
});

test("hiding both venue and city leaves no location to display", () => {
  const s = stub();
  s.personal.hiddenFields = ["ce_venue", "city"];
  assert.equal(buildKeepsakePassModel(s).venueDisplay, "Venue not listed");
});

test("duplicate source IDs use the fact supplying each event value", () => {
  for (const [id, eventKey, value, other, property, shown, hidden] of [
    ["venue", "venue", "Example hall", "Other hall", "venueDisplay", "Example hall, Example city", "Example city"],
    ["city", "city", "Example city", "Other city", "venueDisplay", "Example hall, Example city", "Example hall"],
    ["date", "dateISO", "2020-02-02", "2021-01-01", "dateDisplay", "2 Feb 2020", "Date hidden"],
    ["seat", "seat", "Row A", "Row B", "seatDisplay", "Row A", undefined],
  ]) {
    const s = stub();
    s.event[eventKey] = value;
    s.event.facts = [{ id, clientEntityKey: "ce_other", value: other }, { id, clientEntityKey: "ce_current", value }];
    s.personal.hiddenFields = ["ce_other"];
    assert.equal(buildKeepsakePassModel(s)[property], shown, id);
    s.personal.hiddenFields = ["ce_current"];
    assert.equal(buildKeepsakePassModel(s)[property], hidden, id);
    s.personal.hiddenFields = [id];
    assert.equal(buildKeepsakePassModel(s)[property], hidden, `legacy ${id}`);
  }
});

test("ambiguous or unmatched duplicate values preserve hidden content", () => {
  const s = stub();
  s.event.facts = [{ id: "venue", clientEntityKey: "ce_one", value: "Example hall" }, { id: "venue", clientEntityKey: "ce_two", value: "Example hall" }];
  s.personal.hiddenFields = ["ce_one"];
  assert.equal(buildKeepsakePassModel(s).venueDisplay, "Example city");
  s.event.facts[0].value = "Different hall";
  s.event.facts[1].value = "Another hall";
  assert.equal(buildKeepsakePassModel(s).venueDisplay, "Example city");
});

test("art must remain public HTTPS and explicitly cleared even after restoring visibility", () => {
  const s = stub();
  for (const [src, status] of [["/api/files/private.png", "allowed"], ["https://example.com/poster.png", "blocked"], ["http://example.com/poster.png", "allowed"]]) {
    s.versions[0].art.src = src;
    s.event.assets[0].sourceUrl = src;
    s.event.assets[0].status = status;
    s.personal.hiddenFields = ["art"];
    assert.equal(buildKeepsakePassModel(s).publicArtworkUrl, undefined);
    s.personal.hiddenFields = [];
    assert.equal(buildKeepsakePassModel(s).publicArtworkUrl, undefined);
  }
});
