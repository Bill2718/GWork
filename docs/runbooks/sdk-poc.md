# DSH SDK 验证记录

官方候选为 `dsh-v0.2.2-rc.5`，Git commit 和 npm 完整性值见 [版本清单](../../versions.lock)。下载的 master 压缩包声明 0.2.3-alpha.3，压缩包注释标识 commit `841f76d3c51966375ebed9b25512ebce4ac02079`，用于版本比对。

- [官方发布](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5)
- [固定标签 SDK 协议](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/sdk/protocol)
- [固定标签 SDK 客户端](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5/packages/sdk/client)

## 可复现行为

| 场景 | 验证口径 | 阶段 |
| --- | --- | --- |
| 握手与执行 | 官方 CLI 进程完成 initialize，prompt 返回消息 ID，session/wait 后收到 assistant/message 与 turn/end | G0 |
| 事件 | 同一 session 的 sourceSeq 严格递增。持久 GWork Run 序列、游标与 SSE 属于控制面 | G0 |
| 会话恢复 | 关闭并重启进程，读取同一私有会话。在新 Prompt 的模型请求中核验已提交历史 | G0 |
| 审批决定 | Cordis 测试插件发起请求。单次批准写入标记，拒绝或超时产生相应终态，停止期间撤销尚未完成的审批 | G1 |
| 终止 | 关闭持有未完成模型请求的 CLI，验证连接释放以及另一个 CLI 的独立运行 | G0 |
| 模型、知识与产物 | Higress 真实模型、WeKnora 授权、只读采购 MCP 和原生 Office 验证 | G1 |

SDK 的 `session/prompt` 适合输入文字，不进入原生 slash 命令分发。读取已提交会话使用 `session/resume`。0.2.2-rc.5 没有独立的 per-session close 或 prompt-cancel。进程级关闭由 SDK 等待实际 CLI 退出。隔离平台还需验证整个运行环境的撤销、销毁与资源回收。

POC 保证模型请求只面向本机合成服务，并在模型请求中断言工具列表为空。常驻 shell、文件和目录工具通过 [POC patch](../../profiles/cloud/sdk-poc.patch.yml) 禁用。外部沙箱、真实模型许可、审批超时与企业授权需要独立验收。POC 命令及数据入口见仓库 README。

## 2026-11-30 执行记录

- macOS arm64，Node 24.14.1，pnpm 10.33.0。冻结 lockfile 安装、lint、typecheck、三项 SDK 集成测试和 200 次合成生命周期检查全部通过。
- 审计初次发现 4 高危和 6 中危。锁定修复后的同一主版本依赖，复跑测试与 `pnpm audit --prod`，结果为 0 项告警。OpenTelemetry API 固定为与同组依赖兼容的 1.9.1。
- 第三方清单保存在本地 `.poc`。可通过 `pnpm licenses list --prod --json` 与 `pnpm dlx @cyclonedx/cdxgen@12.9.3 -t pnpm --no-install-deps` 重新生成。此次生成 CycloneDX 1.7 SBOM，含 688 个组件。镜像扫描和发布签名属于 G1/G3 的供应链验收。
- [受限 Linux 容器验证和 G1 门槛](runtime-isolation.md)


## G1 审批期限验证

执行 `pnpm test`。测试通过原版 CLI 与 SDK 发起审批，合成插件只在当前临时工作区写入固定标记。单次批准会写入标记。拒绝、超时后收到迟到同意、关闭时收到迟到同意三种情况都不会写入标记。超时记录的 SDK 结果为 `cancelled`，审批事件使用同一个 ID。正常关闭仍以 SDK 确认 CLI 实际退出为准。

测试期限为 100 毫秒，便于复现迟到决定。产品审批时长、审批人与项目权限、并发审批记录和强隔离执行环境的销毁仍按各自的验收要求验证。

审批出现在执行后期时，SDK 的整个等待请求可能先超时。该路径会立即撤销挂起审批、等待 CLI 退出，再返回超时错误。回归测试使用真实 SDK 延迟发起审批，验证超时后的迟到同意不会执行操作。业务审批及执行环境退出仍需在正式 Worker 中独立验证。

## 相邻版本兼容检查

2026-12-01 在独立 macOS arm64 目录用 rc.4 CLI/SDK，npm dist.integrity 与版本清单一致。Harness Adapter TypeScript 检查通过；全套 11 项集成测试启用长测后通过（10 项常规用例 + 200/200 soak），覆盖会话恢复、Approval allow/reject/cancel、关闭撤销、等待超时/迟到同意及并行进程隔离。验证使用本机合成服务。

- rc.4 tag commit `3f321d32bfe382212a8ed8785c1d47a5a300aa23`
- CLI 完整性 `sha512-DRJaTWIk4ObkDOHxld+XjFgHdKzX5UApE7PjzE/Espy44m1fT4pY7LRJCMDCFD+ArIJ+Gwl1FL9g1/UlMwNvpw==`
- SDK 完整性 `sha512-hBddk1GOKDcIJC21LOHS8k+12RL88KgTm5YDsOV0CglcMzeJpDKDw4U6HD4sg73Wcn/G3wVZznWpGw5iWNDQ6Q==`

## 2026-12-01 生命周期失败清理回归

修复初始化超时、历史恢复失败后的 Runtime 清理，并限制每个实例只允许一次 `open()`；初始化、恢复及 Prompt 互斥。使用锁定的 DSH/SDK `0.2.2-rc.5` 和本机合成 Messages 服务重新执行：

- `pnpm lint`、`pnpm typecheck`、`pnpm test`：全部通过；Harness Adapter 10 项通过、长测跳过，采购 MCP 2 项通过。
- `GWORK_SDK_SOAK=1 pnpm --filter @gwork/harness-adapter test`：11 项通过，200/200 次合成生命周期检查成功，0 失败。
- 新增真实 SDK 回归覆盖初始化超时后关闭、恢复不存在会话后关闭、重复/并发 `open()` 不替换审批处理器。

该证据覆盖本机受限 POC 生命周期，不验证父子进程树销毁、OpenSandbox、T07/T12 或真实模型。rc.4 的同 integrity Adapter/生命周期回归及 200/200 soak 通过，但临时未锁定的 rc.4 依赖解析曾报告 4 项 high、6 项 moderate（undici）及 OpenTelemetry peer 版本不匹配；不能据此归因于 rc.4 发布本身。复核时在独立临时 lockfile 中复用仓库四条 overrides，最终为 undici 8.12.2、OpenTelemetry API 1.9.1；`pnpm audit --prod --audit-level=high` 报告 `No known vulnerabilities found`。临时 lockfile SHA256 为 `a137fae10d64c696d24234af3c9f22b02316039f3ba8fc97e342cb45fb727b5b`，它是当前 registry 下新生成的解析结果，不是上游原始锁文件。由此，rc.4/rc.5 相邻版本 Adapter 契约与安全用例在本机合成环境通过，T13 本地 POC 验收完成；不代表其它运行环境、安全签字或 G1 准入。

## 2026-12-01 T14 依赖与许可证刷新

初始依赖盘点在 macOS arm64（Node 24.14.1、pnpm 10.33.0、uv 0.12.10）完成；后续镜像重建、审计和全仓验证使用锁定 Node 24.22.3 / pnpm 10.34.9 环境。报告保存在被 `.gitignore` 排除的 `.poc/t14-refresh/`，不纳入版本控制：

```sh
mkdir -p .poc/t14-refresh
shasum -a 256 pnpm-lock.yaml skills/procurement-report/uv.lock
pnpm audit --prod --json > .poc/t14-refresh/pnpm-audit.json
uv audit --project skills/procurement-report --locked > .poc/t14-refresh/uv-audit.txt 2>&1
pnpm licenses list --prod --json > .poc/t14-refresh/licenses.json
env -u NODE_PATH pnpm dlx @cyclonedx/cdxgen@12.9.3 -t pnpm --no-install-deps -o .poc/t14-refresh/sbom.cdx.json
docker sbom version
docker image ls --digests
```

锁文件摘要：`pnpm-lock.yaml` SHA-256 `6a18ecdb1cd1ef5afb9fa61254bcbd9f0457f442ff322a16611c574edd864b6b`；`skills/procurement-report/uv.lock` SHA-256 `bf1f784d24a5a84eefffa05448f7c106cc5367a19bf31fb0ef8191e274a304c6`。pnpm 生产依赖审计为 0 项已知漏洞；uv 锁定的 11 个包为 0 项已知漏洞。CycloneDX 1.7 SBOM 有 740 个组件，包含开发依赖；生产许可证报告有 12 类，无标记为 unknown 的项目。LGPL-3.0-or-later 的 `@img/sharp-libvips-darwin-arm64@1.3.4` 与 MPL-2.0 的三个 `@deepseek-ai/libreoffice-kit@0.2.3` 包需法务评估实际分发义务。报告经常见密钥模式扫描未命中，但这不能证明排除所有敏感内容。

Docker SBOM CLI 为 docker-sbom 0.6.0 / Syft 0.43.0。使用 Anchore Grype 0.122.0（macOS arm64 官方校验和 `ca8907493c82181b0ceb6fe782ebdcb98b30dcd477319aaad7be89aa7590461b`，内置 Syft 1.57.2）及漏洞库 schema 6.1.10（构建于 2026-11-30）扫描当前 Compose 锁定镜像。原始 JSON 与日志位于本地忽略目录 `.poc/t14-refresh/`。前五行第二列为仓库锁定的 OCI 索引 digest / OCI registry arm64 子 manifest digest；Grype 对本地 Docker daemon 镜像生成的 `source.target.imageID` 和 `manifestDigest` 是另一个扫描对象标识，应以原始 JSON 对照，不可与 registry 子 manifest 混称。表中严重度按唯一公告 ID 去重并取最高级别；匹配数不是确认的可利用漏洞数，仍需结合组件路径、可达性、配置和运行态独立分诊：

| 镜像（锁定 tag） | OCI 索引 / 本机 arm64 manifest digest | 匹配数 / 唯一公告 | 唯一公告 Critical / High | KEV 命中 |
| --- | --- | ---: | ---: | --- |
| Higress 2.2.6 | `3e7de95a…073b87` / `8601eab4…f49c683` | 1281 / 647 | 46 / 172 | CVE-2025-24813、GHSA-83qj-6fr2-vhqg、GO-2026-6888 |
| WeKnora 0.9.1 | `66f26e53…84b426` / `a31b895a…9dfa35` | 4136 / 1090 | 41 / 312 | CVE-2026-111497、GO-2026-6888 |
| ParadeDB 0.27.1-pg17 | `8e548365…8b94c3f` / `779a5976…552d1f19` | 817 / 373 | 12 / 80 | 无 |
| Redis 7.4.12-alpine | `7f7d30b7…f287fbe` / `52d1ea8a…de13db` | 30 / 16 | 1 / 9 | 无 |
| Node 24.22.3-trixie-slim | `4d00acb4…abcbb9d4` / `629460a3…e3de572e` | 220 / 110 | 0 / 30 | 无 |
| DSH smoke（Node 24.22.3、pnpm 10.34.9；运行层移除包管理器和开发依赖） | Grype local `imageID` `40994499…1d1e5b`；Docker 本机 image ID `28b69db4…6a6d42` | 201 / 91 | 0 / 24 | 无 |

Redis 官方锁定基线仍是 `redis:7.4.12-alpine@sha256:7f7d30…f287fbe`，其扫描为 1 Critical / 9 High。首个 synthetic-only 派生候选只升级了 Alpine v3.22 的官方签名 `zlib-1.4-r0.apk`，arm64/amd64 Grype 0.122.0 扫描为 29 matches / 15 unique、0 Critical / 9 High，消除了 CVE-2026-4738。amd64 Runtime 的 WeKnora A/B API/adapter 运行证据见 [Linux/amd64 POC](https://github.com/Bill2718/GWork/actions/runs/46545521847)。

第二个 synthetic-only 候选继续基于同一固定 Redis digest，把官方 `libcrypto3` 与 `libssl3` 升级至 Alpine v3.22 `3.5.9-r2`（[aarch64 libssl3](https://pkgs.alpinelinux.org/package/v3.22/main/aarch64/libssl3)、[x86_64 libssl3](https://pkgs.alpinelinux.org/package/v3.22/main/x86_64/libssl3)），和 zlib 一样先校验逐架构 SHA-256、再用官方 Alpine key `apk verify`，最后 `apk add --no-network`。候选标签为 `gwork-weknora-redis-synthetic:7.4.12-zlib1.4-r0-openssl3.5.9-r2`。arm64 与 amd64 Grype 0.122.0 / 固定 schema 6.1.10 数据库均为 15 matches / 8 unique、0 Critical / 3 High；剩余公告为 CVE-2026-107494、CVE-2026-84786、CVE-2026-121482，不能按已修复计数。本机 arm64 与 GitHub 原生 Linux/amd64 均通过完整 WeKnora A/B API、adapter 权限撤销探针，Compose 容器/卷/网络已清理。包哈希、imageID、manifestDigest、SBOM/Grype 报告 SHA-256 和完整 Compose 日志保存在本机忽略目录 `.poc/t14-refresh/`，不纳入仓库。

Apple Silicon Docker Desktop 的 amd64 QEMU 仿真无法完成 Redis 或 WeKnora app 运行（观察到 `qemu: uncaught target signal 11 (Segmentation fault)`）；相关本机尝试和中断边界见 `.poc/t14-amd64/runtime-limitation.txt`。为取得原生架构证据，新增 [Linux/amd64 POC workflow](https://github.com/Bill2718/GWork/actions/workflows/weknora-amd64-poc.yml)。2026-12-01 GitHub Actions run [#46545521847](https://github.com/Bill2718/GWork/actions/runs/46545521847) 验证 zlib-only 历史候选。随后 run [#46547638776](https://github.com/Bill2718/GWork/actions/runs/46547638776) 在 `ubuntu-24.04` 显式设定全部 Compose 服务为 `linux/amd64`，并对 OpenSSL 3.5.9-r2 候选断言 Redis 镜像架构；直接 WeKnora A/B API 与 adapter A/B list/search/read/download、跨 workspace 拒绝和 project/KB 撤权后上游前拒绝均通过。Workflow 成功退出还验证了独立 Compose project 的容器、卷、网络清理。只用了随机临时合成凭证和 internal network，没有读取用户 WeKnora token 或知识数据。该证据补齐此候选的 amd64 运行兼容，不代表镜像供应链门槛、真实身份/ACL 或 G1 已通过。

被完整 WeKnora synthetic + adapter 探针使用的这次 Compose 本机 arm64 构建 digest 为 `sha256:7ef1176ecf7d927f1d695b6a57449f20597db44fe8824290397a2f3c62d5ee88`；对应 Grype local target `imageID` 为 `sha256:9fd99da170eabeaa46199de40f23d27d6b7fbb8db39ff1f0b420f1743a796b02`，扫描器 `manifestDigest` 为 `sha256:6b43d0dcd48495fef48e6aab477379cfb698d4d4f9094666fb8fdd542061c419`。本地 CycloneDX JSON SBOM SHA-256 为 `c5baffc3495879f8e7cf60419525a24a568735b9b4f486179ceb6f9d17495741`，Grype JSON SHA-256 为 `cc227b2058ef919b5461d3782b1653edeafd86f6a3af076d77cbe73585ae32ba`；原始证据在未跟踪的 `.poc/t14-refresh/`。镜像 digest 是当前本机 Compose 构建的身份，未推送到内部 registry；Compose project label 会影响本地构建 digest，因此它不构成跨环境发布锁或生产候选。

Node 官方 2026-11-11 安全发布将 24.22.3 列为 24.x 修复版本。`versions.lock`、`package.json`、README、采购 POC 指引、DSH smoke Dockerfile 与 GitHub Actions CI 已同步 Node 24.22.3 / pnpm 10.34.9；pnpm tarball SRI 记录于版本清单。Node 基础镜像改用固定 Trixie digest；扫描报告的 Debian Trixie 包仍有 30 项唯一 High，Grype 未给出可用修复版本，需继续按 Debian 安全追踪器分诊。

DSH smoke 构建步骤安装依赖、编译后以生产依赖重整工作区，再移除运行层的 npm/pnpm/corepack/yarn，减少工具链暴露。当前镜像在只读、无网络、非 root、资源受限配置下完成 10 项常规 SDK 生命周期测试和 200/200 soak；Node 24.22.3 + pnpm 10.34.9 隔离快照的全仓 `lint`、`typecheck`、`test`、`build` 通过（全仓默认跳过长测）。Higress 三路合成路由、只读工具回合、WeKnora 双租户与 GWork adapter 探针均复跑通过；这些不等于真实模型或企业 ACL 验收。

扫描后的最小版本刷新已淘汰不受支持的 Redis 7.0 和旧 ParadeDB 0.25.11，改为 Redis 7.4.12 / ParadeDB 0.27.1。Redis 官方 Alpine 基线仍为 1 Critical / 9 High；只有 WeKnora 合成 Compose 使用的本机 arm64 派生候选通过固定基镜像、官方签名 zlib 包和 SHA-256 锁定，消除了 Critical，仍有 9 High。本机双用户 WeKnora API 及 GWork adapter 完整探针通过。ParadeDB 仍有 12 Critical / 80 High。

Higress 官方 Standalone [v2.2.8 发布页](https://github.com/higress-group/higress-standalone/releases/tag/v2.2.8) 与其 [AIO Dockerfile](https://github.com/higress-group/higress-standalone/blob/v2.2.8/all-in-one/Dockerfile) 已复核；该完整 arm64 AIO 镜像的索引 digest 为 `746633a425ebeaefdf748163e1affa9e1bbdefae6252c383077c8bada665e7d1`。本机 Grype 0.122.0/schema 6.1.10 直接扫描为 1119 matches / 140 unique（67 Critical / 369 High matches），仍命中 Tomcat 9.0.83 的 CVE-2025-24813 / GHSA-83qj-6fr2-vhqg，以及 Go brotli 1.1.0 的 GO-2026-6888；所以 v2.2.8 不是修复候选，未替换当前 POC 镜像，也未跑其路由回归。对应 arm64 子 manifest `43f58e76c0b692be70579f391c048db6e86d1d73c35b52a0180fa1ea77482525`、Grype local imageID `a6e6bbde3dfa9d429b5eb27b1a14986da52e1ef9119267f5b2c2d827d719564e` 和原始报告 `.poc/t14-refresh/higress-2.2.8.direct.grype.json` 留作本机证据。该 tag 的构建定义仍用 `apt-get ... --allow-unauthenticated`，并以 `releases/latest` 下载 yq；不以自行拼装组件替代修复。

WeKnora 官方 issue [#5696](https://github.com/Tencent/WeKnora/issues/5696) 于 2026-11-25 关闭，修复 commit [`e36d8e0`](https://github.com/Tencent/WeKnora/commit/e36d8e0) 将 Go brotli 更新到 1.2.8。官方 [release 页面](https://github.com/Tencent/WeKnora/releases) 当前仍以 v0.9.1 为最新发布，锁定镜像未变。官方 main 源码对应 OCI revision `a33076802b6932168a515c6e3ee0332d7b55e7e4`；main 镜像 OCI index `88d7296d71bdd8d17570b3a1744d174064bc9d292f0fd813f11c96f984743b78`、arm64 子 manifest `dd82eb1d13c112e611e0c0cf61ed7cb66832ec0c4c40d9e0089c8e727eace7e3` 的同库 Grype 复扫为 4129 matches / 1085 unique、40 Critical / 310 High（v0.9.1 为 41 / 312）；Go brotli 命中消失，但 CVE-2026-111497 仍由 Debian Node.js 18.20.4 (`libnode-dev`、`libnode108`、`nodejs`) 组件命中。Grype target imageID 为 `85bf39392f42dc050564f8b2a0c1b044f82db592fb3949c90252918f9fde69c2`，报告 SHA-256 `9c0e8e013e39fe8295b3bfb6391f31a8c58e6312132ef9b8e7fec723943eab41`，原始报告在 `.poc/t14-refresh/weknora-main-current-arm64.grype.json`。以固定 arm64 子 manifest 在 disposable synthetic Compose 中运行的双用户 API 与 GWork adapter 探针通过：双方授权 list/search/read/download 均成功，五类跨 workspace 读取均拒绝；测试后容器、网络、卷及临时配置已清理。这个结果仅证明 API/adapter 兼容，不消除 Node 组件 KEV 或其余 Critical/High。main 没有稳定发布标签，不能作为安全升级候选；保留 `versions.lock` v0.9.1 与现有 Compose，不替换为 main，不把源码依赖修复等同于容器全链路修复。本轮没有修改第三方核心代码。

T14 仍未通过：当前镜像存在待分诊 Critical/High，WeKnora 与 Higress 仍有 KEV 命中；LGPL/MPL 分发义务待法务核查；镜像签名、来源证明、备份恢复演练和 T08 恶意输入验收未完成。Linux 强隔离及真实模型/企业身份门槛也未通过，G1 不准入。pnpm/uv 依赖审计为 0 已知漏洞仅适用于已锁定依赖和扫描时点，不能代替镜像处置或安全签字。Grype DB 缓存、SBOM 与原始扫描报告保留在本机忽略目录，未提交。
