import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DshPocRun } from "../dist/poc.js";

const runtimeName = "deepseek-harness-sdk-runtime";
const firstPrompt = "GWork synthetic prior user message";
const fixtureReply = "GWork synthetic model reply";

function writeReply(response) {
  const frames = [
    ["message_start", { message: { id: "gwork-fixture", model: "deepseek-v4-pro", usage: { input_tokens: 5, output_tokens: 0 } } }],
    ["content_block_start", { index: 0, content_block: { type: "text", text: fixtureReply } }],
    ["content_block_stop", { index: 0 }],
    ["message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }],
    ["message_stop", {}],
  ];
  response.end(frames.map(([type, fields]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`).join(""));
}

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

test("official SDK forwards an approval request and commits a rejection", { timeout: 30_000 }, async (t) => {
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
  const rejectedTools = [];
  const run = new DshPocRun({ ...options, approvalFixturePatch: patch }, "gwork-approval");
  try {
    await run.open((toolName) => rejectedTools.push(toolName));
    const result = await run.prompt("GWork synthetic approval probe");
    validateCompleted(result);
    assert.deepEqual(rejectedTools, ["gwork-fixture-operation"]);
    const asked = result.events.find((event) => event.type === "approval/asked");
    const decided = result.events.find((event) => event.type === "approval/decided");
    assert.ok(asked && decided);
    assert.equal(decided.data.id, asked.data.id);
    assert.equal(decided.data.outcome, "rejected");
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
