import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DshPocRun } from "@gwork/harness-adapter";
import { writeReply } from "../../../packages/harness-adapter/test/fixtures/messages.mjs";
import { startProcurementFixture } from "../dist/server.js";
import { expected, orders } from "./fixtures.mjs";

const toolName = "mcp__procurement__list_orders";

test("DSH discovers and executes the read-only procurement MCP with its task grant", { timeout: 35_000 }, async (t) => {
  const token = randomBytes(24).toString("base64url");
  const mcp = await startProcurementFixture(
    orders, new Map([[token, { scope: "A", expiresAt: Date.now() + 60_000 }]]),
  );
  t.after(() => mcp.close());

  const requests = [];
  const model = createServer((request, response) => {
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
      if (requests.length === 1) {
        writeReply(response, { type: "tool_use", id: "gwork-list-orders", name: toolName, input: {} }, "tool_use");
      } else {
        writeReply(response);
      }
    });
  });
  await new Promise((resolve, reject) => {
    model.once("error", reject);
    model.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    const closed = new Promise((resolve) => model.close(resolve));
    model.closeAllConnections();
    return closed;
  });
  const workspace = await mkdtemp(join(tmpdir(), "gwork-mcp-dsh-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const fixturePatch = join(workspace, "mcp.patch.yml");
  await writeFile(fixturePatch, JSON.stringify([{
    insert: [{
      id: "procurement-fixture",
      name: "@deepseek-ai/dsh-mcp-client",
      config: {
        serverName: "procurement",
        transport: "streamable-http",
        url: mcp.url,
        headers: { Authorization: `Bearer ${token}` },
        startupTimeoutMs: 5_000,
        toolCallTimeoutMs: 5_000,
        failOnStartupError: true,
        reconnect: { enabled: false },
      },
    }],
  }]), { mode: 0o600 });

  const run = new DshPocRun({
    workspace, fixturePatch, home: join(workspace, "dsh"), fixturePort: model.address().port,
  }, "gwork-procurement-mcp");
  try {
    await run.open();
    const { events } = await run.prompt("查询授权范围内的合成订单");
    assert.equal(events.findLast((event) => event.type === "turn/end")?.data.reason.kind, "completed");
    assert.equal(requests.length, 2);
    assert.ok(requests[0].tools.some((tool) => tool.name === toolName));
    assert.ok(events.some((event) => event.type === "tool/result" && JSON.stringify(event.data).includes("GWORK-P001")));
    const messages = JSON.stringify(requests[1].messages);
    assert.ok(messages.includes("GWORK-P001"));
    assert.ok(!messages.includes("GWORK-P003"));
    assert.ok(!JSON.stringify(requests).includes(token));
    const result = requests[1].messages.flatMap((message) => message.content).find(
      (block) => block.type === "tool_result" && block.tool_use_id === "gwork-list-orders",
    );
    assert.equal(result.is_error, false);
    const retrieved = JSON.parse(result.content[0].text);
    assert.deepEqual(retrieved.map(({ id }) => id), expected.actorA.visible);

    if (process.env.GWORK_CAPTURE_ORDERS) {
      await writeFile(process.env.GWORK_CAPTURE_ORDERS, JSON.stringify(retrieved, null, 2), {
        mode: 0o600, flag: "wx",
      });
    }
  } finally {
    await run.close();
  }
});
