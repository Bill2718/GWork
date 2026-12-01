import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openLocalStore } from "../../packages/task-events/src/local-store.js";
import { applyRunEvent, createRunProjection } from "../../packages/task-events/src/projector.js";
import { startWorkbench } from "./server.mjs";

async function browserSession(url) {
  const response = await fetch(url);
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.match(cookie, /^gwork_demo=[0-9a-f-]+$/u);
  assert.match(await response.text(), /GWork/u);
  return cookie;
}

async function* stream(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/u);
  let pending = "";
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    pending += text;
    let separator = pending.indexOf("\n\n");
    while (separator >= 0) {
      const [id, data] = pending.slice(0, separator).split("\n");
      pending = pending.slice(separator + 2);
      const event = JSON.parse(data.slice("data: ".length));
      assert.equal(id, `id: ${event.seq}`);
      yield event;
      separator = pending.indexOf("\n\n");
    }
  }
  assert.equal(pending, "");
}

test("workbench submits, reconnects, downloads and survives a server restart", { timeout: 150_000 }, async () => {
  const options = {
    connectionString: process.env.GWORK_WORKBENCH_DATABASE_URL,
    outputRoot: process.env.GWORK_WORKBENCH_OUTPUT,
  };
  let app = await startWorkbench(options);
  try {
    const cookie = await browserSession(app.url);
    const other = await browserSession(app.url);
    assert.notEqual(cookie, other);
    const requestId = randomUUID();
    const post = (origin) => fetch(`${app.url}/api/runs`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ requestId }),
    });
    assert.equal((await post("https://example.invalid")).status, 403);
    const [first, repeat] = await Promise.all([post(app.url), post(app.url)]);
    assert.deepEqual([first.status, repeat.status].sort(), [200, 201]);
    const { taskId, runId } = await first.json();
    assert.deepEqual(await repeat.json(), { taskId, runId });
    assert.notEqual(taskId, runId);

    const endpoint = `/api/runs/${runId}`;
    const get = (path, headers = {}, activeCookie = cookie) =>
      fetch(`${app.url}${path}`, { headers: { cookie: activeCookie, ...headers }, signal: AbortSignal.timeout(130_000) });
    assert.equal((await get(endpoint, {}, other)).status, 404);
    assert.equal((await get(`${endpoint}/events`, {}, other)).status, 404);
    assert.equal((await get(`${endpoint}/events`, { "last-event-id": "-1" })).status, 400);
    assert.equal((await get(`${endpoint}/events`, { "last-event-id": "999999" })).status, 409);

    const projection = createRunProjection(taskId, runId);
    const firstStream = await get(`${endpoint}/events`);
    for await (const event of stream(firstStream)) {
      assert.equal(event.type, "run.queued");
      assert.equal(applyRunEvent(projection, event).cursorAdvanced, true);
      break; // Cancels the HTTP body before connecting with Last-Event-ID.
    }
    assert.equal(projection.lastSeq, 1);
    const latest = await get(`${endpoint}/events`, { "last-event-id": String(projection.lastSeq) });
    const observed = [];
    for await (const event of stream(latest)) {
      assert.equal(applyRunEvent(projection, event).cursorAdvanced, true);
      observed.push(event);
    }
    assert.deepEqual(observed.map(({ type }) => type), [
      "run.starting", "run.started", "artifact.created", "artifact.created", "run.finished",
    ]);
    assert.equal(projection.status, "SUCCEEDED");
    assert.equal(projection.lastSeq, 6);
    for await (const event of stream(await get(`${endpoint}/events`))) {
      assert.equal(applyRunEvent(projection, event).cursorAdvanced, false);
    }
    const data = await (await get(endpoint)).json();
    assert.equal(data.status, "SUCCEEDED");
    assert.equal(data.lastSeq, 6);
    assert.equal(data.preview.total, 5);
    assert.equal(data.preview.completed, 2);
    assert.deepEqual(data.preview.risks.map(({ id }) => id), ["P-02", "P-05"]);
    assert.deepEqual(data.preview.decisions.map(({ source }) => source), ["meeting.md#D-01", "meeting.md#D-02"]);
    assert.deepEqual(data.artifacts.map(({ name }) => name), ["weekly-report.docx", "risk-register.xlsx"]);
    for (const { name, sha256 } of data.artifacts) {
      const committed = observed.find(({ type, payload }) => type === "artifact.created" && payload.name === name);
      assert.equal(committed.payload.sha256, sha256);
      assert.equal((await get(`${endpoint}/files/${name}`, {}, other)).status, 404);
      const response = await get(`${endpoint}/files/${name}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-disposition"), `attachment; filename="${name}"`);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 2).toString(), "PK");
      assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
    }
    assert.equal((await get(`${endpoint}/files/evidence.json`)).status, 404);

    await app.close();
    app = undefined;
    const store = await openLocalStore(options.connectionString);
    let orphan;
    try {
      const scope = cookie.split("=")[1];
      orphan = await store.addRun(scope, randomUUID());
      await store.append(orphan.runId, "run.starting", {});
      await store.append(orphan.runId, "run.started", {});
    } finally {
      await store.close();
    }
    app = await startWorkbench(options);
    assert.deepEqual(await (await get(endpoint)).json(), data);
    assert.equal((await get(`${endpoint}/files/weekly-report.docx`)).status, 200);
    let interruptions = 0;
    for await (const event of stream(await get(`/api/runs/${orphan.runId}/events`, { "last-event-id": "3" }))) {
      assert.equal(event.seq, 4);
      assert.equal(event.type, "run.finished");
      assert.equal(event.payload.status, "INTERRUPTED");
      interruptions += 1;
    }
    assert.equal(interruptions, 1);
    assert.equal((await get(`/api/runs/${orphan.runId}/files/weekly-report.docx`)).status, 404);

    // A changed local manifest may pass its own checks but cannot override the committed record.
    const manifestPath = join(options.outputRoot, runId, "evidence.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.report.completed = 5;
    await writeFile(manifestPath, JSON.stringify(manifest));
    const unavailable = await (await get(endpoint)).json();
    assert.equal(unavailable.status, "SUCCEEDED");
    assert.equal(unavailable.artifactError, true);
    assert.deepEqual(unavailable.artifacts, []);
    assert.equal((await get(`${endpoint}/files/weekly-report.docx`)).status, 409);
  } finally {
    await app?.close();
  }
});
