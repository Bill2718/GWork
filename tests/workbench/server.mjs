import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openLocalStore } from "../../packages/task-events/src/local-store.js";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const terminal = new Set(["SUCCEEDED", "FAILED", "INTERRUPTED", "CANCELLED"]);
const documentTypes = new Map([
  ["weekly-report.docx", ["项目周报", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]],
  ["risk-register.xlsx", ["进度与风险清单", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]],
]);
const staticFiles = new Map([
  ["/", ["tests/workbench/public/index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["tests/workbench/public/style.css", "text/css; charset=utf-8"]],
  ["/workbench.js", ["tests/workbench/public/workbench.js", "text/javascript; charset=utf-8"]],
  ["/task-events/projector.js", ["packages/task-events/src/projector.js", "text/javascript; charset=utf-8"]],
]);

function json(response, status, data) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(data));
}

function owner(request) {
  const token = request.headers.cookie?.match(/(?:^|;\s*)gwork_demo=([0-9a-f-]+)(?:;|$)/u)?.[1];
  return uuid.test(token ?? "") ? token : undefined;
}

async function getRequestId(request) {
  if (request.headers["content-type"] !== "application/json") return undefined;
  let body = "";
  request.setEncoding("utf8");
  for await (const part of request) {
    body += part;
    if (body.length > 256) return undefined;
  }
  try {
    const data = JSON.parse(body);
    return data && Object.keys(data).length === 1 && typeof data.requestId === "string" &&
      uuid.test(data.requestId) ? data.requestId : undefined;
  } catch {
    return undefined;
  }
}

async function verifiedReport(directory) {
  const manifest = await readFile(join(directory, "evidence.json"));
  const evidence = JSON.parse(manifest.toString("utf8"));
  if (evidence.scenario !== "project-weekly" || evidence.model !== "synthetic-messages-loopback" ||
      evidence.sdk.terminal.reason !== "completed" || evidence.checks.sourceFactsMatch !== true ||
      evidence.checks.inputFilesUnchanged !== true || evidence.checks.readback.docx !== true ||
      evidence.checks.readback.xlsx !== true ||
      !evidence.report || evidence.artifacts.length !== documentTypes.size) {
    throw new Error("Invalid report evidence");
  }
  const files = new Map();
  for (const [name, [label, contentType]] of documentTypes) {
    const expected = evidence.artifacts.find(({ file }) => file === name);
    const bytes = await readFile(join(directory, name));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (!expected || expected.size !== bytes.length || expected.sha256 !== sha256) {
      throw new Error("File integrity verification failed");
    }
    files.set(name, { label, sha256, contentType, bytes });
  }
  return { files, preview: evidence.report, manifestSha256: createHash("sha256").update(manifest).digest("hex") };
}

async function committedReport(store, scope, runId, directory) {
  const events = await store.readEvents(scope, runId, 0);
  const committed = events?.filter(({ type }) => type === "artifact.created");
  if (committed?.length !== documentTypes.size) throw new Error("Artifact records unavailable");
  const report = await verifiedReport(directory);
  for (const [name, { sha256 }] of report.files) {
    if (!committed.some(({ payload }) =>
      payload.name === name && payload.sha256 === sha256 && payload.manifestSha256 === report.manifestSha256)) {
      throw new Error("Report does not match the committed Run");
    }
  }
  return report;
}

async function streamEvents(store, scope, run, request, response) {
  const header = request.headers["last-event-id"] ?? "0";
  let cursor = Number(header);
  if (typeof header !== "string" || !/^(0|[1-9][0-9]*)$/u.test(header) ||
      !Number.isSafeInteger(cursor)) return json(response, 400, { code: "INVALID_CURSOR" });
  if (cursor > run.lastSeq) return json(response, 409, { code: "CURSOR_AHEAD" });

  const abort = new AbortController();
  const disconnected = () => abort.abort();
  response.once("close", disconnected);
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "x-accel-buffering": "no" });
  response.flushHeaders();
  try {
    let next = run;
    while (!abort.signal.aborted) {
      const events = await store.readEvents(scope, run.runId, cursor);
      if (!events || abort.signal.aborted) break;
      for (const event of events) {
        if (!response.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)) {
          await once(response, "drain", { signal: abort.signal });
        }
        cursor = event.seq;
        if (event.type === "run.finished") {
          response.end();
          return;
        }
      }
      next = await store.getRun(scope, run.runId);
      if (!next || (terminal.has(next.status) && cursor >= next.lastSeq)) break;
      if (!events.length) await delay(120, undefined, { signal: abort.signal });
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    response.off("close", disconnected);
  }
  if (!response.destroyed) response.end();
}

export async function startWorkbench({ connectionString, outputRoot, port = 0 }) {
  const database = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(database.protocol) ||
      database.hostname !== "127.0.0.1" || !database.port || database.search ||
      database.pathname !== "/gwork_workbench") {
    throw new Error("Use the dedicated gwork_workbench PostgreSQL database on 127.0.0.1 with an explicit port");
  }
  await mkdir(outputRoot, { recursive: true, mode: 0o700 });
  const store = await openLocalStore(connectionString);
  const shutdown = new AbortController();
  const executionEnv = Object.fromEntries(
    ["PATH", "HOME", "TMPDIR"].map((key) => [key, process.env[key]]),
  );
  let queue = Promise.resolve();
  async function executeRun(runId) {
    try {
      if (shutdown.signal.aborted) throw new Error("Service stopped before execution");
      await store.append(runId, "run.starting", {});
      const directory = join(outputRoot, runId);
      const execution = execute(process.execPath, [
        "tests/integration/project-weekly-poc.mjs", directory,
      ], { cwd: root, env: executionEnv, signal: shutdown.signal, timeout: 120_000 });
      // Attach the rejection handler immediately while recording the process start.
      const result = execution.then(() => true, () => false);
      let completed = false;
      try {
        if (!execution.child.pid) throw new Error("Report process did not start");
        await store.append(runId, "run.started", {});
      } finally {
        completed = await result;
      }
      if (!completed) throw new Error("Report workflow failed");
      const { files, manifestSha256 } = await verifiedReport(directory);
      for (const [name, { label, sha256 }] of files) {
        await store.append(runId, "artifact.created", { name, label, sha256, manifestSha256 });
      }
      await store.append(runId, "run.finished", { status: "SUCCEEDED" });
    } catch {
      const status = shutdown.signal.aborted ? "INTERRUPTED" : "FAILED";
      await store.append(runId, "run.finished", { status, reason: "workflow-exit" })
        .catch(() => console.error("Unable to record workflow exit"));
    }
  }

  const server = createServer(async (request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("content-security-policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const address = server.address();
    const host = `127.0.0.1:${address.port}`;
    const scope = owner(request);
    try {
      if (request.headers.host !== host) return json(response, 421, { code: "INVALID_HOST" });
      const path = request.url ?? "";
      const file = staticFiles.get(path);
      if (request.method === "GET" && file) {
        if (path === "/" && !scope) {
          response.setHeader("set-cookie", `gwork_demo=${randomUUID()}; HttpOnly; SameSite=Strict; Path=/`);
        }
        const [name, contentType] = file;
        const body = await readFile(join(root, name));
        return response.writeHead(200, { "content-type": contentType }).end(body);
      }
      if (path === "/api/runs" && request.method === "POST") {
        if (!scope || request.headers.origin !== `http://${host}`) {
          return json(response, 403, { code: "FORBIDDEN" });
        }
        const requestId = await getRequestId(request);
        if (!requestId) return json(response, 400, { code: "INVALID_REQUEST" });
        if (shutdown.signal.aborted) return json(response, 503, { code: "UNAVAILABLE" });
        const { runId, taskId, created } = await store.addRun(scope, requestId);
        if (created) {
          queue = queue.then(() => executeRun(runId));
        }
        return json(response, created ? 201 : 200, { runId, taskId });
      }
      const target = path.match(/^\/api\/runs\/([0-9a-f-]+)(?:\/(events|files\/([a-z.-]+)))?$/u);
      if (!scope || !target || !uuid.test(target[1]) || request.method !== "GET") {
        return json(response, 404, { code: "NOT_FOUND" });
      }
      const [, runId, action, name] = target;
      const run = await store.getRun(scope, runId);
      if (!run) return json(response, 404, { code: "NOT_FOUND" });
      if (action === "events") return await streamEvents(store, scope, run, request, response);
      if (run.status !== "SUCCEEDED") {
        return action ? json(response, 404, { code: "NOT_FOUND" }) : json(response, 200, { ...run, artifacts: [] });
      }
      let result;
      try {
        result = await committedReport(store, scope, runId, join(outputRoot, runId));
      } catch {
        return action ? json(response, 409, { code: "ARTIFACT_UNAVAILABLE" }) :
          json(response, 200, { ...run, artifacts: [], artifactError: true });
      }
      const { files, preview } = result;
      if (!action) {
        const artifacts = Array.from(files, ([name, { label, sha256 }]) => ({ name, label, sha256 }));
        return json(response, 200, { ...run, artifacts, preview });
      }
      const artifact = files.get(name);
      if (!artifact) return json(response, 404, { code: "NOT_FOUND" });
      return response.writeHead(200, {
        "content-type": artifact.contentType,
        "content-disposition": `attachment; filename="${name}"`,
        "content-length": artifact.bytes.length,
      }).end(artifact.bytes);
    } catch {
      if (response.headersSent || response.destroyed) return response.destroy();
      return json(response, 500, { code: "WORKBENCH_ERROR" });
    }
  });
  try {
    await store.interruptUnfinished();
    const listening = once(server, "listening");
    server.listen(port, "127.0.0.1");
    await listening;
  } catch (error) {
    await store.close();
    throw error;
  }

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      shutdown.abort();
      const closed = new Promise((done) => server.close(done));
      server.closeAllConnections();
      await closed;
      await queue;
      await store.close();
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.GWORK_WORKBENCH_DATABASE_URL) throw new Error("Set GWORK_WORKBENCH_DATABASE_URL");
  const app = await startWorkbench({
    connectionString: process.env.GWORK_WORKBENCH_DATABASE_URL,
    outputRoot: resolve(process.env.GWORK_WORKBENCH_OUTPUT ?? ".poc/workbench-runs"),
    port: Number(process.env.GWORK_WORKBENCH_PORT ?? "5188"),
  });
  console.log(`GWork 合成工作台 ${app.url}`);
  await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
  await app.close();
}
