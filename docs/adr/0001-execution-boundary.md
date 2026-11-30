# ADR 0001 · DSH 集成与执行边界

状态为 G1 POC 决策，强隔离与 Run 销毁生命周期仍待验收。候选版本见 [版本清单](../../versions.lock)。

GWork 通过 Harness Adapter 调用官方同版 CLI 和 SDK，使用 Profile、Patch 与 Cordis 插件扩展。Adapter 隔离上游事件、会话和审批协议，供独立 Worker 使用。控制面负责资源授权、Task/Run、审计和成果元数据。每 Run 独占一个执行环境。

Worker 以独立子进程承载 DSH。锁定 SDK 的 `close()` 只负责其直接启动的 CLI 子进程；它不代表其派生进程树已销毁。每 Run 独占的外部执行环境是停止边界：Worker 先尝试 SDK graceful close，外部 supervisor 随后停止/销毁该 Run 容器、VM 或 cgroup，并确认环境与后代退出；短期凭证撤销和 Run 终态记录必须在该确认之后。Worker 崩溃时由控制器/租约回收器清理孤儿环境。Worker 不得启动可逃逸该隔离边界的后代。

历史恢复读取已持久化的消息，后续执行使用新的 Run。审批绑定应用身份与工具调用，业务权限由控制面和业务入口分别校验。

上游版本不兼容时冻结升级，复测上一验证组合。隔离不满足时，用通过同一组验收的企业 VM 或其他强隔离环境重新验证。

## T04 证据与待验收

固定 DSH SDK 只对直接 CLI 进程执行 EOF→SIGTERM→SIGKILL 并等待该进程退出，不单独保证 process tree。Docker `--init` 是信号转发和僵尸回收机制，也不能替代 Run 环境销毁。参见 [Docker stop](https://docs.docker.com/reference/cli/docker/container/stop/)、[Docker run --init](https://docs.docker.com/reference/cli/docker/container/run/) 和固定 OpenSandbox 候选的 [execd init 设计](https://github.com/opensandbox-group/OpenSandbox/blob/8408f65fbee36f6ffc04f04569ecb8cb3164983/oseps/0018-execd-as-sandbox-init.md)。

T04 本机子验收已通过：真实 DSH Cordis fixture 启动 TERM-resistant 子进程，Docker Desktop per-Run 容器停止后延迟 sentinel 未写入，B 仍完成。完整 T04 仍需在独立 Linux 强隔离运行时确认整个实例及后代销毁；还需覆盖 Worker 异常退出、重复 Stop、超时、凭证撤销及终态顺序。本机容器实验不构成 OpenSandbox/gVisor/Kata 或生产准入证据。
