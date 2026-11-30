# GWork 项目工作分解与协同

依据《AI Work V2.0 研发基线》及 AGENTS.md。项目经理负责范围、依赖、集成、验收和 Git 状态。以下角色由任务独立分派，可由不同子 Agent 承担。每项交付须提供代码或设计、执行结果、限制和证据，集成前由项目经理复核。

| 编号 | 负责角色 | 工作包与交付 | 前置依赖 | 验收 |
| --- | --- | --- | --- | --- |
| P01 | 产品设计 | 评审首页、执行、成果三页及排队、重连、无权限、审批、终止状态 | 场景与用户确认 | 完成可交互稿评审及状态清单 |
| A01 | Runtime 工程师 | 固定版本 DSH、SDK 生命周期，审批期限及相邻版本兼容 | 锁定 tag 和测试环境 | T01、T02、T04、T13 逐项记录 |
| A02 | 沙箱工程师 | OpenSandbox 或企业 VM 的每 Run 隔离、出口控制、销毁回收 | 独立 Linux 强隔离环境 | T07、T12 与独立安全审核 |
| I01 | 集成工程师 | Higress 三个实际模型的统一工具任务 | 已授权模型与网关 | T11 记录成功率、延迟和成本 |
| I02 | 知识工程师 | WeKnora 用户权限传递、引用与应用级 ACL | 现有 WeKnora 登录、身份方案 | T05 双用户 list/search/read/download，无越权 |
| I03 | 连接器工程师 | 采购只读 MCP，参数、范围与撤权 | 企业 API 或合成接口 | T06 双用户交叉验证 |
| O01 | 成果工程师 | XLSX、PPTX、DOCX、PDF 真实产物、校验、版本及预览 | 文件存储及运行环境 | T09 原生打开率和原件保护 |
| S01 | 安全测试 | 威胁模型、50 条恶意输入、隔离和供应链评审 | A02、I02、I03 | T07、T08、T14，独立审核 |
| G1 | 项目经理 | 汇总 POC 证据、缺陷和回退，组织准入评审 | A01–A02、I01–I03、O01、S01 | 基线关键门槛满足后进入 G2 |
| B01 | 后端工程师 | NestJS 控制面，身份、项目、任务、Run、授权及审计 | G1、企业 SSO | API 契约、授权、幂等和集成测试 |
| B02 | Runtime 工程师 | 独立 Worker、Adapter、任务事件与 SSE 恢复 | G1、B01 契约 | 单调序号、终态保护、断线补发与去重 |
| F01 | 桌面前端工程师 | Electron + React 工作台与安全 IPC | P01、B01、B02 | 真实任务事件、审批、成果与权限错误 |
| Q01 | 测试负责人 | T01–T14、50 个标准任务、恢复演练 | 对应实现 | 按基线阈值记录结果与缺陷 |
| R01 | 运维与项目经理 | 受控试点 10→30→50 人，监测与反馈 | G3 安全及验收通过 | 灰度记录与运营指标 |

当前已有 G0 工程及 G1 合成验证证据。真实模型、强隔离、应用级 ACL、完整事件恢复、批量文件和安全验收待完成。三页原型为设计评审材料，正式桌面应用、NestJS 控制面和独立 Worker 待开发。

## 当前状态与下一验收门

截至 2026-12-01，G1 仍在进行中，合成服务通过不代表真实服务集成或强隔离验收通过。

| 工作包 | 当前证据 | 状态 / 下一步 |
| --- | --- | --- |
| A01 DSH/SDK | rc.5 仓库级回归和 200/200 soak 通过；rc.4 同版 CLI/SDK integrity 下 Harness Adapter 10 项通过，启用 soak 后 11 项通过、200/200 运行成功 | T13 本机合成兼容验收通过；容器探针证明停止 A 清理 DSH CLI 的 TERM-resistant 后代且 B 继续；A01 仍待外部 Linux 强隔离、Worker 异常回收与完整 T04 |
| A02 隔离 | Linux runc 容器冒烟及本机双容器、microVM 验证已记录；本机没有 gVisor/Kata | 阻断；需独立 Linux gVisor/Kata 或已验收企业 VM，完成 T07/T12 与销毁证据 |
| I01 Higress | 三路合成 Messages SSE 验证；当前无运行中的本机 Higress 或真实模型路由 | 阻断 T11；配置获准的三模型路由后执行同一工具任务集并量化成功率、延迟、成本 |
| I02 WeKnora | v0.9.1 双用户原生测试 10 次跨范围请求拒绝；`@gwork/weknora-adapter` 有 9 个 fake HTTP 回归，固定 WeKnora v0.9.1 REST 双用户探针覆盖 list/search/read/download、租户级 retrieve key、GWork HS256 signed principal issuer（15 分钟上限）及越权拒绝；adapter 13 项回归通过 | 进行中；接入 NestJS SSO、持久 ResourceBinding/RBAC 与生产密钥解析器，再以两个 GWork 身份完成完整 T05 |
| I03 只读 MCP | 合成采购 MCP 授权测试及 DSH 调用测试通过（2 项） | 合成验证完成；接企业 API 和双身份越权验收仍待办 |
| O01 文件产物 | 合成采购流程生成可编辑 XLSX/PPTX/DOCX/PDF 及 SHA-256 清单；10 项 writer/集成测试通过；本机 LibreOffice 26.2.2.2 对四种格式 100/100 转换并由 pypdf 回读通过 | 部分完成；T09 仍需多样化产物和目标 Office/阅读器原生打开率、内容抽检及版本保护验收；当前 100 份均来自同一组重复合成订单，不代表生产文件质量 |
| S01 安全 | 威胁模型已建立，生命周期新增失败关闭回归通过 | 未完成；依赖 T07/T08/T14 及独立安全复核 |

本轮仓库级 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 均通过；WeKnora Adapter 13 项通过，Harness Adapter 常规模式 10 项通过、1 项长测跳过；rc.5 和 rc.4 显式启用长测均 11 项通过（各含 200/200）。详情见 [SDK POC 记录](../runbooks/sdk-poc.md)。T01/T13 结果仅限已执行的版本与本机合成环境，不据此判定 G1 准入。

## 当前分派

- 项目经理负责分派、验收、集成和状态维护。
- T13：rc.4 与 rc.5 两个相邻版本的 Adapter 契约/安全回归通过；rc.4 200/200 soak 通过，临时锁复用仓库安全 overrides 后 `pnpm audit --prod --audit-level=high` 无已知漏洞。此结论限定为本机合成环境；A01 其余项及 T04 的 Docker Desktop per-Run 容器探针已通过，但 Linux 强隔离、Worker 异常退出与控制面终态顺序仍待独立验收。
- 安全工程师已修复初始化/恢复失败清理与重复 `open()` 竞态，并在 rc.5 验证。
- 沙箱工程师已复测本机隔离；OpenSandbox 强隔离准入需独立 Linux 环境。
- Higress 与 WeKnora 核查确认真实模型路由、授权用户会话及 GWork ACL 代理未就绪，T11/T05 保持阻断。
- WeKnora 服务端适配器及 GWork 短期签名 principal token issuer 已完成合成契约 POC；企业 SSO 接入、ResourceBinding 持久实现、生产密钥托管和企业双身份 T05 仍待办。
- GWork adapter 已通过隔离 WeKnora v0.9.1 synthetic compose 双租户集成；策略主体和授权映射仍由内存测试 fixture 提供，不是企业 SSO 或持久权限验收。运行命令与限制见 [WeKnora runbook](../runbooks/weknora-synthetic.md)。
- 产品和测试角色已完成首轮范围核查。实际实现和验收按依赖接续分派。
