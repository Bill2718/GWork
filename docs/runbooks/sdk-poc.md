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

2026-12-01 在独立 macOS arm64 目录以同版 CLI 和 SDK 0.2.2-rc.4 运行类型检查、SDK 测试与只读 MCP 测试。类型检查通过，SDK 7 项、MCP 2 项通过，覆盖会话恢复、审批和超时停止。200 次运行测试未在 rc.4 执行。当前结果属于本机合成服务验证，T13 仍需其他运行环境及完整安全回归。

- rc.4 tag commit `3f321d32bfe382212a8ed8785c1d47a5a300aa23`
- CLI 完整性 `sha512-DRJaTWIk4ObkDOHxld+XjFgHdKzX5UApE7PjzE/Espy44m1fT4pY7LRJCMDCFD+ArIJ+Gwl1FL9g1/UlMwNvpw==`
- SDK 完整性 `sha512-hBddk1GOKDcIJC21LOHS8k+12RL88KgTm5YDsOV0CglcMzeJpDKDw4U6HD4sg73Wcn/G3wVZznWpGw5iWNDQ6Q==`

## 2026-12-01 生命周期失败清理回归

修复初始化超时、历史恢复失败后的 Runtime 清理，并限制每个实例只允许一次 `open()`；初始化、恢复及 Prompt 互斥。使用锁定的 DSH/SDK `0.2.2-rc.5` 和本机合成 Messages 服务重新执行：

- `pnpm lint`、`pnpm typecheck`、`pnpm test`：全部通过；Harness Adapter 10 项通过、长测跳过，采购 MCP 2 项通过。
- `GWORK_SDK_SOAK=1 pnpm --filter @gwork/harness-adapter test`：11 项通过，200/200 次合成生命周期检查成功，0 失败。
- 新增真实 SDK 回归覆盖初始化超时后关闭、恢复不存在会话后关闭、重复/并发 `open()` 不替换审批处理器。

该证据覆盖本机受限 POC 生命周期，不验证父子进程树销毁、OpenSandbox、T07/T12 或真实模型。rc.4 的相邻版本检查没有运行 200 次 soak；T13 仍未完成全部 Adapter 契约与安全回归。
