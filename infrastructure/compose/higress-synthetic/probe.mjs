import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

function post(route, model, key = "gwork-synthetic-fixture") {
  return fetch(`http://gateway:8080/${route}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify({ model, stream: true }),
    signal: AbortSignal.timeout(4_000),
  });
}

const models = ["model-a", "model-b", "model-c"];
const deadline = Date.now() + 35_000;
let response;
do {
  response = await post("model-a", "model-a").catch(() => undefined);
  if (response?.status === 200) break;
  await response?.body?.cancel();
  await delay(300);
} while (Date.now() < deadline);
assert.equal(response?.status, 200, "Higress did not serve the first synthetic route");

for (const model of models) {
  const reply = model === "model-a" ? response : await post(model, model);
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get("content-type"), /^text\/event-stream/u);
  assert.equal(reply.headers.get("x-gwork-fixture"), model);
  const body = await reply.text();
  assert.match(body, /event: content_block_delta/u);
  assert.ok(body.includes(`synthetic response from ${model}`));
  assert.match(body, /event: message_stop/u);
  console.log(`${model}: routed SSE received`);
}
assert.equal((await post("model-a", "model-a", "wrong-test-key")).status, 404);
assert.equal((await post("unknown", "model-a")).status, 404);
assert.equal((await post("model-b", "model-a")).status, 400);
console.log("Unknown route, wrong fixture key, and mismatched model rejected");
