# Issue #10 实施与验收记录（v2.10.4）

- 分支：`feat/v2.10.4-issue10`；基线：`833947aeaf32b51dd2c4931a4763c0d2882609db`（v2.10.3 冻版 `72e653a` + 证据提交）。
- 阶段提交：
  - Track A（fencing / journal+outbox / 旧派工清理）：`d45f6f7`
  - 建单核心与共享机器身份：`6fadaee`
  - 部署文档 / 运维手册 / API 契约 / v2.10.4 版本号：`cef8334`
  - 故障矩阵重写、默认 smoke/CI 接线、行为级回归与 required-cases、契约测试预期同步：本提交（`git log -1`）
- 范围：仅本 worktree 内 `lib/`、`tools/`、`scripts/`、`test/`、`README.md`、`CHANGELOG.md`、`docs/operator-playbook.md`、`docs/api-contract.md`、`docs/issue-10-acceptance.md`、`package.json`、`.github/workflows/plugcheck.yml`。未改 `docs/audit-*`、其它 worktree、主仓、真实 profile；未 push/tag/Release/publish。
- 机器信息：本文只记录逻辑名（solo / Python 板 / Worker），不含个人目录、内网地址或真实主机名。

## 1. 逐项落地（#10-1 ～ #10-5 与异构设备）

### #10-1 跨步骤派工可恢复（数据完整性）

- `lib/worker/worker-journal.js`（新，零第三方依赖）：复用 `lib/state-file.mjs` 锁写；`journal/<machine>__<workerId>.json` 元数据 + `payload/` 受限正文；`createWorkerJournal` 提供 `recordClaim / markClaimPhase / enqueueOutcome / readOutboxPayload / ackOutbox / rejectOutbox / cleanupExpired / status`。
  - 只存 machine / workerId / taskId / attemptId / leaseEpoch / holder / protocol / phase / 时间戳 / outcomeDigest / status；payload 正文经白名单裁剪（不含 `goal`、`maint_ticket`、`token`、环境变量），单 payload 上限默认 64 KiB（超出按字段裁剪并保留状态字段），TTL 默认 24h，最多 500 条。
  - 默认路径 `worker.stateDir`（未配置时用户级 `%LOCALAPPDATA%/dsh-job-worker` 或 `~/.dsh-job-worker`），按 machine + workerId 隔离；目录 0700 / 文件 0600 为 best-effort（不支持的平台忽略 chmod 错误）。
  - 损坏文件隔离为 `*.corrupt-<ts>`、记录诊断并从空账重建；目录/文件不可写时 `journal.degraded=true` 并告警，降级到内存队列继续投递，不静默丢任务。
- `lib/worker/worker.js`：claim 成功后先原子 `recordClaim` 再执行；`reconcileJournalClaims / reconcileLostClaim` 处理 claim 响应丢失与重启后对账（板端仍 claimed/running、holder 为本实例且未过期则恢复执行并计入 `claimsRecovered`；否则清本地记录安静退出）。
- 终态（done/failed/blocked/cancelled）先写 pending outbox 再 `mark`；`flushOutbox` 按 `outboxBackoffMs`（默认 1s 起）至 `outboxMaxBackoffMs`（默认 60s）退避重试；重启后由同一 `stateDir + machine + workerId` 继续补写；仅板端确认（含幂等 200）才 `ackOutbox` 清 payload；永久拒绝（409 epoch/holder/票据失效）记诊断并清理，不无限重放；重试不阻塞心跳/其它任务。
- 孤儿恢复保守：`recoverOrphans` 对中断/过期 attempt 不自动重跑；agent 结果未知统一 `blocked` + `agent-stale-unknown`（给人工核对与显式重新派单指引），exec 过期标 `blocked`（`orphan` / `orphan-stale`）；legacy `remote_id` 任务继续跳过；`orphanPolicy:'requeue'` 仍可加载但不再对 agent 生效；`orphanPolicy:'ignore'` 仍可完全跳过。
- 清理：启动与周期 `cleanupExpired`（`journalCleanupMs` 可配）删除过期 claim/outbox 及对应 payload 并写诊断。

### #10-2 调度所有权（fencing）与旧派工残留清理

- 双板 `lib/solo-board.mjs` 与 `tools/board_server.py`：
  - 任务新增持久字段 `lease_epoch`（单调递增）与 `lease_protocol`（0/2）。claim / take / attach / 过期回收重排时递增并持久化；旧状态缺字段迁移为 0；`import-state` 兼容。
  - claim 响应携带 `lease_epoch`、`lease_protocol`、`fenced`、`holder`（新协议 claim 为 `fenced=true, lease_protocol=2`）。
  - 新协议 Worker（`WORKER_PROTOCOL = 2`；claim 请求与 `/api/caps` 上报 `protocol: 2`、`fencing: true`、`capabilities.leaseEpoch` 等；`lib/worker/transport/http.js` 透传协议字段）的 `beat`（含 `progress`）与 `mark`/`release` 必须带当前 epoch，板端强校验：
    - 缺失 epoch → `409 lease-epoch-required`；epoch 过期 → `409 lease-epoch-stale`；非整数/负数 → `400 invalid-lease-epoch`；均不改状态与 progress。
    - 同 epoch 同终态重复 `mark` → `200 {"idempotent":true,...}`（载荷不同附 `ignoredChangedPayload:true`，首次终态为准）；活跃 `claimed`/`running` 任务一律 `409 task-active` 禁止经 `mark` 直接 `superseded`（须先 `release`），非活跃任务归档不校验 epoch。
    - 对已 fenced attempt，`mark`/`release` 的 epoch 校验先于 identity/machine/holder/终态分支（双板一致）；因此旧 epoch 在任务终态后到达仍是可诊断 `lease-epoch-stale`，旧持有者跨机延迟写不会被泛化为机器不匹配/终态冲突；无 holder 的过期回收/延迟写无法覆盖新 attempt。
  - `attach` 递增轮换 `lease_epoch`、将 `lease_protocol` 升为 2 / `fenced=true`、清空 holder 并置 running；旧持有者/旧 epoch 延迟写被 409 拒绝且不改状态。
- 异构设备 / 新旧 Worker 混跑：
  - 板端记录每个 caps 来源协议（`caps.protocol` / `caps.fencing`）；未上报 protocol 视为 0（旧协议），默认仍可 claim（`allowLegacyWorkers` 默认 `true`，`minWorkerProtocol` 默认自动 = 0），但 `fenced=false, lease_protocol=0`，只保留 holder-scoped 兼容、**不具备 fencing 保护**。
  - 一旦任务被新协议 claim / `attach` / 接管，旧 Worker 的不带 epoch 延迟写入被 `409 lease-epoch-required`（或过期 epoch `lease-epoch-stale`）拒绝，holder 变化同样被拒。
  - 严格模式：Host 配置 `allowLegacyWorkers:false` 或 `minWorkerProtocol:2`（`team.config` 或 `worker` 子块）；Python 板环境变量 `GP_BOARD_ALLOW_LEGACY_WORKERS=0` / `GP_BOARD_MIN_WORKER_PROTOCOL=2`；旧协议 claim 返回 `409 legacy-worker-disabled`，任务保持 queued。
  - 告警/能力：Worker 每次启动通过 `/api/caps` 上报协议/能力；Host `doctor` 点名在线但未上报 fencing 能力的旧协议副机，明确提示「不具备 `lease_epoch` 保护，请升级」；不会静默假装旧 Worker 有保护。
- 清理误导残留（`lib/index.js` 等）：删除 `autoDispatch` / `dispatchRole` 行为与告警；旧 profile 带这两个键可兼容加载、不崩溃、不改变「各机内置 Worker（`workerMode:'on'`）认领任务」的派工路径；doctor/提示改为启用内置 Worker 的迁移指引。`scripts/config-persist-smoke.mjs` C1/C2/C3 旧“role 被采纳/覆盖”断言按新契约改为“旧键被忽略、不再写回”。

### #10-3 架构治理（统一建单与共享机器身份）

- `lib/dispatch-service.js`（新）：单一建单核心。导出 `dispatchTask`（`board_dispatch` 工具适配）、`uiCreateTask`（`/api/board/ui/create` 路由适配）、`buildBoardCreatePayload`、`planMachine`、`computeBusyByMachine`、`hostHasWorker`、`normalizeGoal`、`normalizeDispatchMode`、`resolveMachineLoose/Strict`、`extractMachineAgentModels`、`extractMaintTicketTaskId`、`cleanAlias`、`WORKLOAD_*` / `ETA_OVERHEAD_SEC` 等。统一机器归一/别名、maint 模式与票据规则、agent 模型 allowlist 校验、R4 能力/ETA 选机、goal/payload 裁剪与错误码。`lib/index.js` 两入口改为薄适配（净减约 600 行），仍保留原路由/工具名/返回字段装配方式。
  - 既有行为微调（已在 CHANGELOG 契约变更列明）：`/api/board/ui/create` payload 现始终带 `model`（exec/maint 为 `''`，与 `board_dispatch` 对齐）；无内置 Worker 时的拒绝提示统一改为启用内置 Worker，不再提 autoDispatch。
  - 范围说明：Host 工具与 Host HTTP 路由共用同一核心；solo 本机板的 `/api/create` 仍是 solo-board 内部本地建单（无远端机器/模型选机语义），本版未改走 dispatch-service，留作架构备注。
- `lib/machine-identity.js`（新，浏览器安全纯 ESM，无 Node 专有导入）：`cleanAlias / normalizeMachineToken / squeezeMachineKey / machineIdKey / buildMachineIdentityIndex / taskMachineKey / annotateMachineLoads / makeMachineLabeler`。
  - Host 快照为机器标注规范 `key`/`busy`/`online` 等、为任务标注 `machineKey`；machine id 为主键（大小写/实例后缀归一），alias 仅用于解析与展示，不参与计数身份，空 label 回退规范 id，不产生幽灵机器或重复计数。
  - `lib/client.js` 在跑计数改为读取服务端标注的 `m.busy` 与真实 `claim/current` 状态任务归属（`task.machineKey`），不再用显示标签 `mLabel` 反推；`mLabel` 仅保留展示映射。相关旧测试与 `scripts/client-render-smoke.mjs` 断言同步更新。

### #10-4 部署安全文档

- `README.md`、`docs/operator-playbook.md`、`docs/api-contract.md` 更新为当前事实（不堆版本流水账）：
  - 三套可照抄部署对照：① 可信脚本自动放行（`approvalMode:'auto'` + `execAutoAllowlist`、`allowInline:false`）；② 人工审批（`approvalMode:'manual'` allowlist + `agentApproval:'confirm'` + 本机 `worker_control action=approve` + `agentAllowlist`/预算）；③ 低权限 OS 账户或独立容器/VM 隔离（专用非管理员账户、最小 ACL/挂载、出站防火墙、板子 token/TLS 边界、收紧 `stateDir`/`maintenanceEnabled`）。
  - 明确边界表：`allowedRoots` / `sh_run` 只是路径/命令白名单，**不是沙箱**；`execAutoAllowlist` / `approvalMode` 是应用层闸门；OS 账户 / 容器 / VM 才是安全边界。
  - 运维手册新增异构设备滚动升级顺序（先逐台升级副机 Worker 并核对 doctor 能力 → 再切严格模式/全部升级）、协议保护矩阵、旧 Worker 无 fencing 的限制与人工处置 `agent-stale-unknown`；补充 `worker.stateDir` / journal / outbox 行为、TTL、容量、损坏与降级；错误码/排障更新 409 fencing / `legacy-worker-disabled`。
  - API 契约新增 §4.4 Worker 协议 caps 字段与 §6.4 租约 fencing/兼容规则（新字段、claim/beat/mark 规则、幂等、400/409 错误码、`superseded` 例外、旧协议限制）。

### #10-5 故障验收与 CI

- `scripts/dispatch-recovery-smoke.mjs` 重写为当前内置 Worker 一体化故障矩阵：自包含（临时状态目录 + 本地回环 HTTP；solo 板进程内、`tools/board_server.py` 子进程），零外部服务、不读写真实凭据/真实状态目录、不依赖 `GP_ACCEPT_FIXTURES`、不 SKIP（缺 Python 直接 FAIL）。
  - 双板核心矩阵：claim 发放单调 epoch、beat/mark 强校验、旧 epoch 延迟写 409 且不改状态、同 epoch 幂等、attach 轮换、re-claim/release 轮换、旧协议兼容与 attach 后被 fence、严格模式拒旧版 claim、旧状态迁移与过期接管、无 holder 路径不得覆盖新 attempt、契约错误码。
  - 内置 Worker 真实 HTTP：双 Worker 抢占、claim 响应丢失对账恢复、attach 后旧 Worker 心跳 409 即停、断网 pending outbox、重启补写、ACK 丢失幂等、重复回执不重复副作用、重启后 agent stale 保守 `blocked(agent-stale-unknown)`、新协议 Worker 对 Python 板完整交付。
  - Journal 行为：TTL 清理、payload 白名单与裁剪、损坏隔离、不可写降级告警、同机不同 `workerId` 隔离。
- 接线：`scripts/smoke-all.mjs` 中 `dispatch-recovery-smoke` 从长期 `SKIP` 移到默认 `buildCases`；`.github/workflows/plugcheck.yml` 用真实 `node scripts/dispatch-recovery-smoke.mjs` 替换 `echo SKIP` 占位。CI/门禁脚本/旧断言改动均属合同变更（见 CHANGELOG 与提交信息，待人工审批审计）。
- 新增行为级回归并登记 `test/required-cases.json`（共 123 个文件 / 355 条标记，含 3 个新文件）：
  - `test/worker/lease-fencing-dual-board.test.mjs`（solo + Python 双板各 4 条，共 8 测试）
  - `test/worker/worker-journal-outbox.test.mjs`（7 测试）
  - `test/worker/v2104-fault-matrix-smoke.test.mjs`（3 测试）
  - 另本版 Phase A/B 已新增 `test/worker/v2104-issue10-host-dispatch-cleanup.test.mjs` 与 `test/worker/machine-identity-dispatch.test.mjs`。

## 2. 实测结果（2026-12-21，本 worktree，Windows + PowerShell 7 + Node 22 ESM + 本机 Python 3）

| 命令 | 退出码 | 结果摘要 |
|---|---|---|
| `node --test test/worker/lease-fencing-dual-board.test.mjs` | 0 | tests 8 / pass 8 / fail 0 / skipped 0（solo 4 + python 4） |
| `node --test test/worker/worker-journal-outbox.test.mjs` | 0 | tests 7 / pass 7 / fail 0 / skipped 0 |
| `node --test test/worker/v2104-fault-matrix-smoke.test.mjs` | 0 | tests 3 / pass 3 / fail 0 / skipped 0（真实执行矩阵约 6.3s） |
| `node scripts/dispatch-recovery-smoke.mjs` | 0 | `dispatch-recovery-smoke: 109/109 PASS, 0 FAIL`（约 6.3s） |
| `npm test`（`node --test "test/worker/*.test.mjs"`） | 0 | tests 1070 / pass 1067 / fail 0 / skipped 3 / todo 0，约 64s |
| `node scripts/smoke-all.mjs` | 0 | `smoke-all: 16/16 passed`，含 `PASS dispatch-recovery-smoke 6.3s`（另有 board-server-smoke、solo-board-smoke、acceptance 等 15 项） |
| `node scripts/config-persist-smoke.mjs` | 0 | 11 passed, 0 failed（C1/C2/C3 改为旧键被忽略的新契约） |
| `node scripts/check-text.mjs` | 0 | PASSED（487 warning，均为历史文档/基线既有提示；本版改动文件无 error） |
| `node scripts/plugcheck.mjs` | 0 | PASS（tools=18, routes=38）；运行期安装完整性告警来自工作区遗留的 ignored `install-manifest.json`（2.10.3 旧清单，非 tracked 文件），不影响通过 |
| `node scripts/check-ui-post-headers.mjs` | 0 | checked=8 post=2 violations=0 |
| `node scripts/check-invariants.mjs` | 0 | 8 项全部 PASS |
| `node scripts/check-maintenance-rules.mjs` | 0 | MR 10/10 PASS（tests=122 registered，rules doc active） |
| `node scripts/client-render-smoke.mjs` | 0 | 114/114 项 PASS（插件 v2.10.4 常显于面板标题区） |
| `node scripts/worker/check-identifiers.mjs`（不带 `--require-rules`） | 0 | 扫描 1001 个 tracked 文本文件，0 命中（规则 20 条，含内置凭证规则） |
| `DSH_ALLOW_SHARE_SKIP=1 node scripts/deploy/check-deploy-defaults.mjs` | 0 | INCOMPLETE — share 检查按显式豁免跳过（未校验共享盘镜像；不计作 PASS，发布前需带 `DSH_SHARE_DIR` 复跑） |
| `node scripts/worker/check-identifiers.mjs --require-rules` | 1 | 环境未配置 `DSH_INTERNAL_IDENTIFIERS` 且无未入库的 `.internal-identifiers.local.json`；组织内部标识规则 fail-closed（无法在无规则文件时执行，未绕过） |
| `node scripts/worker/pack-check.mjs --require-rules` | 1 | 同上：未配置内部标识规则，fail-closed 阻断 |
| `node scripts/check-release-audit.mjs --strict` | 1 | 等待 `docs/audit-2.10.4/summary.md` 与 `docs/audit-2.10.4/counterproof/summary.json`（由后续独立审计/发布流程生成；本任务不创建审计证据） |
| `node scripts/deploy/check-deploy-defaults.mjs`（无豁免） | 1 | `DSH_SHARE_DIR` 未设置，share 镜像检查不可跳过（环境限制，未改变默认 fail-closed） |

- `npm test` 的 3 个 skipped 均与本版改动无关：2 条 heavy 集成（`DSH_HEAVY_EXEC_TESTS=1` 才跑）+ 1 条符号链接测试（当前账户不能创建文件符号链接）。它们不计入 PASS。
- 口径（范围/规则/排除项）：以上 identifier 扫描仅针对当前 staged/tracked 文本（1001 个文件）在 20 条内置凭证规则下 0 命中；**未扫描** git 历史、未跟踪/忽略文件、构建产物、tarball 与外审副本；组织内部标识规则因环境缺规则文件**未执行**，不能推出“全仓清零/零风险”。

## 3. 修前红灯证据（基线 `833947a`，在隔离导出目录中运行同一套新测试）

将基线 `833947a` 用 `git archive` 导出到工作区内临时目录，复制本版 3 个新测试文件后执行 `node --test`：

- `lease-fencing-dual-board.test.mjs` → exit 1：`SyntaxError: The requested module '../../lib/worker/worker.js' does not provide an export named 'WORKER_PROTOCOL'`（基线不存在协议/epoch 概念；tests 1 / pass 0 / fail 1）。
- `worker-journal-outbox.test.mjs` → exit 1：`ERR_MODULE_NOT_FOUND` 找不到 `lib/worker/worker-journal.js`（基线无持久 journal/outbox）。
- `v2104-fault-matrix-smoke.test.mjs` → exit 1：3 项全失败（0 pass / 3 fail）；`smoke-all.mjs --list` 输出旧基线 `skip dispatch-recovery-smoke  legacy harness（v1.2.0 时代）...`，CI 仍是 SKIP 占位；旧 legacy harness 不输出新矩阵汇总。
- 黑盒探针（直接 HTTP 调基线 `startSoloBoard`，脚本退出码 0，以下为基线实测输出）：
  - `RED1 baseline claim status=200 has_lease_epoch=false has_fenced=false`
  - `RED2 baseline mark with stale lease_epoch=0 status=200 ok=true`（板端忽略未知 epoch，旧 attempt 可成功写终态）
  - `RED3 baseline attach after claim status=200 has_lease_epoch=false`（attach 不轮换任何 epoch）
  - `RED4 baseline holderless mark epoch=999 status=400`（仅泛化 400，不是可诊断的 `409 lease-epoch-required`）
- 同一组新测试在本版全绿（见上表 8/8、7/7、3/3；故障矩阵 109/109）。
- 临时导出目录与临时输出文件已删除；未改动基线/审计证据。

## 4. 合同变更清单（人工审批核对用）

1. 持久化/API schema：新增任务字段 `lease_epoch`（number）、`lease_protocol`（0/2）；claim/attach 响应新增 `lease_epoch` / `lease_protocol` / `fenced` / `holder`；`/api/caps` 可带 `protocol` / `fencing` / `capabilities`；`worker_status` 新增 `journal` 与 `stats.claimsRecovered` 等字段。
2. 新错误语义：`409 lease-epoch-required`、`409 lease-epoch-stale`、`409 legacy-worker-disabled`、`400 invalid-lease-epoch`、重复终态 `200 idempotent:true`（内容不同附 `ignoredChangedPayload:true`）、活跃任务 `mark superseded` → `409 task-active`（须先 `release`）、无 `machine`/`holder` 的 `mark`/`release` → `400 identity-required`（回环豁免已取消）。
3. 默认值：`allowLegacyWorkers` 默认 `true`（兼容旧 Worker，但旧协议 claim 无 fencing）；`minWorkerProtocol` 默认自动 0；`orphanPolicy:'requeue'` 对 agent 不再生效；journal TTL 24h、payload 64 KiB、最多 500 条、退避 1s→60s；默认 `stateDir` 用户级目录。
4. Agent 孤儿/中断：结果未知统一 `blocked` + `agent-stale-unknown`，不自动重跑；exec 过期 blocked（`orphan` / `orphan-stale`）；legacy `remote_id` 仍跳过。
5. 建单工具/路由：`/api/board/ui/create` 建单 payload 始终含 `model`（exec/maint 空串）；无内置 Worker 报错文案统一改为启用内置 Worker；旧 `autoDispatch` / `dispatchRole` 被忽略且不再写回。
6. 旧断言更新：`scripts/config-persist-smoke.mjs` C1/C2/C3（dispatchRole）；`test/worker/orphan-recovery.test.mjs`、`test/worker/board-options-no-remote-agent.test.mjs`、`test/worker/board-state-matrix-full.test.mjs`、`test/worker/check-text-and-client-fixes.test.mjs`、`scripts/client-render-smoke.mjs`（保守 blocked、旧派工警告、`m.busy/machineKey` 计数口径）。未放宽安全/正确性断言。
7. CI/门禁：`scripts/smoke-all.mjs` 默认集合新增 `dispatch-recovery-smoke`、SKIP 清空；`.github/workflows/plugcheck.yml` 真实运行故障矩阵；`scripts/dispatch-recovery-smoke.mjs` 替换 legacy harness。此项属门禁/工作流变更，需人工审批审计。
8. 版本：`package.json`、`lib/worker/version.js`、`tools/board_server.py`、`lib/client.js`、`lib/solo-board.mjs` 版本字符串同步 2.10.4；新增 `CHANGELOG.md` v2.10.4 条目与本文档。

## 5. 未解决 / 风险 / 需决策

- **无法在本环境完成的发布前门禁**：组织内部标识规则缺失导致 `check-identifiers --require-rules` / `pack-check --require-rules` fail-closed；`DSH_SHARE_DIR` 未设置导致共享盘镜像检查只能显式豁免（INCOMPLETE）；`check-release-audit --strict` 等待后续 v2.10.4 独立审计留档。以上需 Lead/用户在具备环境与审计流程后复跑，本记录不宣称发布就绪。
- **真实多机/真机人工验收未做**：本机只有单机自动化与模拟断网/重启/旧协议请求；跨物理机时钟偏差、真实网络分区、不同 OS 文件系统 chmod/rename 语义、真实 DSH GUI 下派工弹窗体验与旧 Worker 混跑告警展示仍需真机/人工验收。
- **旧 Worker 限制**：默认 `allowLegacyWorkers:true` 期间，未升级旧 Worker 的 claim 无 fencing 保护，仅 holder-scoped；需按运维手册滚动升级顺序先升级副机 Worker，再切严格模式。严格模式将拒绝所有旧协议副机，切换前须确认 doctor 无旧协议在线副机。
- **claim 响应丢失恢复边界**：对账只认「板端仍为 claimed/running 且 holder 为本实例且租约未过期」；若此时租约已过期并被回收/接管，Worker 不会恢复执行，原任务结果未知需人工处理（不会重复副作用）。
- **journal 降级**：磁盘不可写时降级内存队列并告警，此时进程崩溃仍可能丢结果（与降级前相比无持久性）；`journal.degraded=true` 需运维介入。payload 在 ACK 前若文件损坏按 `payload-corrupt` 记录，无法自动补写原结果。
- **solo 本机板建单**：`/api/create` 已复用共享建单核心的校验与组装（`validateCreateRequest`/`normalizeCreateBody`：机器须已登记、goal 上限、maint 规则与票据、payload 字段一致）；选机/ETA/模型白名单仍需 Host 侧决定，直接调用 solo API 时由调用方显式给出已登记机器与模型。solo 面板自身不提供 Host 式选机下拉，如需完全共用选机体验应另行设计前端协议。
- **Windows ACL / 磁盘降级**：POSIX 0700/0600 在 Windows 不收紧 DACL，`journal.permissionModel` 明确为 `windows-acl-inheritance` 并提示把 `stateDir` 放到仅当前账户可读目录；磁盘不可写时降级内存队列会持续告警，进程崩溃仍可能丢结果；`outbox-full`（超过 `journalMaxEntries`）同样降级内存并告警，需调大上限/清理目录。
- **真实审计/发布动作未执行**：未 push/tag/Release/npm publish，未改真实 profile/共享盘，未创建 `docs/audit-2.10.4`。CI workflow 与门禁脚本变更需人工审批后再跑发布链路。
