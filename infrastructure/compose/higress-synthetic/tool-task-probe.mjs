import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

const models = ["model-a", "model-b", "model-c"];
const taskSetSource = await readFile(new URL("./task-set.json", import.meta.url));
const taskSet = JSON.parse(taskSetSource.toString("utf8"));
const taskSetSha256 = createHash("sha256").update(taskSetSource).digest("hex");
assert.equal(taskSet.schemaVersion, 1);
assert.equal(taskSet.taskSetId, "gwork-procurement-readonly-v1");
assert.equal(taskSet.tasks.length, 1);
const runId = randomUUID();
const tool = {
  name: "lookup_order",
  description: "Read an order from the synthetic authorized fixture.",
  input_schema: {
    type: "object",
    properties: { order_id: { type: "string", enum: ["GWORK-P001"] } },
    required: ["order_id"],
    additionalProperties: false,
  },
};

function decodeEvents(body) {
  return body.split("\n\n").filter(Boolean).map((frame) => {
    const event = frame.match(/^event: ([^\n]+)$/mu)?.[1];
    const data = frame.match(/^data: (.+)$/mu)?.[1];
    assert.ok(event && data, `Malformed SSE frame: ${frame}`);
    return { event, data: JSON.parse(data) };
  });
}

async function post(model, body) {
  const start = performance.now();
  const response = await fetch(`http://gateway:8080/${model}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "gwork-synthetic-fixture" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4_000),
  });
  const firstByteMs = performance.now() - start;
  assert.equal(response.status, 200, `${model} returned ${response.status}`);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/u);
  assert.equal(response.headers.get("x-gwork-fixture"), model);
  const events = decodeEvents(await response.text());
  return { events, firstByteMs, latencyMs: performance.now() - start };
}

for (const model of models) {
  const task = taskSet.tasks[0];
  const taskStartedAt = new Date().toISOString();
  const taskStart = performance.now();
  const request = {
    model,
    max_tokens: 128,
    stream: true,
    tools: [tool],
    messages: [{ role: "user", content: task.userPrompt }],
  };
  const firstResponse = await post(model, request);
  const toolCallEvents = firstResponse.events;
  const toolCall = toolCallEvents.find(({ event, data }) =>
    event === "content_block_start" && data.content_block?.type === "tool_use"
  )?.data.content_block;
  assert.equal(toolCall?.name, task.toolName, `${model} did not request the expected read-only tool`);
  const partial = toolCallEvents.find(({ event, data }) =>
    event === "content_block_delta" && data.delta?.type === "input_json_delta"
  )?.data.delta.partial_json;
  assert.deepEqual(JSON.parse(partial), task.expectedToolInput);
  assert.equal(toolCallEvents.find(({ event }) => event === "message_delta")?.data.delta.stop_reason, "tool_use");

  // The test harness executes the allow-listed read-only fixture tool.
  const finalResponse = await post(model, {
    ...request,
    messages: [
      ...request.messages,
      { role: "assistant", content: [{ type: "tool_use", id: toolCall.id, name: toolCall.name, input: { order_id: "GWORK-P001" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: toolCall.id, content: JSON.stringify(task.toolResult) }] },
    ],
  });
  const finalEvents = finalResponse.events;
  const answer = finalEvents.find(({ event, data }) =>
    event === "content_block_delta" && data.delta?.type === "text_delta"
  )?.data.delta.text;
  for (const pattern of task.expectedAnswerPatterns) assert.ok(answer?.includes(pattern));
  assert.equal(finalEvents.find(({ event }) => event === "message_delta")?.data.delta.stop_reason, "end_turn");
  const messages = [toolCallEvents, finalEvents].flat();
  const inputTokens = messages.reduce((sum, { event, data }) =>
    sum + (event === "message_start" ? data.message?.usage?.input_tokens ?? 0 : 0), 0);
  const outputTokens = messages.reduce((sum, { event, data }) =>
    sum + (event === "message_delta" ? data.usage?.output_tokens ?? 0 : 0), 0);
  const record = {
    schemaVersion: 1,
    evidenceClass: "synthetic",
    runId,
    taskSetId: taskSet.taskSetId,
    taskSetSha256,
    taskId: task.taskId,
    modelId: finalEvents.find(({ event }) => event === "message_start")?.data.message?.model ?? model,
    providerId: "synthetic-fixture",
    providerModelVersion: "fixture-v1",
    attempt: 1,
    startedAt: taskStartedAt,
    latencyMs: performance.now() - taskStart,
    timeToFirstByteMs: firstResponse.firstByteMs,
    success: true,
    protocolError: false,
    errorCategory: null,
    inputTokens,
    outputTokens,
    usageSource: "synthetic_fixture",
    costUsd: null,
    pricingVersion: null,
  };
  process.stdout.write(`${JSON.stringify(record)}\n`);
}
