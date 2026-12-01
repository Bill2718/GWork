import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { WeKnoraReadOnlyProxy, WeKnoraSignedPrincipalTokenIssuer } from "/adapter/proxy.js";

const service = "http://app:8080";
const args = process.argv.slice(2);
const policyQa = args.length === 1 && args[0] === "--policy-qa";
assert.ok(!args.length || policyQa, "Use --policy-qa for the synthetic office-policy query");

const officeQuestion = "会议室预约如需取消，至少应提前多久？";
const officePolicies = [
  { marker: "GWORK-OFFICE-001", answer: "会议室预约须至少提前 2 小时取消。" },
  { marker: "GWORK-OFFICE-002", answer: "会议室预约须至少提前 24 小时取消。" },
];
const policies = policyQa ? officePolicies.map(({ marker, answer }) => ({
  marker, content: `# 合成办公制度 ${marker}\n\n${answer}\n`,
})) : [
  { marker: "GWORK-POLICY-001", content: await readFile("/policy.md", "utf8") },
  { marker: "GWORK-POLICY-002", content: "# Synthetic GWORK-POLICY-002\n\nSynthetic only: PO-2026-B belongs to project B.\n" },
];

async function request(path, { bearer, body, method = body ? "POST" : "GET", headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (bearer) requestHeaders.authorization = `Bearer ${bearer}`;
  if (body && !(body instanceof FormData)) {
    requestHeaders["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  return fetch(`${service}/api/v1${path}`, {
    method,
    headers: requestHeaders,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
}

async function json(path, options) {
  const response = await request(path, options);
  const value = await response.json().catch(() => ({}));
  assert.ok(response.ok && value.success !== false, `WeKnora request failed (${path}, HTTP ${response.status})`);
  return value;
}

async function waitForService() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${service}/health`, { signal: AbortSignal.timeout(3_000) }).catch(() => undefined);
    if (response?.ok) return;
    await delay(350);
  }
  throw new Error("Pinned synthetic WeKnora did not become healthy");
}

async function createActor(label, content, marker) {
  const suffix = randomBytes(5).toString("hex");
  const credentials = {
    email: `gwork-proxy-${label}-${suffix}@example.invalid`,
    password: `Poc-${randomBytes(12).toString("hex")}!7a`,
    username: `gwork-proxy-${label}-${suffix}`,
  };
  await json("/auth/register", { body: credentials });
  const login = await json("/auth/login", { body: { email: credentials.email, password: credentials.password } });
  const ownerToken = login.token;
  const tenantId = login.active_tenant?.id;
  assert.equal(typeof ownerToken, "string");
  assert.ok(tenantId);

  const kbResponse = await json("/knowledge-bases", {
    bearer: ownerToken,
    body: { name: `GWork adapter ${label} ${suffix}`, type: "document", embedding_model_id: "gwork-synthetic-embedding" },
  });
  const knowledgeBaseId = kbResponse.data?.id;
  assert.equal(kbResponse.data?.tenant_id, tenantId);
  assert.equal(typeof knowledgeBaseId, "string");

  const file = new FormData();
  file.append("file", new Blob([content], { type: "text/markdown" }), `${marker}.md`);
  const uploaded = await json(`/knowledge-bases/${knowledgeBaseId}/knowledge/file`, { bearer: ownerToken, body: file });
  const documentId = uploaded.data?.id;
  assert.equal(typeof documentId, "string");

  const hmacSecret = randomBytes(32).toString("hex");
  await json(`/tenants/${tenantId}/api-principal-config`, {
    bearer: ownerToken,
    method: "PUT",
    body: { mode: "signed_token", hmac_secret: hmacSecret },
  });

  const keyExpirySeconds = Math.floor(Date.now() / 1_000) + 3_600;
  const apiKeyResponse = await json(`/tenants/${tenantId}/api-keys`, {
    bearer: ownerToken,
    body: {
      name: `GWork read probe ${label}`,
      full_access: false,
      knowledge_base_ids: [knowledgeBaseId],
      capabilities: ["retrieve"],
      expires_at_unix: keyExpirySeconds,
    },
  });
  const apiKey = apiKeyResponse.data?.token;
  const apiKeyId = apiKeyResponse.data?.id;
  assert.equal(typeof apiKey, "string");
  assert.equal(apiKeyResponse.data?.full_access, false);
  assert.deepEqual(apiKeyResponse.data?.knowledge_base_ids, [knowledgeBaseId]);
  assert.deepEqual(apiKeyResponse.data?.capabilities, ["retrieve"]);

  const externalUserTokenExpiresAtSeconds = Math.floor(Date.now() / 1_000) + 600;
  const { token: externalUserToken, expiresAt: externalUserTokenExpiresAt } =
    new WeKnoraSignedPrincipalTokenIssuer({ secret: hmacSecret }).issue({
      externalUserId: `gwork-app-${label}`,
      tenantId,
      expiresAtUnixSeconds: externalUserTokenExpiresAtSeconds,
    });
  assert.equal(typeof externalUserToken, "string");

  return {
    subjectId: `gwork-app-${label}`,
    projectId: `project-${label.toLowerCase()}`,
    ownerToken,
    tenantId,
    knowledgeBaseId,
    documentId,
    marker,
    content,
    apiKey,
    apiKeyId,
    apiKeyExpiresAt: keyExpirySeconds * 1_000,
    externalUserToken,
    externalUserTokenExpiresAt,
  };
}

async function waitForIndexed(actor) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const response = await request(`/knowledge-bases/${actor.knowledgeBaseId}/hybrid-search`, {
      bearer: actor.ownerToken,
      body: { query_text: actor.marker, match_count: 5, vector_threshold: 0, disable_keywords_match: true },
    });
    if (response.ok) {
      const { data } = await response.json();
      if ((data ?? []).some((hit) => hit.knowledge_id === actor.documentId && JSON.stringify(hit).includes(actor.marker))) return;
    }
    await delay(750);
  }
  throw new Error("Synthetic document was not indexed before timeout");
}

await waitForService();
const actors = [];
for (const [index, label] of ["A", "B"].entries()) {
  const { content, marker } = policies[index];
  actors.push(await createActor(label, content, marker));
}
await Promise.all(actors.map(waitForIndexed));

const bySubject = new Map(actors.map((actor) => [actor.subjectId, actor]));
const revokedBindings = new Set();
const propagatedCredentials = new Map(actors.map((actor) => [actor.apiKey, 0]));
let adapterUpstreamCalls = 0;
const principal = (actor) => ({
  subjectId: actor.subjectId,
  organizationId: "gwork-synthetic-org",
  requestId: `req-${actor.subjectId}`,
});
const policy = {
  async allowedKnowledgeBaseIds(caller, projectId) {
    const actor = bySubject.get(caller.subjectId);
    return actor?.projectId === projectId && !revokedBindings.has(`${caller.subjectId}:${projectId}`)
      ? [actor.knowledgeBaseId]
      : [];
  },
  async knowledgeBaseForDocument(caller, projectId, documentId) {
    const actor = bySubject.get(caller.subjectId);
    return actor?.projectId === projectId && actor.documentId === documentId &&
      !revokedBindings.has(`${caller.subjectId}:${projectId}`)
      ? actor.knowledgeBaseId
      : undefined;
  },
};
const credentials = {
  async resolve(caller, projectId) {
    const actor = bySubject.get(caller.subjectId);
    if (!actor || actor.projectId !== projectId) return undefined;
    return {
      apiKey: actor.apiKey,
      apiKeyExpiresAt: actor.apiKeyExpiresAt,
      externalUserToken: actor.externalUserToken,
      externalUserTokenExpiresAt: actor.externalUserTokenExpiresAt,
      fullAccess: false,
      capabilities: ["retrieve"],
      knowledgeBaseIds: [actor.knowledgeBaseId],
    };
  },
};
const auditEvents = [];
const proxy = new WeKnoraReadOnlyProxy({
  // The adapter accepts only HTTPS or loopback. This fetcher keeps that trust
  // check intact while routing loopback requests to the isolated Compose app.
  baseUrl: "http://127.0.0.1:8080/api/v1",
  policy,
  credentials,
  audit: { async append(event) { auditEvents.push(event); } },
  fetcher: async (url, init) => {
    const headers = new Headers(init?.headers);
    const apiKey = headers.get("x-api-key");
    const actor = actors.find((candidate) => candidate.apiKey === apiKey);
    assert.ok(actor, "Adapter request must carry one synthetic tenant API key");
    assert.equal(headers.get("x-external-user-token"), actor.externalUserToken);
    propagatedCredentials.set(apiKey, propagatedCredentials.get(apiKey) + 1);
    adapterUpstreamCalls += 1;
    const target = new URL(url);
    target.hostname = "app";
    return fetch(target, init);
  },
});

const officeEvidence = [];
for (const [actor, other] of [actors, actors.toReversed()]) {
  const caller = principal(actor);
  const projectId = actor.projectId;
  assert.deepEqual((await proxy.listKnowledgeBases(caller, projectId)).map(({ id }) => id), [actor.knowledgeBaseId]);
  assert.deepEqual((await proxy.listDocuments(caller, projectId, actor.knowledgeBaseId)).map(({ id }) => id), [actor.documentId]);
  const hits = await proxy.search(caller, projectId, actor.knowledgeBaseId, {
    query: policyQa ? officeQuestion : actor.marker,
    documentIds: policyQa ? undefined : [actor.documentId],
    vectorThreshold: 0,
    disableKeywordsMatch: true,
  });
  const hit = hits.find(({ documentId, text }) => documentId === actor.documentId && text.includes(actor.marker));
  assert.ok(hit);
  assert.equal((await proxy.readDocument(caller, projectId, hit.documentId)).id, hit.documentId);
  const downloaded = await proxy.downloadDocument(caller, projectId, hit.documentId);
  const source = new TextDecoder().decode(downloaded.bytes);
  assert.equal(source, actor.content);
  if (policyQa) {
    assert.ok(hits.every(({ documentId, text }) => documentId === actor.documentId && !text.includes(other.marker)));
    const answer = hit.text.match(/会议室预约须至少提前 [0-9]+ 小时取消。/u)?.[0];
    assert.equal(answer, officePolicies.find(({ marker }) => marker === actor.marker).answer);
    assert.ok(source.includes(answer));
    officeEvidence.push({
      principal: actor.subjectId,
      question: officeQuestion,
      answer,
      documentId: hit.documentId,
      chunkId: hit.chunkId,
      sourceSha256: createHash("sha256").update(downloaded.bytes).digest("hex"),
    });
  }

  await assert.rejects(proxy.search(caller, projectId, other.knowledgeBaseId, { query: "must not run" }), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  await assert.rejects(proxy.search(caller, projectId, actor.knowledgeBaseId, {
    query: "must not run", documentIds: [other.documentId],
  }), { name: "KnowledgeAccessError", code: "not_found" });
  await assert.rejects(proxy.readDocument(caller, projectId, other.documentId), {
    name: "KnowledgeAccessError", code: "not_found",
  });
  await assert.rejects(proxy.downloadDocument(caller, projectId, other.documentId), {
    name: "KnowledgeAccessError", code: "not_found",
  });

  const otherScope = await request(`/knowledge-bases/${other.knowledgeBaseId}/hybrid-search`, {
    headers: { "x-api-key": actor.apiKey, "x-external-user-token": actor.externalUserToken },
    body: { query_text: other.marker, match_count: 5, knowledge_base_ids: [other.knowledgeBaseId] },
  });
  assert.ok([403, 404].includes(otherScope.status), `Read-scoped WeKnora key crossed KB boundary (HTTP ${otherScope.status})`);
  console.log(`Principal ${actor.subjectId}: real v0.9.1 list/search/read/download passed; cross-scope checks denied`);
}

assert.ok(auditEvents.every(({ outcome }) => outcome === "allowed" || outcome === "denied"));
assert.equal(auditEvents.length, 18);
assert.deepEqual([...propagatedCredentials.values()], [5, 5]);
assert.ok(!JSON.stringify(auditEvents).includes("must not run"));
assert.ok(!JSON.stringify(auditEvents).includes("secret"));

const revokedActor = actors[0];
const revokedPrincipal = principal(revokedActor);
const revocationAuditStart = auditEvents.length;
const upstreamCallsBeforeRevocation = adapterUpstreamCalls;
revokedBindings.add(`${revokedPrincipal.subjectId}:${revokedActor.projectId}`);

// A list with no currently authorized KBs returns an empty array without an
// upstream request. Resource-specific reads fail closed with the same old
// principal and credentials, before the adapter fetcher can reach WeKnora.
assert.deepEqual(await proxy.listKnowledgeBases(revokedPrincipal, revokedActor.projectId), []);
await assert.rejects(proxy.listDocuments(revokedPrincipal, revokedActor.projectId, revokedActor.knowledgeBaseId), {
  name: "KnowledgeAccessError", code: "not_found",
});
await assert.rejects(proxy.search(revokedPrincipal, revokedActor.projectId, revokedActor.knowledgeBaseId, {
  query: revokedActor.marker, documentIds: [revokedActor.documentId],
}), { name: "KnowledgeAccessError", code: "not_found" });
await assert.rejects(proxy.readDocument(revokedPrincipal, revokedActor.projectId, revokedActor.documentId), {
  name: "KnowledgeAccessError", code: "not_found",
});
await assert.rejects(proxy.downloadDocument(revokedPrincipal, revokedActor.projectId, revokedActor.documentId), {
  name: "KnowledgeAccessError", code: "not_found",
});

assert.equal(adapterUpstreamCalls, upstreamCallsBeforeRevocation, "revoked requests must not reach WeKnora");
assert.deepEqual(auditEvents.slice(revocationAuditStart).map(({ action, outcome }) => [action, outcome]), [
  ["list-kbs", "allowed"],
  ["list-documents", "denied"],
  ["search", "denied"],
  ["read", "denied"],
  ["download", "denied"],
]);
const revocationAudit = JSON.stringify(auditEvents.slice(revocationAuditStart));
assert.ok(!revocationAudit.includes(revokedActor.apiKey));
assert.ok(!revocationAudit.includes(revokedActor.externalUserToken));
assert.ok(!revocationAudit.includes(revokedActor.content));
assert.ok(!revocationAudit.includes(revokedActor.marker));
assert.equal(auditEvents.length, 23);
console.log("Revoked project binding: list returned empty; list-documents/search/read/download were denied before upstream");

// Revoke each temporary key before the disposable Compose volumes are removed.
for (const actor of actors) {
  await request(`/tenants/${actor.tenantId}/api-keys/${actor.apiKeyId}`, {
    bearer: actor.ownerToken,
    method: "DELETE",
  });
}
console.log("GWork adapter proxy passed against the configured WeKnora image with two synthetic projects");
if (policyQa) console.log(JSON.stringify({ scenario: "office-policy-qa", results: officeEvidence }));
