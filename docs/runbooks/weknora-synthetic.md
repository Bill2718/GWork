# G1 · WeKnora 合成知识库验证

固定 WeKnora v0.9.1、ParadeDB 与 Redis 镜像。所有连接走内部 Docker 网络，采用 Markdown 文件与确定性向量 fixture。WeKnora 实际执行文件保存、解析、索引、检索和下载。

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
docker compose --env-file "$test_env" -f "$compose" up -d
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

可选 `proxy-poc` profile 在独立容器里运行 `@gwork/weknora-adapter`，不改变默认合成探针的服务集合。按锁定的 WeKnora v0.9.1 源码核对路由与字段：[tenant routes](https://github.com/Tencent/WeKnora/blob/v0.9.1/internal/router/routes_auth_tenant.go)、[tenant handlers](https://github.com/Tencent/WeKnora/blob/v0.9.1/internal/handler/tenant.go)。租户 API key 用 `POST /api/v1/tenants/{id}/api-keys`，字段为 `full_access:false`、`knowledge_base_ids`、`capabilities:["retrieve"]`、`expires_at_unix`；签名身份配置用 `PUT .../api-principal-config`，字段为 `mode:"signed_token"`、`hmac_secret`。探针通过 `POST .../api-principal-test-token` 为两个合成身份签发 10 分钟 token，只用于此测试。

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

验收结果：本轮固定镜像 `wechatopenai/weknora-app:v0.9.1` 上，原有直接 API 探针仍通过；新增 adapter 探针对 A/B 两个独立用户、租户、项目与知识库分别完成 list、search、read、download。每个租户 key 均为 `full_access=false`、仅 `retrieve`、仅本租户知识库且一小时过期；每个 external-user token 有效期 10 分钟。逐请求断言确认 adapter 同时传递了对应 tenant API key 与 signed token。对方知识库和文档的项目策略拒绝，以及租户 API key 跨知识库搜索拒绝均通过。探针断言 18 条审计事件仅记录允许/拒绝结果，不含查询文本或凭据。测试完成后销毁临时 compose volumes。

此结果验证 adapter 到 WeKnora v0.9.1 的真实 REST 交互和租户侧能力边界；身份与项目策略仍由探针内存 fixture 提供，尚未接入企业 SSO、GWork 持久化 RBAC/ABAC、生产密钥托管或部署网络。`api-principal-test-token` 是 WeKnora 测试接口，不能用于生产签发；生产必须由 GWork 的受控服务按身份与受众签发短期 signed token，并从密钥管理服务读取租户 key。此次未使用现有个人 WeKnora 服务或其中配置的凭据。
