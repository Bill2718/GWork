import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { openLocalStore } from "../../packages/task-events/src/local-store.js";
import { browserSession, stream } from "./http-fixtures.mjs";
import { startWorkbench } from "./server.mjs";

const exec = promisify(execFile);
const commandOptions = { timeout: 25_000, maxBuffer: 4 * 1024 * 1024 };
const databaseArgs = ["--username=postgres", "--dbname=gwork_workbench"];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function get(app, cookie, path, after) {
  const headers = { cookie };
  if (after !== undefined) headers["last-event-id"] = String(after);
  return fetch(`${app.url}${path}`, { headers, signal: AbortSignal.timeout(45_000) });
}

async function submit(app, cookie, requestId, expectedStatus) {
  const response = await fetch(`${app.url}/api/runs`, {
    method: "POST",
    headers: { cookie, origin: app.url, "content-type": "application/json" },
    body: JSON.stringify({ requestId }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, expectedStatus);
  return response.json();
}

async function collectEvents(app, cookie, path, after) {
  const events = [];
  for await (const event of stream(await get(app, cookie, `${path}/events`, after))) {
    events.push(event);
  }
  return events;
}

async function snapshot(app, cookie, path) {
  const response = await get(app, cookie, path);
  assert.equal(response.status, 200);
  const run = await response.json();
  const files = [];
  for (const { name, sha256 } of run.artifacts) {
    const download = await get(app, cookie, `${path}/files/${name}`);
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.equal(digest(bytes), sha256);
    files.push({ name, sha256, bytes: bytes.length });
  }
  return { run, files };
}

async function verifyTestDatabase(container, testId, connectionString) {
  const database = new URL(connectionString);
  const { stdout: address } = await exec("docker", ["port", container, "5432/tcp"], commandOptions);
  const { stdout: label } = await exec("docker", [
    "inspect", "--format", '{{index .Config.Labels "com.gwork.workbench-test"}}', container,
  ], commandOptions);
  assert.ok(label.trim() === testId && address.trim() === database.host &&
    database.hostname === "127.0.0.1" && database.pathname === "/gwork_workbench",
  "Use the two disposable databases created by run.sh restore");
}

async function restoreArchive(target, archive) {
  const restored = exec("docker", [
    "exec", "-i", target, "pg_restore", ...databaseArgs,
    "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl",
  ], commandOptions);
  // pg_restore reports an early exit itself if it stops consuming the archive.
  restored.child.stdin.on("error", () => {});
  restored.child.stdin.end(archive);
  await restored;
}

test("restores committed runs, session boundaries and Office files into an empty database", {
  timeout: 160_000,
}, async () => {
  const testId = process.env.GWORK_WORKBENCH_RESTORE_ID;
  assert.match(testId, /^[a-f0-9]{12}$/u);
  const source = `gwork-workbench-${testId}-source`;
  const target = `gwork-workbench-${testId}-target`;
  const sourceConnection = process.env.GWORK_WORKBENCH_DATABASE_URL;
  const targetConnection = process.env.GWORK_WORKBENCH_RESTORE_DATABASE_URL;
  assert.ok(sourceConnection && targetConnection && sourceConnection !== targetConnection);
  const output = process.env.GWORK_WORKBENCH_OUTPUT;
  assert.match(basename(output), new RegExp(`^gwork-workbench-${testId}\\.[a-zA-Z0-9]{6}$`, "u"));
  const sourceArtifacts = join(output, "source-artifacts");
  const backup = join(output, "backup");
  const restoredArtifacts = join(output, "restored-artifacts");
  await Promise.all([
    verifyTestDatabase(source, testId, sourceConnection),
    verifyTestDatabase(target, testId, targetConnection),
  ]);
  const { stdout: databaseVersion } = await exec("docker", [
    "exec", source, "postgres", "--version",
  ], commandOptions);
  await mkdir(backup, { mode: 0o700 });

  const customers = [];
  let unfinishedPath;
  let sourceApp = await startWorkbench({ connectionString: sourceConnection, outputRoot: sourceArtifacts });
  try {
    for (let index = 0; index < 2; index += 1) {
      const cookie = await browserSession(sourceApp.url);
      const requestId = randomUUID();
      const run = await submit(sourceApp, cookie, requestId, 201);
      const path = `/api/runs/${run.runId}`;
      const events = await collectEvents(sourceApp, cookie, path);
      assert.equal(events.at(-1)?.payload.status, "SUCCEEDED");
      const state = await snapshot(sourceApp, cookie, path);
      assert.equal(state.files.length, 2);
      assert.equal(state.run.preview.total, 5);
      customers.push({ cookie, requestId, run, path, events, state });
    }
    assert.notEqual(customers[0].cookie, customers[1].cookie);
    assert.notEqual(customers[0].run.runId, customers[1].run.runId);
    await sourceApp.close();
    sourceApp = undefined;

    const store = await openLocalStore(sourceConnection);
    try {
      const owner = customers[0].cookie.split("=")[1];
      const { runId } = await store.addRun(owner, randomUUID());
      await store.append(runId, "run.starting", {});
      await store.append(runId, "run.started", {});
      unfinishedPath = `/api/runs/${runId}`;
    } finally {
      await store.close();
    }
    const { stdout: archive } = await exec("docker", [
      "exec", source, "pg_dump", ...databaseArgs, "--format=custom", "--no-owner", "--no-acl",
    ], { ...commandOptions, encoding: "buffer" });
    assert.equal(archive.subarray(0, 5).toString(), "PGDMP");
    const archivePath = join(backup, "database.dump");
    await writeFile(archivePath, archive, { mode: 0o600, flag: "wx" });
    await cp(sourceArtifacts, join(backup, "artifacts"), { recursive: true, force: false, errorOnExist: true });
    await exec("docker", ["stop", source], commandOptions);
    const { stdout: running } = await exec("docker", ["ps", "-q", "--filter", `name=^/${source}$`], commandOptions);
    assert.equal(running.trim(), "");
    // This path is within the temporary test directory created by run.sh.
    await rm(sourceArtifacts, { recursive: true });
    await assert.rejects(access(sourceArtifacts), { code: "ENOENT" });

    const startRestore = performance.now();
    const { stdout: empty } = await exec("docker", [
      "exec", target, "psql", "-XAt", ...databaseArgs, "-c",
      "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'",
    ], commandOptions);
    assert.equal(empty.trim(), "0");
    const dump = await readFile(archivePath);
    assert.equal(digest(dump), digest(archive));
    await restoreArchive(target, dump);
    await cp(join(backup, "artifacts"), restoredArtifacts, { recursive: true, force: false, errorOnExist: true });

    const restored = await startWorkbench({ connectionString: targetConnection, outputRoot: restoredArtifacts });
    try {
      let recoveredEvents = 0;
      let recoveredFiles = 0;
      for (const [index, saved] of customers.entries()) {
        const other = customers[1 - index].cookie;
        const events = await collectEvents(restored, saved.cookie, saved.path);
        assert.deepEqual(events, saved.events);
        assert.deepEqual(await collectEvents(restored, saved.cookie, saved.path, 1), saved.events.slice(1));
        assert.deepEqual(await snapshot(restored, saved.cookie, saved.path), saved.state);
        assert.deepEqual(await submit(restored, saved.cookie, saved.requestId, 200), saved.run);
        assert.equal((await get(restored, other, saved.path)).status, 404);
        assert.equal((await get(restored, other, `${saved.path}/events`)).status, 404);
        for (const { name } of saved.state.files) {
          assert.equal((await get(restored, other, `${saved.path}/files/${name}`)).status, 404);
        }
        recoveredEvents += events.length;
        recoveredFiles += saved.state.files.length;
      }
      const unfinished = await collectEvents(restored, customers[0].cookie, unfinishedPath);
      assert.deepEqual(unfinished.map(({ type }) => type), [
        "run.queued", "run.starting", "run.started", "run.finished",
      ]);
      assert.equal(unfinished[3].payload.status, "INTERRUPTED");
      assert.equal((await get(restored, customers[0].cookie, `${unfinishedPath}/files/weekly-report.docx`)).status, 404);
      const report = {
        fixture: "synthetic-workbench",
        completedRuns: customers.length,
        recoveredEvents,
        recoveredFiles,
        recoveredInFlightEvents: unfinished.length - 1,
        unfinishedRunsMarkedInterrupted: 1,
        databaseVersion: databaseVersion.trim(),
        restoreElapsedMs: Math.round(performance.now() - startRestore),
        dumpSha256: digest(dump),
      };
      if (process.env.GWORK_RESTORE_REPORT) {
        await writeFile(process.env.GWORK_RESTORE_REPORT, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      }
      console.log(JSON.stringify(report));
    } finally {
      await restored.close();
    }
  } finally {
    await sourceApp?.close();
  }
});
