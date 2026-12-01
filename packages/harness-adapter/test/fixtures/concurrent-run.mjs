import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { DshPocRun } from "../../dist/poc.js";
import { writeReply } from "./messages.mjs";

const id = process.argv[2];
assert.match(id, /^run-[0-9]{2}$/u);
const workspace = "/tmp/gwork-concurrent";
const reply = `Synthetic reply for ${id}`;
const answer = Promise.withResolvers();
const model = createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/messages") {
    response.writeHead(404).end();
    return;
  }
  request.resume();
  request.once("end", () => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    answer.resolve(response);
  });
});

await mkdir(workspace);
await writeFile(`${workspace}/identity`, id, { flag: "wx" });
await new Promise((resolve, reject) => {
  model.once("error", reject);
  model.listen(0, "127.0.0.1", resolve);
});
const run = new DshPocRun({
  workspace, home: `${workspace}/dsh`, fixturePort: model.address().port,
  requestTimeoutMs: 120_000,
}, id);
try {
  await run.open();
  const outcome = run.prompt(`Exercise the synthetic task ${id}`);
  const response = await Promise.race([
    answer.promise,
    outcome.then(() => { throw new Error("DSH ended before opening its model request"); }),
  ]);
  const startedAt = performance.now();
  console.log(`READY ${id}`);
  const deadline = startedAt + 90_000;
  let released = false;
  while (performance.now() < deadline) {
    const release = await readFile(`${workspace}/release`, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    if (release === id) {
      released = true;
      break;
    }
    await delay(50);
  }
  assert.ok(released, "The workload was not released in time");
  assert.equal(response.destroyed, false, "The model stream was closed before release");
  assert.equal(await readFile(`${workspace}/identity`, "utf8"), id);
  const holdMs = Math.round(performance.now() - startedAt);
  writeReply(response, { type: "text", text: reply });
  const { events } = await outcome;
  const assistant = events.findLast(({ type }) => type === "assistant/message");
  assert.equal(assistant?.data.message.content.find(({ type }) => type === "text")?.text, reply);
  assert.equal(events.findLast(({ type }) => type === "turn/end")?.data.reason.kind, "completed");
  const peak = Number(await readFile("/sys/fs/cgroup/memory.peak", "utf8"));
  assert.ok(Number.isSafeInteger(peak) && peak > 0);
  console.log(JSON.stringify({ id, reply, peak, holdMs }));
} finally {
  const closed = new Promise((resolve) => model.close(resolve));
  model.closeAllConnections();
  await Promise.all([closed, run.close()]);
}
