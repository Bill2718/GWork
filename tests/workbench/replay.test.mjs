import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openLocalStore } from "../../packages/task-events/src/local-store.js";
import { applyRunEvent, createRunProjection } from "../../packages/task-events/src/projector.js";
import { browserSession, stream } from "./http-fixtures.mjs";
import { startWorkbench } from "./server.mjs";

// Reproduce each client's disconnects and cursor rewinds across runs.
function randomSequence(seed) {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % limit;
  };
}

function get(url, cookie, path, cursor, timeoutMs = 10_000) {
  const headers = { cookie };
  if (cursor !== undefined) headers["last-event-id"] = String(cursor);
  return fetch(`${url}${path}`, { headers, signal: AbortSignal.timeout(timeoutMs) });
}

async function* events(url, cookie, runId, cursor, timeoutMs) {
  yield* stream(await get(url, cookie, `/api/runs/${runId}/events`, cursor, timeoutMs));
}

async function createOfficeArtifacts(app, cookie) {
  const response = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { cookie, origin: app.url, "content-type": "application/json" },
    body: JSON.stringify({ requestId: randomUUID() }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 201);
  const { runId } = await response.json();
  let finished;
  const artifacts = [];
  for await (const event of events(app.url, cookie, runId, undefined, 130_000)) {
    if (event.type === "artifact.created") artifacts.push(event.payload);
    if (event.type === "run.finished") finished = event;
  }
  assert.equal(finished?.payload.status, "SUCCEEDED");
  assert.equal(artifacts.length, 2);
  return { runId, artifacts };
}

async function seedReplayRun(connectionString, outputRoot, cookie, source) {
  const owner = cookie.split("=")[1];
  const store = await openLocalStore(connectionString);
  try {
    const run = await store.addRun(owner, randomUUID());
    const committed = await store.readEvents(owner, run.runId, 0);
    const append = async (type, payload) => {
      committed.push(await store.append(run.runId, type, payload));
    };
    await append("run.starting", {});
    await append("run.started", {});
    for (let step = 1; step <= 130; step += 1) {
      await append("step.completed", { step });
      // A malformed terminal transition must neither stop the stream nor change state.
      if (step === 66) await append("run.finished", { status: "RUNNING" });
    }
    for (const artifact of source.artifacts) await append("artifact.created", artifact);
    await append("run.finished", { status: "SUCCEEDED" });
    await append("run.started", {});
    await append("usage.updated", { tokens: 123 });
    await cp(join(outputRoot, source.runId), join(outputRoot, run.runId), { recursive: true, force: false, errorOnExist: true });
    return { ...run, committed };
  } finally {
    await store.close();
  }
}

async function replayWithDisconnects(url, cookie, run, seed) {
  const choice = randomSequence(seed);
  const projection = createRunProjection(run.taskId, run.runId);
  const seen = [];
  let replays = 0;
  let disconnects = 0;
  while (projection.lastSeq < run.committed.length) {
    const rewind = Math.min(projection.lastSeq, choice(5));
    const cursor = projection.lastSeq - rewind;
    const segmentSize = 8 + choice(12);
    let received = 0;
    for await (const event of events(url, cookie, run.runId, cursor)) {
      received += 1;
      assert.deepEqual(event, run.committed[cursor + received - 1]);
      const projected = applyRunEvent(projection, event);
      if (projected.cursorAdvanced) seen.push(event);
      else replays += 1;
      if (received === segmentSize && projection.lastSeq < run.committed.length) {
        disconnects += 1;
        break; // Cancels the network response body mid replay.
      }
    }
    assert.ok(received > rewind, "A reconnect must make progress after replaying older events");
    if (received < segmentSize) assert.equal(projection.lastSeq, run.committed.length, "SSE ended before the stored cursor");
  }
  assert.deepEqual(seen, run.committed);
  assert.equal(projection.status, "SUCCEEDED");
  assert.ok(disconnects > 0 && replays > 0);
  return { seed, disconnects, duplicateEventsIgnored: replays };
}

test("SSE replays a long run across disconnects and a restart without losing its artifacts", {
  timeout: 150_000,
}, async () => {
  const connectionString = process.env.GWORK_WORKBENCH_DATABASE_URL;
  const outputRoot = join(process.env.GWORK_WORKBENCH_OUTPUT, "long-replay");
  await mkdir(outputRoot, { mode: 0o700 });
  let app = await startWorkbench({ connectionString, outputRoot });
  try {
    const owner = await browserSession(app.url);
    const other = await browserSession(app.url);
    const source = await createOfficeArtifacts(app, owner);
    await app.close();
    app = undefined;
    const run = await seedReplayRun(connectionString, outputRoot, owner, source);
    assert.ok(run.committed.length > 128, "Exercise at least three storage pages");
    app = await startWorkbench({ connectionString, outputRoot });
    const path = `/api/runs/${run.runId}`;
    assert.equal((await get(app.url, other, `${path}/events`)).status, 404);

    // First replay without a reconnect. This catches a premature EOF even
    // when a reconnect would eventually happen to recover the missing suffix.
    const all = [];
    for await (const event of events(app.url, owner, run.runId)) all.push(event);
    assert.equal(all.length, run.committed.length, "SSE ended before the stored cursor");
    assert.deepEqual(all.map(({ seq }) => seq), run.committed.map(({ seq }) => seq));
    const clients = await Promise.all([11, 29, 73].map((seed) => replayWithDisconnects(app.url, owner, run, seed)));

    const snapshot = await get(app.url, owner, path);
    assert.equal(snapshot.status, 200);
    const data = await snapshot.json();
    assert.equal(data.status, "SUCCEEDED");
    assert.equal(data.lastSeq, run.committed.length);
    assert.equal(data.artifactError, undefined);
    assert.equal(data.artifacts.length, 2, "Artifacts committed past the first page must be available");
    for (const artifact of source.artifacts) {
      assert.equal((await get(app.url, other, `${path}/files/${artifact.name}`)).status, 404);
      const download = await get(app.url, owner, `${path}/files/${artifact.name}`);
      assert.equal(download.status, 200);
      const bytes = Buffer.from(await download.arrayBuffer());
      assert.equal(createHash("sha256").update(bytes).digest("hex"), artifact.sha256);
    }
    console.log(JSON.stringify({ persistedEvents: run.committed.length, clients, artifacts: data.artifacts.length }));
  } finally {
    await app?.close();
  }
});
