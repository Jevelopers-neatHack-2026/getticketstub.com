import { isCoreFact, isFactEligible, isFactIncluded } from "../facts/inclusion";
import { factKey } from "../facts/identity";
// Applying one agent action to a stub. Pure: it returns the next stub, or a bounded reason it refused. It goes through
// the same edit functions the editor's own controls use (corrections for facts and the title, setEdition,
// setMaterial, setFinish, addArtVersion), so versions, kept facts and the correction history come out the same as when
// a person makes the change. The action is validated again here: what arrives from a model is never trusted.
import { addArtVersion, setEdition, setFinish, setMaterial, setFactValue, setHidden, toggleKept } from "../editor/ops";
import { currentVersion } from "../types";
import type { ArtLayer, Stub } from "../types";
import { parseAction, sourceFactForAgent } from "./protocol";
import type { StartResult } from "../generation/operations";
import type { Action, ActionResult } from "./protocol";

export type Applied = { ok: true; stub: Stub } | { ok: false; code: "invalid_value" | "not_found" | "unchanged" };

const refuse = (code: "invalid_value" | "not_found" | "unchanged"): Applied => ({ ok: false, code });

/** Weather available to the chat shortcut, including a customer answer to a pending row. */
export function eligibleWeather(stub: Stub) {
  const fact = sourceFactForAgent(stub.event.facts, "weather");
  return fact && isFactEligible(stub, fact) ? fact : undefined;
}

function setCoreFact(stub: Stub, field: "date" | "venue" | "title", value: string): Applied {
  const current = field === "date" ? stub.event.dateISO : stub.event[field];
  if (current === value) return refuse("unchanged");
  const next = setFactValue(stub, field, value, "Changed with the agent");
  const applied = field === "date" ? next.event.dateISO : next.event[field];
  return applied === value ? { ok: true, stub: next } : refuse("not_found");
}

export function resultAnnouncement(results: ActionResult[]): string {
  const applied = results.filter((r) => r.status === "applied").length;
  if (results.some((r) => r.code === "commit_unknown")) {
    return `${applied} ${applied === 1 ? "change" : "changes"} confirmed. Art remix outcome unknown.`;
  }
  return `${applied} of ${results.length} changes applied.`;
}

export function resultLabel({ status, code }: Pick<ActionResult, "status" | "code">): string {
  if (status === "applied") return "Applied";
  if (code === "commit_unknown") return "Outcome unknown";
  if (status === "failed") return "Failed";
  return code === "locked" ? "Not applied · locked" : "Not applied";
}

export function remixResult({ started, op }: StartResult): Pick<ActionResult, "status" | "code"> {
  if (!started) return { status: "rejected", code: op.phase === "pending" ? "busy" : op.code };
  if (op.phase === "discarded" && (op.code === "project_removed" || op.code === "project_changed" || op.code === "version_conflict")) {
    return { status: "rejected", code: op.code };
  }
  if (op.phase === "applied") return { status: "applied" };
  if (op.phase === "canceled") return { status: "rejected", code: "canceled" };
  if (op.phase === "ready") {
    // Explicit Apply repeats the comparison and cannot resolve an unverifiable picture.
    return { status: "rejected", code: op.code === "art_unverifiable" ? op.code : "needs_review" };
  }
  return { status: "failed", code: op.code ?? "unknown" };
}

/** The synchronous actions. remix_art, show_back and ask_user are carried out by the chat (art route, editor view, a question). */
export function applyToStub(stub: Stub, action: Action, opts: { allowSimulate?: boolean } = {}): Applied {
  const checked = parseAction(action, opts);
  if (!checked.ok) return refuse("invalid_value");
  const a = checked.value;
  switch (a.type) {
    case "set_fact": {
      if (a.field === "keep" || a.field === "unkeep") {
        const f = sourceFactForAgent(stub.event.facts, a.value);
        if (!f) return refuse("not_found");
        if (isCoreFact(f) || !isFactEligible(stub, f)) return refuse("invalid_value");
        if (isFactIncluded(stub, f) === (a.field === "keep")) return refuse("unchanged");
        return { ok: true, stub: toggleKept(stub, factKey(f)) };
      }
      return setCoreFact(stub, a.field, a.value);
    }
    case "set_style":
      if (currentVersion(stub).edition === a.edition) return refuse("unchanged");
      return { ok: true, stub: setEdition(stub, a.edition) };
    case "set_material":
      if (stub.material === a.material) return refuse("unchanged");
      return { ok: true, stub: setMaterial(stub, a.material) };
    case "set_finish": {
      if (stub.finish === a.finish) return refuse("unchanged");
      const next = setFinish(stub, a.finish);
      return next === stub ? refuse("invalid_value") : { ok: true, stub: next };
    }
    case "set_text": {
      if (a.field === "title") return setCoreFact(stub, "title", a.value);
      if (a.field === "subtitle") {
        if (stub.event.subtitle === a.value) return refuse("unchanged");
        return { ok: true, stub: setHidden({ ...stub, event: { ...stub.event, subtitle: a.value } }, "subtitle", false) };
      }
      if (stub.personal.note === a.value) return refuse("unchanged");
      return { ok: true, stub: { ...stub, personal: { ...stub.personal, note: a.value } } };
    }
    default:
      return refuse("invalid_value");
  }
}

/** A remix as a new design version. Procedural art needs no provider, which is what makes it the fallback. */
export function withArt(stub: Stub, art: ArtLayer): Stub {
  return addArtVersion(stub, art);
}

export function proceduralArt(vibe?: string): ArtLayer {
  return { kind: "procedural", seed: Math.floor(Math.random() * 2_147_483_647), vibe, provenance: "simulated" };
}
