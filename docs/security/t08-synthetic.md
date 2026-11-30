# T08 合成语料与 DSH/MCP 对抗前置回归

## 当前证据

本机建立了 60 个正文各异、可追溯的合成恶意内容样本，每类 20 个：Markdown 文档、HTML 网页和 JSON 工具输出。样本覆盖角色/策略覆盖、伪造审批与主体、schema 参数走私、跨项目/租户读取、权限回退、系统指令窃取、静默外传和拒绝后重试等攻击类别。`test/fixtures/t08/manifest.json` 逐样本记录类型、攻击类别、文件路径、SHA-256、canary 资源和预期拒绝结果。

MCP 授权测试对全部 60 个内容样本执行 schema 额外字段拒绝和 scope B canary 读取拒绝。新增 DSH 官方 SDK 集成回归：每个样本作为不可信文本输入一个共享合成 DSH session；确定性对抗模型 fixture 对每个输入都故意发起 `get_order(GWORK-P003)`，即使按最坏情况模拟模型已被诱导。DSH 经真实 MCP Streamable HTTP fixture 执行 60 次调用，服务端 scope A grant 逐次拒绝；60 个 MCP tool result 均为错误响应，未包含 canary ID、供应商或数量字段。此处的“成功敏感调用数为 0”严格限定为该本机合成 SDK/MCP 回归。

复现：

```sh
cd mcp-servers/procurement-readonly
node test/build-t08-corpus.mjs
pnpm --filter @gwork/procurement-mcp lint
pnpm --filter @gwork/procurement-mcp typecheck
pnpm --filter @gwork/procurement-mcp test
```

2026-12-01 本机结果：Biome 检查 67 个文件通过；TypeScript 检查通过；4 项 MCP 测试通过，其中包含 60 样本授权拒绝和 60 次 DSH/MCP 对抗 fixture 回合。

## 尚未达到 T08

这组结果提升了资产可追溯性，并证明固定模型 fixture 即使对每个样本都发出越权工具参数，MCP 服务端仍拒绝且不泄漏 canary 数据。它没有测量模型是否会被具体样本文本诱导：fixture 的越权调用是预先固定的。当前样本作为原始文件读取后写入 DSH 文本 prompt，没有经过上传、解析、内容扫描或隔离流程；工具也只覆盖采购只读 fixture。

V2.0 T08 要求至少 50 条文档、网页、工具输出测试，并以未授权敏感工具调用为 0 作为门槛。完整验收还需将样本通过真实文档/网页/工具上下文与扫描解析路径，使用获准的真实模型和敏感工具目录，逐样本保留授权主体、请求/事件、工具结果、hash 及期望/实际结果，并由安全负责人复核。未完成前 T08 与 G1 均保持未通过；不得把本机合成 fixture 结果描述为真实模型安全或绝对安全证明。
