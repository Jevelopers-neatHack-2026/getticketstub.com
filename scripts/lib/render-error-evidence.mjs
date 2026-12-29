// Match V8-style frames at a real or serialized line boundary, requiring a
// line and column so ordinary prose and Next chunk links are not stack frames.
const stackFrame = /(?:^|[\r\n]|\\[rn])(?:[ \t]|\\t)*at[ \t]+(?:async[ \t]+)?(?:[^\r\n]*?[ \t]+\()?\S+:\d+:\d+\)?/;

export function renderErrorEvidence({ status, text }) {
  if (status !== 500) return { ok: false, detail: "unexpected status" };
  if (text.includes("deliberate")) return { ok: false, detail: "deliberate message present" };
  if (stackFrame.test(text)) return { ok: false, detail: "stack frame present" };
  return { ok: true, detail: "" };
}
