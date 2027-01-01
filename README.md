# dsh-job-board

[![plugcheck](https://github.com/shaot92-del/dsh-job-board/actions/workflows/plugcheck.yml/badge.svg)](https://github.com/shaot92-del/dsh-job-board/actions/workflows/plugcheck.yml)
[![declauded](https://raw.githubusercontent.com/delip/declauded/main/declauded.svg)](https://github.com/delip/declauded)

把「多机调度台」接进 DSH 的单包插件。一个包装齐四件事：

1. **14 个 `board_*` 工具** —— agent 能查板、建单、认领、续租、交付、打回、播报、派工、上报能力。
2. **4 个 `sh_*` 工具** —— `sh_run` / `sh_read` / `sh_write` / `sh_list`。副机 worker 会话默认没有
   pwsh / read / write，这四个把能力补上（这是从 dsh-shell 合并进来的部分）。
3. **GUI 面板** —— 侧栏「多机调度台」：任务表（筛选/搜索/展开详情/认领/交付/打回）、机器能力卡、
   一行派工、桌宠状态卡（可拖动、可拿捏尺寸）。
4. **Host 路由 + 内置 Worker（单包双角色）** —— `/api/board/ui/*`（浏览器不直接跨网访问板子服务），以及内置于同包的副机 worker（`workerMode: 'on'` 认领 → 执行 → 回写；不依赖外部 hub 或独立 worker 包）。

## 最近更新（v2.10.7）

### 兼容性、安全加固与发版收口
- **DSH 0.4.0 `ctx.agents.create` 兼容适配（PR #34，`54bcd96` + `cd50171` / merge `fc30565`）**：`lib/worker/agent-runner.js` 在 DSH 0.4.0+ 优先走 `ctx.agents.create`（经 `ctx.agentPresets.resolve/mount` 落实 worker preset，取消带 `cause`）。新增 DSH040-01～DSH040-10 行为回归（`test/worker/agent-host-dsh040.test.mjs`、`test/worker/index.test.mjs`）。
- **DSH 0.3.x 回退与动态服务获取**：保留 DSH 0.3.x `ctx.agentLoop.createAgent` 回退；`agents` / `agentLoop` / `agentPresets` / `sessions` 服务每次调用现查（动态获取，晚注册/被替换后自动切到优先路径）；运行期 `agent/error` 载荷归因到对应会话，报 `agent-error` 不伪装 `done`。
- **worker 工具限制 fail-closed 安全加固（PR #34）**：DSH 0.4.0 下 `tools.restrict({ deny })` 只过滤继承层，`lib/index.js` 因此不再把 `board_*` 写工具注册进 worker 会话的 own 层，由 `WORKER_SESSION_DENY` 遮掉全部写/控制工具。
- **worker 限制失效兜底（`WORKER_TOOL_RESTRICT_FAILED`）**：`lib/worker/index.js` 在 `actx/tools` 缺失、`tools.restrict` 不可用或返回非函数、preset 未配置/不可用时标记限制失效、尽力取消并以 `WORKER_TOOL_RESTRICT_FAILED` 否决 worker 会话创建，绝不留下未受限制的会话。
- **发版与文档同步**：同步 6 处版本常量与 `docs/operator-playbook.md` 版本基线/安装示例至 `2.10.7`。
- **审计留档与书面豁免边界**：新增 `docs/audit-2.10.7/` 审计留档及经人类维护者本人提前书面批准的 D1–D8 多机真机矩阵豁免（`approval_ref=human-approval-20270101-v2107-waiver`；`PASS_WITH_WAIVER` ≠ 无豁免 PASS / ≠ 真机 PASS / ≠ 发布授权；D9–D12、A1 未纳入豁免且保持 `NOT_RUN`）。

> 验证口径与兼容范围：PR #34 阶段的独立 tester 复验记录为 1150 tests / 1146 pass / 4 skip（skip 不计 PASS），不等同于 v2.10.7 最终候选 HEAD 的默认档 `npm run gate` 整链结果；最终整链由独立 Agy Orchestrator tester 实跑，结果以外部状态卡/发布交接单为准。本版不宣称已完成 DSH 0.4.0 真机在线派工 E2E / D3–D6 或 D1–D8 多机真机矩阵 PASS：DSH 0.4.0 真机在线派工 E2E / D3–D6 为 `PENDING`，待 v2.10.7 发布并升级从机后立即真机复测闭环；D1–D8 已按 v2.10.7 书面 waiver 豁免；发布后公网三渠道 `verify:public` 以发布门实跑记录为准。

**升级说明**：从 v2.10.6 及更早版本升级时，npm / 插件市场在线安装的副本直接在 DSH 原生「插件管理 → 插件详情 / 插件市场」点击更新并重启 DSH；以 `file:` 或本地 `.tgz` 安装的副本请改用 npm 在线安装或按官方离线包流程重新安装后重启 DSH。若从更早版本跨越升级，请先按 [运维手册 §6.2](docs/operator-playbook.md) 核对异构 Worker 协议与严格模式配置。

详情见 [完整更新日志](https://github.com/shaot92-del/dsh-job-board/blob/main/CHANGELOG.md) 与 [GitHub Release v2.10.7](https://github.com/shaot92-del/dsh-job-board/releases/tag/v2.10.7)。

## 架构

浏览器只负责建单和展示，经 Host 路由代理访问看板；各副机内置 worker 直接向看板认领、执行并回写终态：

```
面板 ──/api/board/ui/*（uiGuard）──▶ Host 插件 ──x-board-token / Bearer──▶ 板子（board_server.py / solo-board）
board_dispatch / board_* 工具 ─────▶ Host 插件 ──POST /api/create {dispatch:'auto'}──▶ 板子（queued）
                                                                                         │
副机内置 worker（workerMode: 'on'）轮询 GET /api/board：                                   │
  1) POST /api/claim   {task_id, machine, holder} ← 原子认领，holder 归属防双执行 ◀──────┘
  2) 本机执行 exec（白名单脚本）/ agent（DSH 会话）/ maint（只读动词或签名写动词）
  3) POST /api/beat    定期续租 + 进度回传
  4) POST /api/mark    回写终态（done / failed / blocked）与 note / result / artifact / reason
```

机器能力由 worker / 插件经 `POST /api/caps` 上报（`caps.models` 为本机模型探测/声明清单，`caps.agentModels` 为 agent 通道在线模型清单，两者互相隔离），`board_options` 与面板直接读取看板快照；Host 的 `autoDispatch` 仅作兼容键保留，任务由各机内置 worker 拉取认领。Python 主机板与 Solo 本机板的 `GET /api/board` 顶层都返回稳定的 `boardId` 与 `server: { version, build }`：Python 板的 `build` 是运行文件前 12 位 SHA-256，Solo 板的 `build` 固定为 `"solo"`、`version` 优先读相邻 `package.json` 并回退到同步常量，供客户端识别板子实例与运行版本。两种板子都接受 `x-board-token` 或 `Authorization: Bearer`（两者同时存在时以 `x-board-token` 为准；Bearer 不改变明文 HTTP 的传输风险）。

模块边界、状态与持久化、HTTP 路由分层、安全边界与部署/升级/回滚拓扑见 [docs/architecture/architecture.md](docs/architecture/architecture.md)；资产、信任边界、攻击面与残余风险见 [docs/architecture/threat-model.md](docs/architecture/threat-model.md)；关键决策见 [ADR 索引](docs/architecture/adr/README.md)。

## 装

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"

# 本地开发版（改成你自己的仓库路径，别照抄）
& $dsh plugin --profile desktop add 'file:<你的仓库路径>'

# 从 GitHub（装别人的/你自己的这份）
& $dsh plugin --profile desktop add 'github:shaot92-del/dsh-job-board'

# 从 npm（包名带 scope；版本号以 `npm view @wfcj/dsh-job-board version` 为准）
& $dsh plugin --profile desktop add '@wfcj/dsh-job-board@<version>'
```

> 提示：npm `latest` 可能滞后于仓库；安装前先跑 `npm view @wfcj/dsh-job-board version`（或 `npm view @wfcj/dsh-job-board versions --json`）核对，不要照抄文档里的旧版本段；离线环境可用 `.tgz` 或 GitHub 渠道。

**已经装过旧版（unscoped `dsh-job-board`）的，先移除再装**，否则两份代码会同时注册同一批
patch / 工具 / 路由，热重载会报 duplicate route 或让客户端面板起不来：

```powershell
& $dsh plugin --profile desktop remove dsh-job-board
# 然后检查 profile 的 package.json：dsh.profile.bundles 里应已无 "dsh-job-board"（有则删掉），
# dependencies 里也不应再有 dsh-job-board；node_modules\dsh-job-board 若仍存在也一并删掉
& $dsh plugin --profile desktop add '@wfcj/dsh-job-board'
```

装完确认 profile 的 `package.json` 里 `dsh.profile.bundles` 有 `@wfcj/dsh-job-board` 这一行
（现在所有安装方式都以 package.json 的 scoped 包名为准），
然后重启 DSH（Host 半边改动只有重启才生效；只改 `lib/client.js` 的话刷新页面即可）。

> 要接入别人已经在跑的板子，不用手改 YAML：
> `pwsh -File scripts\set-team-config.ps1 -Profile desktop -BoardUrl 'http://<主机>:8965' -Token '<token>' -Machine '<本机名>' -Role observer`
> （写前自动备份，写后复核；`-List` 只看不写。）

> **板子有两种，按场景选。**
>
> - **单机 / 第一次用**：零配置会自动在 `127.0.0.1` 上起一个随包最小板子
>   （`lib/solo-board.mjs`，Node 实现、随机 token、只本机可访问），不需要 Python、不需要手填 token。
> - **多机团队**：用随包的 `tools/board_server.py`（Python 3）。启动前设置 `GP_BOARD_TOKEN`，
>   或直接用 `scripts/install-board.ps1` 部署 + 重启 + 自检；再把 `boardUrl` / `token` 指向它。
>
> 多机板子需支持 `/api/take`（原子占位）与 `/api/untake`（放回）；如需关闭自动派发兼容开关，保持 `autoDispatch: false` 即可。

> **运行要求**：Node.js `>= 22`（`package.json` 的 `engines`）。插件本体依赖 DSH 的 `webServer` / `tools`；agent 模式另需宿主提供 `agentLoop` 与 `sessions`（0.2.2+），缺失时 exec 仍可用，agent 任务会以 `agent-unavailable` 失败。

## 工具

| 工具 | 干什么 |
|---|---|
| `board_status` | 总览：待办/进行/完成/打回计数、机器在线、最近事件 |
| `board_list` | 列任务，可按 `status` / `machine` 过滤；默认取全量 |
| `board_claim` | 认领（挂到配置的 `machine` 名下） |
| `board_beat` | 续租 + 写进度备注 |
| `board_done` | 交付（可带 `artifact`） |
| `board_fail` | 打回（`blocked`）/ 失败（`failed`），必须写原因 |
| `board_say` | 往事件流播报一句 |
| `board_dispatch` | 选机 + 建单（`dryRun` 只预览），建单带 `dispatch:'auto'` 由副机内置 worker 认领。**goal 必须 ≤ 300 字**（超限直接拒绝）。`mode: 'maint'` 走维护通道：只读 `version`/`status`/`config`/`logs`；写动词 `upgrade`/`config-set`/`restart`/`approve` **必须带 `ticket` 参数**（签名一次性授权，见 `scripts/maint-ticket.mjs`） |
| `board_options` | 列在线机器的模型清单（派工选机 + 选模型用） |
| `board_retry` | 重派失败/打回的任务（复制原 goal/machine/mode/model/workspace） |
| `board_attach` | 把远程任务号绑到板子任务，状态转 running |
| `board_caps` | 看某台机器上报的配置清单 |
| `board_assess` | 本机工作能力评估（写 `~/.dsh-board/identity.json` 并上报板子） |
| `board_metrics` | 各机器实时指标（内存/CPU/磁盘/运行时长） |
| `sh_run` | 执行命令（Windows 仅用 pwsh 7，不回退 powershell 5.1）；输出按 `maxOutputBytes` 流式限流 |
| `sh_read` | 读文本文件 |
| `sh_write` | 写文本文件（UTF-8 无 BOM，自动建父目录） |
| `sh_list` | 列目录 |
| `worker_status` | （`workerMode: on` 才注册）本机 worker 状态：模式/并发/当前任务/计数/白名单/最近日志 |
| `worker_control` | （`workerMode: on` 才注册）drain（升级前不接新任务）/ resume / 手动触发一次轮询 / approve |

## 面板

侧栏「多机调度台」→ 主面板。数据走 Host 半边的 `/api/board/ui/*`。

> **安全边界提示**：面板写路由受 `uiGuard`（回环 + `x-dsh-team-ui` + `x-board-ui-session`）保护，防止跨站与远端浏览器滥用；在无宿主注入点时通过本机 `/api/board/ui/session` 引导，本机同用户进程与 DSH 宿主处于同一信任边界，不构成进程级鉴权隔离（详见 `docs/operator-playbook.md` 第 5 节）。

- 8 秒自动刷新；`A+` 调字号（16/18/20px，存 localStorage）
- 行可展开：状态/机器/更新时间/进度/产物；展开后可填产物路径与备注，直接「交付」或「打回」
- 机器卡：在线状态、能力徽章、内存/CPU/磁盘、最近上报时间
- 更新提示：有新版本时标题旁版本徽标（`↑ vX`）与横幅可打开「插件升级指引」面板（支持键盘 `Enter`/`Space` 展开、`Esc` 关闭并焦点回位）；只给出官方升级路径、CLI 命令复制与 GitHub Releases 链接，「重新检查更新」只触发 GET 自检，控制台不自动安装也不执行本机命令。无更新/离线时点击版本徽标立即显示「自检中…」与 `aria-busy`，仅真实 `/doctor` 成功且带 `checkedAt` 时显示「已自检 · HH:mm」（本地时间），离线/失败显示可重试提示；宿主提供 `pluginNavigation.openBundle` 时升级指引「方式一」额外显示「打开原生插件详情」按钮（旧宿主/无授权时不渲染并保留原文档路径）。真实 DSH GUI/读屏/多视口/主题/减少动效人工验收仍为 PENDING
- 自检（doctor）横幅：配置、板子连通性、安装清单、版本偏差、更新可用性等诊断；可达但含错误项时仍可收起，自检接口不可用时强制展开
- 桌宠：可拖、双击换尺寸（三档）、右键折叠成小条，`Enter`/`Space` 切换状态气泡、`Esc` 收起；浅色主题下气泡与状态芯片使用浅色样式（收起后的悬浮条保持深色）；立绘由 `/api/board/ui/pet.png` 提供（经扩展名白名单校验后按文件魔数探测 PNG/JPEG/WebP MIME）

主题、对比度、键盘/焦点/读屏、空态/离线/加载/错误反馈、窄屏布局与验收清单见 [docs/ui-guidelines.md](docs/ui-guidelines.md)。

## 配置

写在 profile 的 `cordis.patch.yml` 里按 id 覆盖：

```yaml
- id: team
  config:
    boardUrl: 'http://127.0.0.1:8965'
    machine: 'host'          # 仅内置 DESKTOP-*/DESKTOP2* → host，其余主机名原样小写上报；
                             # 副机请显式配 machine（或 DSH_MACHINE_HOSTNAMES / DSH_BOARD_MACHINE），避免与板上不一致。
    token: ''                # 板子开了 GP_BOARD_TOKEN 时填同一个值
    petImage: ''             # 留空=用随包立绘 assets/pet.png
    allowedRoots: []         # sh_* 只允许访问这些目录（realpath 比较）；空白名单默认拒绝，需 allowAllRoots: true 显式放行。
                             # 注意这是路径白名单，不是沙箱：命令内容本身不受限。
                             # 部署前请读 docs/operator-playbook.md 第 5 节「安全边界」与 §5.1
                             # 三套可照抄部署对照（自动放行 / 人工审批 / 低权限 OS 账户或容器隔离）。
    shellTimeoutMs: 120000
    maxOutputBytes: 200000   # sh_run 流式保留的上限，超出只保留前 N 字节并标 truncated
    autoDispatch: false      # 失效的旧兼容键：加载不报错、不再触发任何派工，也不会再告警建议打开；
    dispatchRole: owner      # 同上，旧 profile 兼容保留（不再表示派工角色）。任务由各机内置 worker（workerMode: 'on'）认领。
    workerMode: 'off'        # 单包双角色。off=只做 Host/面板（默认）；drain=起工具但暂不认领（升级窗口）；
                             # on=同一进程里再跑 worker：认领 → 执行 → 回写。
    maintenancePkgDir: ''    # 面板「安装更新」从哪里找最新的 wfcj-dsh-job-board-<ver>.tgz。
                             # 留空 = 不猜任何私盘，面板会提示「先配 maintenancePkgDir 或直接在副机跑 scripts/deploy/upgrade-worker.ps1」。
                             # 配了也可以再被 worker.maintenancePkgDir 兜底；建议同时配置 worker.trustedPackages 白名单。
```

> 说明：`workerMode: 'on'` 时，`worker.maintenanceEnabled` 默认 `true`（只读维护动词免签可用）；写动词还要副机侧显式打开写开关并安装主控公钥（`maintenanceWriteEnabled` 默认 `false`）。Host 顶层配置的 `maintenanceWriteEnabled` 同样默认 `false`。

### 副机模式

**最低 DSH 版本**：插件本体只依赖 `webServer`/`tools`；agent 模式另需 DSH 提供 `agentLoop` 与 `sessions`（0.2.2+）。缺这两个服务时 exec 路径仍可用，agent 任务会以 `agent-unavailable` 失败（服务在插件激活时读取一次，晚注册需重载插件）。

副机不再需要第二个插件包。同一行配置里打开 `workerMode: on`，并给出 worker 参数：

```yaml
- id: team
  config:
    boardUrl: 'http://<board-host>:8965'
    machine: 'worker-1'          # 身份键：用电脑名/固定名，不要用显示名
    token: '<board-token>'
    workerMode: 'on'
    worker:
      pollMs: 2000
      beatMs: 30000
      maxConcurrent: 1
      execCwd: 'C:/work'
      execCwdRoot: 'C:/work'        # 必填：允许执行脚本的工作根目录（留空默认 fail-closed 拒单）
      allowlist: []          # 空 = 不接任何 exec 任务（fail-closed）
      agentEnabled: false    # 默认只跑 exec；agent 需显式打开并配 preset/agentCwdRoot
      agentCwdRoot: 'C:/Users/<你>/Documents'
      # 以下两键也可写在 worker 子块（包内 cordis.patch.yml 模板已含这两行）
      maintenanceEnabled: true      # 维护通道总开关（见下节）；默认开，只读动词免签、写动词另需本地写开关与签名票据
      maintenanceOutDir: ''         # 完整 payload 落盘目录，建议填共享盘（如 Z:/_maintenance）
      stateDir: ''                  # Worker 本地 journal/outbox、预算与审计状态目录；留空=用户级默认目录（%LOCALAPPDATA%/dsh-job-worker 或 ~/.dsh-job-worker）
      journalEnabled: true          # 终态结果持久 outbox + 重启补写；关闭后断网/重启期间结果可能丢失（不推荐）
```

其他常用 `worker` 键（未写时取默认值，完整限制见 `lib/worker/config.js` 的 `CONFIG_LIMITS`）：`approvalMode: 'manual'`（exec 审批，`auto` 时仅 `execAutoAllowlist` 内脚本自动放行）、`allowInline: false`（默认拒绝内联命令）、`orphanPolicy: 'blocked'`（`ignore` 可跳过孤儿检查；`requeue` 仅兼容保留，对 agent 不再生效）、`agentApproval: 'confirm'`（`auto` 跳过人工审批）、`agentAllowlist`、`agentBudgetMaxPerDay: 20`、`agentTimeoutMs: 1800000`、`leaseMinutes: 10`、`logLimit: 200`、`workerId`（默认等于 `machine`；同机多 Worker 用它 + `stateDir` 隔离 journal）、`journalTtlMs: 86400000`、`journalMaxPayloadBytes: 65536`、`outboxBackoffMs: 1000`、`outboxMaxBackoffMs: 60000`、`journalCleanupMs: 600000`。

> **三套部署怎么选**：只跑受信管理员维护的固定脚本 → 可用「可信脚本自动放行」（`approvalMode: 'auto'` + `execAutoAllowlist`，其余仍 fail-closed）；需要逐条人工确认 →「人工审批」（`manual` allowlist + `agentApproval: 'confirm'`，由本机 `worker_control action=approve` 放行）；要限制被攻破后的爆炸半径 → 必须用「低权限 OS 账户 / 独立容器 / 独立 VM」隔离。`allowedRoots` 只约束 `sh_*` 的路径参数，`sh_run` 不是沙箱；`execAutoAllowlist`/`approvalMode` 是应用层闸门，不是沙箱；OS 账户/容器/VM 才是安全边界。三套完整可照抄 YAML 见 [运维手册 §5.1–§5.2](docs/operator-playbook.md)。

### 升级与行为约束

1. **`execCwdRoot` / `agentCwdRoot` 默认 fail-closed**：未配置时任务直接被拒（`cwd-root-unset` / `agent-cwd-unset`），不再回退用户主目录。请把允许的工作根目录写进 `worker.execCwdRoot`（如 `'C:/work'`）与 `worker.agentCwdRoot`（如 `'C:/Users/<你>/Documents'`）；仅在明确评估风险后才可通过 `worker.allowUnscopedCwd: true` 显式放开（`worker_status` 会持续告警）。
2. **内置 worker 直接认领（无 remote-agent 集成）**：`autoDispatch` / `dispatchRole` 仅作旧 profile 兼容键保留（加载不报错、不改变行为、不再告警建议打开），Host 不再派工；所有 `dispatch=auto` 任务均由副机内置 worker（`workerMode: 'on'`）直接认领并回写。若机器不接任务，请检查那台机器是否开启 `workerMode: 'on'` 且 `machine`/`boardUrl`/`token` 正确。
3. **worker 拉起的 agent 会话为只读工具集**：工具限制（`lib/worker/index.js` 的 `WORKER_SESSION_DENY`）拒绝 `worker_control`、`board_dispatch`、`board_claim`、`board_beat`、`board_done`、`board_fail`、`board_retry`、`board_attach`、`board_say`、`board_assess`、`sh_run`、`sh_write`，只留 `worker_status`、`board_status/list/options/caps/metrics`、`sh_read/sh_list`；若宿主的 `tools.restrict` 不可用或事件未挂到根上下文，worker 会停止认领新任务（fail-closed）。agent 任务需要写文件时请改用 exec 模式（白名单脚本）。
4. **审批指纹为 128 bit 并绑定 model/provider**：旧 64 bit 审批记录仍可按前缀兼容命中一次并自动升级重写；更换模型或 provider 后需重新审批。
5. **认领归属按 holder + `lease_epoch` fencing 校验，板端写身份不再有回环豁免**：认领只走看板 HTTP（`/api/claim` → `/api/beat` → `/api/mark`），`holder` 形如 `<machine>/<pid>-<rand>`，归属只认 `holder` 不认 `note`。新 Worker（v2.10.4+，`protocol: 2`）claim 后板端返回单调 `lease_epoch`，之后 `beat`（含进度）、`mark`、`release` 必须带当前 epoch；epoch 过期/缺失返回 `409 lease-epoch-stale` / `lease-epoch-required` 且不改状态，同 epoch 重复终态回写幂等（内容不同附 `ignoredChangedPayload` 诊断）。`mark`/`release` 必须带 `machine` 或 `holder`（`400 identity-required`），活跃任务不能用 `mark superseded` 直接作废（`409 task-active`，先 `release`）。`attach`/新 claim/接管会轮换 epoch 使旧持有者失效。旧 Worker 默认仍可 claim（holder-scoped 兼容），但**没有 fencing 保护**，Host `doctor` 会点名告警；全部副机升级后再用 `allowLegacyWorkers: false` / `minWorkerProtocol: 2`（Python 板 `GP_BOARD_ALLOW_LEGACY_WORKERS=0` / `GP_BOARD_MIN_WORKER_PROTOCOL=2`）切严格模式。混跑与滚动升级顺序见 [运维手册 §6.2](docs/operator-playbook.md)。
6. **Worker 本地 journal / outbox 与保守孤儿恢复**：v2.10.4 起 Worker 在 `stateDir/journal/` 下保存 claim/outbox 元数据与受限 payload（不存 goal 原文、凭据或环境变量；默认 TTL 24h、payload 64 KiB、最多 500 条，条目键防原型污染，损坏隔离并告警，磁盘不可写降级内存重试并告警；POSIX 0700/0600，Windows 用 `permissionModel: 'windows-acl-inheritance'` 显式说明 ACL 由 `stateDir` 决定）。claim 响应丢失/重启先向板端对账恢复；终态先入 outbox 再回写，断网按退避重试、重启续写、板端确认（含幂等）才删 payload；认证/权限/网关类 4xx 与 5xx 重试，仅协议级永久拒绝（epoch 过期、被接管、maint 票据失效、任务不存在/已有终态）记诊断并清理。**中断/过期/结果未知的 agent 任务默认标 `blocked`（`agent-stale-unknown`），不再自动重跑**；exec 标 `orphan-unknown` / `orphan-stale` 且不重放；带旧 `remote_id` 的跳过。人工核对结果与工作区后再显式重新派单。细节见 [运维手册 §6.3](docs/operator-playbook.md)。

**旧版迁移（曾安装独立 `dsh-job-worker` 包）**：旧 `dsh-job-worker` 的插件行由其包内 patch 插入，仅删 profile 行无效，必须二选一：
  1. `dsh plugin remove dsh-job-worker`（或从 `dsh.profile.bundles` 移除该包）；
  2. 在 profile patch 里给 `- id: dsh-job-worker` 加 `disabled: true`，并在启动日志确认没有第二个 worker。
  否则两个 worker 会同时认领同一块板的任务。
- agent 模式的预算/审批状态目录沿用 `%LOCALAPPDATA%\dsh-job-worker`（兼容旧版迁移，不丢已有审批与预算计数）。

### 维护通道

**用途与分层**：worker 开启后，内联命令默认 fail-closed（`inline-command-not-allowed`）、非白名单脚本默认被拒（`approval-required`）。维护通道将远程运维拆为**只读查询**（`version` / `status` / `config` / `logs`，默认放行、免签）与**受控写动作**（`upgrade` / `config-set` / `restart` / `approve`，默认关闭，须本地信任锚 + 签名一次性票据）。

```powershell
board_dispatch({ machine: 'worker-1', mode: 'maint', goal: 'version' })
board_dispatch({ machine: 'worker-1', mode: 'maint', goal: '{"verb":"logs","lines":80}' })
```

| 动词 | 回什么 |
|---|---|
| `version` | 插件版本、node 版本、平台、machine、workerMode、approvalMode、白名单条数、agent 开关 |
| `status` | worker 运行态：并发、当前任务、计数、最近错误、看板心跳年龄、孤儿恢复 |
| `config` | **生效配置**（白名单条目原样列出——它就是「远程为什么被拒」的答案）；token 类键永不出现，`boardUrl` 里的 userinfo、query **与 fragment** 里的 `token`/`key`/`secret`/`sig`/`auth` 类参数都打码（复合键名如 `x-board-token`/`X-Amz-Signature` 一样命中；不带凭证的地址原样输出） |
| `logs` | 日志环形缓冲尾部（行数 1..200，缺省 40） |

只读动词安全边界（仅限上述 4 个只读动词，因此免票、不走审批门）：

- **只读动词不 spawn 任何子进程**，不存在命令注入面；
- **不读任意路径**：信息源只有进程内 `config` / 日志环形缓冲 / `worker.status()`；
- 动词是代码里的冻结常量表（`MAINTENANCE_VERBS`），不从任务书取命令；
- 唯一入参是 `logs` 的行数（整数 1..200；`[50]`/`true`/`12.7`/`0x10` 一律拒，越界即拒）；
- 板子带宽有限（`note` 500 字 / `reasons` 5×120），所以配了 `maintenanceOutDir` 时完整 payload 另外落 `<dir>/<machine>/<taskId>-<verb>.json`（UTF-8 无 BOM），路径写进 `artifact`；不配就只回摘要。

写动作（`upgrade` / `config-set` / `restart` / `approve`）默认关闭，启用需满足以下安全约束：
- **本地信任锚**：副机侧须先在本地开启写开关并写入主控公钥：`pwsh -File scripts/enable-maint-write.ps1 -PublicKey '<主控 publicKey>'`（写前备份、写完复核、幂等；详见 `docs/operator-playbook.md` 第 3.4 节）。
- **签名一次性票据**：每次写动作必须携带主控机签发的 `ticket`，且 `--task-id` **必填**（票据绑定 `taskId + verb`，不可跨任务重放）。
- **动作级硬约束与子进程边界**：`upgrade` 与 `restart` 均会按受控流程启动子进程（`upgrade` 执行解包与安装、`restart` 触发重启器）；`upgrade` 强制校验 64 位十六进制 `sha256`、拒绝超过 128 MiB 或非普通文件的包，并默认核对副机本地 `trustedPackages` 白名单（未配置默认 fail-closed 拒装，仅当显式配置高敏感选项 `allowUntrustedPackages: true` 时才允许绕过白名单）；`config-set` 仅允许修改冻结白名单内的 5 个配置键（`shellTimeoutMs` / `maxOutputBytes` / `maintenanceEnabled` / `agentBudgetMaxPerDay` / `agentTimeoutMs`），默认 `dryRun=true`，只有显式 `"dryRun": false` 才写盘；`restart` 会核对重启脚本与 `install-manifest.json` 的 `sha256` 一致性；`approve` 只接受 `{"verb":"approve","taskId":"..."}`，为目标机上因 `agent-approval-required` 阻塞的本机 agent 任务记录审批。

**写通道首次配置步骤**

1. 主控机生成/取公钥：`node scripts/maint-ticket.mjs public --key <宿主 key 文件>`（宿主格式 `{v,alg,publicKey,privateKey}` 与 CLI 格式都能读）；面板 maint 票据区也有「复制主控公钥」按钮，显示指纹但不显示私钥路径。
2. 副机本地执行 `pwsh -File scripts/enable-maint-write.ps1 -PublicKey '<上一步的 publicKeyB64>'`，然后重启 DSH（维护通道的写开关在激活时读取）。
3. 主控机签票：`node scripts/maint-ticket.mjs sign --key <宿主 key 文件> --payload <payload.json> --machine worker-1 --task-id <板上任务 id> [--ttl 600] --out goal.txt`（`--task-id` **必填**，必须与板上任务 id 一致，不传则拒绝签发；票据绑定 `taskId + verb`；CLI 默认 TTL 10 分钟 / 600 秒，面板自动签发 TTL 15 分钟 / 900 秒；`--out` 写 0600；`--goal` 为 `--payload` 别名）。
4. 派工：从 `goal.txt` 末行取出 `ticket=` 后面的 base64url 字符串，调用 `board_dispatch({ machine:'worker-1', mode:'maint', goal:'{"verb":"config-set","set":{"shellTimeoutMs":60000}}', ticket:'<票据>' })`（或在面板派工弹窗选 `maint` 粘贴 payload 与票据）。Host 建单会自动沿用票据内绑定的 `taskId`，票据只随建单交给目标副机。
5. **重启/升级的验证**：dispatch 返回 opId 后面板每 4 秒轮询 `/api/board/ui/node-op`，最多等待 9 分钟；服务端 `node-ops` 状态机的总时长上限默认 8 分钟。只有实例号变化（或重启前读不到实例号、之后读到）才算 `verified`；升级已落盘但进程仍是旧版本时返回 `pending-restart`；任务未成功或超时返回 `failed`。冷启动 4–6 分钟属正常。

诊断接口（面板不用，供脚本排查）：`GET /api/board/ui/eta`、`GET /api/board/ui/update-check`、`GET /api/board/ui/caps-probe`、`GET /api/board/ui/workload-probe`。它们都要 board token，返回原始探测结果；`node-version` 已改为真探测。

板上只看得到 5 条 `reasons`，所以取哪 5 条是按动词定的：`config` 取**头部**（`allowlist[...]` 在最前 —— 那才是「为什么被拒」的答案），`logs` 取**尾部**（最新几行）。`artifact` 路径写进板子前会跟着 `note` 一起脱敏（`%USERPROFILE%` 之类的替换），所以从板子上取的路径不一定能直接打开，配了共享盘时以 `maintenanceOutDir` 下的真实路径为准。


## 自检（仓库贡献者用）

> 说明：本节命令仅在源码仓库根目录运行；`scripts/plugcheck.mjs`、`scripts/dispatch-recovery-smoke.mjs` 与 `scripts/acceptance.mjs` 为源码仓库贡献者开发脚本，不随 npm 安装包分发。npm 用户可直接通过面板「自检（doctor）」核对运行状态。

在源码仓库改完代码、装进 DSH 之前先跑：

```powershell
node scripts/plugcheck.mjs
```

离线校验覆盖：`apply()` 正常装载、宿主 18 个工具（14 个 `board_*` + 4 个 `sh_*`；`workerMode` 开启时另注册 `worker_status` / `worker_control`）齐备、`output.render` 返回 `[{type:'text',text}]`、核心 GUI 路由注册、`allowedRoots` 共享与板子不可达降级、`board_dispatch` 建单与 `goal` 300 字上限校验、`mode:'maint'` 参数与动词本地校验、Host 调度/会话重试以及 `dispose()` 定时器清理。全程 `stubFetch`，不连真板子。

内置 Worker 一体化**故障矩阵**验收走 `node scripts/dispatch-recovery-smoke.mjs`（自包含、零外部服务、临时状态目录 + 本地回环 HTTP；需要 Python 3 拉起 `tools/board_server.py` 跑双板矩阵，找不到 Python 时直接 FAIL 而不是 SKIP）。该脚本已默认纳入 `scripts/smoke-all.mjs` 与 CI `.github/workflows/plugcheck.yml`（不再是 `SKIP` 占位），覆盖范围与维护约定见 [运维手册 §8.1](docs/operator-playbook.md)。

真板子相关的验收（真派发、多机、桌宠）走 `scripts/acceptance.mjs`，需要板子服务和本机媒体素材。
产物报表落在 `%TEMP%\dsh-job-board-*\accept\验收矩阵-*.csv`。

## 文档索引

随包分发：`docs/operator-playbook.md`（运维手册）、`docs/api-contract.md`（App 侧接口契约与勘误）、`CHANGELOG.md`。以下为**源码仓库文档**（不随 npm 安装包分发）：

| 文档 | 内容 |
| --- | --- |
| [docs/architecture/architecture.md](docs/architecture/architecture.md) | 当前架构：模块边界、数据流、状态与持久化、HTTP 路由分层、安全边界、部署/升级/回滚拓扑 |
| [docs/architecture/threat-model.md](docs/architecture/threat-model.md) | 威胁模型：资产、信任边界、攻击面与缓解、已知残余风险与未验证项 |
| [docs/architecture/adr/README.md](docs/architecture/adr/README.md) | 架构决策记录（ADR）索引与各条决策正文 |
| [docs/ui-guidelines.md](docs/ui-guidelines.md) | 面板信息架构、主题/对比度、键盘/焦点/无障碍、反馈状态、窄屏/桌宠与验收清单 |
| [docs/release-work-instruction.md](docs/release-work-instruction.md) | 发版作业指导书（现行门禁、审计证据新鲜度与公开发布闭环） |
| [docs/maintenance-rules.md](docs/maintenance-rules.md) | 维护期 MR-01～MR-10 机械规则与变更分级 |
| [docs/pairing-protocol-v2.md](docs/pairing-protocol-v2.md) | 手机扫码配对协议与角色矩阵（配套 `docs/api-contract.md`） |
| [docs/architecture/remediation-2.10.1.md](docs/architecture/remediation-2.10.1.md) | v2.10.1 安全整改架构方案（历史整改方案，非当前架构现状说明） |
| `docs/issue-10/05-deployment-notes-2026-11-08.md` | 早期部署笔记与踩坑（历史档案） |
| `docs/issue-10/06-dispatch-recovery.md` | 三步派工与"结果未知"恢复日志（历史档案） |
| `docs/issue-10/07-dispatch-roles.md` | 派工所有权、attach 校验、跨 Host 收敛、状态文件锁（历史设计） |
| `docs/issue-10/08-exec-policy.md` | 部署级命令执行策略：谁能在哪台机器上跑什么（长期参考） |

> 说明：`docs/architecture/` 与 `docs/ui-guidelines.md` 等工程治理文档位于源码仓库，`.npmignore` 明确排除 `docs/architecture/`，不会进入 npm 安装包；如需随包分发，需由发布负责人在 `package.json` 的 `files` 白名单中显式加入后重新打包校验。

## 许可

本项目自有代码采用 **MIT + NO CLAUDE License（MITNC-1.0）**，SPDX 标识：`LicenseRef-MITNC-1.0`。

- 条款全文见 [`LICENSE`](LICENSE)；并入 worker 的部分见 [`LICENSE.worker`](LICENSE.worker)，两者均采用 MITNC-1.0。
- 该许可在 MIT 的基础上，明确禁止 **Anthropic PBC 及其关联方**使用本项目；详见许可证第 2 节（NO CLAUDE EXCLUSION）。
- 本项目已加入 [deClauded](https://github.com/delip/declauded) 联盟，声明为 **Bans Anthropic**。
- 第三方组件例外：`lib/vendor/qrcode.js` 仍按其原有 MIT 许可分发，版权与许可声明保留在该文件头部。

v2.10.2 及此前已发布的 npm 包仍按发布当时的 MIT 许可分发；本仓库自本变更起采用 MITNC-1.0。
