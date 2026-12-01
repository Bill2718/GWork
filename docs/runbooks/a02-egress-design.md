# A02 · 出口隔离下一阶段设计（提案）

状态：待 Linux/Kubernetes POC；不构成 A02、T07 或 T12 验收通过。

## 已知约束

当前锁定 OpenSandbox `release-1.3.0` / commit `8408f65fbee36f6ffc04f04569ecb8cb3164983f`。Docker + gVisor 的真实 SDK/API POC 已确认 Run runtime、资源限额、工作区隔离和销毁行为；请求带 `network_policy` 时，服务端返回 HTTP 400。上游在该 commit 的[安全运行时指引](https://github.com/opensandbox-group/OpenSandbox/blob/8408f65fbee36f6ffc04f04569ecb8cb3164983/docs/guides/secure-container.md)说明原因：其 egress sidecar 通过 NAT REDIRECT 拦截 DNS，而 gVisor netstack 不提供 NAT 表。上游给出两条方向：Kata QEMU 搭配 egress sidecar；或 gVisor 搭配 CNI 层 FQDN 策略。

OpenSandbox 的 `[secure_runtime]` 是服务端启动配置；一个 Lifecycle Server 对其创建的所有 sandbox 使用同一 runtime profile。上游 Kubernetes 部署示例用独立 Server profile 选择 Kata RuntimeClass，并通过 sandbox `network_policy` 配置出口规则。因此 POC 应使用隔离的 Kubernetes 测试集群和独立 API endpoint，不得将单次 create 请求当作 runtime 选择器。

## 推荐的 POC 顺序

### 路径 A：Kata QEMU + OpenSandbox egress sidecar（首选验证）

在具备 KVM 的受控 Linux/Kubernetes 节点部署锁定版本的 OpenSandbox Kubernetes backend。为隔离 profile 使用独立 Lifecycle Server endpoint，配置 `secure_runtime.type="kata"`、`k8s_runtime_class="kata-qemu"`；为 execd、egress 镜像及 Helm chart 锁定版本和 digest。确认 RuntimeClass 节点调度约束及 API/工作负载 RBAC。

每个 Run 创建独立 sandbox，并请求默认拒绝的 egress policy，只允许实际需要的 Higress 模型网关、WeKnora 授权 API 和经批准的只读 MCP 服务地址/端口。以平台服务 DNS/受控稳定 IP 为目标；应用层 ACL 仍必须由各服务核验，网络可达性不构成授权。不要在探针或配置中引用用户本机 token。

### 路径 B：gVisor + CNI 原生策略（保留对照）

若必须保留 gVisor，关闭 OpenSandbox 自带 `network_policy`/egress sidecar 路径，单独评估 Cilium 等 CNI 层策略。需要通过受审阅的部署自动化，为每个 sandbox workload 以不可伪造的 Kubernetes identity/label 应用 default-deny 与精确出口策略，并在删除 sandbox、控制器重启和事件乱序时保持 fail-closed。DNS/FQDN 策略需要覆盖 DNS 缓存、TTL、重绑定、IPv4/IPv6、DoH/DoT 和直接 IP 连接；仅有 Cilium `toFQDNs` 示例或 policy YAML 不算通过。

路径 B 需要先确认锁定版 OpenSandbox 的 workload 标识、生命周期钩子和公开 K8s 资源接口足以可靠绑定策略。如果只能通过修改上游源码实现，就停止此路径并提交 ADR 评估替代方案，禁止维护定制 Fork。

## 验收门槛

| 面向 | 必须留存的实测证据 | 失败条件 |
| --- | --- | --- |
| runtime 真实性 | 每个 Run 对应 Pod 的 `spec.runtimeClassName=kata-qemu`，并证明节点实际 Kata handler/KVM 可用 | 只检查 Server 配置或只看到 Pod Running |
| 默认拒绝 | Run 未带 allow 规则时，DNS、IPv4/IPv6 公网 IP、集群外地址、其他 Run 地址、宿主/metadata 地址均失败 | 任一未经批准目标连通 |
| 最小 allowlist | 仅被批准的 Higress、WeKnora、只读 MCP host:port 可达；服务端请求仍通过主体/资源 ACL | 任意端口、DNS 绕过或越权调用成功 |
| 两 Run 隔离 | A、B 各自 workspace/process/storage 独立；双向网络探测均失败，且两 Run 允许访问的服务按其各自授权生效 | 跨 Run 可达或资源共享 |
| 生命周期 | Stop、超时、重复 Stop、OpenSandbox/Worker 被杀、控制器重启；Run 删除及进程终止后策略与临时资源撤销；另一 Run 继续执行 | 孤儿 Pod、仍可用凭证、策略残留或 B 被误停 |
| 断路行为 | CNI/egress sidecar、DNS、策略控制器异常时新建/续租/执行均失败关闭；恢复后不自动重放有副作用调用 | 故障时退化为无策略联网 |
| 可观测与清理 | policy 对象、DNS/连接拒绝、Run ID/事件序号、资源回收可关联；产物与策略测试只用合成数据 | 仅有配置文件或 mock 结果 |

验收使用无凭据的 DNS/HTTP/TCP 探针和临时目标；成功调用 Higress/WeKnora/MCP 的功能性测试须采用短期、最小 scope 的测试身份并走正式 ACL。记录 Kubernetes/CNI/RuntimeClass/节点内核、OpenSandbox commit、镜像 digest、策略对象和清理结果。独立安全评审通过前，不接入敏感数据或开放试点。

## 退出条件与决策点

1. 先执行路径 A，确认目标 Kubernetes 测试节点具有可用 KVM、Kata RuntimeClass、兼容的 CNI 和可固定的 egress sidecar 镜像。
2. 若路径 A 资源或兼容性失败，再评估路径 B；只有实际生命周期集成与 fail-closed 回归通过后才保留 gVisor 候选。
3. 两条路径任一无法证明默认拒绝、按 Run 隔离和崩溃回收时，记录阻断并改选已通过同一矩阵的企业 VM/强隔离环境；禁止通过关闭网络策略放行。
4. POC 通过只更新 A02 的证据状态；T07/T12 还需完整 ACL、凭证撤销顺序、威胁模型和独立审查。

## 上游依据（锁定版本）

- [OpenSandbox secure-container guide @ `8408f65f`](https://github.com/opensandbox-group/OpenSandbox/blob/8408f65fbee36f6ffc04f04569ecb8cb3164983/docs/guides/secure-container.md)：Kata + egress sidecar、gVisor+CNI FQDN 备选、HTTP 400 限制、服务端 runtime profile 与 Kubernetes RuntimeClass 验证。
- [OpenSandbox SDK/API POC @ pinned commit](../../tests/integration/opensandbox-gvisor-poc.py)：固定版本 SDK 的 `network_policy` create 请求及当前 gVisor profile 下 HTTP 400 实测；锁定 commit 下未找到独立 `docs/guides/network-policy.md` 文件，后续实施须直接核对该版本 API/SDK 源码和测试，不引用主分支示例。
- 本仓库 [A/B gVisor API POC](../../tests/integration/opensandbox-gvisor-poc.py) 与 [隔离运行记录](runtime-isolation.md)：验证范围和当前阻断。
