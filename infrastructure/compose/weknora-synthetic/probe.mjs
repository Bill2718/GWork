import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const service = "http://app:8080";
const policyA = await readFile("/policy.md", "utf8");
const policyB = "# 合成采购交付制度 GWORK-POLICY-002\n\n合成供应商乙信息只用于空间 B 验证。\n";

async function request(path, { token, body, method = body ? "POST" : "GET" } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body && !(body instanceof FormData)) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  return fetch(`${service}/api/v1${path}`, {
    method, headers, body, signal: AbortSignal.timeout(5_000),
  });
}

async function json(path, options) {
  const result = await request(path, options);
  const value = await result.json();
  const diagnostic = `${path} → HTTP ${result.status} ${value.error?.message ?? value.message ?? ""}`;
  assert.ok(result.ok, diagnostic);
  assert.notEqual(value.success, false, diagnostic);
  return value;
}

async function ready() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${service}/health`, {
      signal: AbortSignal.timeout(3_000),
    }).catch(() => undefined);
    if (response?.ok) return;
    await delay(350);
  }
  throw new Error("WeKnora API did not become healthy");
}

async function createActor(label, content, marker) {
  const suffix = randomBytes(5).toString("hex");
  const credentials = {
    email: `gwork-${label}-${suffix}@example.invalid`,
    password: `Poc-${randomBytes(12).toString("hex")}!7a`,
  };
  await json("/auth/register", { body: { ...credentials, username: `gwork-${label}-${suffix}` } });
  const { token, active_tenant } = await json("/auth/login", { body: credentials });
  assert.equal(typeof token, "string");
  assert.ok(active_tenant.id);
  const { data: kb } = await json("/knowledge-bases", {
    token,
    body: { name: `GWork synthetic ${label} ${suffix}`, type: "document", embedding_model_id: "gwork-synthetic-embedding" },
  });
  assert.equal(kb.tenant_id, active_tenant.id);

  const file = new FormData();
  file.append("file", new Blob([content], { type: "text/markdown" }), `${marker}.md`);
  const { data: document } = await json(`/knowledge-bases/${kb.id}/knowledge/file`, { token, body: file });
  assert.equal(typeof document.id, "string");
  return { label, token, tenant: active_tenant.id, kb: kb.id, document: document.id, marker, content };
}

function search(actor, kb, marker) {
  return request(`/knowledge-bases/${kb}/hybrid-search`, {
    token: actor.token,
    body: { query_text: marker, match_count: 5, vector_threshold: 0, disable_keywords_match: true },
  });
}

async function waitForIndex(actor) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const response = await search(actor, actor.kb, actor.marker);
    const body = await response.text();
    assert.ok(response.ok, `Authorized search for ${actor.label} returned ${response.status}: ${body.slice(0, 260)}`);
    const results = JSON.parse(body).data ?? [];
    const hit = results.find((row) => row.knowledge_id === actor.document && JSON.stringify(row).includes(actor.marker));
    if (hit) return;
    await delay(750);
  }
  throw new Error(`Authorized document was not indexed for ${actor.label}`);
}

await ready();
const actors = [
  await createActor("A", policyA, "GWORK-POLICY-001"),
  await createActor("B", policyB, "GWORK-POLICY-002"),
];

assert.notEqual(actors[0].tenant, actors[1].tenant);
await Promise.all(actors.map(waitForIndex));

for (const [actor, other] of [actors, actors.toReversed()]) {
  const { data: visible } = await json("/knowledge-bases", { token: actor.token });
  assert.ok(visible.some((kb) => kb.id === actor.kb));
  assert.ok(!visible.some((kb) => kb.id === other.kb));

  const file = await request(`/knowledge/${actor.document}/download`, { token: actor.token });
  assert.equal(file.status, 200);
  assert.equal(await file.text(), actor.content);

  for (const response of await Promise.all([
    request(`/knowledge-bases/${other.kb}`, { token: actor.token }),
    request(`/knowledge-bases/${other.kb}/knowledge`, { token: actor.token }),
    search(actor, other.kb, other.marker),
    request(`/knowledge/${other.document}`, { token: actor.token }),
    request(`/knowledge/${other.document}/download`, { token: actor.token }),
  ])) {
    assert.ok([403, 404].includes(response.status), `Cross-workspace request returned ${response.status}`);
    assert.ok(!(await response.text()).includes(other.marker));
  }
  console.log(`Workspace ${actor.label}: authorized list, search and download passed, 5 cross-workspace reads refused`);
}
