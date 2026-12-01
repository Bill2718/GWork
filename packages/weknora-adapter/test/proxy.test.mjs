import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { WeKnoraReadOnlyProxy } from "../dist/proxy.js";

const principalA = { subjectId: "user-a", organizationId: "org-a", requestId: "req-a" };
const principalB = { subjectId: "user-b", organizationId: "org-a", requestId: "req-b" };
const keyA = {
  apiKey: "server-key-a", apiKeyExpiresAt: Date.now() + 24 * 60 * 60_000,
  externalUserToken: "signed-user-a", externalUserTokenExpiresAt: Date.now() + 60_000,
  fullAccess: false, capabilities: ["retrieve"], knowledgeBaseIds: ["kb-a"],
};
const keyB = {
  apiKey: "server-key-b", apiKeyExpiresAt: Date.now() + 24 * 60 * 60_000,
  externalUserToken: "signed-user-b", externalUserTokenExpiresAt: Date.now() + 60_000,
  fullAccess: false, capabilities: ["retrieve"], knowledgeBaseIds: ["kb-b"],
};
const knownDocuments = new Map([["doc-a", "kb-a"], ["doc-b", "kb-b"]]);

function testPolicy() {
  return {
    async allowedKnowledgeBaseIds(principal, projectId) {
      if (principal.subjectId === "user-a" && projectId === "project-a") return ["kb-a"];
      if (principal.subjectId === "user-b" && projectId === "project-b") return ["kb-b"];
      return [];
    },
    async knowledgeBaseForDocument(principal, projectId, documentId) {
      const expected = principal.subjectId === "user-a" && projectId === "project-a" ? "kb-a"
        : principal.subjectId === "user-b" && projectId === "project-b" ? "kb-b" : undefined;
      return knownDocuments.get(documentId) === expected ? expected : undefined;
    },
  };
}

function testCredentials(overrides = {}) {
  return {
    async resolve(principal) {
      const credential = principal.subjectId === "user-a" ? keyA : principal.subjectId === "user-b" ? keyB : undefined;
      return credential ? { ...credential, ...overrides } : undefined;
    },
  };
}

async function startWeKnora(t, handler) {
  const seen = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    seen.push({
      method: request.method,
      url: request.url,
      apiKey: request.headers["x-api-key"],
      externalUserToken: request.headers["x-external-user-token"],
      tenantHeader: request.headers["x-tenant-id"],
      body: body ? JSON.parse(body) : undefined,
    });
    await handler(request, response, seen.at(-1));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  return { baseUrl: `http://127.0.0.1:${server.address().port}/api/v1`, seen };
}

function json(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function makeProxy(server, { policy = testPolicy(), credentials = testCredentials(), timeoutMs = 400 } = {}) {
  const audit = [];
  const proxy = new WeKnoraReadOnlyProxy({
    baseUrl: server.baseUrl,
    policy,
    credentials,
    timeoutMs,
    audit: { async append(event) { audit.push(event); } },
  });
  return { proxy, audit };
}

function upstream(handler = () => {}) {
  return async (request, response, seen) => {
    if (request.url === "/api/v1/knowledge-bases" && request.method === "GET") {
      return json(response, 200, { success: true, data: [
        { id: "kb-a", name: "A visible", description: "A" },
        { id: "kb-b", name: "B secret", description: "B" },
      ] });
    }
    if (request.url === "/api/v1/knowledge-bases/kb-a/knowledge?page=1&page_size=50") {
      return json(response, 200, { success: true, data: [
        { id: "doc-a", knowledge_base_id: "kb-a", file_name: "a.md", file_path: "/private/a", description: "safe", file_type: "md", created_at: "2026-12-01" },
        { id: "doc-b", knowledge_base_id: "kb-b", file_name: "secret.md", file_path: "/private/b", description: "secret", file_type: "md" },
      ] });
    }
    if (request.url === "/api/v1/knowledge-bases/kb-a/hybrid-search?resource_urls=handle" && request.method === "POST") {
      return json(response, 200, { success: true, data: [{
        id: "chunk-a", knowledge_id: "doc-a", knowledge_base_id: "kb-a", knowledge_title: "a.md",
        content: "synthetic approved passage", score: 0.95, chunk_index: 0,
        evidence_handles: ["secret-handle"], matched_images: [{ url: "https://public.invalid/secret" }],
      }] });
    }
    if (request.url === "/api/v1/knowledge/doc-a" && request.method === "GET") {
      return json(response, 200, { success: true, data: {
        id: "doc-a", knowledge_base_id: "kb-a", file_name: "a.md", description: "safe",
        file_type: "md", created_at: "2026-12-01", file_path: "/private/a", public_url: "https://secret.invalid",
      } });
    }
    if (request.url === "/api/v1/knowledge/doc-a/download" && request.method === "GET") {
      response.writeHead(200, { "content-type": "text/markdown" }).end("approved content");
      return;
    }
    await handler(request, response, seen);
  };
}

test("scoped list, search, document list, read and download use each principal credential", { timeout: 10_000 }, async (t) => {
  const server = await startWeKnora(t, upstream());
  const { proxy, audit } = makeProxy(server);
  assert.deepEqual(await proxy.listKnowledgeBases(principalA, "project-a"), [
    { id: "kb-a", name: "A visible", description: "A" },
  ]);
  assert.deepEqual(await proxy.listKnowledgeBases(principalB, "project-b"), [
    { id: "kb-b", name: "B secret", description: "B" },
  ]);
  const docs = await proxy.listDocuments(principalA, "project-a", "kb-a");
  assert.deepEqual(docs.map(({ id }) => id), ["doc-a"]);
  assert.ok(!JSON.stringify(docs).includes("/private/"));
  const hits = await proxy.search(principalA, "project-a", "kb-a", {
    query: "synthetic query", knowledgeBaseIds: ["kb-b"], documentIds: ["doc-a"],
  });
  assert.deepEqual(hits, [{
    chunkId: "chunk-a", documentId: "doc-a", knowledgeBaseId: "kb-a", title: "a.md",
    text: "synthetic approved passage", score: 0.95, chunkIndex: 0,
  }]);
  const detail = await proxy.readDocument(principalA, "project-a", "doc-a");
  assert.equal(detail.fileName, "a.md");
  assert.ok(!JSON.stringify(detail).includes("private"));
  assert.ok(!JSON.stringify(detail).includes("public_url"));
  const download = await proxy.downloadDocument(principalA, "project-a", "doc-a");
  assert.equal(new TextDecoder().decode(download.bytes), "approved content");
  assert.equal(download.contentType, "application/octet-stream");

  assert.ok(server.seen.every(({ tenantHeader }) => tenantHeader === undefined));
  assert.ok(server.seen.filter(({ apiKey }) => apiKey === keyA.apiKey)
    .every(({ externalUserToken }) => externalUserToken === keyA.externalUserToken));
  assert.ok(server.seen.filter(({ apiKey }) => apiKey === keyB.apiKey)
    .every(({ externalUserToken }) => externalUserToken === keyB.externalUserToken));
  const searchRequest = server.seen.find(({ url }) => url?.includes("hybrid-search"));
  assert.deepEqual(searchRequest.body.knowledge_base_ids, ["kb-a"]);
  assert.deepEqual(searchRequest.body.knowledge_ids, ["doc-a"]);
  assert.equal(searchRequest.url.endsWith("resource_urls=handle"), true);
  assert.ok(!JSON.stringify(audit).includes("synthetic query"));
  assert.ok(!JSON.stringify(audit).includes("server-key"));
  assert.deepEqual(audit.map(({ action, outcome }) => [action, outcome]), [
    ["list-kbs", "allowed"], ["list-kbs", "allowed"], ["list-documents", "allowed"],
    ["search", "allowed"], ["read", "allowed"], ["download", "allowed"],
  ]);
});

test("cross-project KBs, documents and forged document scopes fail before upstream requests", async (t) => {
  const server = await startWeKnora(t, upstream());
  const { proxy, audit } = makeProxy(server);
  await assert.rejects(proxy.search(principalA, "project-a", "kb-b", { query: "secret" }), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  await assert.rejects(proxy.search(principalA, "project-a", "kb-a", {
    query: "secret", documentIds: ["doc-b"],
  }), { name: "KnowledgeAccessError", code: "not_found" });
  await assert.rejects(proxy.readDocument(principalA, "project-a", "doc-b"), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  await assert.rejects(proxy.downloadDocument(principalA, "project-a", "doc-b"), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  assert.equal(server.seen.length, 0);
  assert.ok(audit.every(({ outcome }) => outcome === "denied"));
});

test("revoking a project KB binding immediately fences existing credentials", async (t) => {
  const server = await startWeKnora(t, upstream());
  const binding = "user-a:project-a:kb-a";
  const grants = new Set([binding]);
  const policy = {
    async allowedKnowledgeBaseIds(principal, projectId) {
      return grants.has(`${principal.subjectId}:${projectId}:kb-a`) ? ["kb-a"] : [];
    },
    async knowledgeBaseForDocument(principal, projectId, documentId) {
      return grants.has(`${principal.subjectId}:${projectId}:kb-a`) && knownDocuments.get(documentId) === "kb-a"
        ? "kb-a"
        : undefined;
    },
  };
  const { proxy, audit } = makeProxy(server, { policy });

  assert.deepEqual((await proxy.listKnowledgeBases(principalA, "project-a")).map(({ id }) => id), ["kb-a"]);
  assert.deepEqual((await proxy.listDocuments(principalA, "project-a", "kb-a")).map(({ id }) => id), ["doc-a"]);
  assert.equal((await proxy.search(principalA, "project-a", "kb-a", { query: "before revoke" })).length, 1);
  assert.equal((await proxy.readDocument(principalA, "project-a", "doc-a")).id, "doc-a");
  assert.equal(new TextDecoder().decode((await proxy.downloadDocument(principalA, "project-a", "doc-a")).bytes), "approved content");

  grants.delete(binding);
  const upstreamCallsAfterRevocation = server.seen.length;
  assert.deepEqual(await proxy.listKnowledgeBases(principalA, "project-a"), []);
  await assert.rejects(proxy.listDocuments(principalA, "project-a", "kb-a"), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  await assert.rejects(proxy.search(principalA, "project-a", "kb-a", { query: "after revoke" }), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  await assert.rejects(proxy.readDocument(principalA, "project-a", "doc-a"), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  await assert.rejects(proxy.downloadDocument(principalA, "project-a", "doc-a"), {
    name: "KnowledgeAccessError", code: "not_found",
  });

  assert.equal(server.seen.length, upstreamCallsAfterRevocation, "revoked requests must not reach WeKnora");
  assert.deepEqual(audit.map(({ action, outcome }) => [action, outcome]), [
    ["list-kbs", "allowed"], ["list-documents", "allowed"], ["search", "allowed"],
    ["read", "allowed"], ["download", "allowed"], ["list-kbs", "allowed"],
    ["list-documents", "denied"], ["search", "denied"], ["read", "denied"], ["download", "denied"],
  ]);
  assert.ok(!JSON.stringify(audit).includes("approved content"));
  assert.ok(!JSON.stringify(audit).includes(keyA.apiKey));
  assert.ok(!JSON.stringify(audit).includes(keyA.externalUserToken));
});

test("invalid, expired, overbroad and missing credentials fail closed", async (t) => {
  const server = await startWeKnora(t, upstream());
  for (const overrides of [
    { apiKeyExpiresAt: Date.now() - 1 },
    { externalUserTokenExpiresAt: Date.now() - 1 },
    { externalUserTokenExpiresAt: Date.now() + 16 * 60_000 },
    { fullAccess: true },
    { capabilities: ["retrieve", "ingest"] },
    { knowledgeBaseIds: [] },
  ]) {
    const { proxy } = makeProxy(server, { credentials: testCredentials(overrides) });
    await assert.rejects(proxy.listKnowledgeBases(principalA, "project-a"), {
      name: "KnowledgeAccessError", code: "unauthorized",
    });
  }
  const { proxy } = makeProxy(server, { credentials: { async resolve() { return undefined; } } });
  await assert.rejects(proxy.listKnowledgeBases(principalA, "project-a"), {
    name: "KnowledgeAccessError", code: "unauthorized",
  });
  assert.equal(server.seen.length, 0);
});

test("upstream 401 and 403 are sanitized and timeouts fail closed", { timeout: 10_000 }, async (t) => {
  for (const status of [401, 403]) {
    const server = await startWeKnora(t, async (_request, response) => json(response, status, {
      message: "private upstream error body must not escape",
    }));
    const { proxy } = makeProxy(server);
    await assert.rejects(proxy.listKnowledgeBases(principalA, "project-a"), {
      name: "KnowledgeAccessError", code: "unauthorized",
    });
  }
  const server = await startWeKnora(t, async (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    setTimeout(() => response.end(JSON.stringify({ data: [] })), 150);
  });
  const { proxy } = makeProxy(server, { timeoutMs: 25 });
  await assert.rejects(proxy.listKnowledgeBases(principalA, "project-a"), {
    name: "KnowledgeAccessError", code: "upstream_unavailable",
  });
});

test("redirects and oversized download responses fail closed", { timeout: 10_000 }, async (t) => {
  const redirectServer = await startWeKnora(t, async (_request, response) => {
    response.writeHead(302, { location: "http://127.0.0.1:9/redirect-target" }).end();
  });
  const { proxy: redirectProxy } = makeProxy(redirectServer);
  await assert.rejects(redirectProxy.listKnowledgeBases(principalA, "project-a"), {
    name: "KnowledgeAccessError", code: "upstream_unavailable",
  });
  assert.equal(redirectServer.seen.length, 1);

  const oversizedServer = await startWeKnora(t, async (_request, response) => {
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": "33554433",
    }).end("oversized");
  });
  const { proxy: oversizedProxy } = makeProxy(oversizedServer);
  await assert.rejects(oversizedProxy.downloadDocument(principalA, "project-a", "doc-a"), {
    name: "KnowledgeAccessError", code: "upstream_unavailable",
  });
});

test("download MIME is allow-listed and malformed header values are rejected", async (t) => {
  const server = await startWeKnora(t, async (_request, response) => {
    response.writeHead(200, { "content-type": "application/pdf; charset=utf-8" }).end("%PDF-safe");
  });
  const { proxy } = makeProxy(server);
  const pdf = await proxy.downloadDocument(principalA, "project-a", "doc-a");
  assert.equal(pdf.contentType, "application/pdf");

  const malformedResponse = {
    ok: true,
    status: 200,
    headers: { get(name) { return name === "content-type" ? "text/plain\r\nX-Injected: yes" : null; } },
    body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("data")); controller.close(); } }),
  };
  const malformedProxy = new WeKnoraReadOnlyProxy({
    baseUrl: server.baseUrl,
    policy: testPolicy(),
    credentials: testCredentials(),
    audit: { async append() {} },
    fetcher: async () => malformedResponse,
  });
  await assert.rejects(malformedProxy.downloadDocument(principalA, "project-a", "doc-a"), {
    name: "KnowledgeAccessError", code: "upstream_unavailable",
  });
});

test("unexpected search results from another KB fail closed instead of leaking", async (t) => {
  const server = await startWeKnora(t, async (_request, response, seen) => {
    if (seen.url?.includes("hybrid-search")) return json(response, 200, {
      success: true,
      data: [{ id: "secret", knowledge_id: "doc-b", knowledge_base_id: "kb-b", content: "secret passage" }],
    });
    return json(response, 500, { message: "unexpected request" });
  });
  const { proxy } = makeProxy(server);
  await assert.rejects(proxy.search(principalA, "project-a", "kb-a", { query: "anything" }), {
    name: "KnowledgeAccessError", code: "upstream_unavailable",
  });
});

test("unknown SSO subjects and malformed project IDs are denied", async (t) => {
  const server = await startWeKnora(t, upstream());
  const { proxy } = makeProxy(server);
  const unknownPrincipal = { ...principalA, subjectId: "attacker" };
  await assert.rejects(proxy.listKnowledgeBases(unknownPrincipal, "project-a"), {
    name: "KnowledgeAccessError", code: "unauthorized",
  });
  assert.equal(server.seen.length, 0);
  await assert.rejects(proxy.search(principalA, "../project-a", "kb-a", { query: "x" }), {
    name: "KnowledgeAccessError", code: "not_found",
  });
});

test("audit failure blocks returning authorized data", async (t) => {
  const server = await startWeKnora(t, upstream());
  const proxy = new WeKnoraReadOnlyProxy({
    baseUrl: server.baseUrl,
    policy: testPolicy(),
    credentials: testCredentials(),
    audit: { async append() { throw new Error("private audit store detail"); } },
  });
  await assert.rejects(proxy.listKnowledgeBases(principalA, "project-a"), {
    name: "KnowledgeAccessError", code: "audit_unavailable",
  });
});
