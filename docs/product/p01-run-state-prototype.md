# P01 执行页合成状态交互补充

本文件定义执行页下一轮原型要演示的状态语义和验收路径，不是后端状态机实现，也不授权把合成预览描述为真实任务。页面固定显示“设计预览 · 合成数据”。依据 P0 状态契约，Run 与 Task/Session 分离；本范围不加入任意暂停/恢复。

## 原型实现进度

已在 `workspace-preview.html` 加入本地场景选择、合成 Run 编号、审批决定、权限拒绝、失败、新 Run、断线提示，以及停止请求/未确认/运行环境退出确认交互。桌面浏览器已手动验证排队场景隐藏未发生的事件和结论，批准/拒绝/过期提示，失败保留已发生事件，拒绝不泄露资源，停止只有确认后才进入合成 CANCELLED，成果样例持续标为非当前 Run 文件且无下载。失败、等待、运行状态使用不同语义色且保留可读文字。以上是代码内 fixture，不会连接服务或工具。

2026-12-01 增加 `@gwork/task-events` 纯投影包，并接入本页独立的合成事件流演示：校验 schema、task/run 归属、连续 seq、近期 eventId 去重、允许的 Run 状态转移及终态保护；断线后按本地游标补发遗漏事件。只允许规定的 Run 生命周期和审批决议事件更改状态，工具事件中的 `payload.status` 不会改变 Run 投影；`run.started` 映射为 RUNNING，不依赖未定义的状态字段；明确审批决议后回到 RUNNING 继续处理结果。Chrome 本机 HTTP 预览已实测：seq 11/12 回放推进游标 2 条、重复事件过滤 1 条；终态后 seq 13 的 RUNNING 事件标记为 `terminal-protected`，游标继续前进而 Run 状态仍为 SUCCEEDED。包内 11 项单测通过，完整仓库 lint/typecheck/test/build 通过。该逻辑没有持久化或 SSE 服务，演示事件来自本地 fixture，不能证明真实补发、并发投影或后端验收通过。生产事件存储仍需强制 runId 范围内 eventId 与 seq 唯一。

完整键盘/读屏器、窄屏复核、截图归档和用户评审仍未完成。真实后端仍须按后续验收步骤验证持久游标、Last-Event-ID 补发、事件重放竞争和权威状态。

## 状态字段建议

原型 fixture 和未来执行页采用同一字段形状，方便后续接入；fixture 的来源须显式可见。

```ts
type RunStatus =
  | "CREATED" | "QUEUED" | "STARTING" | "RUNNING"
  | "AWAITING_APPROVAL" | "CANCELLING"
  | "SUCCEEDED" | "FAILED" | "CANCELLED" | "INTERRUPTED";

type ConnectionStatus = "CONNECTED" | "RECONNECTING" | "OFFLINE";

interface RunView {
  taskId: string;
  runId: string;
  status: RunStatus;            // 后端权威快照；原型由标注过的 fixture 提供
  connection: ConnectionStatus; // 客户端传输状态，不覆盖 Run.status
  lastSeq: number;              // 已应用的最大服务端 seq
  lastEventAt?: string;
  approval?: {
    approvalId: string;
    requestedFor: string;
    parameterSummary: string;  // 授权显示的摘要，不用前端拼造参数
    expiresAt: string;
  };
  stopRequest: "NONE" | "PENDING" | "ACCEPTED" | "UNCONFIRMED";
  terminalAt?: string;
  safeErrorCode?: string;
}
```

服务端事件继续使用基线字段 `runId`、单调 `seq`、唯一 `eventId`、`schemaVersion`、`type`、`at`；只接受当前 Run 的事件。界面展示从已授权 API 快照和事件派生，不从按钮点击、模型文本或工具输出推断成功。重复 `eventId` 和 `seq <= lastSeq` 的迟到事件不得改变界面。

`APPROVAL`、`RECONNECTING`、`DENIED`、`STOPPING` 是展示语义，不应扩展成新的服务端 Run 状态：审批对应 `AWAITING_APPROVAL`；重连属于连接状态覆盖层；无权限对应授权拒绝结果；停止中对应已发出的停止请求或服务端 `CANCELLING`。Run 终态沿用 `SUCCEEDED`、`FAILED`、`CANCELLED`、`INTERRUPTED`。

## 展示语义

| 场景 | 原型演示与文案 | 约束 |
| --- | --- | --- |
| QUEUED | “排队中”；显示已提交、正在等待分配。 | 不显示虚构百分比、预计等待时间或尚未发生的执行事件。 |
| RUNNING | “执行中”；按 fixture 事件时间顺序展示步骤。 | 合成时间线一直带演示标识；产品不将客户端动画当作服务端进度。 |
| APPROVAL | “需要审批”；列出合成审批请求、获准展示的参数摘要、有效期，并提供批准/拒绝的合成操作。 | 审批只针对单次工具调用；批准不代表项目/数据授权。实际审批动作必须由服务端验证用户、Run、call、参数摘要和有效期。 |
| RECONNECTING | 保留已收到的事件，显示“连接中断，正在重连”；重连后提示已恢复及补发事件。 | 连接中断不代表 Run 停止；保留最后确认状态，不显示本地猜测的成功/失败。 |
| DENIED | 显示“当前操作无权限”及可回到有权限资源的路径。 | 不显示被拒资源名称、内容、数量、引用或密钥；此展示表示授权拒绝，不自动推导整条 Run 终态。 |
| FAILED | 显示“执行失败”和经服务端允许的错误类别；保留已提交事件。 | 新尝试是新的 `runId`；不得将历史恢复说成工具调用续跑，也不得自动重放可能有副作用的操作。 |
| STOPPING | 停止按钮后显示“正在停止”，按钮禁用并避免重复请求；可显示请求仍在确认中的提示。 | 本地按钮点击不能直接设成已停止；请求超时或回收未确认时继续显示未确认/异常，不伪造终态。 |
| CANCELLED | 仅当运行环境确认退出后显示“已停止”。 | 必须由权威终态事件/快照确认；确认前不得展示取消成功。终态不可被迟到事件覆盖。 |

## 焦点与读屏反馈

- 页面切换后焦点落到对应页面标题；打开/收起审批详情或成果面板时保持可预期的触发器与返回焦点。
- Run 状态用有名称的状态区域提供 `role="status"` / polite live feedback；只播报状态变化，不逐条朗读高频 token 或每个事件。连接中断和恢复各播报一次。
- 新审批请求用简短、可访问的通知提示用户；焦点不被强制抢走。审批操作区按 Tab 顺序可达，按钮名称包含动作，参数摘要可读且不依赖颜色。
- 授权拒绝和停止失败等需要注意的错误以可读文本呈现；不要仅用红/绿颜色、图标或动画表达。遵守减少动态效果设置。

## 验收步骤

### 合成原型路径

1. 进入标注为合成数据的执行页，逐一切换 QUEUED → RUNNING；确认状态文字变化，无虚假百分比，事件按序出现。
2. 切换到 APPROVAL，键盘读取请求与有效期并触发拒绝；确认演示状态显示拒绝且不宣称权限已扩大。再复位 fixture，测试审批过期样例。
3. 从 RUNNING 切换 DENIED；检查错误文字不带资源名称、内容、数量或引用。回到 RUNNING 后切换 FAILED，检查历史保留；新尝试展示新的合成 Run 标识。
4. 从 RUNNING 触发停止：先见 STOPPING；在 fixture 明确送达“运行环境已退出”确认后才显示 CANCELLED。另测未确认样例，确认仍为停止中/未确认。
5. 在 RUNNING 中切换 RECONNECTING，再恢复；确认既有事件未丢，补发事件去重，Run 状态依据 fixture 快照恢复。键盘操作全程可见焦点，辅助技术只收到必要状态播报。

### 真实后端路径（后续，不计作当前原型通过）

1. 保存 `runId` 与当前游标，制造排队并发，确认 QUEUED/RUNNING 由服务端事件推进，记录单调 `seq`。
2. 触发真实单次审批与授权拒绝；确认权限校验在服务端，审批参数/有效期被绑定，禁止跨用户或跨 Run 决议。
3. 中断 SSE，以 Last-Event-ID 重连并注入重复事件；核对补发、去重和最终状态。断线期间 Run 是否继续以服务端事实为准。
4. 对运行中的任务发停止请求；确认工作进程退出和隔离运行环境回收后才收到 CANCELLED。若请求或回收失败，确认无误报“已停止”。
5. 在每个终态后注入较小 `seq` 的迟到非终态事件及重复终态；Run 投影必须维持终态并记录去重/拒绝处理结果。

合成路径只验交互语义；真实后端路径未执行前，不能宣称 B01/B02、T03/T04、T07 或 P01 后端验收通过。
