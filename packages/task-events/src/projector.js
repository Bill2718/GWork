/** @typedef {"CREATED" | "QUEUED" | "STARTING" | "RUNNING" | "AWAITING_APPROVAL" | "CANCELLING" | "SUCCEEDED" | "FAILED" | "CANCELLED" | "INTERRUPTED"} RunStatus */

/**
 * @typedef {object} RuntimeEvent
 * @property {1} schemaVersion
 * @property {string} eventId
 * @property {string} taskId
 * @property {string} runId
 * @property {number} seq
 * @property {string} at
 * @property {string} type
 * @property {unknown} payload
 */

/**
 * @typedef {object} RunProjection
 * @property {string} taskId
 * @property {string} runId
 * @property {RunStatus} status
 * @property {number} lastSeq
 * @property {Set<string>} eventIds Recent IDs only; sequence cursor rejects older replays.
 */

const RUN_STATUSES = new Set([
  "CREATED", "QUEUED", "STARTING", "RUNNING", "AWAITING_APPROVAL", "CANCELLING",
  "SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED",
]);

const TERMINAL_STATUSES = new Set(["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]);
const EVENT_ID_WINDOW = 2048;
const ALLOWED_TRANSITIONS = new Map([
  ["CREATED", new Set(["QUEUED", "FAILED", "INTERRUPTED", "CANCELLED"])],
  ["QUEUED", new Set(["STARTING", "FAILED", "INTERRUPTED", "CANCELLED"])],
  ["STARTING", new Set(["RUNNING", "FAILED", "INTERRUPTED", "CANCELLED"])],
  ["RUNNING", new Set(["AWAITING_APPROVAL", "CANCELLING", "SUCCEEDED", "FAILED", "INTERRUPTED"])],
  ["AWAITING_APPROVAL", new Set(["RUNNING", "CANCELLING", "FAILED", "INTERRUPTED"])],
  ["CANCELLING", new Set(["CANCELLED", "FAILED", "INTERRUPTED"])],
]);

/** @param {unknown} event */
function isRuntimeEvent(event) {
  if (typeof event !== "object" || event === null) return false;
  const candidate = /** @type {Record<string, unknown>} */ (event);
  return candidate.schemaVersion === 1 &&
    typeof candidate.eventId === "string" && candidate.eventId.length > 0 &&
    typeof candidate.taskId === "string" && candidate.taskId.length > 0 &&
    typeof candidate.runId === "string" && candidate.runId.length > 0 &&
    Number.isSafeInteger(candidate.seq) && Number(candidate.seq) > 0 &&
    typeof candidate.at === "string" && !Number.isNaN(Date.parse(candidate.at)) &&
    typeof candidate.type === "string" && candidate.type.length > 0 &&
    "payload" in candidate;
}

/** @param {string} taskId @param {string} runId @param {RunStatus} [status] @param {number} [lastSeq] */
export function createRunProjection(taskId, runId, status = "CREATED", lastSeq = 0) {
  if (!taskId || !runId || !RUN_STATUSES.has(status) || !Number.isSafeInteger(lastSeq) || lastSeq < 0) {
    throw new TypeError("Invalid initial Run projection");
  }
  return { taskId, runId, status, lastSeq, eventIds: new Set() };
}

/**
 * Apply one event to a per-Run projection. Events must be contiguous from the
 * supplied cursor; gaps are left unapplied so the caller can request replay.
 * @param {RunProjection} projection
 * @param {unknown} input
 * @returns {{ cursorAdvanced: boolean, projectionChanged: boolean, reason: string }}
 */
export function applyRunEvent(projection, input) {
  if (!isRuntimeEvent(input)) return { cursorAdvanced: false, projectionChanged: false, reason: "invalid-event" };
  const event = /** @type {RuntimeEvent} */ (input);
  if (event.taskId !== projection.taskId || event.runId !== projection.runId) {
    return { cursorAdvanced: false, projectionChanged: false, reason: "wrong-run" };
  }
  if (projection.eventIds.has(event.eventId)) return { cursorAdvanced: false, projectionChanged: false, reason: "duplicate-event-id" };
  if (event.seq <= projection.lastSeq) return { cursorAdvanced: false, projectionChanged: false, reason: "stale-sequence" };
  if (event.seq !== projection.lastSeq + 1) return { cursorAdvanced: false, projectionChanged: false, reason: "sequence-gap" };

  const payload = typeof event.payload === "object" && event.payload !== null
    ? /** @type {Record<string, unknown>} */ (event.payload)
    : {};
  let nextStatus;
  let reason = "applied";
  if (event.type === "run.queued") {
    nextStatus = "QUEUED";
  } else if (event.type === "run.starting") {
    nextStatus = "STARTING";
  } else if (event.type === "run.started") {
    nextStatus = "RUNNING";
  } else if (event.type === "approval.requested") {
    nextStatus = "AWAITING_APPROVAL";
  } else if (event.type === "approval.resolved") {
    if (typeof payload.decision === "string" && ["APPROVED", "REJECTED", "EXPIRED"].includes(payload.decision)) nextStatus = "RUNNING";
    else reason = "invalid-approval-decision";
  } else if (event.type === "run.cancelling") {
    nextStatus = "CANCELLING";
  } else if (event.type === "run.finished") {
    nextStatus = payload.status;
    if (typeof nextStatus !== "string" || !TERMINAL_STATUSES.has(nextStatus)) reason = "invalid-event-status";
  } else {
    reason = "status-not-applicable";
  }

  projection.lastSeq = event.seq;
  projection.eventIds.add(event.eventId);
  if (projection.eventIds.size > EVENT_ID_WINDOW) {
    const oldestEventId = projection.eventIds.values().next().value;
    if (oldestEventId) projection.eventIds.delete(oldestEventId);
  }

  if (typeof nextStatus !== "string" || !RUN_STATUSES.has(nextStatus) || reason !== "applied") {
    return { cursorAdvanced: true, projectionChanged: false, reason };
  }
  if (TERMINAL_STATUSES.has(projection.status) && !TERMINAL_STATUSES.has(nextStatus)) {
    return { cursorAdvanced: true, projectionChanged: false, reason: "terminal-protected" };
  }
  if (projection.status === nextStatus) {
    return { cursorAdvanced: true, projectionChanged: false, reason: "applied" };
  }
  if (!ALLOWED_TRANSITIONS.get(projection.status)?.has(nextStatus)) {
    return { cursorAdvanced: true, projectionChanged: false, reason: "invalid-transition" };
  }
  projection.status = /** @type {RunStatus} */ (nextStatus);
  return { cursorAdvanced: true, projectionChanged: true, reason: "applied" };
}

/** @param {RuntimeEvent[]} events @param {number} afterSeq */
export function eventsAfterCursor(events, afterSeq) {
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new TypeError("Invalid event cursor");
  return events.filter((event) => event.seq > afterSeq).sort((left, right) => left.seq - right.seq);
}
