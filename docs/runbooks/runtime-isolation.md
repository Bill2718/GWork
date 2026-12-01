# G1 · 运行环境隔离验证

## Linux 容器冒烟

在仓库根目录运行以下命令。测试镜像只含固定版本 DSH、SDK 和合成验证用例。构建阶段需访问 npm，任务阶段使用容器内部回环地址。

```sh
docker build -f infrastructure/images/dsh-smoke.Dockerfile -t gwork-dsh-smoke:0.2.2-rc.5 .
docker run --rm --pull=never --network none --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=64m \
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true \
  --pids-limit 128 --memory 512m --cpus 2 \
  gwork-dsh-smoke:0.2.2-rc.5
```

在 Linux arm64 的 Docker Desktop 环境执行。容器自检核对非 root 身份、纯回环网络、只读根目录、宿主 socket 未挂载、no-new-privileges 和三项 cgroup 配额。三项官方 SDK 用例通过，其中包含活动请求关闭、不同进程独立运行，以及重启读取会话历史。Node 基镜像 digest 固定于 Dockerfile。原生模块默认尝试从临时缓存映射动态库，遇到 noexec 会失败。GWork 验证程序让锁定版本的原生加载器从只读依赖目录加载模块，保留工作区的 noexec。

容器冒烟用于验证 Linux 分发与最小权限配置。G1 强隔离准入仍需独立环境验证。上述两个运行时在同一容器中测试 SDK 生命周期，企业部署按 Run 单独创建外部环境。

## OpenSandbox 试验候选

固定候选为 `release-1.3.0`，commit `8408f65fbee36f6ffc04f04569ecb8cb3164983f`。G0 的 Docker Desktop daemon 仅登记 runc。OpenSandbox 服务器应在独立 Linux 验证环境使用 gVisor runsc，或在 Kubernetes 以已安装的 Kata RuntimeClass 验证。启动和验收时检查实例实际使用的 OCI runtime 或 RuntimeClass，创建失败直接报告失败。

- [固定版本的安全运行时指引](https://github.com/opensandbox-group/OpenSandbox/blob/8408f65fbee36f6ffc04f04569ecb8cb3164983f/docs/guides/secure-container.md)
- [OpenSandbox 1.3.0 发布记录](https://github.com/opensandbox-group/OpenSandbox/releases/tag/release-1.3.0)

### 受控 Linux runsc API POC

新增受信分支限定的 workflow [OpenSandbox gVisor Linux POC](../../.github/workflows/opensandbox-gvisor-poc.yml)，可由 `codex/g1-approval-deadline` 分支相关文件变更触发或手动触发，不传入仓库密钥。它锁定 OpenSandbox commit `8408f65fbee36f6ffc04f04569ecb8cb3164983f`、gVisor `release-20261123.2` x86_64 官方归档及 SHA-256、OpenSandbox execd v1.1.0 amd64 manifest digest 和 BusyBox 1.37.0 amd64 manifest digest。运行时先检查 runner 架构/kernel、校验官方 `SHA256SUMS` 文件和运行时归档，再注册 `runsc` 并实际 `docker inspect` OpenSandbox API 创建的 sandbox `HostConfig.Runtime`。

POC 目标覆盖真实 SDK/API 创建 A/B 两个 sandbox、核对两者确实由 runsc 执行、在同一绝对路径验证工作区隔离、设置并检查 CPU/内存限额、销毁 A 后确认 A 容器消失且 B 继续运行，最后确认测试标记容器已回收。原始脚本为 [`opensandbox-gvisor-poc.py`](../../tests/integration/opensandbox-gvisor-poc.py)。2026-12-01 GitHub Actions run [#46551410594](https://github.com/Bill2718/GWork/actions/runs/46551410594) 已通过：OpenSandbox commit 与 gVisor `release-20261123.2` 断言匹配；runner 为 x86_64、kernel `7.0.0-1020-azure`、Docker `28.0.4`；真实 A/B API sandbox 的 Docker runtime 均检查为 `runsc`，256Mi 内存/1 CPU 限额生效；同路径文件未跨 sandbox 可见；销毁 A 后其容器删除、B 继续运行并完成命令；标记为 deny 的 egress policy 被上游以 HTTP 400 明确拒绝；无 POC 容器、卷或网络残留。这个拒绝结果证明当前 profile 不能满足本项目出口策略验收，不代表 egress control 已通过。完整日志见 GitHub run，未保存任何用户 token。

**明确限制**：锁定的 OpenSandbox 安全运行时指南指出 gVisor 不支持该版本 egress sidecar 所需的 NAT 表；`secure_runtime.type="gvisor"` 与 sandbox `network_policy` 组合会被拒绝。因此这个 runsc POC 不配置 sandbox 网络策略，也不声称验证跨 Run 网络隔离或出口 allowlist。A02/T07/T12 仍需在受控独立 Linux/Kubernetes 环境解决出口策略组合、Worker 崩溃回收、强隔离、撤权顺序并完成独立安全审查；若采用 Kata，还需具备 KVM 的环境。OpenSandbox server 是 server-level runtime profile，不能由单次 create 请求切换运行时。

| 验证 | 目标证据 |
| --- | --- |
| 创建两次 Run | 独立隔离环境、工作区、进程、存储和凭证 |
| 生效的出网策略 | 唯一批准入口可达，其余出口拒绝。记录目标和判定 |
| Stop 和 Worker 异常退出 | 撤销任务凭证、确认执行环境与后代退出，校验另一个 Run 持续 |
| 限额与回收 | CPU、内存、进程数、磁盘、超时和临时目录可观察 |
| 使用受控真实服务 | Higress 模型路由、WeKnora ACL、只读 MCP 由服务端判权 |

强隔离环境、真实模型和企业授权数据进入后续验收，记录镜像 digest、实际运行结果和环境销毁证据。以通过同一验收的企业 VM 作为回退候选。

## 本机双容器与 microVM 验证

构建冒烟镜像后，在仓库根目录运行 `node tests/integration/container-isolation.mjs`。两个 Run 分别进入独立容器，各自在相同绝对路径写入自己的临时标识。两边进入实际模型请求后交叉核对工作区。停止 A、确认整个容器退出并核对 B 仍在运行，再释放 B 的合成模型响应并确认正常完成。用例结束后删除两个临时容器。

该用例还通过 Cordis fixture 让真实 DSH CLI 启动一个忽略 SIGTERM 的 Node 子进程，并记录 PID/PPID 验证其直接父进程是 DSH。子进程只会在测试专属 bind 临时目录中写延迟 sentinel。停止 A 后验证容器为 exited、A sentinel 未出现；B 的 sentinel 正常出现，B 仍运行并在释放模型响应后完成。当前本机结果：镜像构建通过、容器集成测试 1/1 通过，临时容器和目录已清理。这证明 Docker Desktop per-Run 容器停止边界能清理 DSH 派生后代，不代表 SDK `close()` 自身杀树，也不构成 Linux 强隔离、OpenSandbox/gVisor/Kata 或生产准入证据。

### 突发容器终止回归

2026-12-01 扩展 `tests/integration/container-isolation.mjs`，加入独立 A/B 用例：在两边都启动 DSH 直接子进程并布置延迟 sentinel 后，对 A 执行 `docker kill --signal KILL`；检查 A 状态为 `exited` 且退出码非零、没有 `COMPLETED A` 和迟到 sentinel，B 保持 `running`、自身 sentinel 正常出现并在释放合成响应后以 0 退出。两项容器集成用例本机复跑 2/2 通过；`pnpm lint`、`pnpm typecheck`、`pnpm test` 均通过（Harness Adapter 10 项通过、长测 1 项跳过）。结束后按测试前缀检查，没有遗留 POC 容器或 `/tmp/gwork-container-{stop,crash}-*` 目录。

**边界**：此处突发故障是单个 Run 容器被强制终止，不等于 Worker 进程/宿主故障，也没有产品控制面写入或验证 CANCELLED/INTERRUPTED 事件。因此仅增加 Docker Desktop 容器层异常回收证据；Worker 崩溃后的控制面终态顺序、凭证撤销、孤儿容器清理和 Linux 强隔离仍未验收。该手动集成脚本尚未纳入 GitHub CI。

Docker Sandbox 0.12.0 的本机 microVM 内也完成了八项容器约束自检与三项 SDK 冒烟。模板 digest 为 `sha256:7a248c96459694d181d9d51ffc9e530c0b9a4cb3d1887cc070425336b1fb5115`。加载同一个本地构建产物，VM 默认拒绝出网，VM 内测试容器使用纯回环网络，验证后删除临时 VM。OpenSandbox 与实际企业运行环境仍需按上面的强隔离矩阵验收。

### 阶段二本机双 microVM 尝试

2026-12-01 复核本机仍无 Kubernetes context，Docker Desktop 只登记 runc 系列运行时。按上述固定模板在独立临时目录尝试创建两个 Docker Sandbox。宿主镜像缓存有该 digest，但 CLI 带 `--pull-template never` 仍出现拉取流程。一次有界重试实际下载和解包了镜像层，首个实例在 120 秒内未创建完成。终止后 CLI 报告创建已中断，核对无测试 Sandbox 或临时目录残留。

此次未进入双实例工作区、进程和 Stop 验证，未发出网络探针。该结果给出本机候选的模板初始化观察，A02、T07、T12 的目标环境准入状态保持未通过。

## T12 本机并发与限额子项

使用已有 DSH 冒烟镜像，按镜像 ID 启动独立 Linux 容器。每个容器连接各自回环 Messages fixture，由官方 SDK 发起请求并保持模型流打开。所有 Run 就绪后开始计算共同持流时间。首个 Run 单独释放，确认退出成功时其余 Run 仍在等待，再释放其他 Run。每个 Run 回读同一容器内绝对路径上的独有标识并核对 SDK 响应。每个容器核查实际 OCI runtime、无外网、非 root、96 MiB 内存、禁用 swap、0.25 CPU 和 64 PID。测试记录单 Run 观测峰值并按本次专用标签核对清理。

```sh
GWORK_T12_COUNT=2 node tests/integration/container-concurrency.mjs
GWORK_T12_COUNT=14 node tests/integration/container-concurrency.mjs
node tests/integration/container-concurrency.mjs
```

默认运行 20 个。2 Run 的资源试跑持流至少 1 秒，3–20 个 Run 持流至少 30 秒。这些时长是本机取证窗口。测试启动前读取 Docker VM 的可用内存，按每 Run 96 MiB 并保留 768 MiB 余量计算。出现内存不足时在创建负载前退出。启动分批进行，只有全部实际模型流就绪才开始共同计时。

2026-12-01 在 Docker Desktop Linux/arm64 的 `runc` 上复测。20 Run 入口在启动前读到 2,153 MiB 可用内存，低于 2,688 MiB 预检门槛。14 Run 负载启动时可用内存为 2,169 MiB，实测共同持流 30.376 秒，14 个 Run 均正常完成。首个 Run 完成时其余 13 个仍在等待。单 Run 最大观测内存峰值为 78,880,768 字节（75.2 MiB），所有 Run 的配置与有效 cgroup 限额一致。镜像 ID 为 `sha256:28b69db476e5fcc52eff962b90516fcbee9436f9aecfc878da5a15c8726a6d42`。临时容器已按标签确认清理，原阶段一工作台仍返回 HTTP 200。原始结果见本机 `.poc/stage-two/t12-concurrency-runc.log`。

该结果覆盖本机持流重叠、单 Run 独立完成、工作区标识及配置限额。T12 仍需在目标强隔离与实际调度环境验证 20 个 Run、资源超限时的行为、两种企业授权身份和回收。此合成测试不计入目标出口策略或企业身份验收。
