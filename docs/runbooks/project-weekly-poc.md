# G1-A 项目周报与进度分析

用合成项目进度表与会议记录，生成可编辑的 Word 周报、Excel 风险清单、PowerPoint 简报和 PDF 周报。DSH CLI 与 TypeScript SDK 使用仓库锁定版本。模型由回环地址的确定性 Messages fixture 提供。输入来自固定文件，办公室文件生成器独立于模型进程，在收到完成事件并校验返回值后运行。

## 复现

在仓库根目录使用官方 Node.js 24.22.3、锁定 pnpm 和 uv。命令需要一个尚不存在的产物目录。文件生成复用现有 Office 依赖锁。

```sh
pnpm --filter @gwork/harness-adapter build
mkdir -p .poc
node tests/integration/project-weekly-poc.mjs .poc/project-weekly-local
```

现有命令输出 `weekly-report.docx`、`risk-register.xlsx`、`weekly-brief.pptx`、`weekly-report.pdf` 和 `evidence.json`。证据包含输入和产物的 SHA-256、实际 SDK 事件序列、终态及文件回读断言。固定的合成响应与从 CSV 和会议记录独立计算的结果逐字段比较。源文件在完成后重新读取并核对摘要。CI 运行同一脚本。

## 2026-12-01 首次两格式验证

- 官方 Node.js 24.22.3 与 DSH CLI/SDK 0.2.2-rc.5 运行通过。DSH 发出完成事件后生成两份产物。5 项工作中 2 项完成、2 项逾期。周报和风险清单都保留 2 项会议决定，并可按进度行或会议决定编号追溯源文件。
- 以 python-docx 和 openpyxl 回读两份完整文件。公式样文本用例保留字符串类型。使用同一目录再次运行时收到 `EEXIST`，原先两份产物和证据文件的摘要均保持一致。
- 成果工程师用 LibreOffice 26.2.2.2 对同一生成器及输入的样本各渲染 1 页并完成目检。Microsoft Word/Excel 及 T09 的 ≥100 文件原生打开矩阵待验。
- `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 均通过。常规测试按配置跳过 200 次长测。

本机证据在 `.poc/project-weekly-verified/evidence.json`。本项验收范围为 G1-A 的流程、数据与文件回归。真实模型质量、控制面附件上传、授权、持久事件及成果版本进入对应阶段验收。

## 阶段二 · 四格式交付

- 本机浏览器实际提交 Run `4b7a7683-ec9a-4160-996c-5f6c7b44ddc0`。工作台显示完成状态、四条成果事件和四个下载链接。实际下载 PPTX 和 PDF，两份文件的 SHA-256 均与 `.poc/stage-two/four-format-live/4b7a7683-ec9a-4160-996c-5f6c7b44ddc0/evidence.json` 一致。
- 独立样本中的 3 张 PowerPoint 幻灯片与 1 页 PDF 已渲染和目检。两份文件均保留风险、会议决定及来源编号。目标 Office 与 PDF 阅读器矩阵待验收。
- `bash tests/workbench/run.sh verify` 验证四种文件的回读、HTTP 下载、摘要校验及会话边界。回放回归仍使用旧版两格式清单，覆盖历史详情和下载。新版清单记录 `artifactSchemaVersion: 2`。
