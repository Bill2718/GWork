# DSH SDK 验证记录

官方候选为 `dsh-v0.2.2-rc.5`，Git commit 和 npm 完整性值见 [版本清单](../../versions.lock)。下载的 master 压缩包声明 0.2.3-alpha.3，压缩包注释标识 commit `841f76d3c51966375ebed9b25512ebce4ac02079`，用于版本比对。

- [官方发布](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5)
- [固定标签 SDK 协议](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/sdk/protocol)
- [固定标签 SDK 客户端](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/sdk/client)

## 可复现行为

| 场景 | 验证口径 | 阶段 |
| --- | --- | --- |
| 握手与执行 | 官方 CLI 进程完成 initialize，prompt 返回消息 ID，session/wait 后收到 assistant/message 与 turn/end | G0 |
| 事件 | 同一 session 的 sourceSeq 严格递增。持久 GWork Run 序列、游标与 SSE 属于控制面 | G0 |
| 会话恢复 | 关闭并重启进程，读取同一私有会话。在新 Prompt 的模型请求中核验已提交历史 | G0 |
| 审批决定 | Cordis 测试插件发起请求。单次批准写入标记，拒绝或超时产生相应终态，停止期间撤销尚未完成的审批 | G1 |
| 终止 | 关闭持有未完成模型请求的 CLI，验证连接释放以及另一个 CLI 的独立运行 | G0 |
| 模型、知识与产物 | Higress 真实模型、WeKnora 授权、只读采购 MCP 和原生 Office 验证 | G1 |

SDK 的 `session/prompt` 适合输入文字，不进入原生 slash 命令分发。读取已提交会话使用 `session/resume`。0.2.2-rc.5 没有独立的 per-session close 或 prompt-cancel。进程级关闭由 SDK 等待实际 CLI 退出。隔离平台还需验证整个运行环境的撤销、销毁与资源回收。

POC 保证模型请求只面向本机合成服务，并在模型请求中断言工具列表为空。常驻 shell、文件和目录工具通过 [POC patch](../../profiles/cloud/sdk-poc.patch.yml) 禁用。外部沙箱、真实模型许可、审批超时与企业授权需要独立验收。POC 命令及数据入口见仓库 README。

## 2026-11-30 执行记录

- macOS arm64，Node 24.14.1，pnpm 10.33.0。冻结 lockfile 安装、lint、typecheck、三项 SDK 集成测试和 200 次合成生命周期检查全部通过。
- 审计初次发现 4 高危和 6 中危。锁定修复后的同一主版本依赖，复跑测试与 `pnpm audit --prod`，结果为 0 项告警。OpenTelemetry API 固定为与同组依赖兼容的 1.9.1。
- 第三方清单保存在本地 `.poc`。可通过 `pnpm licenses list --prod --json` 与 `pnpm dlx @cyclonedx/cdxgen@12.9.3 -t pnpm --no-install-deps` 重新生成。此次生成 CycloneDX 1.7 SBOM，含 688 个组件。镜像扫描和发布签名属于 G1/G3 的供应链验收。
- [受限 Linux 容器验证和 G1 门槛](runtime-isolation.md)


## G1 审批期限验证

执行 `pnpm test`。测试通过原版 CLI 与 SDK 发起审批，合成插件只在当前临时工作区写入固定标记。单次批准会写入标记。拒绝、超时后收到迟到同意、关闭时收到迟到同意三种情况都不会写入标记。超时记录的 SDK 结果为 `cancelled`，审批事件使用同一个 ID。正常关闭仍以 SDK 确认 CLI 实际退出为准。

测试期限为 100 毫秒，便于复现迟到决定。产品审批时长、审批人与项目权限、并发审批记录和强隔离执行环境的销毁仍按各自的验收要求验证。

审批出现在执行后期时，SDK 的整个等待请求可能先超时。该路径会立即撤销挂起审批、等待 CLI 退出，再返回超时错误。回归测试使用真实 SDK 延迟发起审批，验证超时后的迟到同意不会执行操作。业务审批及执行环境退出仍需在正式 Worker 中独立验证。

## 相邻版本兼容检查

2026-12-01 在独立 macOS arm64 目录用 rc.4 CLI/SDK，npm dist.integrity 与版本清单一致。Harness Adapter TypeScript 检查通过；全套 11 项集成测试启用长测后通过（10 项常规用例 + 200/200 soak），覆盖会话恢复、Approval allow/reject/cancel、关闭撤销、等待超时/迟到同意及并行进程隔离。验证使用本机合成服务。

- rc.4 tag commit `3f321d32bfe382212a8ed8785c1d47a5a300aa23`
- CLI 完整性 `sha512-DRJaTWIk4ObkDOHxld+XjFgHdKzX5UApE7PjzE/Espy44m1fT4pY7LRJCMDCFD+ArIJ+Gwl1FL9g1/UlMwNvpw==`
- SDK 完整性 `sha512-hBddk1GOKDcIJC21LOHS8k+12RL88KgTm5YDsOV0CglcMzeJpDKDw4U6HD4sg73Wcn/G3wVZznWpGw5iWNDQ6Q==`

## 2026-12-01 生命周期失败清理回归

修复初始化超时、历史恢复失败后的 Runtime 清理，并限制每个实例只允许一次 `open()`；初始化、恢复及 Prompt 互斥。使用锁定的 DSH/SDK `0.2.2-rc.5` 和本机合成 Messages 服务重新执行：

- `pnpm lint`、`pnpm typecheck`、`pnpm test`：全部通过；Harness Adapter 10 项通过、长测跳过，采购 MCP 2 项通过。
- `GWORK_SDK_SOAK=1 pnpm --filter @gwork/harness-adapter test`：11 项通过，200/200 次合成生命周期检查成功，0 失败。
- 新增真实 SDK 回归覆盖初始化超时后关闭、恢复不存在会话后关闭、重复/并发 `open()` 不替换审批处理器。

该证据覆盖本机受限 POC 生命周期，不验证父子进程树销毁、OpenSandbox、T07/T12 或真实模型。rc.4 的同 integrity Adapter/生命周期回归及 200/200 soak 通过，但临时未锁定的 rc.4 依赖解析曾报告 4 项 high、6 项 moderate（undici）及 OpenTelemetry peer 版本不匹配；不能据此归因于 rc.4 发布本身。复核时在独立临时 lockfile 中复用仓库四条 overrides，最终为 undici 8.12.2、OpenTelemetry API 1.9.1；`pnpm audit --prod --audit-level=high` 报告 `No known vulnerabilities found`。临时 lockfile SHA256 为 `a137fae10d64c696d24234af3c9f22b02316039f3ba8fc97e342cb45fb727b5b`，它是当前 registry 下新生成的解析结果，不是上游原始锁文件。由此，rc.4/rc.5 相邻版本 Adapter 契约与安全用例在本机合成环境通过，T13 本地 POC 验收完成；不代表其它运行环境、安全签字或 G1 准入。

## 2026-12-01 T14 依赖与许可证刷新

macOS arm64，Node 24.14.1、pnpm 10.33.0、uv 0.12.10；仓库根目录执行以下命令，报告保存在被 `.gitignore` 排除的 `.poc/t14-refresh/`，不纳入版本控制：

```sh
mkdir -p .poc/t14-refresh
shasum -a 256 pnpm-lock.yaml skills/procurement-report/uv.lock
pnpm audit --prod --json > .poc/t14-refresh/pnpm-audit.json
uv audit --project skills/procurement-report --locked > .poc/t14-refresh/uv-audit.txt 2>&1
pnpm licenses list --prod --json > .poc/t14-refresh/licenses.json
env -u NODE_PATH pnpm dlx @cyclonedx/cdxgen@12.9.3 -t pnpm --no-install-deps -o .poc/t14-refresh/sbom.cdx.json
docker sbom version
docker image ls --digests
```

锁文件摘要：`pnpm-lock.yaml` SHA-256 `6a18ecdb1cd1ef5afb9fa61254bcbd9f0457f442ff322a16611c574edd864b6b`；`skills/procurement-report/uv.lock` SHA-256 `bf1f784d24a5a84eefffa05448f7c106cc5367a19bf31fb0ef8191e274a304c6`。pnpm 生产依赖审计为 0 项已知漏洞；uv 锁定的 11 个包为 0 项已知漏洞。CycloneDX 1.7 SBOM 有 740 个组件，包含开发依赖；生产许可证报告有 12 类，无标记为 unknown 的项目。LGPL-3.0-or-later 的 `@img/sharp-libvips-darwin-arm64@1.3.4` 与 MPL-2.0 的三个 `@deepseek-ai/libreoffice-kit@0.2.3` 包需法务评估实际分发义务。报告经常见密钥模式扫描未命中，但这不能证明排除所有敏感内容。

Docker SBOM CLI 为 docker-sbom 0.6.0 / Syft 0.43.0；本轮仅核验本机工具和镜像 digest，没有对镜像执行漏洞扫描，也没有签名或备份恢复演练。Node/Higress/WeKnora/PostgreSQL/Redis 等固定镜像仍需完整镜像漏洞与许可证检查。故 T14 仍开放；0 已知依赖漏洞结果只针对本次锁文件和扫描时点，不代表全仓库、镜像或后续更新安全。
