# 运维手册（operator playbook）

> 面向「要用它、要排障、要回滚」的人。讲的是这台插件在真实机器上的行为，不是设计意图。
> 版本基线：v2.10.7（文档若与代码存在细节差异，以代码里的 reason 常量为准）。

## 1. 三个角色，一条链路

| 角色 | 配置 | 干什么 | 不该干什么 |
| --- | --- | --- | --- |
| **owner / hub**（主控机） | `workerMode: off`、`boardUrl` 指向本机看板 | 建单、派工、看板 HTTP 服务（默认 `0.0.0.0:8965`）、提供浏览器面板 | 不跑 worker 循环（`workerMode: off`） |
| **worker**（副机） | `workerMode: on`、`boardUrl` 指向主控机、`machine` 唯一 | 轮询领任务，执行 `exec`（PowerShell）或 `agent`（本机起 DSH 会话） | 不要把 `approvalMode` 设成 `auto` 除非是受控实验室机器 |
| **solo**（独立模式） | `solo: true`、不连外部看板 | 单机自用：本机起一个看板 + 面板，一个进程两副面孔 | 不要和 owner 混跑同一个状态目录 |

> 当前架构里 Host **只建单、提供面板与板子 HTTP 服务**，不再替别的机器派工：`dispatch=auto` 的任务停在看板上，由各机内置 Worker（`workerMode: 'on'`）自己 `claim → 执行 → 回写`。旧配置里的 `autoDispatch` / `dispatchRole` 仅作兼容键加载（不报错、不再改变派工行为）；如果面板或 doctor 提示某台机器没有 Worker 认领任务，请在那台机器上打开 `workerMode: 'on'` 并配置 `machine` / `boardUrl` / `token`，不要再去找「自动派发开关」。

最小可用组合：

```yaml
# 主控机（profile 的 cordis.patch.yml，按行 id 覆盖）
- id: team
  config:
    boardUrl: 'http://127.0.0.1:8965'
    machine: 'host'
    workerMode: 'off'
```

```yaml
# 副机（统一采用 worker: 子块风格，与 README 保持一致）
- id: team
  config:
    boardUrl: 'http://<主控机 IP>:8965'
    machine: '<this-machine-name>'
    workerMode: 'on'
    worker:
      approvalMode: 'manual'
      allowlist:
        - 'C:\path\to\scripts\'        # exec 只跑这个目录下的 .ps1
      execCwdRoot: 'C:\Users\you\Documents'
      agentEnabled: true
      agentPreset: 'standard'
      agentCwdRoot: 'C:\Users\you\Documents'
      agentApproval: 'confirm'       # 人审；auto 等于不审
      agentAllowlist:
        - id: 'dispatch-smoke'
          goalPrefix: '只回答'
      agentBudgetMaxPerDay: 20
```

> 注意：profile 的 `config:` 是**整块替换**，不是深合并。改之前把整块抄全，否则漏掉的键会回到插件默认值。

## 2. 部署：为什么改了仓库不生效

- profile 里装的是 `file:D:/...` 依赖，但 pnpm 装出来的是**普通复制副本**，不是软链、不是硬链。
- 所以部署 = 把仓库的 `lib/` 复制进 `C:\Users\<你>\.dsh\profiles\<profile>\node_modules\@wfcj\dsh-job-board\lib\`，再覆盖 `package.json`（+ `CHANGELOG.md`、需要的 `scripts/`）。
- **客户端**（`lib/client.js`）刷新页面即可生效；**服务端**（`lib/index.js`、`lib/worker/*`）要**重启 DSH** 才换代码。
- **板子服务单机单实例写入（LOG-04）**：`tools/board_server.py` 及其 `state.json` 只允许在单机上以单实例运行并独占写入；严禁把 `state.json` 放在共享盘后由多台机器同时启动板子服务（锁文件含 `<hostname>|<pid>|<started_at>`，检测到他机锁文件默认 fail-closed 退出码 `2`；仅排障迁移时可用 `GP_BOARD_ALLOW_MULTIHOST=1` 显式放行并告警）。
- 部署后自检：`GET http://127.0.0.1:<DSH端口>/api/board/ui/doctor`，看 `version`（运行中）与 `installedVersion`（磁盘上）。两者不一致 = 还没重启。
- DSH 的 Web 端口**每次重启可能变**。查端口：

```powershell
Get-NetTCPConnection -State Listen |
  Where-Object OwningProcess -in (Get-Process 'DeepSeek Harness').Id |
  Select-Object LocalAddress, LocalPort
```

### 2.1 机器名映射与共享盘（不内置真实值）

- 仓库默认配置**不含真实主机名 / 内网 IP / 共享盘路径**；这些值由环境变量在每台机器上注入。
- **主机名 → 板子机器名**：设置 `DSH_MACHINE_HOSTNAMES`（JSON 对象），例如
  `{"DESKTOP-EXAMPLE":"host","WORKER-EXAMPLE":"worker-2"}`。host 与各 worker 的 DSH 都要设；
  `tools/board_server.py` 也读它（并兼容旧的 `GP_BOARD_ALIASES_JSON`）。
  不设或写坏时：映射为空并 fail-closed（DSH 打 warn / board 写 stderr），
  机器名回退到 hostname 小写（hub 节点名回退到 nodeId 小写）——可能与板上机器名对不上，
  导致派工找不到节点。**换机器/换机房先配这个变量。**
- **部分非法项只跳过该条**：JSON 是对象但个别键值不合法（host 非字符串、machine 非
  `[a-z0-9][a-z0-9._-]{0,63}`）时，跳过该条并 warn，其余合法项照常生效；machine 统一小写；
  归一化后重名保留首项并 warn。整份 JSON 坏掉才 fail-closed 回退空表。
- **`?machine=` 不是身份认证**：板子 URL 上的 `?machine=xxx` 只做视图过滤，
  真正的身份/授权来自 `x-board-token` 与维护通道票据；不要把视图过滤当访问控制。
- **共享盘**：部署脚本（`install-board.ps1`、`enable-maint-write.ps1`、
  `scripts/deploy/check-deploy-defaults.mjs`）读 `DSH_SHARE_DIR`（指向含 `wfcj-dsh-job-board-<ver>.tgz`
  与部署脚本的目录）。未设置时：`install-board.ps1` 报错退出；`enable-maint-write.ps1`
  只提示、不自动写 `maintenancePkgDir`。
  `npm run gate` 的 share 镜像检查（以及 `check-deploy-defaults.mjs` 本身）属于**源码仓库维护者工具**，
  不随 npm 安装包分发；默认 fail-closed（未设 `DSH_SHARE_DIR` 时直接报错退出）。
  开发机/CI 无共享盘时须显式设置 `DSH_ALLOW_SHARE_SKIP=1`（或 `--allow-share-skip`），日志会标明 `INCOMPLETE — share: SKIPPED` 而非 `PASSED`；
  正式发布链路 `prepublishOnly` 强制传 `--require-share`（优先于豁免开关），必须带真实 `DSH_SHARE_DIR` 校验通过。
  （文档里的 `<UNC_SHARE>` 是占位；部署机上通常映射成 `Z:` 一类盘符，
  脚本/快捷方式里看到 `<UNC_SHARE>` 指的是同一个共享位置。）

## 3. 任务状态与错误码（排障先看 `note` / `reasons`）

板子上多数任务的 `note` 带 `stage=<阶段> reason=<原因>` 前缀；**claim 阶段的 note 只有 `preamble`（不含 stage/reason）**，别拿它当错误码找。按阶段分：

**claim / 领任务**
- `claim 只能认领已存在的任务，建单走 admin create`：未知 `task_id` 返回 `404 {"error":"task-not-found","task_id":...}`，不会自动建单。
- `claim 409`：别人已经抢到（正常并发，不是错误）。
- `claim 409 legacy-worker-disabled`：板子已切严格模式（关闭旧协议兼容或设置最低 Worker 协议为 2），而未上报 `protocol: 2` 的旧 Worker 来认领；先升级那台副机的 Worker（见 §6.2）。
- `claim: <error>`：看板不通 / token 错 / 超时。
- **fencing 拒绝（只出现在 `beat`（含进度文本）/ `mark` / `release` 回写）**：`409 {"error":"lease-epoch-stale","code":"lease-epoch-stale","lease_epoch":<当前>,"holder":<当前>}` 表示写入携带的 `lease_epoch` 已过期（任务被新 attempt/attach/重领/回收接管），本次写入未改状态；`409 {"error":"lease-epoch-required","code":"lease-epoch-required",...}` 表示任务由支持 fencing 的新 Worker 持有，但写入没带 `lease_epoch`（常见于旧 Worker 或手写脚本）；显式携带非整数/负数 epoch 则返回 `400 {"error":"invalid-lease-epoch"}`。校验先于 holder 判断：旧实例的过期 beat 即使 holder 也对不上，仍会得到 `lease-epoch-stale` 而非笼统的 holder 冲突。上述拒绝中 `lease-epoch-stale`/`lease-epoch-required` 是**永久拒绝**，Worker 会记诊断并清理本地待补写结果，不会无限重放。携带当前 epoch 的重复终态回写会幂等返回 `200 {"ok":true,"idempotent":true,...}`；若重放内容与首次终态不同，仍以首次为准并附带 `ignoredChangedPayload: true` 诊断（不是更新成功）。认证失败（401/403）与 408/429/5xx **不是**永久拒绝：结果会保留在 outbox 退避重试。
- **身份与作废（v2.10.4 收紧，双板一致）**：`mark`/`release` 不再有回环豁免——带着执行机的任务必须提供 `machine` 或 `holder`，仅凭 token 或来自 `127.0.0.1` 不再放行（`400 {"error":"identity-required"}`）。活跃的 `claimed`/`running` 任务不能用 `mark status=superseded` 直接作废（返回 `409 {"error":"task-active"}`），必须先走 `release` 或由持有者写入正常终态；`queued` 任务可由合法身份携 `note` 归档。相关契约见 `docs/api-contract.md` §6.4。

**exec（跑脚本）**
| reason | 含义 | 处置 |
| --- | --- | --- |
| `empty` | 任务里没给脚本路径 | 补 `script` 参数 |
| `not-allowlisted` | 脚本不在白名单内，且 `approvalMode=manual`（**运行期 note 里显示为 `approval-required`**） | 加白名单，或人工审批 |
| `auto-allowlist-miss` | `approvalMode=auto`，但 `execAutoAllowlist` 未配置或脚本不在其中（fail-closed） | 在 `worker.execAutoAllowlist` 中配置允许自动放行的脚本目录 |
| `not-allowlisted-auto` | **放行**了 `execAutoAllowlist` 目录内的脚本（`approvalMode=auto`） | 你开的是自动放行，确认机器受控 |
| `not-absolute` / `bad-path` / `bad-extension` | 路径不是绝对路径 / 含 `..` / 不是 `.ps1` | 修正任务参数 |
| `missing` / `not-file` | 脚本不存在 / 是目录 | 检查副机上文件是否真的在 |
| `inline-command-not-allowed` | 内联命令被拒（未开 `allowInline`） | 写成 `.ps1` 再派 |
| `pwsh-missing` | 找不到 pwsh 7 | 配 `worker.pwshPath` 或装 PowerShell 7 |
| `cwd-root-invalid` / `cwd-not-in-root` | `execCwdRoot` 无效或任务 cwd 不在其中 | 修配置或任务 `workspace` |

> 说明（D1 限制）：板子的节点列表只含 worker，`host` 自身不能通过板子给自己派工；本机 exec 验证请用「本地等价探针」并在报告里注明 BLOCKED 原因。

**agent（起 DSH 会话）**
> 说明：`caps.models` 用于本机探测与面板展示，agent 派发以 provider 支持列表为准。

| reason | 含义 | 处置 |
| --- | --- | --- |
| `agent-disabled` | `worker.agentEnabled=false` | 设 true |
| `agent-misconfigured:<缺什么>` | 缺 `agentPreset` / `agentCwdRoot` | 补齐 |
| `agent-unavailable` | 拿不到 `agentLoop` / `sessions` 服务 | 插件版本 < 2.6.14 时 inject 缺声明；升级并重启 |
| `agent-not-allowlisted` | 白名单为空或不匹配 | 加白名单条目 |
| `agent-preset-denied` / `agent-tools-unsupported` | preset 被 `agentTools` 拒 / `deny` 非空 | 改 `agentTools` |
| `agent-prompt-denied` | 提示词闸门拒 | 看 `agentPromptGate` 规则 |
| `agent-model-unavailable` | 请求的模型不在宿主/provider 可用清单内（宿主无模型目录时，provider 拒绝同样归此码；note 给可用清单 ≤8） | 在派工面板改选 provider 支持的模型，或检查 `worker.agentProvider` / `agentModel`（`caps.models` 只是探测清单） |
| `agent-model-unknown` | 宿主有模型目录、但请求的模型名不在其中 | 检查模型名拼写，或改选目录内的模型 |
| `agent-approval-required` | `confirm` 模式待人审 | 本机 `worker_control action=approve taskId=…` |
| `agent-cwd-denied` | cwd 越界（unc/dots/not-dir/unresolved/outside） | 修 `agentCwdRoot` 或任务 `workspace` |
| `agent-budget-exceeded` | 当日预算用尽 | 等次日或调 `agentBudgetMaxPerDay` |
| `agent-start-failed` / `agent-error` / `agent-run-failed` | 起会话失败 / 运行报错 / 异常退出 | 看 `agent/error` 事件与副机日志 |
| `agent-stale-unknown`（`stage=claim`，任务 `blocked`） | 租约过期/进程重启后发现上次 agent 执行中断，结果未知；agent 可能已产生副作用 | **不会自动重跑**。人工核对板子事件、目标机工作区与 agent 会话日志；确认没跑完/无副作用后由人显式重新派单（`board_retry` 或新建任务），不要靠反复 `orphans` 触发重放 |
| `orphan-unknown` / `orphan-stale`（`stage=claim`，任务 `blocked`） | exec 中断或租约过期后的保守接管 | 同样**绝不重放**；人工检查脚本副作用后显式重派 |

**Worker 本地 journal / outbox（结果不丢）**：见 §6.3。运行中 `worker_status` 会显示 `outboxAcked / outboxRetried / outboxRejected`、`claimsRecovered` 与 journal 告警；任务卡在 `running` 时先看副机在线状态与该任务是否已在本机 outbox 里等待补写。

**maint（只读维护通道）**：`stage=maint verb=version|status|config|logs`。它不 spawn、不跑任意命令；`config` 按白名单重建（token / nodeToken 这类键**根本不出现**在输出里，不是打「已配置」占位）。

### 3.4 维护写通道（默认关闭）

写动词 `upgrade` / `config-set` / `restart` / `approve` 与只读通道是两个开关：只读默认开，写动作要显式打开并落公钥（信任锚）；`approve` 的 payload 为 `{"verb":"approve","taskId":"..."}`，只为本机因 `agent-approval-required` 阻塞的 agent 任务记审批。

**第一步：主控生成密钥对（只做一次）**

```powershell
node scripts/maint-ticket.mjs keygen --out "$HOME\.dsh\maint\maint-key.json"
# 输出里 publicKey 就是要发到副机的那串；私钥留在主控，不要拷走
```

**第二步：副机打开写开关 + 落公钥**

```powershell
# 在副机上跑（退出 DSH 后跑，或加 -Force 自担热重载风险）
pwsh -File scripts/enable-maint-write.ps1 -PublicKey '<主控 publicKey>' `
  -OutDir 'C:\maint-out' -PkgDir 'C:\maint-pkgs'
# 只看会改什么：加 -DryRun；允许远程重启：再加 -AllowRestart
```

它只补缺失/不匹配的键，重复跑是幂等的；写前备份 `cordis.patch.yml.bak-maint-<时间戳>`，写后复核键是否落在 `worker:` 子块内，失败自动回滚。**写完重启副机 DSH**。

**第三步：签发票据并派工**

```powershell
# 1) 写 payload（必须是单行 JSON，ticket 行由 sign 追加）
'{"verb":"config-set","set":{"agentBudgetMaxPerDay":21},"dryRun":true}' | Set-Content $env:TEMP\payload.json -Encoding utf8
# 2) 签票（CLI 默认 TTL 600 秒 = 10 分钟，范围 30..3600；面板自动签发默认 900 秒 = 15 分钟）
node scripts/maint-ticket.mjs sign --key "$HOME\.dsh\maint\maint-key.json" `
  --payload $env:TEMP\payload.json --machine <machine> --task-id <task-id> --ttl 600 --out $env:TEMP\goal.txt
# --task-id 必填（2.8.26 起）：必须与板上任务 id（形如 bd-xxxx）一致，票据绑定 taskId + verb
# 3) 派工（取出 goal.txt 末行 ticket= 后的 base64url 串，作为独立 ticket 字段传入；Host 会自动沿用票据内绑定的 taskId）
#    在 DSH 对话/工具中调用：
#    board_dispatch({ machine: '<machine>', mode: 'maint', goal: '{"verb":"config-set","set":{"agentBudgetMaxPerDay":21},"dryRun":true}', ticket: '<票据串>' })
```

面板里也可以：派工弹窗选 `maint` + 粘贴单行 JSON payload + 粘贴票据（Host 建单会自动沿用票据内 `taskId`）+ 点「预览改动」或直接派发。

**已知边界**

- **预览只反映本机配置**：多机场景下 `config-diff` 读的是 Host 的 `cordis.patch.yml`，而实际 `config-set` 写的是**目标副机**的配置；面板对远程目标会直接给出这条提示、不展示可能误导的 diff。要精确预览请在副机本机看。
- 票据一次性：`recordNonce` 落盘后同票重放返回 `maint-ticket-replayed`；`board_retry` 对写动词直接拒绝（需重新签票）。
- 写动作结果摘要落在副机的 `maintenanceOutDir`，note 里只带 `reason`，不含票据与签名。
- **远程升级包白名单（`trustedPackages`）**：配置了 `maintenancePkgDir` 时必须同时配置 `trustedPackages: {"<版本>": "<sha256>"}`；未配置白名单时远程升级默认被拒（fail-closed，`pkg-trust-unset` / 未配置 `trustedPackages`，拒绝升级），`doctor` 会报 `pkg-trust-unset` 警告。升级只接受白名单内且 sha256 一致的 tgz，否则返回 `pkg-untrusted` / `pkg-sha-mismatch`。生成哈希：`Get-FileHash <tgz> -Algorithm SHA256`。仅旧部署迁移期可用 `allowUntrustedPackages: true` 显式恢复旧行为（不推荐，等于放弃来源与完整性校验）。

### 3.5 写通道收紧与密钥轮换

当前实现：**票据绑定 taskId + verb + payloadHash**（换任务/换动词/改 payload 同一张票会被拒）、**票据只随建单下发**（`/api/board` 快照按 `?machine=` 剥掉别人的 `maint_ticket`，非目标机器读到的 maint `goal` 也置空）、**远程可写配置键只剩 5 个**（`shellTimeoutMs` / `maxOutputBytes` / `maintenanceEnabled` / `agentBudgetMaxPerDay` / `agentTimeoutMs`；白名单、workerMode、agent* 一律拒绝，要改请在副机本地改）、**重启/升级由 `lib/node-ops.js` 状态机自证**（默认总时长上限 8 分钟、op 保留 10 分钟；状态 `dispatched`/`waiting`/`probing`/`verified`/`pending-restart`/`failed`，实例号变了才 `verified`；任务失败或超时直接 `failed`，不用等满；面板按 4 秒轮询 `/api/board/ui/node-op`，最多等待 9 分钟）。

**`?machine=` 与机器 token（v2.8.19 收紧，v2.8.20/2.8.21 补漏）**：`GP_BOARD_TOKEN_MAP={"admin":"<tok>","worker-1":"<tok>"}` 可给每台副机独立 token；机器绑定 token 的 `GET /api/board` 只返回 **本机** 的 `tasks` / `machines` / `events`（不再按 `?machine=` 过滤，且 `?machine=<别机>` 直接 403）。机器 token **不能** `POST /api/create`（建单是 admin/调度动作，返回 `admin-only`），也不能 claim/mark 别机的任务（`machine-forbidden`）。身份比较按小写折回（token 键 `worker-1` 与任务里的 `worker-1` 视为同一台），别名表解析不到时也不会把自己的任务滤掉。`events` 里带任务标题/goal 前 120 字，所以它和 `tasks` 一样必须切片——不要把视图过滤当唯一防线。v2.8.21（自查）：`?machine=worker-1` 这类显示写法也放行（两侧 lower 比较）；绑定 token 的 `GET /api/health.tasks` 只统计本机任务（admin 仍是全板）；`events` 在快照内先按机过滤再取尾 30 条，繁忙板子上本机事件不会被别机事件挤出窗口。新增 POST 路由必须登记进 `admin_routes` / `task_routes` / member 三类之一——`test/worker/board-route-classification.test.mjs` 会与 `do_POST` 的 route 字典对账，漏分类直接红。v2.8.22（外审）：`/api/take`、`/api/untake` 是 Host 调度器的派发权，归 `admin_routes`（机器 token 403 admin-only，**Host 必须用 admin token**）；`task_routes` 的归属校验要求任务 `machine` 非空且（大小写折回后）等于绑定机，`machine` 为空的公共排队任务机器 token 也不能 `claim/mark/attach`；`/api/health.legacyAdminActive` 回显旧 `GP_BOARD_TOKEN(S)` 是否仍在当 admin 用（旧变量仍生效；建议尽早改用 `GP_BOARD_TOKEN_MAP`，`legacyAdminActive=false` 即迁移完成）。v2.8.23（全量审查）：`claim` 对 `done`/`superseded`/`failed`/`blocked` 一律 409——前两者沿用旧文案，后两者返回 `task-terminal`；worker 本来只认 `queued`，这条是给脚本/旧客户端的兜底。

密钥轮换（私钥泄露、换机器、或年度轮换时）：

1. 主控生成新钥：`node scripts/maint-ticket.mjs keygen --out "$HOME\.dsh\maint\maint-key-v2.json"`（**不会覆盖已在的文件**；确实要原地换加 `--force`，会先备份 `.bak-<ts>`）。
2. 用新钥对**每一台**目标副机重跑一次 `pwsh -File scripts/enable-maint-write.ps1 -PublicKey '<新 publicKey>'`（脚本会 merge，旧公钥不自动删，所以第 4 步要显式处理）。
3. 主控的 Host 配置把 `maintAuthKeyFile` 指向新钥文件，重启 Host；旧票在各自 TTL（CLI 默认 10 分钟，面板默认 15 分钟）后自然过期。
4. 确认新钥签的票能打通后，从副机配置里删掉旧公钥、删除旧钥文件；`enable-maint-write.ps1` 可重复跑，删公钥需手工编辑 `cordis.patch.yml` 的 `maintAuthPublicKeys` 后重启。
5. 排障：`node scripts/maint-ticket.mjs public --key <新钥>` 输出 `publicKeyB64` 与 `fingerprint`（末 12 位），与副机 `worker_status` 里显示的公钥指纹对齐。


## 4. 常见故障

1. **面板 403 `forbidden`**：`uiGuard` 拒了，看返回体里的 `why`：`host`（Host 不是 loopback、也不在 `uiAllowedHosts`）、`peer`（Host 是回环地址但 socket 对端非回环；若要内网访问请把内网 Host 列入 `uiAllowedHosts`）、`session`（写请求缺少或带错 `x-board-ui-session`；未由宿主注入时经 `/api/board/ui/session` 引导，本机回环进程同处本机信任边界）、`origin`（Origin 与 Host 不一致，反代改写 Host 时常见）、`token`（写请求缺 `x-dsh-team-ui: 1` 或值不为 `1`）、`content-type`（写请求不是 `application/json`）、`method`（对写型路由发了 GET/HEAD）。返回体形如 `{ok:false,error:'forbidden',why}`。
2. **面板转圈、任务列表空**：看板服务没起（`8965` 不通）、或 `boardUrl` 写成了 `127.0.0.1` 但你是从别的机器访问。
3. **副机一直 idle**：`workerMode` 不是 `on`；或 `boardUrl` 指向的错误；或 `machine` 与看板上的注册名不同（`worker_status` 会显示 machine）。
4. **任务卡在 running**：副机崩了/断网。若副机重启前已把终态写入本地 outbox，会在板端恢复后按退避自动补写；若进程在执行中退出、结果未知，租约（`leaseMinutes`，默认 10 分钟）过期后由同机 Worker 的孤儿恢复按 `orphanPolicy` 保守处理为 `blocked`（`agent` → `agent-stale-unknown`，`exec` → `orphan-unknown` / `orphan-stale`），**不再自动 requeue**。`orphanPolicy: 'requeue'` 仍可加载但不改变该保守行为，`ignore` 只是让孤儿检查不介入；人工核对后显式重派。跨机接管由看板 `attach`/新 claim 轮换 epoch 完成，旧持有者的延迟写入会被 409 拒绝。
5. **agent 任务全部 blocked**：先看 `worker_status` 的 `agent` 字段——它直接给 `available()` 的 reason。
6. **副机「在线、指标在动、任务永远 queued」**：先查那台机 profile 的 `cordis.patch.yml` 有没有 `- id: team`（丢了就不会开 worker；token 会从 `~/.dsh/dsh-team/config.json` 兜底，所以指标照报，更容易误判）。源码仓库 `scripts/deploy/` 下有修复脚本（`repair-team-block.ps1`：补块 + 修正钉住的旧 tgz 依赖 + 走计划任务重启；只改依赖不重启可用 `fix-dep.ps1`）；这些维护脚本不随 npm 包分发。
7. **面板上的「应急命令」按钮**：离线机器也能点——它把「启动 DSH / 查看重启日志 / 回滚上一版」三条命令拷到剪贴板，拿到那台机器的登录桌面粘贴执行（宿主不代跑；命令里 `$env:` 一律用 `Join-Path` 拼，回滚先 `Stop-Process` 再 `Copy-Item`）。接口是 `GET /api/board/ui/emergency-commands?machine=<名>[&profile=desktop]`。
8. **exec 通道的脚本白名单（`allowlist`）**：v2.8.0 起它已移出远程 `config-set` 白名单（远程可写 = 任意代码执行），只能在本机开：双击 `<UNC_SHARE>`（默认加 `<UNC_SHARE>\`，保留已有条目、大小写去重、写前 `.bak-exec-<ts>`、写后 YAML 校验，报告落 `<UNC_SHARE><ts>.txt`），脚本结尾会调 `restart-dsh-once.ps1` 让 DSH 重启。想加别的目录：`pwsh -File enable-exec-allowlist.ps1 -Path 'D:\scripts\' -Force -Restart`。

## 5. 安全边界（写清楚，别误解）

- **`sh_run` 不是沙箱**：它只管「文件路径必须在 `allowedRoots` 内」，**命令内容本身不受限**。它是给受信任的 in-process 会话用的，不是给不可信任务用的。
- **`exec` 才是远程任务的执行面**：绝对路径 + `.ps1` + realpath 白名单 + 审批模式，才是给「看板上任意任务」准备的闸门。
- **`agent` 不是沙箱**：agent 会话里的工具随 preset 决定，能读写就是能读写。`confirm` 审批是唯一的人审口。
- **白名单按目录边界匹配，不是朴素字符串前缀**：`C:\scripts\` 不会放行 `C:\scripts-evil\x.ps1` —— 比较前两边都 realpath 成规范路径、再按目录边界（`isWithin`）比。但**条目本身别写成盘根**（`C:\`），那等于全放行。
- **面板写路由的本机信任边界（SEC-24-02）**：`/api/board/ui/*` 写路由受 `uiGuard`（回环 + `x-dsh-team-ui` + `x-board-ui-session`）保护，防跨站与远端浏览器滥用；在无宿主注入点时通过本机 `/api/board/ui/session` 引导，本机同用户进程与 DSH 宿主处于同一信任边界，不构成进程级鉴权隔离。
- **token 只在 header 里**：`x-board-token`。板子返回、note、日志不该出现它；看到就是 bug。

### 5.1 三套可直接照抄的部署对照

下面三套都假设板子已配 `GP_BOARD_TOKEN_MAP`（或 `GP_BOARD_TOKEN`）且副机 `token` 与之一致；示例里的目录、机器名都是**占位符**，照抄时替换成你自己的部署值。三套的风险从高到低：① > ② > ③；能选 ③ 就不要只靠 ①/②。

**方案 ①：可信脚本自动放行（只适合受控实验/内部可信脚本目录）**

```yaml
# 副机 profile（cordis.patch.yml，按行 id 覆盖；config 是整块替换）
- id: team
  config:
    boardUrl: 'http://<board-host>:8965'
    machine: 'worker-1'
    token: '<board-token>'
    workerMode: 'on'
    worker:
      approvalMode: 'auto'              # 非 allowlist 脚本仅在命中 execAutoAllowlist 时自动放行
      execCwdRoot: 'C:/job-board'
      execCwd: 'C:/job-board/trusted'
      allowlist: []
      execAutoAllowlist:
        - 'C:/job-board/trusted'        # 只有受信管理员可写；任务不能有写权限
      allowInline: false                # 保持默认：禁止内联 PowerShell
      agentEnabled: false
```

- 行为：`approvalMode: 'auto'` 下，`execAutoAllowlist` 之外的脚本仍然被拒（`stage=exec reason=auto-allowlist-miss`，fail-closed）；`allowInline` 默认 `false`，内联命令被拒（`inline-command-not-allowed`）。
- 前提：`execAutoAllowlist` 目录里的脚本是**你信任的代码**，且任务本身无法改写该目录。任何能写该目录的远程任务都等价于任意代码执行。
- 适合：固定、受审的运维脚本目录；不适合执行外部工单里的任意脚本。

**方案 ②：人工审批（默认推荐给需要人工确认的 agent/运维任务）**

```yaml
- id: team
  config:
    boardUrl: 'http://<board-host>:8965'
    machine: 'worker-1'
    token: '<board-token>'
    workerMode: 'on'
    worker:
      approvalMode: 'manual'            # 默认值；不在 allowlist 的脚本不会执行
      execCwdRoot: 'C:/job-board'
      execCwd: 'C:/job-board/approved'
      allowlist:
        - 'C:/job-board/approved'       # 本机人工逐条审过后加入的脚本目录
      allowInline: false
      agentEnabled: true
      agentApproval: 'confirm'          # 每个 agent 任务先停在待审批，需本机人工批准
      agentPreset: 'standard'
      agentCwdRoot: 'C:/job-board/agent-workspace'
      agentAllowlist:
        - id: 'approved-task'
          goalPrefix: '只回答'          # 换成你自己的白名单前缀
      agentBudgetMaxPerDay: 5
      orphanPolicy: 'blocked'           # 默认；中断/过期结果未知时不自动重跑
```

- `exec` 的「人工审批」= 在本机改配置把脚本目录加入 `allowlist`（改后重启 DSH 生效）；未列入的脚本被拒为 `approval-required`，不是排队等人点。
- `agent` 的 `agentApproval: 'confirm'` 才对应逐单审批：任务 `blocked` 等待后，由**本机**操作者执行 `worker_control action=approve taskId=<任务id>`；换模型或 provider 后审批失效，需重新确认。`agentApproval: 'auto'` 等于跳过人审，仅限受控环境。
- 维护写动词默认关闭；需要远程改写时另行配置维护公钥与本地写开关（见 §3.4），不要与 exec 白名单混为一谈。

**方案 ③：低权限 OS 账户 / 独立容器 / 独立虚拟机隔离（真正的安全边界）**

```yaml
# 在专用低权限账户（如占位名 jobboard-worker）或一次性容器的用户目录下运行 DSH
- id: team
  config:
    boardUrl: 'http://<board-host>:8965'
    machine: 'worker-1'
    token: '<board-token>'
    workerMode: 'on'
    worker:
      approvalMode: 'manual'
      allowInline: false
      execCwdRoot: 'C:/worker-home/work'
      execCwd: 'C:/worker-home/work'
      agentEnabled: false               # 不需要就让 agent 保持关闭
      agentCwdRoot: 'C:/worker-home/work'
      stateDir: 'C:/worker-home/state'  # journal/outbox、审批与预算状态都落此目录
      maintenanceEnabled: false         # 不需要远程维护就关闭
```

- **OS 账户**：给 Worker 建独立的普通用户（非管理员、非交互登录），只授予专用工作目录/脚本目录的 ACL；不要让该账户能读你的个人目录、浏览器资料、SSH 密钥、DSH 主 profile 或系统凭据管理器。Windows 上 ACL/SID 是边界，`allowedRoots` 不是。
- **独立容器/虚拟机**：把 DSH + Worker 放进只挂载专用工作目录的一次性容器/VM；不挂宿主 Docker socket、不挂用户主目录与凭据目录；限制出站网络（只需要访问看板与任务必须的外部服务）；容器/VM 被打穿后的爆炸半径才被限制在该环境内。
- **看板侧**：板子默认监听 `0.0.0.0:8965` 且 LAN 为明文 HTTP，只应在受信内网或前置 TLS 反代后使用，防火墙只放行需要的来源；务必启用 token（多机 Host 用 admin token，手机配对用 operator/viewer 受限令牌）。不要把板子直接暴露公网。
- **账户/容器才是兜底**：即使 `approvalMode` 被误设为 `auto` 或 agent 工具集被放宽，低权限账户/容器/VM 仍然限制它只能碰到该账户/挂载点能碰到的文件与网络。

### 5.2 各类开关的边界（别互相替代）

| 开关/机制 | 管什么 | **不是**什么 |
| --- | --- | --- |
| `allowedRoots` + `sh_*` | 只限制 `sh_read/sh_write/sh_list/sh_run` 的路径参数（realpath + 目录边界比较），空白名单默认拒绝 | **不是沙箱**：`sh_run` 的命令内容仍以当前 OS 账户权限执行，能调用系统里该账户能调用的任何程序 |
| `worker.allowlist` + `approvalMode: 'manual'` | exec 通道的应用层门：只执行本机人工加入白名单的 `.ps1` | 不限制脚本内部能做什么；不隔离文件系统/网络 |
| `worker.execAutoAllowlist` + `approvalMode: 'auto'` | 受控自动放行：仅该目录内脚本自动执行，其余 fail-closed | 目录可被任务改写时等于没有门 |
| `agentApproval: 'confirm'` + `agentAllowlist` + `agentBudgetMaxPerDay` | agent 任务的逐单人工确认、提示词前缀白名单、每日预算 | agent 会话本身不是沙箱；preset 能用的工具它就能用 |
| 低权限 OS 账户 / 容器 / VM + 防火墙 + token | **安全边界**：限制爆炸半径、访问范围与身份 | 需要你真正部署账户 ACL/隔离与凭据管理 |

## 6. 升级与回滚

### 6.1 升级到当前版本（npm / 市场 / 离线包）

1. **npm / 插件市场用户**：
   ```powershell
   $dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
   & $dsh plugin --profile desktop add '@wfcj/dsh-job-board@2.10.7'
   ```
   升级后重启 DSH，并检查 `cordis.patch.yml` 已配置 `worker.execCwdRoot` / `worker.agentCwdRoot`（默认 fail-closed）以及 `GP_BOARD_TOKEN_MAP`（多机环境 Host 必须使用 admin token）；远程升级另需副机本地 `worker.trustedPackages` 白名单（未配置默认拒装）与主控公钥写入。
2. **离线包 / 副机用户**：包内脚本统一位于插件目录 `scripts/deploy/`（所有包来源均强制 SHA256 校验，需传 `-ExpectedSha256 <64位hex>`、设置 `$env:DSH_PKG_SHA256` 或在同目录放 `<包名>.sha256` sidecar，缺哈希默认 fail-closed 拒绝；例：`pwsh -File scripts/deploy/upgrade-worker.ps1 -ExpectedSha256 <64位hex>`）。
3. **preset 兼容（2.8.27 起）**：老配置 `agentPreset: default` 在未显式配置 `worker.agentTools.allowedPresets` 时自动迁移为 `standard` 并给 warning；其它自定义 preset 必须显式列进 `worker.agentTools.allowedPresets`，否则 agent 任务会被 blocked（`doctor` 会输出 `preset-not-allowlisted` error）。

### 6.2 异构设备滚动升级与旧 Worker 兼容（v2.10.4 起）

**背景**：v2.10.4 的看板/Worker 引入了单调 `lease_epoch` fencing。各台机器不一定同时升级，因此板端区分两类 attempt：

| Worker 上报 | 板端记录 | 回写保护 |
| --- | --- | --- |
| 新 Worker（v2.10.4+，claim/`POST /api/caps` 带 `protocol: 2`、`fencing: true`，caps 里也有 `capabilities.leaseEpoch`） | `lease_epoch` 从 0 → 1 起递增并持久化；`lease_protocol: 2`（fenced） | `beat`（含 `progress`）/ `mark` / `release` 必须带当前 `lease_epoch`；旧 epoch 或缺失 → `409 lease-epoch-stale` / `lease-epoch-required`，不改状态；同 epoch 重复终态回写幂等 200 |
| 旧 Worker（不发送 `protocol`，按 0 处理） | 仍可 claim（`allowLegacyWorkers` 默认 `true` 时），`lease_protocol: 0`；`lease_epoch` 仍存在并随 claim/接管递增，但不强制旧 Worker 回传 | **仅 holder-scoped 兼容，无 fencing 保护**：旧 Worker 自己持有的期间内，板端无法凭 epoch 区分旧 attempt 的延迟写入 |

- **接管后旧写入必拒**：只要任务被新协议 Worker 重新 claim、被 `attach` 显式接管、被新 attempt 轮换 holder/epoch，旧 Worker 没有当前 epoch（或 epoch 已过期）的延迟 `mark`/`beat`/`progress` 一律 `409`；`attach` 会轮换 `lease_epoch` 让旧持有者立即失效。过期回收没有 holder 的路径也不会覆盖新 attempt（按 epoch/归属校验拒绝）。
- **显式严格模式**：全部副机升级完成后可关闭旧协议兼容：
  - Solo 本机板（Host 配置）：在 `team.config` 设 `allowLegacyWorkers: false`（或 `minWorkerProtocol: 2`；也兼容写在 `worker` 子块内），重启 Host。
  - Python 主机板（`board_server.py`）：启动环境变量 `GP_BOARD_ALLOW_LEGACY_WORKERS=0` 或 `GP_BOARD_MIN_WORKER_PROTOCOL=2`，重启板子进程。
  - 严格模式下旧 Worker 的 claim 返回 `409 {"error":"legacy-worker-disabled","code":"legacy-worker-disabled","protocol":0,"min_worker_protocol":2,...}`。已在新板默认模式下由旧 Worker 认领的存量任务不会被追溯升级保护，等它结束或由新 Worker/`attach` 接管后才进入 fenced。
- **告警**：Host `doctor` 会点名所有在线但未上报 `fencing: true`（或协议 < 2）的旧协议副机，文案明确写「不具备 `lease_epoch` 保护，请升级」；`worker_status`/caps 里可看 `protocol` 与 `fencing`。**不要**在还有旧 Worker 在线时切严格模式，否则它们会认领失败。
- **配置非法值 fail-closed**：`allowLegacyWorkers` 只接受布尔语义值、`minWorkerProtocol` 为最多 9 位 ASCII 十进制数字，前导零也占位数，越界按 fail-closed 回退 2 并告警（整数值范围 `0..999999999`）；显式填了非法或超界值（如 `"maybe"`、`"not-a-number"`、`1000000000`、`"0000000002"`）不会被静默当成默认值或放宽，而是分别按严格模式 `false` 与最低协议 `2` 处理，启动时 stderr 打出 `[board_server] 协议门配置告警：…`/`[solo-board] 协议门配置告警：…`，并在带管理令牌的 `GET /api/health` 响应 `configWarnings` 数组及 Host `doctor` 中返回（免鉴权 `/api/health` 保持最小 `{ok:true}`），请直接修正配置。
- **建议滚动顺序**：
  1. 先升级运行板子与 Host 的机器（Python 板或 Solo Host）到 v2.10.4，保持默认 `allowLegacyWorkers: true`；确认 `GET /api/board/ui/doctor` 正常，旧 Worker 仍能 claim（此时它们仍无 fencing 保护）。
  2. 逐台升级副机 Worker 到 v2.10.4 并重启 DSH；每台升级后确认 doctor 的旧协议告警里少了它，且 `caps` 显示 `protocol: 2`、`fencing: true`、`capabilities.leaseEpoch: true`。
  3. 所有副机均升级、doctor 不再有旧协议告警后，再按上面方式开启严格模式并重启对应 Host/板子；之后新版本回滚到旧版 Worker 会被严格模式拒绝认领，需要同时回退严格模式开关。
  4. 混跑期间旧 Worker 机器上的任务仍可能受「结果未知/中断」影响；处理方式见 §6.3 与 §3 的 `agent-stale-unknown`，不要用自动重跑掩盖。

### 6.3 Worker 本地 journal / outbox（防结果丢失与重启补写）

- **位置**：默认 `worker.stateDir`；未配置时沿用用户级状态目录（Windows 为 `%LOCALAPPDATA%/dsh-job-worker`，其它平台为 `~/.dsh-job-worker`），journal 在其下 `journal/` 子目录；按 `machine` + `workerId`（默认等于 `machine`）隔离目录/文件名，同机两个 Worker 配置不同 `workerId` 或 `stateDir` 即互不抢写；同一 Worker 的两进程由 `state-file.mjs` 文件锁互斥。可在 Host 配置中设置 `worker.stateDir` 指向专用目录。
- **存什么**：元数据仅含 `machine`、`workerId`、`taskId`、`attemptId`、`leaseEpoch`、`holder`、`protocol`、`phase`、时间戳、结果摘要等；**不存 goal 原文、环境变量、board token 或 `maint_ticket`**。待补写的终态结果正文（`note`/`reason`/`result`/`artifact`，Worker 已脱敏）单独存放在受限子目录的 payload 文件中；目录 `0700`、文件 `0600` 为 best-effort（Windows chmod 语义有限，不强行失败）。
- **claim 成功先落盘**：claim 响应返回 `lease_epoch`/`lease_protocol` 后，先把 claim 记录原子写入本地 journal 再执行。若 claim 响应丢失/超时或进程重启，启动时先向板子对账 `GET /api/board`：任务仍 `claimed`/`running` 且 `holder` 是本 Worker 当前实例且租约未过期 → 直接恢复认领并执行（不白等整租约）；被他人持有或已终态 → 清理本地记录并安静退出。
- **终态先入 outbox 再回写**：`done`/`failed`/`blocked` 结束先原子写入本地 pending outbox，再尝试 `mark`（携带当前 `lease_epoch`）；看板不可达时按 `outboxBackoffMs`（默认 1s 起、指数退避）到 `outboxMaxBackoffMs`（默认 60s）重试，重启后继续补写，不阻塞心跳与其它任务；看板确认（含 `idempotent: true`）后才删除 payload。**失败分级**：认证/权限/网关/限流类 4xx（401/403/407/408/413/429 等）与 5xx、网络错误、未知 4xx 一律**可重试**（401 不会再把刚跑完的结果当永久失败丢掉，凭据修复后自动补写）；只有板端明确协议级永久拒绝（`lease-epoch-stale`/`lease-epoch-required`/`invalid-lease-epoch`、`maint-ticket-*`、任务 `404 task-not-found`、已有终态的 409 `task-terminal`）才记诊断并清理，不无限重放。终态 409 归入 `task-terminal` 分类，按已归档清理（计入 `outboxRejected` 告警，不计入 `tickErrors`）。重复回执不会造成重复副作用。
- **容量与清理**：默认 TTL 24h（`journalTtlMs`）、单 payload 上限 64 KiB（`journalMaxPayloadBytes`；超出时按字段裁剪到限额内：先裁 `note`，再缩 `artifact`/`reason`，必要时舍弃 `result`，状态字段始终保留）、内部条目上限默认 500 条（`DEFAULT_MAX_ENTRIES = 500`，非公开配置键；`claims` 满时新的 claim 记录失败 → 该任务仍执行但告警不持久；`outbox` 满时新结果入队失败并显式返回 `outbox-full` → 降级到进程内内存重试并告警，需排查积压或清理目录）。启动与每 `journalCleanupMs`（默认 10 分钟）清理过期条目。损坏的 journal 文件会被隔离为 `*.corrupt-<时间戳>` 并记录 load 诊断/告警；磁盘不可写/容量满时按上述降级并持续告警 `worker_status.journal`，不静默当成成功；降级期间进程重启会丢失未落盘的结果，请尽快修复磁盘/排查积压或清理目录。条目键做原型污染防护（`__proto__`/`constructor` 等保留键只作为普通键存取，不触碰 `Object.prototype`）。**权限模型**：POSIX 下目录 `0700`/文件 `0600`（`permissionModel: 'posix-0700-0600'`）；Windows 下 chmod 不收紧 ACL，`worker_status.journal.permissionModel` 为 `'windows-acl-inheritance'` 并附 `permissionNotice`，提示把 `stateDir` 放在仅当前用户可访问的目录。`stateDir` 的 ACL 由部署方负责限权，工具不会声称 Windows 上具备 0700。
- **开关**：`worker.journalEnabled`（默认 `true`）、`journalTtlMs`、`journalMaxPayloadBytes`、`outboxBackoffMs`、`outboxMaxBackoffMs`、`journalCleanupMs`、`stateDir`、`workerId`。
- **孤儿恢复保守策略**：执行中进程退出的 claim 记录（`phase=running`）重启后绝不重跑，入 outbox 标 `blocked`（`agent-stale-unknown` / `orphan-unknown`）；`recoverOrphans` 对同机属于本 Worker、租约过期且无 pending outbox 的 `claimed`/`running`/`stale` 任务同样只标 `blocked`，`exec` 不改跑、`agent` 不再 requeue（`orphanPolicy: 'requeue'` 仅兼容保留对 agent 不生效；`ignore` 可完全跳过孤儿检查）。带旧 `remote_id` 的任务继续跳过（保留旧 remote-agent 归属语义）。人工核对后再显式重新派单。

### 6.4 回滚

1. **npm 安装回滚**：`& $dsh plugin --profile desktop add '@wfcj/dsh-job-board@<上一版本>'`，重启 DSH。
2. **源码 / `file:` 开发者回滚**：`git -C <repo-root>\dsh-job-board checkout <上一个 tag>`，重新复制 `lib/` 到 profile，重启 DSH。
3. **副机离线目录回滚**：维护通道升级在安装失败时自动回滚到插件目录备份（`<插件目录>.bak-<时间戳>`）；手工回滚 = 停 DSH → 用备份覆盖回插件目录（或 `dsh plugin add` 上一版本 tgz）→ 重启 DSH。
4. **配置层**：改 `cordis.patch.yml` 前先备份（`.bak-<时间戳>`），回滚就是换回备份再重启。
5. **任务层**：状态写坏的条目用 `board_retry`（工具）或看板 UI 的「重派 / 打回」。`worker_control` 的动作只有 `drain / resume / cancel / tick / orphans / approve / revoke`，**没有 requeue**。
6. **插件层**：`plugin_manager` 里先 `disable` 再 `enable` 拿回干净实例——注意它不会替你清状态目录。

## 7. 手机扫码接入

让局域网内的 HarmonyOS App 通过一次扫码换到受限凭据（默认 `operator`：读全板 + 建 agent 单 + 自动派工；可选 `viewer` 只读），无需手填板子地址或暴露 admin token。协议细节见源码仓库 `docs/pairing-protocol-v2.md`（不随 npm 包分发）。

### 7.1 前置条件

1. 板子使用真实主机板（`tools/board_server.py` 默认 `--bind 0.0.0.0 --port 8965`），且已配置 `admin` token（`GP_BOARD_TOKEN_MAP.admin` 或 `GP_BOARD_TOKENS` / `GP_BOARD_TOKEN`）。**solo 本机板（127.0.0.1）不支持手机接入**。
2. Windows 防火墙放行入站 TCP `8965` 端口，手机与主机处于同一局域网网段（注意：当前为局域网内明文 HTTP，仅限受信任内网使用）。若前置反代并配置了 `GP_BOARD_TRUSTED_PROXIES`，反代必须覆写（不能透传）客户端 `X-Forwarded-For`，以防伪造头绕过配对限速或污染审计 IP。
3. 手机 operator 建单（`dispatch` 默认语义为 `auto`）后由**目标机内置 worker（`workerMode: 'on'`）拉取认领**；Host 不提供自动派工，`autoDispatch` / `dispatchRole` 仅为旧 profile 兼容键（加载不报错、不改变派工行为）。若目标机未开 worker，任务会停在 `queued`，需在目标机启用 `workerMode: 'on'` 或在面板处理。

### 7.2 出码入口（面板 / CLI）

- **面板入口**：点击看板顶部工具栏手机图标按钮 `📱` 打开扫码弹窗，默认生成 `operator` 角色一次性二维码（TTL 120 秒），支持切换 `viewer` / 多网卡 LAN IP、查看 120 秒倒计时与「换一张」刷新；若处于 solo 板、未配 admin token 或无可用局域网 IPv4，按钮自动禁用并给出提示。
- **CLI 入口**：
  ```powershell
  dsh board pair [--role operator|viewer] [--json]
  # 或在插件目录直接运行：
  node lib/index.js board pair --role operator
  ```
  终端将打印块字符二维码、板子地址、一次性 6 位配对码与倒计时提示；加 `--json` 输出契约 payload JSON。

### 7.3 凭据轮换与失效

- `viewer` / `operator` token 是**每设备随机令牌**（2.8.29 起，服务端只存 `sha256`），默认 7 天过期，可用 `POST /api/revoke` 单设备吊销；旧版 HMAC 派生 token 默认关闭（`GP_BOARD_LEGACY_APP_TOKENS=1` 才兼容）。
- **双板携带方式与 operator 发言约束**：Python 主机板与 Solo 本机板都接受 `x-board-token` 或 `Authorization: Bearer <token>`（两者都非空时 `x-board-token` 优先，Bearer 大小写不敏感；Bearer 只是兼容回退，不改变 LAN 明文 HTTP 的嗅探风险）。operator 的 `POST /api/say` 必须带 `task_id`，且目标任务必须由 operator 角色创建（同板所有 operator 设备视为同一操作员，不按单台设备细分隔离），每设备令牌指纹限速 20 次/分钟与 120 次/小时（`GP_BOARD_OP_SAY_MIN` / `GP_BOARD_OP_SAY_HOUR` 可调，最小 1），超限返回 `429 rate-limited` 并带 `Retry-After`。
- 手机凭据泄露或需要全员下线时，**轮换主机 admin token 并重启 `board_server.py`**，所有已签发的设备令牌立即失效（服务端返回 `401`），需重新扫码配对；只吊销一部手机用 `POST /api/revoke`（admin-only）。换机/令牌过期后重新扫码会拿到新令牌，但 operator 创建的任务仍归属 operator 身份，可继续发言。

### 7.4 常见排障

- **`410 code-expired`**：配对码 120 秒超时，请在面板点「换一张」或重跑 CLI 重新出码。
- **`409 code-used`**：配对码为一次性凭据，已被兑换过；请重新生成新码。
- **`429 rate-limited`**：同来源 IP `/api/pair` 或 `/api/pair/code` 超过 5 次/分钟，或全局活跃码超过 5 个，按 `Retry-After` 等待后重试；`operator` 建单超限（6 次/分、30 次/时或未终结任务 >20）也会返回 `429`。
- **点「换一张」没有换码**：当前码仍在有效期（剩余 >3s）且角色/LAN IP 未变时会直接复用，并在弹窗里提示「当前二维码仍有效」——这是为了避免连点耗尽板子的 5 个活跃码；改角色/改 LAN IP 或剩余 <3s 会自动重新出码。
- **board 重启后扫码**：2.9.2 起未消费配对码写入 `state.pair_codes`，TTL 内重启仍可兑换；已用码保持 `409`、过期码保持 `410`。若换了 `--state` 路径或删除了状态文件，旧码会变成 `404`，需重新出码。
- **手机扫码后连不上**：检查是否与主机在同一网段、Windows 防火墙是否放行 8965、以及主机是否存在多个网卡地址（可在弹窗下拉切换 LAN IP，例：`http://192.168.1.20:8965`）。

## 8. 发版前自检（给维护者，仅源码仓库）

> 以下命令与脚本（`plugcheck`、`check-text`、`pack-check` 等）仅在源码仓库根目录可用，**不随 npm 安装包分发**；npm 用户无需运行。

```powershell
cd <repo-root>\dsh-job-board
npm run gate     # check-identifiers --require-rules → check-text --require-git → plugcheck → check-ui-post-headers → check-invariants → check-maintenance-rules → client-render-smoke → check-deploy-defaults → npm test（全量测试）→ check-release-audit --strict → pack-check --require-rules
git tag vX.Y.Z && git push origin main --tags
```

版本号是**六处同步**：`package.json`、`lib/worker/version.js` 的 `VERSION`、`lib/client.js` 的 `CLIENT_VERSION`、`CHANGELOG.md` 顶部标题、`tools/board_server.py` 的 `SERVER_VERSION`、`lib/solo-board.mjs` 的 `SOLO_SERVER_VERSION` 回退常量。`plugcheck` 断言包名/工具/路由等，`check-text` 校验前四处（package.json 与 VERSION、CLIENT_VERSION、CHANGELOG 顶部一致），`check-maintenance-rules` 的 MR-01 进一步校验 `board_server.py` 的 `SERVER_VERSION` 与 `solo-board.mjs` 的 `SOLO_SERVER_VERSION` 回退常量，合计六处，并禁止部署脚本硬编码旧版本。

> 本地无共享盘时 `check-deploy-defaults` 会 fail-closed；仅调试时显式设 `DSH_ALLOW_SHARE_SKIP=1`（或 `--allow-share-skip`），输出 `INCOMPLETE — share: SKIPPED` 而非通过。正式发布由 `prepublishOnly` 以 `--require-share` 强制校验真实 `DSH_SHARE_DIR`，并追加 `npm run smoke`。

### 8.1 故障矩阵 smoke（v2.10.4 起默认执行）

- `scripts/dispatch-recovery-smoke.mjs` 已在 v2.10.4（Issue #10）重写为当前内置 Worker 一体化故障验收：自包含零外部服务（临时状态目录 + 本地回环 HTTP），不依赖 `GP_ACCEPT_FIXTURES`；需要 Python 3（`DSH_PYTHON` 或 `python`/`python3`/`py -3`）以拉起 `tools/board_server.py` 跑双板矩阵，找不到 Python 时直接 FAIL 而不是 SKIP。
- 覆盖：双板（solo-board.mjs 与 board_server.py）同一契约矩阵（claim 发放单调 `lease_epoch`、beat/mark 强校验与 409 诊断、旧 epoch 延迟写不改状态、同 epoch 同终态幂等、attach/释放重认领轮换 epoch、旧协议 Worker holder-scoped 兼容与 attach 后被 fence、`allowLegacyWorkers=false` 严格模式拒旧版 claim、旧状态文件缺字段迁移后过期接管、无 holder 写入不得覆盖新 attempt）；内置 Worker 端到端（双 Worker 抢占、claim 响应丢失对账恢复、心跳 409 立即停止本地执行、断网 pending outbox 持久化 + 重启补写、ACK 丢失后幂等重试、崩溃重启后 agent 结果未知保守标 `blocked(agent-stale-unknown)` 不重跑）；以及 journal/outbox 本地行为（白名单 payload、容量裁剪、ACK/拒绝清理、TTL、损坏隔离、不可写降级告警、按 `machine + workerId` 隔离）。
- `scripts/smoke-all.mjs` 已把 `dispatch-recovery-smoke` 放回默认列表并清空 `SKIP`；CI `.github/workflows/plugcheck.yml` 的对应步骤已从占位 `echo SKIP` 改为真实执行 `node scripts/dispatch-recovery-smoke.mjs`。这是 CI/门禁合同变更，已逐条登记在 `CHANGELOG.md` v2.10.4。
- 维护约定：任何 smoke 失败必须修复或在改动里显式说明，不得改回 SKIP/echo 占位；需要外部服务的测试用本地回环或临时目录，不接真实作业板、不打印凭据。
