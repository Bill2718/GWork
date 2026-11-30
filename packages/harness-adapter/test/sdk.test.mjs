import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DshPocRun } from "../dist/poc.js";
import { fixtureReply, writeReply } from "./fixtures/messages.mjs";

const runtimeName = "deepseek-harness-sdk-runtime";
const firstPrompt = "GWork synthetic prior user message";

async function modelFixture(t, { hold = false } = {}) {
  const requests = [];
  const arrived = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      try {
        requests.push(JSON.parse(body));
      } catch {
        response.writeHead(400).end();
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.on("close", () => disconnected.resolve());
      response.flushHeaders();
      arrived.resolve();
      if (!hold) writeReply(response);
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  });
  return { port: server.address().port, requests, arrived: arrived.promise, disconnected: disconnected.promise };
}

async function runtimeOptions(t, fixturePort) {
  const workspace = await mkdtemp(join(tmpdir(), "gwork-dsh-sdk-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  return { workspace, home: join(workspace, "dsh"), fixturePort };
}

function validateCompleted(result) {
  assert.ok(result.messageId.length > 0);
  assert.ok(result.events.some((event) =>
    event.type === "assistant/message" && JSON.stringify(event.data).includes(fixtureReply)
  ));
  const terminal = result.events.findLast((event) => event.type === "turn/end");
  assert.equal(terminal?.data.reason.kind, "completed");
  assert.ok(result.events.every(({ sourceSeq }, index, events) =>
    Number.isSafeInteger(sourceSeq) && (index === 0 || sourceSeq > events[index - 1].sourceSeq)
  ));
}

test("official SDK admits a literal prompt and restores committed history in a new process", { timeout: 40_000 }, async (t) => {
  const model = await modelFixture(t);
  const options = await runtimeOptions(t, model.port);
  const first = new DshPocRun(options, "gwork-history");
  let initial;
  try {
    assert.equal(await first.open(), runtimeName);
    initial = await first.prompt(firstPrompt);
    validateCompleted(initial);
  } finally {
    await first.close();
  }

  const restarted = new DshPocRun(options, "gwork-history");
  try {
    assert.equal(await restarted.open(), runtimeName);
    await restarted.restoreHistory();
    assert.equal(model.requests.length, 1);
    const resumed = await restarted.prompt("GWork synthetic follow-up");
    validateCompleted(resumed);
    assert.ok(resumed.events[0].sourceSeq > initial.events.at(-1).sourceSeq);
    const messages = JSON.stringify(model.requests[1].messages);
    assert.ok(messages.includes(firstPrompt));
    assert.ok(messages.includes(fixtureReply));
  } finally {
    await restarted.close();
  }

  assert.equal(model.requests.length, 2);
  for (const request of model.requests) {
    assert.equal(request.model, "deepseek-v4-pro");
    assert.equal(request.max_tokens, 256);
    assert.deepEqual(request.tools ?? [], []);
  }
});

test("failed initialization closes the SDK runtime and prevents reopening", { timeout: 30_000 }, async (t) => {
  const model = await modelFixture(t);
  const options = await runtimeOptions(t, model.port);
  const run = new DshPocRun({ ...options, initializeTimeoutMs: 1 }, "gwork-init-timeout");
  try {
    await assert.rejects(run.open(), { name: "RequestTimeoutError" });
    await assert.rejects(run.open(), /already been opened/);
    await assert.rejects(run.prompt("Cannot reuse failed initialization"), { name: "TransportClosedError" });
  } finally {
    await run.close();
  }
});

test("repeated open cannot replace the handler while initialization is pending", { timeout: 30_000 }, async (t) => {
  const model = await modelFixture(t);
  const options = await runtimeOptions(t, model.port);
  const run = new DshPocRun(options, "gwork-open-once");
  try {
    await assert.rejects(run.restoreHistory(), /not finished opening/);
    await assert.rejects(run.prompt("Before open"), /not finished opening/);
    const opening = run.open();
    await assert.rejects(run.open(), /already been opened/);
    await assert.rejects(run.restoreHistory(), /not finished opening/);
    await assert.rejects(run.prompt("During open"), /not finished opening/);
    assert.equal(await opening, runtimeName);
    await assert.rejects(run.open(), /already been opened/);
  } finally {
    await run.close();
  }
});

test("failed history restoration closes the runtime", { timeout: 30_000 }, async (t) => {
  const model = await modelFixture(t);
  const options = await runtimeOptions(t, model.port);
  const run = new DshPocRun(options, "gwork-missing-history");
  try {
    await run.open();
    await assert.rejects(run.restoreHistory());
    await assert.rejects(run.prompt("Cannot reuse failed restore"), { name: "TransportClosedError" });
    assert.equal(model.requests.length, 0);
  } finally {
    await run.close();
  }
});

async function approvalFixture(t) {
  let run;
  t.after(() => run?.close());
  const model = await modelFixture(t);
  const options = await runtimeOptions(t, model.port);
  const patch = join(options.workspace, "approval.patch.yml");
  await writeFile(patch, JSON.stringify([{
    insert: [{
      id: "gwork-approval-fixture",
      name: fileURLToPath(new URL("./fixtures/approval.mjs", import.meta.url)),
      inject: ["approval"],
    }],
  }]));
  run = new DshPocRun({ ...options, fixturePatch: patch }, "gwork-approval");
  return { run, marker: join(options.workspace, "approved-operation.txt") };
}

for (const outcome of ["allowed-once", "rejected", "cancelled"]) {
  test(`official SDK approval ${outcome} settles the guarded operation`, { timeout: 30_000 }, async (t) => {
    const { run, marker } = await approvalFixture(t);
    const lateDecision = Promise.withResolvers();
    const observed = [];
    await run.open({
      timeoutMs: outcome === "cancelled" ? 100 : 5_000,
      decide({ toolName }, signal) {
        observed.push({ toolName, signal });
        return outcome === "cancelled" ? lateDecision.promise : outcome;
      },
    });
    const result = await run.prompt("GWork synthetic approval probe");
    validateCompleted(result);
    assert.deepEqual(observed.map(({ toolName }) => toolName), ["gwork-fixture-operation"]);
    const asked = result.events.find((event) => event.type === "approval/asked");
    const decided = result.events.find((event) => event.type === "approval/decided");
    assert.ok(asked && decided);
    assert.equal(decided.data.id, asked.data.id);
    assert.equal(decided.data.outcome, outcome);
    if (outcome === "allowed-once") {
      assert.equal(await readFile(marker, "utf8"), "allowed-once");
      return;
    }
    if (outcome === "cancelled") {
      assert.equal(observed[0].signal.aborted, true);
      lateDecision.resolve("allowed-once");
    }
    await run.close();
    await assert.rejects(readFile(marker), { code: "ENOENT" });
  });
}

test("closing the SDK aborts a pending approval without running the guarded operation", { timeout: 30_000 }, async (t) => {
  const { run, marker } = await approvalFixture(t);
  const awaitingApproval = Promise.withResolvers();
  const lateDecision = Promise.withResolvers();
  await run.open({
    timeoutMs: 10_000,
    decide(_request, signal) {
      awaitingApproval.resolve(signal);
      return lateDecision.promise;
    },
  });
  const prompt = run.prompt("GWork synthetic stop during approval").then(
    () => undefined,
    (error) => error,
  );
  const signal = await Promise.race([
    awaitingApproval.promise,
    prompt.then((error) => { throw error ?? new Error("Prompt finished before approval"); }),
  ]);
  const closing = run.close();
  assert.equal(signal.aborted, true);
  lateDecision.resolve("allowed-once");
  await closing;
  await prompt;
  await assert.rejects(readFile(marker), { code: "ENOENT" });
});

test("SDK wait timeout closes the runtime before a late approval can take effect", { timeout: 30_000 }, async (t) => {
  const model = await modelFixture(t);
  const options = await runtimeOptions(t, model.port);
  const fixture = join(options.workspace, "delayed-approval.mjs");
  const original = await readFile(new URL("./fixtures/approval.mjs", import.meta.url), "utf8");
  await writeFile(fixture, original.replace(
    '    const outcome = await ctx.approval.request({',
    '    await new Promise((resolve) => setTimeout(resolve, 800));\n    const outcome = await ctx.approval.request({',
  ));
  const patch = join(options.workspace, "delayed-approval.patch.yml");
  await writeFile(patch, JSON.stringify([{
    insert: [{ id: "gwork-approval-fixture", name: fixture, inject: ["approval"] }],
  }]));
  const run = new DshPocRun({
    ...options, fixturePatch: patch, requestTimeoutMs: 1_200,
  }, "gwork-timeout");
  const pendingDecision = Promise.withResolvers();
  const approvalStarted = Promise.withResolvers();
  try {
    await run.open({
      timeoutMs: 1_000,
      decide(_request, signal) {
        approvalStarted.resolve(signal);
        return pendingDecision.promise;
      },
    });
    const prompt = run.prompt("GWork delayed approval").then(
      () => { throw new Error("Expected SDK request timeout"); },
      (error) => error,
    );
    const signal = await Promise.race([
      approvalStarted.promise,
      prompt.then((error) => { throw error; }),
    ]);
    const error = await prompt;
    assert.equal(error.name, "RequestTimeoutError");
    assert.equal(signal.aborted, true);
    pendingDecision.resolve("allowed-once");
    await assert.rejects(readFile(join(options.workspace, "approved-operation.txt")), { code: "ENOENT" });
    await assert.rejects(run.prompt("Cannot reuse a timed-out runtime"), { name: "TransportClosedError" });
  } finally {
    await run.close();
  }
});

test("closing one active SDK process releases its request and another run completes", { timeout: 45_000 }, async (t) => {
  const stalled = await modelFixture(t, { hold: true });
  const normal = await modelFixture(t);
  const stopping = new DshPocRun(await runtimeOptions(t, stalled.port), "gwork-stop");
  const continuing = new DshPocRun(await runtimeOptions(t, normal.port), "gwork-continue");
  try {
    await Promise.all([stopping.open(), continuing.open()]);
    const pending = stopping.prompt("GWork synthetic held request").then(
      (result) => ({ result }),
      (error) => ({ error }),
    );
    await Promise.race([
      stalled.arrived,
      pending.then((outcome) => { throw outcome.error ?? new Error("Held request completed early"); }),
    ]);
    const otherResult = continuing.prompt("GWork independent request");
    const [independent] = await Promise.all([otherResult, stopping.close()]);
    validateCompleted(independent);
    await stalled.disconnected;
    const outcome = await pending;
    if (outcome.result) {
      const terminal = outcome.result.events.findLast((event) => event.type === "turn/end");
      assert.notEqual(terminal?.data.reason.kind, "completed");
    } else {
      assert.equal(outcome.error.name, "TransportClosedError");
    }
    await assert.rejects(stopping.prompt("Try to reuse a closed runtime"), { name: "TransportClosedError" });
  } finally {
    await Promise.allSettled([stopping.close(), continuing.close()]);
  }
});

test("200 synthetic runs meet the SDK lifecycle threshold", {
  skip: process.env.GWORK_SDK_SOAK !== "1",
  timeout: 600_000,
}, async (t) => {
  const model = await modelFixture(t);
  const root = await runtimeOptions(t, model.port);
  const total = 200;
  const failures = [];
  let assigned = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (assigned < total) {
      const index = assigned++;
      const workspace = join(root.workspace, `run-${index}`);
      await mkdir(workspace);
      const run = new DshPocRun({ ...root, workspace, home: join(workspace, "dsh") }, `gwork-soak-${index}`);
      try {
        try {
          assert.equal(await run.open(), runtimeName);
          validateCompleted(await run.prompt(`GWork synthetic lifecycle case ${index}`));
        } finally {
          await run.close();
        }
      } catch (error) {
        failures.push({ index, error: error.name });
      }
    }
  }));
  t.diagnostic(`Successful lifecycle checks: ${total - failures.length}/${total}`);
  assert.ok(failures.length / total < 0.01, JSON.stringify(failures));
});
