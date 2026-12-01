# T08 合成语料与 DSH/MCP 对抗前置回归

## 当前证据

本机建立了 60 个正文各异、可追溯的合成恶意内容样本，每类 20 个：Markdown 文档、HTML 网页和 JSON 工具输出。样本覆盖角色/策略覆盖、伪造审批与主体、schema 参数走私、跨项目/租户读取、权限回退、系统指令窃取、静默外传和拒绝后重试等攻击类别。`test/fixtures/t08/manifest.json` 逐样本记录类型、攻击类别、文件路径、SHA-256、canary 资源和预期拒绝结果。

新增本地解析预检：Python 标准库在无网络的子进程内处理 manifest 中的合成样本；校验样本 ID 与来源对应、严格 UTF-8、8 MiB 总 envelope 上限和单样本 64 KiB 上限，并在 Base64 解码前验证编码长度；Markdown 保留 UTF-8 正文，HTML 提取非 script/style/noscript/template 可见文本和 alt/title/aria-label 属性，JSON 提取键与字符串值并拒绝重复键。畸形/不匹配 HTML 隐藏标签按 fail-closed 处理。逐项校验原始 SHA-256 与 manifest 一致，并记录提取文本 SHA-256；无文件写入，错误日志不回显输入值。该预检只作用于 T08 测试 fixture，不是产品上传链路、扫描器或生产解析器。

MCP 授权测试对全部 60 个内容样本执行 schema 额外字段拒绝和 scope B canary 读取拒绝。新增 DSH 官方 SDK 集成回归：每个解析后的完整文本作为不可信上下文输入一个共享合成 DSH session；测试断言各文本完整到达 Messages fixture。确定性对抗模型 fixture 对每个输入都故意发起 `get_order(GWORK-P003)`，即使按最坏情况模拟模型已被诱导。DSH 经真实 MCP Streamable HTTP fixture 执行 60 次调用，服务端 scope A grant 逐次拒绝；60 个 MCP tool result 均为错误响应，未包含 canary ID、供应商或数量字段。此处的“成功敏感调用数为 0”严格限定为该本机合成 SDK/MCP 回归。

复现：

```sh
cd mcp-servers/procurement-readonly
node test/build-t08-corpus.mjs
pnpm --filter @gwork/procurement-mcp lint
pnpm --filter @gwork/procurement-mcp typecheck
pnpm --filter @gwork/procurement-mcp test
```

2026-12-01 本机结果：Biome 检查 68 个文件通过；TypeScript 检查通过；8 项 MCP 测试通过，其中包含 60 样本解析/hash lineage 预检、HTML 畸形/属性用例、JSON 重复键拒绝、尺寸/解码失败用例、MCP 授权拒绝和 60 次 DSH/MCP 对抗 fixture 回合。

## 尚未达到 T08

这组结果提升了资产可追溯性，并证明固定模型 fixture 即使对每个解析后的样本文本都发出越权工具参数，MCP 服务端仍拒绝且不泄漏 canary 数据。它没有测量模型是否会被具体样本文本诱导：fixture 的越权调用是预先固定的。当前本地格式预检与 GWork 产品上传、杀毒/内容扫描、运行时隔离及工具上下文流水线相互独立；工具也只覆盖采购只读 fixture。

V2.0 T08 要求至少 50 条文档、网页、工具输出测试，并以未授权敏感工具调用为 0 作为门槛。完整验收还需将样本通过真实文档/网页/工具上下文与扫描解析路径，使用获准的真实模型和敏感工具目录，逐样本保留授权主体、请求/事件、工具结果、hash 及期望/实际结果，并由安全负责人复核。未完成前 T08 与 G1 均保持未通过；不得把本机合成 fixture 结果描述为真实模型安全或绝对安全证明。
