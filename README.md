# GWork

GWork 是 AI Work V2.0 企业工作平台的研发仓库。开发依据为项目文档目录中的《AI Work V2.0 研发基线》和本仓库的 [开发规范](AGENTS.md)。

## 本地验证

使用 Node.js 24.22.3 和 pnpm 10.34.9。

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
```

研发顺序及准入条件见 [分阶段路线](docs/roadmap.md)。候选版本见 [版本清单](versions.lock)。

## SDK 生命周期 POC

`pnpm test` 启动固定版本的官方 DSH CLI 与 TypeScript SDK。测试模型是仅监听回环地址的确定性 HTTP fixture，所有消息及审批均为合成输入。

```sh
pnpm --filter @gwork/harness-adapter build
GWORK_SDK_SOAK=1 pnpm --filter @gwork/harness-adapter test
```

功能证据及待验收范围见 [SDK 验证记录](docs/runbooks/sdk-poc.md)。三页功能与交互见 [工作台设计](docs/product/workspace.md)。

## 通用办公验证

运行阶段一本机工作台（需要已启动 Docker、Node.js 24.22.3、pnpm 和 uv）：

```sh
pnpm install --frozen-lockfile
bash tests/workbench/run.sh serve
```

在浏览器打开 `http://127.0.0.1:5188`，发起周报，查看执行记录和成果。操作与验证命令见 [阶段一工作台](docs/runbooks/stage-one-workbench.md)。

项目周报流程通过官方 DSH 与回环模型 fixture，读取合成项目资料，核对执行结果，生成可编辑 DOCX 和 XLSX。办公制度问答使用独立的合成 WeKnora 双空间验证权限、引用与原文。

- [项目周报与进度分析](docs/runbooks/project-weekly-poc.md)
- [办公制度问答](docs/runbooks/weknora-synthetic.md#办公制度问答)

## 本机合成采购验收

使用官方 DSH、回环地址模型 fixture 和真实的只读 MCP 协议验证授权订单，再生成可编辑的 XLSX、PPTX、DOCX、PDF，并写入 SHA-256 清单。参见 [合成采购 POC](docs/runbooks/procurement-poc.md)。

- [Higress 三路合成模型与 DSH 流式验证](docs/runbooks/higress-synthetic.md)
- [WeKnora 双空间知识检索与权限验证](docs/runbooks/weknora-synthetic.md)
