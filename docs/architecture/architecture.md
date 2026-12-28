# 架构总览（v2.10.5）

> 适用版本：`@wfcj/dsh-job-board` v2.10.5（发版准备 Stage 1，源码基线提交 `5daf63578d191a10abd0fa0fed08d5bf0d08bff8`；已合入 v2.10.3 合流 `b18c599` 及后续 PR #13～#26，含 PR #18～#22 B1-A～E、PR #23 backlog=64、PR #24 跨端脱敏、PR #25 F-01+NEW-02、PR #26 DEF-05+NEW-08。此处只记录源码与发版准备状态，不虚构已发版或发布后验证已完成）。
> 文档日期：2026-12-19（2026-12-28 按当前代码同步 v2.10.5 基线与 PR #13～#26 事实）。读者：维护者、值班运维、安全/架构评审与接手的新维护者。
> 事实来源：本工作树的 `package.json`、`cordis.patch.yml`、`lib/**`、`tools/board_server.py`、`scripts/**`、`test/**`。本文是当前实现的结构说明，不替代代码；若文档与代码有细节差异，以代码与测试为准。
> 范围说明：`docs/architecture/remediation-2.10.1.md` 是 v2.10.1 时期的安全整改方案与 WBS（历史方案），不是当前架构现状；本文件与 [threat-model.md](threat-model.md)、[adr/README.md](adr/README.md) 一起描述 v2.10.5 的实际形态（历史 ADR 保留决策快照，不随版本重写正文）。

## 1. 系统上下文与部署角色

`@wfcj/dsh-job-board` 是一个 **DSH 单包插件**（Node.js ESM，`engines.node >= 22`，无运行时外部 npm 依赖），同时带一个可独立运行的 **Python 标准库作业板服务** `tools/board_server.py`。同一个插件包按配置承担不同角色：

| 角色 | 关键配置 / 形态 | 职责 |
| --- | --- | --- |
| **Host（主控 / 看板宿主）** | `workerMode: 'off'`（默认）、`boardUrl` 指向本机看板 | 向 DSH 注册 `board_*` / `sh_*` 工具与 `/api/board/ui/*` 路由、服务浏览器面板、代理访问板子、做能力采集、自检、节点操作状态机与更新检查；自身默认不认领任务 |
| **Worker（副机）** | `workerMode: 'on'`（`drain` 为临时不认领）、`machine` 唯一 | 在同一个 DSH 进程里运行 worker 循环：轮询板子 → 原子认领 → 本机执行 `exec` / `agent` / `maint` → 心跳续租 → 回写终态 |
| **Solo（单机自举）** | 未显式配置 `token` 与 `boardUrl`，且未设置 `DSH_TEAM_SOLO=0` / `config.solo=false` | Host 进程在 `127.0.0.1` 随机端口启动内置最小板子 `lib/solo-board.mjs`，随机生成 token 并写入第二层配置，无需 Python 板子与手填 token；不支持手机扫码配对 |
| **板子服务** | `tools/board_server.py --bind 0.0.0.0 --port 8965 --state <state.json>`，或 solo 内置板子 | 权威任务状态机、事件流、机器/能力/指标快照、角色鉴权、扫码配对与设备令牌、可选旧版远端结果回收；Python 板子提供管理 HTML 页 `/`（仅 admin） |
| **浏览器面板** | DSH 客户端静态 bundle（`lib/client.js`，`CLIENT_VERSION`） | 只调用 DSH Host 的 `/api/board/ui/*`，不直接跨网访问板子；8 秒刷新快照，30 秒刷新自检，桌宠独立轮询 |
| **App / 其它 API 客户端** | 鸿蒙 App 等，经 `docs/api-contract.md` / `docs/pairing-protocol-v2.md` 对接 | 用 `x-board-token`（或兼容回退 `Authorization: Bearer <token>`）访问 `/api/board`、`/api/health`；`operator` 可建 agent 单与发言，`viewer` 只读 |

现行调度角色是 **worker 主动拉取（pull）**：`doctor.role` 报告 `worker-pull`，由板端 `dispatch:'auto'` 队列与 worker 认领决定执行者。历史配置 `dispatchRole: 'owner' | 'observer'` 不再是现行角色，也不持久为第二层 config 键；旧 profile/存档中即使残留也不改变拉取语义。

```text
+------------------------- DSH 宿主进程（主控机） --------------------------+
|  lib/client.js（浏览器 bundle）──HTTP──▶ lib/index.js（Host 半边）         |
|                                             │  ├─ 工具：board_* / sh_*     |
|                                             │  ├─ /api/board/ui/*（uiGuard）|
|                                             │  ├─ lib/worker/index.js      |
|                                             │  │    └─ workerMode=on 时轮询 |
+---------------------------------------------┼──────────────────────────────+
                                              │ x-board-token（或可选 Authorization: Bearer 回退；HTTP，可选 TLS 反代）
                                              ▼
                         tools/board_server.py（或 lib/solo-board.mjs）
                         权威 state.json · 角色鉴权 · 配对/设备令牌
                                              ▲
+------------------------- 各副机 DSH 进程 -------------------------------+
|  lib/index.js（Host 半边，可关） + lib/worker/index.js（workerMode=on）  |
|    └─ 轮询 GET /api/board → POST /api/claim → 执行 → /api/beat → /api/mark |
+--------------------------------------------------------------------------+
```

## 2. 模块边界

### 2.1 Node 侧（`lib/`）

| 模块 | 边界与职责 | 关键接口 / 事实 |
| --- | --- | --- |
| `lib/index.js` | Host 插件入口。解析并兜底配置、注册工具与 UI 路由、`uiGuard`、板子 HTTP 调用、快照整形、`board_dispatch` 选机、能力/工作负载/稳定性上报、自检 doctor、节点重启/升级自证状态机、更新检查、维护公钥、配对二维码代理、应急命令、桌宠立绘 | `export function apply(ctx, config)`；工具 14 个 `board_*`；UI 路由 38 条（含 `pet.png`）；`uiGuard` 对写路由做 Host/Origin/peer/session/`x-dsh-team-ui`（`token`）/content-type/method 校验；`replyHandlerError` 兜底 500 `{ok:false,error:'internal'}` |
| `lib/client.js` | 浏览器面板与桌宠（React 通过宿主注入，源码内联 CSS/组件） | `CLIENT_VERSION='2.10.5'`；请求封装 `getJson` / `UI_HEADERS` / `uiSession`；`PanelSafe` 是真实 React 类 `ErrorBoundary`；`normalizeSummaryPayload` 归一畸形回包；根容器 `role="region" aria-label="多机调度台"` |
| `lib/shell.js` | `sh_run` / `sh_read` / `sh_write` / `sh_list` 文件与命令工具 | 路径限定 `allowedRoots`（realpath 目录边界比较），空名单默认拒绝，除非显式 `allowAllRoots: true`；`sh_run` 只负责工作目录/路径与输出上限，**不是命令沙箱**；Windows 只走 pwsh 7；输出流式限流 `maxOutputBytes`；拒绝保留设备名、UNC/符号链接逃逸目标，`sh_write` 单次 ≤5 MiB（H-07） |
| `lib/worker/index.js` | worker 半边装配：配置归一化、日志、板子客户端、exec/agent/maint runner、主循环、`worker_status` / `worker_control` 工具、会话工具限制监听 | 只在 `workerMode: 'on'` / `'drain'` 时启动主循环；`WORKER_SESSION_DENY` 列出对 `worker-*` 会话拒绝的工具；`tools.restrict` 或根上下文订阅失败时 fail-closed 停止认领 |
| `lib/worker/config.js` | 配置归一化与限制（`CONFIG_LIMITS`）、路径展开（`%VAR%`、`$env:`、`~`）、`resolvePwshPath`、allowlist 归一、`detectMachine` | 嵌套 `worker:` 优先于扁平键；非法数值夹到边界并记 warning；相对/通配 allowlist 项丢弃；pwsh 仅接受绝对且存在的可执行路径；`resolveCwd` 在解析任务 `workspace` 时拒绝不可信环境变量展开（H-01） |
| `lib/worker/worker.js` | 认领循环、并发槽、租约心跳、终态回写、重试、孤儿恢复、drain/resume/stop/cancel、本地 journal/outbox 集成 | `isClaimable` 仅认 `status=queued`、`dispatch=auto`、`machine` 匹配且 `remote_id` 为空的任务；`holder` 用本实例 `instanceId`；心跳失败 3 次取消任务；`leaseMinutes` 默认 10、`beatMs` 上限 `leaseMinutes*60000/3`；孤儿恢复保守标 `blocked`（agent 过期/结果未知为 `blocked(agent-stale-unknown)`，`orphanPolicy:'requeue'` 仅为旧配置兼容保留、对 `agent` 不再生效，`ignore` 跳过）；fenced 回写携带当前 `lease_epoch` |
| `lib/worker/worker-journal.js` | Worker 本地持久化 journal / outbox（Issue #10-1） | 落盘 `<stateDir>/journal/w-<machine>-<workerId>-<hash>.json` 与 `journal/payloads/<key>/outbox-<hash>.json`；claims 记 taskId/attemptId/leaseEpoch/holder/phase 等元数据，终态结果正文单独写受限 payload；默认 TTL 24 小时、单 payload ≤64 KiB、最多 500 条、每 10 分钟清理；按 `(machine, workerId)` 隔离并用文件锁互斥，tmp+rename 原子写、0700/0600 best-effort，损坏文件隔离为 `*.corrupt-<ts>`；不存 goal 原文、env、board token 或 maint_ticket（票据仅内存；PR #25 已实施 F-01 短期版，即 403 maint done outbox 隔离与脱敏加固，跨重启仍不自动补写，见残余风险 `R-12`）；不可写时降级内存并显式告警 |
| `lib/worker/executor.js` | 任务执行分派：解析 `task-spec`，按 `mode` 走 exec / agent / maint；纵深防御拒绝 `created_by_role=operator` 的非 agent 任务 | `operator-mode-forbidden`；spec 非法按 mode 报 `blocked` |
| `lib/worker/exec-runner.js` | 受控执行 `.ps1`：绝对路径、无 `..`、realpath 白名单/自动放行、`execCwdRoot`、子进程树清理与输出限流 | 内联命令默认拒绝（`inline-command-not-allowed`），`allowInline: true` 时上限 64 KiB；stdout/stderr 各保留 256 KiB；`taskkill /T /F` 清理进程树（等待 5 秒）；env 过滤敏感键；`DSH_RESULT` / `DSH_ARTIFACT` 协议解析 |
| `lib/worker/agent-runner.js` + `agent-gate.js` + `agent-approval.js` + `agent-budget.js` | 在 DSH 中拉起受控会话；提示词/工具/预设/白名单/预算/审批门禁；模型探测 | `agentAllowlist`、`agentPromptGate`（默认 4000 字符、2048 base64 run 上限，硬上限 256 KiB，内置规则 + `extraRules`；除凭据外还拦截大写 `CMD /C`、`WSL --exec` 等解释器形态，H-01）、`agentTools`、`agentApproval`（`confirm` 默认；指纹 128-bit 绑定 goal/model/provider/extras，TTL 24h，最多 200 条）、每日预算默认 20（UTC 日）；预算文件损坏时 fail-closed（`budget-corrupt`），仅 `ENOENT` 视为新一天（H-09）；状态目录默认 `%LOCALAPPDATA%\dsh-job-worker`（非 Windows 为 `~/.dsh-job-worker`）；`waitIdle` 拒绝会向上传播，取消时及时解除等待且不产生 unhandledRejection（H-01） |
| `lib/worker/maintenance.js` + `maint-verbs.js` + `maint-ticket.js` + `maint-key-store.js` | 维护通道：只读动词（version/status/config/logs）与签名写动词（upgrade/config-set/restart/approve）；票据校验与 nonce 去重；附件落盘 | 只读动词不 spawn、不读任意路径、不接命令；写动词需 `maintenanceWriteEnabled` 与本地公钥；Ed25519 票据绑定 `v/taskId/machine/verb/payloadHash/notBefore/notAfter/nonce`，窗口 ≤60 分钟，nonce 16–128 字符，已用 nonce 存 `<stateDir>/maint-used-nonces.json`（上限 1000）；`trustedPackages` 默认 fail-closed；config-set 只写 5 键；restart 校验脚本 sha256 与清单一致 |
| `lib/worker/transport/http.js` + `board-client.js` | 到板子的薄 HTTP 客户端（用 `AbortController` 超时） | 仅接受 `http:`/`https:` 的 `baseUrl`（构造时拒绝其它协议，H-03）；方法返回 `{ok,status,data,error}` 不抛异常；token 只放 `x-board-token` 头，不进 URL/错误文本；409 视为正常语义 |
| `lib/worker/log.js` + `result.js` + `tar.js` + `task-spec.js` + `version.js` | 日志环形缓冲与脱敏、结果结构清洗、tgz 解包限制、任务书解析、版本常量 | `log.tail()`；脱敏覆盖内置凭证规则（含任意 `Authorization` 方案与 `x-board-ui-session`）、JSON 转义后的 home 路径、token/boardUrl（H-02）；先脱敏再截断，避免截断边界泄露秘密前缀（H-04，4096）；`tar` 最多 5000 条目 / 256 MiB；`MAX_REASONS=5`、`MAX_REASON_CHARS=120`；`VERSION='2.10.5'` |
| `lib/solo-board.mjs` | 单机最小板子（`http.createServer`，仅 `127.0.0.1:0`） | 12 条写路由 + `/api/health` + `/api/board`；状态 `solo-board.json`（顶层 `boardId` 重启后保留，仅缺失/非法/损坏时重新生成）；`/api/board` 返回 `boardId` 与 `server:{version,build:'solo'}`；版本读取相邻 `package.json`，失败回退 `SOLO_SERVER_VERSION='2.10.5'`；绑定前用 `safe-port.mjs` 判定，命中 Fetch 禁用端口或 health 自检失败则关闭重绑（默认最多 12 次），耗尽 fail-closed；鉴权 `x-board-token` 优先、可选 `Authorization: Bearer` 回退；随机 token 精确比较；1 MiB body、5000 活跃任务、30 天终态清理；快照脱敏含嵌套 `caps` 与 maint 票据；无配对/角色体系 |
| `lib/dispatch-service.js` | 建单核心单一事实源（Issue #10）：Host `board_dispatch` 工具、`/api/board/ui/create` 与重派共用 | 纯逻辑不碰文件系统/网络，`snapshot` 与 `call` 由调用方注入；负责机器身份归一/别名解析、maint 票据 `taskId` 绑定与 mode/goal 校验、模型清单核对、工作大类与能力/ETA 选机、统一 payload 组装（`buildBoardCreatePayload`、`planMachine`、`dispatchTask`、`validateCreateRequest`、`uiCreateTask`）；`GOAL_MAX_CHARS=300` |
| `lib/machine-identity.js` | 机器身份/显示名/在跑计数共享纯函数（Issue #10，纯 ESM、零 `node:*` 依赖） | 权威身份键只认规范机器 id（大小写不敏感）；显示名与 `caps.alias` 只用于展示及人工输入精确解析，绝不用于鉴权或把不同 id 合并；`buildMachineIdentityIndex`、`taskMachineKey`、`annotateMachineLoads`、`makeMachineLabeler` 供 Host/客户端/服务共用 |
| `lib/safe-port.mjs` | WHATWG Fetch「bad port」权威禁用表（B1-B，零 `node:*` 依赖） | `FETCH_BAD_PORTS` 冻结表 + `isBlockedPort(port)`：非整数、`<1024`、`>65535` 或命中禁用表即不可用；供 `solo-board` / `scripts/acceptance.mjs` 与测试基建 `test/worker/safe-port.mjs` 同源使用，避免 Windows 动态端口落入 fetch 禁用端口 |
| `lib/bounded-exec.js` | 零依赖异步有界子进程原语（B1-D：`TODO-2104-05` + NEW-04，被 Host `lib/index.js` 的 doctor rescue 探测与 `runWorkloadProbe` 使用） | `runBoundedProcess`：超时、`AbortSignal`、stdout/stderr 各自流式 UTF-8 字节上限默认 4 MiB（严格按 `>` 判定，等于上限允许）、退出确认与默认 3000ms 有界 grace；触发终止后停止追加缓冲但继续排空管道，最终清理流/监听/定时器。`killProcessTree`：Windows 先等绝对路径 `taskkill /F /T /PID`（默认 3000ms 超时）再以 `child.kill('SIGKILL')` 兜底，避免先杀父导致孙进程脱树；非 Windows 优先向 detached 进程组 `SIGKILL`，失败回退子进程 kill。用于探针超时/取消/溢出时清整棵进程树（含 ffmpeg 孙进程） |
| `lib/board-pairing.js` + `board-net.js` + `vendor/qrcode.js` | 扫码配对协议（payload/二维码/CLI/探活）、局域网地址发现、二维码渲染 | `PAIR_PROTOCOL_VERSION=2`；6 位 Crockford Base32；过滤虚拟网卡并按私网段/物理网卡排序；配对请求拒绝重定向、响应上限 8 MiB、探活不带 admin token |
| `lib/state-file.mjs` | Host 本地状态文件的跨进程锁与原子写（`<file>.lock` `O_EXCL`、僵尸锁识别、Windows 重试） | 供派工日志/待补绑表/清单等使用；写失败返回 `{ok:false,...}`，不静默丢更新 |
| `lib/install-manifest.js` + `manifest-check.js` | 安装清单生成/校验与 doctor 诊断项 | `install-manifest.json` 记录版本、文件数、逐文件 `bytes/sha256`；运行时只做开销可控抽样（版本、文件数、关键文件 sha256）；异常只告警不阻断宿主启动，doctor 报红 |
| `lib/node-ops.js` | 重启/升级自证状态机 | 阶段 `dispatched/waiting/probing/verified/pending-restart/failed`；op TTL 10 分钟、总时长默认 8 分钟、`MAX_OPS=200`；只信实例号变化 |
| `lib/emergency-commands.js` | 生成目标机本地应急命令文本（只读、不代跑） | 净化 machine 名与 profile 名（`[A-Za-z0-9._-]{1,64}`，拒 `.`/`..`/保留设备名） |
| `lib/dispatch-filter.js` | 任务 mode 归一（去 BOM/小写/`maint` 前缀）与旧 Host 派发过滤纯函数 | 与 worker `task-spec.js` 共享语义 |
| `lib/event-ctx.js` + `lib/bounded-map.js` | 解析 `cordis.root` 订阅 `agent/*` 事件、跟踪 restrict 后补工具；LRU 有界 Map | 根上下文订阅失败时 worker 在启用 agent 时 drain；Host 长驻 Map 容量上限（默认 2000） |

### 2.2 Python 板子（`tools/board_server.py`）

- 仅用 Python 标准库（`http.server.ThreadingHTTPServer`、`threading.RLock`、`json`、`hashlib`、`hmac`、`secrets` 等），无第三方依赖。
- 进程内权威状态 `STATE` 由模块级 `STATE_LOCK` 保护；写路由多数经 `@_atomic_mutation` 包装：写盘失败回滚内存并返回 `500 state-write-failed`（不暴露本机路径）；未捕获异常只回 `{error:'internal', ref}`，堆栈写 stderr。
- 启动要求：必须配置 `GP_BOARD_TOKEN` / `GP_BOARD_TOKENS` / `GP_BOARD_TOKEN_MAP` 之一且每个 token ≥16 字符、不得重复；`GP_BOARD_TOKEN_MAP` 需为 JSON 对象，`admin` 为管理员，其余键为机器绑定身份；旧 `GP_BOARD_TOKEN(S)` 等价 admin（`/api/health` 回显 `legacyAdminActive`）。未满足时进程 exit 2。
- 单实例：按 `state.json` 规范化绝对路径生成锁文件（内容 `<hostname>|<pid>|<started_at>`），Windows 还设置 `SO_EXCLUSIVEADDRUSE`；检测到他机锁默认拒绝启动（exit 2），仅 `GP_BOARD_ALLOW_MULTIHOST=1` 显式放行并告警；严禁多机共享同一 `state.json` 并发写。
- 可选旧版回写：配置 `GP_REMOTE_LOGS` 时后台线程按共享盘远程任务日志回收 `running` 且带 `remote_id` 的旧任务（当前 worker 直连回写不依赖它）。

### 2.3 脚本层（`scripts/`，源码仓库 / 发布链）

| 分类 | 脚本 |
| --- | --- |
| 发版机械门禁 | `scripts/check-text.mjs`、`scripts/plugcheck.mjs`、`scripts/check-ui-post-headers.mjs`、`scripts/check-invariants.mjs`、`scripts/check-maintenance-rules.mjs`、`scripts/client-render-smoke.mjs`、`scripts/deploy/check-deploy-defaults.mjs`、`scripts/check-release-audit.mjs`、`scripts/worker/check-identifiers.mjs`、`scripts/worker/pack-check.mjs`、`scripts/check-public-channels.mjs`、`scripts/gate-stable.mjs` |
| 审计与证据 | `scripts/audit-collect.mjs`（采集 scope/coverage/commands/negative，git 调用 64 MiB 缓冲、失败抛错）、`scripts/audit-*` 配套 |
| 维护通道 | `scripts/maint-ticket.mjs`（`keygen` / `public` / `sign`，CLI 默认 TTL 600 秒，范围 30–3600）、`scripts/enable-maint-write.ps1`、`scripts/deploy/restart-*.ps1` / `restart-guard.ps1` / `arm-rescue.ps1` 等 |
| 部署与升级 | `scripts/deploy/upgrade-worker.ps1`、`install-agent-worker.ps1`、`patch-config.ps1`、`enable-agent-dispatch.ps1`、`enable-exec-allowlist.ps1`、`scripts/install-board.ps1`、`scripts/set-team-config.ps1` |
| 冒烟与端到端 | `scripts/smoke-all.mjs`、`scripts/acceptance.mjs`、`scripts/fake-board.mjs`、`scripts/solo-board-smoke.mjs`、`scripts/ui-guard-smoke.mjs`、`scripts/shell-guard-smoke.mjs`、`scripts/check-text-smoke.mjs` 等 |

`package.json` 的 `files` 白名单只随包分发运行时必需的 `lib/**`、`tools/board_server.py`、选定 `scripts/**`（`maint-ticket.*`、`enable-maint-write.*`、`set-team-config.ps1`、`install-board.ps1`、`probe-*.ps1`、`stress-test.ps1`、`scripts/deploy/*.ps1` 等）、`README.md`、`CHANGELOG.md`、`docs/operator-playbook.md`、`docs/api-contract.md`、`cordis.patch.yml`、`assets/pet.png`、`assets/icon-180.png`、`LICENSE*`；`test/`、`scripts/worker/`、`scripts/audit-*`、`docs/audit-*`、`docs/architecture/`、`docs/review/`、`docs/version-library/` 等不随包分发。

## 3. 配置加载与第二层配置

### 3.1 Host 配置

`apply(ctx, config)` 归一出的 `cfg` 默认值（`lib/index.js`）；历史 `dispatchRole` 已不是现行角色或持久 config 键，旧值不参与拉取调度判断：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `boardUrl` | `''` | 显式优先；否则由 `DSH_BOARD_URL` / `DSH_TEAM_BOARD_CANDIDATES` 探测，再退回 `http://127.0.0.1:8965`；solo 时由自举板子回填 |
| `machine` | 自动探测 | `detectMachine()`：`DESKTOP-*`/`DESKTOP2*` → `host`，其余主机名小写；可被 `DSH_BOARD_MACHINE` / `DSH_MACHINE_HOSTNAMES` 覆盖 |
| `token` | `''` | 板子鉴权 token；为空且未显式配置 boardUrl 时触发 solo 自举（除非禁用） |
| `timeoutMs` | `8000` | 板子 HTTP 超时 |
| `allowedRoots` / `allowAllRoots` | `[]` / `false` | `sh_*` 路径白名单；空白名单拒绝，`allowAllRoots: true` 显式放行 |
| `shellTimeoutMs` / `maxOutputBytes` | `120000` / `200000` | `sh_run` 超时与输出上限；`sh_read` 的 `maxBytes` 也被钳到 `maxOutputBytes` |
| `uiAllowedHosts` | `[]` | 允许非回环 Host 访问面板的白名单（仍受 peer/session/Origin 约束） |
| `autoDispatch` | `false` | 兼容键；v2.9.5 起 Host 不再自动派发，任务由 worker 拉取认领 |
| `workerMode` | `off` | `off` / `drain` / `on`；未知值回退 `off` |
| `maintenanceEnabled` | `true` | Host 侧维护能力总开关（`!== false`） |
| `maintenanceWriteEnabled` | `false` | Host 侧写开关，仅 `=== true` 开启 |
| `maintenancePkgDir` / `trustedPackages` / `allowUntrustedPackages` | `''` / 未设 / `false` | 升级包目录、哈希白名单、显式绕过开关（可写在顶层或 `worker:` 子块） |
| `dispatchTickMs` / `unknownGraceMs` / `doctorHubRetryMs` | `4000`（≥200）/ `30000` / `3000` | 旧调度与诊断重试参数 |
| `petImage` | 随包 `assets/pet.png` | 桌宠立绘 |

**第二层配置**：Host 把关键字段另存到 `~/.dsh/dsh-team/config.json`（可由 `DSH_TEAM_STATE_DIR` 覆盖目录），键为 `token`、`boardUrl`、`machine`、`allowedRoots`、`allowAllRoots`、`envPassthrough`、`uiAllowedHosts`、`dispatchApproval`、`timeoutMs`、`shellTimeoutMs`、`maxOutputBytes`、`defaultModel`、`dispatchAsk`、`machineAlias`，并记录 `solo` 标志；不含 `dispatchRole`。优先级：本次 loader 显式给出的非空值优先并回写存档；loader 缺失的键用存档兜底。这样 profile 的 `cordis.patch.yml` 被宿主/设置页重写丢块时，token/boardUrl 等仍可用，doctor 会显示 `config-saved` 提示。

**Solo 自举**：`soloRequested` 为真时在 `127.0.0.1:0` 启动 `lib/solo-board.mjs`，token 沿用存档或随机生成，地址回填 `cfg.boardUrl` 并持久化 `solo:true`；显式配置 `token` 或 `boardUrl` 后不再自举；`DSH_TEAM_SOLO=0` 或 `config.solo=false` 可禁用。

### 3.2 Worker 配置

`lib/worker/config.js` 的 `normalizeConfig(raw)` 支持扁平键与嵌套 `worker:`（嵌套优先），默认值与边界集中在 `CONFIG_LIMITS`：`pollMs` 200–600000（默认 2000）、`beatMs` 1000–600000（30000）、`leaseMinutes` 1–1440（10）、`maxConcurrent` 1–8（1）、`execTimeoutMs` 1000–86400000（600000）、`agentTimeoutMs` 1000–86400000（1800000）、`agentBudgetMaxPerDay` 1–1000（20）、`timeoutMs` 500–120000（8000）、`logLimit` 20–5000（200）、`backoffMs` 200–60000（2000）、`maxBackoffMs` 1000–600000（60000）。`execCwdRoot` / `agentCwdRoot` 未配置时默认 fail-closed（除非 `allowUnscopedCwd: true`）；`allowlist` 只接受绝对路径且拒绝通配；`stateDir` 缺省 `%LOCALAPPDATA%\dsh-job-worker`（非 Windows 为 `%HOME%/.dsh-job-worker`）。

`cordis.patch.yml` 随包模板默认：`workerMode: 'off'`、`worker.agentEnabled: false`、`worker.approvalMode: 'manual'`、`worker.allowInline: false`、`agentApproval` 在 worker 代码默认 `confirm`、`worker.maintenanceEnabled: true`（只读动词可用）、`worker.maintenanceOutDir: ''`。

## 4. 数据流与任务生命周期

### 4.1 建单路径

1. **面板派工**：浏览器把 `goal`、目标 `machine`、`mode`（`agent` / `exec` / `maint`）、可选模型/票据/工作区 POST 到 Host `/api/board/ui/create`（经 `uiGuard`）。Host 校验 `goal` ≤300 字符、按当前快照把显示名归一成机器身份 id、校验维护 goal 与票据形态；若票据内绑定 `taskId` 则沿用该 `taskId`；随后以 `x-board-token` 调板子 `POST /api/create`（默认 `dispatch: 'auto'`）。
2. **工具派工**：`board_dispatch` 在 Host 内做选机/模型匹配与参数校验，返回 `needSelection` 供调用方用 `ask_user_question` 选择，或直接以 `task_id`、`goal`、`machine`、`mode`、`dispatch:'auto'` 等调用板子 `/api/create`。`goal` 必须 ≤300 字。
3. **App operator 建单**：`POST /api/create` 带 operator 设备令牌时只允许 `mode` 为空或 `agent`、禁止 `maint_ticket`，`task_id` 必须 32 位 hex，`goal` ≤300 字符、`title` ≤120 字符；服务端强制写入 `created_by_role=operator` 与创建者指纹并计入限速/活跃任务上限（6 次/分钟、30 次/小时、每指纹活跃任务 ≤20）。
4. **重派**：`board_retry` 或 `POST /api/board/ui/retry` 只接受 `failed` / `blocked` / `superseded` 任务，复制原参数生成新 `task_id`（`rt...`）再次 `dispatch:'auto'`；维护写动词因一次性票据不可复用而被前置拒绝，只读动词可重派。

### 4.2 任务状态机（板子侧）

板子维护的任务 `status`：`queued` → `claimed` → `running` → `done` / `failed` / `blocked` / `superseded`，另有派生物 `stale`（租约过期后宽限 `STALE_GRACE=120` 秒，由 `effective_task` 在读取/判断时折算，不直接改写持久化状态）。服务端 `counts` 固定 8 桶：`queued/claimed/running/done/blocked/failed/stale/superseded`；无 `cancelled` 桶（Host/客户端保留 `cancelled` 历史兼容归档语义，见 `docs/api-contract.md`）。

| 动作（POST） | 关键语义 |
| --- | --- |
| `/api/claim` | 仅认领存在的任务（未知 `task_id` → 404）；原子占位，写 `holder`、`lease_until = now + minutes*60`（默认 30 分钟，可传 1–1440 分钟）；同一 holder 可续租，其他 holder 409；`stale` 可被接管并清理上轮残留；`done/superseded/failed/blocked` 一律 409（终态 `task-terminal`）；认领时保留 `goal/title/mode/dispatch`，`model` 属建单决策（仅旧任务缺字段时可补） |
| `/api/beat` | 续租 + 可选 `progress`（≤200 字符）；`claimed` 首次心跳自动转 `running`；心跳租约推进超过 `GP_BOARD_BEAT_FLUSH_SEC`（默认 5 秒）或状态变化才同步落盘，其余标脏由后台每 30 秒合并写（`GP_BOARD_BEAT_FLUSH_SEC` / `_STATE_FLUSH_SEC`） |
| `/api/mark` | 回写 `status`、`note`、`reason`、`result`、`artifact`、`dispatch`、`remote_id` 等；`status` 白名单校验。**无本机回环豁免**：`task.machine` 已存在时必须带 `machine` 或 `holder`，二者都缺失返回 400 `identity-required`（与 solo 板一致）。**活跃任务保护**：`claimed`/`running` 任务禁止 `mark superseded`，任何调用方（含当前 epoch 持有者）均返回 409 `task-active`，须先 `release` 或等待任务结束；`queued` 等非活跃任务仍可按规则归档。**fencing**：受保护 attempt（`lease_protocol>=2`）必须带当前非负整数 `lease_epoch`；缺失返回 409 `lease-epoch-required`，旧 epoch/非法延迟写返回 409 `lease-epoch-stale` 或 400，均不改变任务状态。fenced 任务归属以 `(machine, lease_epoch)` 为凭据，`holder` 仅观测字段。**同 epoch 幂等**：已是终态的任务再次提交同一终态，返回 200 `idempotent:true`，不改状态、不覆盖首次的 `note/result/reason/remote_id`、不追加事件；非 fenced 旧协议保留原终态归档语义。回 `queued` 时清空 `result/reason/taker/holder/remote_id` 等；`maint` 凭票据完成时回传票据供板子做 `maint_receipt_verified` |
| `/api/release` | 兼容旧客户端的终态回写（done/blocked/failed/queued/superseded 等白名单） |
| `/api/attach` | 把远程任务号 `remote_id` 绑到板子任务，状态转 `running`（旧 remote-agent 集成/脚本用） |
| `/api/take` / `/api/untake` | admin 调度动作：占位（写 `taker`）与放回（仅未终态）；机器绑定 token 被拒 |
| `/api/seen`、`/api/caps`、`/api/metrics`、`/api/say` | 机器心跳/能力/实时指标/发言（member 路由）；`caps` ≤8 KiB、`metrics` ≤4 KiB |
| `/api/seed`、`/api/prune`、`/api/revoke`、`/api/alias`、`/api/forget-machine` | admin 管理面：批量导入（≤200 条）、清理终态、吊销设备、机器别名、遗忘机器 |
| `/api/pair/code`、`/api/pair`、`/api/pair` 兑换 | 生成一次性配对码（admin）→ App 用码换每设备随机令牌（公开路由、限速） |

容量与清理：默认 `MAX_TASKS=5000`（`GP_BOARD_MAX_TASKS`）；新建/导入时先按 `updated_at` 淘汰最旧终态任务，仍满则 413；终态任务保留 30 天（`TERMINAL_TTL_SEC`）后清理；事件列表只保留最近 200 条，快照返回最后 30 条（机器绑定 token 先按机过滤再取尾 30 条）。

### 4.3 Worker 认领与执行

1. **轮询**：`worker.start()` 启动循环，每 `pollMs` 调 `GET /api/board`。候选条件见 `isClaimable`：`id` 存在、`status==='queued'`、`dispatch==='auto'`、`machine` 匹配、`remote_id` 为空、不在当前 jobs/skip 集合中；按 `created_at` 升序。
2. **认领**：`POST /api/claim {task_id, machine, holder, minutes}`；409 表示被其他实例抢占或协议不满足，正常跳过；非 409 错误按退避重试。成功时板端推进并返回单调 `lease_epoch`；fenced attempt 的 beat/mark/release 须带回当前 epoch。认领成功后最多并发 `maxConcurrent` 个任务。
3. **执行**：`executor.executeTask(task)` 先 `parseTaskSpec` 归一 `mode`（去 BOM、小写、`maint` 前缀识别），再按：
   - `exec`：`checkScriptAccess` 校验 `scriptPath`（绝对路径、`.ps1`、无 `..`、realpath 位于 `execCwdRoot` 且命中 `allowlist`；`approvalMode: 'auto'` 时仅 `execAutoAllowlist` 内可自动放行），解析 `cwd`（默认 `execCwdRoot`，显式 `workspace` 必须在其内），用解析到的绝对 `pwsh.exe` 启动子进程，受 `execTimeoutMs` 限制，终止时 taskkill 进程树，stdout/stderr 限流并解析 `DSH_RESULT` / `DSH_ARTIFACT` 行。
   - `agent`：`agentRunner.run` 在 DSH 内拉起 `worker-*` 会话；依次过 `agentEnabled`、配置完整性、宿主服务可用性、`agentAllowlist`、`agentPromptGate`、`agentPreset`/`agentTools`、模型解析与在线目录、`agentCwdRoot`、每日预算、`agentApproval`（`confirm` 需本机审批记录）、`agentBudgetMaxPerDay`；执行时监听 `agent/created` 对 `worker-*` 会话调用 `tools.restrict({deny: WORKER_SESSION_DENY})`，`restrict` 失败或事件未挂根上下文则标记 `restrictBroken` 并 drain 停止认领；默认 agent 会话只有只读工具面。
   - `maint`：`maintenanceRunner.run`。只读动词免签；写动词要求 `maintenanceWriteEnabled`、签名票据验签、`taskId + machine + verb + payloadHash` 匹配、时间窗与 nonce 一次性消费，然后执行受控动作（`config-set` 写 `cordis.patch.yml` 的 `team` 块并回读校验/失败回滚；`upgrade` 校验包大小/类型/sha256/`trustedPackages` 后解包安装并安排重启；`restart` 用 dsh 重启脚本并核对清单 sha256；`approve` 为目标机 agent 任务写本机审批记录）。
4. **心跳**：任务运行期间每 `beatMs`（被 `leaseMinutes*60000/3` 钳制）`POST /api/beat` 续租并上报进度（fenced attempt 携带当前 `lease_epoch`）；连续 3 次失败取消本地任务，心跳遇 409（含 epoch 过期）立即停止本地执行；主循环停止/卸载时停止心跳并尽量收尾。
5. **回写**：`finishTask` 归一 `status`（`done/failed/blocked` 以外回退 `failed`），把 note/artifact/result/reason 用 `maskText` 脱敏后 `POST /api/mark`（含 `machine`、`holder` 与当前 `lease_epoch`；fenced attempt 以 `(machine, lease_epoch)` 归属，重启后 holder 变化不影响落定）；板端不可达时结果先原子落本地 outbox 后台退避补写、重启后续写、确认或幂等 200 后删 payload，永久拒绝（epoch 过期/被接管/票据失效）记诊断并清理；网络/5xx/429 重试，普通 4xx/409 不重试；终态冲突跳过收尾；`maint` 完成时在内存回传原票据（不落盘）。
6. **孤儿恢复**：进程启动后 `recoverOrphans()` 扫描本机名下的 `claimed/running/stale` 任务；租约未过期且未超 `ORPHAN_GRACE_MS`（60 秒）的跳过，有 pending outbox 的先等待补写；恢复路径保守标 `blocked`（`orphan`/`orphan-stale`，不重放）。`agent` 过期/结果未知一律标 `blocked(agent-stale-unknown)`，因可能已产生副作用不自动重跑，须人工核对后显式重新派单；`orphanPolicy:'requeue'` 仅为旧配置兼容保留（不报错），对 `agent` 不再生效；`ignore` 跳过检查。`exec` 任务绝不自动重放。
7. **drain/resume/cancel**：`worker_control` 提供 `drain`（不接新任务，等待在跑任务或超时）、`resume`、`cancel`（取消指定 `taskId`）、`tick`、`orphans`、`approve`、`revoke`；`workerMode: 'drain'` 启动工具但暂不认领。

### 4.4 Host 能力采集、更新与节点自证

- **能力上报**：Host 启动及每 10 分钟生成/上报 `caps`（本机硬件、工具、模型清单、角色、稳定性等）；worker 启动后把 agent 通道在线模型清单写入 `caps.agentModels`（对象数组，最多 60 条 / 3072 B 预算）与可选 `caps.agentDefaultModel`，与 `caps.models`（本机四端口 `127.0.0.1:8080/8088/11434/1234` 的 `/v1/models` 扫描 + 人工声明合并，最多 80 条、7000 B 预算）严格隔离。采集与上报逻辑见 `lib/index.js` 的 `collectCaps()` / `reportCaps()` / `reportLive()`。`boardId` / `server` 元数据由 Python 主机板 `tools/board_server.py` 与 `lib/solo-board.mjs` 都提供（solo 的 `server.build` 固定为 `'solo'`，`boardId` 持久化在 `solo-board.json` 顶层；Python 板的 `server.build` 为运行脚本字节指纹）。
- **实时指标**：评估过本机后每 15 秒上报 `live`（内存/CPU/磁盘/运行时长，经 `/api/metrics`，板子限制 4 KiB）。
- **更新检查**：Host 调 GitHub API `repos/shaot92-del/dsh-job-board/tags?per_page=100`（`AbortSignal.timeout(3000)`、`redirect:'error'`），取语义化版本最大值；成功缓存 10 分钟，失败缓存 60 秒且不打扰用户。`/api/board/ui/doctor` 返回 `version`、`installedVersion`、`latestVersion`、`updateAvailable`；`/api/board/ui/update-check` 返回当前/最新/是否可用。**只检查，不自动安装**；面板升级指引是只读说明 + 复制命令 + Releases 外链。
- **节点操作自证**：`/api/board/ui/node-upgrade` / `node-restart` 建 maint 任务并返回 `opId`；`/api/board/ui/node-op?opId=` 推进 `nodeOps` 状态机（等待任务终态 → 用唯一 maint `version` 探测任务取得新实例号 → 对比操作前实例号）；升级已落盘但运行版本仍是旧版时给 `pending-restart`。状态机默认上限 8 分钟，面板轮询最多 9 分钟。

## 5. HTTP 路由分层

### 5.1 浏览器 ↔ DSH Host（`/api/board/ui/*`）

- 全部经 `uiGuard(req)`：`Host` 必须是回环（`127.0.0.1` / `localhost` / `[::1]`）或在 `uiAllowedHosts` 白名单中（否则 `why:'host'`）；带 `Origin` 时必须与 `Host` 同源（否则 `'origin'`）；有 socket 时对端必须是回环，除非 Host 显式命中 `uiAllowedHosts`（否则 `'peer'`）；非 GET/HEAD 必须带与进程内 `UI_SESSION_TOKEN` 常量时间相等的 `x-board-ui-session`（否则 `'session'`）；GET/HEAD 命中写路由清单返回 `'method'`；非 GET/HEAD 还需 `x-dsh-team-ui: 1`（否则 `'token'`）与 `Content-Type: application/json`（否则 `'content-type'`）。拒绝统一 403 `{ok:false,error:'forbidden',why}`。
- `UI_SESSION_TOKEN` 来自环境变量 `DSH_UI_SESSION_TOKEN`，未设时为每进程随机 16 字节 hex，不落盘、不写日志。`GET /api/board/ui/session` 只对回环 peer 返回 token（非回环返回 `ok:false, why:'loopback-only'`）。无宿主注入点时，本机回环的任意同用户进程都能读取该端点，因此这是**防跨站/远端浏览器滥用**的会话层，而非进程级鉴权隔离。
- 只读路由（GET）：`summary`、`doctor`、`eta`、`update-check`、`identity`、`worker-status`、`node-op`、`node-restart-status`、`node-version`、`maint-key`、`session`、`emergency-commands`、`workload-catalog`、`pet.png` 等；写路由（POST，25 条在 `UI_WRITE_ROUTES` 冻结清单）：`create`、`claim`、`release`、`retry`、`untake`、`mark`、`attach`、`say`、`assess`、`alias`、`machine-alias`、`forget-machine`、`caps-apply`、`dispatch-pause`、`stress-test`、`stress-cancel`、`config-diff`、`worker-control`、`agent-approve`、`node-upgrade`、`node-restart`、`node-version`、`caps-probe`、`workload-probe`、`pair`；其余如 `caps-probe`/`pair` 在写清单内故 GET 被拒。
- 路由处理错误由 `replyHandlerError` 统一收口为 500 `{ok:false,error:'internal'}`，避免 unhandledRejection 终止宿主；`trace()` 日志脱敏 Cookie/Set-Cookie 等敏感头。
- Host 到板子的调用统一走内部 `call(method, path, body)`，带 `x-board-token`、超时与错误归一；板子不可达时快照返回 `{ok:false,error,hint}`，面板显示错误条与「重试」按钮，不把不可达当成空看板。

### 5.2 App / Worker / 脚本 ↔ 板子（`tools/board_server.py`）

鉴权凭据由 `_extract_token(headers)` 提取：先取 `x-board-token`（去除首尾空白），为空时再回退读取 `Authorization: Bearer <token>`（scheme 大小写不敏感，允许 `Bearer ` 前缀后非空）；`lib/solo-board.mjs` 采用同一优先级。两处都不实现其它认证方案，也不因带 `Authorization` 就跳过角色/归属校验；Bearer 只是兼容回退，不会把明文 HTTP 变成加密通道。`_origin_allowed` 对带 `Origin` 的跨站请求默认拒绝，除非 Origin 列入 `GP_BOARD_ORIGINS`。非公开 POST 在读取/解析 body 之前先鉴权；`Content-Type` 非 `application/json` 时 415；`Content-Length` 非法 400；超 1 MiB 直接 413 并关闭连接；JSON 根非对象 400。内部字段 `__created_by_role` / `__created_by_fp` 由服务端剥离后重填，客户端无法伪造。`state.json` 顶层不是对象时按损坏处理并恢复为空状态/备份（H-06）。

**角色矩阵（`_role_allows` 与 `_POST_ROUTE_CLASSES`）**：

| 角色 | 来源 | 读 | 写 |
| --- | --- | --- | --- |
| `admin` | `GP_BOARD_TOKEN_MAP.admin` 或旧 `GP_BOARD_TOKEN(S)` | `/api/health` 完整字段（含 `build`、`legacyAdminActive` 等）、`/api/board` 全量、`/` HTML 看板 | 全部 POST 路由（管理面 + task + member + `/api/pair/code`） |
| `operator` | `/api/pair` 兑换的设备令牌（或显式开启的旧静态派生令牌） | `/api/health`、`/api/board` 全板快照 | 仅 `/api/create`（限制 agent 模式、32-hex `task_id`、限额 6 次/分钟、30 次/小时、活跃 ≤20）与 `/api/say`（仅可对 `created_by_role=operator` 的任务发言——同板所有 operator 设备视为同一操作员，不按设备指纹细分归属；按令牌指纹限速默认 20 次/分钟、120 次/小时，`GP_BOARD_OP_SAY_MIN` / `GP_BOARD_OP_SAY_HOUR` 可调） |
| `viewer` | `/api/pair` 兑换的设备令牌 | `/api/health`、`/api/board` | 无 |
| `machine` | `GP_BOARD_TOKEN_MAP` 非 admin 键 | 仅本机 `tasks/machines/events` 与 `/api/health` 本机最小面 | task 路由（任务 `machine` 非空且等于绑定机，否则 403）、member 路由；admin 路由一律 403 `admin-only` |

POST 路由分类（I11，启动时校验互斥，未分类路由 500）：
- `public`：`/api/pair`（配对码兑换，按来源 IP 5 次/分钟限速）
- `admin`：`/api/alias`、`/api/forget-machine`、`/api/seed`、`/api/create`、`/api/take`、`/api/untake`、`/api/prune`、`/api/revoke`、`/api/pair/code`
- `task`：`/api/claim`、`/api/mark`、`/api/beat`、`/api/release`、`/api/attach`
- `member`：`/api/caps`、`/api/metrics`、`/api/say`、`/api/seen`

GET：`/api/health`（无 token 只回 `{ok:true}`；admin 完整字段；machine/viewer/operator 最小面）；`/api/board`（需 token；机器绑定 token 强制本机切片，`?machine=` 仅作过滤不是鉴权）；`/` 与 `/index.html`（admin 的 HTML 看板，输出经 `redact_obj` 脱敏的快照）。配对细节见 `docs/api-contract.md` 与 `docs/pairing-protocol-v2.md`。

**配对与设备令牌**：`POST /api/pair/code` 生成 6 位 Crockford Base32 一次性码（TTL `GP_BOARD_PAIR_TTL_SEC` 默认 120 秒、最多 5 个活跃码、按 IP 5 次/分钟）；未消费码随 `state.pair_codes` 持久化，重启后 TTL 内仍可兑换。`POST /api/pair` 消费码并返回 `token`（256 位随机数的 base64url 无填充）、`device_id`（`dev-<16 hex>`）、角色等；服务端只保存 token 的 SHA-256，设备记录含 `expires_at`（默认 `GP_BOARD_DEVICE_TTL_SEC=604800` 秒即 7 天）与 `admin_fp`（以设备令牌为键对 admin 指纹做 HMAC），admin 轮换/移除后旧设备令牌 fail-closed 失效；`POST /api/revoke` 单设备吊销。旧版 HMAC 静态派生应用令牌默认关闭，仅 `GP_BOARD_LEGACY_APP_TOKENS=1` 时启用并告警。
**Solo 板子**：仅 `GET /api/health`、`GET /api/board`、`POST /api/create|claim|take|untake|attach|mark|beat|release|caps|metrics|say|seen`，随机 token 精确比较（`x-board-token` 或兼容 `Authorization: Bearer`），无角色/配对/admin 管理面；`GET /api/board` 返回顶层 `boardId` 与 `server:{version, build:'solo'}`，`boardId` 持久化在 `solo-board.json` 顶层（重启后保持，仅缺失/非法/损坏时重新生成）；快照脱敏覆盖嵌套 `caps`（含 `mode:'maint'` 的嵌套对象）与 maint 票据（H-05/H-06）。

**状态码与错误口径**：非 2xx 响应 `{error, hint?}`；401 表示未认证/令牌失效（App 应清除凭据重新配对）；403 表示已认证但无权（不清凭据）。`error=` 是接口级短错误码，任务运行时错误看 `task.reason` 与 `note` 中的 `reason=` / `error=`；面板和脚本不要互混三层语义（详见 `docs/api-contract.md` §6–§7）。

## 6. 状态与持久化

| 数据 | 位置（默认 / 可配） | 写入方式与保留 | 备注 |
| --- | --- | --- | --- |
| 作业板状态 | `tools/board_server.py --state <path>`；默认 `<repo>/_board/state.json` | `STATE_LOCK` 下临时文件 + `fsync` + `os.replace`；唯一临时名 + 最多 5 次重试；同步写与延迟写共享锁；`@_atomic_mutation` 写失败回滚内存 | 顶层键：`updated`、`boardId`、`tasks`、`machines`、`events`、`devices`、`pair_codes`；损坏文件改名为 `state.json.corrupt.<ts>` 并保留最近 5 份；`boardId` 合法值永不轮换，写盘失败仅 stderr 且暂留内存；旧 `running` 任务恢复时用 `GP_BOARD_RECOVERY_LEASE_GRACE_SEC`（默认 30 秒）兜底租约 |
| Solo 板子状态 | `~/.dsh/dsh-team/solo-board.json`（或 `DSH_TEAM_STATE_DIR` 下） | 每次写盘 `tmp + rename`，Windows 瞬时锁错误按 `[20,50,100]ms` 退避重试 | 任务记录重启不丢；顶层 `boardId`（`board-<32 hex>`）随机生成并随状态持久化，合法值重启/升级后保持不变（H-05） |
| Host 第二层配置 | `~/.dsh/dsh-team/config.json` | 临时文件 + rename，写入时 `0o600` | 保存 token 等敏感配置，属本机用户目录权限边界；不在仓库/日志中 |
| Host 探测 pin 与派工恢复 | `~/.dsh/dsh-team/board-url.json`、`pending-attach-*.json`、`dispatch-journal-*.json` 等 | `state-file.mjs` 跨进程锁 + 原子写 | 板子地址自动探测结果 pin；删除 `board-url.json` 或设 `DSH_TEAM_BOARD_REPIN=1` 重新探测 |
| Worker 预算/审批 | `%LOCALAPPDATA%\dsh-job-worker\agent-budget.json`、`agent-approvals.json`（非 Windows 在 `~/.dsh-job-worker`；可由 `worker.stateDir` 覆盖） | 原子写 + Windows 重试 + `.tmp` 清理 | 预算按 UTC 日；审批最多 200 条、TTL 24 小时、旧 64-bit 指纹仅前缀兼容一次 |
| Worker journal/outbox | `<stateDir>/journal/w-*.json` 与 `journal/payloads/<key>/outbox-*.json`（`stateDir` 默认同上） | `worker-journal.js`：按 `(machine, workerId)` 隔离、`withFileLock` 互斥、tmp+rename 原子写并做 Windows 瞬时错误退避、目录 0700/文件 0600 best-effort；TTL 默认 24 小时、单 payload 默认 ≤64 KiB、最多 500 条、每 10 分钟清理；损坏 JSON 隔离为 `*.corrupt-<ts>` | claims 仅元数据，结果正文为已脱敏 payload；不存 goal 原文/env/board token/maint_ticket；不可写时降级内存并告警，不静默丢；维护票据只在内存，重启后的补写缺口见 `F-01` |
| 维护 nonce 与重启/升级日志 | `<stateDir>/maint-used-nonces.json`、`restart-*.log`；日志兜底 `%TEMP%\dsh-maint-restart.log` | 原子写；nonce FIFO 最多 1000 条；重启日志只保留最近 30 个 | 票据一次性，nonce 防重放；日志脱敏 |
| 维护 payload 落盘 | `worker.maintenanceOutDir/<machine>/<taskId>-<verb>.json`（可选） | UTF-8 无 BOM；路径 slug 净化防穿越；失败不致命 | 只读动词摘要/写动词结果；`artifact` 路径回到板子前脱敏 |
| 维护密钥 | Host 默认 `~/.dsh/maint/maint-key.json`（可配 `maintAuthKeyFile`）；worker 配置 `maintAuthPublicKeys` | `ensureMaintKeyPair` 生成 Ed25519；私钥不出 Host；`--out` 写入 0600 | 面板「复制主控公钥」只显示公钥与指纹 |
| 安装清单 | 插件安装目录 `install-manifest.json` | 安装脚本写入；运行时只读抽样校验；自愈仅在自检通过后补缺失，不覆盖版本不符文件 | doctor/启动日志告警「混合树」；不在仓库跟踪（`.gitignore` 忽略） |
| 能力/身份 | `~/.dsh-board/identity.json`（`board_assess` 写入，可经配置/环境覆盖） | 原子写 | 供本机评估与板子机器能力上报 |
| 板子设备/配对 | 在 `state.json` 的 `devices` / `pair_codes` 内 | 与任务写同一原子路径 | 设备 token 仅存 SHA-256；`pair_codes` 含过期/已用记录并定期清理 |
| 审计证据与发布证据 | `docs/audit-<ver>/`、发布归档目录（仓库外） | 由 `scripts/audit-collect.mjs`、tester/audit 角色写入；不得混入运行日志/真实凭据 | 当前 `check-release-audit --strict` 读取 `docs/audit-<ver>/summary.md` 的 D 矩阵与 `counterproof/summary.json`；证据卫生见威胁模型 §4 |

**版本常量（6 处，MR-01）**：`package.json`、`lib/worker/version.js`（`VERSION`）、`lib/client.js`（`CLIENT_VERSION`）、`CHANGELOG.md` 首标题、`tools/board_server.py`（`SERVER_VERSION`）、`lib/solo-board.mjs`（`SOLO_SERVER_VERSION` 回退常量）由 MR-01 校验一致；其中 `scripts/check-text.mjs` 只校验前 4 处，不能把 6 处同步归给 `check-text`。板子 `server.version` 启动期优先读相邻 `package.json`，单文件扁平部署回退 `SERVER_VERSION`；solo 板优先读相邻 `package.json`，失败回退 `SOLO_SERVER_VERSION`；Python 板 `server.build` 是对实际运行 `board_server.py` 字节做 SHA-256 的前 12 位 hex，solo 的 `server.build` 固定为 `'solo'`。

## 7. 安全边界（概要）

| 边界 | 控制 | 说明 / 局限 |
| --- | --- | --- |
| 浏览器 → DSH Host | `uiGuard`（回环 Host/peer、Origin 同源、`x-dsh-team-ui: 1`、`application/json`、写路由需每进程 `x-board-ui-session`、GET 不得到写路由） | 防跨站/DNS rebinding/远端浏览器滥用；同用户本机进程可读 `/session`，不构成进程级隔离 |
| Host / Worker → 板子 | `x-board-token`（admin / 机器绑定 / 设备令牌）或兼容 `Authorization: Bearer`、角色矩阵、任务归属校验、HTTPS 由外部反代提供（板子自身明文 HTTP） | LAN 明文 HTTP 是可嗅探面（Bearer 回退不改变这一点）；仅在受信内网使用，或前置 TLS 反代并正确覆写 X-Forwarded-For；admin token 永不下发给 App，配对只发 operator/viewer |
| Worker exec | 绝对 `.ps1`、realpath 目录边界 allowlist、`execCwdRoot`、审批模式、默认禁内联、超时/进程树清理、env 白名单、输出限流与脱敏 | 白名单脚本自身是任意代码执行权限；allowlist 目录不可写成盘根；`approvalMode: auto`/`execAutoAllowlist` 是显式风险选择 |
| Worker agent | `agentEnabled` 默认关、`agentAllowlist`、提示词门禁、preset/工具限制、cwd 根、预算、`confirm` 审批（128-bit 指纹绑定 model/provider）、`WORKER_SESSION_DENY` + `tools.restrict`，restrict 不可用则 drain | agent 会话不是沙箱；`approvalMode auto` 会跳过审批；默认只读工具面，写文件须改用受控 exec |
| Worker maint | 只读动词固定表与参数校验；写动词本地公钥信任锚 + `maintenanceWriteEnabled` + Ed25519 签名票据（绑 taskId/machine/verb/payloadHash/时间窗/nonce 一次性）+ 5 键 config-set + trustedPackages/sha256/128 MiB 上限 | `upgrade` 在解包前先做本地 `trustedPackages` 预检，拒绝 >128 MiB 与非普通文件；`restart` 脚本由真实 pwsh 解析校验且核对清单 sha256；`config-set` 拒绝相对 profileDir 并用文件锁串行化写入；`restart`/`upgrade` 子进程带超时并清理进程树；公钥安装与写开关是高度敏感的本机操作；`allowUntrustedPackages: true` 显式绕过白名单；私钥泄露需按密钥轮换流程处理 |
| 板子管理面 | admin-only 路由、机器 token 不能建单/占位、operator 只建受限 agent 任务、任务状态白名单、Terminal 不可逆、请求体/容量/频率限制、错误不回显堆栈与路径、输出脱敏 | 单一 admin token 被窃取等于全板控制；轮换 admin 会让设备令牌全部失效 |
| 共享盘 / 升级包 | 升级包只能在 `maintenancePkgDir` 选定、`sha256` 必须 64 位 hex 且与签名 payload / 本地 `trustedPackages` 匹配；拒绝 >128 MiB 与非普通文件；解包在内存校验后写入临时目录再原子替换；restart 脚本 sha256 对照 `install-manifest.json` | 共享盘可写者能替换包但若无本地白名单匹配仍被拒；`allowUntrustedPackages` 开启时该保护失效；安装清单自身与部署脚本完整性依赖主机/共享盘权限 |
| 浏览器 UI | 面板只走同源 Host 路由；不渲染任意 HTML（React 文本转义）；`pet.png` 扩展名白名单 + 文件魔数探测 MIME；`content-security` 由 DSH 宿主承担；链接 `rel="noopener noreferrer"` | 面板内展示的任务 `goal/note/answer` 是潜在不可信文本，虽按文本渲染仍需防社工诱导点击；外链仅升级指引中的 GitHub Releases |
| 日志 / 审计 | `maskText` / `sanitizeTraceLine` / 板子 `redact` / `redact_obj` / 面板 failureHint 诊断；错误只回 ref；脚本脱敏扫描（20 条内置规则 + 外部规则） | 不能承诺「全仓零明文」；git 历史、归档证据、发布外材料需单独范围审计；详见威胁模型 |

更完整的资产清单、攻击树、残余风险与「未验证/待验收」项见 [threat-model.md](threat-model.md)。

## 8. 部署、升级与回滚拓扑

### 8.1 安装形态

1. **npm / 插件市场在线安装**（推荐给普通用户）：DSH 原生插件管理安装 `@wfcj/dsh-job-board@<version>`；更新走 DSH 原生插件详情/市场；面板更新指引只给出官方路径与命令模板，不自动执行安装。
2. **`file:` / 本地开发安装**：profile 里 pnpm 得到的是普通复制副本（非软链）；客户端 `lib/client.js` 改完刷新页面即可，服务端 `lib/index.js` / `lib/worker/*` 改完必须重启 DSH。以 `file:` / 本地 `.tgz` 安装的副本在 DSH 原生详情页不显示在线更新区。
3. **离线 / 共享盘升级（worker 维护通道）**：包放在 `worker.maintenancePkgDir`，副机本地配置 `trustedPackages`；`upgrade` 写动词验签+哈希后由重启助手替换插件目录（旧目录备份、失败回滚、重启并复核版本/清单）；也可在副机本地运行 `scripts/deploy/upgrade-worker.ps1`（原子 stage → manifest → `.bak-<ts>` → 换名 → 复核 → 失败回滚并拉起 DSH）。
4. **板子服务部署**：主控机运行 `tools/board_server.py --bind 127.0.0.1 --port 8965 --state <state.json>`（或由 `scripts/install-board.ps1` 注册/重启/自检）；配置 `GP_BOARD_TOKEN_MAP`（或 `GP_BOARD_TOKEN`）、`GP_BOARD_NAME`、`GP_BOARD_TRUSTED_PROXIES`、`GP_BOARD_ORIGINS` 等环境变量；`--bind 0.0.0.0` 时启动打印明文 HTTP 告警。
5. **插件加载**：`cordis.patch.yml` 在包内以 `- insert:` 插入 `id: team` 行并声明 `inject: ['webServer','tools','agentLoop','sessions']`；profile 的 patch 按 `- id: team` 覆盖 `config`（整块替换语义，不是深合并）。安装完整性异常（混合树）由 `install-manifest.json` 抽样校验并在 doctor/启动日志告警。

### 8.2 发布门禁与证据链（与代码一致）

- **本地 / CI 门禁**（`package.json`）：`npm run gate` 顺序为 `check-identifiers --require-rules` → `check-text --require-git` → `plugcheck` → `check-ui-post-headers` → `check-invariants` → `check-maintenance-rules` → `client-render-smoke` → `deploy/check-deploy-defaults` → `npm test`（全量测试）→ `check-release-audit --strict` → `pack-check --require-rules`（PR #14 GATE-ORDER：先测试、再严格审计、最后打包严格校验）。`prepublishOnly` 顺序为 `check-identifiers --require-rules` → `check-text --require-git` → `npm run gate`（内含上述顺序的测试、严格审计与 pack-check）→ 顶层 `check-release-audit --strict` → `check-deploy-defaults --require-share` → `npm run smoke` → 顶层 `pack-check --require-rules`；即先嵌套 `gate`，再做顶层严格审计与其余强校验。
- **check-identifiers / pack-check**：默认并入 `scripts/worker/secret-patterns.mjs` 的 20 条内置凭证规则；`--require-rules` 要求存在真实外部规则（环境变量 `DSH_INTERNAL_IDENTIFIERS` 或本地未入库 `.internal-identifiers.local.json`），缺失即失败；`pack-check --require-rules` 以 `git ls-files` 的 tracked 文件为期望集合，校验实际 `npm pack` 解包后的文件清单/禁止路径/规则扫描。
- **check-release-audit --strict**：要求 `docs/audit-<version>/summary.md` 与 `counterproof/summary.json` 存在、`verdict === 'PASS'`、D 矩阵无 `UNKNOWN`、`BLOCKED` 行有实质备注、`freshly_executed > 0 && carried_over === 0`（或逐行 `fresh_for` 全为当前版本）；严格模式禁止 `DSH_SKIP_RELEASE_AUDIT=1`；仅当 `carried_over > 0` 且存在版本绑定、字段齐全的 `counterproof/release-waiver.json`（具体 `D1..D8` 行号、无重复、数量恰等于 `carried_over`、含 `approver/approved_at/reason/approval_ref`）时输出 `PASS_WITH_WAIVER`；非严格模式只给 WARN 并明示不可用于正式发布。`docs/audit-2.10.3/` 与 `docs/audit-2.10.4/` 已跟踪存在且作为历史归档不追溯改写；当前 main 增量（含 PR #13～#26）尚未形成新的正式版本发布归档，本文不声称当前候选已通过 strict 审计、跨物理机 D1–D8 或已发版，发布门结论以独立审计证据和发布归档为准。
- **公开发布闭环**：`npm publish` 后运行 `npm run verify:public -- --version <ver>`（脚本 `scripts/check-public-channels.mjs`）校验 GitHub Tag/Release、npm Registry/Tarball 与本地 `npm pack` 一致性（按解包条目内容摘要比较，不只看压缩字节）、awesome-dsh-plugin 目录上新；URL 只允许 HTTPS（测试夹具的 loopback 例外）。响应体上限为 JSON **64 MiB**（B1-A 因公开目录增长从 16 MiB 提高，仍保持有界内存保护）/ 文本 **8 MiB** / tarball **64 MiB**；**单次 HTTP 请求默认 15 秒超时（含 tarball 下载）**，由 `AbortController` 中止挂起流并取消响应体（H-10）。本地子进程超时独立设置：`git` 30 秒、`npm pack` 60 秒（Windows 走 `cmd /d /c npm.cmd`）。`--wait-market <秒>` 为有界等待，重试退避从 2 秒起指数增长、封顶 30 秒且不超过剩余等待时间。发布门 workflow（`.github/workflows/public-release-gate.yml`，`permissions: contents: read`、`timeout-minutes: 15`，release published / workflow_dispatch / 每日 04:00 UTC）**直接执行仓库脚本** `scripts/check-public-channels.mjs`，不把脚本复制到临时目录执行；PUB-07 覆盖 64 MiB 边界，PUB-08/PUB-09 守卫直接执行仓库脚本与关键参数完整、拒绝旧式临时副本；`plugcheck.yml` 同为只读权限、`timeout-minutes: 20`，工作流版本解析同时接受 `-prerelease`/`+build` 语义化后缀。三渠道任一 FAIL 或未执行即「未闭环」；`TODO-2104-06` 的工具 64 MiB 上限与离线测试已完成，但真实公网三渠道 `verify:public` 留待下次正式发版后由发布门执行，当前仍 OPEN，不计 PASS。
- **证据与豁免**：`scripts/audit-collect.mjs` 生成 `docs/audit-<ver>/` 骨架（scope/coverage/commands/negative/counterproof）；采集器 git 调用 64 MiB 缓冲，git 失败抛错，内部标识规则加载失败直接退出。证据目录不得包含真实 profile 备份、token/Auth 原文、个人目录/内网地址等；历史 `docs/audit-*`、`docs/version-library/**` 是受保护证据/资料库，不在普通文档任务中修改。豁免四元组（批准人、原因、范围、到期/下一版本重新审批）与发布授权以 `docs/release-work-instruction.md`、`docs/maintenance-rules.md` 及最新用户批准为准。
- **回归登记与测试账本**：`test/required-cases.json` 是命名用例与回归登记的真相源，本文不冻结易漂移的测试总数；MR-10 由 `scripts/check-maintenance-rules.mjs` 校验 `test/worker/*.test.mjs` 全部登记（当前基线 126 个测试文件全登记）。v2.10.3 的 H-01..H-10 回归在 `test/worker/v2103-allfix-regressions.test.mjs` 等对应文件、UI 侧 U-01..U-04 在 `test/worker/ui-consolidated-v2103.test.mjs`；v2.10.4 的 B1-A～D、租约/故障矩阵与 v2.10.5 的 PR #23～#26 回归同样登记在 `test/required-cases.json`，各轮实际通过、失败、skip 与告警数只以独立 tester 最新原始日志为准，不把 skip/WARN 计为 PASS。源码仓库测试账本不随 npm 包分发。

### 8.3 升级与回滚路径

- **升级**：在线（DSH 原生插件管理/CLI）→ 重启 DSH；离线/共享盘（`upgrade-worker.ps1` 或 maint `upgrade`）→ 重启并检查 `/api/board/ui/doctor` 的 `version` 与 `installedVersion` 是否一致、安装清单是否告警；板子升级需重启 `board_server.py` 并用 `server.build` / `server.version` 或 admin `/api/health` 的 `build` 确认运行的是新进程。
- **回滚**：npm 安装回滚到上一版本后重启；`file:` 开发副本用 Git 上一 tag 重新复制 `lib/`；离线安装保留 `<插件目录>.bak-<时间戳>`，停 DSH 后回拷或使用部署脚本回滚；`cordis.patch.yml` 修改前备份 `.bak-*`，回滚即恢复备份后重启；任务层使用面板重派/打回或 `board_retry`，没有自动 requeue 的 `worker_control` 动作；板子状态可回退到备份的 `state.json`（需停板子服务并保证单实例写入，`boardId` 随备份内容保留）。
- **不变量**：同一 `state.json` 单机单实例写；同一任务同一时刻只有一个 holder 执行；终态不可被普通 mark 逆转；维护票据一次性且绑定任务；升级包与重启脚本需哈希核对；回滚动作要留痕（board_say/审计记录）。

## 9. 与其它文档的关系

- [threat-model.md](threat-model.md)：资产、信任边界、攻击面与已知残余风险。
- [adr/README.md](adr/README.md)：ADR-001～ADR-008 决策记录。
- [../operator-playbook.md](../operator-playbook.md)：面向运维的日常操作、错误码、维护通道与回滚步骤。
- [../api-contract.md](../api-contract.md)、[../pairing-protocol-v2.md](../pairing-protocol-v2.md)：HTTP 字段口径与配对协议。
- [../release-work-instruction.md](../release-work-instruction.md)、[../maintenance-rules.md](../maintenance-rules.md)：发版作业与 MR-01～MR-10 机械门禁。
- [../ui-guidelines.md](../ui-guidelines.md)：面板 UI/无障碍规范与验收清单（含当前未验证项）。
