# G1 · 本机 Higress 模型路由

使用固定 Higress 2.2.6 镜像。三个模型 fixture 各有独立进程与 DNS 名称。网关路由按精确路径及合成请求头匹配，在内部 Docker 网络转发 Messages SSE。所有服务均只使用内部网络。

```sh
compose=infrastructure/compose/higress-synthetic/compose.yml
project="gwork-higress-$(date -u +%Y%m%dT%H%M%SZ)"
cleanup() { docker compose -p "$project" -f "$compose" down --remove-orphans; }
trap cleanup EXIT
docker compose -p "$project" -f "$compose" up -d
docker compose -p "$project" -f "$compose" exec -T model-a node /probe.mjs
evidence=".poc/t11-higress-synthetic-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$evidence"
docker compose -p "$project" -f "$compose" exec -T model-a node /tool-task-probe.mjs > "$evidence/records.jsonl"
node infrastructure/compose/higress-synthetic/t11-report.mjs "$evidence/records.jsonl" "$evidence/summary.json"
docker build -f infrastructure/images/dsh-smoke.Dockerfile -t gwork-dsh-smoke:0.2.2-rc.5 .
gateway=$(docker compose -p "$project" -f "$compose" ps -q gateway)
docker run --rm --pull=never --network "container:$gateway" --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=64m \
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true \
  --pids-limit 128 --memory 512m --cpus 2 \
  gwork-dsh-smoke:0.2.2-rc.5 node packages/harness-adapter/test/fixtures/higress-run.mjs
```

三路均收到正确的模型标识和 SSE，错误请求头与未知路径返回 404，模型名与目标不匹配返回 400。官方 DSH 通过网关转发的第一路收到持久助手响应及 `turn/end completed`。验证使用合成上游。真实模型、模型密钥托管、限流和成本对照继续按 T11 验收。

`task-set.json` 固定工具任务及预期工具参数/结果，探针逐路由写一行 JSONL，包含任务集 hash、证据类型、模型路由标识、工具回合总延迟、首个 HTTP 响应字节时间和 fixture usage。测试费率不可用时 `costUsd` 为 null；不会以合成 token 或延迟伪造模型费用。

`t11-report.mjs` 校验 JSONL 并汇总成功率、P50/P95、协议阻断、token 和成本；失败 attempt 保留在成功率分母，缺失 usage/cost 保持 null。它把 synthetic 单独统计、排除于 T11，报告固定 `t11Passed=false`。`gateEligible` 只代表记录完整且可比较，不验证 real 标签真实性，也不代替评审。

2026-12-01 本机隔离 Compose project 复跑三路工具回合，summarizer 接收 3 条记录并全部归类 synthetic，`t11Passed=false`、`gateEligible=false`。本地 JSONL 与摘要位于被 Git 忽略的 `.poc/t11-higress-synthetic-20261201/`。这些 fixture 只验证测量/汇总管道，不是模型质量、真实模型协议、费用或生产 Higress 治理证据，不能记作 T11 通过。

- [Higress Docker 部署](https://higress.io/en/docs/latest/ops/deploy-by-docker/)
- [McpBridge DNS 服务路由](https://higress.io/en/docs/latest/user/mcp-bridge/)
