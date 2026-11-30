# WeKnora v0.8.0 与 GWork Adapter 静态契约核对

## 核对对象

- 用户本机运行镜像 OCI 元数据：`wechatopenai/weknora-app:latest`，版本标签 `v0.8.0`，source revision `1edcd54b43606d9079bb36650efe3f68707a79ea`，image ID `sha256:14953fcb990c59b2546f00e94673d2a4c88689e3319bfcf2b06f82feaccec9b4`。
- GWork `@gwork/weknora-adapter` 当前 POC 的目标 API 契约：固定 WeKnora v0.9.1。对照本地官方 WeKnora 仓库中由运行镜像 revision 指定的源码文件，不使用其较新的 `main` checkout 推断运行服务行为。

## 接口对照结果

| 能力 | GWork Adapter 请求 | v0.8.0 源码证据 | 静态结果 |
| --- | --- | --- | --- |
| KB 列表 | `GET /api/v1/knowledge-bases` | `internal/router/routes_knowledge.go` 注册 GET；`router_api_key_capabilities_test.go` 将其列入 retrieve key 可访问路由 | 路径与能力匹配 |
| 文档列表 | `GET /api/v1/knowledge-bases/{id}/knowledge?page=&page_size=` | `routes_knowledge.go` 的 KB knowledge read route；`router_api_key_capabilities_test.go` 覆盖 GET | 路径匹配，分页响应仍需运行时核对 |
| 混合检索 | `POST /api/v1/knowledge-bases/{id}/hybrid-search?resource_urls=handle`，发送 `query_text`、KB allowlist 及可选 `knowledge_ids` | 同文件注册 POST；`internal/types/search.go` 定义对应字段；handler 接受 `resource_urls` 的 `handle` 形式 | 方法、路径、主要字段匹配 |
| 文档详情 | `GET /api/v1/knowledge/{id}` | `routes_knowledge.go` 注册只读路由；retrieve capability 路由测试覆盖 | 路径匹配 |
| 文档下载 | `GET /api/v1/knowledge/{id}/download` | route 位于 retrieve API-key group；但 `internal/handler/knowledge.go` 的 `DownloadKnowledgeFile` 还调用 `resolveKnowledgeAndValidateKBAccess(..., OrgRoleEditor)` | 路径和 retrieve key 存在；外部主体仍需满足 KB Editor 角色检查，必须运行时验证；不得增加 ingest/full-access 绕过 |
| 外部主体 | `X-API-Key` + `X-External-User-Token` | `internal/middleware/auth.go` 读取对应 header，验 HS256、`sub`、`tenant_id`、`aud=weknora` 和 `exp` | 与 GWork issuer 声明匹配；运行时 tenant 配置与主体映射未验证 |
| 凭证范围 | tenant key 的 `full_access=false`、`retrieve`、KB allowlist；短期外部主体 token | `internal/types/tenant_api_key.go` 定义 retrieve 能力与 KB IDs；middleware 限制外部主体 token 最大有效期 24 小时 | GWork 15 分钟 token 在时限内；实际 key 配置未验证 |

复核命令示例（需要本机 WeKnora checkout）：

```sh
git -C /Users/liyi/Documents/WeKnora show 1edcd54b43606d9079bb36650efe3f68707a79ea:internal/router/router_api_key_capabilities_test.go
git -C /Users/liyi/Documents/WeKnora show 1edcd54b43606d9079bb36650efe3f68707a79ea:internal/middleware/auth.go
```

## 结论与边界

在已检查的源码范围内，没有发现 GWork Adapter 所用五个只读端点、认证 header 或主要检索字段与 v0.8.0 的静态接口冲突。一个需要运行时澄清的授权交互是原件下载：API key gate 允许 retrieve 能力，但 handler 另要求外部主体在该 KB 上具备 Editor 角色；仅有 GWork read grant 和 retrieve-only key 是否足够，不能从路径静态匹配推断。这只表示存在继续做隔离合成运行时探针的依据，不表示 Adapter 已支持或运行于用户 v0.8.0 服务。

## 2026-12-01 隔离 v0.8.0 运行时探针

在独立 Compose project `gwork-weknora-v08-compat` 中，以本机已缓存的 WeKnora app image 运行一次隔离合成探针。启动前校验镜像 ID 为 `sha256:14953fcb990c59b2546f00e94673d2a4c88689e3319bfcf2b06f82feaccec9b4`；运行时没有连接用户现有服务。Compose 网络为 `internal: true`，无宿主机端口映射；使用临时随机 DB/Redis/JWT/签名密钥、独立命名卷和 CPU/内存/PID 上限。

结果：基础 WeKnora 探针对 A/B 两个合成租户分别完成 KB/Markdown 创建、检索与原文件下载，每个主体的 5 个跨租户读取请求均拒绝。随后 GWork `WeKnoraReadOnlyProxy` 针对两组独立合成主体各使用 `full_access=false`、仅 `retrieve`、单 KB allowlist 的 API key 和 10 分钟 HS256 signed principal，真实调用 v0.8.0 REST 完成 list/search/read/download；跨项目 KB、文档和手工越界 search 均拒绝。Adapter probe 断言每主体凭证正确传播、18 条审计事件不含查询文本/密钥。该结果也验证此 v0.8.0 synthetic 主体在 retrieve-only key 下可以通过 Editor 下载检查，未扩大 API key 能力。

探针通过后只对该独立 Compose project 执行 `down -v --remove-orphans`；随后检查对应容器、卷和网络均已清除，原有 `WeKnora-app` 仍在运行。没有读取或访问用户 WeKnora 的账号、Provider token、数据库或知识内容。

该运行时探针验证的是已缓存 v0.8.0 镜像中的合成租户与 GWork Adapter 调用路径，不是用户服务配置、用户 KB ACL、外部主体映射或安全准入。真实 T05 仍需用户服务所有者确认网络/注册策略，提供安全的只读凭据引用与两个测试身份，并在目标环境中重跑 A/B list/search/read/download 和撤权。
