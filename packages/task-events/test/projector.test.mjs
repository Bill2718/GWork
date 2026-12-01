import assert from "node:assert/strict";
import test from "node:test";
import { applyRunEvent, createRunProjection, eventsAfterCursor } from "../src/projector.js";

const taskId = "task-a";
const runId = "run-a";
const time = "2026-12-01T00:00:00.000Z";

function event(seq, { eventId = `event-${seq}`, status, task = taskId, run = runId, type = "tool.completed" } = {}) {
  return { schemaVersion: 1, eventId, taskId: task, runId: run, seq, at: time, type, payload: status ? { status } : {} };
}

test("projects contiguous events and advances the replay cursor", () => {
  const projection = createRunProjection(taskId, runId, "QUEUED", 4);
  assert.equal(applyRunEvent(projection, event(6, { type: "run.starting" })).reason, "sequence-gap");
  assert.equal(projection.lastSeq, 4);
  assert.deepEqual(applyRunEvent(projection, event(5, { type: "run.started" })), {
    cursorAdvanced: true, projectionChanged: false, reason: "invalid-transition",
  });
  assert.equal(projection.status, "QUEUED");
  assert.equal(applyRunEvent(projection, event(6, { eventId: "event-starting", type: "run.starting" })).projectionChanged, true);
  assert.equal(applyRunEvent(projection, event(7, { eventId: "event-running", type: "run.started" })).projectionChanged, true);
  assert.equal(projection.status, "RUNNING");
  assert.equal(projection.lastSeq, 7);
});

test("rejects malformed and cross-Run events", () => {
  const projection = createRunProjection(taskId, runId);
  assert.equal(applyRunEvent(projection, { ...event(1), schemaVersion: 2 }).reason, "invalid-event");
  assert.equal(applyRunEvent(projection, event(1, { run: "run-b" })).reason, "wrong-run");
  assert.equal(projection.lastSeq, 0);
});

test("ignores duplicate event IDs and stale sequence numbers", () => {
  const projection = createRunProjection(taskId, runId, "RUNNING", 2);
  const first = event(3, { type: "run.started" });
  assert.equal(applyRunEvent(projection, first).cursorAdvanced, true);
  assert.equal(applyRunEvent(projection, first).reason, "duplicate-event-id");
  assert.equal(applyRunEvent(projection, event(3, { eventId: "other-id" })).reason, "stale-sequence");
  assert.equal(projection.eventIds.size, 1);
});

test("does not advance across a sequence gap, allowing replay to fill it", () => {
  const projection = createRunProjection(taskId, runId, "RUNNING", 2);
  assert.equal(applyRunEvent(projection, event(4)).reason, "sequence-gap");
  assert.equal(projection.lastSeq, 2);
  assert.equal(applyRunEvent(projection, event(3)).cursorAdvanced, true);
  assert.equal(applyRunEvent(projection, event(4)).cursorAdvanced, true);
  assert.equal(projection.lastSeq, 4);
});

test("a terminal Run cannot be reopened by later nonterminal events", () => {
  const projection = createRunProjection(taskId, runId, "RUNNING", 7);
  applyRunEvent(projection, event(8, { status: "SUCCEEDED", type: "run.finished" }));
  const late = applyRunEvent(projection, event(9, { type: "run.started" }));
  assert.deepEqual(late, { cursorAdvanced: true, projectionChanged: false, reason: "terminal-protected" });
  assert.equal(projection.status, "SUCCEEDED");
  assert.equal(projection.lastSeq, 9);
});

test("rejects impossible status transitions without corrupting the projection", () => {
  const projection = createRunProjection(taskId, runId, "QUEUED", 1);
  const result = applyRunEvent(projection, event(2, { status: "SUCCEEDED", type: "run.finished" }));
  assert.equal(result.reason, "invalid-transition");
  assert.equal(result.cursorAdvanced, true);
  assert.equal(result.projectionChanged, false);
  assert.equal(projection.status, "QUEUED");
  assert.equal(projection.lastSeq, 2);
});

test("tool events cannot change Run status through an untrusted payload", () => {
  const projection = createRunProjection(taskId, runId, "RUNNING", 2);
  const result = applyRunEvent(projection, event(3, { status: "SUCCEEDED", type: "tool.completed" }));
  assert.equal(result.reason, "status-not-applicable");
  assert.equal(result.cursorAdvanced, true);
  assert.equal(result.projectionChanged, false);
  assert.equal(projection.status, "RUNNING");
});

test("run.started maps to RUNNING without an undocumented status payload", () => {
  const projection = createRunProjection(taskId, runId, "STARTING", 2);
  assert.equal(applyRunEvent(projection, event(3, { type: "run.started" })).projectionChanged, true);
  assert.equal(projection.status, "RUNNING");
});

test("approval decisions return an awaiting Run to RUNNING without expanding authorization", () => {
  for (const decision of ["APPROVED", "REJECTED", "EXPIRED"]) {
    const projection = createRunProjection(taskId, runId, "AWAITING_APPROVAL", 1);
    const resolved = event(2, { type: "approval.resolved" });
    resolved.payload.decision = decision;
    assert.equal(applyRunEvent(projection, resolved).projectionChanged, true);
    assert.equal(projection.status, "RUNNING");
  }
});

test("event ID history stays bounded for long Runs", () => {
  const projection = createRunProjection(taskId, runId);
  for (let seq = 1; seq <= 2050; seq += 1) applyRunEvent(projection, event(seq));
  assert.equal(projection.lastSeq, 2050);
  assert.equal(projection.eventIds.size, 2048);
});

test("replay returns events strictly after the cursor in sequence order", () => {
  const events = [event(4), event(2), event(3)];
  assert.deepEqual(eventsAfterCursor(events, 2).map(({ seq }) => seq), [3, 4]);
  assert.throws(() => eventsAfterCursor(events, -1), /cursor/);
});
