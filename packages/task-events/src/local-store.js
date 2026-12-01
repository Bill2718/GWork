import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { applyRunEvent, createRunProjection } from "./projector.js";

/** @typedef {import("./projector.js").RunStatus} RunStatus */
/** @typedef {import("./projector.js").RuntimeEvent} RuntimeEvent */
/** @typedef {{ runId: string, taskId: string, status: RunStatus, lastSeq: number }} RunSnapshot */
/** @typedef {(Omit<RuntimeEvent, "at"> & { at: Date }) | { eventId: null }} EventRow */

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TERMINAL_STATUSES = ["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"];
const REPLAY_PAGE_SIZE = 64;
const RUN_COLUMNS = 'run_id AS "runId", task_id AS "taskId", status, last_seq::float8 AS "lastSeq"';

const INITIAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS gwork_local_runs (
    run_id uuid PRIMARY KEY,
    task_id uuid NOT NULL,
    owner_id text NOT NULL CHECK (length(owner_id) > 0),
    request_id text NOT NULL CHECK (length(request_id) > 0),
    status text NOT NULL DEFAULT 'CREATED'
      CHECK (status IN ('CREATED', 'QUEUED', 'STARTING', 'RUNNING', 'AWAITING_APPROVAL', 'CANCELLING',
                        'SUCCEEDED', 'FAILED', 'CANCELLED', 'INTERRUPTED')),
    last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq BETWEEN 0 AND 9007199254740991),
    UNIQUE (owner_id, request_id)
  );

  CREATE TABLE IF NOT EXISTS gwork_local_events (
    run_id uuid NOT NULL REFERENCES gwork_local_runs (run_id),
    seq bigint NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
    event_id uuid NOT NULL UNIQUE,
    schema_version smallint NOT NULL CHECK (schema_version = 1),
    at timestamptz NOT NULL,
    type text NOT NULL CHECK (length(type) > 0),
    payload jsonb NOT NULL,
    PRIMARY KEY (run_id, seq)
  );
`;

/**
 * @template T
 * @param {Client} client
 * @param {() => Promise<T>} action
 */
async function inTransaction(client, action) {
  try {
    await client.query("BEGIN");
    const value = await action();
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // A failed rollback leaves the connection unusable.
      await client.end();
    }
    throw error;
  }
}

/**
 * The caller holds the Run row lock inside a transaction.
 * @param {Client} client
 * @param {RunSnapshot} run
 * @param {string} type
 * @param {string} encodedPayload
 * @returns {Promise<RuntimeEvent>}
 */
async function appendLocked(client, run, type, encodedPayload) {
  /** @type {RuntimeEvent} */
  const event = {
    schemaVersion: 1,
    eventId: randomUUID(),
    taskId: run.taskId,
    runId: run.runId,
    seq: run.lastSeq + 1,
    at: new Date().toISOString(),
    type,
    payload: JSON.parse(encodedPayload),
  };
  const projection = createRunProjection(run.taskId, run.runId, run.status, run.lastSeq);
  const applied = applyRunEvent(projection, event);
  if (!applied.cursorAdvanced) throw new Error(`Cannot append event: ${applied.reason}`);

  await client.query(
    `INSERT INTO gwork_local_events (run_id, seq, event_id, schema_version, at, type, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [event.runId, event.seq, event.eventId, event.schemaVersion, event.at, event.type, encodedPayload],
  );
  await client.query(
    "UPDATE gwork_local_runs SET status = $2, last_seq = $3 WHERE run_id = $1",
    [event.runId, projection.status, projection.lastSeq],
  );
  return event;
}

/**
 * Open the PostgreSQL store for the single-process, synthetic workbench.
 * @param {string} connectionString
 */
export async function openLocalStore(connectionString) {
  if (!connectionString) throw new TypeError("A PostgreSQL connection string is required");
  const client = new Client({ connectionString });
  /** @type {Error | undefined} */
  let connectionError;
  client.on("error", (error) => { connectionError ??= error; });
  try {
    await client.connect();
    const lock = await client.query("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked", ["gwork.local-store"]);
    if (lock.rows[0]?.locked !== true) throw new Error("The local workbench store is already in use");
    await inTransaction(client, () => client.query(INITIAL_SCHEMA));
  } catch (error) {
    await client.end();
    throw error;
  }

  let pending = Promise.resolve();
  /** @type {Promise<void> | undefined} */
  let closing;

  /**
   * Serialize operations on the session that owns the database lock.
   * @template T
   * @param {() => Promise<T>} action
   */
  function schedule(action) {
    if (closing) return Promise.reject(new Error("The local workbench store is closed"));
    const result = pending.then(() => {
      if (connectionError) throw connectionError;
      return action();
    });
    pending = result.then(() => {}, () => {});
    return result;
  }

  return {
    /** @param {string} owner @param {string} requestId */
    async addRun(owner, requestId) {
      return schedule(() => inTransaction(client, async () => {
        const runId = randomUUID();
        const taskId = randomUUID();
        const inserted = await client.query(
          `INSERT INTO gwork_local_runs (run_id, task_id, owner_id, request_id) VALUES ($1, $2, $3, $4)
           ON CONFLICT (owner_id, request_id) DO NOTHING`,
          [runId, taskId, owner, requestId],
        );
        if (inserted.rowCount === 1) {
          await appendLocked(client, { runId, taskId, status: "CREATED", lastSeq: 0 }, "run.queued", "{}");
          return { runId, taskId, created: true };
        }

        /** @type {import("pg").QueryResult<{ runId: string, taskId: string }>} */
        const existing = await client.query(
          'SELECT run_id AS "runId", task_id AS "taskId" FROM gwork_local_runs WHERE owner_id = $1 AND request_id = $2',
          [owner, requestId],
        );
        const run = existing.rows[0];
        if (!run) throw new Error("Cannot read the existing Run");
        return { ...run, created: false };
      }));
    },

    /** @param {string} runId @param {string} type @param {unknown} payload */
    async append(runId, type, payload) {
      if (!UUID_PATTERN.test(runId)) throw new TypeError("Invalid Run ID");
      const encodedPayload = JSON.stringify(payload);
      if (encodedPayload === undefined) throw new TypeError("Event payload must be JSON serializable");
      return schedule(() => inTransaction(client, async () => {
        /** @type {import("pg").QueryResult<RunSnapshot>} */
        const result = await client.query(
          `SELECT ${RUN_COLUMNS} FROM gwork_local_runs WHERE run_id = $1 FOR UPDATE`,
          [runId],
        );
        const run = result.rows[0];
        if (!run) throw new Error("Run does not exist");
        return appendLocked(client, run, type, encodedPayload);
      }));
    },

    /** @param {string} owner @param {string} runId */
    async getRun(owner, runId) {
      if (!UUID_PATTERN.test(runId)) return null;
      return schedule(async () => {
        /** @type {import("pg").QueryResult<RunSnapshot>} */
        const result = await client.query(
          `SELECT ${RUN_COLUMNS} FROM gwork_local_runs WHERE owner_id = $1 AND run_id = $2`,
          [owner, runId],
        );
        return result.rows[0] ?? null;
      });
    },

    /** @param {string} owner @param {string} runId @param {number} afterSeq @param {string | null} [typeFilter] */
    async readEvents(owner, runId, afterSeq, typeFilter = null) {
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new TypeError("Invalid event cursor");
      if (!UUID_PATTERN.test(runId)) return null;
      return schedule(async () => {
        /** @type {import("pg").QueryResult<EventRow>} */
        const result = await client.query(
          `SELECT e.schema_version AS "schemaVersion", e.event_id AS "eventId",
                  r.task_id AS "taskId", r.run_id AS "runId", e.seq::float8 AS seq,
                  e.at, e.type, e.payload
           FROM gwork_local_runs AS r
           LEFT JOIN LATERAL (
             SELECT schema_version, event_id, seq, at, type, payload
             FROM gwork_local_events
             WHERE run_id = r.run_id AND seq > $3
               AND ($5::text IS NULL OR type = $5)
             ORDER BY seq
             LIMIT $4
           ) AS e ON true
           WHERE r.owner_id = $1 AND r.run_id = $2
           ORDER BY e.seq`,
          [owner, runId, afterSeq, REPLAY_PAGE_SIZE, typeFilter],
        );
        if (result.rows.length === 0) return null;
        return result.rows.flatMap((event) =>
          event.eventId === null ? [] : [{ ...event, at: event.at.toISOString() }],
        );
      });
    },

    /** Mark unfinished Runs at startup while this process exclusively owns the store. */
    async interruptUnfinished() {
      return schedule(() => inTransaction(client, async () => {
        /** @type {import("pg").QueryResult<RunSnapshot>} */
        const result = await client.query(
          `SELECT ${RUN_COLUMNS} FROM gwork_local_runs WHERE status <> ALL ($1::text[]) ORDER BY run_id FOR UPDATE`,
          [TERMINAL_STATUSES],
        );
        const payload = JSON.stringify({ status: "INTERRUPTED", reason: "service-restart" });
        for (const run of result.rows) await appendLocked(client, run, "run.finished", payload);
        return result.rows.length;
      }));
    },

    close() {
      closing ??= pending.then(() => client.end());
      return closing;
    },
  };
}
