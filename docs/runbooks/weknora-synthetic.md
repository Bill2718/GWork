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
