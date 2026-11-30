import assert from "node:assert/strict";

const models = ["model-a", "model-b", "model-c"];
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
  const response = await fetch(`http://gateway:8080/${model}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "gwork-synthetic-fixture" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4_000),
  });
  assert.equal(response.status, 200, `${model} returned ${response.status}`);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/u);
  assert.equal(response.headers.get("x-gwork-fixture"), model);
  return decodeEvents(await response.text());
}

for (const model of models) {
  const request = {
    model,
    max_tokens: 128,
    stream: true,
    tools: [tool],
    messages: [{ role: "user", content: "Check the delivery status of order GWORK-P001." }],
  };
  const toolCallEvents = await post(model, request);
  const toolCall = toolCallEvents.find(({ event, data }) =>
    event === "content_block_start" && data.content_block?.type === "tool_use"
  )?.data.content_block;
  assert.equal(toolCall?.name, "lookup_order", `${model} did not request the expected read-only tool`);
  const partial = toolCallEvents.find(({ event, data }) =>
    event === "content_block_delta" && data.delta?.type === "input_json_delta"
  )?.data.delta.partial_json;
  assert.deepEqual(JSON.parse(partial), { order_id: "GWORK-P001" });
  assert.equal(toolCallEvents.find(({ event }) => event === "message_delta")?.data.delta.stop_reason, "tool_use");

  // The test harness executes the allow-listed read-only fixture tool.
  const result = { order_id: "GWORK-P001", status: "delayed", open_quantity: 12 };
  const finalEvents = await post(model, {
    ...request,
    messages: [
      ...request.messages,
      { role: "assistant", content: [{ type: "tool_use", id: toolCall.id, name: toolCall.name, input: { order_id: "GWORK-P001" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: toolCall.id, content: JSON.stringify(result) }] },
    ],
  });
  const answer = finalEvents.find(({ event, data }) =>
    event === "content_block_delta" && data.delta?.type === "text_delta"
  )?.data.delta.text;
  assert.match(answer ?? "", /GWORK-P001/u);
  assert.match(answer ?? "", /delayed/u);
  assert.match(answer ?? "", /12/u);
  assert.equal(finalEvents.find(({ event }) => event === "message_delta")?.data.delta.stop_reason, "end_turn");
  console.log(`${model}: same read-only tool task completed through Higress`);
}

console.log("Three synthetic routes completed the same tool round trip; this is not the T11 real-model gate.");
