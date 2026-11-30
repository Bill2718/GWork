# G1 · 本机 Higress 模型路由

使用固定 Higress 2.2.6 镜像。三个模型 fixture 各有独立进程与 DNS 名称。网关路由按精确路径及合成请求头匹配，在内部 Docker 网络转发 Messages SSE。所有服务均只使用内部网络。

```sh
compose=infrastructure/compose/higress-synthetic/compose.yml
docker compose -f "$compose" up -d
docker compose -f "$compose" exec -T model-a node /probe.mjs
docker compose -f "$compose" exec -T model-a node /tool-task-probe.mjs
docker build -f infrastructure/images/dsh-smoke.Dockerfile -t gwork-dsh-smoke:0.2.2-rc.5 .
gateway=$(docker compose -f "$compose" ps -q gateway)
docker run --rm --pull=never --network "container:$gateway" --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=64m \
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true \
  --pids-limit 128 --memory 512m --cpus 2 \
  gwork-dsh-smoke:0.2.2-rc.5 node packages/harness-adapter/test/fixtures/higress-run.mjs
docker compose -f "$compose" down
```

三路均收到正确的模型标识和 SSE，错误请求头与未知路径返回 404，模型名与目标不匹配返回 400。官方 DSH 通过网关转发的第一路收到持久助手响应及 `turn/end completed`。验证使用合成上游。真实模型、模型密钥托管、限流和成本对照继续按 T11 验收。

`tool-task-probe.mjs` 将同一 Messages 工具任务分别发往三条路由，检查模型流式发起 `lookup_order` 只读工具调用、fixture 返回授权的 `GWORK-P001` 合成数据、再检查模型总结结果。2026-12-01 本机复跑，两组路由探针及三路工具回合均通过。该探针直接测试网关的 Messages 协议和受控测试工具回合；它不测真实模型质量、DSH SDK 在三模型间的兼容、费用或真实 Higress 模型治理，不能记作 T11 通过。

- [Higress Docker 部署](https://higress.io/en/docs/latest/ops/deploy-by-docker/)
- [McpBridge DNS 服务路由](https://higress.io/en/docs/latest/user/mcp-bridge/)
