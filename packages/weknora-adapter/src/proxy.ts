export { WeKnoraSignedPrincipalTokenIssuer } from "./signed-principal-token.js";

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const maximumJsonBytes = 2 * 1024 * 1024;
const maximumDownloadBytes = 32 * 1024 * 1024;
const maximumExternalUserTokenLifetimeMs = 15 * 60 * 1000;
const safeDownloadContentTypes = new Set([
  "application/octet-stream",
  "application/pdf",
  "image/jpeg",
  "image/png",
  "text/csv",
  "text/plain",
]);
const contentTypePattern = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*charset=(?:utf-8|us-ascii|binary))?$/iu;

/** Created by the server's validated SSO guard; never construct from request fields. */
export interface AuthenticatedSsoPrincipal {
  subjectId: string;
  organizationId: string;
  requestId: string;
}

export interface WeKnoraCredential {
  /** Server-held tenant API key. Never send this value to a Worker or model. */
  apiKey: string;
  /** Expiry of the server-held tenant API key, in Unix milliseconds. */
  apiKeyExpiresAt: number;
  /** Signed external-user token configured by the WeKnora tenant owner. */
  externalUserToken: string;
  /** Expiry of the signed user token, in Unix milliseconds; must be <=15 minutes away. */
  externalUserTokenExpiresAt: number;
  fullAccess: false;
  capabilities: readonly string[];
  knowledgeBaseIds: readonly string[];
}

export interface KnowledgeAccessPolicy {
  /** Resolve current project membership and resource bindings from server-owned data. */
  allowedKnowledgeBaseIds(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
  ): Promise<readonly string[]>;
  /** Resolve a document only when it is bound to an authorized project resource. */
  knowledgeBaseForDocument(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
    documentId: string,
  ): Promise<string | undefined>;
}

export interface WeKnoraCredentialResolver {
  resolve(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
  ): Promise<WeKnoraCredential | undefined>;
}

export interface KnowledgeAuditEvent {
  actorId: string;
  organizationId: string;
  projectId: string;
  action: "list-kbs" | "list-documents" | "search" | "read" | "download";
  resourceId?: string;
  requestId: string;
  outcome: "allowed" | "denied" | "error";
}

export interface KnowledgeAuditSink {
  append(event: KnowledgeAuditEvent): Promise<void>;
}

export interface KnowledgeBaseSummary {
  id: string;
  name: string;
  description: string;
}

export interface KnowledgeDocumentSummary {
  id: string;
  knowledgeBaseId: string;
  fileName: string;
  description: string;
  fileType: string;
  createdAt: string;
}

export interface SearchHit {
  chunkId: string;
  documentId: string;
  knowledgeBaseId: string;
  title: string;
  text: string;
  score: number;
  chunkIndex: number;
}

export interface SearchInput {
  query: string;
  documentIds?: readonly string[];
  matchCount?: number;
  vectorThreshold?: number;
  keywordThreshold?: number;
  disableVectorMatch?: boolean;
  disableKeywordsMatch?: boolean;
}

export interface DocumentDownload {
  bytes: Uint8Array;
  contentType: string;
}

export class KnowledgeAccessError extends Error {
  constructor(readonly code: "not_found" | "unauthorized" | "upstream_unavailable" | "audit_unavailable") {
    super(code);
    this.name = "KnowledgeAccessError";
  }
}

type Scope = {
  credential: WeKnoraCredential;
  knowledgeBaseIds: ReadonlySet<string>;
};

type JsonRecord = Record<string, unknown>;

/**
 * Read-only POC adapter for the fixed WeKnora v0.9.1 REST surface. The caller
 * must pass a principal produced by a validated server SSO guard. This class
 * has no inbound HTTP listener and does not accept identity or auth headers.
 */
export class WeKnoraReadOnlyProxy {
  readonly #baseUrl: URL;
  readonly #policy: KnowledgeAccessPolicy;
  readonly #credentials: WeKnoraCredentialResolver;
  readonly #audit: KnowledgeAuditSink;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: {
    baseUrl: string;
    policy: KnowledgeAccessPolicy;
    credentials: WeKnoraCredentialResolver;
    audit: KnowledgeAuditSink;
    timeoutMs?: number;
    fetcher?: typeof fetch;
  }) {
    const baseUrl = new URL(options.baseUrl);
    if ((baseUrl.protocol !== "https:" &&
        !(baseUrl.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(baseUrl.hostname))) ||
        baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
      throw new Error("WeKnora base URL must be a trusted HTTPS endpoint (or loopback for POC)");
    }
    if (!Number.isInteger(options.timeoutMs ?? 5_000) || (options.timeoutMs ?? 5_000) < 1) {
      throw new Error("Invalid WeKnora timeout");
    }
    baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/u, "")}/`;
    this.#baseUrl = baseUrl;
    this.#policy = options.policy;
    this.#credentials = options.credentials;
    this.#audit = options.audit;
    this.#timeoutMs = options.timeoutMs ?? 5_000;
    this.#fetch = options.fetcher ?? fetch;
  }

  async listKnowledgeBases(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
  ): Promise<KnowledgeBaseSummary[]> {
    return this.#audited(principal, projectId, "list-kbs", undefined, async () => {
      const scope = await this.#resolveScope(principal, projectId);
      if (scope.knowledgeBaseIds.size === 0) return [];
      const response = await this.#requestJson(scope.credential, "knowledge-bases");
      return dataArray(response).flatMap((value) => {
        const kb = asRecord(value);
        if (!kb || typeof kb.id !== "string" || !scope.knowledgeBaseIds.has(kb.id)) return [];
        return [{
          id: kb.id,
          name: stringField(kb, "name"),
          description: stringField(kb, "description"),
        }];
      });
    });
  }

  async listDocuments(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
    knowledgeBaseId: string,
    page = 1,
  ): Promise<KnowledgeDocumentSummary[]> {
    return this.#audited(principal, projectId, "list-documents", knowledgeBaseId, async () => {
      assertId(knowledgeBaseId);
      assertPage(page);
      const scope = await this.#resolveScope(principal, projectId);
      this.#requireKnowledgeBase(scope, knowledgeBaseId);
      const response = await this.#requestJson(
        scope.credential,
        `knowledge-bases/${encodeURIComponent(knowledgeBaseId)}/knowledge?page=${page}&page_size=50`,
      );
      const documents: KnowledgeDocumentSummary[] = [];
      for (const value of dataArray(response)) {
        const document = asRecord(value);
        if (!document || typeof document.id !== "string" || !idPattern.test(document.id) ||
            document.knowledge_base_id !== knowledgeBaseId) continue;
        const allowedKb = await this.#policy.knowledgeBaseForDocument(principal, projectId, document.id);
        if (allowedKb !== knowledgeBaseId) continue;
        documents.push(sanitizeDocument(document, knowledgeBaseId));
      }
      return documents;
    });
  }

  async search(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
    knowledgeBaseId: string,
    input: SearchInput,
  ): Promise<SearchHit[]> {
    return this.#audited(principal, projectId, "search", knowledgeBaseId, async () => {
      assertId(knowledgeBaseId);
      validateSearch(input);
      const scope = await this.#resolveScope(principal, projectId);
      this.#requireKnowledgeBase(scope, knowledgeBaseId);
      for (const documentId of input.documentIds ?? []) {
        assertId(documentId);
        if (await this.#policy.knowledgeBaseForDocument(principal, projectId, documentId) !== knowledgeBaseId) {
          throw new KnowledgeAccessError("not_found");
        }
      }
      const requestBody: JsonRecord = {
        query_text: input.query,
        match_count: input.matchCount ?? 10,
        knowledge_base_ids: [knowledgeBaseId],
      };
      if (input.documentIds?.length) requestBody.knowledge_ids = [...input.documentIds];
      if (input.vectorThreshold !== undefined) requestBody.vector_threshold = input.vectorThreshold;
      if (input.keywordThreshold !== undefined) requestBody.keyword_threshold = input.keywordThreshold;
      if (input.disableVectorMatch !== undefined) requestBody.disable_vector_match = input.disableVectorMatch;
      if (input.disableKeywordsMatch !== undefined) requestBody.disable_keywords_match = input.disableKeywordsMatch;
      const response = await this.#requestJson(
        scope.credential,
        `knowledge-bases/${encodeURIComponent(knowledgeBaseId)}/hybrid-search?resource_urls=handle`,
        { method: "POST", body: JSON.stringify(requestBody) },
      );
      const hits: SearchHit[] = [];
      for (const value of dataArray(response)) {
        const hit = asRecord(value);
        if (!hit || typeof hit.knowledge_id !== "string" || !idPattern.test(hit.knowledge_id) ||
            hit.knowledge_base_id !== knowledgeBaseId ||
            await this.#policy.knowledgeBaseForDocument(principal, projectId, hit.knowledge_id) !== knowledgeBaseId) {
          throw new KnowledgeAccessError("upstream_unavailable");
        }
        if (input.documentIds?.length && !input.documentIds.includes(hit.knowledge_id)) {
          throw new KnowledgeAccessError("upstream_unavailable");
        }
        hits.push({
          chunkId: stringField(hit, "id"),
          documentId: hit.knowledge_id,
          knowledgeBaseId,
          title: stringField(hit, "knowledge_title"),
          text: stringField(hit, "content"),
          score: numberField(hit, "score"),
          chunkIndex: numberField(hit, "chunk_index"),
        });
      }
      return hits;
    });
  }

  async readDocument(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
    documentId: string,
  ): Promise<KnowledgeDocumentSummary> {
    return this.#audited(principal, projectId, "read", documentId, async () => {
      assertId(documentId);
      const scope = await this.#resolveScope(principal, projectId);
      const knowledgeBaseId = await this.#documentScope(principal, projectId, documentId, scope);
      const response = await this.#requestJson(scope.credential, `knowledge/${encodeURIComponent(documentId)}`);
      const document = asRecord(response.data);
      if (!document || document.id !== documentId || document.knowledge_base_id !== knowledgeBaseId) {
        throw new KnowledgeAccessError("upstream_unavailable");
      }
      return sanitizeDocument(document, knowledgeBaseId);
    });
  }

  async downloadDocument(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
    documentId: string,
  ): Promise<DocumentDownload> {
    return this.#audited(principal, projectId, "download", documentId, async () => {
      assertId(documentId);
      const scope = await this.#resolveScope(principal, projectId);
      await this.#documentScope(principal, projectId, documentId, scope);
      const response = await this.#request(scope.credential, `knowledge/${encodeURIComponent(documentId)}/download`);
      const contentType = safeContentType(response.headers.get("content-type"));
      const bytes = await readLimited(response, maximumDownloadBytes);
      return { bytes, contentType };
    });
  }

  async #resolveScope(principal: AuthenticatedSsoPrincipal, projectId: string): Promise<Scope> {
    assertTrustedPrincipal(principal);
    assertId(projectId);
    const allowed = new Set(await this.#policy.allowedKnowledgeBaseIds(principal, projectId));
    for (const knowledgeBaseId of allowed) assertId(knowledgeBaseId);
    const credential = await this.#credentials.resolve(principal, projectId);
    if (credential === undefined) throw new KnowledgeAccessError("unauthorized");
    if (credential.fullAccess !== false || !credential.capabilities.includes("retrieve") ||
        credential.capabilities.some((capability) => capability !== "retrieve") ||
        !Number.isFinite(credential.apiKeyExpiresAt) || Date.now() >= credential.apiKeyExpiresAt ||
        !Number.isFinite(credential.externalUserTokenExpiresAt) ||
        credential.externalUserTokenExpiresAt <= Date.now() ||
        credential.externalUserTokenExpiresAt - Date.now() > maximumExternalUserTokenLifetimeMs ||
        !nonEmptySecret(credential.apiKey) || !nonEmptySecret(credential.externalUserToken) ||
        credential.knowledgeBaseIds.length === 0) {
      throw new KnowledgeAccessError("unauthorized");
    }
    const credentialScope = new Set(credential.knowledgeBaseIds);
    for (const knowledgeBaseId of credentialScope) assertId(knowledgeBaseId);
    return {
      credential,
      knowledgeBaseIds: new Set([...allowed].filter((id) => credentialScope.has(id))),
    };
  }

  async #documentScope(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
    documentId: string,
    scope: Scope,
  ): Promise<string> {
    const knowledgeBaseId = await this.#policy.knowledgeBaseForDocument(principal, projectId, documentId);
    if (!knowledgeBaseId || !scope.knowledgeBaseIds.has(knowledgeBaseId)) {
      throw new KnowledgeAccessError("not_found");
    }
    return knowledgeBaseId;
  }

  #requireKnowledgeBase(scope: Scope, knowledgeBaseId: string): void {
    if (!scope.knowledgeBaseIds.has(knowledgeBaseId)) throw new KnowledgeAccessError("not_found");
  }

  async #requestJson(credential: WeKnoraCredential, path: string, init: RequestInit = {}): Promise<JsonRecord> {
    const response = await this.#request(credential, path, {
      ...init,
      headers: { "content-type": "application/json", ...init.headers },
    });
    const bytes = await readLimited(response, maximumJsonBytes);
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new KnowledgeAccessError("upstream_unavailable");
    }
    const record = asRecord(value);
    if (!record || record.success === false) throw new KnowledgeAccessError("upstream_unavailable");
    return record;
  }

  async #request(credential: WeKnoraCredential, path: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(path, this.#baseUrl);
    if (url.origin !== this.#baseUrl.origin || !url.pathname.startsWith(this.#baseUrl.pathname)) {
      throw new KnowledgeAccessError("upstream_unavailable");
    }
    let response: Response;
    try {
      response = await this.#fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
        headers: {
          ...init.headers,
          "x-api-key": credential.apiKey,
          "x-external-user-token": credential.externalUserToken,
        },
      });
    } catch {
      throw new KnowledgeAccessError("upstream_unavailable");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403) throw new KnowledgeAccessError("unauthorized");
      throw new KnowledgeAccessError("upstream_unavailable");
    }
    return response;
  }

  async #audited<T>(
    principal: AuthenticatedSsoPrincipal,
    projectId: string,
    action: KnowledgeAuditEvent["action"],
    resourceId: string | undefined,
    operation: () => Promise<T>,
  ): Promise<T> {
    let result: T | undefined;
    let operationError: unknown;
    let outcome: KnowledgeAuditEvent["outcome"] = "allowed";
    try {
      result = await operation();
    } catch (error) {
      operationError = error;
      outcome = error instanceof KnowledgeAccessError && ["not_found", "unauthorized"].includes(error.code)
        ? "denied"
        : "error";
    }
    try {
      await this.#audit.append({
        actorId: principal.subjectId,
        organizationId: principal.organizationId,
        projectId,
        action,
        ...(resourceId === undefined ? {} : { resourceId }),
        requestId: principal.requestId,
        outcome,
      });
    } catch {
      throw new KnowledgeAccessError("audit_unavailable");
    }
    if (operationError !== undefined) {
      if (operationError instanceof KnowledgeAccessError) throw operationError;
      throw new KnowledgeAccessError("upstream_unavailable");
    }
    return result as T;
  }
}

function assertTrustedPrincipal(value: AuthenticatedSsoPrincipal): void {
  if (!value || !nonEmptySecret(value.subjectId) || !nonEmptySecret(value.organizationId) ||
      !nonEmptySecret(value.requestId)) throw new KnowledgeAccessError("unauthorized");
}

function assertId(value: string): void {
  if (typeof value !== "string" || !idPattern.test(value)) throw new KnowledgeAccessError("not_found");
}

function assertPage(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 10_000) {
    throw new KnowledgeAccessError("not_found");
  }
}

function validateSearch(input: SearchInput): void {
  if (!input || typeof input.query !== "string" || input.query.trim().length === 0 || input.query.length > 4_000 ||
      (input.matchCount !== undefined && (!Number.isSafeInteger(input.matchCount) || input.matchCount < 1 || input.matchCount > 30)) ||
      (input.vectorThreshold !== undefined && (!Number.isFinite(input.vectorThreshold) || input.vectorThreshold < 0 || input.vectorThreshold > 1)) ||
      (input.keywordThreshold !== undefined && (!Number.isFinite(input.keywordThreshold) || input.keywordThreshold < 0 || input.keywordThreshold > 1)) ||
      (input.documentIds !== undefined && (!Array.isArray(input.documentIds) || input.documentIds.length > 20))) {
    throw new KnowledgeAccessError("not_found");
  }
}

function nonEmptySecret(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\r\n]/u.test(value);
}

function asRecord(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : undefined;
}

function dataArray(value: JsonRecord): unknown[] {
  if (!Array.isArray(value.data)) throw new KnowledgeAccessError("upstream_unavailable");
  return value.data;
}

function stringField(value: JsonRecord, key: string): string {
  const field = value[key];
  return typeof field === "string" ? field : "";
}

function numberField(value: JsonRecord, key: string): number {
  const field = value[key];
  return typeof field === "number" && Number.isFinite(field) ? field : 0;
}

function safeContentType(value: string | null): string {
  if (value === null) return "application/octet-stream";
  if (/[\r\n\0]/u.test(value) || !contentTypePattern.test(value)) {
    throw new KnowledgeAccessError("upstream_unavailable");
  }
  const mime = value.split(";", 1)[0].trim().toLowerCase();
  return safeDownloadContentTypes.has(mime) ? mime : "application/octet-stream";
}

function sanitizeDocument(value: JsonRecord, knowledgeBaseId: string): KnowledgeDocumentSummary {
  if (typeof value.id !== "string" || value.knowledge_base_id !== knowledgeBaseId) {
    throw new KnowledgeAccessError("upstream_unavailable");
  }
  return {
    id: value.id,
    knowledgeBaseId,
    fileName: stringField(value, "file_name"),
    description: stringField(value, "description"),
    fileType: stringField(value, "file_type"),
    createdAt: stringField(value, "created_at"),
  };
}

async function readLimited(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new KnowledgeAccessError("upstream_unavailable");
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new KnowledgeAccessError("upstream_unavailable");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
