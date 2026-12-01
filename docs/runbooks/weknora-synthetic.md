# G1 · WeKnora 合成知识库验证

固定 WeKnora v0.9.1、ParadeDB 0.27.1-pg17 与 Redis 7.4.12 官方基镜像。合成环境中的 Redis 由 [专用 Dockerfile](../../infrastructure/images/weknora-redis-synthetic.Dockerfile) 基于锁定官方 digest，将 Alpine v3.22 官方签名的 zlib 更新到 `1.4-r0`，并将 `libcrypto3`/`libssl3` 更新到 `3.5.9-r2`；包版本、aarch64/amd64 SHA-256 和 APKINDEX SHA-256 见 `versions.lock`。该派生镜像仅用于本机合成 WeKnora POC，不是上游发布镜像或生产锁定镜像。所有连接走内部 Docker 网络，采用 Markdown 文件与确定性向量 fixture。WeKnora 实际执行文件保存、解析、索引、检索和下载。数据服务升级属于可销毁的合成 POC 环境；不对已有数据库卷执行 PostgreSQL 大版本迁移。

## 运行方式

以下命令从仓库根目录执行。临时配置只用于合成测试库。

```sh
compose=infrastructure/compose/weknora-synthetic/compose.yml
umask 077
test_env=$(mktemp)
for name in DB_PASSWORD REDIS_PASSWORD JWT_SECRET SIGNING_KEY; do
  printf 'GWORK_WEKNORA_%s=%s\n' "$name" "$(openssl rand -hex 32)" >> "$test_env"
done
printf 'GWORK_WEKNORA_AES_KEY=%s\n' "$(openssl rand -hex 16)" >> "$test_env"
docker compose --env-file "$test_env" -f "$compose" up -d --build
docker compose --env-file "$test_env" -f "$compose" exec -T embeddings node /probe.mjs
docker compose --env-file "$test_env" -f "$compose" down -v
rm "$test_env"
```

## 测试结果

两个用户登录各自空间，上传各自的合成 Markdown。每个用户都能看到自己的知识库、按制度编号检索到自己的条目并下载原文件。双向测试另外五个接口，包括知识库详情、文档列表、检索、文档详情和下载，跨范围请求全部被拒绝，共 10 次。

这套测试覆盖原生 WeKnora 空间边界。GWork 仍需在自己的控制面按用户与项目限制可选知识库，接入企业身份后重复验收。合成向量用于验证链路，向量召回质量和实际模型配置进入对应验收。

已有本机 WeKnora 可在授权的登录会话中使用「模型测试」或官方 API。接口通过已配置模型 ID 使用服务端保存的凭据，调用时保持原模型和上游地址。GWork 的合成测试环境自带临时凭据。

- [WeKnora v0.9.1 API](https://github.com/Tencent/WeKnora/blob/v0.9.1/docs/swagger.json)

## GWork adapter 真实 API 探针

可选 `proxy-poc` profile 在独立容器里运行 `@gwork/weknora-adapter`，不改变默认合成探针的服务集合。按锁定的 WeKnora v0.9.1 源码核对路由与字段：[tenant routes](https://github.com/Tencent/WeKnora/blob/v0.9.1/internal/router/routes_auth_tenant.go)、[tenant handlers](https://github.com/Tencent/WeKnora/blob/v0.9.1/internal/handler/tenant.go)。租户 API key 用 `POST /api/v1/tenants/{id}/api-keys`，字段为 `full_access:false`、`knowledge_base_ids`、`capabilities:["retrieve"]`、`expires_at_unix`；签名身份配置用 `PUT .../api-principal-config`，字段为 `mode:"signed_token"`、`hmac_secret`。探针在进程内生成一次性 HMAC secret，将其配置到 disposable tenant，并由 GWork `WeKnoraSignedPrincipalTokenIssuer` 按 v0.9.1 的 HS256、`sub`、`tenant_id`、`aud:"weknora"`、`exp` 契约签发 10 分钟 token；不调用 WeKnora 的 Playground test-token API，也不写入或输出 HMAC secret。

```sh
compose=infrastructure/compose/weknora-synthetic/compose.yml
umask 077
test_env=$(mktemp)
cleanup() {
  docker compose --env-file "$test_env" --profile proxy-poc -f "$compose" down -v
  rm "$test_env"
}
trap cleanup EXIT
for name in DB_PASSWORD REDIS_PASSWORD JWT_SECRET SIGNING_KEY; do
  printf 'GWORK_WEKNORA_%s=%s\n' "$name" "$(openssl rand -hex 32)" >> "$test_env"
done
printf 'GWORK_WEKNORA_AES_KEY=%s\n' "$(openssl rand -hex 16)" >> "$test_env"
pnpm --filter @gwork/weknora-adapter build
docker compose --env-file "$test_env" --profile proxy-poc -f "$compose" up -d
docker compose --env-file "$test_env" --profile proxy-poc -f "$compose" exec -T embeddings node /probe.mjs
docker compose --env-file "$test_env" --profile proxy-poc -f "$compose" exec -T proxy-probe node /proxy-probe.mjs
```

验收结果：固定镜像 `wechatopenai/weknora-app:v0.9.1` 上，原有直接 API 探针通过；adapter 探针对 A/B 两个独立用户、租户、项目与知识库分别完成 list、search、read、download。每个租户 key 均为 `full_access=false`、仅 `retrieve`、仅本租户知识库且一小时过期；每个 external-user token 有效期 10 分钟。逐请求断言确认 adapter 同时传递了对应 tenant API key 与 signed token。对方知识库和文档的项目策略拒绝，以及租户 API key 跨知识库搜索拒绝均通过。新增撤销场景先以 A 身份成功访问，再撤销内存策略中的 project/KB binding，继续使用同一个 principal 和旧凭据：`listKnowledgeBases` 返回空列表且不调用上游；`listDocuments`、search、read、download 均在上游前拒绝为 `not_found`，审计分别记为 list `allowed`（空结果）及资源操作 `denied`。撤销后 adapter fetcher 调用数不变，审计不含内容标记或凭据。完整探针共断言 23 条审计事件。adapter 单测 14 项、Biome lint 通过。测试在独立 `gwork-weknora-t05-revocation` Compose project 使用随机临时凭证及 internal network 完成，结束后容器、网络与 volumes 均核实清理。

此结果验证 adapter 到 WeKnora v0.9.1 的真实 REST 交互、合成授权撤销即时生效和租户侧能力边界；身份与项目策略仍由探针内存 fixture 提供，尚未接入企业 SSO、GWork 持久化 RBAC/ABAC、生产密钥托管或部署网络，不能据此关闭真实服务 T05。生产必须由 GWork 受控服务按可信主体、WeKnora tenant 和短期 audience 签发 signed token，并从密钥管理服务读取租户 key。该合成探针没有调用 WeKnora Playground token 签发接口，也没有访问现有用户服务或其中配置的凭据。原始 Compose logs 保存在本机忽略目录 `.poc/t05-revocation/`，未提交。

## 办公制度问答

在上节的独立 `proxy-poc` Compose project 启动后，追加以下命令。它用两份合成会议室预约制度注册两个独立测试身份。默认入口继续运行采购权限回归。

```sh
docker compose --env-file "$test_env" --profile proxy-poc -f "$compose" \
  exec -T proxy-probe node /proxy-probe.mjs --policy-qa
```

2026-12-01 在锁定 WeKnora v0.9.1 内网 Compose 环境执行。用两个身份查询同一个实际问题「会议室预约如需取消，至少应提前多久？」A 与 B 分别从自己的检索片段提取「2 小时」和「24 小时」。按命中引用读取文档并下载原文，确认回复逐字存在于原文。证据记录文档、片段 ID 及原文 SHA-256。跨范围读取被拒绝，撤权后旧凭据的资源请求在调用上游前失败。默认采购探针回归也通过。已核查临时 Compose 容器、卷和网络清理。

答复采用确定性原文摘录，向量使用合成 fixture。此验证覆盖 G1-A 的检索、引用、原文和授权路径。目标环境的真实双身份 T05、质量对照 T10 及模型生成质量待验。本机证据位于 `.poc/office-policy/`。

## 2026-12-01 本机用户 WeKnora 只读状态核查

- Docker 中 `WeKnora-app` 正在运行且容器健康；镜像引用为 `wechatopenai/weknora-app:latest`，OCI 元数据显示版本 `v0.8.0`、revision `1edcd54b43606d9079bb36650efe3f68707a79ea`，容器 image ID 为 `sha256:14953fcb990c59b2546f00e94673d2a4c88689e3319bfcf2b06f82feaccec9b4`。使用 `latest` 引用不满足固定 tag/digest 的生产基线。
- 本机 `GET /health` 返回 200；匿名 `GET /`、`GET /api/v1/health`、`GET /api/v1/knowledge-bases` 均返回 401。浏览器访问 `http://localhost` 显示 WeKnora 登录页，没有现成登录会话。
- 匿名认证配置接口返回 `registration_mode=self_serve`、`complex_password_enabled=false`，OIDC 配置为未启用；Docker 将 8080 绑定到空 `HostIp`（即所有主机接口）。本次没有探测外部网络可达性，也没有注册账号或调整防火墙/服务配置；应由服务所有者评估公开注册及监听范围。
- `/Users/liyi/Documents/WeKnora` 的本地 Git checkout 为 `main`、HEAD `2a6a9c251734d12bf65bf17d8f3412689ebed4e1`，相对镜像 revision `1edcd54b43606d9079bb36650efe3f68707a79ea` 多 172 个提交且有未跟踪 `output/`。未检查或修改该目录中的输出；本地 checkout 不能代表正在运行的服务代码。
- 本次只查容器元数据、HTTP 状态码和登录页；没有读取容器环境变量值、数据库、知识内容或模型凭据，也没有写入、修改或删除用户 WeKnora 数据。
- 后续真实 T05 需要用户提供安全的登录/只读凭据引用方案；WeKnora 模型 Provider token 不等同于 WeKnora 用户 API 凭据。还需确认运行中 `v0.8.0` 服务与锁定 `v0.9.1` adapter 契约兼容，并准备两个独立主体及授权 KB。当前只证明服务存活及匿名请求被拒绝，不能证明认证后 API、知识内容或 ACL。

## 2026-12-01 GWork Signed Principal Token 回归

- `WeKnoraSignedPrincipalTokenIssuer` 以 Node 内置 `createHmac` 签发 HS256 JWT；固定声明为 `sub`、数值型 `tenant_id`、`aud="weknora"`、`iat` 和 Unix 秒 `exp`。最多 15 分钟有效，拒绝弱 HMAC、空/控制字符/超过 128 UTF-8 字节的主体、无效 tenant ID、过期或超时到期时间。
- 签名和声明单测通过；13 项 WeKnora Adapter 测试全部通过，覆盖 JWT 签名/边界、过期 key/token 和审计、MIME 安全及跨范围拒绝。
- 使用固定 WeKnora v0.9.1 digest 在全新 Compose project `gwork-weknora-tokenissuer` 运行 `probe.mjs` 和 `proxy-probe.mjs`。A/B disposable tenant 配置同一租户内存 HMAC 后，由 GWork issuer 签发各自 10 分钟 token；两组真实 list/search/read/download、知识库范围拒绝、文档范围拒绝及 API key 交叉 KB 拒绝均通过。
- `docker compose down -v` 后核查临时容器、卷和网络均已清除。只访问新建的合成 WeKnora，未访问个人服务或读取其中的模型 token。
