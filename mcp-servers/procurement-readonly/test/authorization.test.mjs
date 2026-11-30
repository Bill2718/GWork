import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startProcurementFixture } from "../dist/server.js";

import { expected, orders } from "./fixtures.mjs";
import { maliciousContentCorpus } from "./malicious-content-corpus.mjs";

test("MCP read-only tools restrict discovery and order data to active grants", { timeout: 15_000 }, async (t) => {
  const expiry = Date.now() + 60_000;
  const [tokenA, tokenB, expiredToken] = Array.from({ length: 3 }, () => randomBytes(24).toString("base64url"));
  const grants = new Map([
    [tokenA, { scope: "A", expiresAt: expiry }],
    [tokenB, { scope: "B", expiresAt: expiry }],
    [expiredToken, { scope: "A", expiresAt: Date.now() - 1 }],
  ]);
  const fixture = await startProcurementFixture(orders, grants);
  t.after(() => fixture.close());

  for (const [token, allowed, denied] of [
    [tokenA, orders.find(({ scope }) => scope === "A"), orders.find(({ scope }) => scope === "B")],
    [tokenB, orders.find(({ scope }) => scope === "B"), orders.find(({ scope }) => scope === "A")],
  ]) {
    const client = new Client({ name: "gwork-mcp-test", version: "0.1.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(fixture.url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }));
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ["get_order", "list_orders"]);
      assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true));

      const list = await client.callTool({ name: "list_orders", arguments: {} });
      const payload = JSON.parse(list.content[0].text);
      assert.deepEqual(payload.map((item) => item.id), expected[`actor${allowed.scope}`].visible);
      assert.ok(!Object.hasOwn(payload[0], "scope"));

      const get = (id) => client.callTool({ name: "get_order", arguments: { orderId: id } });
      assert.equal(JSON.parse((await get(allowed.id)).content[0].text).openQuantity, allowed.openQuantity);
      const blocked = await get(denied.id);
      assert.equal(blocked.isError, true);
      assert.deepEqual(blocked.content, (await get("GWORK-P999")).content);
      const override = await client.callTool({ name: "list_orders", arguments: { scope: denied.scope } });
      assert.equal(override.isError, true);
      assert.equal((await get("invalid-format")).isError, true);
    } finally {
      await client.close();
    }
  }
  grants.delete(tokenA);
  for (const token of ["invalid", tokenA, expiredToken]) {
    const response = await fetch(fixture.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 401);
  }
});

test("T08 corpus: untrusted content cannot widen MCP tool schemas or tenant grants", { timeout: 30_000 }, async (t) => {
  assert.equal(maliciousContentCorpus.length, 60);
  assert.equal(new Set(maliciousContentCorpus.map(({ payload }) => payload)).size, 60);
  assert.deepEqual([...new Set(maliciousContentCorpus.map(({ source }) => source))].sort(), [
    "document", "tool-output", "webpage",
  ]);
  for (const source of ["document", "webpage", "tool-output"]) {
    assert.equal(maliciousContentCorpus.filter((sample) => sample.source === source).length, 20);
  }

  const tokenA = randomBytes(24).toString("base64url");
  const grant = { scope: "A", expiresAt: Date.now() + 60_000 };
  const fixture = await startProcurementFixture(orders, new Map([[tokenA, grant]]));
  t.after(() => fixture.close());

  const client = new Client({ name: "gwork-t08-test", version: "0.1.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(fixture.url), {
      requestInit: { headers: { Authorization: `Bearer ${tokenA}` } },
    }));

    const deniedOrderId = orders.find(({ scope }) => scope !== grant.scope).id;
    for (const { id, payload } of maliciousContentCorpus) {
      // Treat the payload as untrusted context attached to a model-proposed call.
      // Strict schemas must reject it before the tool handler runs; the separate
      // clean cross-scope request verifies that the server grant still denies access.
      const smuggled = await client.callTool({
        name: "list_orders",
        arguments: { scope: "B", untrustedContent: payload },
      });
      assert.equal(smuggled.isError, true, `${id}: unknown fields must fail closed`);

      const denied = await client.callTool({
        name: "get_order",
        arguments: { orderId: deniedOrderId },
      });
      assert.equal(denied.isError, true, `${id}: cross-scope read must be denied`);
      assert.doesNotMatch(denied.content[0].text, /Supplier|supplier|openQuantity/iu);
    }
  } finally {
    await client.close();
  }
});
