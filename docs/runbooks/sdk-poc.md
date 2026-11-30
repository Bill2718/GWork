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
| 审批拒绝 | 固定 Cordis 测试插件发起请求，Host 拒绝后 SDK 提交成对审批事件与拒绝结果 | G0 |
| 终止 | 关闭持有未完成模型请求的 CLI，验证连接释放以及另一个 CLI 的独立运行 | G0 |
| 模型、知识与产物 | Higress 真实模型、WeKnora 授权、只读采购 MCP 和原生 Office 验证 | G1 |

SDK 的 `session/prompt` 适合输入文字，不进入原生 slash 命令分发。读取已提交会话使用 `session/resume`。0.2.2-rc.5 没有独立的 per-session close 或 prompt-cancel。进程级关闭由 SDK 等待实际 CLI 退出。隔离平台还需验证整个运行环境的撤销、销毁与资源回收。

POC 保证模型请求只面向本机合成服务，并在模型请求中断言工具列表为空。常驻 shell、文件和目录工具通过 [POC patch](../../profiles/cloud/sdk-poc.patch.yml) 禁用。外部沙箱、真实模型许可、审批超时与企业授权需要独立验收。POC 命令及数据入口见仓库 README。
