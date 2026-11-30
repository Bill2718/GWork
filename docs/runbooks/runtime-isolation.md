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

Docker Sandbox 0.12.0 的本机 microVM 内也完成了八项容器约束自检与三项 SDK 冒烟。模板 digest 为 `sha256:7a248c96459694d181d9d51ffc9e530c0b9a4cb3d1887cc070425336b1fb5115`。加载同一个本地构建产物，VM 默认拒绝出网，VM 内测试容器使用纯回环网络，验证后删除临时 VM。OpenSandbox 与实际企业运行环境仍需按上面的强隔离矩阵验收。
