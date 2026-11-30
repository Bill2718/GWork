import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DshPocRun } from "../../dist/poc.js";

const workspace = await mkdtemp(join(tmpdir(), "gwork-dsh-higress-"));
const run = new DshPocRun({
  workspace,
  home: join(workspace, "dsh"),
  fixturePort: 8080,
  fixturePath: "/model-a",
}, "gwork-higress-fixture");

try {
  assert.equal(await run.open(), "deepseek-harness-sdk-runtime");
  const { events } = await run.prompt("GWork synthetic request through Higress");
  assert.ok(events.some(({ type, data }) =>
    type === "assistant/message" && JSON.stringify(data).includes("synthetic response from model-a")
  ));
  assert.equal(events.findLast((event) => event.type === "turn/end")?.data.reason.kind, "completed");
  console.log("Official DSH completed a Messages SSE turn through Higress");
} finally {
  await run.close();
  await rm(workspace, { recursive: true, force: true });
}
