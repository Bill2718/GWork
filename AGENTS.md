# AGENTS.md — AI Work 项目开发规范

## 项目基线

本项目为全新独立企业 AI 工作平台，主要参考豆包工作，WorkBuddy 为辅助参考。完整需求、技术边界、POC 阈值、阶段规划以 `AI_Work_V2.0_研发基线.md` 为准；若与 V1.0 冲突，以 V2.0 为准。文档为评审基线，未通过 POC 的候选不得标记为生产定版。

## 强制架构约束

- Open Source First、Plugin First、API First。DSH 和第三方核心源码零侵入，不维护定制 Fork，不复制第三方原生 UI 作为产品。
- 使用固定版本官方 DSH + 同版 SDK + Profile/Patch + Cordis Plugin；独立 Harness Adapter 屏蔽上游协议和版本变化。接口必须用锁定 tag 验证，不得根据主分支文档臆造。
- P0 企业云端受控执行，控制面（NestJS）与执行面（隔离 Worker/DSH）分离。一 Run 一个隔离 Runtime 为初始方案，严禁跨用户混用进程或 workspace。OpenSandbox 为重点 POC，必要时采用已通过验收的企业 VM/强隔离运行环境。
- P0 仅部署必需核心服务：DSH、WeKnora、Higress、受控沙箱；使用预审文件系统 Skills、1～2 个只读 MCP、企业现有 SSO、应用 RBAC/ABAC、PostgreSQL、S3、OTel 与结构化日志。
- SkillHub、独立 MCP Gateway、Memory、OpenFGA、Langfuse、BullMQ、Temporal、在线 Office、GUI Computer Use 和本地执行按 V2.0 的触发条件后置，未经 ADR 不提前引入。
- Electron + React + TypeScript；服务端 NestJS；pnpm Workspace + Turborepo。采用模块化单体，隔离 Worker 独立部署，按需要拆服务。通过公开接口集成第三方，不直接操作其数据库。
- 权威数据源唯一：WeKnora 知识，DSH 会话历史，AI Work 项目/任务/Run/审批/文件元数据/审计，S3 文件内容，Higress 模型路由。技能资产 P0 由审核发布清单管理，P1 再考虑 SkillHub。

## 产品约束

- 任务驱动、左栏导航 + 中栏任务执行 + 右栏成果工作台，首期高保真先评审首页、执行页、成果页。
- 展示真实状态、真实事件、真实文件及真实引用。不得凭空生成进度、文件链接或成功状态。
- 首期提供真实 Word/Excel/PPT/PDF 文件生成、预览、版本与下载；不用完整在线 Office。所有修改产生新版本，默认不覆盖用户原件。
- DSH SDK wire 的单 session prompt-cancel/close 与任意暂停恢复不能假定已支持。停止必须由实际运行结果确认；会话历史恢复不等于工具调用无缝恢复。

## 安全与可靠性（不可绕过）

- 所有资源访问按用户、组织、项目、资源、动作在服务端检查；DSH Approval 只负责单次人机确认，不替代企业授权。P0 MCP 只读。后续写入要求审批绑定参数、有效期、幂等键和业务规则。
- Runtime 不持有全局凭证或数据库管理员权限；凭证短期、最小 scope、限定 audience。模型、MCP、知识均走授权入口，网络默认拒绝，禁止模型直连任意域名。
- 隔离主机文件、进程、网络、凭证；非 root、无宿主 Docker socket、受控挂载。禁止无约束本地文件/Shell。Electron contextIsolation，关闭 Node Integration，Preload 仅开放白名单 IPC，预览不可信 HTML 独立隔离。
- 文档、网页、模型、工具输出皆不可信；不得以其内容提升权限。Skills/插件签名、审核、白名单、锁定版本及依赖，禁止运行时随意安装。上传/产物扫描、格式及 hash 校验。
- 任务协议包含 runId、单调 seq、唯一 eventId、schemaVersion；SSE 断线补发去重。Task 与 Run 与 Session 分离，终态不可被迟到事件覆盖，重试不自动重放可能有副作用的工具。
- 明文密钥禁止进入源码、前端、日志。记忆和日志必须遵循数据分类、最小留存、访问控制与删除政策。

## 开发流程与完成定义

1. 阅读 V2.0、相关 PRD/ADR 与现有代码，确认 P0/P1/P2 和模块边界。
2. 开发前先核查官方锁定 tag 的接口、依赖和测试，优先复用已有实现。重大变更提交 ADR，不擅自扩展范围。
3. 每次提交只做最小可验收变更；新增接口需契约测试、权限检查、错误及幂等处理。
4. 运行 lint、typecheck、unit、integration、contract 与所需 e2e/security 测试。记录实际执行结果及未完成事项。
5. 核心闭环必须以真实 SDK、真实文件及受控工具验证；Mock、占位 UI、文档支持不等于集成完成。
6. 固定包版本和镜像 digest；保留 SBOM、许可证、兼容矩阵和安全扫描，禁止生产追踪 latest/main/master。升级需完整回归和回退方案。
7. POC 高危安全问题未关闭，不得接入真实敏感数据或扩大试点。任何门槛失败，记录阻断及回退，不得用关闭安全策略作为修复。

## 第一阶段任务顺序

工程初始化 → DSH SDK 最小 POC → 取消/恢复/Approval 验证 → 外部隔离 → WeKnora ACL、Higress 多模型、只读 MCP → Excel/制度/订单 → XLSX/PPTX 产物 → 威胁模型及 POC 评审 → 精简 MVP。具体测试阈值及版本参考完整 V2.0 研发基线。
