import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";

type Scope = "A" | "B";

export interface Order {
  id: string;
  supplier: string;
  scope: Scope;
  promisedDate: string;
  openQuantity: number;
}

export interface Grant {
  scope: Scope;
  expiresAt: number;
}

const orderId = z.string().regex(/^GWORK-P\d{3}$/);

function visibleOrder({ scope: _scope, ...order }: Order) {
  return order;
}

function toolResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function buildMcpServer(orders: readonly Order[], scope: Scope) {
  const mcp = new McpServer({ name: "gwork-procurement-fixture", version: "0.1.0" });
  mcp.registerTool("list_orders", {
    description: "List synthetic purchase orders in the caller's authorized scope.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: z.strictObject({}),
  }, async () => toolResult(orders.filter((order) => order.scope === scope).map(visibleOrder)));

  mcp.registerTool("get_order", {
    description: "Read a synthetic purchase order by its ID.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: z.strictObject({ orderId }),
  }, async ({ orderId: id }) => {
    const order = orders.find((item) => item.id === id && item.scope === scope);
    if (order) return toolResult(visibleOrder(order));
    return { ...toolResult({ message: "Order unavailable" }), isError: true };
  });
  return mcp;
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  orders: readonly Order[],
  grants: ReadonlyMap<string, Grant>,
): Promise<void> {
  if (request.url !== "/mcp") {
    response.writeHead(404).end();
    return;
  }

  const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
  const grant = token ? grants.get(token) : undefined;
  if (!grant || Date.now() >= grant.expiresAt) {
    response.writeHead(401).end();
    return;
  }

  const mcp = buildMcpServer(orders, grant.scope);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await mcp.connect(transport);
    await transport.handleRequest(request, response);
  } finally {
    await mcp.close();
  }
}

/** Synthetic MCP server bound only to loopback. Grants are external to model arguments. */
export async function startProcurementFixture(orders: readonly Order[], grants: ReadonlyMap<string, Grant>) {
  const server = createServer((request, response) => {
    const address = server.address();
    if (!address || typeof address === "string" ||
        request.headers.host !== `127.0.0.1:${address.port}` || request.headers.origin !== undefined) {
      response.writeHead(403).end();
      return;
    }
    void handleRequest(request, response, orders, grants).catch(() => {
      if (!response.headersSent) response.writeHead(500).end();
      else if (!response.writableEnded) response.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("MCP listener did not bind");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}
