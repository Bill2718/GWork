import { createServer } from "node:http";

const model = process.env.GWORK_MODEL;
if (!["model-a", "model-b", "model-c"].includes(model)) throw new Error("Unknown fixture model");

createServer(async (request, response) => {
  if (request.url !== `/${model}/v1/messages` || request.method !== "POST") {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 65_536) {
      response.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    response.writeHead(400).end();
    return;
  }
  const expectedModel = input?.model === model ||
    (model === "model-a" && input?.model === "deepseek-v4-pro");
  if (!expectedModel || input?.stream !== true) {
    response.writeHead(400).end();
    return;
  }
  const events = [
    { type: "message_start", message: { id: `gwork-${model}`, model: input.model, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `synthetic response from ${model}` } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  response.writeHead(200, { "content-type": "text/event-stream", "x-gwork-fixture": model });
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
}).listen(9100, "0.0.0.0");
