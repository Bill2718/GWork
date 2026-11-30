# ADR 0002 · WeKnora 服务端授权代理

状态：G1 POC 决策；真实 SSO、委派凭证和双身份验收未完成，不是生产定版。

## 背景

GWork 的组织、项目及资源授权是访问 WeKnora 的权威应用边界。WeKnora v0.9.1 自身的租户授权不能表达 GWork 项目成员关系。现有合成 POC 证明了 WeKnora 双租户隔离，但请求直接携带 WeKnora 合成用户 JWT，没有经过 GWork 身份与项目授权，因此不能作为 T05 通过证据。

固定版本 API 允许 Bearer JWT 和 `X-API-Key`。其混合检索 `SearchParams.knowledge_base_ids` 可以覆盖 URL 路径中的知识库 ID；`resource_urls=public` 会返回公开文件直链。平台 API key 可带 `X-Tenant-ID` 访问 workspace，并且由 SystemAdmin 创建。租户 API key 支持设置知识库 allowlist、`retrieve` 能力和到期时间；API Principal `signed_token` 模式能将服务端签名的外部主体映射到请求，但签名密钥和调用方边界仍属于 GWork 控制面责任。不得将平台 key 放入 Runtime，也不得透传调用方搜索范围或 `resource_urls`。

## 决策

1. Runtime/DSH 不直接访问 WeKnora。GWork 服务端代理处理知识库列表、检索、文档详情和下载，所有请求都经过同一授权决策入口。
2. 代理身份只能来自服务端验证的 SSO 主体上下文。`userId`、组织、项目、WeKnora tenant、KB/document 范围以及上游 Authorization 不接受客户端参数覆盖。
3. 每次请求按用户、组织、项目、资源与动作实时检查访问权。`ResourceBinding` 是 GWork 中的外部资源映射；若成员资格、映射或凭证缺失/过期，一律拒绝。
4. GWork 服务端凭证解析器按组织/项目范围取得仅在服务端保存的 WeKnora 租户 API key，设置 `full_access=false`、`capabilities=["retrieve"]`、授权 KB allowlist 和到期时间。WeKnora `signed_token` API Principal 模式用来透传经过 GWork 验证的主体；签发密钥只保存在 GWork 控制面秘密管理器，Runtime 不接触 API key 或签名密钥。每个请求仍需 GWork ACL 检查，不以 WeKnora API key 范围替代项目成员校验。不同能力集合使用独立 key；禁止平台 key 和越权回退。`api-principal-test-token` 仅用于 Playground，不用于正式 token 签发。
5. WeKnora base URL 来自受控配置且经固定出口策略约束。代理只实现明确列出的只读端点，不提供任意路径转发；请求禁用重定向，设置超时和响应大小上限。
6. 列表结果与 GWork 授权 KB allowlist 求交集。检索请求由代理重建：KB ID 固定为已授权目标，`knowledge_base_ids` 不接受覆盖；`knowledge_ids` 需校验为该 KB 下已授权文档。响应引用只保留经校验的 KB/document，且 `resource_urls` 固定为 `handle`。详情和下载先校验文档到 KB 的绑定，再访问上游。
7. 审计仅记录主体、组织/项目、动作、资源、结果和请求关联 ID；不记录 bearer/API key、查询文本、文档正文或上游错误正文。上游 401/403/超时按失败关闭处理。

## POC 验收

- 两个 GWork 合成应用主体分别具有不同项目与 KB 授权；使用仅 `retrieve` 且范围受限的测试租户 key 与短期 signed principal token，逐项验证 list/search/read/download。
- 交叉项目 KB/文档、伪造主体/tenant、`knowledge_base_ids` 越界、文档/KB 不匹配、撤权、过期/缺失凭证及上游 401/403/超时均不得泄漏名称、片段、正文、下载链接或凭证。
- 验证每个上游请求使用正确主体凭证，且不携带调用方伪造身份；审计脱敏。
- 本地合成代理测试不能代替 WeKnora 真实双身份端到端验收。真实身份凭证及 GWork SSO 到位前，T05 保持开放。

## 版本依据

- WeKnora v0.9.1 OpenAPI：[`docs/swagger.json`](https://github.com/Tencent/WeKnora/blob/v0.9.1/docs/swagger.json)，锁定 commit `71c32af9273482e0dad013d0e3bea2f4d719516c`；租户 key 范围、能力和 signed principal 行为经同 tag 服务端源码及测试核对（[`tenant API key`](https://github.com/Tencent/WeKnora/blob/v0.9.1/internal/application/service/tenant_api_key.go)、[`auth middleware`](https://github.com/Tencent/WeKnora/blob/v0.9.1/internal/middleware/auth.go)、[`signed principal tests`](https://github.com/Tencent/WeKnora/blob/v0.9.1/internal/middleware/auth_api_principal_test.go)）。
- 搜索参数定义：`SearchParams` 包括 `knowledge_base_ids`、`knowledge_ids`、`query_text` 和检索开关/阈值；混合检索响应含 `knowledge_id`。
- 仓库中的 WeKnora 双空间合成服务见 [runbook](../runbooks/weknora-synthetic.md)。
