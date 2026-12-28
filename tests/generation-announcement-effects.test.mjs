import assert from "node:assert/strict";
import { test } from "node:test";
import { subscribeGenerationAnnouncements } from "../src/customer/studio/generation/announcements.ts";

// Publish complete snapshots, as the controller does, including unchanged concurrent runs.
class ControllerDouble {
  listeners = new Set();
  snapshot = [];
  all = () => this.snapshot;
  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  publish(...ops) {
    this.snapshot = ops;
    for (const listener of this.listeners) listener();
  }
}

const op = (runId, via, phase, message) => ({
  runId, stubId: `stub-${runId}`, sourceVersionId: "v0", sourceRevision: 0,
  startedAt: 1, via, phase, message,
});

test("overlapping runs announce transitions once and direct terminal effects receive the right run", () => {
  const controller = new ControllerDouble();
  const heard = [], applied = [], failed = [];
  const unsubscribe = subscribeGenerationAnnouncements(controller, (message) => heard.push(message), {
    applied: (record) => applied.push(record), failed: (record) => failed.push(record),
  });
  const adopted = op("old", "sheet", "failed", "Old failure");
  const photo = op("photo", "photo", "pending", "Photo pending detail");
  const art = op("art", "sheet", "pending", "Art pending detail");
  const photoDone = op("photo", "photo", "applied", "Photo applied");
  const artFailed = op("art", "sheet", "failed", "Art failed");
  try {
    controller.publish(adopted, photo, art);
    controller.publish(adopted, photo, art);
    assert.deepEqual(heard, ["Adding your photo.", "Generating new art."]);
    assert.deepEqual(applied, []);
    assert.deepEqual(failed, []);

    controller.publish(adopted, photoDone, art);
    controller.publish(adopted, photoDone, artFailed);
    controller.publish(adopted, photoDone, artFailed);
    assert.deepEqual(heard, ["Adding your photo.", "Generating new art.", "Photo applied", "Art failed"]);
    assert.deepEqual(applied, [photoDone]);
    assert.deepEqual(failed, [artFailed]);
  } finally {
    unsubscribe();
  }
  assert.equal(controller.listeners.size, 0);
  controller.publish(op("later", "sheet", "pending", "later"), op("art", "sheet", "applied", "Late result"));
  assert.deepEqual(heard, ["Adding your photo.", "Generating new art.", "Photo applied", "Art failed"]);
  assert.deepEqual(applied, [photoDone]);
  assert.deepEqual(failed, [artFailed]);
});

test("agent outcomes announce without chat effect duplication and cancellation has no feedback", () => {
  const controller = new ControllerDouble();
  const heard = [], applied = [], failed = [];
  const unsubscribe = subscribeGenerationAnnouncements(controller, (message) => heard.push(message), {
    applied: (record) => applied.push(record), failed: (record) => failed.push(record),
  });
  const agentOk = op("agent-ok", "agent", "pending", "pending");
  const agentError = op("agent-error", "agent", "pending", "pending");
  const canceled = op("cancel", "sheet", "pending", "pending");
  const agentDone = op("agent-ok", "agent", "applied", "Agent applied");
  const agentFailed = op("agent-error", "agent", "failed", "Agent failed");
  const stopped = op("cancel", "sheet", "canceled", "Generation stopped");
  try {
    controller.publish(agentOk, agentError, canceled);
    controller.publish(agentOk, agentError, canceled);
    controller.publish(agentDone, agentFailed, stopped);
    controller.publish(agentDone, agentFailed, stopped);
    assert.deepEqual(heard, ["Generating new art.", "Generating new art.", "Generating new art.",
      "Agent applied", "Agent failed", "Generation stopped"]);
    assert.deepEqual(applied, []);
    assert.deepEqual(failed, []);
  } finally {
    unsubscribe();
  }
});
