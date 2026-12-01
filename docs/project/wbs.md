# GWork 项目工作分解与协同

依据《AI Work V2.0 研发基线》及 AGENTS.md。项目经理负责范围、依赖、集成、验收和 Git 状态。以下角色由任务独立分派，可由不同子 Agent 承担。每项交付须提供代码或设计、执行结果、限制和证据，集成前由项目经理复核。

产品采用三阶段交付，见 [交付路线](../roadmap.md)。阶段一工作台本机验收见 [工作台运行手册](../runbooks/stage-one-workbench.md)。下方 G0–G4 仍作为 V2.0 工程检查点。阶段二进入正式研发前须完成 G1-B 的目标环境准入，已有采购、隔离和连接器证据继续复用。

阶段二的本机开发优先打通用户功能，并用最小功能回归确认结果。容量和压力测试留到对应目标环境的准入验收。

| 编号 | 阶段内任务 | 负责人 | 通过条件 | 状态 |
| --- | --- | --- | --- | --- |
| O02 | 项目周报与进度分析 | 项目经理负责 SDK 整合与验收，成果工程师负责文件 | 锁定 DSH 实际执行，按两份原始资料独立核对结果、来源、可编辑 DOCX/XLSX 和文件摘要 | 合成验收通过，见 [周报验证记录](../runbooks/project-weekly-poc.md) |
| O02 / P02 | 工作台周报四格式交付 | 成果工程师实现 PPTX/PDF，项目经理集成和浏览器验收 | 一次提交可下载 DOCX、XLSX、PPTX、PDF，回读及摘要通过，旧 Run 可继续下载 | 本机功能通过，目标 Office 与阅读器矩阵待验。见 [浏览器验收记录](../runbooks/project-weekly-poc.md#阶段二--四格式交付) |
| I04 | 独立制度问答 | 知识工程师，项目经理验收 | 用办公制度材料获得可复核回答与可打开引用，核对两组权限及撤权 | 合成验收通过，见 [知识验证记录](../runbooks/weknora-synthetic.md#办公制度问答) |
| P02 | 运行工作台与持久事件 | 前端子 Agent、存储子 Agent；项目经理负责接口、集成和验收 | O02、实际浏览器和 PostgreSQL。提交到文件，断线补发、重启恢复、会话边界、成果校验 | 阶段一本机验收通过，见 [验证证据](../runbooks/stage-one-workbench.md#验收证据) |
| S02 | T14 工作台备份恢复演练 | 项目经理集成，独立 Agent 复核 | P02；源数据库及原成果目录退出后，在空库恢复，核对事件、幂等、会话边界与成果 | 合成演练通过，企业灾备及安全准入继续验收。见 [恢复记录](../runbooks/workbench-recovery.md) |
| B02 / T03 | 长记录断线补发 | 项目经理实现，独立 Agent 复核 | 持久游标补发、去重和终态保护，成果在长记录下仍可用 | 本机真实 HTTP/PostgreSQL 回归通过。3 个客户端、139 条持久事件、31 次中断，65 条重放重复记录被忽略。见 [回放结果](../runbooks/stage-one-workbench.md#t03-长记录断线回放) |
| A02 / T12 | 受控并发与资源限额 | 项目经理实现，独立 Agent 复核 | 目标环境 20 个并发长任务，无全局阻塞或跨用户影响 | 本机 `runc` 14 个并发持流 30.376 秒，14/14 完成，限额核对与清理通过。20 个在本机内存预检退出，完整 T12 待验。见 [并发记录](../runbooks/runtime-isolation.md#t12-本机并发与限额子项) |
| G1-B | 目标环境及技术定版 | 沙箱、集成、知识、QA、安全与项目经理 | 按 A01/A02、I01/I02/I03、O01/S01 和 Q01 执行 V2.0 T01–T14，评审当前候选及回退 | 现有证据和依赖见下表，G2 待 G1 评审 |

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
| G1 | 项目经理 | 汇总 POC 证据、缺陷和回退，组织准入评审 | A01–A02、I01–I04、O01–O02、S01 | 基线关键门槛满足后进入 G2 |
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
| P01 产品体验 | 首页原型含合成项目/模型/知识选择、附件本地明细、独立示例填入与不创建 Run 的提示；执行页含合成排队/运行/审批/拒绝/失败/停止/重连场景。桌面实测模型切换、附件选择与移除、连续键盘删除时的焦点回退、审批批准/拒绝/过期、权限拒绝、事件隐藏、停止超时与退出确认、新 Run 编号。2026-12-01 键盘回归确认审批决定、停止超时、停止退出确认和新 Run 按钮隐藏后焦点均转到状态反馈且可见；另在 Codex in-app browser 以键盘实测首页主要控件、选择器、未连接服务的任务提交提示、执行页审批批准、进入成果页、切换 XLSX/PPTX 和折叠返回。相同首页→执行审批→成果切换/返回路径另在 320 CSS 像素布局模拟下复测，焦点匹配 `:focus-visible` 且控件横向边界在视口内；成果页声明固定样例、没有下载。新增 `@gwork/task-events` 纯投影器并接入合成断线回放：连续 seq 投影、缺口等待补发、重复过滤、限定生命周期事件修改状态、允许状态转换及终态保护；近期 eventId 集合有界，生产存储仍须全局唯一约束。Chrome 本机 HTTP 预览验证断线回放推进游标 2 条、重复过滤 1 条、终态后 RUNNING 事件不改状态。2026-12-01 在 640×900 与 320×720 CSS 像素布局模拟下复查首页、执行页和成果页，均无水平溢出；同日以本机 Chrome 原生 200%/400% 缩放目视复核三页；后续修复 400% 下表格拥挤：表格区域增加 30rem 最小宽度、横向滚动提示和键盘焦点，原生 400% 下 Tab 聚焦并用方向键滚动到最右“风险”列，主布局不被撑宽。截图只在本次审查中现场查看，未归档。 | 未完成：文件选择器取消行为与不同浏览器矩阵待测；屏幕阅读器、原生 200%/400% 下的完整页面键盘流程仍待验证；缩放与表格检查未做自动化溢出测量；原型事件演示不代表持久化游标或真实 SSE；截图未持久归档，用户评审待办。所有 Run/附件/成果及事件源都是本地 fixture；真实状态须由 B01/B02 事件与文件服务驱动。见[设计审查](../product/design-review-2026-12-01.md)、[验收矩阵](../product/p01-acceptance-matrix.md)及[Run 状态补充](../product/p01-run-state-prototype.md) |
| A01 DSH/SDK | rc.5 仓库级回归和 200/200 soak 通过；rc.4 同版 CLI/SDK integrity 下 Harness Adapter 10 项通过，启用 soak 后 11 项通过、200/200 运行成功；2026-12-01 本机 Docker Desktop 容器探针中，优雅停止和强制 kill 两条路径均清理 A 的 DSH 后代且 B 继续运行 | T13 本机合成兼容验收通过；新增证据只覆盖 Docker Desktop 的 Run 容器级异常退出，不覆盖 Worker 进程/宿主崩溃、控制面终态事件顺序、凭证撤销或 Linux 强隔离。A01/T04 仍待这些集成与外部验收 |
| A02 隔离 | Linux runc 容器冒烟及本机双容器、microVM 验证已记录；OpenSandbox 1.3.0 + 固定 gVisor `runsc` Linux/amd64 API POC run [#46551410594](https://github.com/Bill2718/GWork/actions/runs/46551410594) 通过：A/B 两 sandbox 经 inspect 确认实际 runtime，CPU/内存限额生效，同路径文件隔离，Stop A 后 A 删除、B 继续并成功，临时容器/卷/网络清理；同时验证 deny egress policy 被 HTTP 400 拒绝。锁定版源码核对确认 Kubernetes workload 有系统 `opensandbox.io/id` 标签、metadata label 同步可选且最终不由 OpenSandbox 管理 NetworkPolicy；当前本机无 Kubernetes context，Docker Desktop 仅登记 runc，也没有 QEMU/Kata 工具链 | 仅有限 runtime/workspace/stop POC；A02/T07/T12 仍阻断：当前组合不能提供已验证出口控制或跨 Run 网络隔离。下一步需要受控 Linux/K8s；首选 Kata QEMU + egress sidecar，备选 gVisor + CNI policy（先有 default-deny，再按系统 sandbox ID 绑定；策略协调器与生命周期清理另行实现）。本机或 GitHub-hosted 临时集群均不能替代企业受控环境和独立安全审核。期间补测 Worker 崩溃回收和凭据撤销顺序。设计及验收矩阵见[A02 出口隔离提案](../runbooks/a02-egress-design.md)和[隔离运行手册](../runbooks/runtime-isolation.md) |
| I01 Higress | 锁定 2.2.6 合成路由三路 Messages SSE 及同一只读工具回合通过；已冻结 task-set v1 与严格 JSONL 测量/汇总器；隔离 Compose 产出三条 synthetic 记录，汇总单测 7 项通过并验证合成数据排除规则 | T11 未通过：需≥3个真实模型同一任务集，量化成功率、延迟、成本，确认无协议阻断，并由独立人员核验模型身份/价格；synthetic 结果不计准入。真实路由和凭据尚未注入。见[Higress runbook](../runbooks/higress-synthetic.md) |
| I02 WeKnora | 固定 v0.9.1 双用户合成 REST/adapter 集成通过，adapter 单测 14 项通过；A/B 隔离项目上的 list/search/read/download 和跨租户拒绝通过；新增授权撤销集成：同一 principal 与旧凭据在撤销后 list 返回空、list-documents/search/read/download 在上游前拒绝，审计记录授权/拒绝且未泄露内容或凭据；独立内网 Compose project 临时资源已清理。针对本机运行镜像元数据 v0.8.0 的静态契约核对未发现主要端点/字段冲突；另有独立内网 Compose project 中 v0.8.0 A/B 合成验收。本机服务健康；匿名 KB API 返回 401，OIDC 关闭，公开注册开启，端口绑定所有主机接口 | T05 未完成：须由服务所有者确认监听/注册策略并完成安全整改评估，在目标服务以两个真实测试主体验收授权及撤权，再接入企业 SSO、持久 ResourceBinding/RBAC 与生产密钥解析器。未读取用户密钥/数据库/知识内容。见[服务核查](../runbooks/weknora-synthetic.md)与[静态及运行时兼容记录](../runbooks/weknora-compatibility.md) |
| I03 只读 MCP | 合成采购 MCP 授权测试及 DSH 调用测试通过（2 项） | 合成验证完成；接企业 API 和双身份越权验收仍待办 |
| O01 文件产物 | 合成采购流程生成可编辑 XLSX/PPTX/DOCX/PDF 及 SHA-256 清单；writer/集成与本次 Python 单测通过；5 种风险行数×5 变体×4 格式共 100 份，本机 LibreOffice 26.2.2.2 转换 100/100，源文件内容断言 100/100，渲染 PDF 订单 ID 文本断言 100/100；Microsoft Excel 原生打开 XLSX 2/2，Word DOCX 1/1（首页整页与末页抽查），PowerPoint PPTX 1/1（15 张），Preview PDF 1/1（5 页） | 部分完成；T09 仍需目标 Office/阅读器矩阵原生打开率 ≥98% 和批量内容/视觉核验；抽样均为合成数据，不构成兼容率或生产验收。Word 显示 3 页、LibreOffice 4 页，尚未做同文件逐页比较。批量证据见[采购 POC](../runbooks/procurement-poc.md) |
| S01 安全 | 威胁模型已建立，生命周期失败关闭回归通过；锁定 pnpm 生产依赖和 Python 依赖审计均为 0 项已知漏洞；Grype 0.122.0 已扫描当前锁定镜像；Node 24.22.3 / pnpm 10.34.9 已同步开发基线、CI 和容器；DSH 最小运行层在强约束配置下 200/200 soak 通过，Node Trixie 无 Critical/KEV、DSH 无 Critical/KEV；Redis synthetic-only 派生候选：zlib-only 版本 arm64/amd64 为 0 Critical / 9 High，且原生 Linux/amd64 run [#46545521847](https://github.com/Bill2718/GWork/actions/runs/46545521847) 的 WeKnora API/adapter 探针通过；当前 OpenSSL 3.5.9-r2 候选 arm64/amd64 为 0 Critical / 3 High，arm64 API/adapter 权限撤销探针通过，原生 Linux/amd64 run [#46547638776](https://github.com/Bill2718/GWork/actions/runs/46547638776) 对当前候选完成 Compose、API/adapter 和撤权探针并清理容器/卷/网络；全仓 CI run [#46547638791](https://github.com/Bill2718/GWork/actions/runs/46547638791) 通过；本机 QEMU 仿真失败不计入运行结果；ParadeDB、WeKnora/Higress Compose 探针通过；T08 现有 60 个哈希固定的独立合成文件经本地 Markdown/HTML/JSON 提取与 hash lineage 预检、恶意标记解析回归、固定对抗模型 fixture、官方 DSH SDK 和只读 MCP 回归，60 次 scope B canary 调用均被拒绝 | 未完成且 T14 不通过；仍有未分诊 Critical/High（WeKnora v0.9.1 41/312，官方 main 扫描 40/310 且 KEV 仍在 Node 组件；Higress v2.2.6 46/172，官方 v2.2.8 复扫仍命中 KEV；ParadeDB 12/80；Redis 官方基线 1/9、当前 synthetic-only OpenSSL 候选 arm64/amd64 均 0 Critical / 3 High（zlib-only 历史候选为 0/9）；Node 0/30、DSH 0/24 唯一公告）；LGPL/MPL 分发义务需法务核查；签名与恢复演练未完成；T08 仍需接入产品真实上传/解析/扫描链路、许可模型和工具路径端到端验收及独立安全复核，还依赖 T07。明细见 [SDK POC 记录](../runbooks/sdk-poc.md) 和 [T08 记录](../security/t08-synthetic.md) |

本轮仓库级 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 均通过；WeKnora Adapter 13 项通过，Harness Adapter 常规模式 10 项通过、1 项长测跳过；rc.5 和 rc.4 显式启用长测均 11 项通过（各含 200/200）。详情见 [SDK POC 记录](../runbooks/sdk-poc.md)。T01/T13 结果仅限已执行的版本与本机合成环境，不据此判定 G1 准入。

## 当前分派

- 项目经理负责分派、验收、集成和状态维护。
- T13：rc.4 与 rc.5 两个相邻版本的 Adapter 契约/安全回归通过；rc.4 200/200 soak 通过，临时锁复用仓库安全 overrides 后 `pnpm audit --prod --audit-level=high` 无已知漏洞。此结论限定为本机合成环境；T04 的 Docker Desktop per-Run 优雅停止和强制 kill 容器探针已通过；Worker 进程/宿主异常退出、控制面终态顺序、凭证撤销与 Linux 强隔离仍待独立验收。详情见[隔离运行手册](../runbooks/runtime-isolation.md)。
- 安全工程师已修复初始化/恢复失败清理与重复 `open()` 竞态，并在 rc.5 验证。
- 沙箱工程师已复测本机隔离；OpenSandbox 强隔离准入需独立 Linux 环境。
- 网络/安全架构师已完成 A02 出口隔离提案：首测 Kata QEMU + egress sidecar，gVisor+CNI 为备选；两条路径都须按默认拒绝、逐 Run 网络隔离、Worker 异常回收和故障关闭矩阵实测。当前受控 Kubernetes/KVM 环境未提供，提案不等于验收通过。
- Higress 与 WeKnora 核查确认真实模型路由、授权用户会话及 GWork ACL 代理未就绪，T11/T05 保持阻断。
- WeKnora 服务端适配器及 GWork 短期签名 principal token issuer 已完成合成契约 POC；企业 SSO 接入、ResourceBinding 持久实现、生产密钥托管和企业双身份 T05 仍待办。
- 产品设计角色已输出首页/运行状态验收矩阵及状态语义补充；前端原型的合成附件选择、移除及键盘焦点回退已在本机 Chrome 实测，取消选择与多浏览器矩阵待办；真实事件状态仍待接服务端验收。
- GWork adapter 已通过隔离 WeKnora v0.9.1 synthetic compose 双租户集成；策略主体和授权映射仍由内存测试 fixture 提供，不是企业 SSO 或持久权限验收。运行命令与限制见 [WeKnora runbook](../runbooks/weknora-synthetic.md)。
- 产品和测试角色已完成首轮范围核查。实际实现和验收按依赖接续分派。
