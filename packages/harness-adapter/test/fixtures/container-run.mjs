import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import "../../../../infrastructure/images/verify-dsh-smoke.mjs";
import { DshPocRun } from "../../dist/poc.js";
import { writeReply } from "./messages.mjs";

const id = process.argv[2];
assert.ok(id === "A" || id === "B");
const workspace = "/tmp/gwork-run";
await mkdir(workspace);
await writeFile(`${workspace}/${id}`, id, { flag: "wx" });

const pendingResponse = Promise.withResolvers();
const server = createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/messages") {
    response.writeHead(404).end();
    return;
  }
  request.resume();
  request.once("end", () => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    pendingResponse.resolve(response);
  });
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const fixturePath = fileURLToPath(new URL("./term-resistant-descendant.mjs", import.meta.url));
const fixturePatch = `${workspace}/term-resistant-descendant.patch.yml`;
await writeFile(fixturePatch, JSON.stringify([{
  insert: [{ id: "gwork-term-resistant-descendant", name: fixturePath }],
}]));
const run = new DshPocRun(
  { workspace, home: `${workspace}/dsh`, fixturePort: server.address().port, fixturePatch },
  `gwork-container-${id}`,
);
try {
  await run.open();
  const outcome = run.prompt(`GWork isolated synthetic case ${id}`);
  const response = await Promise.race([
    pendingResponse.promise,
    outcome.then(() => { throw new Error("Prompt ended before opening the model stream"); }),
  ]);
  console.log(`READY ${id}`);
  const release = `${workspace}/release`;
  for (;;) {
    const control = await readFile(release, "utf8").catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (control === id) break;
    await delay(25);
  }
  writeReply(response);
  const { events } = await outcome;
  assert.equal(events.findLast((event) => event.type === "turn/end")?.data.reason.kind, "completed");
  console.log(`COMPLETED ${id}`);
} finally {
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections();
  await Promise.all([closed, run.close()]);
}
