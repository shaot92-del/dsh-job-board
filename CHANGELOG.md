## v2.10.7 — 2027-01-01（DSH 0.4.0 `ctx.agents.create` 兼容适配、旧版回退与 worker 工具限制 fail-closed 安全加固）

### 兼容性与正确性

- **DSH 0.4.0 `ctx.agents.create` 适配（PR #34，`54bcd96` + `cd50171` / merge `fc30565`）**：`lib/worker/agent-runner.js` 的 DSH 适配层在 DSH 0.4.0+ 优先走 `ctx.agents.create(...)`，并保留 DSH 0.3.x `ctx.agentLoop.createAgent(ctx, options)` 回退；`agents` / `agentLoop` / `agentPresets` / `sessions` 等服务改为每次调用现查（动态获取，不缓存晚注册的 `null`），同一 host 在服务晚注册或被替换后可自动切到优先路径。0.4.0 路径通过 `ctx.agentPresets.resolve/mount` 在创建前落实 worker preset，`agent/created` 监听器按 DSH 0.4.0 语义在创建提交前被 await；0.4.0 起的 agent 取消统一带 `cause`（`cancel({ kind: 'user' })`），旧版路径维持无参取消。运行期 `agent/error` 的 `{ agent, turn, step, error }` 载荷归因到对应会话，报 `agent-error` 而不伪装 `done`。新增 `test/worker/agent-host-dsh040.test.mjs` 与 `test/worker/index.test.mjs` 扩展，`test/required-cases.json` 登记 DSH040-01～DSH040-10；零新运行时依赖。

### 安全加固

- **worker 工具限制 fail-closed（`cd50171` / PR #34）**：DSH 0.4.0 下 `tools.restrict({ deny })` 只过滤继承层，agent 自己 `ctx` 上注册的 own 层工具不受 `deny` 约束；`lib/index.js` 因此不再把 `board_*` 写工具注册进 worker 会话的 own 层，worker 会话只继承全局注册并由 `WORKER_SESSION_DENY` 遮掉 `worker_control`、`board_dispatch`、`board_claim`、`board_beat`、`board_done`、`board_fail`、`board_retry`、`board_attach` 等写/控制工具（操作员/主会话的 own 层注册不受影响）。`lib/worker/index.js` 的 `agent/created` 处理在缺少 `actx`/`actx.tools`、`tools.restrict` 不可用或返回非函数、preset 未配置/解析失败（`agent-preset-required` / `agent-preset-unavailable`）等任何无法确认限制已生效的分支，一律标记限制失效、尽力取消并以 `WORKER_TOOL_RESTRICT_FAILED` 抛错否决创建（DSH 0.4.0 的创建前监听器据此拒绝创建，不留下可被 `followup` 唤醒的未受限制会话）；非预期内部错误同样按 fail-closed 向上抛，不回落为未受限会话。

### 测试与验证口径

- **PR #34 阶段实测（非最终默认档整链）**：PR #34 阶段的独立 tester 复验记录为 1150 tests / 1146 pass / 4 skip（4 条为预期/环境跳过，skip 不计 PASS）；该数字属于 PR #34 合并前阶段，不等同于 v2.10.7 最终候选 HEAD 的默认档 `npm run gate` 整链结果。最终候选 HEAD 的整链由独立 Agy Orchestrator tester 实跑，结果以外部状态卡/发布交接单为准，本条目与仓库留档不预写该结果。

### 发布审计留档与豁免边界

- **v2.10.7 审计留档**：新增 `docs/audit-2.10.7/summary.md`、`docs/audit-2.10.7/counterproof/summary.json` 与 `docs/audit-2.10.7/counterproof/release-waiver.json`。人类维护者本人（唯一发布审批人）提前书面批准签署豁免（`approval_ref=human-approval-20270101-v2107-waiver`，`approved_at=2027-01-01T17:58:56+08:00`），仅覆盖 D1–D8 多机真机矩阵：v2.10.7 是 DSH 0.4.0 `ctx.agents.create` 兼容发版，DSH 0.4.0 真机在线派工 E2E / D3–D6 当前为 `PENDING`，待 v2.10.7 发布并升级从机后立即真机复测闭环；本轮不伪造真机新执行。`freshly_executed=0`、`carried_over=8`、`waived_rows=D1..D8` 如实登记，D1–D8 保持 `NOT_RUN` / `BLOCKED`、不计真机 PASS；D9–D12、A1 未纳入本次豁免且保持 `NOT_RUN`。任何 P0/P1 不豁免。`check-release-audit --strict` 依据该 waiver 输出 `PASS_WITH_WAIVER`（≠ 无豁免 PASS / ≠ 真机 PASS / ≠ 发布授权，`release_authorization_status=NOT_GRANTED`）。
- **已知限制与未验证项**：DSH 0.4.0 真机在线派工 E2E 与 D3–D6 尚未在真机执行，须待 v2.10.7 发布并升级从机后立即实测闭环；D1–D8 本版按上述书面 waiver 豁免，不声称真机 PASS。本轮无新 GUI 改动：v2.10.6 Track B GUI 人工验收为上一版实测结论，不冒充本轮新测。`verify:public` 待正式发版后由发布门闭环。历史 `check-text` WARN、deploy 历史 WARN 与默认档 skip（含 `pickLatestTarball` 符号链接 skip）均不计 PASS。

## v2.10.6 — 2026-12-29（doctor-rescue 并发时序稳定、交接快照治理、BoardServer 机器名归一与 Track B 版本徽标反馈闭环）

### 测试与门禁可靠性

- **doctor-rescue 并发/重负载时序稳定（PR #29，`6ac25f5` / merge `5f6c8dc`）**：仅调整 `test/worker/doctor-rescue.test.mjs`（+20/−6），不改产品逻辑。`B1D-RESCUE-02` 并发 3 路 doctor 子场景原先依赖「120ms 墙钟内 `setInterval(20ms)` 至少触发 3 拍」，在 Windows 并发调度下定时器可能合并/延迟而假失败；现改为事件驱动等待（in-flight 查询等待事件循环真实跑满 `REQUIRED_EVENT_LOOP_TICKS=3` 个 interval 拍才返回），并在 `finally` 清理 ticker，同时保留单飞去重（`execCalls===1`）、超时/缓存断言。`B1D-RESCUE-HEAVY`（仅 heavy 档）真实 pwsh 冷启动查询超时上限由 5000ms 放宽至 20000ms，仍要求真实 pwsh 正常退出并落入「未布置」分类，超时错误不会被误判通过。

### 文档与治理收口

- **交接快照治理同步（PR #30，`1213eec` / merge `273b304`）**：`docs/HANDOFF.md` 收敛为当前快照（+17/−21 行）；本合并 diff 仅此一文件（未改 `AGENTS.md`）。将 v2.10.5 发布事实、GitHub Packages 第二渠道镜像/可见性待办、`verify:public` 未完全闭环与下一阶段任务从流水账整理为交接状态，并继续执行交接 ≤40 行、不写绝对路径/凭据的纪律。

### 正确性修复

- **BoardServer create/claim 机器名归一（PR #31，`d231c28` / merge `eb7cc24`）**：`tools/board_server.py` 的 `do_claim` 与 `do_create` 在 `with STATE_LOCK:` 临界区内、查找/写入任务与事件之前调用 `_canon_machine(machine)`（合计 +7 行），复用 `STATE["machines"]` 已有规范键写法或 `MACHINE_ALIASES`，修复小写/大小写变体（如混合大小写规范键与小写入参）把同一台机器的 `task.machine`/`owner` 与事件写成重复记录的问题。未登记机器保留原名、不新增别名、不静默小写；`task_id`（含混合大小写）逐字保留，200 响应结构、错误码、权限/票据/lease/fencing 语义不变；历史 `state.json` 已有分裂任务不迁移、不清理。`test/worker/machine-map.test.mjs` 新增 5 条行为回归（+203 行；覆盖 create/claim 规范键归一、未登记/空机器名保留、running 续租、别名注入及 `task_id` 原样），已由独立 tester 定向验证。

### Track B — 版本徽标自检反馈闭环与可选原生详情入口（TODO-2104-07，P2 UX；PR #32，`126796d` / merge `da6c1b3`）

- **本地自检反馈（`lib/client.js`）**：保留原生版本徽标 `<button>` 与「有更新」→ 升级指引分支；无更新/离线点击后立即显示「自检中…」并设 `aria-busy="true"`，同步重新请求 `/summary` 与 `/doctor`；仅当本次真实 `/doctor` 回包 `ok===true` 且带 `checkedAt` 时显示「已自检 · HH:mm」（本地时间），网络异常、离线回包、`ok:false` 或缺少 `checkedAt` 显示可辨的「自检离线 / 自检失败 · 点击重试」并允许重试，不误报成功；在途连点合并/忽略，旧响应与卸载后响应不覆盖新状态；徽标旁常驻 `role="status" aria-live="polite"` 容器（空态 `:empty` 不占位）；补充可辨 `:hover/:active`（边框、下划线、按压位移/内阴影）与 `prefers-reduced-motion` 取消 spinner 动画/过渡；spinner 对读屏隐藏。
- **可选原生插件详情入口（`lib/client.js`）**：升级指引「方式一」旁仅在 `typeof ctx.get === 'function'` 且 `ctx.get('pluginNavigation').openBundle` 为函数时条件渲染「打开原生插件详情」按钮，点击调用 `openBundle('@wfcj/dsh-job-board')`；旧宿主/无授权/无该方法时不渲染，保留原三条文档路径；不直接调用 `ctx.layout.selectPanel('plugins')`，不把无更新点击改成跳走。
- **行为回归（`test/worker/console-update-notice.test.mjs`、`test/required-cases.json`）**：新增 CU-05～CU-08（假 DOM 夹具）覆盖 pending/`aria-busy`/status、真实 `checkedAt` 本地时间、Enter/Space、连点抑制、旧响应不覆盖、抛错/离线/`ok:false`/缺 `checkedAt` 不误报成功并可重试至成功、有更新分支保持、原生详情按钮条件渲染/包名调用/旧宿主降级及样式/减少动效静态断言。零新依赖，不改服务端/API。
- **文档与人工验收签收**：同步 `docs/architecture/adr/ADR-004-console-update-notice-boundary.md`、`docs/ui-guidelines.md`、README「更新提示」说明。自动测试仅覆盖假 DOM 行为与既有 CU-04 无头 1366×768 布局，仍只作有限证据；**人类维护者本人于 2026-12-29 已在真实 DSH 0.4.0 GUI 实测通过并签收：检查更新本地反馈闭环与原生插件详情跳转均正常（人工验收 PASS）**。`TODO-2104-07` 据实标记关闭/已验收；该签收不替代、也不代表 D1–D8 多机真机矩阵 PASS（后者仍为 `NOT_RUN`，见下）。

### 发布审计留档与豁免边界

- **v2.10.6 审计留档**：新增 `docs/audit-2.10.6/summary.md`、`docs/audit-2.10.6/counterproof/summary.json` 与 `docs/audit-2.10.6/counterproof/release-waiver.json`。人类维护者本人作为唯一发布审批人，于 `2026-12-29T20:16:05+08:00`（用户消息 `m05436`）批准签署豁免（`approval_ref=human-approval-20261229-v2106-waiver`），仅覆盖 D1–D8 多机真机矩阵：v2.10.6 为维护/Track B 版本，Track B 真实 DSH 0.4.0 GUI 人工验收已实测 PASS。`freshly_executed=0`、`carried_over=8` 如实登记，不伪造新执行、不计真机 PASS；D9–D12、A1 未纳入本次豁免且保持 `NOT_RUN`。`check-release-audit --strict` 依据该 waiver 输出 `PASS_WITH_WAIVER`（≠ 无豁免 PASS / ≠ 真机 PASS / ≠ 发布授权，`release_authorization_status=NOT_GRANTED`）。最终候选 HEAD 的默认档 `npm run gate` 整链结果以独立 Agy Orchestrator tester 实跑及外部状态卡为准，本条目不预写结果；`verify:public` 待正式发版后由发布门闭环。历史 `check-text` WARN、deploy 历史 WARN 与默认档 skip（含 `pickLatestTarball` 符号链接 skip）均不计 PASS。

## v2.10.5 — 2026-12-28（安全脱敏与维护通道加固、异步有界探针、安全端口与测试隔离、发布门禁与文档收口）

### 安全与正确性修复

- **跨端脱敏加固（PR #24，`588e36a` + `a9e5db6` / merge `5daf635`，DEF-01..04 + NEW-03）**：`lib/index.js`、`lib/solo-board.mjs`、`lib/worker/log.js`、`tools/board_server.py` 覆盖带引号/裸/JSON 敏感键绕过（DEF-01）；保留键名与 `Authorization` 头名不再吞键（DEF-02）；覆盖 Digest/OAuth 多参数认证值尾部残留（DEF-03）；大写环境变量 `PWD=` 路径不再过脱敏（DEF-04）；`sanitizeTraceLine` 先做秘密与活跃字面量脱敏再做路径打码，并在 `apply()` 生命周期登记与释放 `cfg.token`、`UI_SESSION_TOKEN`、`solo-board.token`（NEW-03）。`test/worker/maintenance.test.mjs` L478 仅放宽打码标记断言接受 `***` 或 `<redacted>`（token/公钥不落盘断言未改）。已知非阻断 P3 观察：`sanitizeTraceLine("password='...'")` 相对 `maskText` 丢失开单引号（无秘密泄漏），已接受不返工。
- **维护通道与 Solo 板加固（PR #25，`ae88fe2` + `ebc5277` + `379af89` / merge `2ebf178`，F-01 + NEW-02）**：`lib/worker/worker-journal.js` 与 `lib/worker/worker.js` 实现 403 maint done outbox 隔离（F-01 短期版）；`lib/solo-board.mjs` 强制校验 solo 维护收据与票据约束对齐 Python 板（NEW-02）；新增 `MAINT_TICKET_CODES` 10 个协议码白名单与 `normalizeMaintTicketCode`，`maskSensitive`/`flushOne`/`finishTask` 对长度 ≥6 的票据原串及 JSON 转义形态做大小写无关且「先脱敏再截断」的隔离脱敏加固；新增 `test/worker/night-f01-new02-maint.test.mjs` 并改用 `freeSafePort()`。
- **退款失败文案与原子写临时名随机化（PR #26，`cac4b37` / merge `63dd012`，DEF-05 + NEW-08）**：`lib/worker/agent-runner.js` 新增 `SAFE_REFUND_FAIL_REASONS` 白名单与 `refundBudgetTag()`，仅在 `budget.refund().ok === true` 时输出 `budget=refunded:<used>/<limit>`，失败或抛错时脱敏告警并输出 `budget=refund-failed[:<safe-reason>|exception]` 而不误报 `budget=refunded`；`lib/worker/agent-budget.js` 抢锁失败返回补充 `ok: false`（DEF-05）。`lib/state-file.mjs`（`writeStateJson`）与 `lib/worker/maint-ticket.js`（`atomicWriteJson`）改用同目录随机唯一临时文件名（`pid + timestamp + seq + 4 字节 CSPRNG hex`）并在写入/重命名失败时清理临时文件（NEW-08；范围外旧临时名如 `agent-budget.js` 本次未改）。
- **安全端口基础与 Solo 绑定 fail-closed（PR #19，B1-B，`6126a9a` / merge `a829b7e`，TODO-2104-01..04）**：新增零依赖 `lib/safe-port.mjs`（冻结 82 项 WHATWG Fetch 禁用端口 + `isBlockedPort`）；`lib/solo-board.mjs` 对被禁用端口或健康自检耗尽（默认 12 次）执行关闭监听、清理令牌并 fail-closed 拒绝（`SOLO_PORT_EXHAUSTED` / `SOLO_HEALTH_EXHAUSTED`）；`scripts/acceptance.mjs` 与测试助手统一复用。
- **异步有界探针与进程树清理（PR #21，B1-D，`dbb0825` + `621e9d0` / merge `dedaa09`，TODO-2104-05 + NEW-04）**：新增零依赖 `lib/bounded-exec.js`（异步有界进程树执行，stdout/stderr 默认各 4 MiB 上限，Windows 优先 `taskkill /F /T` 兜底 `SIGKILL` 整树强杀）；`lib/index.js` 将 doctor 看门狗任务查询（单飞去重、20s TTL、默认超时 2000ms、最坏预算 4500ms < 5000ms）与 `runWorkloadProbe` 改为异步有界 fail-closed；新增 `test/worker/workload-probe.test.mjs` 与回归覆盖。
- **看板监听队列余量与测试诊断（PR #23，`977c6a7` / merge `2fa31c4`）**：`tools/board_server.py` 将 `BoardServer.request_queue_size` 由默认 5 提升至 64；`test/worker/cr2828-http-verify.test.mjs` 在 `fetch` 失败时向 stderr 输出白名单脱敏的 `err.cause` 诊断并原样重抛。
- **看门狗心跳解析 fail-closed 加固（`0eef4ce`）**：`scripts/deploy/rescue-start-helper.ps1` 的 `Get-HeartbeatAge` 改用 `Invoke-WebRequest` + `System.Text.Json.JsonDocument`，容忍看板 `/api/board` 的 `machines` 大小写重复键并取最新 `last_seen`，解析失败/字段缺失/非对象 fail-closed 返回 `$null`（不再返回 `99999` 触发误杀重启）；新增 `test/worker/rescue-start-helper.test.mjs`（6 项）与 `test/required-cases.json` 登记。
- **看门狗生命周期烟测隔离保护（`0eef4ce`）**：`scripts/rescue-lifecycle-smoke.mjs` 增加 `-DryRun` 与隔离保护，绝不 `Stop-Process` 真实 DSH（`tester-r2` 隔离实跑 exit 0，`dshPidsUntouched=8`）。
- **README 故障矩阵说明修复（`0eef4ce`）**：`README.md` 补回 `dispatch-recovery-smoke` / 故障矩阵说明（修复 `FAULT-WIRING-02`）。

### 测试与门禁可靠性

- **公开发布闭环上限与直执行仓库脚本（PR #13，`75ef17c` / merge `d40d7f5`；PR #18，B1-A，`2c1ead4` / merge `7f6b6f9`，NEW-01）**：`scripts/check-public-channels.mjs` 将公开目录 JSON 响应体上限提升至 64 MiB（保留文本 8 MiB、tarball 64 MiB、单次 HTTP 15s `AbortController` 超时、git 30s / npm pack 60s / 市场等待退避封顶 30s）并新增 `PUB-07`；`.github/workflows/public-release-gate.yml` 取消向 `$RUNNER_TEMP` 复制脚本，改为直接执行仓库内 `scripts/check-public-channels.mjs`，并新增 `PUB-08`～`PUB-10` 结构化回归守卫。
- **审计门禁后置顺序锁定（PR #14，`18b6864` + `8e05eee` / merge `375cc33`）**：固化 `gate` 顺序（`npm test` → `check-release-audit --strict` → `pack-check --require-rules`）与 `prepublishOnly` 顺序（先嵌套 `gate` 再做顶层严格审计与打包校验），并在 `test/worker/clean-guards.test.mjs` 锁定。
- **更新检查隔离与测试安全端口迁移（PR #20，B1-C，`668b9e3` / merge `64842f7`）**：`lib/index.js` 将更新检查缓存封装为按 `apply()` 实例隔离的 `createUpdateChecker()`；9 个测试文件（12 处裸 `listen(0)`）及 `scripts/dispatch-recovery-smoke.mjs` 迁移至 `freeSafePort()`/`listenSafe()`；`test/worker/pairing-device-tokens.test.mjs` 隔离外网 fetch；新增 `SAFE-PORT-NO-BARE-LISTEN` 与 `UPDATE-CACHE-ISOLATION` 回归守卫。

### 文档与治理收口

- **状态卡、冷启动交接与架构同步（PR #15，`1ec2733` / merge `65ff6a8`；PR #16，`a0e6054` / merge `eb0c06a`；PR #17，`1daf6eb` + `aee1cdd` / merge `c3619bf`；PR #22，B1-E，`75db835` + `05edf92` / merge `ffc90d8`）**：新增发布状态卡模板（`docs/templates/release-status-card.md`）与 §6.6 sidecar/外部锚点口径；收口项目守则与 `docs/HANDOFF.md` 冷启动及 DSH Forge 变更请求合并授权边界；同步架构、威胁模型、UI 指南、运维手册与接口契约等 11 份文档。

### 环境兼容背景与验证边界

- **DSH 0.4.0 兼容审计范围说明（如实披露）**：2026-12-27 完成的 DSH `0.4.0-rc.1` 基线取证与独立只读兼容审计裁决 `ZERO_INCOMPATIBILITY`（报告 `agy-0.4.0-compat-audit.md`，候选 `dsh-hardgate` `379f9d4`，4 文件 `+138/-6`）**对象是 `dsh-hardgate`，不是 `dsh-job-board`**；`dsh-job-board` 本身未做 DSH 0.4.0 兼容性专项审计，本版不宣称「`dsh-job-board` 通过 0.4.0 兼容审计」。
- **已知未闭环与验证边界**：`TODO-2104-07`（Track B/P2，版本徽标/升级入口真实人工验收）延期至后续版本；`TODO-2104-06` 真实公网三渠道 `verify:public` 待正式发版后由发布门闭环；PR #24 已知非阻断 P3 引号格式差异已接受；`check-text` 487 条历史 WARN、deploy 旧脚本 15 条 WARN、开发工作树旧 ignored `install-manifest.json` 摘要告警及默认档 `npm test` 4 条 skip 均不计为无告警 PASS。全量测试、重型测试、完整门禁、跨机 D1–D8 与发布审计留档以独立 tester 与审计报告为准。

## v2.10.4 — 2026-12-21（Issue #10：租约 fencing、Worker 持久 outbox/journal、建单与机器身份统一、故障矩阵进 CI）

### 契约变更摘要（人工审批时请逐条核对）

- **API/持久化 schema**：双板任务的 `lease_epoch`（number，单调递增并持久化）与 `lease_protocol`（0/2）为新增持久字段；旧状态文件/导入状态缺字段时迁移为 `0`；claim 响应新增 `lease_epoch`/`lease_protocol`/`fenced`/`holder`。旧客户端忽略即可。
- **新错误码/响应**：fenced 写入缺失 epoch → `409 lease-epoch-required`；epoch 过期 → `409 lease-epoch-stale`（均不改状态，带当前 `lease_epoch`/`holder`；stale 诊断先于 holder 判断）；epoch 非整数/负数 → `400 invalid-lease-epoch`；严格模式旧协议 claim → `409 legacy-worker-disabled`；同 epoch 重复终态回写 → `200 {"idempotent":true,...}`（载荷不同附 `ignoredChangedPayload: true`，首次终态为准）；活跃 `claimed`/`running` 任务 `mark superseded` → `409 task-active`（须先 `release`）；仅凭 token/回环无 `machine`/`holder` 的 `mark`/`release` → `400 identity-required`（回环豁免已取消）。
- **默认值/行为**：板端 `allowLegacyWorkers` 默认 `true`（`minWorkerProtocol` 默认自动 = 0；关闭兼容等价于 2），保证滚动升级时旧 Worker 仍可 claim，但旧协议 attempt 只有 holder-scoped 校验、无 fencing 保护；`orphanPolicy:'requeue'` 对 agent 不再生效（仍可加载不报错），中断/过期 agent 结果未知一律 `blocked` + `agent-stale-unknown`。
- **工具/路由行为**：`/api/board/ui/create` 的建单 payload 现始终携带 `model`（exec/maint 为 `''`，与 `board_dispatch` 工具既有契约对齐）；Host 对无内置 Worker 的拒绝提示改为引导启用内置 Worker，不再提自动派发或 `autoDispatch`。
- **CI/门禁**：`scripts/dispatch-recovery-smoke.mjs` 从 v1.2.0 remote-agent 旧 harness 重写为当前内置 Worker 一体化故障矩阵；`scripts/smoke-all.mjs` 与 `.github/workflows/plugcheck.yml` 移除其长期 `SKIP`，默认 smoke/CI 真正执行（合同/门禁变更，需人工审计）。
- **旧断言更新**：`test/worker/check-text-and-client-fixes.test.mjs` 与 `scripts/client-render-smoke.mjs` 中依赖「按显示名 `mLabel` 猜在跑数」的旧断言改为规范机器键/服务端标注 `m.busy` 口径；`test/worker/orphan-recovery.test.mjs` 等旧孤儿测试同步到保守 blocked 策略；`board-options`/`board-state-matrix-full` 的旧派工警告与 payload 期望同步更新；`scripts/config-persist-smoke.mjs` 中三条「`dispatchRole` 被存档采纳/可被显式覆盖」的旧断言改为「旧键被忽略、不再写回」（C1/C2/C3）。未放宽任何安全断言。
- **复审返工（同日，Issue #10 P2/P3 收口）**：
  - **板端写归属收紧（API/行为变更）**：Python 板 `do_mark`/`do_release` 取消回环身份豁免（与 Solo 板一致），`mark`/`release` 必须带 `machine` 或 `holder`，否则 `400 identity-required`；活跃任务（`claimed`/`running`）一律 `409 task-active` 禁止 `mark superseded`，须走 `release` 或正常终态；`/api/beat` 的过期 epoch 诊断先于 holder 分支。
  - **建单统一（API/行为变更）**：Solo 板 `POST /api/create` 改走共享建单核心 `validateCreateRequest`/`normalizeCreateBody`：机器必须已在板子登记（否则 `400 板子上没有这台机器…`）；`goal` 必填且 ≤300 字（超限 400，不再静默截断）；`maint` 模式/写动词票据规则与 Host 工具一致；`maint_ticket` 仅随 `maint` 任务保存（非 maint 任务丢弃）；票据长度 16..900 校验，超出/过短 400（不再截断到 2048）；非对象 JSON 体仍由路由层返回 `400 invalid-json-body`。
  - **协议门配置 fail-closed**：`allowLegacyWorkers` / `GP_BOARD_ALLOW_LEGACY_WORKERS` 显式非法值 → 严格模式 `false`；`minWorkerProtocol` / `GP_BOARD_MIN_WORKER_PROTOCOL` 非法值 → `2`；启动 stderr 告警（前缀 `[board_server]`/`[solo-board]`），在带管理令牌的 `GET /api/health` 增加 `configWarnings` 数组（合法时为空；免鉴权 `/api/health` 保持最小 `{ok:true}`）并在 Host `doctor` 呈现。
  - **Outbox 失败分级（行为变更）**：401/403/407/408/413/429 等认证/权限/网关类 4xx 与 5xx、网络错误、未知 4xx 视为可重试（401 不再永久丢弃结果），仅协议级永久拒绝（`lease-epoch-stale`/`lease-epoch-required`/`invalid-lease-epoch`、`maint-ticket-*`、`404 task-not-found`、已有终态 409 `task-terminal`）清理并记诊断；终态 409 不计 `tickErrors`。
  - **Journal 加固**：条目表原型安全（`__proto__`/`constructor`/`prototype` 等作为普通键）、新增内部条目上限（`DEFAULT_MAX_ENTRIES = 500`，非公开配置键；公开配置键为 `journalMaxPayloadBytes` 等；超出上限显式返回 `outbox-full`）、`worker_status.journal` 增加 `permissionModel`/`permissionNotice`（POSIX `posix-0700-0600`；Windows `windows-acl-inheritance` + 提示 ACL 由 `stateDir` 决定）。
  - **旧断言/测试夹具更新（未放宽安全断言）**：Python 板回环无身份调用改为预期 `400 identity-required` 并另用合法 `machine` 身份验证成功路径；带 `machine` 的 claim/beat/mark/release 夹具补齐 `holder`/`machine`；solo/HTTP 建单夹具先 `/api/seen` 登记机器并修正 `mode`（maint 验证用 `mode:'maint'` + 合法票据/最小长度）；新增 `test/worker/v2104-issue10-rework-regressions.test.mjs`（10 个用例，双板/Worker/journal/outbox 分类）并登记 `test/required-cases.json`。其余原有用例仅做同类夹具适配，无删除或放宽。故障矩阵 `scripts/dispatch-recovery-smoke.mjs` 同步补齐双调度器 `take`/`untake` 竞争与 `remote_id` 保留断言（T5/T2）、暂停/恢复与暂停期间 outbox 照常补写（W7/#8）、多身份持久化隔离（J6/#9）。
  - **文档**：README、`docs/operator-playbook.md` §3/§6.2/§6.3、`docs/api-contract.md` §6.4、`docs/issue-10-acceptance.md` 同步以上行为与人工处置口径。

### 派工恢复与调度所有权（Issue #10-1 / #10-2）

- **单调 `lease_epoch` fencing（双板一致）**：`lib/solo-board.mjs` 与 `tools/board_server.py` 在每次 claim / take / attach / 过期回收/重排时递增并持久化 `lease_epoch`；`attach` 轮换 epoch 且把 attempt 标为 fenced，使旧持有者/旧 epoch 延迟写入立即失效；过期回收无 holder 路径不得覆盖新 attempt。新协议 Worker（`lib/worker/worker.js`，`WORKER_PROTOCOL = 2`，claim 请求与 `/api/caps` 上报 `protocol: 2`、`fencing: true`、`capabilities.leaseEpoch` 等）的 `beat`（含 `progress` 字段）与 `mark`/`release` 必须带当前 epoch，由板端强校验；`lib/worker/transport/http.js` 透传协议字段。旧状态文件缺字段迁移为 0，`import-state` 兼容。
- **fencing 诊断优先**：对已 fenced 的 attempt，`mark`/`release` 的 epoch 校验先于 identity/machine/holder/终态分支，`beat` 对同 holder/当前持有者的旧 epoch 或缺失 epoch 同样返回可诊断的 `409 lease-epoch-stale` / `409 lease-epoch-required`（双板一致）；旧 epoch 在任务已终态后延迟到达仍是 `lease-epoch-stale`，不会被泛化为「终态任务」或「机器不匹配」。旧协议（未 fenced）attempt 保持 holder-scoped 兼容路径。
- **异构设备混跑与显式严格模式**：旧 Worker（不上报 `protocol`，按 0）默认仍可 claim（holder-scoped 兼容，无 fencing 保护）；任务一旦被新协议 claim/`attach`/接管，旧 Worker 的延迟写入被 fenced 校验或 holder 变化拒绝（409）。Host 配置 `allowLegacyWorkers: false` / `minWorkerProtocol: 2`（可写在 `team.config` 或 `worker` 子块）或 Python 板环境变量 `GP_BOARD_ALLOW_LEGACY_WORKERS=0` / `GP_BOARD_MIN_WORKER_PROTOCOL=2` 切严格模式，旧协议 claim 返回 `409 legacy-worker-disabled`。Host `doctor` 点名每台在线但未上报 fencing 能力的旧协议副机，明确提示「不具备 `lease_epoch` 保护，请升级」；`lib/worker/index.js` 每次启动都上报协议与能力。
- **Worker 本地 journal / outbox（新模块 `lib/worker/worker-journal.js`，零第三方依赖）**：复用 `lib/state-file.mjs` 的文件锁/原子写；默认位于 `worker.stateDir`（默认 `%LOCALAPPDATA%/dsh-job-worker` 或 `~/.dsh-job-worker`）下 `journal/`，按 `machine + workerId` 隔离，目录 0700/文件 0600 best-effort；元数据仅含 machine/workerId/taskId/attemptId/leaseEpoch/holder/protocol/phase/时间戳/摘要，结果正文单独存受限 payload（不存 goal 原文、环境变量、凭据或 `maint_ticket`）；TTL 24h、单 payload 64 KiB（超出按字段裁剪，状态字段保留）、最多 500 条；损坏文件隔离为 `*.corrupt-<ts>` 并记诊断；磁盘不可写/容量满降级内存重试并告警（`worker_status.journal` 可见），不静默成功。
- **claim 对账与终态补写**：claim 成功后先原子落盘 claim 再执行；claim 响应丢失/超时或重启后先拉 `/api/board` 对账——板端该任务仍为 `claimed`/`running`、holder 是本实例且租约未过期则直接恢复执行，否则清理本地记录安静退出；对账恢复计入 `worker_status.stats.claimsRecovered`。终态（成功/失败/blocked/cancelled）先写 pending outbox 再 `mark`；网络失败按 `outboxBackoffMs`（默认 1s 起）至 `outboxMaxBackoffMs`（默认 60s）指数退避重试，重启后继续补写且不阻塞心跳/其它任务；板端确认（含幂等 200）才清 payload，明确永久拒绝（epoch 过期/被接管/票据失效）记诊断并清理，不无限重放；重复回执不产生重复副作用。
- **保守孤儿恢复**：进程重启发现上次执行中断（`phase=running`）或同机 Worker 发现属于自己的过期孤儿时绝不重跑——agent 标 `blocked` + `stage=claim reason=agent-stale-unknown`（提示人工核对后显式重新派单），exec 标 `blocked` + `orphan` / `orphan-stale`；带旧 `remote_id` 的任务继续跳过（保留 legacy remote-agent 行为）；`orphanPolicy:'ignore'` 仍可完全跳过检查。
- **清理失效派工残留**：`lib/index.js` 删除误导性的 `autoDispatch` / `dispatchRole` 行为与告警；旧 profile 含这两个键仍可正常加载（忽略、不报错、不改变派工行为）；相关 doctor/提示文案统一改为「任务由各机内置 Worker（`workerMode: 'on'`）认领」。

### 建单核心与机器身份统一（Issue #10-3）

- **单一建单核心 `lib/dispatch-service.js`**：新增 `dispatchTask`（`board_dispatch` 工具）与 `uiCreateTask`（`/api/board/ui/create` 路由）共享的建单实现，统一机器归一/别名解析、目标机在线/忙碌与 ETA 选机（R4 能力要求）、maint 规则（模式/票据格式/绑定 taskId/目标机）、`board_dispatch` 工具校验目标机上报模型清单（面板路由透传规整后的 `model`）、goal 长度与参数裁剪、错误码/提示与 payload 组装（`buildBoardCreatePayload`、`planMachine` 等导出）；`lib/index.js` 两个入口改为薄适配，消除重复逻辑与漂移（净减约 600 行）。
- **共享机器身份与在跑计数 `lib/machine-identity.js`**：浏览器安全的纯 ESM 模块（`normalizeMachineToken`、`buildMachineIdentityIndex`、`annotateMachineLoads`、`computeBusyByMachine` 等），统一规范 machine id（大小写/别名/旧名/空 label 归一，避免幽灵机器与重复计数）；Host 快照为机器标注规范 `key`/`busy`、为任务标注 `machineKey`；`lib/client.js` 的在跑计数改为优先读取服务端标注的 `m.busy`/`task.machineKey` 与真实 `running`/`claimed` 任务归属，不再用显示标签 `mLabel` 反推；`mLabel` 仅保留作显示名映射。

### 部署安全、异构升级与验收文档（Issue #10-4 / #10-5）

- **三套可照抄部署对照**：`README.md` 与 `docs/operator-playbook.md` 新增/更新「可信脚本自动放行（`approvalMode: 'auto'` + `execAutoAllowlist`、`allowInline: false`）」「人工审批（`approvalMode: 'manual'` allowlist + `agentApproval: 'confirm'` + 本机 `worker_control action=approve` + `agentAllowlist`/预算）」「低权限 OS 账户或独立容器/VM 隔离（专用非管理员账户、最小 ACL/挂载、出站防火墙、板子 token/TLS 边界，`stateDir`/`maintenanceEnabled` 收紧）」三套 YAML 与边界表，明确 `allowedRoots`/`sh_run` 只是路径白名单**不是沙箱**、`execAutoAllowlist`/`approvalMode` 是应用层闸门、OS 账户/容器/VM 才是安全边界。
- **运维手册当前态**：新增 §6.2「异构设备滚动升级与旧 Worker 兼容」（协议/保护矩阵、严格模式开关、旧 Worker 无 fencing 限制、四步滚动顺序）、§6.3「Worker 本地 journal/outbox」（路径/隔离/存什么/对账/退避/清理/损坏降级/配置键/保守孤儿策略）；§3/§4 更新 fencing 409 错误、`legacy-worker-disabled`、`agent-stale-unknown` 等人工处置与状态码；移除过时的 `dispatchRole` 示例与自动派发说明；§5 给出部署三套对照与开关边界表。
- **接口契约 `docs/api-contract.md`（v2.10.4）**：新增 §4.4 Worker 协议/fencing `caps` 字段（`protocol`/`fencing`/`capabilities` 与 `machines.<id>.worker_protocol`）、§6.4 租约 fencing 与旧 Worker 兼容（任务字段、claim/beat/mark 规则、幂等响应、全部 400/409 错误码、superseded 作废规则、旧协议限制、升级兼容）；§6.3 增补 `agent-stale-unknown`/`orphan-unknown`/`orphan-stale` 保守原因口径；版本示例同步 2.10.4。
- **故障验收重写并进默认 smoke/CI**：`scripts/dispatch-recovery-smoke.mjs` 重写为自包含零外部服务的当前内置 Worker 一体化故障矩阵，覆盖双 Worker 抢占、claim 响应丢失/对账、beat 409、过期回收、旧 epoch 延迟 mark 被拒、同 epoch 幂等、attach 轮换、pending outbox 断网重试、进程重启补写、重复回执幂等、journal 清理/损坏、agent stale 保守 blocked、异构旧 Worker 兼容与能力告警、`solo-board` 与 `board_server.py` 双板核心一致项；不依赖 `GP_ACCEPT_FIXTURES`、不读写真实凭据或真实状态目录。`scripts/smoke-all.mjs` 与 `.github/workflows/plugcheck.yml` 移除其长期 `SKIP`，默认 smoke/CI 真正运行（合同/CI 门禁变更，需人工审批审计）。
- **行为级回归与 required-cases**：新增 `test/worker/machine-identity-dispatch.test.mjs`、`test/worker/v2104-issue10-host-dispatch-cleanup.test.mjs`、`test/worker/lease-fencing-dual-board.test.mjs`、`test/worker/worker-journal-outbox.test.mjs`、`test/worker/v2104-fault-matrix-smoke.test.mjs` 等并登记 `test/required-cases.json`；旧孤儿/派工/客户端断言按新契约同步。最终实跑数字、修前红灯与残余风险见验收记录。

## v2.10.3 — 2026-12-19（板子身份与随包契约、控制台可操作升级指引、当前态 README、公开发布闭环门禁与最终合流修订）

### 控制台升级交互修复
- **顶部更新徽标与横幅改为可操作升级指引**：`lib/client.js` 将版本 pill 改为原生 `<button type="button" className="dsb-pill dsb-v">`，有更新时点击或按 `Enter`/`Space` 展开可见升级指引面板 `#dsb-update-guide-panel`（`role="region"`，`flex: 0 0 auto` / `maxHeight: none` / `overflow: visible`，修复桌面视口 flex 压扁与内部滚动裁切），支持 `Esc`/关闭按钮焦点回位、显式只发 GET 的「重新检查更新」与一键复制命令；CLI 命令改用通用占位 `dsh plugin --profile <你的profile> add @wfcj/dsh-job-board@<latest>` 并注明桌面端通常为 `desktop`、Web 端为 `web`，不再硬编码 `--profile web`（回归：`test/worker/console-update-notice.test.mjs` CU-01～CU-04，含真实无头浏览器 1366×768 布局回归）。

### 板子身份、服务端元数据与随包 API 契约
- **`boardId`**：`state.json` 新增顶层键，格式固定为 `board-<32 位小写 hex>`，由密码学随机数生成，不取自主机名/IP/时间戳等可预测来源。`load_state()` 仅在缺失、空串、非法或 state 损坏重建时生成新值并立即写盘（写盘失败只提示 stderr，不崩溃、不损坏任务数据）；合法值在重启、升级、`/api/prune`、容量淘汰、事件裁剪、设备吊销、配对码清理与普通写操作后均不重写、不轮换。
- **`server`**：`/api/board` 顶层新增 `server: { version, build }`，均为字符串；`version` 在进程启动期优先读取相邻 `package.json`，单文件扁平部署（如共享盘 `_tools/board_server.py`，无相邻 `package.json`）回退至随发版同步的内置常量 `SERVER_VERSION`（由 `MR-01` 5 处强校验与 `package.json` 一致）；`build` 为 `_build_id()` 的 12 位指纹（与 `/api/health` 的 `build` 同源）。新字段只在既有鉴权范围内返回，原有 `now/updated/machines/tasks/events/counts` 全部保留、语义不变（回归：`test/worker/board-id-metadata.test.mjs`，含单文件扁平部署子进程裸跑测试）。
- **随包接口契约文档**：新增 `docs/api-contract.md`（v2.10.3），纳入 `package.json` 的 `files` 白名单随 npm 包发布；面向 App 侧固化 `counts` 固定 8 桶、`/api/pair` 字段与角色、`boardId`/`server`、`caps` schema、agent allowlist 归属、`error=`/`reason=` 失败口径、`note` 格式与 401/403 处理，并对既有联调记录中的三处历史偏差给出书面勘误。

### 文档当前态整理
- **`README.md` 当前态收敛**：新增面向用户的 `## 最近更新（v2.10.3）` 区块并清理全文陈旧版本化标题与历史发布史口吻，校正维护通道只读/写子进程边界、`allowUntrustedPackages: true` 显式绕过例外、桌宠立绘文件魔数 MIME 探测与桌宠浅色主题范围；新增 `test/worker/readme-release.test.mjs`（`DOC-README-01`～`03`）随 `package.json` 版本驱动防漂移。
- **工程治理文档补齐**：新增 `docs/architecture/architecture.md`（模块边界、数据流、持久化、HTTP 路由分层、安全边界与部署/升级/回滚拓扑）、`docs/architecture/threat-model.md`（资产、信任边界、攻击面与残余风险）、`docs/architecture/adr/`（单包双角色、fail-closed 门禁、`boardId`/`server` 元数据、升级指引边界、维护签名票据、审计证据新鲜度与豁免限制）与 `docs/ui-guidelines.md`（面板信息架构、主题/对比度、键盘/焦点、反馈状态、窄屏/桌宠与验收清单）；同步 `docs/operator-playbook.md`、`docs/release-work-instruction.md`、`docs/maintenance-rules.md` 与 `docs/pairing-protocol-v2.md` 中与当前实现/门禁不一致的描述。这些架构/UI 文档不随 npm 包分发；真实 DSH GUI、多视口、读屏与产品签收状态按文档如实记为待验收，不构成本版已验收的声明。

### 公开发布闭环门禁
- **三渠道闭环校验与全生命周期超时保护**：新增 `scripts/check-public-channels.mjs`（`npm run verify:public`）、`.github/workflows/public-release-gate.yml`（只读权限、`timeout-minutes: 15`）及 `docs/release-work-instruction.md` §6.5 硬条款，发布后校验 GitHub Tag/Release、npm Registry/Tarball 与本地 `npm pack` 一致性以及 `awesome-dsh-plugin` 目录同步状态；HTTP 请求与响应体读取（JSON / tarball / 页面文本）全程受 `AbortController` 超时与流取消保护（回归：`test/worker/public-channels.test.mjs` PUB-01～PUB-06）。

### 审计整改最小集合入（发布基线补强）
- **中文路径与发布链凭证门禁（P0-1 / P0-2）**：修复源码定位对 `file:` URL `.pathname` 的误用（`scripts/model-pick-smoke.mjs`、`scripts/update-check-smoke.mjs` 及相关测试改用 `fileURLToPath`），中文/含空格路径下不再因 `ERR_MODULE_NOT_FOUND` 失败；新增 `scripts/worker/secret-patterns.mjs`（20 条内置凭证规则），`check-identifiers` 与 `pack-check` 默认并入内置规则，`--require-rules` 仍 fail-closed（无外部规则时严格模式拒绝放行）；`pack-check` 以 `git ls-files` 的 tracked 文件为期望清单并校验解包文件与禁止路径；`package.json` 的 `gate` 与 `.github/workflows/plugcheck.yml` 强制严格开关并增加 CI secret 缺失即失败的守卫（回归：`test/worker/v2103-minset-security.test.mjs` MINSET-P0-2a、`clean-guards.test.mjs`）。
- **配对、脱敏与升级包边界（P1-2 / P1-3 / P1-4 / P1-5）**：`lib/board-pairing.js` 拒绝 HTTP 重定向（不向跳转目标发请求）、响应体上限 8 MiB、局域网探活不发送 admin token；`lib/worker/log.js`、`lib/index.js` 的追踪/日志脱敏与静态扫描覆盖任意 scheme 的 `Authorization` 凭据与 `x-board-ui-session` 值（并经后续提交恢复通用匹配与误伤回归测试）；`lib/worker/agent-gate.js` 补充 AWS/Bearer/password/数据库连接串等合成凭证形态拦截；`lib/worker/maint-verbs.js` 与 `lib/index.js` 的升级包选择拒绝超过 128 MiB 或非普通文件（不读取内容）；历史审计文档中指定的 8 行路径/标签占位清洗，不改历史事实。
- **审计采集器健壮性**：`scripts/audit-collect.mjs` 的 git 调用统一使用 64 MiB `maxBuffer`，git 失败时抛出带 stderr 诊断的错误，不再静默返回空串或空 diff；新增 `test/worker/audit-collect.test.mjs`（`AUDIT-COLLECT-01` 大 diff 超过 1 MiB 不因 `ENOBUFS` 变空、`AUDIT-COLLECT-02` 非 git 目录/无效 ref/非零退出 fail-closed）。

### 最终合流：核心安全/正确性修复与 UI/无障碍修订
- **执行面与工作区（H-01/H-07）**：`resolveCwd` 与 agent-runner 拒绝 `task.workspace` 中的 `%VAR%`/`$env:` 环境变量展开（且不回显展开后的路径）；agent 门禁拦截大写 `CMD /C` 与 WSL `--exec` 等 shell 绕行；agent-runner 透传 `waitIdle` 拒绝并在 abort 时及时收尾、不产生 unhandledRejection；shell 工具拒绝保留设备名、多跳/相对/循环/非法 UNC 符号链接链（在 `realpathSync.native` 触达前 fail-closed）与超过 5 MiB 的 `sh_write`；`emergency-commands` 剥离双向控制字符并改用通配符回滚 `Copy-Item`；`install-manifest` 拒绝空 `files` 清单与缺失关键文件。
- **日志与凭据脱敏（H-02/H-04）**：`maskText` 覆盖 JSON 转义的家目录路径并与 `secret-patterns` 分类对齐；维护结果与日志统一先脱敏再截断，避免截断边界泄露凭据前缀。
- **维护通道与部署脚本（H-03/H-08）**：`upgrade` 在解包前校验 `trustedPackages`（白名单与哈希），升级包大小与普通文件检查先于读取；`config-set` 写盘加锁、拒绝相对 `profileDir` 与符号链接的 `cordis.patch.yml`；重启脚本经真实 `pwsh` AST 解析验证且 `pwsh` 调用带超时；13 个 PowerShell 部署/维护脚本全部通过 `pwsh` AST 解析，`restart-dsh-helper.ps1` 在杀进程前拒绝路径穿越的 `ProfileName`（退出码 2）。
- **双板一致性、角色约束与状态恢复（H-05/H-06）**：Solo 板补齐 `boardId` 持久化（跨重启保持不变，修复 TDZ 竞态）与 `server: { version, build: "solo" }`，并支持 `Authorization: Bearer`；Python 板在 `x-board-token` 为空时回退 Bearer，两处优先级一致；两板对嵌套 `caps`（含 `mode:"maint"` 的子对象）一并脱敏；operator `/api/say` 必须带 `task_id` 且仅可对 operator 创建的任务发言（否则 403 `task-forbidden`），并受每设备令牌指纹 20 次/分钟、120 次/小时限速（可由 `GP_BOARD_OP_SAY_MIN` / `GP_BOARD_OP_SAY_HOUR` 调整）；`state.json` 顶层不是对象时按损坏备份并恢复为空状态，不再崩溃。
- **预算与发布校验（H-09/H-10）**：agent 每日预算文件损坏时 fail-closed（`budget-corrupt`），仅 `ENOENT` 视为无记录；`scripts/check-public-channels.mjs` 加固为仅允许 HTTPS（测试夹具 loopback 例外）、主机白名单、重定向视为错误、响应体大小上限、超时与 `AbortController` 流取消、错误输出脱敏；HTTP 传输拒绝非 `http(s)` 协议。
- **UI/无障碍与桌宠（U-01～U-04）**：整页可滚、主区保底高度与桌宠安全区，窄屏隐藏桌宠且头部回归文档流；派工失败或网络异常时原因留在弹窗内（`role="alert"`）并释放锁可重试，派发中禁止 `Esc`/遮罩关闭；加载中、空态、离线可区分，重连保留未提交草稿，畸形载荷归一化不拖垮整页；配对弹窗移除假密码框、「安装更新」降级为普通按钮，机器卡可键盘选中，切换目标机器保留已选模型并在不可用时显式告警；浅色主题下桌宠气泡/状态条/危险按钮满足 WCAG AA，离线态不只靠透明降权，尊重 `prefers-reduced-motion`；桌宠跟随已保存主题或系统 `prefers-color-scheme`（`data-theme` 即时切换），收起态下 `Enter`/空格/轻点一致展开，超过阈值的拖动不误触气泡。
- **回归与工具账本**：新增 `test/worker/v2103-allfix-regressions.test.mjs`（22 条 ALLFIX 回归，覆盖 H-01～H-10 行为断言）与 `test/worker/ui-consolidated-v2103.test.mjs`（15 条 U-01～U-04 回归）；`test/required-cases.json` 登记更新至 116 个测试文件 / 313 条命名用例；`README.md`、`docs/api-contract.md`、`docs/architecture/*`（含威胁模型与 ADR）与 `docs/ui-guidelines.md` 同步最终合流事实。真实 DSH GUI、读屏与多视口的人工验收以及 D1–D8 真机执行仍以发布审计记录为准，上述自动断言不替代人工签收。

### 最终热修：D5/D6 缺云登录的可操作诊断（provider-auth）
- **provider 鉴权错误归类为可操作阻断**：`lib/worker/agent-runner.js` 新增 `PROVIDER_AUTH_ERR_RE`；D5/D6 云模型路径遇到缺云登录/账号鉴权类错误时，在 runtime `hostError` 与 start catch 两条路径均由通用 `failed` 改为 `blocked`（`stage=agent`、`reason=agent-provider-auth-required`），`note` 保留经 `noteMask` 脱敏的诊断（含 `budget=refunded:<used>/<limit>`）并退回预扣预算（start catch 在分支前 `budget.refund()`，runtime 路径在 `hostError` 命中时调用 `budget.refund()`）。未知错误仍为 `failed`/`agent-start-failed`，既有 `PROVIDER_MODEL_ERR_RE`（`agent-model-unavailable`）、超时与白名单语义不变。
- **行为回归**：新增 `test/worker/agent-runner-provider-auth.test.mjs`（4 条行为测试：runtime `hostError` 缺云登录 → `blocked` + 脱敏诊断 + 预算退回；start catch 同型；未知 runtime/start 错误仍为 `failed` 不误分类；`PROVIDER_MODEL_ERR_RE`、超时与白名单既有语义保持）。

### 最终候选热修：状态文件跨进程锁瞬时打开错误有界重试（F-01）
- **瞬时 `EPERM`/`EBUSY`/`EACCES` 有界退避重试**：`lib/state-file.mjs` 的 `withFileLock` 在 Windows 上锁文件刚删除的挂起窗口（DELETE_PENDING / 杀软扫描）调用 `openSync(lockFile, 'wx')` 可能瞬时返回 `EPERM`（偶发 `EBUSY`/`EACCES`）；此前零重试直接返回 `lock-error`，`state-file-smoke` 偶发 15/16。现改为在 `waitMs` 预算内以 10–30ms 有界退避重试，最多 40 次；预算耗尽或达到重试上限后仍 fail-closed，保持原 `{ ok:false, error, why:'open failed', kind:'lock-error' }` 契约与「拿不到锁绝不执行回调」不变；`waitMs=0` 不重试。
- **行为回归与复验**：`test/worker/state-file.test.mjs` 新增 3 条行为测试（瞬时 EPERM 在预算内恢复并清理锁；持续 EPERM 耗尽预算/重试上限 fail-closed 且回调不执行；瞬时 EBUSY/EACCES 恢复且 `waitMs=0` 立即返回 lock-error），`test/required-cases.json` 登记更新至 116 个测试文件 / 313 条命名用例；修前 `state-file-smoke` 偶发 15/16 → 修后连续 50/50 PASS，`npm test` 1024 tests / 1021 pass / 0 fail / 3 skipped（3 项 skip 为既有环境/重量级开关，不计 PASS）。

### 从 v2.10.2 升级说明
- **npm / 插件市场在线安装**：在 DSH 原生「插件管理 → 插件详情 / 插件市场」中直接点击更新，完成后重启 DSH。
- **本地 `file:` 或离线 `.tgz` 安装**：DSH 原生详情页不显示在线更新区；请改用 npm 在线安装（`dsh plugin --profile <你的profile> add @wfcj/dsh-job-board@2.10.3`，桌面端通常为 `desktop`）或按官方离线包 / GitHub Releases 流程重新安装后重启 DSH。

## v2.10.2 — 2026-12-17（维护期安全加固：标识门禁、真机审计严格化与发布链清理）

### 安全门禁加固（P1-1 / P1-2）
- **P1-1 解码感知扫描与采集源头脱敏**：`scripts/worker/internal-identifiers.mjs` 新增多视图解码扫描（迭代解码 JSON/C 转义 `\uXXXX`、`\\`、`\/`、`\"`、`\'` 与路径分隔符归并），按 (file, line, ruleName) 去重且不回显命中原值，供 `check-identifiers` 与 `pack-check` 共用；`scripts/audit-collect.mjs` 落盘前对 home 多形态与逻辑 `node` 命令脱敏，并在产出后自动跑同一解码扫描自检（命中即非零退出）。
- **P1-2 工作树旧标识最小脱敏**：中性化 `CHANGELOG.md` 历史条目中的旧内部标识描述，并对 `docs/audit-2.10.1/` 中旧诊断根路径与命令日志 home 前缀做最小占位替换，保持原有 JSON/JSONL 结构、条目数与历史审计语义不变。

### 发布链路与测试契约收口（P2-1 / P2-2 / P2-3）
- **P2-1 smoke F-04 契约对齐与 Python 解析**：保留 `tools/board_server.py` 对非 maint `goal` 通用 40-hex 的容忍设计，将 `scripts/board-server-smoke.py` F-04 拆分为非 goal 全字段 40-hex/密钥脱敏 + 非 maint `goal` 保留 40-hex 但配置 token/密钥仍脱敏 + `take` 剥除 `maint_ticket`；`scripts/smoke-all.mjs` 增加 `DSH_PYTHON` / `python` / `python3` / Windows `py -3` 可用解释器解析，`prepublishOnly` 纳入 `npm run smoke`。
- **P2-2 发布审计严格模式**：`scripts/check-release-audit.mjs` 新增 `--strict`（`prepublishOnly` 强制启用），严格模式禁止 `DSH_SKIP_RELEASE_AUDIT=1` 绕过，要求本版本真机新执行 `freshly_executed > 0 && carried_over === 0`（显式计数权威，拒绝与逐行 `fresh_for` 矛盾的绕过）；支持版本绑定且字段齐全的用户批准 `release-waiver.json`（要求具体 `D1..D8` 行号、无重复且精确覆盖 `carried_over`，通过时明确输出 `PASS_WITH_WAIVER` 与明细）。
- **P2-3 share 镜像检查三态 fail-closed**：`scripts/deploy/check-deploy-defaults.mjs` 的 `checkShare` 返回三态 `pass` / `fail` / `skip`；未设 `DSH_SHARE_DIR` 时默认 `exit 1`（`FAILED`），仅显式 `DSH_ALLOW_SHARE_SKIP=1` / `--allow-share-skip` 且非严格时 `exit 0` 输出 `INCOMPLETE — share: SKIPPED`；`--require-share`（`prepublishOnly` 强制）严格优先于豁免开关；CI 显式记录 `DSH_ALLOW_SHARE_SKIP`。
- **测试与维护规则同步**：新增 `test/worker/release-gates.test.mjs` 并补充 `clean-guards` / `deploy-defaults` 行为回归用例，`test/required-cases.json` 登记同步更新至 108 个测试文件（含 `_comment` 共 109 键）；更新 `MR-09` 及 `docs/maintenance-rules.md` / `docs/operator-playbook.md` 门禁说明。

### UI、稳定性与正确性修复
- **面板错误隔离与畸形回包容错**：`lib/client.js` 的 `PanelSafe` 改为真实 React 类组件 `ErrorBoundary`，并对 `/summary` 畸形回包（`tasks`/`machines` 非数组、`null` 项、`nodeModels` 含 `null`）做归一化降级（回归：`test/worker/panel-error-boundary.test.mjs` EB-01/EB-02）。
- **机器详情模型列表稳定 key**：`lib/client.js` 渲染 `machineDetail` 模型列表时先保留规范 `dm-id` 再分配 `dm-dup` 后缀，避免重名或缺失字段模型互相覆盖（回归：`test/worker/recheck-p2-fixes.test.mjs` R4）。
- **桌宠键盘交互与浅色主题对比度**：`lib/client.js` 桌宠支持 `Enter`/`Space` 切换气泡与 `Esc` 收起，为气泡主体与状态芯片补充浅色主题样式（`.dsbp-strip` 收起悬浮条仍保持深色、气泡阴影保留内联样式），并将信息文字对比度提升至 `>= 0.78`（回归：`test/worker/recheck-p2-fixes.test.mjs` R1/R3）。
- **前端无障碍与容器响应收敛**：统一 6 处弹窗 `role="dialog"` 挂在 `.dsb-card`、补齐 9 处表单控件 `aria-label`、主题/桌宠 `aria-pressed`、`aria-live` 区域及 1100px/900px `@container` 规则，移除机器网格固定 `maxHeight` 裁切（回归：`scripts/client-render-smoke.mjs` TA-44/TA-45）。
- **审批归属 fail-closed 与看板接口修复**：`lib/worker/index.js` 的 `worker_control approve` 拒绝跨机或归属为空任务（兼容大小写本机名与 `tasks` 数组/对象双形态）；`tools/board_server.py` `/api/health` 返回服务启动以来的真实 `uptime` 秒数；`lib/solo-board.mjs` 畸形 URL 返回 `400`；`lib/index.js` 桌宠立绘经扩展名白名单校验后按文件魔数（PNG/JPEG/WebP）探测返回对应 MIME，并脱敏追踪日志中的 `Cookie`/`Set-Cookie` 头（回归：`recheck-p2-fixes.test.mjs` R5/R6、`tri-audit-fixes.test.mjs`）。

## v2.10.1 — 2026-12-16（合流版：全量内部标识清洗 + 外审合流方案剩余 P1 + 发布链路 fail-closed）

### 清洗（内部标识 / 发布卫生）
- 工作树全量清洗：主机名 / 账号目录 / 内网地址 / 共享盘与本地工作盘路径 / 旧内部机器代号 / 诊断根路径 / 旧仓库属主与个人昵称，统一改为中性占位、环境变量或参数化；`detectMachine` 去掉硬编码机器代号前缀（改用 `DSH_BOARD_MACHINE` / `DSH_MACHINE_HOSTNAMES` 或小写主机名）；`tools/board_server.py` 的 `RECONCILE_ROOT` 默认置空、HTML 看板机器名改为动态渲染；deploy 脚本的诊断根路径改为参数 / 环境变量；3 个运维脚本改中性名（`fix-allowlist` / `fix-worker-1-after-boot` / `rollback-worker-1`）。
- 新增 `scripts/worker/internal-identifiers.mjs` 与 `scripts/worker/check-identifiers.mjs --require-rules`：发布链路 **fail-closed**——未配置外部规则文件（环境变量 `DSH_INTERNAL_IDENTIFIERS` 或未入库的 `.internal-identifiers.local.json`）即拒绝发布；`pack-check` 改为真实 `npm pack` + 解包全文本扫描 + 外部规则全文扫描 + 必需运行时脚本断言 / 禁止清单（`test/`、`docs/audit-*`、`scripts/worker/` 等不进包）。
- `LICENSE` 与 `package.json` 的 `author` 统一为 `wfcj`；`package.json` 的 `repository` / `homepage` / `bugs`、`README` 徽章 / 安装示例与 `lib/index.js` 更新检查 URL 统一指向真实公开仓库 `https://github.com/shaot92-del/dsh-job-board`。

### 修复（外审 2.9.9 合流方案剩余 P1）
- **P1-05**：`sh_list` 的 `limit` 钳制到 `[1, 1000]`（负值 / 0 / NaN 回退默认 200，小数向下取整）；新增回归测试。
- **P1-12**：`solo-board.mjs` 的 `save()` 在 Windows 瞬时 `EPERM/EBUSY/EACCES` 时按 `[20, 50, 100]ms` 退避重试（与 `state-file` 同口径），仍失败才回滚并抛错；新增回归测试。
- 其余合流方案 P1 项（P1-01/02/03/04/06/07/08/09/10/11）同批合入（详见 v2.10.0 条目与 `docs/audit-2.10.1/`）。

### 测试
- `npm test`：922 tests / 919 pass / 0 fail / 3 skip（含新增 P1-05 / P1-12 回归）
- `npm run gate` / `gate:stable` / 独立 `npm pack` / smoke 结果见 `docs/audit-2.10.1/`。
## v2.10.0 — 2026-12-16（外审 2.9.9 修复：P0×4 + P1×8 + codearts RH-02）

### 修复
- **P0-01 发布卫生与个人标识**：`package.json` 的 `files` 改为显式白名单（不再随包分发 `test/`、`scripts/worker/`、烟测脚本、个人机脚本、`docs/review-response.md`、`docs/maintenance-rules.md` 与开发用 deploy 脚本；运行时必需的 `probe-*.ps1` / `deploy/*.ps1` 仍保留）；`no-internal-identifiers.test.mjs` 改为本地环境变量 / `.internal-identifiers.local.json`（已 .gitignore）驱动，未配置即 skip；`pack-check` 的必需/禁止清单同步更新；README 文档索引与运维手册明确区分「随包分发」与「源码仓库文档」。
- **P0-02 远程升级信任 fail-closed（codearts RH-02）**：`pickLatestTarball` 未配置 `trustedPackages` 时默认拒绝（`pkg-trust-unset`），仅显式 `allowUntrustedPackages: true` 才放行；`lib/worker/config.js` 透传 `trustedPackages` / `allowUntrustedPackages`；`maint-verbs.js` 的 `runUpgrade` 在副机侧再做一次本地白名单 + sha256 校验；doctor 提示同步更新。
- **P0-03 X-Forwarded-For 解析**：`tools/board_server.py` 的 `_resolve_client_ip` 校验候选 IP（`ipaddress.ip_address`），非法串忽略并回退 socket peer；`Handler` 用 `headers.get_all("X-Forwarded-For")` 拼接多个头。
- **P0-04 profile 净化**：`lib/emergency-commands.js` 新增 `sanitizeProfileName`（`[A-Za-z0-9._-]{1,64}`，拒 `.`/`..`/保留设备名），`lib/index.js` 的 `/api/board/ui/emergency-commands` 回显与命令生成统一使用。
- **P1-01 面板审批会话**：`lib/client.js` 的 `runApprovalAction` 对传入的浏览器全局 `fetch` 也走会话重试路径；`apply()` 重新获取会话令牌并在 disposer 里清理；`hideRemoteEntry` 定时器与 `window.__dsbMergeEntry` 纳入卸载清理；`nodeOp` 补 `panelAliveRef` 守卫。
- **P1-02**：`tools/board_server.py` 的 `do_caps` 别名冲突检查改用 `_SUBJECT_BY_TOKEN`（原引用未定义的 `BOARD_TOKEN_MAP`）。
- **P1-03**：`lib/solo-board.mjs` 的 `untake` 拒绝对终态任务回滚（409）。
- **P1-04**：`lib/index.js` 的 `/api/board/ui/dispatch-pause` 改为真实 drain/resume 本机内嵌 worker，响应体回报 `mode / remoteWorkersPaused / localWorkerDrained`。
- **P1-05**：`GET /api/board/ui/node-op` 与 `/node-restart-status` 的 `advance()` 除 `x-dsh-team-ui` 外还要求 `x-board-ui-session`（常量时间比对）。
- **P1-06**：`lib/shell.js` 的 `sh_read` 的 `maxBytes` 钳制到 `maxOutputBytes`。
- **P1-07**：`lib/board-net.js` 过滤更多虚拟网卡并按私网段/物理网卡排序；`lib/board-pairing.js` 的 `runBoardPairCli` 对候选 LAN 地址逐个探活，全不可达直接失败且不消耗配对码。
- **P1-08 文档漂移**：`docs/operator-playbook.md` 版本基线更新、`maint-ticket.mjs sign` 示例补 `--task-id`、死链标注为源码仓库文档、个人机引用改写、§8 标明仅源码仓库可用。

### 测试
- `npm test`：914 tests / 911 pass / 0 fail / 3 skip（含新增回归：emergency-commands-injection、pair-payload、board-pairing、board-net、solo-board-terminal、pkg-trust、maint-verbs 等）
- `npm run gate`：exit 0 —— `pack-check` 69 文件 / 1,475,429 B（unpacked 2,713,149 B）
## v2.9.9 — 2026-12-16（上架前全量安全/正确性加固：码道 2.9.8 审计 1 P2 + 7 P3 + 专家团 5 域全量审计三轮修复）

### 修复
- `tools/board_server.py`：`do_seed` 原子性（批次字段类型前置校验；写前整批容量预判，超限先 prune 再判、仍超则**零插入** 413；`@_atomic_mutation` 回滚）；`redact_obj` 对 maint 任务保留 `goal` + `maint_ticket` 逐字节并按归属裁剪 `board_snapshot`；`do_take` 接管 stale 时清 `remote_id` / `result` / `reason`；`do_claim` 同 holder 续租不再把 running 降回 claimed；`do_release` note 取 `t.get("note")`；`effective_task` / `is_online` 用 `_safe_int`；seed 写入 machine/dispatch/model 并 `add_event(seed)`；`_redact_hex` 仅 64 位 sha256（带标签）豁免；state.json 损坏备份轮转（保留 5 份）；非回环 bind 启动打印明文 HTTP WARN；多写处理器补 `@_atomic_mutation`；`do_create` 字段类型前置校验→400。
- `lib/index.js`：`probeLocalModels()` 改流式读取响应体，按 UTF-8 字节计数超 1 MiB 即 `cancel` reader；`collectCaps` 7000B 裁剪优先丢自动探测的本机模型、保留人工编辑与非本地模型；`/api/board/ui/session` 令牌仅回环 peer 下发（非回环即使 `uiAllowedHosts` 放行也返回 ok:false / loopback-only）。
- `lib/worker/worker.js`：`stop()`/tick 竞态修复（stopping 标志 + 候选循环 break + claimOne 后复检）；resume 经 everStarted 重启并等旧 loop 退出；`finishTask` 用 `isMaintMode` 前缀识别（兼容 `maintenanc` 截断）；claim 失败独立退避计数；`isTerminalConflict` 结构化 409 判定。
- `lib/worker/exec-runner.js`：内联 tmpDir 早退分支 `cleanupTmp` 前置（无 TDZ）。
- `lib/worker/maint-verbs.js`：restart 真正使用 `payload.delayMs`（3–60s 夹取）。
- `lib/shell.js`：`withinRoots` 的 `..` 精确匹配（放行 `..foo` 子目录，不放行真实越界）。
- `lib/client.js`：busy 计数 mLabel 归一；clean/machineDetail 弹窗焦点陷阱 + 初始焦点；派工机器卡键盘可达（role/tabIndex/Enter/Space/aria-pressed）；`runAssess` 卸载守卫 + 实例 AbortController + ref 锁；多处异步 panelAliveRef 守卫；aria 标签；`workerControl` 8s 刷新定时器 ref 持有并卸载清理；清理弹窗 Esc 单一出口；`actLock` 按 task+kind 分键。
- `scripts/check-text.mjs`：detail 字段输出；版本一致性检查新增 `lib/client.js CLIENT_VERSION` 与 `lib/worker/version.js VERSION`。
- `scripts/check-release-audit.mjs`：`DSH_SKIP` 需显式 `DSH_SKIP_RELEASE_AUDIT_ALLOW=1`（或 CI）才放行；新增 fresh/carried_over 沿用告警（WARN，不改退出码）；`toCount` 非数字健壮化。
- `scripts/audit-collect.mjs`：diff 路径补 `tools/`、`package.json`、`.github/`、`docs/`。
- `test/helper/yaml.mjs`：python 解析回退 `PYTHON` / `py` / `python3`，缺环境抛 `code=PYTHON_UNAVAILABLE`（调用方 `t.skip`）。
- 新增与扩充回归测试：`caps-local-models`、`board-server-security`、`worker`、`maint-verbs`、`patch-config`、`enable-agents/enable-exec-allowlist`、`check-text-and-client-fixes` 等，并同步登记 `test/required-cases.json`。

### 测试
- `npm run gate`：exit 0 — 907 tests / 904 pass / 0 fail / 3 skip（3 skip：2 条 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 条符号链接权限）
- `client-render-smoke` 106/106；`plugcheck` 18 tools / 38 routes；`pack-check` 207 文件 / 1,849,003 B（unpacked 4,096,240 B）
- 审计留档：`docs/audit-2.9.9/`（上架前全量审计、D 矩阵、复现命令）

## v2.9.8 — 2026-12-16（collectCaps 自动扫描本机模型端点并保留人工编辑标签）

### 新增与修复
- `lib/index.js`：新增 `probeLocalModels()` / `mergeLocalModels()` 并在 `collectCaps()` 定时（每 10 分钟）及评估上报时自动扫描本机 `127.0.0.1` 的 `8080` / `8088` / `11434` / `1234` 端口 `/v1/models`（单端口超时 800ms、单次响应体 ≤ 1 MiB、仅收 JSON `data:[{id,...}]`、按 `endpoint|id` 去重、总数 ≤ 80、失败静默跳过不阻断上报）。
- `lib/index.js`：上报 `caps.models` 前通过 `snapshot(0)` 读取板子当前本机旧 `caps.models`：对同 `endpoint` + `id` 条目保留人工编辑的 `tags`（≤12）、非空 `modalities`、`source`（`bench`/`declared`）、`loaded: true` 与正数值 `ctx`；对非四端口或非 `local`（LAN / 云端 / 其他本机端口）的旧条目按 `caps-apply` 形状清洗后原样保留并追加在扫描结果后；属于四端口且本次未扫到的本机旧条目正常移除（四端口内暂时停服未删除的本机模型停服期间会移出、恢复后重新出现（标签清空））；若读取旧快照失败则本次不上报 `models` 字段以免覆盖人工编辑；`collectCaps()` 返回前按 7000 B UTF-8 预算从尾部裁剪 `caps.models`，防止与 `caps.agentModels` 叠加后超过板子 `MAX_CAPS_BYTES=8192` 触发 413。与 `caps.agentModels` 保持完全隔离。

### 测试
- `test/worker/caps-local-models.test.mjs`（同步登记 `test/required-cases.json`）：新增 9 条回归测试，覆盖多端口扫描形状/去重/80 条上限截断、端口失败/超时/非 2xx/非 JSON 忽略与 `redirect: 'manual'`、超过 1 MiB 响应跳过、旧 `caps.models` 同 `endpoint+id` 人工标签与 `ctx` 保留合并、旧 `caps.models` 中 LAN/云端/非四端口本机模型保留及四端口已消失模型移除、旧快照读取失败不上报 `models`、扫描为空时上报 `models: []` 清除旧模型，以及 80 模型 + `agentModels` 时 `collectCaps` 整包按 7000 B 预算裁剪（`< 8192 B`）。

## v2.9.7 — 2026-12-16（修复自检横幅折叠：有错误但自检可达时仍可收起）

### 修复
- `lib/client.js`：修复自检报警横幅在存在 `error` 级检查项时无法收起的问题。服务端 `/api/board/ui/doctor` 在有 `error` 项时返回 `ok: false`（同时带 `version` 与 `checks`），此前客户端将 `doctor.ok === false` 一律当作「自检不可用」而强制展开并隐藏「收起 ▴」按钮。现改为复用 `doctorOffline`（`doctor.ok === false && !doctor.version`）判定：仅真正自检不可用（接口失败或插件未加载）时强制展开且不显示收起按钮；自检可达但含 `error` 级检查项时照常显示「收起 ▴」，点击或有 `localStorage` 折叠记忆时可折叠为 `dsb-doctor-collapsed` 单行摘要条（保留错误与警告计数）。

### 测试
- `scripts/client-render-smoke.mjs`：更新 U1 静态门禁并新增 U1-g1/g2/g3 回归用例，覆盖「可达含错自检（`ok: false` + `version` + `error` 级检查）展开态含『收起 ▴』、点击后折叠为 `dsb-doctor-collapsed` 并落盘记忆、记忆为收缩时直接渲染单行条」，同时保留 U1-d「真正自检不可用强制展开且无『收起 ▴』」断言。

## v2.9.6 — 2026-12-15（agentModels 探测：无默认 provider 时从 llm.listProviders() 枚举）

### 修复
- `lib/worker/agent-runner.js`：`probeAgentModelEntries(ctx, provider = '')` 在未配置默认 `provider`（空串）且服务提供 `listProviders()` 时，先调用 `svc.listProviders()` 枚举在线 provider（最多取前 20 个）并逐个 `await svc.listModels(pid)` 汇总，缺 `provider` 字段的条目自动补当前 provider id，共享 60 条 / 3072 B UTF-8 上限并在触达上限时提前停止；单 provider 失败静默跳过，全为空时继续回退现有路径（`listModels('')` / `getModels` / `getProvider` / `svc.models`）；显式传入 `provider` 时保持直接 `listModels(provider)` 行为。修复未配置默认 `agentProvider` 的副机（如 worker-3）无法向板子上报 `caps.agentModels` 的问题。

### 测试
- `test/worker/board-options-no-remote-agent.test.mjs`（同步登记 `test/required-cases.json`）：新增 3 条 v2.9.6 回归测试，覆盖 `listProviders()` + `listModels(provider)` 跨 provider 汇总与 provider 自动补全、单 provider 抛错隔离、显式 provider 与未列出 provider 直查、20 provider / 3072 B 预算截断，以及 `collectCaps` 与 worker 启动在无默认 `agentProvider` 时上报 `caps.agentModels`。

## v2.9.5 — 2026-12-15（彻底移除 remote-agent hub 遗留，模型清单改走板子 caps.agentModels）

### 清理与重构
- **移除 `dsh-remote-agent` hub 集成代码**：删除 `lib/index.js` 中对 `/api/remote-agent/ui/*` 的调用（`remoteUi()`、`probeHubNodes()`、`localRemoteAgentRole()`、Host→remote-agent `dispatchOnce()` / `syncRemote()` 轮询与 `dispatchJournal` / `pendingAttach` / `remoteOwners` 状态机），`autoDispatch: true` 配置保留向后兼容但不再启动 remote-agent 派发循环（由各机内置 worker `workerMode: on` 直接认领并回写）。
- **`board_options` / `board_dispatch` / `/api/board/ui/summary` 改读板子 `caps.agentModels`**：新增向后兼容的 `caps.agentModels` 与 `caps.agentDefaultModel` 上报字段（由 `lib/worker/agent-runner.js` 的 `probeAgentModelEntries()` 从 DSH `ctx` provider/model 服务探测，worker 启动与 `collectCaps()` 随 `/api/caps` 上报），严格与本机硬件探测清单 `caps.models` 隔离；不再调 `/api/remote-agent/ui/nodes`，无数据时不输出「hub /nodes 不可用」告警。
- **面板与自检无 remote-agent 误报**：`lib/client.js` 移除对 `/api/remote-agent/ui/overview` 的轮询与「远程同事接口 404」提示，节点状态行直接读取板子 `machines`；`doctor` 移除 `hub-nodes` 与旧 remote-agent 调度器「还没跑过第一轮」告警。
- **清理过时补丁脚本与文档**：删除 `scripts/patch-remote-agent.ps1`、`scripts/worker-patches/patch-followup-role.ps1`、`scripts/worker-patches/patch-transport-retry.ps1`，更新 `README.md`、`cordis.patch.yml`、`scripts/worker-patches/README.md`、`docs/operator-playbook.md`。
- **修复 CI 内部标识门禁**：脱敏 `docs/audit-2.9.4/summary.md` 第 52 行的本机 hostname。

### 测试
- 更新 `scripts/plugcheck.mjs`、`scripts/model-pick-smoke.mjs`、`scripts/reload-smoke.mjs`、`scripts/acceptance.mjs`、`test/worker/doctor-hub-nodes.test.mjs`、`test/worker/board-resume-claimed-holder.test.mjs` 去除对 `/api/remote-agent/ui/*` 的依赖，并补充 `board_options` / `board_dispatch` / `doctor` 无 remote-agent 告警与 `caps.agentModels` 隔离回归测试。

## v2.9.4 — 2026-12-14（DSH 0.3.0-rc.2 Cordis 4.2 兼容修复）

### 修复
- `lib/index.js`：修复 DSH 0.3.0-rc.2 Cordis 4.2 下直接访问 `ctx.cli` 抛出 `cannot get property "cli" without inject` 导致插件无法激活的问题——可选 `cli` 服务改为通过 `ctx.inject(['cli'], ...)` 注入。
- `lib/worker/agent-runner.js`：`readService(key)` 优先使用 `ctx.get(key)`、再回退 `ctx[key]`（保留 `try/catch`），修复未在 `cordis.patch.yml` 声明 `inject` 的 `llm` 等可选服务在严格 Cordis 4.2 下抛错被吞、导致派发前模型目录预检（AUD-01/AUD-02）静默降级的问题。

### 测试
- 新增回归测试：`test/worker/cli-optional-inject.test.mjs`、`test/worker/index.test.mjs` 与 `test/worker/agent-model-precheck.test.mjs`（覆盖严格 `ctx` 读属性抛 `without inject` 但 `ctx.get('llm')` 可用时模型预检仍生效，以及 `readService` 走 `ctx.get` 优先）。
## v2.9.3 — 2026-12-14（维护通道外派升级修复）

### 修复
- `tools/board_server.py` `redact_obj`：`maint` 任务的 `goal` 读取投影不再脱敏（与写入侧 v2.6.28 S-18 一致）。此前读取 API 把 maint goal 里的 sha256 替换成 `<redacted>`，副机按读取到的 goal 重算 payloadHash 与票据不一致，所有带 sha256 的远程升级在 attest 阶段被拒（`maint-ticket-payload-mismatch`）。
- 回归测试 `test/worker/machine-map.test.mjs`：maint goal 逐字节保留、maint note 仍脱敏、agent goal 保留 40 位 git SHA。
- `lib/solo-board.mjs` 双板对齐修复（`2e74e61`）：`create` 与 `redactObj` 对 `mode=maint` 的 `goal` 逐字节保留、其余字段仍脱敏，并补齐 `test/worker/solo-board-redact.test.mjs` 端到端回归测试。

### 验证
- 2026-12-14 用修复后的板子重签票据（`maint-up292-w1b`）派发 worker-1：`stage=maint verb=upgrade ok=1 reason=ok`，已安装 v2.9.2。
## v2.9.2 — 2026-12-14（审计修复合入 + 红线复审补漏）

### 安全 / 作用域（R1、R3、R9）
- 新增 `lib/event-ctx.js`：`agent/created` / `agent/error` 统一优先订阅 `Symbol.for('cordis.root')`；root 读取或 `.on` 抛错时回退插件 ctx 并 trace。
- worker 半边 `agentUnsub` 改为 root disposer；`worker_status` 新增 `agentListenerCtx`（root/plugin/none），非 root 时 `agentRestrictBroken=true` 并 drain（停止认领）。
- host 对 `worker-*` 会话延迟注册 `sh_*`：worker restrict 成功后才补 `sh_read` / `sh_list`，且永不补 `sh_run` / `sh_write`（纵深防御）。
- doctor 新增 `agent-listener` 检查项，监听退到插件 ctx 时给出 warn。

### 生命周期（R4）
- `apply()` 的 cleanup 加幂等守卫，并注册 `ctx.effect(() => cleanup)`（不可用时回退 `ctx.on('dispose', cleanup)`）；root 监听、38 条路由、4 个定时器与 worker runtime 随 Cordis 卸载自动释放。

### 配对（R2、R8）
- 复用判定改为比较 `pairData.role` 与实际 LAN IP（不再依赖参数 `undefined`）：同角色同 IP 且剩余 >3s 时「换一张」/重开弹窗只复用 1 个码。
- 429/网络失败不再清空 `pairData`：有效期内旧二维码保留、错误提示叠加；倒计时归零后隐藏二维码并提示已过期。
- 未消费配对码持久化到 `state.pair_codes`，签发同步落盘；板子重启后未消费码仍可兑换，已用码 409、过期码 410。

### 门禁 / 文档（R5、R6、R7）
- `package.json` 新增 `audit:collect` script，修复 `check-release-audit.mjs` 的错误指引（不改 version）。
- solo 板 `POST /api/<原型键>`（如 `/api/toString`）改为 404，不再 500 + `ERR_HTTP_INVALID_STATUS_CODE`。
- CI 与 `scripts/smoke-all.mjs` 同步跳过 `dispatch-recovery-smoke`（跟踪见 `docs/operator-playbook.md` §8.1）。
- `docs/pairing-protocol-v2.md` 标注 `role-disabled` 为防御性/正常不可达，明确 used 优先于 expired；README 不再硬编码版本段。

### 测试（先红后绿）
- T1–T3：真实 Cordis 4.2 + dsh-scope（从 DSH app.asar 抽取）派发 `agent/created` / `agent/error`。
- T4/T5：`client-render-smoke` 新增复用、角色切换、<3s 刷新、429 保留旧码、到期隐藏二维码。
- T6/T10：`reload-smoke` 新增只走 `ctx.effect` 的自动卸载场景。
- T7/T8：真实 `board_server.py` 的 UI 配对成功路径与重启后码语义。
- T9：solo 板原型键 404。
- 红绿日志：`docs/audit-2.9.2/red-green.log`；审计留档：`docs/audit-2.9.2/summary.md`。

### 红线复审补漏（2026-12-14）
- `lib/event-ctx.js`：回退到插件 ctx 时保留 root 失败原因（worker_status / doctor 可见具体异常）；单层宿主（root === ctx）判为 root 订阅，不再误判为 plugin 而 drain。
- 配对弹窗：只有界面上确实还显示未过期旧码时才提示「仍是上一次的二维码」；切换角色/IP 撞 429 时选择器回滚到旧码的角色/IP，避免下拉框与二维码错位。
- `tools/board_server.py`：`_cleanup_pair_codes` 对 state 里被改坏的非 dict 条目直接清掉，不让配对接口 500。
- 测试补强：T1 断言 restrict 成功后补齐 `sh_read`/`sh_list`；T2 增加 root.on 调用时抛错与错误文本透传；T4 增加 LAN IP 切换出码、过期/关闭后重开撞 429 的提示校验（client-render-smoke 94 项）。
## v2.9.1 — 2026-12-13（DSH 0.3.0-rc.1 兼容修复 + 配对码节流）

### 兼容（DSH 0.3.0-rc.1 / Cordis 4.2）
- `agent/created` 自 0.3.0 起按 agent 作用域派发：插件 ctx 是 loader/bundle 的子作用域，与 agent 载体是兄弟，收不到该事件 ⇒ 会话里 `board_*` / `sh_*` 工具消失（模型报 unknown tool）。改为把订阅挂到根 ctx，覆盖所有 agent。
- Cordis 4.2 的 `ctx.root` 是需要 `inject` 的服务访问，未声明会抛 `cannot get property "root" without inject`（2.9.0 包内首版修复在 0.3.0 下正是这个报错）。改用全局符号 `Symbol.for('cordis.root')` 读取根 ctx（symbol 读取不走 inject 检查），读取失败退回插件 ctx。
- 工具声明已符合 0.3.0 的 `output: { schema, render }` 要求，无需改动；web server / cli 注册路径实测兼容。
- 实测（0.3.0-rc.1）：宿主启动后 `tools registered 14 (agent:<session>)` + `agent shell tools registered (4)`；新子代理会话可见 14 个 board 工具 + 4 个 shell 工具。

### 配对（扫码）
- 配对码仍在有效期（剩余 >3s）时点「换一张」直接复用当前码、不再请求新码（角色/IP 切换照常重新出码），避免连续换码撞板子 5 个活跃码上限（429）。

### 测试
- 本版三处 JS 改动（`lib/index.js` / `lib/client.js` / `lib/worker/version.js` 版本号），未触板子 Python 与路由表。
- 本版**未新增测试**：配对复用与 worker scope 当时只靠审计探针，这也是 2.9.2「先红后绿」补 T1–T10 的直接原因。
- 发布前回归：`npm run gate` / `npm run smoke` / `npm run gate:stable` 3 次（数字见发布记录）。
## v2.9.0 — 2026-12-12（独立审计修复批次：配对令牌化 + 任务续接/租约/锁 + 弹窗可用性）

### 破坏性变更
- 旧静态派生 app token（`HMAC(admin_secret, "app-operator-v1"/"app-viewer-v1")`）默认不再接受；手机需重新扫码配对。临时恢复：`GP_BOARD_LEGACY_APP_TOKENS=1`（doctor 标 deprecated）。
- `expires_in` 语义修正：旧实现恒为 0，现返回真实剩余秒数（默认 604800）。

### 安全（SEC-01：每设备配对令牌）
- `POST /api/pair` 签发 256-bit 每设备随机令牌，state 只存 `sha256`；默认 7d TTL（`GP_BOARD_DEVICE_TTL_SEC`）。
- `POST /api/revoke`（admin-only）单设备吊销；`admin_fp` 改为 `HMAC(设备令牌, sha256(admin))`——只拿 state.json 不再能离线枚举 admin。
- admin 被移除/轮换/记录缺 `admin_fp` 时旧设备令牌一律 401（fail-closed，变异回归用例覆盖）。
- `state.devices` 非 dict 自愈；≥256 先清过期再按 `last_seen` 淘汰最旧（保留 240）；`last_seen` 仅 300s 粗更新（消除读请求触发的 30s 全量重写）。
- 设备 id 比较两侧 utf-8；body 含 lone surrogate 返回 403 而非断连。

### 正确性（LOG-01..04）
- **LOG-01（P1）**：接管/认领任务要求 `taker` 与请求方一致（不一致 400），不再把别家 run 的任务据为己有；stale 认领任务可被重新占租；租约续接不再把 running 清成 queued。
- **LOG-02**：`resume_claimed` 只对 `queued`/`claim-unknown` 且「本机是认领者」的任务续接（带 `holder` 时按 holder 前缀，兼容旧 `taker` 字段）。
- **LOG-03**：`do_beat` 对 running 心跳在租约前进 ≥5s 时即时落盘；载入兜底保留作边界防御。
- **LOG-04**：单实例锁改为 `<host>|<pid>|<ts>`；跨主机锁 exit=2 并给明确提示，`GP_BOARD_ALLOW_MULTIHOST=1` 显式放行并 warn。

### UI（UI-01/UI-02）
- 扫码弹窗切换角色/IP 重新出码失败时清空旧二维码、序号防旧响应覆盖、失败文案 + 一键换码。
- 扫码/能力探测/压测三弹窗补 `role="dialog"`/`aria-modal`/`aria-labelledby`、初始焦点、Tab 焦点陷阱、Esc 关闭与关闭后焦点归还。

### 文档（DOC-01）
- 运维手册与 README 安装示例版本对齐；`check-maintenance-rules` 增加「安装示例版本一致」检查（MR-01 升级为可执行门禁）。

### CR-2828 补漏（安全复审遗留）
- 路由分类补全（I11）与启动自检（未分类路由 500 `internal-route-unclassified`）。
- 鉴权先于读体（未授权 401 不再被 415/400 抢先）；operator 活跃上限在 `STATE_LOCK` 内判定；入口剥离 `__created_by_role`/`__created_by_fp`。

### 测试
- 新增 `test/worker/cr2828-http-verify.test.mjs`、`board-beat-durability.test.mjs`、`board-multihost-lock.test.mjs`、`board-resume-claimed-holder.test.mjs`、`orphan-recovery.test.mjs`、`pairing-device-tokens.test.mjs`、`ui-dialog-a11y.test.mjs`；`safe-port.mjs` 改为 TEMP 锁文件 pid 独占 + 随机端口。
- `npm run gate`：850 tests / 847 pass / 0 fail / 3 skip；`pack-check` 203 文件 / 1,812,385 B；`npm run gate:stable` 3/3（33.4 / 34.7 / 33.0s）；`npm run smoke` 15/15；`client-render-smoke` 81/81。
- Node 运行时矩阵实测：22.24.0 / 24.22.2 / 26.15.0 全部通过（`docs/audit-2.9.0/compat/node-matrix.md`；Node 22 维护至 2027-04-30，未 EOL）。

### 审计
- `docs/audit-2.9.0/`：独立审计 LOG-01..04 / SEC-01 / UI-01..02 / DOC-01 全修；SEC-01b 主控补丁逐条留痕（`docs/audit-2.8.29/sec01b-mb-fixes.md`）。

## v2.8.28 — 2026-12-11（手机扫码配对 + 安全收口）

### 新功能：手机扫码接板（operator / viewer）
- 板子新增 `POST /api/pair/code`（admin / UI 会话签发）与 `POST /api/pair`（免 token 兑换）：6 位 Crockford Base32 一次性码，TTL 120s（`GP_BOARD_PAIR_TTL_SEC`），成功返回 `{ok:true, token, role, board, version:4, expires_in:0}`。
- 角色：`operator` 只读全板 + 只能 `POST /api/create`、`/api/say`（maint/exec/票据、take/beat/mark/release/attach/alias/seed/prune 一律 403）；`viewer` 只读 `/api/health`、`/api/board`。
- 派生 token：`HMAC-SHA256(admin_secret, "app-operator-v1" / "app-viewer-v1")`，只暴露哈希；admin 换密后重算，旧派生码失效。
- 限速与上限：签发/兑换各 5 次每分钟每 IP；活跃码上限 5（超限 429 `too-many-active-codes`）；operator 建单 6/min、30/h、未终结任务 ≤20（`GP_BOARD_OP_RATE_MIN` / `GP_BOARD_OP_RATE_HOUR` / `GP_BOARD_OP_MAX_ACTIVE`）。
- 插件侧：`/api/board/ui/pair` 仅回环（host 与 socket peer 双校验）+ UI 会话守卫；面板「手机图标」弹窗出二维码、角色切换、倒计时。新增 `lib/board-pairing.js`（码校验/URL 归一/SVG/终端块）、`lib/board-net.js`（LAN 枚举，过滤 198.18/15 与 Clash/Meta/SSTAP/Radmin/Wi-Fi Direct 等虚拟网卡）、`lib/vendor/qrcode.js`（MIT，头部记录上游 URL 与本地 SHA256）。
- 新增 `docs/pairing-protocol-v2.md`；`docs/operator-playbook.md` 增「手机扫码接入」。

### 安全与正确性
- **SEC-2828-01（P0）**：operator 提交空/缺省 `mode` 曾落库并被 worker 归一到 `exec`。现服务端归一 `agent`；`migrate_operator_tasks()` 迁移旧 state（空 mode→agent，exec/maint→`blocked`）；`lib/worker/executor.js` 对 `created_by_role=operator` 的 exec/maintenance 兜底 `blocked / operator-mode-forbidden`（纵深防御）。
- **SEC-2828-09（P3）**：非字符串 `mode`（`{}`/`[]`/`true`/`1`）返回 400，不再 socket hang up / traceback；带异常 mode 的旧 state 板子可正常启动。
- **SEC-2828-08（P2）**：QR 回环地址补全（127/8、0/8、`::1`、IPv4-mapped、`*.localhost`、尾点、`127.1`、十进制写法），port 0 与非 http(s) 协议拒绝。
- **SEC-2828-13（P3）**：配置 `GP_BOARD_TRUSTED_PROXIES` 时启动打印「前置代理必须覆写 X-Forwarded-For」，文档同步（代码仍信任已配置代理）。
- 交付边界放行：`lib/worker/executor.js`（P1 修复必需、工单 §6 未列）与 `test/worker/board-token-map.test.mjs`（§4 要求扩展、§6 漏列）由主控放行；`scripts/reload-smoke.mjs`、`scripts/worker-merge-smoke.mjs` 仅同步路由计数 37→38。

### 测试
- 新增 `test/worker/board-pairing.test.mjs`、`test/worker/board-net.test.mjs`、`test/worker/pair-payload.test.mjs`；扩展 `test/worker/board-token-map.test.mjs` 与 `scripts/board-server-smoke.py`；`test/required-cases.json` 登记。
- `npm run gate`：826 tests / 823 pass / 0 fail / 3 skip；`pack-check` 196 文件 / 1,779,062 B；`npm run gate:stable` 3/3；`npm run smoke` 15/15。
- 已知抖动：`scripts/rescue-lifecycle-smoke.mjs` 的 20s 阈值偶发（文件与基线逐字节相同，非本版引入），发布验收按 3 连跑通过处理。

### 审计
- `docs/audit-2.8.28/`：独立审计 13 条（SEC-2828-01..13）；终审 P0/P1/P2 全修，放行项与环境抖动项在 summary 留痕。

## v2.8.27 — 2026-12-08（preset 兼容 + 诊断收口 + CI/跨平台修复入包）

### 兼容与诊断
- **AUD-03（P3）**：legacy `agentPreset: default` 在未显式配置 `worker.agentTools.allowedPresets` 时自动迁移为 `standard` 并给 warning；显式白名单优先，不迁移。`lib/worker/config.js` / `test/worker/agent-preset-default.test.mjs`。
- doctor 在 `agentEnabled` 且 `agentPreset` 不在白名单时输出 `preset-not-allowlisted`（error，含白名单与实际值 + 可操作 hint）；原 `agent-preset-not-allowed` 并入该检查。`lib/index.js` / `test/worker/index.test.mjs`。
- `docs/operator-playbook.md` 补：升级 preset 兼容、D1「板子节点无 host」限制、模型预检两个错误码（`agent-model-unavailable` / `agent-model-unknown`）。

### 随版入包的 CI/跨平台修复（7edd3da）
- plugcheck：PyYAML 安装顺序、`waitWebOrigin()` 定时器 `unref`、POSIX 路径（`isWithin` / `expandPath` / `allow_reuse_address`）、`dispatch-recovery-smoke` 契约、`exec-auto-allowlist` 的 `realpathSync.native`、README CI 徽章。

### 测试
- `agent-preset-default.test.mjs` +2、`index.test.mjs` +2（doctor）；`npm run gate` 808 tests / 805 pass / 3 skip / 0 fail。

## v2.8.26 — 2026-12-06（模型预检 + CLI 票据收口 + 发布审计机械门禁）

### 安全与正确性
- **AUD-01（P2）**：`lib/worker/agent-runner.js` 派发前按宿主模型目录预检；本机探测模型/不支持模型 → `blocked / agent-model-unavailable`，note 含可用模型（≤8）与「caps.models 只是探测清单」；宿主无目录时保持原行为，provider 返回「模型名不支持」时同样转 `blocked`。
- **AUD-02（P2）**：不存在的模型 → `blocked / agent-model-unknown`，不再打到 provider 才 `failed`。
- `createDshAgentHost.listModels()` 只信任显式模型目录（`listModels/getModels/getProvider` 或带 `models` 数组的 provider 容器并展开），不把 provider 容器 id 当模型名；模型名匹配大小写不敏感。
- **REL-24-03 收口（P1）**：`scripts/maint-ticket.mjs sign` 未传 `--task-id` 时直接 exit 2 并提示；库层默认值不变，面板自动签发不受影响。

### 发布工程
- 新增 `scripts/check-release-audit.mjs`：`prepublishOnly` 校验 `docs/audit-<ver>/summary.md`、counterproof `verdict=PASS`、D 矩阵无 `UNKNOWN` 且 `BLOCKED` 须写原因；`DSH_SKIP_RELEASE_AUDIT=1` 仅供本地预演。
- `README.md` 标明 `--task-id` 必填（2.8.26 起）；`docs/operator-playbook.md` 增补 `caps.models` 与 agent 模型目录的区别、本机 exec 自测说明。
- `docs/audit-2.8.25/` 两处本机绝对路径脱敏（`no-internal-identifiers`）。

### 测试
- 新增 `test/worker/agent-model-precheck.test.mjs`（8 例）与 `test/worker/maint-ticket-cli-taskid.test.mjs`（2 例），并登记 `test/required-cases.json`。
## v2.8.25 — 2026-12-06（长期维护机制落地 + 外审 52 条收口）

### 维护期机制（新增）
- 新增 `docs/maintenance-rules.md`：维护期变更边界、L0–L3 分级准入矩阵、「改一处必扫同类面」清扫表、防假绿灯测试与审计铁律、发版前检查清单。
- 新增 `scripts/check-maintenance-rules.mjs`：`MR-01` ~ `MR-10` 十项机械门禁（版本四处同步、幽灵脚本、板子 alias 折叠、solo/Python 对齐、config-set 白名单、fail-closed 默认、UI 会话、资源防泄漏、prepublishOnly/CI 绑定、用例台账）。
- 接入 `npm run gate`、`prepublishOnly` 与 GitHub Actions CI；`AGENTS.md` 增加维护期守则与「每 3 个维护版本独立复审」要求。

### 安全与正确性修复（外审 52 条中的 P0/P1/P2）
- **SEC-24-01（P1）**：`tools/board_server.py` 的 `_canon_machine` 不再把自报 `caps.alias` 折回身份，新增 `_resolve_display_machine` 仅供非鉴权路径；`do_caps` 的 alias 冲突检查扩展到 token 表与已有任务目标机。
- **REL-24-02（P1）**：`scripts/deploy/upgrade-worker.ps1` 的 `.zip` 分支改为从包内 `package.json` 读取目标版本；读不到时跳过安装后版本比对，避免「已停 DSH 再 Die」。
- **REL-24-03（P1）**：`scripts/maint-ticket.mjs` 支持 `--goal` 别名并在帮助中说明 `--task-id/--ttl` 默认值。
- **UX-24-01（P1）**：`lib/client.js` 行内「打回」只复用当前展开任务的备注，缺失时弹窗要求填写原因，不再把其他任务的草稿串到本任务。
- 板子：新增 admin-only `POST /api/prune`；状态快照与合并写统一持 `STATE_LOCK`（RLock）；未知 `task_id` 认领返回 404。
- 面板：写请求统一走 `sessionReady` 并在 403 后重试；加载态、错误 hint、键盘可达性修复。
- 部署：`restart-dsh-helper.ps1` 支持按 profile 精确重启；换包后启动失败自动回滚 `.pre-*` 并保留最近 3 份；新增 `rollback-worker-1.ps1`。
- 长期资源：`sh_read` 的 fd 用 `finally` 关闭、`runOnce` 清理 timer、`node-ops` 增加 `MAX_OPS`、`agent-budget` 原子写重试。

### 测试与门禁
- 新增 `test/worker/maintenance-guardrails.test.mjs`、`test/worker/review-2824-full-fixes.test.mjs` 等 7 条用例；`test/required-cases.json` 台账 86 条。
- `client-render-smoke` 76/76；`board-server-smoke.py`、`solo-board-smoke.mjs`、`shell-guard-smoke.mjs`、`ui-guard-smoke.mjs` 通过。

### 已知事项
- 共享盘上的部署脚本需与本版同步（`check-deploy-defaults` 会校验）。
- worker-3 仍为 2.6.20；npm 尚未发布（需登录 + `--access public`）。
- 2.8.25 未上真机，发布前按 L3 清单核验。

## v2.8.24 — 2026-12-04（全量收口：R-04b/RW-01 审批指纹 v2、R-05b 白名单可观测、R-09 受信代理、R-11 面板五项、R-12 claim 404 及 r2 加固）

### 安全与状态机修复
- **R-04b / RW-01（P2）**：审批指纹升级至 v2，纳入 `preset`、`tools`（归一化排序）、`workspace`、`machine`；新增统一取值函数 `approvalExtras(config, task)`，并在 `lib/worker/index.js`、`lib/worker/agent-runner.js` 与 `lib/worker/maint-verbs.js`（RW-01 修复主审批路径绕过）三处统一传入；旧 32 hex（v1）与 16 hex 记录命中后就地升级，升级写盘失败保持 fail-closed；保留跨 `taskId` 复用。
- **R-05b（P2）**：`lib/index.js` 的 doctor 检查新增 `pkg-trust-unset` warn（配置了 `maintenancePkgDir` 但未配 `trustedPackages` 白名单时提示风险与 `Get-FileHash` 生成方式），不改 `pickLatestTarball` 默认放行；`docs/operator-playbook.md` 补充白名单说明及 2.9 默认 fail-closed 计划。
- **R-09（P3）**：`tools/board_server.py` 新增 `GP_BOARD_TRUSTED_PROXIES`（逗号分隔 IP/CIDR，非法项启动告警并跳过），仅当 socket peer 命中名单时采用 `X-Forwarded-For` 最左非空值参与 `is_local` 判定，否则忽略该头。
- **R-12（P3）**：`tools/board_server.py` 的 `POST /api/claim` 对未知 `task_id` 返回 `404 {"error":"task-not-found","task_id":...}`，不再自动建幽灵任务；同步更新 `scripts/board-server-smoke.py` 与运维手册。
- **r2 加固合并**：包含 `UI` 异步异常捕获与会话守卫、`emergency-commands` 注入防护、`solo-board` 端口与终态校验、`exec` 自动白名单边界、`trustedPackages` 校验、`board_server` 状态写盘回滚与跨机 reconcile / 状态矩阵加固。

### 面板体验修复（R-11，P2）
- **R4 / R5**：行内「打回」排除 `failed` 任务、保留 `title`，点击前增加 `window.confirm` 二次确认。
- **R6**：详情区 placeholder 明确改为「产物路径（交付可空）」「打回原因（打回必填，交付可空）」，`act('blocked', ...)` 前校验原因非空，为空时提示「打回必须填写原因」并中止（保留 `'GUI 打回'` 兜底文案）。
- **R7**：首屏 `data === null && !error` 时列表区显示「加载中…」。
- **R8**：`act` 失败与异常提示拼接服务端 `hint`。

### 测试与门禁
- 新增 `test/worker/agent-approval-v2.test.mjs`、`test/worker/agent-approval-maint-path.test.mjs`、`test/worker/board-trusted-proxy.test.mjs`、`test/worker/ui-blocked-guard.test.mjs`、`test/worker/board-claim-unknown.test.mjs` 及 r2 12 份回归测试，全部登记于 `test/required-cases.json`。
- 副本验收门禁：`node --test "test/worker/*.test.mjs"` 3×连跑 **777 tests / 774 pass / 3 skip / 0 fail**；`plugcheck`（routes=37）、`check-ui-post-headers`（violations=0）、`check-invariants`（8/8）、`client-render-smoke`（76/76）、`board-server-smoke` 全绿。
- `docs/review/findings.json` 增至 **79** 条，version 2.8.24。

### 审查修复收口（2.8.24 复审，12 项闭环）

- **REV-01（P1）**：受信代理场景的 `X-Forwarded-For` 改为**从右向左**跳过受信代理取最右非受信 IP；`do_POST` 解析异常由 `pass` 改为 `__client="unknown"`（fail-closed）。
- **REV-02**：`uiGuard` 注释与运维手册改为诚实边界（防跨站/DNS-rebinding/远端浏览器，不隔离本机同用户进程）。
- **REV-03**：审批旧 16 hex / v1 32 hex 记录默认不再升级（带 extras 的 v2 校验直接拒绝）；仅显式 `allowLegacyUpgrade: true` 允许迁移。
- **REV-04**：`approvalMode=auto` + 空 `execAutoAllowlist` 的 reason 改为 `auto-allowlist-miss`，告警与文档同步（保持 fail-closed）。
- **REV-05**：`uiAllowedHosts` 显式命中的内网 Host 不再被 peer 回环门槛误挡；伪装回环 Host 仍 `403 peer`。
- **REV-06**：升级链 TOCTOU 双端消除——`tar.js` 支持直接解包已校验的 `Buffer`，worker 侧不再二次读盘；Host 侧单 fd 读取计算 sha。
- **REV-07**：solo 板对齐 Python 板——未知 claim 返回 `404 task-not-found`，`queued` beat 返回 `409 not-claimed`。
- **REV-09**：`_atomic_mutation` 的 try/rollback 全部纳入同一个 `STATE_LOCK`（RLock）块，消除并发交错覆盖。
- **REV-12**：客户端保存 `sessionReady` Promise 并在写前 await；`403 why=session` 自动刷新令牌重试一次。
- **REV-08**：恢复 `docs/review-response.md` 20 项历史记录；`findings.json` 补 `REL-2823-01/02` 等，共 **81** 条。
- **测试**：新增 `test/worker/review-2824-hardening.test.mjs`（6 条定向回归），全量 **783 tests / 780 pass / 3 skip / 0 fail**（3 次连跑）；`docs/review-response.md` 保留历史段。

## v2.8.23 — 2026-12-02（全量审查 2.8.22：claim 终态收口；两条报告项复核为旧版）

### 安全修复
- **SEC-2822-01（P1）**：`POST /api/claim` 原来只拦 `done`/`superseded`，`failed`/`blocked` 同样是终态却能被直接调 API 翻回 `claimed`（worker 自己的 `isClaimable` 只认 `queued`，但脚本/旧客户端可绕过）。现补 `task-terminal` 拦截（`hint` 注明「已失败（需重新派单）」/「已阻塞（需人工处理）」）；`done`/`superseded` 沿用旧文案，避免面板与脚本匹配失效。

### 审查复核（报告项，本轮不改代码）
- **COR-2822-01**：报告称 `agent-runner` 深层配置缺少 `normalizeAgentTools`——复核为旧版代码，`a086b35` 的 `lib/worker/agent-runner.js:263`（run）与 `:604`（missingAgentPolicy）已统一归一化，报告引用的锚点文本在当前文件不存在。
- **UX-2822-01**：报告称面板「重启/升级」无二次确认与防抖——复核为旧版代码，`lib/client.js:1977-1984` 自 v2.7.25 起已有 `window.confirm`、`nodeLock` 同步锁与 `nodeBusy` 置灰文案。

### 测试
- 新增 `test/worker/board-claim-terminal.test.mjs`（blocked/failed 409 + 状态不翻转；queued 仍可认领、done 仍按旧文案拒绝），已登记 `test/required-cases.json`。I-7 修前红：还原旧闸门后 blocked claim 返回 **200**（expected 409）。
- `docs/review/findings.json` 增至 **73** 条，version 2.8.23。

## v2.8.22 — 2026-12-02（外审 2.8.21：take/untake 归 admin、未指派任务不再放行、legacy admin 回显）

### 安全修复
- **SEC-2819-08（P1）**：`/api/take`、`/api/untake` 从 `task_routes` 移入 `admin_routes`——调度占位是 Host 的派发权，机器绑定 token 调用返回 `403 admin-only`；worker 只保留 `claim/beat/mark/release/attach` 本机任务动作。**部署注意**：Host 必须用 admin token（`GP_BOARD_TOKEN` 或 `GP_BOARD_TOKEN_MAP` 的 `admin` 键），机器 token 只给副机。
- **SEC-2819-09（P1）**：`task_routes` 的归属校验不再「任务有 machine 才校验」——任务 `machine` 为空同样视为不匹配，机器 token 一律 `403 machine-forbidden`；本机任务（大小写折回后相等）不受影响。此前可抢认/篡改未指派的公共排队任务。
- **SEC-2819-10（P3）**：`GET /api/health` 增 `legacyAdminActive`——旧的单一 `GP_BOARD_TOKEN(S)` 仍等价 admin（过渡期保留），但运维/doctor 可据此发现「所有节点都拿到 admin」的部署；2.9.0 计划用 `GP_BOARD_ENFORCE_TOKEN_MAP=1` 收口。

### 测试
- `test/worker/board-token-map.test.mjs` 增：未指派任务 `claim/mark/attach` 全部 403、`take/untake` 403、本机任务 claim 仍 200、`legacyAdminActive=false`（token map 部署）。I-7 修前红证据：还原旧闸门后 `claim t3` 返回 200（`%TEMP%\i7-red-2822.log`）。
- `test/worker/board-route-classification.test.mjs`：`take/untake` 归 `admin` 的关键面断言。

### 文档
- playbook `?machine=` 段补：`take/untake` 为 admin-only、空 `machine` 任务对机器 token 一律不可操作、`legacyAdminActive` 的含义。

## v2.8.21 — 2026-12-02（自查收口：?machine= 大小写、health 计数、events 顺序 + 路由分类静态守卫）

### 修复（主控自查，2.8.20 之后的相邻面）
- **SEC-2819-05（P3）**：`GET /api/board?machine=` 的绑定校验原来大小写敏感——token 键 `worker-1`、请求写显示名 `?machine=worker-1` 时，机器未上报 caps 前会被 `403 machine-forbidden`（拒绝合法访问）。改为两边 `_canon_machine(...).lower()` 比较。
- **SEC-2819-06（P3）**：`GET /api/health` 带机器 token 时返回全板 `tasks` 总数，与「绑定 token 只看本机」契约不一致。改为：绑定 token 只统计本机任务，admin 仍是全板。
- **SEC-2819-07（P3）**：`board_snapshot()` 原来先取 `events[-30:]` 再按机过滤，繁忙板子上本机事件会被别机事件挤出尾窗。改为 `board_snapshot(ticket_for_machine, events_for_machine)` 先按机过滤再取尾 30 条。

### 测试
- `test/worker/board-token-map.test.mjs` 增：`?machine=worker-1` 显示写法 200、`/api/health` GT=1 / admin=2、管理面与别机任务面 7 条 403；新增 `SEC-2819-07` 用例（本机 1 条 + 别机 31 条，本机事件不能被挤出尾窗，admin 仍只取 30 条）。
- 新增 `test/worker/board-route-classification.test.mjs`：把 `board_server.py` 的 POST route 字典与 `admin_routes`/`task_routes`/member 三类对账——**新增路由不分类测试就红**；同时静态断言 GET 只有 health/board/HTML 三条、HTML 必须 admin-only。这是对「每轮外审都在相邻面找到漏项」的结构性收口。
- 两份文件都已登记 `test/required-cases.json`。

### 门禁
- `npm run gate`：**738 tests / 735 pass / 3 skip / 0 fail**；pack-check **165 文件 / 1,679,816 B**（unpacked 3,482,064 B）。
- `gate:stable` 3/3；`npm run smoke` 15/15。

## v2.8.20 — 2026-12-02（外审 code-and-review 的 4 条机器 token 收口）

### 安全修复
- **SEC-2819-01（P1）**：机器绑定 token 不能 `POST /api/create`（建单是 admin/调度动作），返回 `403 admin-only`；此前可自派任务/刷队列。
- **SEC-2819-03（P2）**：绑定 token 的 `GET /api/board` 的 `events` 按机器切片——`events` 带任务标题/goal 前 120 字，此前未随 `tasks` 一起过滤，可跨机读取。
- **SEC-2819-02（P2）**：token 键小写（`worker-1`）与任务显示写法（`worker-1`）在机器尚未上报 caps、alias 也映射不到时折不回同一身份，导致自己的任务不可见；GET 切片与 POST 归属校验统一按 `canon.lower()` 比较。
- **SEC-2819-04（P3）**：`checkAgentPreset` 对 `allowedPresets` 候选补 `.trim()`，调用方直接传原始配置（如 `" narrow "`）不再误拒。

### 测试与文档
- 新增 `test/worker/board-token-map.test.mjs`（起真实 Python 板子）：验 tasks/events 只含本机、`/api/create` 403、跨机 claim 403、token 键小写可见性、`GP_BOARD_TOKEN_MAP` 过短时 `exit 2`；已登记 `required-cases.json`。
- `docs/operator-playbook.md` 的 `?machine=` 段改写为「机器 token 可见面/写入面」契约（含 admin-only create 与 events 切片）。
- 端口 flake 收口：Windows 动态端口范围可低至 1024–15000，`listen(0)` 偶发落到 Fetch blocked port（6000/6566/6665–6669/6697/10080），`fetch` 直接 `bad port`，表现为「响应过大 / snapshot URL」等无关用例假红。新增 `test/worker/safe-port.mjs`（`listenSafe`/`freeSafePort`），并接入 `transport.test`、`index.test`、`board-token-map.test`、`scripts/worker/fake-board.mjs`、`scripts/acceptance.mjs`、`scripts/worker-merge-smoke.mjs`。

### 门禁
- `npm run gate`：**735 tests / 732 pass / 3 skip / 0 fail**；pack-check **164 文件 / 约 1.68 MB**（unpacked 约 3.47 MB）。
- `gate:stable` **3/3 绿**（18.7s / 18.3s / 18.4s）；`npm run smoke` **15/15 PASS**（dispatch-recovery SKIP legacy）。

## v2.8.19 — 2026-12-02（按机鉴权收口 + agent preset 默认收紧 + 审批恢复入口；外部补丁经主控审查合入）

### 按机鉴权（F-01）
- **`GP_BOARD_TOKEN_MAP`**（JSON）：`admin` 为保留键（全权），其余键为机器名（小写 `[a-z0-9][a-z0-9._-]{0,63}`），token 只能操作本机；旧 `GP_BOARD_TOKEN` / `GP_BOARD_TOKENS` 兼容为 admin；启动强校验（JSON/长度 ≥16/重复/键名/同一枚既 admin 又绑定机器）失败 `exit 2`。
- **任务级归属**：claim / beat / mark / release / take / untake / attach 等改任务前必须校验任务自身 `machine` == token 绑定机器，跨机 `403 machine-forbidden`；认领时不再改写 `machine`。
- **票据**：绑定 token 不得读他机 maint 票据；`mode=maint` 且 done **必须带票**；旧 worker 无票默认 403，仅 `GP_BOARD_LEGACY_GRACE=1` 时首次放行并标 `receipt-unverified`，第二次 403。
- **读取切片与授权**：`GET /api/board` 不带 `machine` 时普通 token 只看自己，admin 看全板；`GET /api/board?machine=` 跨机 403；`/api/maint-key` 等管理接口 admin-only。
- **交付门**：`__delivered__` 的权限随「无任何绑定 token」而定（防止无人值守机器被限制）。

### agent preset 默认收紧（F-02）
- `normalizeAgentTools()` 在 `allowedPresets` 为空时默认 `['standard']` 并告警；`checkAgentPreset` 对不在列表的 preset 返回 `agent-preset-denied:<preset>`。
- doctor：删除 `gate-open-presets` warn，新增 `agent-preset-default` info（提示正在使用默认集）。

### 审批恢复入口（F-04）
- worker 的 `approve` 动作接受 `queued` 或 `blocked && reason==='agent-approval-required'`；面板 `/api/board/ui/agent-approve` 对本机返回带 taskId 的 `hint`；playbook 补 `maintenanceWriteEnabled` 对 approve 的约束。

### 机器身份一致性（F-05）
- Host 与 worker 的 `detectMachine` 对齐：`DESKTOP-*` / `DESKTOP2*` / 未知名 / 空名规则一致；`DSH_MACHINE_HOSTNAMES` 映射优先（v2.10.0 起已移除旧机器代号硬编码前缀）；doctor 新增 `machine-map` warn；`install-agent-worker.ps1` 不再静默空 machine。

### 集成修正（主控合入时补齐，外部补丁未覆盖）
- `lib/worker/agent-runner.js`：`checkAgentPreset` 两处调用点补 `normalizeAgentTools(...).tools`（否则默认集不生效）。
- `test/worker/agent-runner.test.mjs`：`withAgent` 默认显式 `agentTools:{allowedPresets:['test-preset']}`，F-02 用例传 `{}`。
- `lib/worker/config.js` 的 `detectMachine` 兼容字符串入参、区分空串与缺省；`lib/index.js` 空主机名返回 `''`。
- `machine-map` / `index.test` / `board-server-security` / `required-cases` 的旧断言与清单按新契约更新（legacy grace 默认关）。

### 测试稳健性（主控）
- `test/worker/solo-board-redact.test.mjs`：Windows 动态端口范围可低至 1024–15000，`port:0` 偶发命中浏览器/undici 禁用端口（6000、6665–6669 等）导致 `fetch bad port`；`startBoard()` 用 `/api/health` 探活，失败自动换端口重绑（最多 6 次）。
- `scripts/acceptance.mjs`：默认端口 8977 被遗留测试板子占用时会静默连到别人的板子，报一堆假 `no such task`；改为先探测，占用则自动换空闲端口并打印提示。

### 门禁
- `npm run gate`：732 tests / 729 pass / 3 skip / 0 fail；check-deploy PASSED；pack-check 162 文件 / 约 1.67 MB。
- `gate:stable` 3/3 轮绿；`npm run smoke` 15/15 PASS（dispatch-recovery SKIP legacy）。

## v2.8.18 — 2026-11-30（面板显示 agent 回答：note 截断前先提取 answer）

### 修复
- 2.8.17 之后，agent 任务完成时面板只看得到「结果：通过 · allow:any …」，看不到模型回答：回答由 worker 写进 note 的 `answer="…"` 段，而面板快照把 note 截到 120 字，回答经常正好落在截断之后。
- 新增 `lib/worker/agent-answer.js` 的 `extractAgentAnswer(note)`：在截断前从 note 尾部提取 `answer="…"`。
- `lib/index.js` 的任务快照新增 `answer` 字段（最多 300 字），`note` 仍按 120 字截断。
- `lib/client.js` 任务详情新增「回答：」行（保留换行），旧任务的回答也会随快照重建而显示。

### 测试
- 新增 `test/worker/agent-answer.test.mjs` 4 条（含引号/换行、无 answer、非字符串输入）；`test/required-cases.json` 已登记。
- `npm run gate` 全绿；`gate:stable` 3/3；`smoke` 15/15；pack-check PASS。
## v2.8.17 — 2026-11-30（审批按钮闭环 + 内网信息清理 + 安全返工 F/G；外包补丁经主控审查收口）

### 审批按钮（原计划 2.8.16）
- 面板：agent 任务在 `blocked` 且原因为 `agent-approval-required` 时，任务卡出现「批准并执行」；确认框显示完整 goal（不截断）、machine、model；二次确认后 `POST /api/board/ui/agent-approve {machine, taskId}`。
- 服务端：Host 只校验 machine/taskId（拒绝任何调用方自报指纹），派发 `approve` 写动词；副机从看板读取 `task.goal`，用 `promptFingerprint(goal, model, provider)` 重算指纹并 `approvals.record` 落盘；回执按「看板 note 里的结构化原因 + 落盘结果」三态（confirmed / timeout / unconfirmed）。
- 客户端不再解析或发送指纹，只认结构化原因，避免「伪造 note 骗批」。

### 内网信息清理（原计划 2.8.16）
- `DSH_MACHINE_HOSTNAMES`（JSON）取代硬编码主机名映射；`DSH_SHARE_DIR` 取代硬编码共享盘路径；未配置时按空表/跳过处理，坏 JSON fail-closed 告警。
- 仓库与文档中 4 类内网标识（真实主机名、用户目录绝对路径、`192.0.2.x` 示例网段、共享盘盘根）全量清零；新增 `test/worker/no-internal-identifiers.test.mjs` 覆盖 lib/scripts/docs/test + CHANGELOG/README/package.json（含账号名规则）。
- 说明：`?machine=` 只是视图过滤，不是身份认证（playbook §2.1 已标注）。

### 安全返工 F（双审 P1）
- **F-01 指纹规范化**：`promptFingerprint` 改为 `JSON.stringify([normalizeGoal, model, provider])`，消除 `\u0000` 拼接的多字段碰撞；旧 16 位记录只读兼容，新审批一律 32 位。
- **F-02 写盘失败 fail-closed**：`record()` 必须落盘成功才更新内存；写盘失败返回 `approval-write-failed`，同进程 `check()` 也不会命中；旧 16 位记录迁移失败同样 fail-closed。
- **F-03 块标量脱敏统一**：`fix-allowlist` / `repair-team-block` / `install-agent-worker` / `set-team-config` 四份 PS 统一状态机，覆盖 `|`、`|-`、`|+`、`|2-`、`>-`、`>2`、带引号 key、`- token: |` 列表项；列表项以 `- ` 之后的内容缩进为基准，续行不再被当 key 解析；预览/报告只出现 `<redacted>`，写盘保真。

### 安全返工 G（双审 P2）
- **G-01 审批跨机校验**：`runApprove` 要求 `task.machine === 本机`，且 mode=agent、status 为 queued 或带结构化原因的 blocked；路由在派发前先预检任务存在/归属/状态，不再「先派发后校验」。
- **G-02 审批原因结构化 + marker 锚定**：worker 回写 `reason='agent-approval-required'` 与 `result.reasons`，board 持久化；客户端与服务端只认结构化字段，不再对 note 做宽松子串匹配。
- **G-03 mark 回传票据**：claim 响应带 `maint_receipt_version=1`，worker 在 done 时回写原 `maint_ticket`，board 用 `hmac.compare_digest` 校验后写 `maint_receipt_verified=true`；旧 worker 首次无票放行并标 `receipt-unverified`，第二次 403。
- **G-04 审批显示完整 goal**：确认框不再截断 80 字；agent 任务忽略提交者可控的 note，只用看板 `task.goal`；goal 保留换行、剥控制字符。
- **G-05 hex 脱敏**：恢复 40–128 位并支持 `sha256:` / `digest:` 前缀豁免；goal 不做 hex 脱敏；kv 规则补 `token/secret/password` 等裸键。
- **G-06 客户端行为测试**：`client-approval-ui.test.mjs` 改为真实 bundle + 假 window/React 的行为测试（四态、并发锁、body 只含 machine/taskId）。
- **G-07 test-inventory**：从整文件子串匹配改为词法扫描真实 `test()/it()/wt()` 标题，允许空清单文件。

### 残余风险（未在本次修复）
- board token 仍是全板共享身份（P2-01，系统级边界）；agent 宿主 preset 的工具面未做进一步收窄（P1-03，需 DSH 侧配置）；`?machine=` 非身份认证。

### 门禁
- `npm run gate`：723 tests / 720 pass / 3 skip / 0 fail；check-deploy PASSED；pack-check 159 文件 / 约 1.67 MB（unpacked 3,440,191 B）。
- `npm run gate:stable`：3/3 轮全绿；`npm run smoke`：15/15 PASS。
- 主控验收：交付 zip 的 25 个改后文件与工作区 sha256 全等；12 个定向测试 199/199；修前失败证据见 `delivery/pre-fix-*.log`（指纹碰撞、写盘 fail-open、四脚本块标量泄漏等）。

## v2.8.15 — 2026-11-28（安全复审 G-01..G-05 + N-02；外包补丁经主控审查收口）

- **G-01（P1）shell 工具先拒 UNC/设备路径，再 realpath**：`lib/shell.js` 新增 `isUncOrDevicePath()`（`\\`、`//`、`\\?\`、`\\.\`），`withinRoots()` 在任何 `fs.realpathSync.native` 之前直接拒绝；`sh_read` / `sh_write` / `sh_list` / `sh_run` 的 `cwd` 统一走它。修前：`sh_read('\\\\server\\share\\x')` 触发 4 次 realpath；修后 fake-fs 计数 `realpath=0 stat=0 spawn=0`。
- **G-02（F-01 延伸）多行/异常脱敏**：`fix-allowlist` / `repair-team-block` / `install-agent-worker` 增 `Redact-YamlText` —— 块标量 `token: |` 的后续行、`- token: SECRET` 列表项、`Problems` / `Warn` / `Die` 输出都不再明文进预览/报告；`set-team-config` 的换行异常也不再回显原值。
- **G-03 `.dsh*` glob**：`agent-gate` 的 `dsh-home` 规则接受 `.dsh*` / `.dsh?` / `.dsh[` 通配起始；`cat .dsh*\secrets\x`、`gc .dsh?\maint\maint-key.json` 等四种形态均 `rule:dsh-home` 拒绝，`cat notes.txt` 仍放行。
- **G-04 solo 看板全出口脱敏**：`loadState` 载入即脱敏 tasks/machines/events（磁盘原文不动）；`/api/board` 的 `note` / `caps` / `live` / `events` 全部 `redactObj`；成功 `take` 对目标机恢复**原始** `maint_ticket`（其他读法仍剥离）；`redact` 补裸 PEM 多行规则。
- **G-05 缺省审批更安全 + token-in-prompt**：`agentApproval` 缺省改为 `confirm`（显式 `auto` 才自动放行，并推 warning「任务内容会不经本机确认直接发给 provider」）；`agent-gate` 新增 `token-in-prompt` 规则（JWT / PEM / Slack / GitHub / 长 hex 上下文）。
- **N-02**：`board_server` 与 `solo-board` 的 500 不再回显异常详情，只返回 `{"error":"internal","ref":"…"}`，完整 traceback 写本机 stderr。
- **打包**：`package.json` 的 `files` 移除 `docs/issue-10/`（未随包分发）。
- **测试组织（主控）**：exec-runner 的两条真实 pwsh 集成测试默认不在 `npm test` 的并行文件里跑（`DSH_HEAVY_EXEC_TESTS=1` 才跑），新增 `scripts/exec-heavy-smoke.mjs` 在 smoke 里串行执行；smoke 14→15 项。这修掉了 `gate:stable` 在满负载下被真实 pwsh 启动 / `taskkill` 3s 封顶拖红的既有 flake（I-6 要求连续 3 次全绿）。
- **门禁**：`npm run gate` 685 tests / 682 pass / 3 skip；`gate:stable` 3/3 轮全绿（20.6 / 25.3 / 24.7s）；`npm run smoke` 15/15；pack-check PASS（153 文件，含 `scripts/deploy/` 与 `test/` 全量）。



- **F-01 部署/修复脚本不再把 token 写进预览与报告**：`fix-allowlist` / `repair-team-block` / `install-agent-worker` / `set-team-config` 统一 `Redact-YamlLine`；`Say`、预览、`%TEMP%` 与 `<UNC_SHARE>` 报告里只出现 `token: '<redacted>'`；真正写盘的 YAML 仍保留原 token（脱敏只发生在展示与日志边界，实测写盘保真）。
- **F-02 agent 会话工具面与 prompt 黑名单加固**：`WORKER_SESSION_DENY` 补 `sh_run` / `board_assess`；`agent-gate` 的 `dsh-home` 覆盖整个 `.dsh` / `.dsh-*` 家族（含 `dsh-team/config.json`、`maint/maint-key.json`、`secrets`），并补 `..` 折叠、`env-dump` 别名与全变量、base64 解码规则；新增对应向量测试。
- **F-03 只拦反斜杠的 UNC 绕过**：`exec-runner` / `task-spec` 改用 `[\\/]{2}`，`//server/share`、`//?/` 也拒绝。
- **F-04 输出边界脱敏补齐**：`board_server` 的 title/workspace/progress/artifact/seed.goal 走 `_txt`，`GET /` 与 `take` 走 `redact_obj` 并去掉 `maint_ticket`，caps/live 同样；`solo-board` 增 `ACTIVE_AUTH_TOKENS` 与 `safeTask`，48 位 token 也打码。
- **F-05 状态文件并发**：`agent-approval` 的 record/revoke/check 走 `withFileLock`（锁忙 fail-closed）；`maint-ticket` 改用 `waitMs`；`agent-budget` tmp 名带 pid。
- **S-02**：`install-board` 不再打印 token 前 6 位，只报枚数。
- **其它**：`pickLatestTarball` 加 realpath/lstat（拒符号链接、拒越界）；`/api/board/ui/maint-key` 限 GET 且只回 basename；`board_server` 的 40–64 hex 收窄为 40–48（sha256 不再被打码），并补私钥 base64 特征。
- **主控验收**：33 个改后文件在干净 worktree 复跑 `npm test` 670 tests / 669 pass / 1 skip / 0 fail；`npm run gate` 全绿（含此前回归的 plugcheck）；`board-server-smoke.py` 67 PASS + 2 network SKIP；F-01 假 profile 实测「预览/报告 `<redacted>`、写盘保真」。
- 门禁：**669/670 单测通过（1 skip）**、smoke **14/14**、pack-check **159 文件 / 1,704,379 B（unpacked 3,485,777 B）**。
- 已知未做（P3，留 2.8.15）：N-01 agent goal 含 token 的 gate（`token-in-prompt`）、N-02 board 500 只回 internal、裸 PEM 段（`-----BEGIN … PRIVATE KEY-----`）未打码（`maint-key.json` 的 base64/key=value 形态已覆盖）。

## v2.8.13 — 2026-11-28（看门狗监督：注册后自检 + doctor 可见；外包补丁经主控审查收口）

- **看门狗注册后自检**：`scripts/deploy/arm-rescue.ps1` 新增 `-VerifySeconds 20`（0 跳过）。注册后判定「活着」：`State` 为 `Ready`/`Running` 且满足 `NextRunTime` 在未来、`LastTaskResult=0`、`LastTaskResult=267011`（尚未首次运行）、新鲜日志 之一；成功输出 `RESCUE-VERIFIED … nextRun=… log=…` 并 exit 0，失败输出 `RESCUE-UNVERIFIED reason=missing|dead|disabled …` 并 exit 3；日志路径只有新鲜时才打印，否则 `log=none`。
- **日志路径可降级**：`<UNC_SHARE>` 不存在/不可写时，报告落 `%TEMP%\arm-rescue-<stamp>.txt`；不再因 `Join-Path '<UNC_SHARE>'` 在 `ErrorActionPreference=Stop` 下直接退出（无 Z: 的机器实测可用）。
- **doctor 增加 `rescue-task`**：`lib/index.js` 新增可注入的 `buildRescueTaskCheck({exec,taskName})`；无 pwsh/查询超时 → `info`（doctor 查询上限 1.2s，不拖垮页面）；任务缺失 → `info`；`Disabled` → `error`；`lastResult` 非 0 且非 267011 → `warn`；267011 → `info`「已布置，尚未首次运行」。查询统一走已解析的 `PWSH_EXE`。
- **测试（主控补，外审补丁不含测试）**：新增 `test/worker/doctor-rescue.test.mjs`（7 条：缺任务/Running/Disabled/负结果/267011/超时降级/对象输入）；`deploy-defaults` 增 `arm-rescue` 静态契约（`VerifySeconds`、`RESCUE-VERIFIED`、`RESCUE-UNVERIFIED`、`exit 3`、不得自注销）；`test/required-cases.json` 登记 doctor-rescue 与 arm-rescue 标记。
- 门禁：**662/662 单测**、smoke **14/14**、check-deploy PASSED、pack-check **159 文件 / 1,697,424 B**（unpacked 3,464,236 B）。
## v2.8.12 — 2026-11-28（外审 A 2.8.10：看门狗生命周期 P1 + 3 P2 + 6 P3；B 的 flaky 一并修）

- **P1-A 看门狗不再启动即自杀**：`scripts/deploy/rescue-start-helper.ps1` 删掉第 5 行 `Unregister-ScheduledTask -TaskName 'DSHRescueStart'` —— Task Scheduler 会在 10–20 秒内终止「注销自己所属任务」的动作进程，第一次 60s 复查与 `restart-guard` 永远执行不到（2.8.10 的看门狗修复在生产路径上不可达）。新增 `scripts/rescue-lifecycle-smoke.mjs`（注册真实临时任务跑 helper 拷贝，20 秒断言任务仍 `Running`、日志含 `board=`），纳入 `npm run smoke`。
- **P2-A `fix-allowlist` 子缩进不再写死 +2**：4 空格 YAML 上 `cfgIndent+2` 找不到 config/worker 子键，`-Force` 会把 `boardUrl/machine/token/shellTimeoutMs/workerMode` 全删掉还打印 WROTE。改为从实际子行推导 `$cfgChildIndent` / `$wChildIndent`，重建用 `$wStep`；补静态断言测试。
- **P2-B `restart-guard.ps1` 纳入共享盘同步 + 缺失时 fail-closed**：`check-deploy-defaults.mjs` 的 `MIRRORED_SCRIPTS` 补上该文件；看门狗缺 guard 时不再只记日志继续，改为 `InProgress=true / Reason='GuardMissing'`（重启窗口内不杀进程）。
- **P2-C 恢复被删的 `verifyInstall` 行为测试**：`test/worker/install-manifest.test.mjs` 从 4 条恢复为 14 条（旧 9 条：无清单/一致/半覆盖/大小不符/缺失/坏 package.json/同大小哈希 + 新 5 条 `ensureManifest`）。
- **B 的门禁 flaky**：`test/worker/exec-runner.test.mjs` 的「exit 后 drain 优先于 timeout」用例 `timeoutMs` 由 10 改 200（仍 < `EXIT_DRAIN_MS` 250），高并发 gate 下不再偶发 `timedOut=true`（633/634）。
- **P3**：`restart-guard` 补 `LastRunTime=-3min` 用例、无 pwsh 时 skip；重启/换包脚本删除自注销（Task Scheduler 会截断日志/退出码，与 P1-A 同机制），看门狗改按运行态 + 5 分钟窗口判断；`restart-dsh-once.ps1` 复制 helper 后校验 sha256；`logs file=restart` 候选加入 `%TEMP%\restart-dsh.log` 并认可 `[HH:MM:SS] start` 首行；注册器失败（含超时）时尽力注销残留任务。
- **工程纪律守卫（I-1..I-6 落地）**：`docs/review/discipline.md` 把「事故 → 不变量 → 可执行检查」写成台账；新增 `npm run gate:stable`（gate 连跑 3 次，任一次失败即非 0）；`test/worker/mirror-closure.test.mjs` 用引用闭包检查镜像清单（漏文件即红）；`test/worker/yaml-writers.test.mjs` 建 YAML 写入者注册表（新写入者不登记即红，`set-agent-default.ps1` 记为 2.8.13 缺口）；`test/required-cases.json` + `test-inventory.test.mjs` 兜住关键用例被删；flaky 用例改同步 `emit('exit')`，不再依赖 200ms 余量。
- 门禁：**654/654 单测**、smoke **14/14**（含 `rescue-lifecycle-smoke` 29.5s PASS）、check-deploy PASSED、pack-check **158 文件 / 1,693,876 B**（unpacked 3,453,598 B）。

## v2.8.11 — 2026-11-27（Gemini V2 复核：P1-2 恢复结果留痕 + P2-1 重建失败可区分）

- **P1-2 恢复拉起写入显式结果**：`lib/worker/maint-verbs.js` 的 `buildRestartScript()` 失败恢复分支不再 `[void](Start-Dsh)`，改为捕获返回值并记 `recovery-start-succeeded` / `recovery-start-failed`；配合原有的 `restart-failed` / 自注销，日志可以直接判定副机是否真的被拉回。
- **P2-1 重建失败与既有清单保留分开**：`lib/install-manifest.js` 的 `ensureManifest()` 在 `writeManifestToDir` 失败时返回 `action:'rebuild-failed'`（仍 `ok:false`），与「清单存在但版本不符/坏 JSON → `kept`」区分；调用方不会再误以为只是「历史清单待修」。
- **门禁静默弹窗**：`test/worker/emergency-commands.test.mjs` 的 `spawnSync('pwsh', …)` 补 `windowsHide: true`，跑 gate 不再闪控制台窗口（外审期间实测定位）。
- **台账修正**：v2.8.10 条目里的 pack-check 数字按实跑改为 154 文件 / 1,685,035 B（unpacked 3,427,965 B）。
- 门禁：**634/634 单测**、smoke 13/13、check-deploy PASSED、pack-check **154 文件 / 1,685,611 B**（unpacked 3,429,634 B）。
## v2.8.10 — 2026-11-27（外审 A：2 P1 + 4 P2 + 6 P3 收口；B / 云端两路复核后仍采信 A）

- **P1-1 看门狗不再被「任务存在」永久卡死**：新增 `scripts/deploy/restart-guard.ps1`，`Test-RestartInProgress` 只看**运行态**（`State -eq 'Running'` / `LastRunTime` 5 分钟内 / `NextRunTime` 5 分钟内），覆盖 `DSHBounceNow` / `DSHBounce` / `DSHUpgradeSwap` / `DSHBounceInline`；`rescue-start-helper.ps1` 改为 dot-source 该模块并按 `$restartGuard.InProgress` 判定。旧实现只看任务是否存在，任务跑完不注销就永久当作在重启 ⇒ 看门狗从此不再拉起 DSH。
- **P1-2 换包/启动失败后不再把 DSH 留在死状态**：`lib/worker/maint-verbs.js` 的 `buildRestartScript()` 抽出 `Start-Dsh`（3 次重试），失败路径先记 `restart-failed`，只要不是 `kill-failed*` 就**再做一次恢复拉起**；`verify-missing` 分支把坏目录挪 `.bad-<ts>` 并回滚 `.pre-*`。
- **P2-1 `ensureManifest` 不再洗白半覆盖安装**：清单存在但版本不符/JSON 坏 → `{ok:false, action:'kept'}`，只在**清单缺失**时才重建；`verifyInstall` 仍会报 `ok:false`。
- **P2-4 加载期不再往安装目录写文件**：`lib/index.js` 的 `ensureManifest` 从模块顶层移到 `apply()` 内，且只在 `chk.ok === true` 时执行；`.gitignore` 增加 `/install-manifest.json`，gate 不再在仓库根留下未跟踪文件。
- **P2-2 4 空格 YAML 夹具改为合法 YAML 并用 PyYAML 真解析**：`test/helper/yaml.mjs` 新增 `parseYamlWithPython()`（显式 UTF-8 解码 stdin，避免简中机器 cp936 把中文注释解成代理字符）；`enable-exec-allowlist` / `enable-agent-dispatch` / `patch-config` / `maint-verbs` 四组 4-space 夹具全部改为 `team 4 / 键 6 / config 子 10 / worker 子 14` 并接入真解析。
- **P2-3 计划任务注册契约有断言**：新增「注册命令必须是绝对 `$pwsh`、5s/8s 触发、`IgnoreNew`、不自行 `Start-ScheduledTask`」「注册器 exit 0 但不写 marker ⇒ blocked」「换包脚本必须含 `recovery start` 与自注销」等用例。
- **P3**：注册器独立超时 ≥15s；marker 读完即删；重启脚本末尾自注销 `Unregister-ScheduledTask`；`findTeamSubBlocks` 只统计同级直接子块（`config:` 在 team 下、`worker:` 在 config 下或同级夹具都认）；`fix-allowlist` 新增 `Get-CleanYamlScalarValue` 剥行尾注释；`repair-team-block` 的 `-OpenAgentAuto` 隐含 `-OpenAgent`。
- 门禁：**634/634 单测**、smoke 13/13、check-deploy PASSED、pack-check **154 文件 / 1,685,035 B**（unpacked 3,427,965 B）。
## v2.8.9 — 2026-11-27（三份复审：2 个确定性 P1 + 注册器/清单/缩进修复）

- **R-01 [P1] 计划任务动作不再用相对 `pwsh.exe`**：`lib/worker/maint-verbs.js` 新增 `registerScheduledTask()`，注册命令里用 `$pwsh = (Get-Process -Id $PID).Path` 取绝对路径，再 `New-ScheduledTaskAction -Execute $pwsh`；实测相对名在 Task Scheduler 里 `LastTaskResult=2147942402`（0x80070002），任务永不执行却回执 `queued`。写 marker 校验（`REGISTERED`/`FAILED` + exit code），注册失败即 blocked，不再假成功。
- **R-02 [P1] 升级换包不再双跑**：`DSHUpgradeSwap` 一次性触发器改为 **+8 秒**（脚本自身 delay 0），注册后**不**调 `Start-ScheduledTask`；原来「立即 Start + +3 秒触发器」会跑两遍：第二遍 `stageDir` 已移走，先把新目录挪成 `.pre-*`、回滚、`exit 1` ⇒ DSH 被杀且不再拉起。
- **R-03 [P1] 无可信 restarter 时不再 inline 子进程**：`queueRestartOnly()` 在 `findRestarter()` 为空/摘要不符/注册失败时，改为注册 `DSHBounceInline` 计划任务（+5s，marker 校验），失败则返回「未执行重启；请在副机本地重启 DSH」；`restarterDigestOk()` 同时校验 `restart-dsh-once.ps1` 与 `restart-dsh-helper.ps1` 两个文件的 sha256。
- **外审 F-01 [P1] killTree 竞争**：`lib/worker/exec-runner.js` 先绑 `killer.on('error')` 再判断是否可等待，避免真实子进程异步 spawn 失败被当成单测桩 → `Unhandled 'error' event` 崩宿主；`beginKill()` 互斥（abort/timeout 只杀一次），超时分支先 `killer.kill()` 再结算。
- **外审 F-03 [P1] 升级后必生成清单**：`lib/worker/maint-verbs.js` 换包成功后 `writeManifestToDir()`；`lib/index.js` 启动时 `ensureManifest()` 自愈（缺失/版本不符重建）。否则远程升级后的包没有 `install-manifest.json`，`restarterDigestOk` 100% 失败，永远回退 inline。
- **R-04 [P2] 4 空格 YAML 不再被写坏**：`enable-exec-allowlist.ps1` / `enable-agent-dispatch.ps1` 的子项缩进从文件推导（不再 `cfgIndent + 2`）；`patch-config.ps1` 列表项子键固定 `itemIndent + 2`、无 `config:` 时追加到 team 块末尾、`- id` 仅不安全字符才加引号。
- **R-05 [P2] `config-set` 容忍注释并拒绝重复块**：`findTeamSubBlocks()` 正则允许 `config:`/`worker:` 后跟 `# 注释`；发现重复 `config:`/`worker:` 子块时拒绝写入并报错（原来 last-wins，`pollMs` 等键静默丢失还回 `ok:true`）。
- **R-14 [P3] 修复工具默认不开 agent**：`repair-team-block.ps1` 新增 `-OpenAgent`（默认只补 `workerMode: 'on'`，agent 三键要显式开关）；`fix-allowlist.ps1` 不再强写 `agentEnabled: true`，保留原值。
- **R-12 [P3] 看门狗识别换包任务**：`rescue-start-helper.ps1` 的 `Test-RestartInProgress` 增加 `DSHUpgradeSwap`，避免救援重启与换包互相打断。
- 测试：`maint-verbs` 68/68（F-02/F-03 语义改写 + 新增注册失败/清单生成/helper 篡改/注释与重复块用例）、`exec-runner` 38/38（新增 error 绑定用例）、`deploy-defaults` 15/15、`patch-config` 7/7、`enable-exec-allowlist` + `enable-agent-dispatch` 14/14。
- 三份复审对照：A（26,188 B）与云端复核（36,960 B）的 P1 全部修复并附复现；B（21,961 B）对 F-01/F-02 的 PASS 被实测推翻（相对 pwsh 任务实测 `0x80070002`、4 空格夹具写坏 js-yaml）。
## v2.8.8 — 2026-11-27（agent 派工「秒失败」修复）

- **副机无默认模型时提前拦下**：`lib/worker/agent-runner.js` 在准入阶段解析 `spec.model` + `config.agentProvider/agentModel`，两者都空时回 `blocked/agent-model-unset`，note 直接写出修复办法（在 profile 的 `cordis.patch.yml` 的 `team.config.worker` 下配 `agentProvider`/`agentModel`，或在面板选模型）。旧实现把空值交给 DSH，DSH 抛 `agent "…" has no provider/model`，任务 15–32ms 内 failed，面板上就像「直接消失」。
- **面板盯结果**：`lib/client.js` 建单成功后轮询 12 秒，任务一旦 `failed/blocked`，把副机 note 里的 `error=…` 显示到面板提示条（截 220 字）；agent 模式未选模型时弹窗也有提示「按副机 worker.agentProvider / agentModel 执行」。
- **测试**：`agent-runner.test.mjs` 增该分支用例；`transport.test.mjs` 的「响应过大」用例改为真发 9MB（原来只声明长度、只写 `{}`，undici 会以 content-length 不符中断成 `fetch failed`，本轮 gate 偶发红）。
- **真机（worker-1）**：补 `worker.agentProvider: deepseek-account`、`worker.agentModel: deepseek-flash` 后，空 model 派工成功（`stage=agent text=5ch answer="1+1=2" dur=722ms`）。工具 `set-agent-default.ps1`（幂等、写前备份、写后 js-yaml 校验、`-Restart` 走计划任务）已放共享盘 `<UNC_SHARE>\`。
- 门禁：单测 **629/629**、smoke 13/13、invariants 8/8、pack-check 150 文件。
## v2.8.7 — 2026-11-26（外审 A/B 修复：3 个 P1 + 8 个 P2 + 1 个 P3）

- **F-01 [P1] exec 超时/取消杀进程树的竞态**：`lib/worker/exec-runner.js` 的 `killTree()` 原来先异步 `spawn(taskkill /F /T)`、紧接着就 `child.kill('SIGKILL')`；父进程先死时 taskkill 已枚举不到树，孙进程存活（外审 A 的真实复现：8 秒后写出 marker）。现在等 taskkill 退出（或 error / 3 秒超时）之后才杀父进程；`taskkill` 路径改用 `%SystemRoot%\System32`，不再硬编码 `C:\Windows`。新增「taskkill 退出前不得杀父」与「真实 Windows 超时杀掉整棵进程树」两条测试。
- **F-02 [P1] upgrade 的 EPERM/EBUSY 分支不再用 inline 助手**：`lib/worker/maint-verbs.js` 的 `queueInstallThenRestart()` 改为把「停 DSH → 换包 → 拉起」脚本写到 `%TEMP%`，用 pwsh 注册一次性计划任务 `DSHUpgradeSwap`（`-WindowStyle Hidden`，3 秒后触发）再走计划任务；注册失败返回「需人工上机完成换包」，**不再回退 inline**（inline 助手随 DSH 一起死，是 2026-11-26 worker-1 两次失联的直接原因）。
- **F-03 [P1] 重启器只从安装树取并校验清单**：`findRestarter()` 只认 `<pkgDir>/scripts/deploy/restart-dsh-once.ps1`（不再从共享包目录 `maintenancePkgDir` 取可执行脚本）；新增 `restarterDigestOk()` 用 `install-manifest.json` 里该文件的 `sha256` 校验收敛，缺失/不匹配即拒绝并回退 inline。
- **F-04 [P2] YAML 缩进不再硬编码 +2**：`maint-verbs.js` 新增 `childKeyIndent()`；`patch-config.ps1` / `enable-exec-allowlist.ps1` 的子项步长从文件里推导（默认 2）。顺带修正 `maint-verbs.js` 把 `worker:` 写成 `config:` 同级的问题——现在 `worker` 是 config 的子块（与 `cordis.patch.yml` 模板一致）。4 空格 YAML 不再被写坏。
- **F-05 [P2] board state 并发写**：`tools/board_server.py` 的快照 tmp 名改为 `state.json.tmp-<pid>-<随机>`，`os.replace` 失败退避重试 5 次（50/100/150/200/250ms），避免 handler 立即写与 30 秒 flusher 撞 `WinError 32`。
- **F-06 [P2] `config: # 注释` / 带引号的 team id**：`patch-config.ps1` 的 team/config 正则容忍引号与行尾注释，不再插入第二个 `config:`；非标量值（`agentPreset`/`agentCwdRoot`/`goalPrefix` 等）写盘时单引号加倍转义（外审 B 的 P2）。
- **F-07 [P2] exec 白名单工具的 YAML 校验纳入写盘门禁**：`enable-exec-allowlist.ps1` 的 `$yaml -in @('ok','skip','skipped')` 不通过就不写盘（原来 `yaml=skip` 也会 `WROTE`）。
- **F-08 [P2] 派工弹窗 Esc 可用**：`lib/client.js` 在弹窗打开时把焦点移到 `[role="dialog"]` 并挂 window `keydown`，Esc 可关闭（sending / 派发锁定时除外）。
- **F-10 [P2] `DSHBounceNow` 不再重启两次**：`restart-dsh-once.ps1` 删掉注册后的立即 `Start-ScheduledTask`，只保留 2 分钟一次性触发器（原来立即启动一次、2 分钟后又触发一次）。
- **F-11 [P2] 修复工具默认不放宽 agent 审批**：`repair-team-block.ps1` / `fix-allowlist.ps1` 默认保留原有 `agentApproval`（缺省 `manual`），只有显式 `-OpenAgentAuto` 才写 `auto`。
- **P3-3**：`lib/install-manifest.js` 的 `verifyInstall()` 在大小比对之外增加 sha256 校验（清单里有 `sha256` 时才比），同字节数换内容不再判 ok。
- 测试：单测 628/628（新增 F-01 ×2、F-02/F-03 语义改写 ×3、F-04 ×2、F-05 ×1、F-06 ×1、F-07 ×1、F-08 smoke、F-10/F-11 ×2、P3-3 ×1）；deploy-defaults 15/15、patch-config 7/7、install-manifest 9/9、board-server-static 5/5、enable-exec 8/8、exec-runner 37/37、maint-verbs 62/62；`npm run smoke` 13/13。
- 外审结论对照：A 报告的 3 个 P1 全部修复并附复现（修前 marker `true` / 修后 `false`）；B 报告对 Q4/Q5 的 PASS 结论被实测推翻（孙进程在杀父后仍存活）；Downloads 版报告行号多处与仓库不符，仅作参考。
## v2.8.6 — 2026-11-26（全量测试入口 + 断言校准）

- 新增 `npm run smoke`（`scripts/smoke-all.mjs`）：gate 之外的 13 个集成 smoke 一次性跑完（acceptance / board-server / check-text / config-persist / model-pick / reload / shell-guard / solo-board / solo-bootstrap / state-file / ui-guard / update-check / worker-merge）。
- 校准 4 处与当前契约漂移的断言：写路由 GET 由 405 改为 403（`why=method`）、路由总数 24→35（含 v2.8.x 新增）、`shell-guard` G4 改用非保留变量名并新增「敏感名 envPassthrough 仍被拦截」、`board-server-smoke` 的局域网段在非回环地址不可达时 SKIP 而非超时失败。
- `dispatch-recovery-smoke` 标记为 legacy：在 v2.7.24 / 8b70516 / HEAD 上均 47/91，属长期漂移（非回归），暂不纳入 smoke 集，待重写。
- 验证：gate 618/618、smoke 13/13。
## v2.8.5 — 2026-11-26（重启助手也隐藏窗口）

- `scripts/deploy/restart-dsh-once.ps1` 注册的 `DSHBounceNow` 计划任务动作补 `-WindowStyle Hidden`：此前每次远程重启都会在副机桌面闪一个 `pwsh.exe` 窗口（与 v2.8.4 的 exec 闪窗同源，只是来源不同）。
- 测试：`deploy-defaults` 13/13（新增「restart-dsh-once 的计划任务动作必须带 `-WindowStyle Hidden`」）。
## v2.8.4 — 2026-11-26（执行任务不再闪黑窗；看门狗在重启窗口内不动手）

- **exec 通道不再弹控制台**：`lib/worker/exec-runner.js` 的 pwsh argv 加 `-WindowStyle Hidden`。此前每次 exec 派工都会在副机桌面闪一个 pwsh 窗口——2026-11-26 worker-1 上主控连续派探测/清理任务时，用户看到的就是「黑窗一直在跳」。
- **救援看门狗加「重启窗口」护栏**：`scripts/deploy/rescue-start-helper.ps1` 在判定「确认死亡」后、杀进程前，先查 `DSHBounceNow` 计划任务是否存在、`DSHBounce` 最近 5 分钟是否跑过；命中即视为正在重启，记 `restart in progress - skip kill` 并跳过本轮。复核间隔从 30s 改为 60s，避免与计划任务重启抢方向盘。
- `scripts/deploy/arm-rescue.ps1` 注册的看门狗动作加 `-WindowStyle Hidden`，看门狗自身也不再闪窗。
- 测试：`deploy-defaults` 12/12（新增「重启窗口判定必须早于 `Stop-Process`」「arm-rescue 必须带 `-WindowStyle Hidden`」）；`exec-runner` 35/35（argv 断言改为 8 段、含 `-WindowStyle Hidden`）。
## v2.8.3 — 2026-11-26（救援看门狗改看心跳：壳活着不再误判机器活着）

- **救援看门狗改用「板子心跳」判定存活，不再只看进程名**：旧版 `rescue-start-helper.ps1` 只要看到任意 `DeepSeek Harness` 进程就认为活着；而桌面壳进程在 host 被杀后仍存活（进程名相同），导致「壳在、DSH 死」的僵尸态被漏判——2026-11-26 20:04 worker-1 失联后看门狗一路 `keep watching` 到窗口结束，没有拉起 host。新版读 `~/.dsh/dsh-team/config.json` 的 token/boardUrl/machine，查 `/api/board` 的 `last_seen`：>180s 视为可疑，隔 30s 复核仍失效才杀进程重启；心跳不可达时退回进程数判断（≥2 才认为活着）。
- **救援脚本纳入包与镜像自检**：`scripts/deploy/rescue-start-helper.ps1`、`scripts/deploy/arm-rescue.ps1` 进仓库、进 tarball，并加入 `MIRRORED_SCRIPTS`（share 与仓库必须同哈希）。
- 新增回归测试：看门狗必须先读心跳（`last_seen`）再决定是否 `Stop-Process`、必须含 `heartbeat stale`/`confirmed dead`；`arm-rescue.ps1` 不得自己 `Start-ScheduledTask`（由计划任务按时间触发，便于主控核对）。

### 说明

- 主机侧「重启回执误报需手动重启」来自主机仍跑 2.7.24（该判断自 2.8.0 起已改为 op 状态机、8 分钟内轮询自证），主机升级后消失。
## v2.8.2 — 2026-11-26（远程重启走计划任务：不再把自己关死）

- **远程重启/升级重启改走计划任务**：`restart` 写动词与 upgrade 的「装完自动重启」原来各自生成 inline pwsh 助手（`Stop-Process` 后 `Start-Process`）；真机实测（worker-1，2026-11-26）该助手停掉 DSH 后没能拉起，DSH 一停就再没有任何回执通道，只能人到现场。现在两条路径统一走 `queueRestartOnly()`：包目录（`maintenancePkgDir`）或安装目录的 `scripts/deploy/` 里有 `restart-dsh-once.ps1` 时，优先用它注册计划任务 **DSHBounceNow**（独立进程树，不随 DSH 被杀而消失，2.6.x 一直在用的可靠路径）；找不到才回退 inline 助手。回执按 `mode=scheduler|inline` 区分文案，scheduler 显示「约 2 分钟后由计划任务自动重启」。
- `restart` 动词接受 `payload.delayMs` 的语义保留（仅 inline 回退时生效）；scheduler 路径固定约 2 分钟。
- 测试：新增「有 `restart-dsh-once.ps1` → 优先计划任务、不生成 `-Command` 助手」1 条；`maint-verbs` 60/60。
## v2.8.1 — 2026-11-26（审核跟进：板子部署 + 外部审计 3.1–3.5）

- 板子脚本**终于部署**：`<UNC_SHARE>` 从 11/19 旧版（sha `99f1809a…`）换成仓库版 —— 2.7.25 的「`/api/board` 按 `?machine=` 剥离他人 `maint_ticket`」此前只在仓库里，线上一直未生效。部署后实测：无条件 `/api/board` 的 `maint_ticket` 从 **69 条 → 0 条**；`?machine=worker-1` 仍返回自己的 69 条。
- `tools/board_server.py`（外部审计 3.1/3.2/3.3）：单实例锁读 pid 改 `read_lock_pid`（`with open` 上下文）；机器别名改成 `DEFAULT_MACHINE_ALIASES` + `GP_BOARD_ALIASES_JSON` 覆盖；`save_state(immediate=False)` 标脏 + 30 秒后台 flusher，快照在 `STATE_LOCK` 内 `json.loads(json.dumps(STATE))` 深拷贝、`fsync` 后 `os.replace`；`do_metrics`/`do_caps` 不再每次心跳全量同步写 658 KB state.json；退出前 `flush_state_if_dirty()`。
- `lib/bounded-map.js`（3.4）：FIFO → LRU（命中先删再写；`Number.isFinite` 归一）。
- `lib/manifest-check.js`（3.5）：`!chk.ok` → `chk.ok === false`；校验器返回 `null`/非对象降级 `warn`，不再误判为混合树。
- 新增 `test/worker/board-server-static.test.mjs`（4 条静态守卫：无裸 `open(lock_path)`、别名可覆盖、心跳延迟写、票据剥离仍在）；`bounded-map` +1（LRU 命中刷新）、`doctor-manifest` +1（三态）。

## v2.8.0 — 2026-11-24（fix-plan FIX-01..17 全量落地 · 破坏性安全收紧）

> 依据三份审计：`docs/audit-2.7.23/recheck.md`（409 行）、`docs/audit-2.7.23/fix-plan.md`（1066 行）与两篇外部复检（Gemini 3 Flash / Gemini 3.1 Pro）。
> 本版把「未决 P0/P1」全部收口。其中多处是**故意的破坏性变更**（见「行为变化」），升级前必读。

### 信任链（FIX-01 / 02 / 03 / 04）
- 票据（FIX-01）：taskId + verb 绑定（2.7.25 已开始）；本版再加 `rawTicket ≤ 2048`、nonce `16..128` 且只允许 `[A-Za-z0-9_-]`、有效期窗口 `≤ 1 小时`。`/api/board` 按 `?machine=` 剥掉别人的 `maint_ticket`，solo 板同口径；`/api/create` 的 `maint_ticket` 截断到 2048。
- 重启自证（FIX-02）：`parseNodeNote` 同时认 `inst:` / `inst=`（worker 写的是冒号）；新增 `lib/node-ops.js` 纯状态机 —— `opId`、phase（dispatched/waiting/probing/verified/pending-restart/failed）、TTL 10 分钟、最长 8 分钟；`node-restart` 返回 `opId`，面板按 `GET /api/board/ui/node-op?opId=` 每 4 秒轮询；`node-upgrade` 同样返回 `opId`（装完未重启时落 `pending-restart`，不再只做一次性 25 秒快照）。`node-version` 改为真探测。`pendingRestart` 改 `!!installed && (running === '' || installed !== running)`。
- 包目录（FIX-03）：`maintenancePkgDir` 真正接线（顶层配置或 `worker` 子块），失败回执带 `hint`；删掉硬编码私盘默认（调试可用 `DSH_MAINT_SHARE_DEFAULT`）。
- 密钥 CLI（FIX-04）：`keygen` 不再静默覆盖（`--force` 会先备份 `.bak-<ts>`）；宿主格式与 CLI 格式的钥都能读；新增 `public --key <file>`（输出 publicKeyB64 + fingerprint）；`sign --out` 写 0600；新增 `scripts/maint-ticket.cmd`；文档统一为 `node scripts/maint-ticket.mjs`；playbook 增加 3.5「密钥轮换」。
- 配置写入（FIX-06）：写盘后**回读复核**，不一致自动从备份回滚并 `blocked`；备份名带随机后缀（同毫秒两次写不互相覆盖）；值含控制字符/换行直接 `maint-config-invalid`；成功与「无变化」都回 `changesList`。
- 危险键（FIX-09）：远程 `config-set` 白名单**只剩 5 键** —— `shellTimeoutMs` / `maxOutputBytes` / `maintenanceEnabled` / `agentBudgetMaxPerDay` / `agentTimeoutMs`。`workerMode` / `allowAllRoots` / `allowedRoots` / `agent*` / `autoDispatch` / `dispatchApproval` / `maintenanceOutDir` / `maintenancePkgDir` 一律 `maint-config-key-denied`。

### 健壮性（FIX-07 / 08 / 10 / 13）
- 板子 HTTP（FIX-07）：`postBoardCreate` / `readBoardSnapshot` 统一走 `call()`（`redirect:'error'`、超时、响应大小上限）；`waitBoardTask` 改成总 deadline，单次请求不超过剩余时间。
- 日志硬化（FIX-08）：读 `restart` 日志前 `lstat` 拒符号链接/硬链接、`realpath` 必须落在 `stateDir` 或系统临时目录内、>256 KiB 只读尾部并校验首行格式；payload 落盘也做同样的 realpath/链接检查。
- 升级可恢复（FIX-10）：换包顺序改为「旧包 → `.pre-<ts>` → 新包 → 失败挪回」，`.pre-` 不删；DSH 启动失败重试 3 次（0/3/10 秒）。
- 长时运行（FIX-13）：exec 超时用 `taskkill /F /T` 杀进程树；exec 通道**不再回退 powershell.exe**（maint 通道保留 5.1 兜底并文档说明）；maint 通道最多试 2 个 pwsh 候选；`restart-*.log` 保留最近 30 个、单个 4 MiB 轮转；`board_server.py` 的 `lan_ips()` 不再向 8.8.8.8 发包；长跑集合（派发退避、已记录任务、已接管会话）全部封顶（2000）。
- 路由（FIX-14）：`UI_WRITE_PATHS` 改成注册路由时带 `write` 元数据，测试从注册表反推，防止「新增写路由忘了加白名单」再次发生。

### UI（FIX-05 / 11 / 12 / 15）
- 布局：1100px 以下改为页面级单一滚动（机器卡折叠不再把任务列表挤成 0 高）；640px 断点弹窗贴顶、卡片 `max-height: calc(100vh - 32px)`；`.dsb-card *` 允许收缩、长名/长错误 `overflow-wrap:anywhere`。
- 可操作性：按钮最小高度 28px、`:focus-visible` 焦点环、小按钮 `.dsb-btn-sm`；派工弹窗支持 Esc/点遮罩关闭、底部按钮 sticky、打开时复位机器选择；「没有在线副机」时确认键真正禁用。
- 安全：重启/升级命令二次确认并显示机器名与影响；确认用 `useRef` 同步锁防连点；派发前按最新机器列表复核目标仍在线。
- 文案：`drain/resume` → 「暂停接单/恢复接单」、`A+` → 「字号+」、`派发中…（约 20 秒）` → 「已派发，等待验证…（最长 8 分钟）」；`failureHint` 覆盖票据各类失败、配置写入失败、包缺失、启动失败等各自的下一步。
- 死路由（FIX-15）：`/eta`、`/update-check` 保留为诊断接口并在 README 标注；`pickOff` 不再是「只有 state 没有写入点」的死状态。

### 其他
- `scripts/check-text.mjs`：发布校验可设 `CHECK_TEXT_REQUIRE_GIT=1`，缺 `.git` 时 exit 2（不再静默跳过）。
- `scripts/deploy/upgrade-worker.ps1`：生成脚本时对 `$exe` 做单引号加倍（审计说的「生成字面量 $exe」实测为误报，here-string 在生成期展开）。
- 副机升级**重启机制恢复 2.6.x 的「计划任务」方案**：`upgrade-worker.ps1` Step 5 改为调用同目录 `restart-dsh-once.ps1`（注册 `DSHBounceNow`，约 2 分钟后停 DSH 再拉起），装完默认自动重启（`-NoRestart` 跳过，`-Restart` 兼容保留）。此前几版用「自身子进程 helper + 默认不重启」，DSH 一杀就把 helper 一起带走，才出现「装完起不来、要人手动开」。`-DryRun` 永不重启（2026-11-24 自伤事故）。
- 副机升级脚本默认包：`upgrade-worker.ps1` / `install-agent-worker.ps1` 不再硬编码 2.7.x，改为扫描同目录取版本号最大的 `wfcj-dsh-job-board-*.tgz|.zip`（新增 `prep-upgrade-280.cmd` 一键装 2.8.0）。
- 返工提案合入（A 档）：
  · `lib/emergency-commands.js`：面板「应急命令」三条（启动 DSH / 看重启日志 / 回滚上一版），纯函数零 IO。所有 `$env:` 路径用 `Join-Path` 拼接（把 `$env:` 放进单引号在 PowerShell 里不展开，实测会指向 `'$env:TEMP\…'` 这种字面路径）；回滚严格「先 `Stop-Process` 再 `Copy-Item`」（否则 .pre 树被占用会 EBUSY）；profile 名做单引号加倍。
  · `lib/bounded-map.js` + 接入 `lib/index.js`：`remoteOwners`、`pendingAttachRetryAt` 两张按 taskId 长驻的 Map 改为有界（cap 2000，FIFO 淘汰最老键），覆盖已有键不误淘汰。
  · `lib/manifest-check.js` + doctor 接入：安装完整性检查进 `GET /api/board/ui/doctor` —— `ok:false` → error（提示重装/回滚）、无清单旧版 → warn、干净 → info（带核验文件数）；抽成独立模块避免 `lib/index.js:44` 的 `verifyInstall` 重复 import。
  · 新增测试：`test/worker/emergency-commands.test.mjs`（4，含真实 pwsh 执行）、`bounded-map.test.mjs`（3）、`doctor-manifest.test.mjs`（3）；`board-ticket-claim.test.mjs` 补「显示名冲突 409 不覆盖」1 条（合计 14 条 A 档断言）。
- **新增 `scripts/deploy/fix-allowlist.cmd` / `fix-allowlist.ps1`（现场自证修复）**：当 `agentAllowlist` 被写成空列表（或残留 `- id:` 行让 YAML 变形）时，按「保留其他 config 键 + 重建 worker 子树」的方式修回 `- id: any` / `matchAll: true`；脚本本身写报告到 `<UNC_SHARE><ts>.txt`，并在 `-Restart` 时走既有 `restart-dsh-once.ps1`（计划任务，不做自身子进程）。`package.json` 的 `files` 补 `scripts/deploy/`（此前副机脚本只存在于共享盘、不进 npm 包）。
- **`patch-config.ps1` 有损重建修复（2026-11-25 现场回归）**：重建 `worker:` 块时原来只回写「标量键」，`agentAllowlist` 这类列表的子行（`- id: any` / `matchAll: true`）会被整段丢掉 —— 表现是「重装一次后 `agentAllowlist` 从 1 变成 0，agent 派工全部被拒」。现在按条目整行保留（列表/子 map 原样回写），只追加缺失的标量键；若 `agentAllowlist` 键存在但**一条规则都没有**，自动补回默认规则，方便现场用 `enable-agent-dispatch.cmd` 直接修复被旧版清空的机器。新增 `test/worker/patch-config.test.mjs`（5 测，真实 pwsh 执行）；`check-deploy-defaults` 的镜像脚本表补 `patch-config.ps1`（三份副本必须同哈希）。
- **`enable-agent-dispatch.ps1` 不再自己拼 `worker:` 块（2026-11-25 现场回归）**：旧逻辑在 worker 子块末尾插入时用了 PowerShell 的范围拼接；文件末行没有换行时上界等于 `Lines.Count`，范围被降序求值（`[N..N-1]`），末行被复制一遍。现场表现是 `pollMs` 重复 → 无效 YAML → DSH 读不到 `agentAllowlist`（`agentAllowlist=0`，agent 派工全拒）。现在只保留 `workerMode` 归一，worker 子块统一委托 `patch-config.ps1`（新增 `-MatchAll`：写 `- id: any` + `matchAll: true`；保留嵌套列表、可补空列表），并在写盘前做同层重复键检测、写后复核，失败回滚。新增 `test/worker/enable-agent-dispatch.test.mjs`（4 测：末行无换行复现 / 保留既有条目 / 缺 worker 子块 / 无 team 块）与 `patch-config.test.mjs` 的 `-MatchAll` 用例（6 测）。
- **exec-runner：spawn 带 `-ExecutionPolicy Bypass`**（worker-1 实测）：`<UNC_SHARE>` 映射盘的脚本 realpath 是 UNC，默认执行策略以 `not digitally signed` 拒绝；安全闸仍在 allowlist（绝对路径 + `.ps1` + realpath），与 maint 重启脚本同口径。测试 `test/worker/exec-runner.test.mjs` 断言 argv 片段。
- **新增 `scripts/deploy/enable-exec-allowlist.cmd` / `.ps1`（本机开 exec 白名单）**：`allowlist`（exec 脚本白名单）在 v2.8.0 已被移出远程 `config-set` 白名单（远程可写=任意代码执行），只能在本机开。脚本对每个含 `dsh-job-board` 的 profile 只改 team 块 `config:` 下的 `allowlist:` 子项：保留已有条目、按大小写去重追加（默认 `<UNC_SHARE>\`，可多值），其余行逐字节不动；同时确保 `worker.execCwdRoot` 存在（缺省 `%USERPROFILE%\Documents`，这是 exec 通道 fail-closed 的另一个必填项，未配会 `cwd-root-unset`；已有值不覆盖）；写前 `.bak-exec-<ts>`、写后校验 team 唯一 + allowlist 至少一条 + execCwdRoot 存在 + js-yaml（有 CLI 时），报告写 `%TEMP%` 并复制到 `<UNC_SHARE>\`；`-Restart` 只调 `restart-dsh-once.ps1`。新增 `test/worker/enable-exec-allowlist.test.mjs`（7 测：空 allowlist 补齐 / 保留去重 / 无 team 不动 / DryRun 不写 / 相对路径拒绝 / 补 execCwdRoot / 已有 execCwdRoot 不覆盖）。
- 新增测试：`host-pkgdir` / `node-ops` / `board-ticket-claim` / `node-note-parse` / `ui-write-paths`（自动派生）/ `maint-ticket` 上限 / `maint-verbs` 危险键与备份唯一性 / `maintenance` 日志硬链接。
- 分发脚本自检（防复发）：新增 `scripts/deploy/check-deploy-defaults.mjs` 并挂进 `npm run gate` —— 禁 `scripts/deploy/*.ps1` 硬编码 `wfcj-...-x.y.z.tgz` 默认值；`.cmd` 必须 CRLF+ASCII 且引用的脚本存在；share 与仓库的升级脚本哈希必须一致；`prep-upgrade-*.cmd` 指向的包必须存在（指向旧版本只告警）。配套 `test/worker/deploy-defaults.test.mjs`（11 测）。
- 升级脚本自伤事故热修（2026-11-24）：`-DryRun` 以前仍会执行安装脚本的 `-StopDsh`（在 DryRun 判断之前），把正在运行的 DSH 杀掉；Step 5 又只看 `-NoRestart`，`-Yes` 会自动回答「重启」。现在 `-DryRun` 永不落盘 / 不停进程 / 不重启；装完**默认自动重启**（计划任务，见上一段），`-NoRestart` 跳过、`-Restart` 仅作兼容保留；目标 profile 与运行中 profile 不一致时拒绝杀进程（`-ForceRestart` 才放行）；`-DryRun` 不再拿磁盘版本判定失败。
- `install-agent-worker.ps1`：`-SkipPackage` 时不再解析安装包（以前会因 `Die` 未定义报 `Die is not recognized`）；team 块缺失 / 配置补写失败默认只告警并继续（`-StrictConfig` 才失败）。
- `upgrade-worker.ps1`：`- id: team` 检测容忍引号与行尾注释；找不到时列出文件里已有的 id，并跳过 machine 检查继续装包。
- 新增 `scripts/deploy/repair-team-block.ps1` / `.cmd`：修复 profile 的 `cordis.patch.yml` 丢失 `- id: team`（现场表现：板子上「在线、指标照报、任务永远 queued」）——从 `~/.dsh/dsh-team/config.json` 取 token/boardUrl/machine，补一段副机 team 块（`workerMode: 'on'`、agent 放行），`-FixDep` 把钉住的旧 tgz 依赖改到已装版本（本地没有对应包时自动从共享盘 `<UNC_SHARE>` / `<UNC_SHARE>\…` 复制，缺盘不抛 DriveNotFound），重启只走 `restart-dsh-once.ps1`（计划任务），写前留 `.bak-team-<ts>`；另附 `fix-dep.cmd`（只改依赖、不重启）；配套 1 测（禁自伤 `Stop-Process`、两个 `.cmd` 必须 CRLF+ASCII）。

### 行为变化（升级前必读）
1. 远程 `config-set` 只剩 5 个可写键；白名单类配置必须在副机本地改。
2. 票据只发给「本机自己的」任务；`board_list` / 面板「复制 JSON」不再看到票据。
3. solo 板新增 `/api/alias`、`/api/forget-machine`，`/api/create` 接受 `maint_ticket`。
4. 重启/升级的 `verified` 最长等 8 分钟；任务 `blocked` 立即判失败，不必等满。
5. 升级助手保留 `.pre-<ts>` 旧包目录（不再删除）：磁盘占用会增加，确认稳定后可手工清理。

### 已知不修（v2.8.0）
- 任务列表未做前端分页（FIX-05 5.6）：默认 100 条内无感，>500 条首屏会略慢。
- 未新建 `ui-layout-smoke.mjs`（FIX-05 5.7）：四档布局已手工核验，发布前仍建议人工看一次。
- F-1 为误报（见上），只做了单引号加固。

### 验证
- `npm run gate`：单测 609/609（含 exec 白名单 7 测）、`client-render-smoke` 74/74、`invariants` 8/8、`check-text` PASS、`check-deploy-defaults` PASS、`pack-check` 147 文件 / 1,655,887 B。

## v2.7.25 — 2026-11-24（审计 BLOCKED 收敛：票据/写通道/重启自证/小屏 UI）

> 依据 `docs/audit-2.7.23/recheck.md`（独立复检 BLOCKED，B-1..B-6）与 `docs/audit-2.7.23/fix-plan.md`。
> 本版只修信任链与可用性，**不改板子 HTTP 契约**（仍可原位替换副机包），但有三处**可观察的行为变化**，见文末「行为变化」。

### 票据（B-1）
- `lib/worker/maint-ticket.js`：票据新增 **taskId / verb 绑定**。以前签名里带这两个字段、校验时从不比较，一张票在 15 分钟内可以拿去跑任意写动词、给任意任务用。现在校验在验签之后比较二者（大小写不敏感、缺参 fail-closed），跨任务/跨动词一律 `blocked`（`maint-ticket-task-mismatch` / `maint-ticket-verb-mismatch`）。
- `lib/worker/maintenance.js`：`runWrite` 把 `taskId` / `verb` 传进校验上下文。
- 票据**不再随读接口外泄**：`tools/board_server.py` 的 `/api/board` 只有带 `?machine=<本机>` 时才返回**该机自己**任务的 `maint_ticket`，其余任务的票据一律剥掉；HTML 页拿到的快照无票。`lib/worker/transport/http.js` 的 `snapshot()` 会带 `machine`，`lib/worker/index.js` 装配时把 `config.machine` 传进去。
- 理由：票据是 bearer 凭据。以前整份快照原样带，任何拿到 board token 的人（面板「复制 JSON」、`board_list` 工具、HTML 页）都能读到仍有效的写授权。

### 重启/升级自证（B-2 / B3-4）
- `lib/index.js`：`nodeParseNote` 修成 `/\binst[:=](\S+)/` —— worker 写的是 `inst:<id>`（冒号），面板一直按 `inst=` 匹配，`before/after.inst` 恒空、`verified` 永远 false。纯函数已提到模块作用域导出为 `parseNodeNote`（带单测）。
- 重启改为**后台观察**：`/api/board/ui/node-restart` 派发任务后立即返回（`watching: true`），后台按 15s→30s 退避探测实例号，最多 10 分钟；新增 `GET /api/board/ui/node-restart-status?machine=` 供面板轮询。**不再在 6 秒后同步探测**——DSH 冷启动要 4–6 分钟，旧逻辑必然误判「实例号没变」。
- 面板 `nodeOp`：重启/升级按钮加二次确认；重启后每 5 秒轮询状态，文案随阶段变化（重启中… → 已重启/未验证），最长 10 分钟。
- `pendingRestart` 判定改为 `!!installed && (running === '' || installed !== running)`：探测超时读不到运行版本时，以前判「不用重启」，现在判「已装待重启」并说明「运行版本暂不可达」。
- 维护 `version` 摘要显式带 `inst=${inst}`（`getInstanceId` 由 worker 注入），任务 note 里就能读到实例号。
- 升级路由的 `maintenancePkgDir` 真正接线：`cfg` 读 `maintenanceEnabled` / `maintenanceWriteEnabled` / `maintenancePkgDir` / `maintAuthKeyFile`；包目录为空时明确报 `pkg-dir-unset`，不再回落到硬编码私盘。

### 写通道首次使用链路（B-4）
- `scripts/maint-ticket.mjs`：`sign` 兼容宿主 `maint-key.json` 两种格式（`{v,alg,publicKey,privateKey}` 与 `{publicKeyB64,privateKeyB64}`），不再只认 base64；新增 `loadPublicKeyB64`。
- `keygen --out` **拒绝覆盖已存在文件**（以前会静默把宿主私钥换掉）。
- 文档/面板提示里的 `pwsh -File scripts/maint-ticket.mjs` 全部改成 `node scripts/maint-ticket.mjs`（实测 `pwsh -File` 对 `.mjs` 直接 exit 64）。
- 面板新增「复制主控公钥」按钮（取 `/api/board/ui/maint-key`，带指纹、剪贴板失败时退回只读文本框）。

### `config-set` 写后复核（B-6 / A2）
- `lib/worker/maint-verbs.js`：写盘改名后**回读比对字节**；不符则用备份内容回滚并 `blocked`（写明回滚成功/失败）。临时文件名加 pid + 时间戳，避免并发互踩。
- 以前 rename 成功就报 `ok`，注入一个坏 fs 也能「成功」——远程改配置从此有自证。

### 配置白名单 / 泄露面（Gemini P0-1、P0-4、BLOCKER-5/6）
- `lib/worker/config.js`：`WORKER_FORWARD_KEYS` 补齐 11 个键（`pwshPath` / `execCwdRoot` / `allowUnscopedCwd` / `execTimeoutMs` / `agentProvider` / `agentModel` / `workerId` / `leaseMinutes` / `backoffMs` / `maxBackoffMs` / `orphanPolicy`）——团队顶层配了、`normalizeConfig` 也消费，但转发白名单以前丢了，worker 实际拿到的是默认值。
- `lib/shell.js`：`sh_run` 省略 `cwd` 时按**进程工作目录**校验 `allowedRoots`（以前省略 cwd 就完全不校验，等于绕过根限制）；未配 `allowedRoots` 且未开 `allowAllRoots` 直接拒。
- `lib/worker/tar.js`：`gunzipSync` 加 `maxOutputLength`，挡住 gzip 炸弹。
- `lib/worker/maintenance.js`：日志采集**先脱敏再截断**（以前先按 120 字截断、再交 worker 掩码，跨边界 token 会漏半截明文）；维护 payload 写盘前也脱敏；secrets 增加维护公钥。
- `lib/index.js`：`postBoardCreate` / `readBoardSnapshot` 统一走 `call()`（`redirect:'error'` + 超时 + 读体上限）；`UI_WRITE_PATHS` 补 `node-upgrade` / `node-restart` / `node-version` / `caps-probe` / `workload-probe`；`redactConfig` 增补 key 类字段。

### 小屏 UI（B-5）
- `≤1100px` 整页滚动（`.dsb-root{display:block;overflow:auto}`），修「机器卡单列堆叠把 `.dsb-main` 挤成 0 高、1024/800/375 宽任务列表完全不可见」。
- `≤640px` 弹窗改顶部对齐、卡片 `width:100%` 且自身滚动；派工弹窗卡片 `minWidth:0` + `maxHeight:calc(100vh - 32px)`；goal 文本 `overflowWrap:anywhere`（375 宽不再横向溢出）。
- 按钮最小高 28px；`:focus-visible` 焦点环。

### 行为变化（升级到 2.7.25 需知道）
1. `/api/board` 默认**不带票据**；副机 worker 必须带 `?machine=` 才能拿到自己任务的票（2.7.25 的 worker 已自动带）。旧版 worker（≤2.7.24）对接 2.7.25 板子时会读不到票 ⇒ 远程写动词失效。**先升级板子、再升级副机**，或让副机同时更新。
2. 重启/升级接口不再同步返回最终结果，改为 `watching` + 轮询 `node-restart-status`（面板已适配；脚本调用方需轮询）。
3. `maint-ticket.mjs keygen --out` 对已存在文件报错退出，不再覆盖。

### 测试
- 单测 **547/547**（新增 22 条：票据绑定 4、config-set 回读/pid 2、CLI 3、transport machine 2、sh_run cwd 2、gzip 炸弹 1、转发白名单 11 键 1、日志脱敏/跨边界 2、`parseNodeNote` 3、version 摘要 inst 2）。
- `npm run gate` 全绿：check-text / plugcheck / ui-post-headers / check-invariants 8/8 / client-render-smoke 74/74 / 单测 547/547 / pack-check 114 文件。

## v2.7.24 — 2026-11-24（发布前不变量门禁：把规矩变成可执行检查）

**性质**：只加工具与门禁，不改任何运行时业务逻辑（server/client/worker 行为零变化）。

**新增 `scripts/check-invariants.mjs`（8 项，已进 `npm run gate`）**

- I-1 信任根：`maint-key.json` 的 CLI / 宿主两种格式都必须被复用，文件字节不变；坏文件必须报 `maint-key-unusable` 且**不覆盖**（真跑 key-store，不靠字符串断言）
- I-2 安装脚本不得出现 `workerMode`（安装只装文件，不碰「是否接活」的总开关）
- I-3 安装脚本不得删除 `agentAllowlist` / `maintenanceWriteEnabled` / `maintAuthPublicKeys`
- I-4 零运行时依赖（副机部署是文件复制，不做 npm install）
- I-5 doctor 必须能自证 `maint-write-off`
- I-6 config 读动词必须暴露公钥指纹且用 sha256（badsig 唯一排障线索，且短 key 不泄漏）
- I-7 一键开关脚本必须自带备份 + 写后复核 + 回滚
- I-8 仓库根目录不得残留一次性补丁脚本

**为什么加**：2026-11-24 连发三起事故（key 被静默轮换、agentAllowlist 被重装冲掉、workerMode 被应急关闭）都不是「代码写错」，而是**同一事实有多个写入者、没有不变量校验**。规矩早已写在 `docs/release-review-procedure.md`，但那是散文；本版把它们编译成 gate 里的可执行断言。

**验证**：`npm run gate` → 单测 525/525、smoke 74/74、plugcheck 18/32、check-text PASSED、pack-check 113 文件。

## v2.7.23 — 2026-11-24（远程重启治本：去掉 detached，Windows 下 pwsh 启动即退出）

### 修复
- `lib/worker/maint-verbs.js`：重启助手发起去掉 `detached: true`，保留 `stdio: 'ignore'` + `windowsHide: true`，并在确认 `'spawn'` 后 `child.unref()`。
  - 根因：Windows 下 `DETACHED_PROCESS | CREATE_NO_WINDOW` + `stdio:'ignore'` 让 `pwsh.exe` 触发 `'spawn'` 后**立即 exit 0**、`-Command` 零执行 ⇒ 回执 ok 但实例号不变（「假重启」）。
- 新增 `spawnAndConfirm()`（4 秒超时，等 `'spawn'`/`'error'`）、`resolvePwshCandidates()`（`pwsh.exe` → `%LOCALAPPDATA%\Programs\PowerShell\7\pwsh.exe` → `%ProgramFiles%\PowerShell\7\pwsh.exe` → `powershell.exe`）、`spawnRestartWithFallback()`（全失败返回 `blocked/maint-spawn-failed` + errno + 可操作提示）。
- 助手脚本首行写 `helper start task=<slug> pid=<pid> delay=<ms>`，与末尾 `restart-succeeded`/`restart-failed` 配对自证。
- 兼容：`runRestart` / `queueRestartOnly` / `queueInstallThenRestart` 回执保留 `queued: true` 与 `delayMs`，新增 `pwsh` 字段；既有调用方无需改动。

### 测试
- 新增 `test/worker/maint-verbs-restart-spawn.test.mjs` 9 条（含 1 条 Windows 真实 `cp.spawn` + 真 pwsh 端到端：断言日志先后出现 `helper start` 与 `restart-succeeded`）。
- 修正 `test/worker/maint-verbs.test.mjs` 三处沿用旧行为的断言（原断言 `opts.detached === true`，现断言 `detached !== true`）。

### 验证
- `npm run gate`：单测 **525/525**、client-render-smoke **74/74**、plugcheck `tools=18 routes=32`、check-text PASSED、pack-check **113 文件 / 1,567,992 B**。
- 负向：`worker.pwshPath=C:\nope\pwsh.exe` → `blocked / maint-spawn-failed`，note 含 ENOENT 与修复提示。
## v2.7.22 — 2026-11-24（远程重启治本：spawn 确认与 pwsh 兜底；F1 能力知晓）

> 外援交付两批改动，主控验收（apply 干净、单测 524/524、smoke 74/74、负向冒烟旧包 FAIL 30/60）。

### 修复：远程「重启 DSH」假成功（根因：spawn 异步 error 被吞 + 副机 PATH 无 PowerShell 7）
- 三处重启入口统一走 `spawnRestartWithFallback`：先等 child `'spawn'`/`'error'`（4s 超时，`SPAWN_CONFIRM_TIMEOUT_MS`），确认后才回 ok；
- `pwsh` 解析兜底：`pwsh.exe` → `%LOCALAPPDATA%\Programs\PowerShell\7\pwsh.exe` → `%ProgramFiles%\PowerShell\7\pwsh.exe` → `powershell.exe`；显式 `worker.pwshPath` 时只用它（坏路径必须明确 ENOENT）；
- 全部候选失败 → `blocked / maint-spawn-failed`，note 带 errno、「已尝试 N 个候选均失败」、「安装 PowerShell 7 或配置 `worker.pwshPath`」；
- 回执与日志带 `shell=<命中路径>`；助手脚本第一行写 `helper start task=… pid=… delay=…` 自证；
- 保留 2.7.13 P1 的免责口径：upgrade 两条回执仍写「spawn 成功 ≠ 安装/重启成功」。

### 新增：F1 能力知晓（机器性能感知 / 适配分 / ETA）
- `/api/board/ui/summary` 的 `machines[].perf`：核数 / 内存与磁盘余量 / GPU / 模型数 / ffmpeg / pwsh；缺失一律 `null`；
- 适配分 `fit(taskProfile, machine, nodeModels)`（0..100，纯函数，离线/无模型/缺 GPU·ffmpeg·pwsh 一律 0，附 `reasons` 人话）；
- 历史 P50 → ETA（同 mode + 同 model + 同 machine 的 done 任务；样本 < 3 返回 null）；
- 面板：机器卡显示「适配 N · 约 X」，悬浮列 reasons；派工弹窗给推荐机器加「（推荐 N）」+ 推荐理由；**不改 create 提交字段**。

### 验证
- `npm run gate`：单测 **524/524**、smoke **74/74**、plugcheck 18/31、check-text PASSED、pack-check 113 文件；
- 负向冒烟：2.7.0 崩溃包 `SMOKE_BUNDLE` → **FAIL 30/60（exit 1）**；
- 真机（待重启后）：worker-1 点「重启 DSH」→ 实例号与 `plugin` 必须变化；坏 `pwshPath` → `blocked/maint-spawn-failed`。

## v2.7.21 — 2026-11-24（节点操作「自证」+ 信任锚替换 + 按钮可用性）

修什么：

- **假重启**：`node-restart` / `node-upgrade` 派发后不再只报「已排入」。宿主等任务终态（最多 25s），
  再用读动词 `version` 回查实例号与 `plugin`：重启返回 `verified` / `before` / `after` / `note`，
  面板直接显示「已重启：worker-1/31324 → worker-1/40122（plugin 2.7.15 → 2.7.20）」或
  「已派发但实例号未变……副机可能跑的是旧版本助手，需手动重启一次」。
- **信任锚永不替换的 bug**：`scripts/enable-maint-write.ps1` 的 `-PublicKey` 原先是「键存在就保留现值」，
  换了公钥也永不生效（只能一直 `maint-ticket-badsig`）。现在值不同 ⇒ 备份 `.bak-maint-<ts>` 后
  **替换顶层与 `worker:` 子块两处**，并打印「旧尾 8 位 → 新尾 8 位」。
- **按钮可用性**：机器卡的「安装更新 / 重启 DSH」从小按钮行移出，单独一行大按钮
  （`min-height:30px`、`padding:6px 12px`、主色/警示色），busy 文案带预计耗时；结果按机器分别显示
  （`nodeMsg` 从单条字符串改为 `{machine: text}`）。

改了哪些文件：`lib/index.js`、`lib/client.js`、`scripts/enable-maint-write.ps1`、
`scripts/client-render-smoke.mjs`、`test/worker/enable-maint-write-script.test.mjs`、版本三处、本文件。

怎么验证：

- `npm run gate`（单测 505、smoke 68、plugcheck 18/31、check-text、pack-check）
- 负向门禁：`SMOKE_BUNDLE=<2.7.0 崩溃包> node scripts/client-render-smoke.mjs` 必须 FAIL
- 新测试：`node --test test/worker/enable-maint-write-script.test.mjs`（含「信任锚替换」用例）
- 真机：worker-1 面板点「重启 DSH」→ 回执出现实例号变化；点「安装更新」→ 装完若运行版本未变则明确提示「需重启」
## v2.7.20 — 2026-11-24（信任根保护：两种 key 格式兼容，绝不静默轮换）

- 修复：新增 `lib/worker/maint-key-store.js` 统一密钥读取/生成策略。旧 `ensureMaintKeyPair()` 只认宿主格式
  `publicKey/privateKey`；遇到 `scripts/maint-ticket.mjs keygen` 写出的 `publicKeyB64/privateKeyB64` 时把它当成
  「没有钥匙」，**静默生成新的一对并覆盖文件** ⇒ 宿主机私钥被销毁、副机 `maintAuthPublicKeys` 全部失效
  （worker-1 `maint-ticket-badsig` 事故的根因）。
- 现在：两种历史格式都认；文件存在但不可用（JSON 坏 / 字段缺 / 材质非法）返回 `maint-key-unusable`，
  **不覆盖、不轮换**；只有文件确实不存在才生成，且以 0600 落盘。签名改用 `loadPrivateKey()`，同样双格式。
- 测试：`test/worker/maint-key-store.test.mjs` 7 条（CLI 格式复用且文件字节不变 / 宿主格式复用 / 坏 JSON 不覆盖 /
  缺字段不覆盖 / 缺失才生成 / 两种格式都能签出可验票据 / 公钥字段被改坏时以私钥派生公钥为准）。
- 验证：`node --check lib/index.js`；`node --test test/worker/maint-key-store.test.mjs` 7/7。

## v2.7.19 — 2026-11-24（修 2.7.18 面板按钮 403 + 提示不显示 + 连点重复派工）

> 现象：2.7.18 的机器卡上能看到「安装更新 / 重启 DSH」，点了没反应、看板也没有新任务。

### 根因（两条）
1. DSH 的 UI 守卫对所有非 GET 请求要求 `x-dsh-team-ui: 1`（`lib/index.js:5666`，缺失即 403 `why=token`），
   而新按钮的 `fetch` 只带了 `content-type` ⇒ 请求被拒；
2. 失败信息写进了 `nodeMsg`，但机器卡**没有渲染这个状态** ⇒ 界面上一点反馈都没有，看起来像「按钮没接线」。

### 修什么
- `lib/client.js` 的 `nodeOp`：改用项目既有写法 `headers: Object.assign({}, UI_HEADERS, { 'content-type': 'application/json' })`
  并补 `credentials: 'same-origin'`（`UI_HEADERS = { 'x-dsh-team-ui': '1' }`，见 `lib/client.js:292`）。
- 机器卡在「重启 DSH」按钮之后、重命名输入框之前渲染一行提示：`nodeMsg` 非空时显示
  `h('div', { className: 'dsb-note', ... }, nodeMsg)`，成功显示 taskId / 版本，失败显示 `why`。
- **连点防重**：`setNodeBusy` 是异步渲染，快速连点会进第二次；新增同步 `nodeLock`（`React.useRef({})`），
  进入 `nodeOp` 先判同机锁、`finally` 释放，按钮 `disabled` 仍保留作界面反馈。

### 新增冒烟
- `N1` `nodeOp` 的 fetch 带 `UI_HEADERS`；`N2` 带 `credentials: 'same-origin'`；`N3` 机器卡渲染 `nodeMsg` 提示行。

### 怎么验证
- `npm run gate`（smoke 应由 65 项涨到 68 项）；
- 真机：面板点「安装更新」→ 看板出现 `mode=maint verb=upgrade` 任务，卡片下方出现「已派安装任务 …」。
## v2.7.18 — 2026-11-24（主机面板一键「安装更新 / 重启 DSH」副机）

> 背景：维护通道的 `upgrade` / `restart` 动词早已可用，但只能在命令行签票派工；
> 用户要的是「在主机面板上点一下，副机就冷升级/重启」。

### 新增
- 宿主路由（`lib/index.js`）：
  - `POST /api/board/ui/node-upgrade {machine}`：在共享目录里按语义化版本取**最新** `wfcj-dsh-job-board-*.tgz`，现算 sha256，用本机私钥签一次性票据，把 `{verb:'upgrade',file,sha256}` 投到板子；
  - `POST /api/board/ui/node-restart {machine}`：同套票据，`{verb:'restart'}`；
  - `POST /api/board/ui/node-version {machine}`：读动词不需要票据，按需派 `{verb:'version'}` 探测。
  - 三条路由都拒绝对本机派维护任务（`machine-is-self`），机器名统一小写。
- 面板机器卡（`lib/client.js`）：在线非本机卡片新增「安装更新」「重启 DSH」两个按钮；派发中显示「派发中…」，回执/失败在卡片下方提示（含 taskId、版本号、失败原因）。

### 怎么验证
- `npm run gate`（plugcheck 路由数 28 → 31）；
- 真机：面板点「安装更新」→ 任务出现在列表 `mode=maint verb=upgrade`；点「重启 DSH」→ 实例号变化。
## v2.7.17 — 2026-11-24（重启助手自证「进程真的没了」+ logs 支持读重启日志）

> 背景：worker-1 上两次 `maint restart` 回执都是「已排入重启助手」，但实例号/p版本没变（2026-11-23 真机）。
> 旧 helper 杀进程失败时静默继续、照样写「已排入」，且助手日志在副机 TEMP 里、维护通道读不到 ⇒ 无法远程取证。

### 修什么
- `lib/worker/maint-verbs.js` 的 `buildRestartScript()`：`Stop-Process` 之后等待 800ms，用 `Get-Process -Id <pid>` 与按 `Path` 重扫复核；**只要还有活着的目标进程**就写 `restart-failed kill-failed:<pids>` 并 `exit 1`，不再继续装包/拉起新实例（避免「旧进程没死 + 新进程又起」）。
- `lib/worker/maintenance.js` 的 `logs` 动词新增 `file` 参数（只允许 `worker` / `restart`）：
  - `restart` 读 `%TEMP%\dsh-maint-restart.log` 与 `<stateDir>/restart-*.log`（最多 3 个最新），逐行加文件名前缀返回；
  - 仍然**不接受任意路径**，参数取值走白名单正则。

### 新增测试
- `maintenance.test.mjs`：`file=restart`/`WORKER` 解析通过、`file=../etc/passwd` 被拒；用临时 `stateDir` 造 `restart-a.log` 并断言返回行含 `restart-succeeded`。
- `maint-verbs` 既有 66 条回归全过（restart 脚本结构断言未破坏）。

### 怎么验证
- `npm run gate`；
- 真机：`maint restart` 若失败，回执/日志应出现 `kill-failed`；`{"verb":"logs","file":"restart"}` 能读到助手日志。
## v2.7.16 — 2026-11-24（%USERPROFILE% 兜底 + 根不可解析时给出可操作原因）

### 修什么
- `lib/worker/config.js` 的 `expandPath()`：`%USERPROFILE%` / `$env:USERPROFILE` / `%HOME%` 在进程环境里取不到时，回落到 `os.homedir()`。真机 worker-1 的 DSH 进程就没有这个变量 ⇒ 旧实现原样保留字面量，根不是绝对路径，cwd 门报 `outside` 且回执显示 `%USERPROFILE%\Documents`，看着像「没展开」。
- `lib/worker/agent-runner.js`：`agentCwdRoot` 展开后仍含 `%VAR%`/`$env:` 或不是绝对路径时，直接 `blocked / agent-cwd-root-unresolved`，note 说明「请写绝对路径，或确认该环境变量在副机 DSH 进程里存在」——不再伪装成 `why=outside` 的越界。

### 新增测试
- `worker-payload-merge.test.mjs`：删掉 `USERPROFILE` 后 `%USERPROFILE%\Documents` 仍解析成 `os.homedir()\Documents`。
- `agent-runner.test.mjs`：`agentCwdRoot='%DSB_NO_SUCH_VAR%\Documents'` → `agent-cwd-root-unresolved`，且不建会话。

### 怎么验证
- `npm run gate`（单测 / smoke / plugcheck / check-text / pack-check）；
- 真机（2.7.15 已验证）：`agentCwdRoot=%USERPROFILE%\Documents` + 任务不带 cwd → `done`；显式 `C:\Windows` → `blocked agent-cwd-denied why=outside`（fail-closed 不变）。
## v2.7.15 — 2026-11-23（agent 默认 cwd 落在 agentCwdRoot：修「配了根反而全被拦」）

### 修什么
- `lib/worker/agent-runner.js`：任务没带 `cwd` 时，旧实现回落到 `os.homedir()`；而 `agentCwdRoot` 常配成 `<家目录>\Documents` ⇒ 默认 cwd 天然落在根之外，所有 agent 任务都在 cwd 门被判 `agent-cwd-denied why=outside`（真机 2.7.14 的 D3–D7 就是这样被拦的）。
- 新默认：先取 `agentCwdRoot` 本身（`expandPathSpec` 展开后），取不到才回落到家目录；任务显式给了 `cwd` 时行为不变。
- cwd 门比较与回执里的 `root=` 一并改用展开后的根。

### 新增测试
- `test/worker/agent-runner.test.mjs`：① 不给 cwd 时默认落在 `agentCwdRoot` 内；② `agentCwdRoot` 含 `%VAR%` 时用展开后的根比较。

### 怎么验证
- `node --test test/worker/agent-runner.test.mjs` → 36/36；
- `npm run gate` → 单测 493/493、smoke 65/65、plugcheck 18/28、check-text PASSED、pack-check 109 文件；
- 真机：worker-1 配 `agentCwdRoot: '%USERPROFILE%\Documents'` 后派 agent 任务，不应再出现 `agent-cwd-denied why=outside`。
## v2.7.14 — 2026-11-23（2.7.13 复审修正：部署脚本 here-doc 展开回归 + EPER 回执补全 + 空断言）

> 2.7.13 的定向复审（`docs/audit-2.7.13/review-2.7.13.md`）判 FAIL：我上一轮加固 `upgrade-worker.ps1` 的重启 here-doc 时，新加的 6 行没做反引号转义（`@"..."@` 是双引号 here-string），生成的重启助手脚本有 7 个解析错误、完全不可执行；`upgrade` 的 EPERM 分支回执漏改；P1-1 用例的「无年份展开」断言是空断言；CHANGELOG 数字抄错。

### 修复
- **P0（部署脚本 here-doc 展开回归）**：`scripts/deploy/upgrade-worker.ps1` 的重启 here-doc 整段重写——所有运行时变量一律 `` `$ `` 转义、`function L` 里的时间戳改成运行时拼接、结果文件里的日志路径改用 `' | 助手日志：' + `$log`（避免 `` `n `` 在生成期变成真换行）。**生成脚本经 `Parser::ParseInput` 校验：0 解析错误**。
- **P1（EPERM 分支回执）**：`lib/worker/maint-verbs.js` 的 EPERM+可重启分支，note 追加「spawn 成功 ≠ 安装/重启成功，结果以助手日志为准：<路径>」并回传 `logFile`，与正常路径一致。
- **P2（空断言）**：`test/worker/maint-verbs-restart-script.test.mjs` 的年份断言改为「取 swap 行（去掉行首时间戳）后，不含当前年份、且两侧路径都保留字面量 `$()`」；原来 `!/[0-9]{4}\.exe/` 对缺陷版本也通过，属空断言。
- **P2（测试补强）**：`test/worker/maint-verbs.test.mjs` 的 EPERM 用例新增三条断言（note 含日志路径、含「spawn 成功 ≠」、`logFile` 以 `.log` 结尾）。
- **P3（CHANGELOG 数字）**：本段数字以实跑为准。

### 验证
- `node --test test/worker/maint-verbs-restart-script.test.mjs` → **8/8**
- `node --test test/worker/maint-verbs.test.mjs` → **58/58**
- `npm run gate` → 单测 **491/491**、smoke 65/65、plugcheck 18/28、check-text PASSED、pack-check **109 文件**（包体积与 sha256 记在发布记录，不在本文档内自指）
- 部署脚本重启助手：`Parser::ParseInput` **0 errors**；生成脚本头部变量名完整（`$log = Join-Path $env:TEMP (...)`）
## v2.7.13 — 2026-11-23（2.7.12 复审修正：日志落点一致 + 回执补全 + 测试真覆盖）

> 2.7.12 的定向复审（`docs/audit-2.7.12/review-2.7.12.md`）判 FAIL：P2-1 只修了 `runRestart` 一半——`stateDir` 设了以后回执指向 JS 侧标记日志，而 helper 仍写 `%TEMP%`；`upgrade` 两条回执根本没写日志路径；另外两条新测试没有真的覆盖目标代码行（P1-1 的 swap 行、P3-2 的 `log.warn`）。

### 修复
- **P1（日志落点不一致）**：新增 `restartLogPath(stateDir, taskSlug)`，helper 与回执、JS 侧标记日志**三者用同一路径**（`<stateDir>/restart-<slug>.log` 或 `%TEMP%\dsh-maint-restart.log`）；helper 先 `New-Item -Force` 建目录再写日志。
- **P1（upgrade 回执缺日志与免责）**：`upgrade` 成功排入重启时，note 追加「spawn 成功 ≠ 重启成功，结果以助手日志为准：<路径>」并回传 `logFile`；未排入时明确「未排入自动重启；可手动重启或开 `maintenanceAllowRestart`」。
- **P2（测试覆盖）**：P1-1 真实执行用例补 `moveFrom/moveTo`（swap 行真的生成并执行，断言日志里 `$()` 原样保留、无年份展开）；P3-2 用例改为「合法包 → 装包成功 → spawn 抛错 → `log.warn('排入重启失败')`」真正覆盖目标行。
- **P2（部署脚本）**：`scripts/deploy/upgrade-worker.ps1` 的重启 here-doc 增加「杀进程后复核 + 结果写日志 + 失败在结果文件里明说」，不再静默。

### 新增测试（`test/worker/maint-verbs-restart-script.test.mjs`，8 条）
- 新增：`stateDir` 下回执 hint ↔ helper 日志路径一致；`upgrade` 回执含日志路径与免责声明；`upgrade` 排入失败真的走 `log.warn`。

### 验证
- `npm run gate`：单测 **491/491**、smoke 65/65、plugcheck 18/28、check-text PASSED、pack-check 109 文件 / 1,532,596 B。
- 负向门禁不变（UI 崩溃包 FAIL、修复版 PASS；`SMOKE_BUNDLE` 版本 0/29 照旧）。

## v2.7.12 — 2026-11-22（2.7.11 复审修正：重启助手脚本的 P0/P1）

> 2.7.11 的定向复审（`docs/audit-2.7.11/review-2.7.11.md`）判 FAIL：重启助手脚本有三处会在真机上把安装目录搞坏或让日志说谎。本版按复审条目逐条修掉，并把「脚本层」纳入测试。

### 修复
- **P0-1（换目录失败静默 → 源被挪成目标的子目录）**：`Remove-Item` 加 `-ErrorAction Stop` 并包 try/catch；删不掉立刻记 `$fail`、结束 `exit 1`；再加一道「删后仍在 → `remove-left-target`」；`Move-Item` 同样 `-ErrorAction Stop`。
- **P1-1（引号上下文错 → `$` 与 `$(...)` 被 PowerShell 展开/执行）**：日志行改为 `L ('swap ' + 'A' + ' -> ' + 'B')` 单引号拼接；路径一律 `q()` 转义（单引号加倍）。
- **P1-2（回执骗人）**：helper 自证——成功写 `restart-succeeded` + `exit 0`，任何失败写 `restart-failed <原因>` + `exit 1`；`Start-Process` 失败也算失败（不再 spawn 成功后就说「将重启」）。
- **P2-1（日志路径不在回执里）**：`runRestart`/`upgrade` 的回执 note 写明日志位置（`<stateDir>/restart-<slug>.log` 或 `%TEMP%\dsh-maint-restart.log`），并明确「spawn 成功 ≠ 重启成功，以日志为准」。
- **P2-2（pid/delayMs 未校验）**：非有限数归一（delay 缺省 6000ms、pid 缺省 0）。
- **P3-1（死代码）**：删除 `psQuoteStr` / `psQuote`。
- **P3-2（`trace` 未定义）**：`runUpgrade` 的 `trace(...)` 改 `log.warn(...)`，并把 `ctx` 正确传进 `runUpgrade(payload, ctx)`。

### 新增测试（`test/worker/maint-verbs-restart-script.test.mjs`，6 条）
- 脚本结构：`Remove-Item … -ErrorAction Stop`、`Move-Item … -ErrorAction Stop`、`restart-failed`、`verify-missing`、`exit 1`、`restart-succeeded`；日志行必须是单引号拼接。
- **真实执行**（不是只跑 JS 分支）：① 路径里含 `'$(Get-Date -Format yyyy)` 的 exe → 日志原样记录、不被展开；② 换目录失败（目标父级是文件）→ `exit 1` 且源目录仍在。
- 回执 note 含日志路径；`upgrade` 排入失败走 `log.warn` 不抛 `ReferenceError`。

### 验证
- `npm run gate`：**489/489**、smoke 65/65、plugcheck 18/28、check-text PASSED、pack-check 109 文件 / 1,529,689 B。
## v2.7.11 — 2026-11-22（重启助手改成「按 exe 路径杀 + 全程日志」）

**修复**
- 2.7.10 的「换包后自动重启」在真机没生效：helper 只按 `Stop-Process -Id <pid>` 杀进程，实测会被拒（权限/父子关系），
  脚本静默失败、DSH 根本没重启（任务回执却写「将在 N 秒后重启」）。
- 现在 helper 统一由 `buildRestartScript()` 生成：
  ① 先 `Get-Process` 枚举、按 `$_.Path -eq <dshExe>` 精确匹配后逐个 `Stop-Process -Force`；
  ② 一个都没杀到时才回退到 pid；
  ③ 全过程追加写 `%TEMP%\dsh-maint-restart.log`（helper start / kill path pid / kill failed / fallback / start / done）；
  ④ `Start-Process` 带上 `-WorkingDirectory`（exe 所在目录），避免以错误 cwd 启动。
- 三条路径共用同一构造：`restart` 动词、`queueRestartOnly`（换包后重启）、`queueInstallThenRestart`（EPERM 时停→换→拉起）。

**说明**
- 重启仍是「升级完成后立刻自动做」。若需要「装好但等人点重启」，见后续 2.8.x 的 UI 更新流程（机器卡显示版本 + 手动重启按钮）。

**怎么验证**
- `npm run gate` 全绿；`test/worker/maint-verbs.test.mjs` 断言脚本含路径枚举与重启日志。
- 本机夹具：起一个临时 exe 进程 → 跑生成的脚本 → 旧进程被杀、新进程拉起、日志三行落地。
## v2.7.10 — 2026-11-22（远程升级真正闭环：换包后自动重启）

**修复**
- `lib/worker/maint-verbs.js`：`swapIn()` 成功后 DSH 仍在跑旧代码，原来只回「需重启」，等于把最后一步推回给人。
  现在若已开维护重启许可（`maintenanceAllowRestart: true` + `dshExePath` 存在），直接排入 detached 助手：
  等 6 秒 → `Stop-Process` 旧进程 → 停 2 秒 → `Start-Process` 拉起；note 写明「约 6 秒后自动重启 DSH 生效」。
- 新增 `queueRestartOnly()`（只重启，不再动包目录）；EPERM 分支原有的「排入安装 → 停 → 换 → 拉起」保持不变。

**测试**
- `test/worker/maint-verbs.test.mjs` 新增 1 条：换名成功 + 已开重启许可 → `queued: true`、spawn 脚本含 `Stop-Process`/`Start-Process`、且不再含 `Move-Item`。

**怎么验证**
- `npm run gate`（单测、smoke、check-text、pack-check 全绿）
- 真机：`maint upgrade` 推同一版本 → note 出现「自动重启」→ 约 8 秒后 worker-1 实例号变化、`plugin=2.7.10`
## v2.7.9 — 2026-11-22（派工体验回到「指派即跑」：审批默认 auto + 路径展开）

**体验修复（对齐加通讯插件之前的派工）**
- `agentApproval` 缺省从 `confirm` 改为 **`auto`**：主控派工 + 选机器 + 选模型之后，副机直接执行，
  不再要求「在那台机器上再点一次批准」。`confirm` 保留为实验机/高风险机器显式选项
  （`agentApproval: confirm` 时行为与 2.7.8 完全一致）。
  安全边界不变：`agentAllowlist` 前缀、`agentBudgetMaxPerDay`、提示词门（prompt gate）、
  `agentCwdRoot` 包含校验都仍是静默校验，不需要人工点。

**缺陷修复**
- 配置路径不展开环境变量：`agentCwdRoot` / `execCwdRoot` 配 `%USERPROFILE%\Documents` 会被原样
  送进 `statSync` ⇒ agent 任务恒报 `agent-cwd-denied why=unresolved`（真机 2026-11-22 复现）。
  现在统一展开 `%VAR%`、`$env:VAR` 与 `~`；任务的 `workspace` / `execCwd` 候选同样展开。

**测试**
- `test/worker/worker-payload-merge.test.mjs` 新增 2 条：路径展开、`agentApproval` 缺省为 auto。

**验证**：`npm run gate` 全绿（单测 482、smoke 65、plugcheck 18/28、pack-check 108 文件）。
## v2.7.8 — 2026-11-22（远程升级治本：DSH 运行时可停可换可拉起）

**修复（远程升级一直失败的真因）**
- `lib/worker/maint-verbs.js` 的 `upgrade` 原来在 DSH 运行时直接 `rename(pkgDir → .bak)` 再 `cp` 进去。
  Windows 上运行中的 DSH 占着包目录里的文件 ⇒ `EPERM`，远程升级**永远失败**（只能本机点脚本）。
- 现在分两步：
  1. 先复制到同卷 `staging` 目录（新目录没有锁，运行中也能写）；
  2. 尝试原子换名；若仍 `EPERM/EACCES/EBUSY` 且**允许重启**（`maintenanceAllowRestart: true` + `dshExePath` 存在），
     则排入 detached 重启助手：`停 DSH → 等 2 秒 → 换包 → 拉起 DSH`，任务回报 `queued: true`（约 6 秒后生效）。
  若不允许重启，报错改成可操作文案（提示先开维护重启许可或本机跑 `upgrade-worker.cmd`），不再只丢一个 EPERM。
- 换名失败一律回滚（旧内容原样恢复），staging 目录清理。

**`scripts/enable-maint-write.ps1`（一次本机运行，永久解锁自动升级）**
- 新增 `-DshExePath`（可自动探测 `%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe`、Program Files、开始菜单快捷方式）。
- `-AllowRestart` 时同时写 `maintenanceAllowRestart: true` 与 `dshExePath`（这两个键**刻意不在远程可写白名单**，只能本机写）。
- `-PkgDir` 缺省自动探测 `<UNC_SHARE>` / `<UNC_SHARE>`（盘符未映射时安全跳过）。

**测试**
- `test/worker/maint-verbs.test.mjs` 新增 2 条：EPERM + 未开重启许可 → `maint-install-failed` 且旧内容回滚、提示含 `maintenanceAllowRestart`；
  EPERM + 已开重启许可 → `queued: true` 且 spawn 的脚本含 `Stop-Process` / `Move-Item` / `Start-Process`。

**验证**：`npm run gate` 全绿（单测 480、smoke 65、plugcheck 18/28、pack-check 108 文件）。
## v2.7.7 — 2026-11-22（Host 侧回板路径脱敏：远端 reasons / note 先打码后截断）

**安全（2.7.6 定向复审 §6 记录的既有同类缺陷，本版修复）**
- 复现链：副机任务结束后 Host 侧 `syncRemote` 读回 logs → `parseDshResult()` → `POST /api/mark` 写板。
  原实现 `lib/index.js` 把 `result.reasons` 直接 `String(x).slice(0, 120)`、把 note 用的 detail 直接 `slice(0, 200)`，
  **整条路径没有打码**——远端 stdout 里出现的 board token / 家目录会原样进板与面板。
- 修法：`lib/worker/result.js` 新增两个纯函数 `maskReasons(list, {secrets, home, max, chars})` 与
  `maskDetailText(text, {secrets, home, max})`，一律**先 mask 再截断**（顺序反了就会把跨边界 token 切成残片，
  与 v2.7.6 修的 worker 侧 P1-1 同一类问题）。
- `lib/index.js`：`parseDshResult(text, maskOpts)` 增加打码入参；`syncRemote` 调用处传 `{ secrets: [cfg.token], home: os.homedir() }`；
  detail 改走 `maskDetailText(..., { max: 200 })`。
- 新增测试（`test/worker/result.test.mjs` 4 条）：跨 120 边界 token 不留残片且 ≤120、最多 5 条且过滤空串、家目录打码、
  `maskDetailText` 打码+拉平+200 截断且 token 跨 200 边界不漏。

**未改行为**
- board `_clean_result` 契约不变（reasons ≤5 条、每条 ≤120）；note 长度上限不变（400 字符）。
- 仅 Host 侧回板路径受影响；worker 侧 v2.7.6 的修复保持原样。

**验证**
- `npm run gate`：check-text / plugcheck(18 tools, 28 routes) / client-render-smoke / 单测 / pack-check 全绿（见提交记录）。
## v2.7.6 — 2026-11-22（全量审查修正：result.reasons 脱敏链闭合 + 子块键收口 + 脚本/测试/文档）

**安全（审查 P1-1，唯一未闭合项）**
- `lib/worker/result.js`：净化阶段不再把 reason 截到 120 字符（新增 `MAX_REASON_INPUT_CHARS = 4096` 只防内存放大）。
  原先的 `t.slice(0, 120)` 发生在 `maskResult` 之前，token 跨越第 120 字符时会被切成残片、掩码匹配不到 → 残片落板。
  现在完整 reason 进入 `maskResult`，由它「先打码、后截 120」，与 board 的 `_clean_result` 契约不变。
- 新增测试：`test/worker/result.test.mjs`（跨 120 边界 token 保持完整、4096 上限）、`test/worker/worker.test.mjs`（跨边界 token 落板前必须打码且 ≤120）。

**正确性（审查 P3-1）**
- `lib/worker/config.js`：`mergeWorkerPayload()` 对 `worker:` 子块同样按 `WORKER_FORWARD_KEYS` 过滤。
  否则子块里残留的 `workerMode`/`machine`/`token` 会跟着 spread 进载荷，`normalizeConfig` 的 pick() 子块优先会把宿主值顶掉。
- 新增测试：`test/worker/worker-payload-merge.test.mjs`（子块宿主键不得顶掉宿主值 + normalizeConfig 复核）。

**脚本**
- `scripts/enable-maint-write.ps1`：公钥除 base64 形态外，再解 DER-SPKI 校验 Ed25519 OID（1.3.101.112），错公钥在配置阶段就失败。
- `scripts/install-board.ps1`：token 前缀固定显示 6 字符（原先 `Min(8, Length)` 在短 token 时会整枚打印）。

**测试 / 工具**
- `test/worker/maint-ticket-cli.test.mjs`：badsig 用例原先「把 nonce 末位换成 X」——末位本来就是 X 时票据未变，签名仍有效，约 1/64 概率偶发失败（本次采集器实测撞到）。改成翻首位、保证一定变化。
- `scripts/audit-collect.mjs`：`--base` 用注解标签时要解到 commit（`<ref>^{commit}`），否则 `git rev-parse v2.7.5` 返回 tag 对象、diff 得到「0 个变更文件」（本轮实测撞到）。

**测试**
- `test/worker/agent-gate.test.mjs`：硬上限内改为断言「不触发 `too-long`」（原先是「detail 不等于某个串」的弱断言）。
- `test/worker/exec-runner.test.mjs`：`//server/share` 改为断言 `reason === 'missing'`（原先是 `!== 'not-absolute'`）。

**文档 / 证据链**
- `docs/review/findings.json`：version → 2.7.6，补 2.7.5 审计 8 条窄记（含仍未修的 P2-8 标 open）。
- `docs/audit-2.7.4/`：统一三份不一致的 HEAD 到 `dee4e03`（审查 P3-3）。
- `docs/ui-2.7.4/patch.diff`：标注为 stage2 原始补丁（审查 P3-4），最终实现指向 `main-control-fixes.md`。
- `docs/operator-playbook.md`：修掉 exec 表格断裂行（审查 P3-5）。

**怎么验证**
- `npm run gate` 全绿；`node scripts/audit-collect.mjs --version 2.7.6 --base v2.7.5 --coverage` 在真实 git 检出上产出完整证据链（审查 P1-2 的闭合方式）。

## v2.7.5 — 2026-11-22（安全收口 + 自检横幅可收缩 + 派工弹窗守卫）

### 修什么

- **note 脱敏阈值对齐**（盘古全盘扫描 P0-1）：`agent-runner` / `exec-runner` 的 `noteSecrets` 阈值从 `>= 4` 改 `>= 1`，与 `log.js` 一致——3 位及以下 token 以前会原样写进任务 note 上板。
- **先脱敏后截断**（P0-2）：`agent-runner` / `exec-runner` 改为 `oneLine(noteMask(text))`；旧顺序是截断后再打码，token 跨 400 字符边界就漏出残片。
- **restart 日志文件名安全化**（P0-3）：`maint-verbs` 的 `restart-<taskId>.log` 先用白名单字符集清洗并做 stateDir 包含校验，杜绝 `..` 穿越。
- **额度退款失败可见**（P1-1）：`budget.refund()` 返回 `ok:false` 时打 warn，不再静默吞掉。
- **spawn 失败清理临时目录**（P1-2）：`exec-runner` 失败分支调用 `cleanupTmp()`。
- **config-set 支持多行块序列**（P1-3）：`upsertBlock` 替换键时连同其子行整块替换，不再留下孤儿 `- id:` 行破坏 YAML；插入位置也跳到最后一个键的子行之后。

### 改了什么（体验）

- **自检报警横幅可收缩**（用户需求 / U1）：默认按上次偏好（localStorage `dsh-doctor-collapsed-v1`）收缩成单行摘要「N 项待处理（x 错误 / y 警告）」，点击或 Enter/Space 展开；`ok=false`（自检不可用）强制展开且不提供收起。
- **派工弹窗守卫**（GLM 可用性 S1/S2）：没有在线副机时「确认派工」禁用并给出原因；离线机器卡不可选中（点击提示「当前离线，不能派工」）。
- **行内中文诊断**（S4）：任务行 note 命中闸门时直接显示「诊断：<中文说明>」，原始 reason 放 `title` 悬停查看。

### 怎么验证

`npm run gate`：check-text PASSED、plugcheck 18/28、smoke **65/65**、单测 **469/469**、pack-check 108 文件。
负向门禁 `SMOKE_BUNDLE=<2.7.0 崩溃包>` 仍必须 FAIL（含 `#130`）。
真机：worker-1 装 2.7.5 后 `maint version` 报 `plugin=2.7.5`，写通道 `维护写动词已接线`，派工 D4 落本机 worker（`remote_id` 空）。

## v2.7.4 — 2026-11-22（治本：团队顶层键不再丢 + 写通道可观测 + 装完自检）

真机事故（worker-1）：`maintenanceWriteEnabled` / `maintAuthPublicKeys` 写在团队行顶层时，宿主只把
`config.worker` 子块转交给 worker，顶层键在传入前就被丢掉 ⇒ worker 恒用默认值（写通道 off）。
而「打开写通道」本身只能走写通道 ⇒ 死锁：主机远程开 agent 永远 `maint-write-disabled`。

修（不是绕）：
- **`lib/worker/config.js` 新增 `mergeWorkerPayload()`**：团队行顶层键**兜底**、`worker:` 子块**优先**，
  只转发 worker 真正会读的键（boardUrl/token/machine 等宿主键不混入）。宿主 apply 载荷改用
  `worker: mergeWorkerPayload(config)` ⇒ 「写在顶层」和「写在子块里」从此等价。
- **启动自检进日志**：apply 时用插件自己的 `normalizeConfig()` 算出 worker 实际生效值，
  写通道没开就 `trace()` 出明确一行（含实际加载的 `cordis.patch.yml` 路径），不再出现
  「配置文件写着 true、worker 里是 false」而没人发现。
- **doctor 新增 `maint-write-off` 警告**：面板自检直接报「写通道未开，远程升级会失败」并附 profile 路径。
- **`upgrade-worker.ps1` 装完自检**：重启后读 doctor 的 `maint-write-off`，弹窗直接说「写通道已开/未开」。
- **`enable-maint-write.ps1`**：多 profile 时先打印「检测到/将修改哪些 profile」；扁平布局（无 `worker:` 子块）
  也支持，且重跑幂等（修掉曾会写重复键的查重区间 bug）。
- 回归：`test/worker/worker-payload-merge.test.mjs` 5 条（顶层生效/子块优先/宿主键不混入/向后兼容）。
  门禁 465/465、pack-check 108 文件。

升级后仍需重启 DSH 才生效；副机升级一次后，写通道/agent 开关就都能远程处理，不必再逐台手改缩进。
## v2.7.3 — 2026-11-21（安装不再敢覆盖运行中的目录：原子切换 + 校验 + 安装清单）

### 修的是什么
worker-1 装 2.7.2 后 DSH 起不来（用户描述「插件冲突」）。复盘结论：**不是插件代码问题，是安装过程能装出一棵混合树**。

- 旧安装方式：`robocopy /E` 把新包直接覆盖到 `node_modules/@wfcj/dsh-job-board`，而 DSH 往往正在运行；只要有一个文件没覆盖成功（占用 / 杀软 / 中断），就会留下「新 `lib/index.js` + 旧 `lib/dispatch-filter.js`」。
- 2.7.2 恰好新增了一条跨文件具名导入：`lib/index.js` 里 `import { canDispatchRemote, ... } from './dispatch-filter.js'`，而 2.7.1 的 `dispatch-filter.js` 没有这个导出 ⇒ ESM 在**链接阶段**就抛
  `SyntaxError: The requested module './dispatch-filter.js' does not provide an export named 'canDispatchRemote'`，表现就是 DSH 起不来。
- 复核方式：`npm pack` 两版对比，2.7.1 与 2.7.2 差 7 个文件（含两个服务端文件），2.7.1 自身只有 `client.js` / 版本号 / CHANGELOG / 冒烟脚本变化 —— 客户端文件与宿主启动无关，所以「2.7.1 代码把 DSH 弄坏」不成立。

### 改了什么
- **安装改为原子切换**（`scripts/deploy/install-agent-worker.ps1`）：解包到 TEMP → 校验（版本 / 文件数 / 关键文件存在 / `node --check`）→ 复制到同目录 `.stage-<时间戳>` → 写 `install-manifest.json`（每个文件的字节数与 sha256）→ 旧目录改名 `.bak-<时间戳>` → 暂存目录换名就位 → **装完复核**（版本、文件数、关键文件），任何一步失败自动回滚。
- **运行中检测**：DSH 在跑时默认拒绝覆盖安装并给出提示；`-StopDsh` 由脚本代停（装完需重启），`-AllowRunning` 是显式冒险开关。
- **升级脚本**（`scripts/deploy/upgrade-worker.ps1`）装包时带 `-StopDsh`，并在装完核对磁盘版本，不符即报错（此时安装脚本已回滚）。
- **运行时自检**（`lib/install-manifest.js` + `lib/index.js`）：启动时校验清单，发现「清单版本与 `package.json` 不一致 / 关键文件大小不符 / 关键文件缺失」就 `console.warn` 一条可操作告警（只告警不阻断），把「装了一半」从「DSH 莫名其妙起不来」变成日志里能看懂的一句话。
- 部署脚本入库：`scripts/deploy/` 收录 `install-agent-worker.ps1`、`upgrade-worker.ps1`、`rollback-worker-1.ps1/.cmd`、`fix-worker-1-after-boot.ps1/.cmd`（此前只在共享盘上，无版本历史）。

### 怎么验证
- `node --test test/worker/install-manifest.test.mjs`：8 条（清单归一、坏 JSON、无清单、版本不一致、关键文件大小不符、关键文件缺失、package.json 坏掉）。
- 手工：对同目录跑两次安装（第二次应识别「已安装同版本」）／故意改一个关键文件大小后再启动，日志应出现 `安装完整性告警`。
## v2.7.2 — 2026-11-21（派工「选具体模型」不再被远程桥打回 + 远程桥不再塞 model）

### 修的是什么
v2.7.1 恢复「派工选模型」后，选具体模型派到副机仍会失败，实测两种失败：

- `machine="worker-1"` → Host 把它交给 remote-agent（远程桥）→ `failed：远程 failed：headless 后端不支持指定模型（dsh headless 固定使用副机默认模型）`
- `machine="worker-1"` → 副机自己的 worker 认领 → `blocked：agent-not-allowlisted`（配置问题，见下）

远程桥的 headless 后端固定用副机默认模型，**任何显式 model 都会被它拒绝**；而「派到副机时选具体模型」正是本插件的卖点。以前的派工循环不做区分，谁来认领就派给谁，于是选了模型的任务有一半概率被推到必败的远程桥。

### 改了什么
- 新增 `lib/dispatch-filter.js` 的 `canDispatchRemote(task)`：带 model 的 agent 任务**不进远程桥**，留给副机自己的 in-process worker（worker 支持 model）；exec 忽略 model 照旧放行；maint 永不走远程桥。
- `lib/index.js` 派工循环在 `pickNode()` 之前用它挡一道，并按任务只记一次 trace（`dispatch skip …：带 model 的 agent 任务留给副机 worker`），不刷日志。
- 远程派工请求**不再携带 model**（连 Host 的 `cfg.defaultModel` 也不塞）——headless 只认副机默认模型，塞了必被拒。
- 新增 3 条单元测试（`test/worker/dispatch-filter.test.mjs`）：带 model/空白 model、AGENT 大小写、exec 与 maint 的边界。

### 升级后仍需在副机做的一步（配置，不是代码）
`agentAllowlist` 必须至少有一条能匹配的条目（远程桥与 worker 都认这个配置）。最小可用写法：

```yaml
worker:
  agentAllowlist:
    - id: any
      matchAll: true
```

写完要重启副机 DSH 才生效（配置在插件启动时归一化）。
## v2.7.1 — 2026-11-20（修派工弹窗白屏 React #130 + 恢复派工选模型 + 渲染兜底；服务端零改动）

### 修复：派工弹窗白屏（React #130，v2.1.0 起就带着的括号错位）

- **根因**：派工弹窗模型区的外层 return h( 后面直接跟了内层 h(，外层 h 的「节点类型」收到的是
  **一个 React 元素对象**（#130 ... args[]=object）；「类型」行被挤成 props、「模型」行的
  'div', {style} 掉成普通对象 child。该分支仅在副机上报模型清单（pool.length > 0）时进入，
  v2.1.0 之后长期休眠，机器开始上报模型后首次暴露 ⇒ 点「派工」整槽白屏。
- 修法：补回外层 h('div', null, …)，并给模型行补回缺失的 h( 与右括号。
- v2.6.29 同代码同缺陷（回退验证过）⇒ 2.7.0 不是回归来源，但 2.7.0 是首个必然触发的版本。

### 修复：模型选择静默消失 → 恒渲染 + 自动档按机器分组

- 以前「没有交集也没有团队默认」时整行 return null 消失，表现就是「派工直接派出去、没法选本地/云模型」。
  现在**恒渲染**：无数据给置灰占位「该机器未上报模型清单（跟随默认）」。
- 「自动」档先列在线副机**交集**（按 location 分 云端 · 按量计费 / 局域网 · 免费 / 本机 · 免费 / 其他），
  再追加**各机专属模型**并按机器分组（<机器名> · 专属），选某台机器的本地模型无需先切机器。
- 交集项显示名取上报里的 name（以前只剩 provider/model 原串）。

### 新增：面板渲染兜底 PanelSafe + window.__dsbCrash

- slots.register('main', …) 改注册 PanelSafe：面板渲染抛错时在槽内降级成占位
  （「调度台渲染出错（已降级，未整槽白屏）」+ 消息 + window.__dsbCrash 提示），
  不再把异常抛给宿主 slot 错误边界。用函数包装器而非 class 边界（冒烟假 React 不支持 class 组件）。

### 新增：asText() 文本归一（防 React #31）

- 接口/状态来的 error、workerErr、t.note、s.why、f.error、diffRes.error/note 等
  统一经 asText() 转字符串再进渲染树，服务端原样透传对象时不再炸 #31。

### 测试：冒烟升级为严格模式（29 项）

- 假 React.createElement 严格校验：type 只接受 string/function/symbol（否则抛 #130 等价错误）、
  child 不接受普通对象（否则抛 #31 等价错误）。
- 新增派工弹窗用例：注入 ask=true + summary.nodeModels（worker-1/worker-3 真实形态）+ defaultModel，
  断言不抛错、模型行存在、本地与云模型都能渲出、团队默认提示可见。
- 新增负向用例：把历史缺陷形态 h(h('div', null), 'x') 喂给同一假 React，必须报 #130。

### 说明

- 服务端零改动，/api/board/ui/* 协议不变；升级后请重启 DSH。
- npm 上的 2.7.0 已 deprecate（点派工会白屏），请用 2.7.1。
## v2.7.0 — 2026-11-20（安全默认收口 + 维护写通道可用 + 面板余量；本版有 4 条行为变更）

> 从 v2.6.x 升上来的机器请先读 README「v2.7.0 起的行为变更」。本版不改协议，但改默认值。

- **P-1 出厂不再自动派工**：`autoDispatch` 默认 `false`。Host 调度器只在显式 `autoDispatch: true` 时启动；面板派工、人工认领、维护通道不受影响。
- **P-2 worker agent 会话收紧为只读**：`WORKER_SESSION_DENY` 10 项（`worker_control` + `board_dispatch/claim/beat/done/fail/retry/attach/say` + `sh_write`）。agent 任务需要写文件时改走 exec 白名单。读类（`worker_status`、`board_status/list/options/caps/metrics`、`sh_read/sh_list`）保留。
- **P-3 审批指纹 64 → 128 bit 并绑定 model/provider**：`promptFingerprint(goal, model, provider)`；旧 16 位记录按「只绑 goal」的旧算法前缀兼容，命中后在 `check()` 里就地升级重写；换模型/provider 需要重新审批。
- **P-4 cwd 根必配**：`execCwdRoot` / `agentCwdRoot` 未配置时任务被拒（`cwd-root-unset` / `agent-cwd-unset`）；恢复旧行为需显式 `worker.allowUnscopedCwd: true`（会持续挂警告）。
- **维护写通道可用性（U-3/U-4/U-8）**：面板 maint 派工新增 `POST /api/board/ui/config-diff` 预览（不建单 / 不写盘 / 不消耗 nonce，读本机 profile）；机器卡新增 worker 状态卡与 drain/resume（`/api/board/ui/worker-status`、`worker-control`，`agentRestrictBroken` 时 403 `agent-restrict-broken`）；新增 `scripts/remove-old-package.ps1` 清理旧 unscoped 包残留。
- **面板余量（W4）**：≤1100px 机器卡改单列纵向堆叠、容器 100%（`!important` 压 React 内联尺寸）；≤900px 隐藏任务行序号列（`dsb-col-id`），不压字号、不做横向滚动兜底。
- **doctor 三条新检查**：`hub-nodes` 探测延到 webServer 就绪（`ctx.on('ready')` / `server.on('listening')`，`getOrigin` 不可用降级为 `info` 并 3s 重试一次）；`config-restart-pending`（patch mtime 晚于进程启动 ⇒ warn）；`gate-open-presets` / `gate-match-all`（两条放宽项 warn，只提示不改行为）。
- **C 批加固（S-9/S-11/S-14/S-5/C-17）**：见上三条 P 项与 S-11（`HARD_MAX_PROMPT_CHARS = 256 KiB`，归一化前拒）、S-14（tar 逐段拦中段盘符与 UNC 变体）、C-17（`formatNumber()` 统一数字格式，`'020'` / `1e999` 直接 invalid）。
- **审计收口**：`docs/review/findings.json` 的 `open` 清零（fixed / mitigated / documented 三类，mitigated 与 documented 各附复验命令）。
- **测试与打包**：门禁 **448** 测试全绿、pack-check **105 文件**；`prep-upgrade-270.ps1/.cmd` 已生成（`$Expect='2.7.0'`，cmd 为 CRLF/ASCII）。
- **发版前复审修正（盘古 P0/P1/P2）**：
  - P0：补 `scripts/enable-maint-write.ps1` + `.cmd`。README 与面板错误提示引用的信任锚脚本此前不存在，外部用户无法开启维护写通道；脚本自动找 profile、只补缺失/不匹配的 `worker:` 子键（`maintenanceWriteEnabled` / `maintenanceOutDir` / `maintenancePkgDir` / `maintAuthPublicKeys` / 可选 `maintenanceAllowRestart`），写前备份、写后复核、失败回滚、幂等；DSH 在跑时默认拒绝写。
  - P1：`config-diff` 预览在多机场景读的是 Host 的 `cordis.patch.yml`，实际写的是目标副机；现按目标机器判定，远程目标返回 `remote:true` + `note`，面板展示说明而不是可能误导的 diff。
  - P2：`docs/operator-playbook.md` 基线升到 v2.7.0，新增「3.4 维护写通道」（keygen → 副机 enable-maint-write → 签票 → 派工 + 已知边界）；README 与面板提示改指真实脚本路径。
  - P1（二次复审）：`scripts/enable-maint-write.ps1` 遇到内联空 map（`worker: {}`）会把子键插到该行之后、写后复核又误判通过，标准 YAML 解析失败会让 DSH 起不来；现改为先把 `worker: {}` 展开成 `worker:` 空块再插键，写后复核加「worker 行仍是 `{}` 就判失败并回滚」；新增 `test/worker/enable-maint-write-script.test.mjs`（3 条，真跑 pwsh：内联空 map 展开、既有子块补键且幂等、缺 worker 块干净失败；无 pwsh 环境自动 skip），已进 pack-check required。
  - 门禁：**448** 测试全绿、pack-check **105 文件**。
## v2.6.29 — 2026-11-20（A2 批 17 条：UI 写路由闸、有界映射、可中断退避、URL 规范化）

- **A2a（9 条·用户/配置面）**：`U-1` 包内 `cordis.patch.yml` 的 `worker:` 子块补 `maintenanceEnabled` / `maintenanceOutDir`（与 README 对齐，照模板写不再丢键）；`U-2` `detectMachine` 补 `DESKTOP2` 前缀并把未知主机名统一小写返回（**这是副机永远 idle 的根因之一**：板子按小写归一，大写主机名对不上）；`U-5` 找 team 块的正则容忍可选引号与行尾注释（`- id: 'team'` / `- id: team # 注释` 不再报「未找到」）；`U-6` 签发票据时校验 `verb ∈ upgrade/config-set/restart`（错 verb 不再等副机才 `maint-verb-unknown`）；`U-7` keygen 私钥写盘 `mode 0o600` + chmod 兜底；`U-9` `sign --payload` 读文件/JSON 解析失败给友好提示并 `return 2`（不抛栈迹）；`U-10` `maskText` 打码阈值 6 → 1（4 位测试 token 不再原样泄露）；`S-15` `UI_WRITE_PATHS` 从 3 条补到 16 条（写型路由的 GET 被 uiGuard 以 `method` 提前 403，`ui-guard-smoke` 同步改 `403 || 405`）；`S-17` instanceId 随机后缀 `randomBytes(2) → (4)`。
- **A2b（8 条·正确性边界）**：`C-3` `agentAllowlist` 的校验与归一化统一口径（缺 id 允许，归一化补 `allow-<序号>`）；`C-5` `agentToSession` 改有界 Map（256 条，LRU 淘汰，长跑不再泄漏）；`C-11` `dryRun` 严格判 boolean（`0`/`'false'` 返回 `maint-config-invalid`，不再静默当 dry-run；缺省仍 fail-safe 不写盘）；`C-14` `resolveCwd` 越界判定改按路径段（`..foo` 目录不再被误拒）；`C-15` 无根告警标志从模块级 `let` 移进实例闭包（多实例各告警一次）；`C-16` `markWithRetry` 退避改可中断 sleep（每 100ms 查 stopped），`stop()` 先 abort 再 flush 待回写（3 秒兜底）；`C-20` `joinUrl` 改用 `new URL` 规范化（支持 baseUrl 带路径前缀/尾斜杠/查询串）；`C-21` `mark` 的 `result` 裁剪为 `ok/expected/actual/reasons` + 4 KiB 上限并标 `truncated`。
- **复核补丁（主控）**：`joinUrl` 空 `baseUrl` 保持旧行为（返回以 `/` 开头的 path，不抛 `Invalid URL`——未配 boardUrl 时由调用方给「未配置」错误）；新测试文件 CRLF 归一化为 LF。
- **测试**：新增 `test/worker/ui-write-paths.test.mjs`(2)；11 个既有测试文件补 34 条用例；`npm test` **424/424**。
- 本批同样由 IDE agent（码道 CodeArts Agent / OpenPangu-2.1-Pro）在一次性副本实现、主控逐条复核合并（两批共 17 条，含 2 处参数/换行修正）。
- 门禁：check-text PASSED（122 文件）、plugcheck `tools=18 routes=25`、client-render-smoke 18/18、pack-check 99 文件 1,458,126 B。
- 版本同步 2.6.29。
## v2.6.28 — 2026-11-20（A1 批 18 条：盘古审计 P2/P3 高值项落地）

- **命令与网络面（10 条）**：`S-1` 提示词闸门的 base64 检测改用归一化文本（零宽分隔不再漏检）；`S-2` `normalizePrompt` 补行首 `.\` 折叠（`.\dsh\profiles` 不再绕过 dsh-home 规则）；`S-4` `sh_list` 改 `lstatSync`（不跟随符号链接读白名单外文件）；`S-6` 拒绝消息不再拼根目录全路径（只报条数）；`S-7` 内联脚本 64 KiB 上限（`inline-too-large`）；`S-8` agent host 错误先脱敏再进 reason；`S-10` `maskText` 先替 secret 再替家目录（secret 含家目录子串时不再漏）；`S-13` restart 的 `dshExePath` 走 PowerShell 单引号加倍转义（**复核后改成转义而非黑名单**——黑名单会误伤中文用户名路径）；`S-16` `readTextCapped` 的无 `getReader` 回退也走流式限长；`S-18` 板子对 `mode=maint` 的 goal 不做 `_txt` 脱敏（写 payload 含 token 类子串时 hash 不再被改坏）。
- **正确性（8 条）**：`C-1` 绝对路径判定统一到 `config.isAbsolutePath`；`C-2` claim 遇到非 409/400/404 时累加失败并返回 `backoffMs`；`C-8` 文件锁 stale 判定加 pid 探活（`EPERM` 按存活处理），进程挂起不再被误抢；`C-9` 锁失败返回值加 `kind` 区分 `lock-error`/`fn-error`/`lock-timeout`；`C-10` 子进程已退出时 timer 回调直接返回（不再记超时）；`C-12` **复核后保留** `maintAuthKeyFile`——它是 `ensureMaintKeyPair()` 的读取点，不是死键，并加测试钉住；`C-13` `passEnv` 补归一化并接进 `buildChildEnv`；`C-18` 审批前校验任务 `mode=agent` 且仍在 `queued`。
- **测试**：新增 `test/worker/shell.test.mjs`(61) 与 `test/worker/state-file.test.mjs`(73)，另有 10 个既有测试文件补用例；`npm test` **390/390**。
- 本批由 IDE agent（码道 CodeArts Agent / OpenPangu-2.1-Pro）在一次性副本实现、主控逐条复核合并：改了 2 处判断（C-12 保留、S-13 改转义）、补了 3 条断言。
- 门禁：check-text PASSED（121 文件）、plugcheck `tools=18 routes=25`、client-render-smoke 18/18、pack-check 98 文件 1,447,956 B。
- 版本同步 2.6.28。
## v2.6.27 — 2026-11-20（盘古全量审计修复批：3 个 P0 + 安全/正确性 P1）

- **P0 面板维护通道可达**：派工弹窗新增「类型」选择（agent / exec / maint）与票据输入框，
  `/api/board/ui/create` 接受并透传 `maint_ticket`（以前面板用户永远打不出写动词，
  `window.__dsbTaskMode` 只有读取点没有写入点）。
- **P0 额度退还 fail-closed**：`agent-budget.refund()` 抢锁失败不再无锁回写（会把 used 写回旧值）。
- **P0 upgrade 回滚**：回滚条件原本恒假（pkgDir 刚 mkdir 过），安装失败会留下半装目录；
  现在有备份就整目录还原，没备份就清掉半装目录。
- **安全 P1 一批**：exec/agent 的 note 上板前统一走 `maskText`（stderr 尾部 / 回答原文 /
  hostError 以前原样进看板）；`sh_run` 与 exec 的环境变量过滤补 `access_key`/`*_KEY`；
  `recordNonce` 加跨进程锁且读写失败不再当「没用过」（fail-closed 按重放拒）；
  私钥文件权限不改历史 0600 就修回来；solo 板出站文本全量 redact；
  `execCwdRoot`/`agentCwdRoot` 未配时默认拒（`allowUnscopedCwd: true` 显式恢复旧行为）。
- **正确性 P1/P2**：beat 409 holder 冲突立即中止（原来要等 90s 双执行窗口）；`resume()`
  能真的重启主循环；Node 24 下超时不再被误判成"请求失败"；`bool(NaN)` 不再返 true；
  tar 目录条目也计入条目上限；restart 动词补上 `spawnImpl`（此前恒 `maint-spawn-failed`）。
- 文档与提示：README 去掉本机开发路径、写动词与票据流程说明；失败提示补 8 类闸门 reason；
  playbook 基线更新到 2.6.27。测试 368 条全绿（新增 refund fail-closed、note 脱敏、
  cwd fail-closed、面板 maint 入口 4 条渲染断言）。

版本同步 2.6.27
## v2.6.26 — 2026-11-19（写通道真正可用：归一化层补键 + 公钥路由）

- **修 v2.6.20 的真 bug**：\
ormalizeConfig()\ 从未读取 \maintenanceWriteEnabled\ / \maintenanceAllowRestart\ / \maintenancePkgDir\ / \maintAuthPublicKeys\ / \dshExePath\ / \maintAuthKeyFile\，于是 \
unWrite()\ 里 \config.maintenanceWriteEnabled !== true\ 永远成立 —— 写动词在任何配置下都返回 \maint-write-disabled\。单测直接构造 config 对象，所以一直没暴露；真机票据派工才把它打出来。现补 \strList()\ 与六个键（公钥支持数组/扁平字符串，脏值丢弃），并加 3 条回归测试。
- **新增只读路由 \GET /api/board/ui/maint-key\**：返回本机签名公钥 + 指纹 + 密钥文件路径；密钥文件缺省 \~/.dsh/maint/maint-key.json\，可用 \worker.maintAuthKeyFile\ 或 \DSH_MAINT_KEY_FILE\ 覆盖；首次访问惰性生成（ed25519，私钥 0600 落本机，公钥公开无害）。为「装包时一次性信任指纹」铺路（副机不再需要单独跑脚本）。
- 测试 362 → 365（+3 配置回归）。

版本同步 2.6.26
## v2.6.25 — 2026-11-19（agent 回答落到看板 note）

- **改**：agent 任务成功时，note 在 `text=Nch` 之外再带 `answer="…"`（单行化、截 160 字、
  走既有的 note 脱敏），看板上直接能读到回答，不用再去翻会话缓存。
- 2.6.24 起 worker-1 真机复测：`done`、`text=1ch`（2+3 → 5）、`dur≈3.4s`、`budget 9/20`。
- 版本同步 2.6.25。
## v2.6.24 — 2026-11-19（agent 取文本：补 data.message.content 真实形状）

- **修**：2.6.23 的诊断把真实形状打出来了 —— `assistant/message` 的文本块在
  `data.message.content`，而 `textFromEvent()` 只看了 `data.blocks` / `message.content`。
  现在按候选列表逐层找：`blocks` → `message.content` → `content` → `data.blocks` →
  `data.content` → `data.message.content` → `data.message.blocks`，取第一个非空 text 块。
- **测试**：`textFromEvent` 导出以便单测；新增 3 条（真实形状取到 5、只有 reasoning 块返回空、
  老形状 blocks 仍兼容）。
- 版本同步 2.6.24。
## v2.6.23 — 2026-11-19（agent 取文本兜底 + 更细诊断）

- **修**：`assistant/message` 之外还有 `assistant/chunk`/`assistant/attempt` 等事件，文本块可能挂在
  `data.message.content` / `data.blocks` / `content` 上。`finalText()` 现在先按 `assistant/message` 找，
  找不到就**倒序扫所有非 user 事件**捞 text 块（避免把投进去的任务书当成回答）。
- **诊断**：空文本时写两行日志 —— 事件类型分布（最多 6 类）+ 最后一条 assistant 事件的
  `blockTypes`/`keys`，一眼能看出「是不是只有 reasoning 块 / 是不是 tool-call」。
- 版本同步 2.6.23。
## v2.6.22 — 2026-11-19（agent 排障：错误事件归位 + 空文本诊断）

- **修**：`agent/error` 事件可能只带 `agent.id`（与 `sessionId` 不同）。旧逻辑只认 `worker-` 前缀的 id，
  这类错误会被整条丢弃 —— 症状正是「任务 done、`text=0ch`、查不到原因」。现在 `start()` 会把
  `agent.id` / `session.id` 登记成到 `sessionId` 的映射，错误按映射回填。
- **诊断**：`finalText()` 取不到文本时写一条 `agent 无文本：session=yes/no events=N [类型×次数]` 到插件日志
  （维护通道 `logs` 可见），不再只能靠猜。
- **诊断**：被丢弃的 `agent/error` 也记一条 warn（60 秒节流），能看出是不是「别的会话在报错」。
- 单测：新增「错误事件只带 agent.id 也要归到本会话」用例。359 全绿。
- 版本同步 2.6.22。
## v2.6.21 — 2026-11-19（agent 派工真机打通：followup 必须是完整 UserMessage）

- **修**：`agentLoop` 的 `followup()` 收的是 DSH 的 UserMessage 实例（`{ id, role:'user', content, source }`，
  等价 `createUserMessage()` = `deepFreeze(structuredClone({...input, id, role}))`）。此前我们只传
  `{ content, source }`：inbox 收下了消息、但不进 driver —— 真机症状是**会话 2.5 秒就结束、没有任何模型请求、
  `text=0ch`、也不报错**（worker-1 `bd-d-61924adc`/`bd-e-3be6293a` 两次复现，`budget` 各涨 1、`dur≈2.6s`）。
- **补**：`agent-runner.test.mjs` 把「投递必须是完整 UserMessage（role/id/content/source）」钉成断言，
  以后谁把消息体改回裸对象，单测先红。
- **排障沉淀**：正常一次 agent 调用应当是「秒级建会话 + 数秒到数十秒模型往返 + 有 text」；
  **2~3 秒完成且 text 为空 = 消息根本没进队列**，不要再往 provider/网络方向查。
- 版本同步 2.6.21。
# 变更日志
## v2.6.20 — 2026-11-19（维护写通道 A2：三个写动词 + 板子独立票据字段）

- **写动词落地**：`lib/worker/maint-verbs.js` 实现 `upgrade` / `config-set` / `restart` 三个动词的「检查 + 执行」层；`maintenance.js` 的 `runWrite` 负责闸门顺序（写开关 → 实现接线 → 票据九步校验 → **先落 nonce 再执行** → 摘要回板），票据/sig/nonce 不进 note、result 或落盘 payload。
- **票据走板子独立字段**：板子 `goal` 有 300 字上限，而一张 base64url 票据 430~450 字，塞进 goal 必然被截断成坏票。`tools/board_server.py` 新增 `maint_ticket` 字段（只允许 `mode=maint`、base64url 16~900 字符，**刻意不走 `_txt()` 脱敏**，否则长 base64 会被换成 `<redacted>` 把签名废掉）；插件 `board_dispatch` 新增 `ticket` 参数，副机 `task-spec` 把 `maint_ticket` 拼回「payload + 末行 ticket=」，三处同一套拼法。
- **升级包解包自带实现**：Node 没有内置 `node:tar`，契约又禁止依赖与 spawn，因此新增 `lib/worker/tar.js`（ustar 子集）。安全边界：拒绝绝对路径 / `..` / NUL、只收普通文件与目录（符号链接、硬链接、设备节点直接失败）、校验和、条目数与总字节上限；配 6 条回归测试（伪造符号链接与损坏头都要被拒）。
- **集成修正**：`createMaintVerbs` 的 `profileDir` / `pkgDir` 同时接受显式参数与配置字段（只认 opts 会让调用方按契约从 config 取时退化成相对路径 —— 实测会把仓库自己的 `cordis.patch.yml` 改掉）；`upgrade` 在 `maintenancePkgDir` 不存在时明确报 `maint-pkg-missing`，不再拖到读包文件才 ENOENT。
- **重派保护**：`board_retry` 遇到维护写动词（upgrade/config-set/restart）直接挡下并指向「重新签发票据」，不再等副机报 `maint-ticket-invalid`；只读动词不受影响。
- **测试**：新增 `test/worker/maint-verbs.test.mjs`（38 条，含「CLI 签发 → runner 消费 → 真写 config-set」端到端）、`test/worker/tar.test.mjs`（6 条）、`test/worker/task-spec.test.mjs` 增 4 条（票据拼回、尾空白还原、缺票据报错、只读回归）。全套 **358 条全绿**，pack-check 95 文件 / 1,423,583 B。

版本同步 2.6.20
## v2.6.19 — 2026-11-18（盘古审计四条：预算计数跨进程丢失、票据 nonce/版本校验、响应上限补两处、tmp 名带 pid）

- **修 P1：agent 每日预算的计数会丢**。`lib/worker/agent-budget.js` 的 `consume()` 是 read → 判 → write 三步，没有跨进程互斥；同机多实例（主控 + 副机 worker 同 stateDir、或两个 worker 进程）并发时会同时读到 `used=18`、各写 `19`，实际应到 `20` —— 连投任务能在额度打满后继续超发。现在整段用 `state-file.mjs` 的 `withFileLock` 包住，**抢不到锁 fail-closed**（本次不放行、不写盘，`error` 说明 busy/stale-lock-*）；`refund()` 同样包锁，失败退回无锁 apply 并 warn。注入 `fsImpl` 的测试路径不加锁。
- **修 P1：`checkTicket` 不校验 nonce 长度**。`MIN_NONCE_LEN=16` 早先只定义没使用，1 个字符的 nonce 也能签也能过 —— 重放窗口被人为放大。现在步骤 7 校验 `< MIN_NONCE_LEN` → `maint-ticket-invalid`。
- **修 P2：`checkTicket` 成功时把整张票据（含 `sig`）回给调用方**。A2 接力时很容易顺手写进 note/result/日志，等于把凭据留痕；现在只回 `{ ok, status, reason, nonce }`。
- **修 P2：`lib/index.js` 的 remote-agent 响应无上限**。`remoteUi()` 里 `res.json()` 未设限，本机 remote-agent 回超大正文同样能 OOM；改走与看板同一套 `readTextCapped()`（非 JSON 仍按 null，超限报「响应过大」）。
- **修 P2：能力探测的 stderr 无上限**。`runWorkloadProbe` 只给 stdout 加了 4 MiB、stderr 没有；现在两边都有上限并 kill。
- **修 P3：票据版本没校验**。签名正确但 `v` 不是当前版本的票据（未来 v2 / 旧票据）现在在验签之后显式拒绝（`maint-ticket-invalid`）；篡改 `v` 仍是 `maint-ticket-badsig`，语义不变。
- **修 P3：两个 tmp 文件名不带 pid**。`agent-approval.js` 与 `solo-board.mjs` 的 `*.tmp` 在并发写同一 stateDir 时会互相覆盖，改成 `<file>.<pid>.tmp`。
- **测试**：新增 `test/worker/agent-budget.test.mjs` 7 条（进程内计数、双实例共享 stateDir、refund 不负数、UTC 跨日、**锁被占时 fail-closed 且不写盘**、默认常量）；`maint-ticket.test.mjs` 33 → 35 条（短 nonce、签名正确但 v 不符、ok 结果不含 sig）。
- 门禁：`check-text` / `plugcheck` / `client-render-smoke` / `npm test`（**280 条**）/ `pack-check` 全绿。
- 版本同步 2.6.19。## v2.6.18 — 2026-11-18（家目录脱敏补正斜杠/file URL + 数字与 key 名边角 + 手册纠错）

- **修 P1：家目录只匹配反斜杠形态**。`maskText` 以前只替换 `C:\Users\X`；`C:/Users/X`（Node ESM 栈、部分工具输出就是这种）与 `file:///C:/Users/X` 都会原样漏出去，而 `exec-runner` 会把子进程 `stderrTail` 拼进 note、`worker.js` 用 `home: os.homedir()` 打码 —— 有生产路径。现在三种形态都替换，并加边界守卫（home 是 `C:\Users\Al` 时不吃掉 `C:\Users\Alice`）。
- **修 P2：key 名里的秘密漏打码**。JSON 序列化会把反斜杠/引号转义，外层 `maskText` 看到的是转义后的文本，原始串匹配不上；现在 `maskText` 同时替换 secret 的 JSON 转义形态，测试补了带 `\` 与 `"` 的 key。
- **修 P2：数字形态的秘密会把 JSON 打坏**。数字 `123456789` 作值再按全文替换会得到 `{"pin":***}`（非法 JSON）；改为在 replacer 里就地打码成字符串。
- **修 P2：日志兜底可能二次抛错**。序列化失败且对象自定义 `toString` 也抛错时，`log.info` 会抛；现在落 `[unserializable extra]`。
- **替换顺序**：secret 从长到短替换，重叠 secret 不再留 `***789` 后缀残渣；纯空白 secret 直接忽略。
- **手册纠错（`docs/operator-playbook.md`）**：exec 原因表补 `empty`、注明 `not-allowlisted` 在运行期 note 里显示为 `approval-required`；403 的 `why` 补全 `host/origin/header/content-type/method` 五种；`worker_control` 没有 `requeue`（打回用 `board_retry` 或看板 UI）；maint `config` 是白名单重建、token 键根本不出现；白名单是目录边界匹配而非朴素前缀；claim 阶段 note 只有 preamble；基线版本同步到 2.6.18。
- **测试**：`test/worker/log.test.mjs` 16 → 26 条（正斜杠/file URL/前缀边界/secret 长度边界/重叠/空白/转义 key/数字/toString 兜底）。版本同步 2.6.18。
## v2.6.17 — 2026-11-18（看板 token 不跟 302 走 + 响应正文上限 + 票据模块）

- **修 P1：token 会跟着 302 跑到别的域**。两处看板 fetch（`lib/index.js` 的 `call()` 与 `lib/worker/transport/http.js` 的 `request()`）都没传 `redirect`，Node/undici 只剥 `Authorization`/`Cookie`，自定义的 `x-board-token` 会原样跟到重定向目标 —— 被劫持/被替换的看板回一个 302 就能拿到看板全权凭据（独立审计用两个 loopback server 实测复现）。现在两处都显式 `redirect: 'error'`。
- **修 P1：响应正文无上限**。`res.text()` 以前不设限，恶意看板回 200 + 80 MiB 正文就能把副机内存打满。新增 `readTextCapped()`（按流读、不信 `content-length`、超限即取消并报「响应过大」），上限 8 MiB（正常快照几百 KB）。
- **新增 `lib/worker/maint-ticket.js`（A1，尚未接线）**：一次性写授权的票据校验模块 —— ed25519 签名覆盖 8 个字段、9 步校验序（配置关 → 票据形态 → 公钥 → 签名 → 机器 → 时间窗 → 重放 → payload 哈希），已用 nonce 集合落盘（FIFO 上限 1000），reason 常量与任务书约定一致。`test/worker/maint-ticket.test.mjs` 33 条（签名/篡改/过期/重放/payload/顺序/FIFO）。动词接线（A2）下个版本做，本版只入库。
- **`test/worker/transport.test.mjs` 补 3 条回归**：`redirect:'error'` 生效、声明超限、流式超限。
- 门禁：`check-text` / `plugcheck` / `client-render-smoke` / `npm test`（261 条）/ `pack-check` 全绿。
- 版本同步 2.6.17。

## v2.6.16 — 2026-11-18（日志脱敏漏掉 extra 里的路径 + 运维手册）

- **修一个真泄露：`extra` 里的路径从来没被打过码**。`createLogger` 以前是「先 `JSON.stringify(extra)` 再 `maskText`」，而 JSON 会把 Windows 路径的反斜杠转义成 `\\` —— 家目录 `C:\Users\<你>` 在序列化文本里变成 `C:\\Users\\<你>`，跟待替换的模式对不上，于是 **extra 字段里的用户名路径原样进日志、进而进共享看板**（note/日志是同一条通道）。现在改成「序列化时用 replacer 对每个字符串先打码、序列化后再兜一层」（key 名里出现秘密也挡）；Date / Buffer / toJSON 的语义不变（replacer 只动字符串），循环引用与 BigInt 不再让 logger 抛错（catch 兜底成 `String(extra)` 再打码）。
- **`lib/worker/log.js` 从零测试到 16 条**（新增 `test/worker/log.test.mjs`）：secret 打码与短 secret 不误伤、家目录大小写不敏感、正则元字符转义、环形缓冲上限、level 过滤、`child()` 前缀共用缓冲、`tail()` 时间来自注入的 `now()`、sink 抛错不影响主循环、**extra 路径打码（本次修复的回归用例）**、Date 仍序列化成 ISO。脱敏写错的后果是「看板上出现别人的路径」，以前这个模块一条测试都没有。
- **新增 `docs/operator-playbook.md`（运维手册）**：三角色最小配置、`file:` 依赖「改了仓库不生效」的部署真相与 doctor 自检、exec/agent/maint 三张错误码表（reason 直接照代码抄）、五类常见故障、安全边界（`sh_run` 不是沙箱 / `agent` 不是沙箱 / 白名单别写成盘根 / token 只在 header）、回滚四步、发版自检。同时把它加进 `package.json` 的 `files`。
- 门禁：`check-text` / `plugcheck` / `client-render-smoke` / `npm test`（225 条）/ `pack-check` 全绿。
- 版本同步 2.6.16。

## v2.6.15 — 2026-11-18（14 寸屏头部收容：三组各占一行、窄屏让位）

- **头部从「一串 flex 子元素平铺」改成三组语义容器**：`dsb-brand`（标题 + 版本 pill + 副标题）、`dsb-meta`（待办/进行/完成/打回 四个计数 pill）、`dsb-acts`（更新 pill + 9 个操作按钮，`margin-left:auto` 靠右）。DOM 顺序不变、按钮一个不少（smoke 里数着 9 个），只是把「该整体换行的东西」包成组，窄栏时按组折行，而不是每个按钮各自乱折。
- **两档窄屏收容**（纯 CSS，没有媒体查询之外的运行时逻辑）：
  - `≤1240px`：头部 padding 与按钮/pill 内边距收紧，行间距压到 6px——14 寸屏（125–150% 缩放下 CSS 宽度约 850–1150px）常见的第一档；
  - `≤980px`：副标题「dsh-job-board · N 台副机在线」让位隐藏（信息不丢：`title` 里仍在），操作组整行右对齐到第二行，品牌行独占第一行并可被压缩省略。
- **`dsb-sub` 用 ellipsis 收尾**：副标题在中等宽度下先省略、不挤版本 pill；版本 pill 用 `tabular-nums` + `nowrap` 保持稳定宽度，避免刷新时抖动。
- **smoke 覆盖收容前提**（`scripts/client-render-smoke.mjs` 10 → 14 项）：断言标题与版本 pill 同处 `dsb-brand`、四个计数 pill 同处 `dsb-meta`、9 个按钮都在 header 内的 `dsb-acts`、两条媒体查询与 `dsb-sub` 让位规则存在——以后谁把这层结构拆了会当场卡 gate。
- 版本同步 2.6.15。

## v2.6.14 — 2026-11-18（agent 派工的路障：补 inject agentLoop/sessions）

- **组合包补丁的 inject 补齐 agent 侧服务**：`cordis.patch.yml` 的插入行从 `['webServer', 'tools']` 改成 `['webServer', 'tools', 'agentLoop', 'sessions']`。`workerMode: 'on'` 且 `agentEnabled: true` 时 `lib/worker/index.js:117-127` 会建 `createDshAgentHost()`，而它要读 `ctx.agentLoop` / `ctx.sessions`（`lib/worker/agent-runner.js` 的 `readService`）；cordis 的规则是「行上没有声明 inject 就不能访问该服务（`cannot get property … without inject`）」，readService 的 try/catch 会把它变成 `null` ⇒ v2.6.13 及以前**副机即使把 `agentEnabled` / `agentPreset` / `agentCwdRoot` / `agentAllowlist` 全配齐，任务仍以 `reason=agent-unavailable` 被拦**（note：「agentLoop.createAgent 不可用 …」），看起来像配置写错，实际是补丁少声明两个服务。多声明的两个只在 agent 分支被访问，host 角色（不跑 worker）下无害，且本行会等这些服务就绪再激活（agentLoop / sessions 都是 DSH 核心服务）。agent 的 ctx 还继承本行的依赖声明，所以 `tools` 也必须留着。
- **新增 `test/worker/patch.test.mjs`**：断言插入行 inject 至少含 `webServer/tools/agentLoop/sessions`、`id: team` 与包名正确、默认仍是「只看板不执行」（`workerMode: 'off'` / `agentEnabled: false` / `approvalMode: manual`）——以后谁把 inject 收窄会当场卡 gate。
- 版本同步 2.6.14。

## v2.6.13 — 2026-11-18（面板常显版本号 + 三处小瑕疵）

- **面板标题旁常显版本 pill（handoff 待办 1，「UI 显示插件版本号」）**：`插件 v2.6.13`。以前版本号只在「自检横幅」里出现，而横幅的渲染条件是 `doctorIssues.length || doctor.ok === false`，`doctorIssues` 只收 `warn`/`error`（`info` 不算）⇒ doctor 全绿时**用户在任何界面都看不到自己在跑哪个版本**（这件事被问过 4 次）。现在：
  - 标题「多机调度台」右边常显版本 pill，doctor 已返回用 `doctor.version`，未返回/doctor 挂了用 `CLIENT_VERSION` 兜底；
  - 磁盘版本 ≠ 运行版本 ⇒ 追加黄色 `→ 磁盘 vX`（提示重启 DSH 后生效）；有新版 ⇒ 追加蓝色 `↑ vX`；
  - hover 汇总 `version / installedVersion / latestVersion / role`，点一下立刻重拉 doctor（不必等 30 秒轮询，也不用按「刷新」把整块面板重刷）。
- **版本号单一来源**：新增 `lib/worker/version.js`（`export const VERSION`），`lib/worker/index.js` 原样 re-export（对外 API 与 `worker_status` 输出不变）；`lib/worker/transport/http.js` 的默认 UA 改成 `dsh-job-board/${VERSION}`，不再写死 `'dsh-job-board/2.6.12'`（此前发版漏改会让远端看到的 UA 停在旧版本）。
- **空快照不再算成功**：`createHttpTransport().snapshot()` 在 204/空正文时拿到 `data = null`，而 `request()` 的 `ok` 只看 `data.ok === false` ⇒ 主循环会把「没有任何任务」当正常、无休止空转。现在正文不是 JSON 对象即 `ok:false`（error 为「看板快照为空（响应正文不是 JSON 对象）」），主循环照常走 backoff；`tasks` 仍允许数组或 map（`taskList` 两种都吃，不动既有契约）。
- **去掉 `timer.unref()`**：独立进程里只有这一条请求在飞时，unref 的超时兜底不参与保活，可能在响应落地前被事件循环丢掉；timer 仍在 `finally` 里 clear，不会泄漏。
- **门禁**：`scripts/plugcheck.mjs` 新增「三处版本号一致」断言（`package.json` / `lib/worker/version.js` / `lib/client.js` 的 `CLIENT_VERSION`），发版漏改会卡 gate；`test/worker/transport.test.mjs` 新增「204 空正文判失败」与「默认 UA 带版本」两例。
- 版本同步 2.6.13（worker VERSION / UA / 面板 CLIENT_VERSION）。

## v2.6.12 — 2026-11-17（含发布前独立安全审计的加固）

维护通道（handoff A 项的根因修复）+ 通信层抽出 + 一个真 bug。

**发布前安全审计（独立子 agent，只读复核，跑了两轮）：无 P0（无远程命令执行面、无 maint→exec 分流、无 token 直出）；第一轮 P1×2 + P2×5 + P3×8，第二轮只核 `git diff` 复核 P1 已关闭，另指出 3 处收尾，全部已修。**

- **审计加固 1（P1，路径穿越）**：`writePayload` 原来用 `path.join(outDir, machine)`，而 `safeName` 保留了 `.` ⇒ `machine: '..'` 能把 payload 写出 `maintenanceOutDir`（实测落到父目录）。现在 `safeName` 剥掉首尾 `[._]`、拒绝 `CON/PRN/NUL/COM1…` 保留名，并加第二道闸 `path.resolve(file).startsWith(rootPrefix)`；审计实测 15 类恶意输入（`..`/`....`/`../..`/`..\..\hack`/保留名/`C:`/任务号与动词穿越/带尾随空格）全部落在 root 内。回归测试覆盖其中「`..`、保留名、尾随点、任务号穿越、动词穿越」5 类；junction/symlink 不在覆盖内（预置软链可绕字符串判定，需本机写权限，见 `docs/issue-10/08-exec-policy.md` §43.12 残余边界）。
- **审计加固 2（P1，凭证泄漏）**：`config` 把 `boardUrl` 原样送上板子，而板子的 `redact()` 名单只有 `x-board-token|nodetoken|node_token|access_token|api_key`（`tools/board_server.py:99`）—— **裸 `?token=` 与 userinfo 都不在内** ⇒ `http://u:p@host`、`?token=xxx` 会进 board state 与面板 UI。新增 `sanitizeUrl()`：清 userinfo、按 `/(?:^|[_-])(?:token|key|secret|password|passwd|pwd|sig|signature|auth|…)(?:$|[_-])/` 打码 query 与 fragment 的值（不锚 `^…$`，所以 `x-board-token`、`X-Amz-Signature` 这类复合键名也命中）；解析不出 URL 或 `u:p@host` 被当成 scheme 时，按字面打码 `//user:pass@` 与 `k=v`；整段 fragment 是高熵裸票据时置 `#***`；**没有凭证要脱敏时原样返回**（不把 `http://h:8965` 规范成带斜杠的形式，免得和本机配置对不上）。
- **审计加固 3（P2，reasons 取反）**：`config` 的 reasons 原来 `slice(-5)` 取尾部，而 `allowlist` 排在行序最前、尾部固定被 `execCwd/pwshPath/orphanPolicy/warning` 占满 ⇒ 默认配置下「为什么被拒」永远回不到板子。改成按动词取：`config`/`version`/`status` 取头部，`logs` 取尾部。
- **审计加固 4（P2，Host/worker 判据不对称）**：板子 `mode[:10]` 截断 + Python `.strip()` 不吃 BOM，而 Host 侧直接 `startsWith`、worker 侧只 `trim()` ⇒ `mode:'\uFEFFmaint'` 会被 Host 当 agent 派、worker 当维护任务读。判据抽到 `lib/dispatch-filter.js`（`normalizeTaskMode`/`isMaintMode`/`shouldAutoDispatch`，纯函数 + 单测），Host、`task-spec.js`、`worker.js` 的 `taskModeStage`、`executor.js` 的 stage 全部共用这一份，不再有第 N 份手写拷贝。
- **审计加固 5（P2）**：`resume.concat(queue)` 那一支也补上 maint 过滤（`/api/board/ui/attach` 能手工给 maint 任务写 `remote_id`，重启后会被当 agent 续派）；`board_dispatch` 的返回文案对 maint 不再谎称「派给 remote-agent」，并提示「目标机 worker 不在跑就会停在 queued」。
- **审计加固 6（P3）**：`lines` 真的是整数校验了（`[50]`/`true`/`12.7`/`0x10` 全拒，之前 `Number()` 会悄悄接受）；maint 任务书非法时 `stage` 按任务 mode 报（原来写死 `exec`，把排查引到命令策略上）；Host 的唯一动词表改为 import `MAINTENANCE_VERBS`（原来是两份硬编码）；`version` 里的 `port=` 改 `pid=`；`result.js` 里板子行号漂移修正。
- **审计加固 7（P2，二轮，功能回归）**：第二道闸在 `maintenanceOutDir` 是**盘根**时误判（`path.resolve('Z:\\')` 已自带尾分隔符，再拼一个成 `Z:\\`，任何文件都不以其开头）⇒ 配置成共享盘根时 payload **静默不落盘**。改为 `rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep`，并加了盘根回归测试。
- **审计加固 8（P3，二轮）**：Host 的 maint 预检原来只比动词名，`{"verb":"logs","lines":12.7}` 在本机放行、到副机才 `maint-spec-invalid`（白跑一趟）。现在 Host 直接调副机同一个 `parseMaintenanceGoal`，校验只有一份。
- **审计加固 9（P3，二轮）**：二轮复核指出 `sanitizeUrl` 漏 fragment、复合键名、非 URL 串里的 userinfo 三种形态，已按「加固 2」的最终形态补齐，并加回归测试（fragment 带 `access_token`、`x-board-token`/`board_token`/`X-Amz-Signature`/`X-Amz-Security-Token`、`u:hunter2@host`、`//u:p@host`、裸票据 hash，以及「普通 hash 与无凭证地址必须原样」）。
- **审计加固 10（P2/P3，三轮）**：三轮复核确认前两处已关闭，`sanitizeUrl` 还漏四类**非 `k=v` 形态**，已补齐：`;` 分隔（`?a=1;token=x`，WHATWG 当它是 `a` 的值）、百分号编码的等号（`?token%3Dxxx`）、空格/`+` 分隔的键名（`?access%20token=`）、fragment 里的 JSON（`#{"token":"j1"}`）。做法是解析之外再走一次整串字面清扫（键名先把 `%20`/`+`/空格归一成 `_` 再判凭证；JSON 用 `"key": "value"` 规则；`%3D` 后整段打码）——**过度打码可接受，漏不可接受**，非凭证参数（`machine=worker-3`）与无凭证地址仍原样。同一轮还补了三处：面板 `POST /api/board/ui/create` 也过 `parseMaintenanceGoal`（原来只有 `board_dispatch` 过，面板建 `mode=maint` + 坏 goal 要到副机才 blocked）、`task-spec.js` 的 mode 归一化改 import `normalizeTaskMode`（此前是手写第 4 份拷贝，声明与实现不符）、`writePayload` 的 `artifact` 回 `path.resolve(file)`（`outDir` 带 `..` 时不再像相对路径）。
- **审计加固 11（P3，四轮）**：三轮把 `maskLoose` 从「任何 `k=v` 都打」改成「键名命中才打」时带来一处回退 —— fragment 与「解析不了的整串」里**未知键名**的凭证（`#ticket=`、`#sessid=`、`#code=`、`#otp=`、`not a url ticket=…`）不再打码。现按用途分两档：fragment 与整串兜底走 `allPairs`（键名不认识也打），URL 已解析后的整串清扫保留键名门控（否则 `?machine=worker-3` 这类排障信息全糊）。同轮确认 `sanitizeUrl` 全仓唯一调用点是 `redactConfig`（只进 `config` 动词展示，不参与连接/落盘）；四轮结论：**可 push / 可 publish，无 P0/P1**，剩余项只有「boardUrl 里带百分号编码的分隔符/键名」（`%3B`、`%26`、`%253D`、NUL、`#t%6Fken=`）这一类极不自然的写法，展示层、P3。

- **新增 maintenance 只读通道**（`board_dispatch mode: 'maint'`）：goal 写 `version` / `status` / `config` / `logs`（`logs` 可带行数 1..200，JSON 形态 `{"verb":"logs","lines":80}`）。
  - 为什么：worker 一开，`dispatch:auto` 的任务被 worker 抢走，内联命令被拒 `inline-command-not-allowed`、非白名单脚本被拒 `approval-required` —— 远程排障与升级被自己的安全闸门堵死，而闸门是对的。维护通道只把「看」单独放行，执行面仍然是 0：**不 spawn 子进程、不读任意路径**，信息源只有进程内 config / 日志环形缓冲 / `worker.status()`，动词是代码里的冻结常量表。写动作（升级/重启）留给 v2.7 的签名一次性授权。
  - 板子带宽有限（note 500 / reasons 5×120）：摘要进板子，完整 payload 落 `worker.maintenanceOutDir/<machine>/<taskId>-<verb>.json`（UTF-8 无 BOM），路径写进 `artifact`。
  - `config` 动词用白名单式重建输出（`redactConfig`）：token 类键永不出现，将来加字段的失败方向是「不出现」而不是「泄漏」。
  - 新配置 `maintenanceEnabled`（默认 `true`：只读，默认关会让远程排障永远需要一次物理接触）、`maintenanceOutDir`（默认空=只回板子摘要）。
  - 板子对 `mode` 有 `mode[:10]` 截断（"maintenance" → "maintenanc"），主控与 worker 都按 `maint` 前缀认，别改成精确匹配。
  - Host 调度器**不认领** `mode` 以 `maint` 开头的任务（跳过派发队列）：否则它会被当成 agent 任务推给 remote-agent，等于让一个会话去「读版本号」。这类任务只由副机 worker 自己认领。
- **通信层抽出**：看板 HTTP 请求从 `lib/worker/board-client.js` 移到 `lib/worker/transport/http.js`，`board-client` 变成薄转发（对外导出不变，`createBoardClient` 只是 `createHttpTransport` 的别名）。行为与 v2.6.11 逐项等价，唯一有意的差异见下一条。
- **修 `ok` 判定（真 bug，v2.6.11 及其之前一直存在）**：HTTP 200 + 非 JSON 正文曾被算成 `ok:true`——`{error:'非 JSON 响应…'}` 没有 `ok` 字段，逃过了 `data.ok === false` 检查，主循环会把一个空快照当成「板子正常」。现在解析失败即 `ok:false`。
- 测试：新增 `test/worker/maintenance.test.mjs`（22 例，覆盖解析/脱敏/落盘/执行器/分流）；`test/worker/transport.test.mjs`（11 例）为假看板加了 `after` 兜底关闭 —— 断言失败会跳过测试末尾的 `close()`，监听 socket 于是握着事件循环，`npm test` 表现为**卡住**而不是失败（v2.6.11 的 gate 就卡在这一条上）。
- 版本同步 2.6.12（worker VERSION / UA）。

## v2.6.11 — 2026-11-17

外部审查（OpenPangu 2.1 Pro，v2.6.10 基线）的 P0/P2/P3 修复。

- P0-1：`do_mark` 进入终态时清掉 `holder` 与 `lease_until`；`reconcile_once` 写回终态也清 `holder`；solo 同段清理的字段名从 `leaseUntil` 修正为 `lease_until`，solo `release` 进终态同样清 holder（v2.6.10 的声明在 mark/reconcile/release 路径未完整落实，本版补齐）。
- 终态守卫：两板 `beat` 对终态任务返回 409，迟到的租约回写不再复活终态。
- `seed` 的 `created_at` 按导入序号递增，worker 排序保持 seed 顺序；claim 自动建单也补 `created_at`。
- P3：删除 `do_claim` 死变量；`do_create` / `do_seed` / solo `create` 写入 `created_at`，worker 排序不再退化为按 id。
- P2-1：`solo-board-smoke` 的 `call` 仅对 GET 请求偶发连接失败重试一次（POST 不重放），降低批量串跑时 S12 的 status=0 抖动。
- 文档：修正 v2.6.9 关于 GET 拒绝覆盖范围的措辞（3 条 guard 403 + 15 条 handler 405）；handoff 文档标注最终形态为单包双角色（v2.6.0）。
- 测试：board smoke 增加「终态 mark 清 holder/lease」断言。
- 版本同步 2.6.11（worker VERSION/UA）。
## v2.6.10 — 2026-11-16

- 面板任务按钮按终态收敛：failed/blocked 不再渲染「完成」，交付/打回对 failed 禁用并提示先重派（P3）。
- release 进入终态时清掉 holder 与 lease_until；mark 路径于 v2.6.11 补齐（CR-P3-1）。
- 版本同步 2.6.10（worker VERSION/UA）。

## v2.6.9 — 2026-11-16

外部审查（多模型合并报告，OpenPangu 2.1 Pro 的 P0）复核后的修复。

- 板子 `claim`：`cur_holder` 为空且任务处于 claimed/running 时，一律 409（不再按 machine 回退）。旧实例不带 holder 的占位无法与新实例区分，只能等租约过期转 stale；杜绝"旧独立 worker + 新单包"同机双跑。
- `solo-board.claim`：读取并落 `holder`；已有 holder 的占位必须同一 holder 才能续 claim（旧占位无 holder → 409）；`beat` 对不一致的 holder 返回 409（不带 holder 的旧客户端仍可用）。
- `solo-board` 的 mark/release/untake/beat/take 对齐 Python 板：占位已有 holder 时省略 holder 一律 409；mark/release 保留"租约过期且同机"的孤儿回收例外；终态归档的省略只允许"当前与请求状态都是终态"；claim 的 holder 比较改为严格（不再忽略大小写）。
- 终态任务不能通过 mark/release 改到别的终态（只允许同状态或任意终态→superseded 归档），防复活/改写结论。
- 面板 release（完成/打回）回带 `task.holder`，UI 路由透传 holder，solo 板在跑任务的人工收尾不再 409。
- UI `/untake` 带上 `INSTANCE_HOLDER`，无 holder/本实例占位的面板清理不再 409；UI `mark/release` 透传 `machine`，板子对"终态任务 + 无 holder + 请求状态为终态"放行，远程板归档可用。
- 显示名归一保留空格（"主机 甲"与"主机甲"不再被折叠为同一 key）。
- `redactConfig` 覆盖 `envPassthrough/passEnv`；`trace` 轮转改用 `pid+时间戳` 归档名，不再 unlink 其它进程的归档。
- 写型路由全部拒绝 GET：3 条由 uiGuard 返回 403，15 条由 handler 返回 405（38/38）。
- 测试：solo smoke 增加 S11（claim/beat holder 归属）、S12（省略 holder 的 mark/release/untake/take、大小写、终态归档）；board smoke 增加 V266b（旧客户端先 claim、新实例再接 → 409）与终态复活守卫。
- 边界：升级前无 holder 的旧占位需等租约（默认 30min + 120s stale 宽限）才能接管；solo 板的"租约过期且同机"是 mark/release 的唯一无 holder 例外。
- 已知问题：面板对 failed/blocked 任务的「交付/完成/打回」按钮仍会渲染，点击返回 409（下一步修）。

## v2.6.8 — 2026-11-16

- 同一处 Windows 8.3 断言：`resolveCwd` 的 inside 用例两边都改用 `fs.realpathSync.native` 比较；代码不变。

## v2.6.7 — 2026-11-16

- 修 Windows CI 的 8.3 短路径断言：`resolveCwd` 的 root-default 用例改用 `fs.realpathSync.native` 比较；v2.6.6 的代码不变。

## v2.6.6 — 2026-11-16

外部审查（GLM-5.3 / DeepSeek-V4.1 / HY4，四份报告）后的主要修复：

- 板子：`claim` 在有 `holder` 时 fail-closed（省略 holder 不能接管在跑任务），并落 `t.holder`；`mark`/`release` 的 holder 不一致返回 409（缺 holder 时仅回环或同机租约过期回收例外）；`beat`/`untake` 一律要求同一 holder；空 machine 的 `beat`/`release` 不再造幽灵机；中文显示名保留 Han 字符；坏状态文件先备份 `.corrupt.<ts>` 再重建。
- Host：10 条写型 UI 路由全部只收 POST（先前仅 3 条），GET/HEAD 返回 403/405；`uiGuard` 与宿主同样用 `new URL().pathname` 归一；`redactConfig` 递归打码；`trace` 8 MiB 轮转；`probe` 回退 stderr（python）。
- worker：exec cwd 先 realpath，必须绝对、非 UNC 且落在 `execCwdRoot` 内，否则 `cwd-root-invalid`/`cwd-not-in-root` blocked（`execCwdRoot` 未配置时保留旧行为、启动打一次 warning，等于不做根约束；无 workspace 时落在 root）；审批按 goal 指纹复用并把记录迁到新 taskId（修复 retry 换 id 后审批/撤销不收敛）；心跳成功会重置连续失败计数，心跳失败 3 次仍 abort；`stop()` 同时 abort 在跑任务。
- 打包：`files` 增加 `docs/issue-10/`。
- 测试：worker 156/156；board smoke 60 项；ui-guard 35/35。

已知问题（本轮未修，见 findings.json）：`mark` 仍无状态 CAS（终态可被翻回）；`update-check` 为 GET 且无缓存；`solo-board` 出站未脱敏；`execCwdRoot` 未配置时等同旧行为（仅 warning）；按机器 RBAC 与单 token HTTP 仍属设计边界；agent 真机端到端未验证。

## v2.6.5 — 2026-11-16

- 补上一处漏删的 `timer.unref()`（exec 超时计时器 6 空格缩进版本）；现在超时/宽限/排空计时器都保持事件循环存活，CI 不会再出现「Promise still pending but loop resolved」。

## v2.6.4 — 2026-11-16

- exec-runner 超时/宽限/排空计时器不再 `unref()`：假子进程场景下事件循环会先清空，测试 Promise 永久 pending（CI Windows Node 24 直接判 cancelledByParent）。收尾路径本来就会 clearTimeout，不影响进程退出。

## v2.6.3 — 2026-11-16

- CI 跨平台：exec-runner 用例在非 Windows 跳过（exec 只支持 Windows PowerShell）；agent-cwd 用例用平台对应的越界目录；e2e stderr 改 ASCII 避免 Windows runner 代码页把中文变成 `??????`；argv 断言用 `realpathSync.native` 对齐长路径。

## v2.6.2 — 2026-11-16

- 修 CI：worker-merge-smoke 的 W3 不再写死 2.6.0，改读 package.json 版本。

## v2.6.1 — 2026-11-16

- 修 Linux CI 卡死：agent-runner 的 `handle.dispose()` 无上限等待，假宿主 dispose 永不 resolve 时 `run` 超时/取消用例挂住；改为 `disposeWithTimeout`（最多 1s，失败仅记日志）。
- worker VERSION 与 UA 同步 2.6.1。

## v2.6.0 — 2026-11-16

- **单包双角色**：原 `dsh-job-worker` 的 worker 半边并入 `@wfcj/dsh-job-board`，仍只有一条插件行（`id: team`）。`workerMode: 'off' | 'drain' | 'on'` 决定是否在同一个进程里跑「认领 → 执行 → 回写」；Host/面板/看板工具在三种模式下都照常。drain 启动仍会跑一次孤儿扫描（升级窗口注意）。
- 并入内容：`lib/worker/`（agent 审批/预算/提示词闸门/agent runner/exec runner/看板客户端/主循环等 13 个模块）、`test/worker/` 13 个测试文件、`scripts/worker/` 的 selftest/agent-selftest/fake-board/pack-check。
- 看板契约不变：仍走 `/api/claim`、`/api/beat`、`/api/mark`（mark 必带 `machine`）；holder = `<machine>/<pid>-<rand>`，归属只认 holder，不认 note。
- 安全默认不变：`workerMode` 默认 `off`；即使打开，`worker.allowlist` 为空时不接 exec 任务，`agentEnabled` 默认 `false`（agent 路径需显式打开并配 preset/cwdRoot）。
- 配置合并：`cordis.patch.yml` 的 `inject` 只保留 `webServer`/`tools`（默认 off 不再因缺 `agentLoop`/`sessions` 整行挂死）；agent 服务在激活时读取一次，缺失则 agent 任务 `agent-unavailable`，exec 不受影响。新增 `workerMode` 与 `worker:` 默认块；worker 顶层沿用 `boardUrl` / `machine` / `token` / `timeoutMs`。
- 迁移：旧 `dsh-job-worker` 的插件行由它自己的包内 patch 插入，删 profile 行无效。必须先 `dsh plugin remove dsh-job-worker`（或从 `dsh.profile.bundles` 移除），或在 profile patch 里给该行加 `disabled: true`；否则两个 worker 会抢同一任务。agent 状态目录保持 `%LOCALAPPDATA%\dsh-job-worker`，旧审批/预算计数不丢。
- 版本对齐：worker 内部 `VERSION` 随包版本走（`test/worker/version.test.mjs` 断言等于 `package.json`）；新增 `scripts/worker-merge-smoke.mjs`（W1–W5：off 不注册 worker 工具、on 注册 20 个工具、状态报 2.6.0、cleanup 摘净工具、自动探测路径回显真实 boardUrl）。
- 测试：`npm test`（worker 153 项）+ 原有全量 smoke；`npm pack` 包含 `test/`、`scripts/worker/`。

## v2.5.10 — 2026-11-15

- npm 包名改为 **`@wfcj/dsh-job-board`**：npm 判定 `dsh-job-board` 与已存在的 `dsh-jobboard` 名称过于相似而拒绝发布；产品名、仓库名、界面标题保持 `dsh-job-board` 不变，scope 只影响安装名。
- 四处名称同步到 scoped 包名：`package.json` 的 `name`、包内 `cordis.patch.yml` 的 `name`、`lib/client.js` 的 client bundle `id`，以及 `lib/index.js` 导出的插件 `name`。四处不一致会导致 client 模块找不到、面板起不来。
- 安装方式：`dsh plugin add '@wfcj/dsh-job-board'`；`dsh.profile.bundles` 对应行写 `@wfcj/dsh-job-board`。**已装旧版 unscoped 包的用户必须先移除旧包再装**，否则两份代码会同时注册 patch/工具/路由（duplicate route、client 面板起不来）。
- 发布到 npm 后，DSH 自带插件市场的索引（`awesome-dsh-plugin.com/index.json`，npm 驱动）才会收录；此前虽然 README/数据文件已合入 awesome 仓库，但索引里没有 npm 条目，搜 `dsh-job-board` 搜不到。
- 测试：`npm pack --dry-run` 包名/版本正确；plugcheck / reload / ui-guard / model-pick / check-text 全部重跑。

## v2.5.9 — 2026-11-15

- 新增 `scripts/check-text.mjs`（`npm run check:text`）：机械检查 UTF-8/UTF-16 BOM、CRLF（`.cmd` 除外）、孤立 CR、C0/DEL 控制字符、重复中文短语、常见英文拼写、Markdown 围栏配平、行尾空白（Markdown 恰好两空格的硬换行豁免），以及 `package.json` 与 `CHANGELOG.md` 顶部版本漂移。这些是过去几轮复审反复报的「拼写/格式」类问题，改为每次 CI 与发布门前自动拦截。
- 安全与稳健性：`lstat` 跳过符号链接、单文件 2 MiB 上限、NUL 二进制探测；无 `.git` 时跳过并以 exit 0 退出（npm 包内可运行）；`--root` 可指定扫描根目录；缺 `package.json` 或 0 文件 exit 2；`process.exitCode` 输出完整明细。
- 新增 `scripts/check-text-smoke.mjs` 自检：临时仓库造 BOM/CRLF/重复中文/拼写/版本漂移，断言 exit 1；干净目录 exit 0。
- 首次扫描实测修掉：`AGENTS.md`、`docs/issue-10/07-dispatch-roles.md`、`lib/shell.js` 的 CRLF；`docs/issue-10/07-dispatch-roles.md` 的行尾空白。新增 `.gitattributes`（`* text=auto eol=lf`，`*.cmd -text`）防止再次写回 CRLF。
- CI 在 `plugcheck` 之前新增 `check-text-smoke` 与 `check-text` 两步；`AGENTS.md` 的发布门第 3 步加入同一检查（必须 exit 0，WARN 不阻断）。
- 测试：`check-text` 扫描 59 个文件 PASS；`check-text-smoke` PASS；其余 smoke 发布前跑全量。


## v2.5.8 — 2026-11-15

- 更新检查改走 GitHub 标签：`latestReleaseVersion()` 读 `https://api.github.com/repos/example-owner/dsh-job-board/tags?per_page=100`，按语义版本排序取最高 `vX.Y.Z`，不再依赖未发布的 npm 包（此前 `latestNpmVersion()` 对所有用户恒 404）。成功缓存 10 分钟、失败 60 秒；错误不回显上游原文。
- exec 结果契约：脚本最后打印一行 `DSH_RESULT {"ok":true,"expected":30,"actual":30,"reasons":[]}`，插件从副机 `[stdout]` 日志里解析后随终态 `mark` 回写板子；板子只收 `ok`（布尔）、`expected/actual`（0–1e12）、`reasons`（≤5 条 ×120 字），脏数据丢弃。
- 面板任务详情新增「结果：通过 / 不符 · actual/expected · reasons」一行：状态仍是 `done`（命令返回了），旁边多一行「结果：通过/不符」；结果不符标黄，但不会把任务状态改成 failed。
- **升级提示：`tools/board_server.py` 不在插件进程内，升级后要重启看板进程，旧板子会静默丢弃 `result` 键（插件侧 mark 仍成功，只是看不到结果行）。**
- 测试：`dispatch-recovery-smoke` 增至 91 项（R31/R31b：hidden 与列表两条路径的 `DSH_RESULT` 都落板）；`board-server-smoke` 新增 F3b（result 落库/读回）、F3c（回队列清 result）、F3d（非法 result 保留旧结论）；`update-check-smoke` 改用假 GitHub 标签并验证 `v9.10.0 > v9.9.9` 的数值排序。

## v2.5.7 — 2026-11-15

- 机器卡区可收起/展开：窄屏（CSS 宽度 < 1420px，覆盖 1366×768 的 14 寸笔记本）默认收起为一行摘要，任务列表不再被三张能力卡挤出屏幕；选择写入 `localStorage['dsh-board-machines-collapsed']`。
- 机器区展开时最多占 min(46vh, 340px) 并在内部滚动，保证下方任务列表始终可见；收起摘要带「在跑 N / !注意 / ⚠风险 / ?未知」，任一机器 risky 时强制展开。
- 新增「详情」弹窗（对帽子字段做 String/对象兜底，caps 脏数据不会崩面板）：点开一台机器可看完整硬件、全部编码器、模型清单（名称/来源/位置/标签）与稳定性计数、上次压测。机器卡摘要仍只显示三行。

## v2.5.6 — 2026-11-14

- 能力自检结果面板改为三段式：标题栏（状态徽章「全部通过 / N 项待修」+ 重新检测）、可滚动内容区、固定底栏（取消 / 保存能力卡）；保存不再被 6 个模型顶出屏幕。
- 模型列表默认 3 行，展开/收起移到区段标题右侧，展开后列表独立滚动（264px）；行改为 grid（名称省略+title / 来源徽章 / 标签 / 位置），窄屏不再挤成 2–3 行。
- 折叠时补「另有 N 个模型未展示（含 X 个按名称推测/云端）」，避免勾了「允许高风险」却看不到被授权的模型。
- 机器卡：能力卡缺 `tools`/`models` 时显示「编码器未上报 / 模型未上报」，不再误报「无硬件编码 / 0 个模型」。
- doctor：`hub /nodes` 404 按本机 remote-agent 的实际角色判定——worker 降为 info；本机是 hub 仍报 error；角色未知时用 warn 并给出两种解释，不再用看板 `dispatchRole` 猜。

## v2.5.5 — 2026-11-14

- 修复稳定性自检在“没有某个事件 provider”的机器上误判读取失败：无 NVIDIA 卡时 `nvlddmkm` 查询会抛 E_INVALIDARG(0x80070057)，整块被标成 readFailed，worker-1 因此一直显示「未知」。现在先做 System/Application 通道 canary（存在、可枚举且未禁用），且只有确实可能缺失的 `nvlddmkm` 允许把 E_INVALIDARG 按 0 条处理；通道异常、其它 provider 的参数级错误仍标 readFailed。
- 验证：worker-1 修复后 `level=good`、`readFailed=false`、`confidence=measured`；主机仍为 `watch`（appCrash 228 噪声）、`readFailed=false`。

## v2.5.4 — 2026-11-14

- 能力探测弹窗补「完成态」：三类探测跑完后明确显示「已完成，结果已写入本机能力卡」，主按钮改为「完成」，并保留「重新探测」；不再让人误以为测试没跑完。
- 配置自检结果面板补「自检完成 · 确认角色与模型标签后保存」，保存按钮改为主按钮；关闭前不会再看起来像缺一个确认步骤。
- 关窗再打开保留上一轮探测结果；勾选项没跑完时横幅提示「还有 N 项未测」，不再把上次结果当成这次已完成。
- 已知问题：worker-1 的 Windows 事件日志读取失败时稳定性显示「未知（读取失败）」；本次不改动该读取逻辑，单独排查。

## v2.5.3 — 2026-11-14

- 稳定性进入能力卡：配置自检时顺带跑一次**只读**的 30 天/7 天事件摘要（Kernel-Power 41、BugCheck、WHEA、TDR、磁盘/文件系统、应用与服务崩溃、热限制），加上 uptime、挂起重启、GPU 温度/驱动；写入 caps 的 `stability` 字段，机器卡显示「稳定性 稳定/注意/风险 · 30天 TDR n · 蓝屏 n · 上次压测 通过/未通过/未压测」。
- 新增**可选压测**（默认不做）：快速 3 分钟 / 标准 10 分钟 / 深度 60 分钟，跑 1080p NVENC 编码 + 多路补帧，采温度、NVML 降频、窗口内新增 WHEA/TDR/Kernel-Power、吞吐漂移与 CV；结果写 `stability.evidence.lastBurnIn`，可随时取消（服务端杀整棵进程树）。
- 隐私：只读事件计数与时间，不读正文/进程名/路径/用户名；不采序列号/UUID/MAC；必须用户点击；原始日志不落盘；每机“关掉共享”的开关尚未实现，能力卡目前仍随 caps 上报到板子。
- 附带 `board_dispatch` 的 exec 目标守卫：goal 含换行、`$`、管道/重定向、cd、powershell/cmd 语法或超过 300 字时给出警告，建议改用「绝对 pwsh + 共享盘脚本」写法（不拦截，只提示）。
- 附带 `scripts/patch-remote-agent.ps1`：给 dsh-remote-agent 的 PowerShell 解析器补 `%LOCALAPPDATA%\Programs\PowerShell\7\pwsh.exe`（用户级安装不再落到 5.1）。
- 说明：压测是可选动作，不做也不影响派工；它只证明「这台机器在这段时间里扛住了我们的负载」，不等于长期稳定性认证。
- 复审修复：事件读取失败不再伪装成 `good/measured`，而是 `unknown + inferred`；压测异常只回稳定错误码，写回前 reason 仍做路径/用户掩码并截断；取消后回 200 `{cancelled:true}`（不再被报成「压测失败」），驱动挂死有 20s 硬兜底。能力卡保存改为**合并**旧卡（事件逐项取最大、上次压测取较新），面板回传探测快照不会抹掉压测证据；环境失败（无 ffmpeg、非 NVENC）只记 `error` 不写「未通过」，编码器自动降级**并让负载轮跟随 libx264**；NVML 降频改查 hw_slowdown/hw_thermal/sw_thermal 并纳入判据；结果区显示具体 `error`（如 encode-failed），不再笼统显示「未通过」。

### 已知问题（P2，不阻断）
- 事件阈值偏保守：30 天内应用崩溃（Application Error 1000）超过 5 次就报「注意」，桌面机日常噪声可能误报；后续按机器基线调整。
- 尚未做「重活前强制压测/拒绝」门控；当前只展示，选机仍看能力与负载。
- 压测占用本机 GPU/CPU，期间不建议再接重活；没有与调度器做自动互斥。
- CI runner 无 GPU/ffmpeg，压测路由只做 4xx/409 门测试，真实压测只在开发机覆盖。
## v2.5.2 — 2026-11-14

- 补帧探测增加**并发采样**：单流 2s（96 帧）+ 2–6 路 × 0.5s（每路 24 帧）并行，分别记录单流 `value`、`aggregate`（并发合计）、`perStream`、`maxStreams`。路数按 CPU 核数与空闲内存收敛，避免 8GB 机器被 6 路 ffmpeg 拖到换页。实测 Host 单流 4.65 fps、6 路合计 12.13 fps——单流快不代表并行也快，批处理 ETA 必须按合计吞吐估。
- caps 的 workload 条目新增 `aggregate` / `perStream` / `maxStreams`（可选，向后兼容）；`cleanWorkload` 校验范围。
- 能力探测弹窗显示「单流 X fps · N 路 Y fps」（N 是本次采样宽度，不代表容量上限）。
- 说明：多机拆分调度（按 wall 取 max）仍在 v2.5.3；本版先把「并发曲线」采集下来，避免以后用单流值估批处理。
- 复审修复：ffmpeg 启动改用 `ProcessStartInfo.ArgumentList`（路径含空格不再被拆开）；并发段失败只丢并发数据、保留已测单流值；路数按核数与空闲内存收敛（2–6）、并发样本 0.5s；`cleanWorkload` 增加交叉一致性（`perStream ≤ aggregate ≤ value × maxStreams × 1.05`），不一致的并发字段直接丢弃；`workload.streams` 纳入白名单。

### 已知问题（P2，不阻断）
- 路数只是按核数与空闲内存的粗估，不在探测前检查本机是否已有任务在跑；低内存机器仍可能感到卡顿。
- 并发样本只有 0.5s，初始化摊销偏重，`aggregate` 可能低估约 5%。
- `maxStreams` 是本次采样宽度，不是实测容量上限；按它做批处理拆分前应再加压测。
- ETA 仍按单流 `value` 估，同机并发跑多个任务时会偏乐观；多机拆分与并发上限留 v2.5.3。
- CI runner 没有 ffmpeg，A5/A7 在 CI 走「缺 ffmpeg」分支，真实探测只在开发机覆盖。
- 并发段一旦失败，已启动的 ffmpeg 不会被立刻杀掉（样本 ≤0.5s，最多跑完当前样本）；临时目录靠 2 小时清理。
- 降级探测（并发段失败或按资源跳过）会用只带单流 `value` 的结果整条替换旧条目，旧卡的 `aggregate/perStream/maxStreams` 会丢失；当前 ETA 只用 `value`，不影响选机，v2.5.3 让 aggregate 参与 ETA 前必须先修（保留旧并发字段或改为不写卡）。

## v2.5.1 — 2026-11-14

- CI 修复：`scripts/model-pick-smoke.mjs` 的 A5 真实探测改为环境感知。GitHub `windows-latest` 没有 ffmpeg，原断言硬要求 200 导致 windows CI 红；现在无 ffmpeg 时断言「返回 500 且错误点明缺 ffmpeg」，有 ffmpeg 时仍做完整实测。产品行为不变。

## v2.5.0 — 2026-11-14

能力路由第一版：把「哪台机器强」换成「这个任务预计多久跑完」。

### 1. 工作大类目录（8 类，先开 3 类）
- 目录：视频转码、视频补帧、合成渲染、图像生成、语音合成、文本/代码对话、视觉理解、数据搬运。
- 首版只开放 `video.transcode` / `video.interp` / `video.render` 三项探测；其余标注「v2.5.1 接入」。

### 2. 能力探测（独立入口，只测本机）
- 顶栏新增「能力探测」，与机器卡的能力卡配置分开。
- 每类跑固定小样本（转码 10s、补帧 2s、渲染 240 帧），结果 `confidence=measured`，写入本机能力卡 `workloads[]`。
- 实测耗时（Host，RTX 3070 Ti）：转码约 2s、渲染约 1s、补帧约 20s（生产口径 4.8 fps）；首版无取消，窗口可关闭但探测会跑完。

### 3. 数据与路由
- caps 升到 `schema: 2.1`，新增 `workloads[]`（id/unit/value/samples/confidence/workload/measuredAt/benchVersion）。
- `board_dispatch` 新增 `taskKind` 与 `size`：有实测能力时按 `ETA = size/value + 8s` 选机，15% 内不换机、取更闲；无实测回退「最闲」。
- 回执带 `workload`、`size`、`etaSeconds`，便于核对。

### 4. 测试
- plugcheck `tools=18 routes=22`；ui-guard 21/21；reload A/B/C；model-pick M1–M11 + R1–R4 + A1–A6（含 workloads 保存、ETA 选机、真实探测写卡、读卡失败不覆盖旧卡）。
- 全量回归见 docs §38。

### 已知限制
- 探测值来自合成样本，用于**横向比较**；绝对 ETA 会在有真实任务历史后校准（v2.5.2）。
- 只测运行插件的那台机器；远程机器探测放 v2.5.1。
- 探测脚本仍走 PATH 的 pwsh，带 `-ExecutionPolicy Bypass`（与 caps-probe 相同，非提权面）。
- 读旧卡失败时不写空值：探测直接 503；面板保存只有在用户本次显式提交 models/workloads 时才带这两个键，读卡失败时不会用空数组覆盖旧卡（A6 回归）。
- `taskKind` 的 ≤15% 容差与「计算时间 <2s 不跨机」已实现；<2s 阈值按扣除 8s 固定开销后的计算时间判断。15% 分支目前没有自动化用例（ETA 最小者胜已覆盖），v2.5.1 补。

## v2.4.3 — 2026-11-13

安全复审（v2.4.2）收口：无 P0/P1，修复 1 个 P2 与若干 P3。

- **能力卡预算口径**：板子侧 `json.dumps(ensure_ascii=False)` 比 `JSON.stringify` 多出分隔符空格，实测 **9.26%/9.32%/10.79%**（短字段越密越高）；原来 7600 字节的预算会让 7.0–7.6KB 的卡稳定被板子 413。预算降到 **7000**（客户端同步提示“约 7.0KB 上限”）。
- **写入口对齐**：`/api/board/ui/caps-apply` 非 POST 一律 405（与 caps-probe 一致），不再依赖「浏览器构造不出 GET+body」这层假设。
- **错误信息收敛**：探测失败只回「能力自检失败（详情见插件日志）」，stderr（含安装路径/用户名）只进 trace；失败后 10 秒冷却，避免串行拉起 pwsh。
- **探测脚本**：去掉多余的 UTF-8 BOM（`#requires` 仍可用），注释里的内网 IP 换占位、名称改「多机调度台」；`set-team-config.ps1` 不再打印 token 前缀，改回显长度与 sha256 前 8 位。
- **桌宠 404**：不再回 `cfg.petImage` 绝对路径。
- **浅色对比度（代码复审 P1-1/P2-1）**：浅色下 `.dsb-note`、`.dsb-lrow .s`、`.dsb-empty` 不再叠 `opacity`（原 2.88–4.16:1，低于 AA 4.5）。
- **宿主变量兜底（P2-2）**：`--dsw-alias-border-l1/l2` 一律带 `var(--dsb-bd)/var(--dsb-bd2)` 兜底，宿主变量缺失时边框不再整条失效。
- **provider 类别表统一（P2-3）**：新增 `providerKindOf()`，`capOf` 与下拉兜底共用同一张 local/cloud 名单（补 siliconflow/openrouter/azure/groq/xai/mistral/together/fireworks/perplexity/cohere），避免“判定 cloud 但守卫不认”导致 local/lan 模型并到云端。
- **截断计数（P2-4）**：`srcModels.slice(0,80)` 截掉的条数计入 `modelsDropped`，提示与实际丢弃一致。
- **能力卡字段保留（P3）**：`caps-apply` 先读本机旧卡，把 `features/os/cores/memGB`（以及 gpu 为空时的旧 gpu）补回，避免首次由面板保存后 `requires` 过滤失去事实源。
- **默认值（P3）**：重测保存沿用旧卡的角色（主职不再被降成副职）；位置缺省显示“未定”（`''`）而不是“本机”（下拉补了 `未定` 选项）。
- **复核 P3 收尾**：旧卡 `features` 只回填白名单键（shell/pwsh/powershell/ffmpeg/ffmpegHw/gpu/browsers/python/node，字符串值截 240 字）；`cfg.machine` 为空时跳过旧卡读取；`modelsDropped` 文案区分“最多 80 条 / 约 7.0KB”。
- 测试：全量回归（plugcheck 18/20、ui-guard 18/18、model-pick M1–M11+R1–R4+A1–A3、dispatch 88/88、board smoke 60、acceptance 10+1）。

已知未修（P3，记录触发前提）：
- `caps-probe` 仍带 `-ExecutionPolicy Bypass`：仅在 GPO 强制 AllSigned 的机器上有争议，未在目标机实测。
- caps 的 `identity/tools/limits` 无单字段长度上限：仅信任边界内的本机 UI 能写；病态 payload 理论可撞 8KB。
- `/assess` 仍是 GET 可触发（既有）：写板子 + identity，有 10 分钟缓存兜底，跨站不可读响应。
- `_runtime.log` 不轮转：长期运行会变大，日志已脱敏。
- 模型 provider 为自报字段：只影响下拉分组/标签，若将来按 location 计费需服务端事实源。

## v2.4.2 — 2026-11-13

看板 UI 第二片：模型用途、派工分型与主题。

### 1. 能力卡：模型与用途
- 自检结果面板新增模型清单：每个模型可编辑用途标签（逗号分隔）、显示来源（实测/已声明/按名称推测）与上下文。
- 重测时按模型 id 只保留旧卡里用户填过的标签（source/location 以本次实测为准）；保存仍走 `caps-apply` 的 8KB 预算。
- 标签输入改为本地草稿：键入时不拆词，失焦才归一，逗号/空格不会被受控回写吞掉；模型行新增「本机/局域网/云端」位置选择，服务端只接受**更贵方向**的覆盖（local<lan<cloud，云端端点不能被标成免费），其余以 endpoint 自动判定为准。

### 2. 派工：模型按来源分组
- `summary` 的 `nodeModels` 合并板子能力卡的 `location/tags/source`；派工弹窗的模型下拉按「云端 · 按量计费 / 局域网 · 免费 / 本机 · 免费 / 其他」分组，并显示前两个用途标签。
- 顶层仍是“自动（最闲的在线副机）”，选自动时只列所有在线副机清单的交集。

### 3. 主题与一致性
- `.dsb-root` 新增 `--dsb-*` 语义 token（背景/层级/边框/文字/强调/成功/警告/危险 + RGB 分量），主面板核心面与内联样式改用 token；桌宠气泡等装饰性配色未逐一校准。
- 顶部新增 ☾/☀ 主题开关，默认深色，选择写入 `localStorage`（`dsh-board-theme`）；浅色为独立调色板，不影响宿主主题。
- 品牌行加 `dsh-job-board · N 台在线` 副标题；任务行在机器之后显示模型，失败/打回/作废行标注「可重派」。

### 4. 测试与边界
- `plugcheck` 18/20、`ui-guard` 18/18、`model-pick` M1–M11 + R1–R4 + A1–A3（A3 断言 summary 真把 caps 的 location/tags 并进 nodeModels）、`dispatch` 88/88、board smoke 60、acceptance 10+1 全绿。
- 安全复审 3 条 P2 已修：模型元数据按机器建二级索引（不再跨机串味）、索引对象改 null-proto 并拒收 `__proto__/constructor/prototype`、tags/modalities 逐项 trim+截 24 字。
- 仍是“单面板 + 自检面板”，不是设计稿里的四步向导；云端价格、`taskKind` 自动选型与 eco/boost 留后续版本。
- 代码复审阻断已修：浅色主题的核心面（任务详情、派工弹窗、清理/自检弹窗）不再用宿主深色底或写死深色字；状态标签补浅色专用色，`data-theme="dark"` 显式生效，宿主浅色也不会串色；桌宠气泡等装饰性配色仍未逐一校准。
- 同时修：探测缓存保存后失效（60 秒内重测不再拿回旧标签）、**有未保存编辑时**才确认重测、自动池先吸收元数据（不再全落“其他”）、自动池与已选模型用同一判据（有在线副机没上报清单时不做跨机交集）、保存时提示被 8KB 预算截掉的模型数、能力卡保留 provider 且裸名兜底只认同 provider、同名节点模型合并去重、任务详情不再重复显示模型、副标题不计 host；`[::1]` 与严格 IPv4 私网判定；重测合卡先按机器 id 精确匹配，`identity.machine` 只做兜底。
- 安全复审 P2 已修：`nodeModels`/`nodeMap` 改 null-proto（`nodeId='__proto__'` 不再写 `Object.prototype`，A3 补回归）；模型位置以 endpoint 判定为底，自报值只能在更贵方向覆盖，URL 不可解析时按 cloud 处理。探测频率仍由面板「配置自检」触发（同源写权限才可调，45 秒上限），未加独立限速，记为低危。

## v2.4.0 — 2026-11-13

### 多机调度台 + 能力卡自检（第一片）

- 面板更名：标题、侧栏、错误页统一为「多机调度台」；包名与工具名不变。
- 新增 `scripts/probe-caps.ps1`：只读探测 CPU / 内存 / GPU / ffmpeg 硬件编码器 / 浏览器 / 本机模型端点，输出 `schema: 2` 的能力卡（不安装、不提权、不改系统）。
- 新路由 `POST /api/board/ui/caps-probe`（只在本机跑探测）与 `POST /api/board/ui/caps-apply`（确认后写板子；身份固定用 `cfg.machine`，不信请求体）。
- 机器卡新增「配置自检」按钮与结果面板：硬件摘要、编码器/本地模型数量、待修项、角色四选（主职/副职/仅空闲/不接）、「允许高风险任务使用未验证模型」开关、保存/取消；已上报 schema 2 能力卡的机器在卡上显示硬件/编码器/模型数与角色。
- 测试：plugcheck `tools=18 routes=20`；model-pick 增 A1（caps-apply 身份与字段清洗）/A2（本机探测）；全量回归绿。
- 未包含（设计稿后续片）：模型用途标签独立页、云端/局域网/本机三分组、浅色主题开关、按任务标签自动选模型。

## v2.3.1 — 2026-11-13

### 复审修复：重派派发权、更新提示可见性、供应链文案

两位审核员对 v2.3.0 给出 FAIL（2 个 P1），本版按发布门修复：

- **B1（阻断）**：`board_retry` 与 `/api/board/ui/retry` 漏传 `dispatch: 'auto'`，重派出的任务永久排队。两处改为共用一个 `retryBoardTask()`，建单显式带 `dispatch: 'auto'`，并补 R1 断言。
- **B2（阻断）**：更新提示挂 info 级、面板只渲染 error/warn，用户完全看不到。面板新增独立提示行「插件有新版本 vX（当前 vY）：在插件市场升级后重启 DSH」；doctor 保留 info 级与 `latestVersion`。
- **供应链**：doctor 提示不再打印 npm 安装命令（该包名尚未注册，避免被抢注后误导安装），改为插件市场 / GitHub Releases 离线包；registry 请求加 `redirect: 'error'`，错误只记日志、不回显原始文本。
- 其余：重派做活跃副本去重（409）、机器名归一；复制产物路径改为等待 Promise 再报成功；产物/标题裁剪上限对齐板子（300/120）；重派路由透传板子状态码；failureHint 收紧并只对 failed/blocked；update 缓存失败 60 秒、成功 10 分钟并做 in-flight 去重。

### 已知问题（P2，不阻断）

- 重派去重是「先查后建」，并发仍可能各建一份；`note` 被改写后去重会失效（建议后续用结构化 `retry_of`）。
- artifact 只是字符串，凡持 board token 者可见执行机本地路径；无下载/打开接口。
- npm 包名尚未注册；更新提示只指向插件市场 / GitHub Releases，不打印安装命令。
- `update-check` 是 GET，可被跨站触发一次外呼（3s 超时、失败 60s / 成功 10min 缓存），无 CORS、不可读响应。

### 测试

plugcheck 18/18、reload A/B/C、ui-guard 15/15、state-file 16/16、config-persist 11/11、solo/bootstrap/shell、model-pick M1–M11 + R1–R4、dispatch 88/88、board smoke 60、acceptance 10+1；新增 update-check 探针（npm 9.9.9 → updateAvailable=true、doctor info 检查存在）。

## v2.3.0 — 2026-11-13

### 新功能：失败重派、任务成果、更新提示

- 新增 `board_retry` 工具与 `/api/board/ui/retry` 路由：把 `failed` / `blocked` / `superseded` 的任务按原 `goal`、`machine`、`mode`、`model`、`workspace` 重新建单，note 写「重派自 <原 id>」；执行中的任务、找不到的任务直接拒绝。工具数 18、路由 18。
- 任务详情增加产物「复制路径」；失败任务按 note 给出诊断（模型未登录 / 上下文超限 / 工作目录不可达 / 超时 / 网络），并在详情里直接提供「重派」。
- 更新提示：doctor 增加 info 级 `update` 检查，`/api/board/ui/update-check` 只读查询 npm registry 的 `dsh-job-board@latest`（3 秒超时、10 分钟缓存、失败只记错误），发现新版本时提示在插件市场升级（或 GitHub Releases 离线包）并重启；不自动安装。

### 测试

- plugcheck `tools=18 routes=18`；reload 场景 A/B/C；ui-guard 15/15；state-file 16/16；config-persist 11/11；solo-board / solo-bootstrap / shell-guard 全过；model-pick M1–M11 + R1–R3；dispatch-recovery 88/88；board smoke 60 项；acceptance 10 绿 + acc-08 期望失败。
- 说明：npm 发布尚未执行（本机没有 npm 登录凭据）；包内容已通过 `npm pack --dry-run` 校验。

## v2.2.3 — 2026-11-13

### 修复：版本提示、幻影机器与移除反馈

- doctor 新增 `version-skew` 检查：运行版本与磁盘已安装版本不一致时提示「重启 DSH 后生效」，并在响应里返回 `installedVersion`；面板横幅直接显示「磁盘已装 vX，重启后生效」。这次截图里的 v2.1.0 横幅就是旧实例，2.2.2 的评估修复要重启才生效。
- `tools/board_server.py` 的 `do_say`：空机器名 / `?` 不再 `touch_machine`，不再生成永远离线的幻影机器（之前它把在线数算成 3/5）。已手动清掉现存的 `?` 与离线的 worker-2。
- 面板机器列表过滤 `?` 占位；移除失败仍走顶部 notice，但会在确认框里写明「在线机器需先停那台的 DSH」。

## v2.2.2 — 2026-11-13

### 修复：评估卡点击后仍显示“未评估”

- 根因：面板 `runAssess` 的 `POST /api/board/ui/assess` 只带了自定义头 `x-dsh-team-ui`，没有 `content-type: application/json`，被 UI 闸门以 403 `forbidden` 挡下；旧逻辑不检查 `ok`，把 403 当成完成，卡片虽隐藏但评估结果从未写盘，重开仍是未评估。
- 修法：`lib/client.js` 的评估请求补 `content-type: application/json` 与空 JSON body；失败时保留卡片并提示（v2.2.1 已加）。
- 测试隔离：`scripts/ui-guard-smoke.mjs`、`scripts/reload-smoke.mjs` 除 `DSH_TEAM_STATE_DIR` 外，再隔离 `DSH_TEAM_IDENTITY_DIR` 到临时目录并在结束时删除，避免把真实 `~/.dsh-board/identity.json` 写成测试机名（本次真机就被写成了 `ui-guard-smoke`，导致 `needsAssessment` 恒为真）。
- 真机清理：真实身份文件已通过重新评估恢复为 `machine=host`；重启 DSH 后生效。

## v2.2.1 — 2026-11-12

三条通道复审后的修补：显示名所有权归板子、改名不再伪造心跳、面板的失败路径不再“报成功”。

### 1. 显示名以板子为准

- `do_caps` 不再用机器自己的 caps 覆盖看板侧已存的 `caps.alias`（首次上报仍可作种子）。
- 本机改名现在会**立即**推一次 `/api/alias`：撞名 409 会回滚本地配置并返回冲突，不再出现“本地成功、板子失败”的分叉。
- 唯一性统一到 `_alias_key`（去控制/零宽/bidi、只留字母数字、casefold），同时比对身份名与显示名；撞名只丢 alias，不让整条 caps 上报 409（否则机器会被判离线）。

### 2. 改名不是心跳

- `do_alias` 不再调 `touch_machine`，只写 `caps_at`；给离线机器改名不会把它“救活”，也不会让「移除」按钮消失。

### 3. 移除

- `force` 严格 `is True`（`{"force":"false"}` 不再能强删在线机器）。
- 确认文案写明“再次上报会重新出现”；返回附带指向它的任务数；补 `alias`/`forget` 审计事件。

### 4. 面板失败路径

- 评估失败（`ok:false`）不再收起评估卡、不再显示“完成”；保留可重试入口。
- 任务详情里的交付/打回按状态禁用，与行内规则一致。
- 复制 JSON 改为 await + catch + textarea 回退；失败会明确提示，不再无条件报成功。
- `cardBusy` 改成按机器的对象，A 卡操作结束不会解锁 B 卡；移除成功后清掉改名编辑态。
- `busyN` 把 `claimed` 也算进去；任务详情里的机器/占位走显示名。

### 5. 自检横幅

- `dispatch-paused` 恢复为 `warn`（暂停调度会让任务一直不动，不能藏进 info）。
- `/doctor` 返回非 JSON 且没有 checks 时，横幅显示“自检不可用”，不再静默消失。

### 测试

- `scripts/board-server-smoke.py` **48 项**：新增 caps 不覆盖改名、`force:"false"` 被拒；冲突用例改为“只丢 alias”。
- 全量回归保持全绿：plugcheck 17/16、ui-guard 15/15、dispatch 88/88、model-pick M1–M11、acceptance 10+1。

## v2.2.0 — 2026-11-12

看板操作补全：能移除离线机器、给别的机器改名、展开任务详情；顺手把两条“没事也弹”的自检项降噪。

### 1. 移除离线机器

- 机器卡片对**离线**机器显示「移除」；确认后 `POST /api/board/ui/forget-machine` → 板子 `/api/forget-machine`。
- 板子只移除 `last_seen` 已超过 `ONLINE_WINDOW` 的机器；在线机器需要显式 `force`（面板不提供，防误删）。任务记录不删，仍可在「全部」里查。

### 2. 给别的机器改名

- 卡片「改名」：自己的机器仍走本地 `/alias`（写 `cfg.machineAlias`，重启后仍生效）；**其他机器**走 `/api/board/ui/machine-alias` → 板子 `/api/alias`，只改 `caps.alias`，身份 `machine` 不变。
- 板子侧统一清洗（去控制字符、空白折叠、≤32 字），并与其它机器的身份名/显示名做唯一性比较（冲突 409 带 `conflict`）。

### 3. 任务详情可展开

- 展开行新增：模型、模式/派工方式、远端任务 id、占位（taker/holder）、目标全文、进度；另加「复制 JSON」，一键复制整条任务（排查时不用再翻板子）。

### 4. 评估卡完成后收起

- 评估成功后横幅自动收起，只留一句结果提示；工具栏新增「评估」，需要时再打开。

### 5. 自检横幅降噪

- `config-saved`、部分机器离线、调度器暂停、machine 为空降为 `info`（面板不再弹）。
- 仍保留 `error`：没有 token、板子连不上、hub 上没有 worker、调度器半死、路由降级。

### 6. 板子

- 新增 `/api/alias`、`/api/forget-machine`（都要 token；状态写入在 `STATE_LOCK` 内）。

### 测试

- `scripts/board-server-smoke.py` 38 → **45 项**：改显示名 200、快照出现新名、撞名 409、在线机器移除 409、`force` 200、移除后快照没有该机。
- `scripts/reload-smoke.mjs` 路由 14 → **16**（场景 D 13 → 15）；`plugcheck` 17 工具 / 16 路由。
- `model-pick` M1–M11、`dispatch` 88/88、`ui-guard` 15/15、`acceptance` 10+1 保持全绿。

## v2.1.0 — 2026-11-12

派工时选「机器 + 模型」。以前看板只有机器维度，模型一律跟随副机默认 —— worker-3 上
正是这样把 62K tokens 的任务塞进 32K 上下文的模型，报错还回显成"派工失败"。
这一版把模型做成板子任务的正式字段，并让对话派工先问清楚。

### 1. 任务带 model，一路透传

- `board_server.py` 的 `create` / `claim` / `seed` 接受并保存 `model`（≤160 字），
  看板快照原样返回；
- 插件调度器派发时取 `task.model || cfg.defaultModel`，再交给 remote-agent 的
  `/dispatch`（服务端本来就有 `normalizeModelSelection`）；
- `lib/solo-board.mjs` 与 `scripts/fake-board.mjs` 同步存这个字段；
- 看板快照（`snapshot()`）补上 `model`，否则调度器读不到任务级模型（复核 P1）；
- `do_claim` 只在任务本来没有 `model` 时写入，认领方不能改写建单决策。

### 2. 新工具 board_options

汇总在线机器与每台上报的模型清单（`provider` / `model` / `name`）、副机默认模型、
team 的 `defaultModel`，供面板与对话选型。model 可写 `provider/model` 或裸名。

### 3. 对话派工先问「哪台机器、哪个模型」

`board_dispatch` 新增 `model` 参数；在 `dispatchAsk`（默认 true）下：

- 没选机器 → 返回 `needSelection: true` + 候选机器/模型，不建单；
- 机器上报了模型清单但没选模型 → 同样返回候选，不建单；
- 机器 + 模型都给了 → 先核对目标机是否上报过它，拼错/该机没有的模型返回
  `available` 并拒绝建单（不再等到副机才炸）；
- `model: "auto"` 表示跟随副机默认，跳过选型；`exec` 模式不需要模型，也不会
  把 `defaultModel` 发给副机；
- 显式 `machine: "host"` 只在 hub 节点列表确实有 host 时放行（否则任务会永远排队）。

`needSelection` 用 `ok: true` + `needSelection: true` 表达，调用方不会把它当成
失败（旧契约是 `ok: false`，容易被 agent 顺手报成"派工失败"）。

工具本身弹不了原生提问卡，所以契约是"返回候选 → 调用方用 ask_user_question 问人 →
带 machine/model 重调"。后台自动派工不经过这个工具，不会被拦住；想完全跳过可配
`dispatchAsk: false`。

- 对话派工先问机器；指定机器后只按该机清单决定是否要求选模型（无清单直接跟随机默认）。

### 4. 看板派工弹窗加模型下拉

面板从 `/api/board/ui/summary` 的 `nodeModels` 取每台机器的模型清单：选了机器就只列
那台的模型，选"自动"则列**在线非 host 机器的交集**（并集可能把 A 机模型派给 B 机）；
默认项是「跟随副机默认（团队默认 …）」。`nodeModels` 的键统一小写，与 `pick` 的
比较方式一致。机器清单变化后会清掉已不可用的 `model`，避免发一个不存在的模型出去。
任务建单时 `model` 原样进 `/api/create`；板子连不上时 `/create` 返回 502 而不是把
machine 盲写进去，板子还没有该机 caps 但 hub 已连着它时按 hub 身份接受。

### 5. 机器显示名：身份稳定，名字可改

- 身份（`machine`）仍是电脑名/显式配置，参与任务归属、账本与恢复日志，**改名不动它**；
- 新增 `machineAlias`：用户可给本机起一个显示名（≤32 字），随 caps 上报到板子，
  看板机器卡片、任务行、`board_options` 都显示它；留空回退电脑名；
- 面板工具栏新增「改名」，保存走 `/api/board/ui/alias`（同样过 UI 三闸门）；
- 显示名只能当**查找键**：面板派工、`board_dispatch`、`/api/board/ui/create`、
  `board_attach` 与 `/api/board/ui/attach` 都会先把它归一成身份 id；认不出来就 400，
  绝不把别名写进 `task.machine`（否则任务会静默卡在 queued，别名撞上别机身份名时还会
  派错机器）；板子侧 `_canon_machine` 也认 `caps.alias`，`do_attach` 对显示风格的名字
  直接 400（不造 ghost 机器）；
- 改名做唯一性校验（不能和别的机器的身份名/显示名相同），清洗 C0/C1、零宽与 bidi
  控制符，写档失败会直接报 500 而不是假装成功；板子 `do_caps` 对重复显示名返回 409，
  改名路由在板子不可达时返回 `unique: "unverified"` + warning（本地仍然生效，恢复后自动上报）；
- 去掉了 client 里写死的 `worker-1/worker-2/worker-3/host` 对照表，改为按板子上报的
  `machine.name` 显示——别人装插件时不会再被我们的机器名带偏。

### 6. 配置与脚本

- team 配置新增 `defaultModel`（空=跟随副机默认）与 `dispatchAsk`，都进第二层存档；
- `scripts/set-team-config.ps1` 新增 `-DefaultModel`，用法示例改用占位符；
- doctor 的 `config-saved` 提示会带上这两个键。

### 测试

- 新增 `scripts/model-pick-smoke.mjs`（M1–M11）：board_options 汇总、未选机器/未选模型
  拦截（`ok:true` + `needSelection`）、只给模型仍先问机器、机器无清单不要求选模型、
  建单带 model、`model:auto` 放行、目标机没有的模型被拒、exec 忽略 model、传显示名
  派工时 `task.machine` 仍是身份名；`board_attach` 传显示名时 `/api/attach` 的 machine
  同样是身份名；
- `plugcheck` 期望工具数 16 → 17（新增 board_options）；`/api/board/ui/alias` 使路由
  数 13 → 14；
- 全量回归：plugcheck 17 工具/14 路由、reload A/B/C、ui-guard 15/15、state-file 16/16、
  config-persist 11/11、solo-board、solo-bootstrap、shell-guard、dispatch 88/88、
  board smoke 38 项（含 attach 显示名折回 / 未知显示名 400 / alias 全局唯一 409）、
  acceptance 11 项。

### 边界

- `model` 只对 agent 模式有意义；exec 忽略。
- 副机必须先注册 OpenAI 兼容 provider，模型才会出现在清单里（否则退化为手填/副机默认）。
- 模型本身的上下文上限仍是风险：小模型跑长任务会超窗，工具会在终态 note 里补提示，
  但不会自动换模型。

## v2.0.7 — 2026-11-12

第二轮代码审阅的最后三项（P1-5 / P2-9 / Python 终态不修剪），外加市场维护者提的
一条示例占位符建议。没有改看板/派工协议，也没有改任务字段语义。

### 1. 过期恢复日志会绑错远端（P1-5）

`escalateExpiredJournal` 以前用 `rows.find` 只按 goal + **时间下界**匹配：既没有上界，
也不排除已经被别的板任务占用的远端任务。一条 3 小时前的过期日志，可以"认领"另一条
板任务正在用的 `ui-new`，于是从未完成的任务借别人的结果变成假完成。

现在统一走 `dispatchMatchWindow(rec)` + `matchRemoteCandidates(...)`：

- 窗口同时有下界（`sentAt - SEND_SKEW_MS`）与上界（`at + SEND_SKEW_MS`）；
- 候选排除本轮已认领的（`matched`）与板上已被任何任务占用的 `remote_id`（`occupied`）；
- 板子上本任务已经回绑 → 只清日志，不再重复 attach；
- 候选 >1 → 推迟 60 秒（不猜），0 条且窗口覆盖 → 才标 blocked。

### 2. 终态同步只取 hub 最近 200 条（P2-9）

hub `/tasks` 是 `slice(0, 200)`。板上 running 的任务一旦被挤出窗口，`syncRemote`
以前直接 `continue`，板上永远显示"进行中"。

现在对列表里缺失的已知 `remote_id` 做**有限并发 4** 的 `/task?taskId=` 单条查询：

- 查得到 → 用单条结果正常回写终态；
- 明确 `task-unknown` → 板上标 `failed` 并说明"远端已不存在（可能被回收）"，不再永久 running；
- 查询失败/旧 hub 404 → 不动（不能把可能在跑的任务判死）。

顺带修掉一个前置问题：列表为空时以前在探测前就 `return 0`，整段逻辑永远走不到。

### 3. Python 终态任务不修剪（P2-9 尾部）

`MAX_TASKS` 统计的是全部任务，终态任务只增不减 —— 到 5000 后 create 与未知 claim
全部 413。新增 `prune_terminal_tasks()`：容量检查前清掉 **30 天前**的
`done/failed/blocked/superseded`，未终态一律不动。仍可用 `GP_BOARD_MAX_TASKS` 覆盖上限。

### 4. 市场建议：示例去掉真实值

`scripts/set-team-config.ps1` 的用法示例里还有内网 IP、截断 token 与具体机器名，
现在改成 `<board-host>` / `<board-token>` / `<machine-name>` 占位符。

### 测试

- `dispatch-recovery-smoke` 新增 **R27**（远端被 200 条窗口挤出，单条查询仍能收尾）
  与 **R28**（过期日志不抢别的任务占用的 remote）、以及 **R29/R29b**（通用 404 与
  查询断连都不能把在跑任务判死），**86/86**。
- `board-server-smoke` 新增 **P2-16**（3 条 40 天前终态 + 上限 2：先修剪再建单），
  全过。
- 其余回齐全绿：plugcheck 16/13、reload A/B/C、ui-guard 12/12、state-file 16/16、
  config-persist 9/9、solo-board、solo-bootstrap、shell-guard、acceptance 11 项。
- 测试钩子：fake hub 的 `/tasks` 支持 `hidden` 任务，便于模拟被挤出窗口。

## v2.0.6 — 2026-11-12

第二轮代码审阅（基线 `11f4d68`）里的 P2 七项。全部是边界行为，没有改协议，也没有改
看板/派工的既有语义。

### 1. Solo 机器字典的原型污染（P2-7）

`machines` 以前是普通对象：`caps`/`metrics` 用 `machine='__proto__'` 写一次，就会改到
`Object.prototype` 上；`task_id='__proto__'` 建的任务在快照里也看不见。现在 `emptyState`、
`loadState`、`snapshot` 都使用 `Object.create(null)`，读写统一走 `hasOwn`/`getTask`。

### 2. untake 不校验 holder（P2-8）

同一台机器上的两个实例都能 untake 对方的占位。现在与 take 一样比较 holder，
不同则 409「占位归另一个实例，拒绝 untake」。调用方**没有提供 holder** 时不比较
（面板与旧客户端只发 task_id + machine，不能因为升级就把它们的撤占位能力弄丢）。

### 3. Solo 异步启动与卸载竞争（P2-10）

`apply` 返回后立刻 `cleanup` 时，solo 的 `listen` 可能还没完成；以前会留下一个
没人关闭的监听。新增 `soloAbandoned`：卸载时置位，启动回调看到后立即 `close()`。

### 4. `uiAllowedHosts` 没接线（P2-11）

`uiGuard` 早就读 `cfg.uiAllowedHosts`，但配置里没有这个键。现在：
`cfg.uiAllowedHosts`（数组、去空、转字符串）→ `TEAM_CONFIG_KEYS` 持久化 → 存档合并
→ `uiGuard` 的白名单 Set。默认空数组 = 仍然只允许回环。

### 5. cwd 不存在时静默回退（P2-12）

`sh_run` 以前 spawn 失败才报错，或者干脆落到宿主进程的当前目录。现在先校验
`cwd` 是目录，否则直接返回「cwd 不存在或不是目录：…」，不再替用户猜目录。

### 6. 允许盘符根时子路径被误拒（P2-13）

`withinRoots` 以前用字符串前缀判断，`C:\` 这种根会算错。现在先 `realpath`，再用
`path.relative(root, target)` 判断「不以 `..` 开头且不是绝对路径」，盘符根、UNC 根、
POSIX `/` 都一致。

### 7. Python 板子的单实例与任务上限（P2-14 / P2-15）

- 锁从「state + 端口」改为只看 **state 的真实路径**：同一份 `state.json` 只能有一个
  写入者，换端口也起不来第二个；同端口仍由 `SO_EXCLUSIVEADDRUSE` 挡。
- `MAX_TASKS` 从只卡 `seed` 扩到 `create` 与「claim 未知任务时自动建单」，并支持
  `GP_BOARD_MAX_TASKS` 覆盖（测试用）。

### 测试

- `solo-board-smoke` 新增 S9（holder 不符 409）、S10（`__proto__` 不污染、任务可见）。
- `shell-guard-smoke` 新增 G6（cwd 不存在报错）、G7（盘符根白名单）。
- `ui-guard-smoke` 12/12（新增 uiAllowedHosts 名单内放行、名单外 403）。
- `board-server-smoke.py` 新增 P2-14、P2-15，共 23 项全过。
- 全量：plugcheck 16/13、reload A/B/C、ui-guard 12/12、state-file 16/16、
  config-persist 9/9、solo-board、solo-bootstrap、shell-guard、dispatch 80/80、
  board smoke、acceptance 全部通过。

### 这一版没做

- P1-5（过期恢复日志绑错远端，需要按轮次重建证据）与 P2-9（终态同步只看最近 200 条，
  需要分页接口）留到 v2.0.7。

## v2.0.5 — 2026-11-12

## v2.0.5 — 2026-11-12

worker-3 的两个真实问题 + 首次安装的模型指引。这一版没有改协议，只让「坏掉时看得出下一步」。

### 1. 左侧又出现「远程同事」面板

不是作业板新增的 UI，而是 worker-3 上的 `dsh-remote-agent` 处于**半旧状态**：`package.json`
写着 0.9.12，但 `lib/client.js` 里没有 `SHOW_REMOTE_PANEL = false` 这一段（0.9.12 才有），
于是它按旧代码注册了 `sidebar.panellist` 与 `main` 两个槽。

处置：用主机 0.9.12 的 `lib/client.js` 覆盖 worker-3 的同名文件（原文件留 `.bak-panel`），
刷新页面后入口消失。作业板自己的 DOM 隐藏逻辑仍在，但它只在面板加载后每 1.5s 扫一次，
不能替代插件侧的开关。

### 2. 第一次安装「拉不起模型」

全新 profile 里常常没有 `agent-default-model` 块，DSH 会退回默认路由
`deepseek-official`；那台机器上又没有 API key，于是 agent 任务报
`no API key for provider route "deepseek-official"`。用户看到的是「装完就用不了」。

两处修：

- `worker-3-onboard.ps1` 在写 team / remote-agent 之后补一个 `agent-default-model` 块
  （`provider: deepseek-account`、`model: deepseek-flash`、`reasoningEffort: max`）。
  账号仍要在那台机器的 DSH 里登录一次——脚本不代持凭据。
- 插件 `syncRemote` 在把副机失败写回看板时，识别 `no api key` / `no key for provider` /
  `transport failed` / 裸代码 `TRANSPORT`，追加「该副机模型不可用（未登录/未配置，或网络不通）：
  在那台机器上登录账号、检查代理后重试」。原始报错保留，只补一句提示；文案同时覆盖
  鉴权与网络两种可能，不替操作者下结论。

### 验证

- `dispatch-recovery-smoke` 新增 R26（message 形式）、R26b（只有 code=TRANSPORT）、
  R26c（远端状态为构造器名时不得当成终态写回），**80/80**。
- `plugcheck` 16 工具 / 13 路由；`ui-guard-smoke` 10/10。
- 主机与 worker-3 均无需改协议；worker-3 的 `client.js` 替换已实机执行并复核
  （`findstr "SHOW_REMOTE_PANEL = false"` 命中）。

## v2.0.4 — 2026-11-12

一次「测试污染 + 盲信配置」的修复。v2.0.3 重启后 doctor 报 `板子连不上：fetch failed`，
板子本身正常（127.0.0.1:8965 与 <board-host>:8965 都返回 200），根因是两件事叠加：

1. `scripts/plugcheck.mjs` 也 `apply` 插件，但没隔离 `DSH_TEAM_STATE_DIR`，把
   `boardUrl: http://127.0.0.1:1`（故意不可达）和测试 token 写进了真实
   `~/.dsh/dsh-team/config.json`；配置文件又比 patch 优先，重启后插件就拿着死地址。
2. `baseUrl()` 对 `config.boardUrl` 是**盲信**的（`if (boardBase) return boardBase`），
   不探活、不回落 —— 死地址会让整个插件永远连不上板子，面板只显示 fetch failed，
   看不出是配置问题。

### 改了什么

- `baseUrl()` 对来自配置的地址先 `probeBoard`，不可达就 trace 并重新探测（pin → 候选）。
- `plugcheck.mjs` 使用临时状态目录，并在结束时清理；同类 smoke（reload/ui-guard/
  config-persist/dispatch/solo/shell）此前已隔离，这次补齐最后一个漏网的。
- 已把宿主真实 `config.json` 的 `boardUrl` 从 `http://127.0.0.1:1` 修回
  `http://127.0.0.1:8965`。

### 测试

- plugcheck 16/13、reload A/B/C、ui-guard 10/10、state-file 16/16、config-persist 9/9、
  dispatch 76/76、solo 10+5、shell-guard 10 项、board smoke 19 项、acceptance 11 项。
- 重启后 doctor 应无 `board` error（worker-2 离线仍会给 workers 警告）。

## v2.0.3 — 2026-11-12

两位复审专家（AI 生成代码安全审计师 / 代码审查工程师）对 v2.0.2 改动逐行复核后，
确认了 2 个高危、1 个中高、4 个中危和若干低级问题。这一版全部修掉，并**纠正 v2.0.2
里一条记错的结论**：Python 板子的 `do_claim` 本来就允许「认领未知任务时自动建单」
（Host 统一派工靠它占位），v2.0.2 改成 404 反而与它不一致，本版恢复自动建单。

### 改了什么

1. **solo 自举不再把存档降级成 `solo:false`（高）**——首次 `persistTeamConfig()` 在
   solo 启动前执行，旧写法 `snap.solo = !!soloBoard` 此刻恒为 false；只要 solo 启动
   失败、临时设置 `DSH_TEAM_SOLO=0`、或进程在 listen 前退出，存档就永久停在
   `solo:false` + 旧随机端口，下次启动判定「已配置」不再起板子，用户再也连不上。
   现在单独维护 `soloIntent`（存档意图，含 2.0.1 无 `solo` 键的兼容判定），
   只有「显式配置 token/boardUrl」才写 `solo:false`；启动失败只记日志，不改存档。
2. **`allowAllRoots` / `envPassthrough` 真正接进 apply（中高）**——这两个键以前只在
   `registerShellTools` 的参数里存在，`cfg` 与 `TEAM_CONFIG_KEYS` 都没有，写进 patch
   也不生效；`envPassthrough` 完全不可用。现在两者进入 `cfg` 与存档白名单，
   两处 `registerShellTools` 调用都显式传参；`shell-guard-smoke` 增加 G5/G5b，
   从 `apply` 一路测到 `sh_read`，不再绕开接线。
3. **claim 恢复自动建单**（中）——见上；`create` 校验 `TASK_ID_RE`，非法 id 返回 400。
4. **任务上限只算活跃任务**（中）——`MAX_TASKS` 改为 `MAX_ACTIVE_TASKS = 5000`
   （只计非终态），加载时清理 30 天前的终态任务（`pruneTerminal`），5000 条 done
   不再把新任务永久卡在 413。
5. **solo 任务的键安全**（低）——`tasks` 改为 `Object.create(null)`，`hasOwn`/`getTask`
   替换裸取键，`__proto__` / `constructor` 不会再造幻影任务或误报「已存在」。
6. **shell 拒绝文案分情况**（中）——空白名单时说「没有配置 allowedRoots」并给出两条
   放行路径，不再误报「路径不在白名单」。
7. **`set-team-config.ps1` 备份不覆盖**（低）——备份名精确到毫秒，重名自动加 `-1`、
   `-2`，`Copy-Item` 去掉 `-Force`。
8. **POSIX 环境变量补齐**（中）——`ENV_KEEP` 增加 `HOME`/`TMPDIR`/`USER`/`LOGNAME`/
   `PWD`/`LC_ALL`，以及代理变量与 `SSH_AUTH_SOCK`、`NODE_EXTRA_CA_CERTS` 等。
9. **文档纠正**——README 与 `docs/issue-10/08-exec-policy.md` 里「`allowedRoots` 空 =
   不限制」改为「空白名单默认拒绝，需显式 `allowAllRoots`」；`lib/index.js` 导出的
   `name` 改为 `dsh-job-board`；`package.json` 的 `files` 补 `scripts/ui-guard-smoke.mjs`。

### 测试

- `solo-board-smoke`：S3b/S3c 覆盖「未知任务自动建单」，S3d 原型键、S3e 非法 id，
  S7 预置 5001 条 done 仍可建单。
- `solo-bootstrap-smoke`：B6 断言 `solo:true` + 可达 + token 沿用 + 任务跨重启仍在；
  B7 覆盖「临时 `DSH_TEAM_SOLO=0` 不降级存档、恢复后仍起板子」。
- `shell-guard-smoke`：G5/G5b 走 `apply` 集成路径。
- 全量回归：plugcheck 16/13、reload A/B/C、ui-guard 10/10、state-file 16/16、
  config-persist 9/0、dispatch 76/76、board smoke 19 项、acceptance 11 项全过。

## v2.0.2 — 2026-11-12

一次「审计 + 事故」合并修复：1 个高危（solo 重启失联）、1 个改名遗留（worker-3 起不来）、
3 个中危（任务凭空生成、脚本注入/半截写、shell 白名单 fail-open），外加一个环境变量收敛。

### 改了什么

1. **client bundle 的模块 id 改成包名**（`lib/client.js`）——这是 worker-3「装完重启 DSH
   客户端起不来、要屏蔽插件才能启动」的原因。改名后 loader 按包名注册客户端模块，
   而 `id` 还是 `dsh-team`，客户端找不到模块就整个界面挂住。现在 `id: 'dsh-job-board'`，
   跟 `dsh-remote-agent` 的写法一致。
2. **solo 第二次启动不再失联**（`lib/index.js` + `persistTeamConfig`）——solo 板子用
   `port: 0` 随机端口，第一次启动把 `boardUrl` 写进 `config.json`；重启后 `cfg.token` /
   `cfg.boardUrl` 都有值，旧逻辑判定「已配置」就不起板子，结果指向一个已经死掉的端口。
   现在存档里带 `solo: true` 时视为自举用户，照样重新起板子、沿用存档 token、把新地址
   写回去（任务在 `solo-board.json` 里，不会丢）。
3. **`claim` 不再凭空造任务**（`lib/solo-board.mjs`）——对不存在的 `task_id` 返回 404，
   与 `tools/board_server.py` 对齐；`create` 增加 `MAX_TASKS = 5000` 上限。
4. **`set-team-config.ps1` 防注入 + 原子写**——值统一经 `YamlQuote`（拒绝换行、
   单引号转义成 `''`），写盘改为 `$path.tmp-setteam` + `Move-Item -Force`，
   避免写一半把 patch 截断（这个项目已经丢过两次配置）。
5. **shell 白名单 fail-closed + 环境变量收敛**（`lib/shell.js`）——`allowedRoots` 为空
   且没有显式 `allowAllRoots: true` 时，`sh_read` / `sh_write` / `sh_list` / `sh_run`
   的 `cwd` 一律拒绝（以前空白名单等于全盘放行）；子进程不再继承整个 `process.env`，
   只透传 `PATH`、`SystemRoot`、`TEMP` 等基础变量，需要别的用 `envPassthrough` 显式列。

### 测试

- 新增 `scripts/shell-guard-smoke.mjs`（G1–G4，8 项）：空白名单拒绝、显式放行、
  私密环境变量不外泄、`envPassthrough` 生效。
- `solo-board-smoke` 增加 S3b（claim 不存在 → 404）；`solo-bootstrap-smoke` 增加
  B6/B6b（同目录二次 apply 仍能起 solo、token 沿用存档）。
- 全量回归：plugcheck 16/13、reload A/B/C/D、ui-guard 10/10、state-file 16/16、
  config-persist 9/0、dispatch 76/76、board smoke 19 项、acceptance 11 项全过。

### 升级注意

- **worker-3 / 从 git 安装的机器**：删掉旧的 `node_modules/dsh-team`（如果还在），
  重新 `dsh plugin add github:example-owner/dsh-job-board`，重启 DSH。
- 主机：本次也要重启 DSH 才会加载 2.0.2（旧进程里还是 1.4.1）。

## v2.0.1 — 2026-11-11

修 v2.0.0 漏掉的一处改名：**包内 `cordis.patch.yml` 的 `name` 还是 `dsh-team`**。

### 为什么会这样

`package.json` 的 `name` 只决定 npm 包名和安装目录；真正让 loader 去解析哪个模块的，是
包内 bundle patch 里 `- insert: - name: '...'` 这一行。v2.0.0 改了前者、漏了后者，于是：
- 本机：profile 里原来的 `dsh-team` 还在，旧实例继续跑，看不出问题；
- worker-3：从 git 装了 `dsh-job-board`，但 patch 让 loader 去找 `dsh-team` 模块，
  找不到（或找到另一个同名 npm 包），表现就是「装了但名字还是旧的 / 起不来」。

### 改法

- `cordis.patch.yml` 的 `name: 'dsh-team'` → `name: 'dsh-job-board'`；
- 文件头注释同步改名；
- 版本 2.0.1。

### 验证

`npm pack --dry-run` 里 `cordis.patch.yml` 内容已更新；本地 profile 的 `- id: team`
覆盖块不受影响（它只覆盖 config，不声明 name）。装完仍需重启 DSH。

## v2.0.0 — 2026-11-11

改名：`dsh-team` → **`dsh-job-board`**（仓库同名）。功能不变，只动名字与安装方式。

### 为什么

- npm 上 `dsh-team` 已经被另一个无关的「Agent Teams」插件占用（0.2.11，周边还有
  `dsh-team-control` / `dsh-team-hub`）。从市场或 `dsh plugin add dsh-team` 装，
  解析到的是别人的包，版本对不上就装不上或装出四不像。
- 兼容名字里带 `team` 的候选也被占了：`dsh-ops-board` 对应 `ZJR24/dsh-ops-board`
  （11/06，项目看板）。`dsh-job-board` 在 npm 与 GitHub 都空着。

### 改了什么

- `package.json` 的 `name` → `dsh-job-board`，`repository` / `bugs` / `homepage`
  指向 `https://github.com/example-owner/dsh-job-board`；版本直接跳 **2.0.0**
  （包名变了，按 semver 算破坏性变更，装法也要跟着换）。
- GitHub 仓库已改名，旧地址 `example-owner/dsh-team` 由 GitHub 重定向；
  README 的安装命令、`dsh.profile.bundles` 说明同步改。
- 本机 profile：依赖 `dsh-job-board: file:C:/work/dsh-job-board`，
  bundles 里把 `dsh-team` 换成 `dsh-job-board`；旧的 `node_modules/dsh-team`
  不再被任何东西引用（重启后可以删）。

### 没改什么（有意保留，避免老配置失效）

- 状态目录仍是 `~/.dsh/dsh-team`（journal、pendingAttach、config.json、solo 板子状态都在里面）；
- 环境变量仍是 `DSH_TEAM_*`（`DSH_TEAM_STATE_DIR`、`DSH_TEAM_SOLO`、`DSH_TEAM_BOARD_CANDIDATES` 等）；
- Cordis patch 的实例 id 仍是 `- id: team`，工具名仍是 `board_*` / `sh_*`；
- 板子服务、doctor、路由、面板行为与 v1.5.3 完全一致。

### 迁移

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $dsh plugin --profile desktop add 'github:example-owner/dsh-job-board'
# 确认 profile package.json 的 dsh.profile.bundles 里是 dsh-job-board
# 重启 DSH
```

数据不会丢：token、机器名、派工记录都在原来的状态目录里，插件按同一套键读取。

## v1.5.3 — 2026-11-11

把 R21 从「看时序」改成「看结果」，并把 holder 语义补到真板子的 smoke 里。

### 修了什么

- **R21 在 ubuntu-latest 上偶发失败**（v1.5.2 的 CI）。断言原来是
  `holderConflict >= 1`，但两个实例的 tick 谁先谁后决定了第二个实例会不会真的
  发出第二次 take：A 先 take 成功后任务就是 `claimed`，B 的候选过滤只取
  `queued/stale`，会直接跳过、不产生 409。于是同一条正确行为有时 0 次冲突、
  有时 1 次。现在断言的是可观测结果：`dispatch === 1 && remoteTasks.length === 1`
  （只派一次、远端只有一条任务），时序细节只写进失败信息。
- **真板子 smoke 补 holder 用例**：同机两个实例（holder 不同）对同一条任务先后
  `/api/take`，第二个必须 409「已被同机的另一个实例占住」。这条以前只在
  fake-board 里测过，真板子没覆盖；R21 放软之后就由它来守 409 语义。
  用例里 `/api/create` 需要显式 `dispatch: 'auto'`，否则 `do_take` 会以
  「不是自动派发任务」拒绝（第一次跑就踩到了）。

### 验证

plugcheck 16/13、reload A/B/C、ui-guard 10/10、state-file 16/16、
config-persist 9/0、solo 10+5、dispatch **76/76**、board smoke 19 项全过、
acceptance 11/11。`windows-latest` 与 `ubuntu-latest` 双绿。

## v1.5.2 — 2026-11-11

市场复验的第一条收尾 + 配置脚本。

### 改动

- `lib/index.js` 的 `BOARD_CANDIDATES` 不再硬编码作者的局域网地址
  （`<host-pc>:8965`、`<board-host>:8965`）。默认只探 `127.0.0.1:8965`；
  内网/远程候选地址改用环境变量 `DSH_TEAM_BOARD_CANDIDATES`（逗号分隔）或
  `DSH_BOARD_URL` 指定。这是市场第一次复验留下的最后一条（「删掉两条内网候选地址」）。
- 新增 `scripts/set-team-config.ps1`：自动找 profile、upsert `team` 块、写前备份、
  写后复核。起因是手粘 YAML 时聊天工具会把 `'` 换成弯引号 `‘ ’`，PowerShell
  字符串永远不闭合，终端卡在 `>>` 续行——这种问题不该让人靠手改文件解决。
  - `-List` 只看各 profile 有没有/重不重复 team 块；
  - `-Profile desktop -BoardUrl ... -Token ... -Machine worker-3 -Role observer` 写入；
  - `-DryRun` 只打印不落盘。

### 验证

`set-team-config.ps1` AST 解析通过；临时 profile 上实测两条路径（更新已有块、追加新块）
均通过，字段与其它条目保持不动。回归全绿：plugcheck 16/13、solo smoke 10+5、
dispatch 76/76、board smoke 17/17、acceptance 11/11。

## v1.5.1 — 2026-11-11

打包漏文件：`package.json` 的 `files` 里没有 `lib/state-file.mjs`。

### 为什么

`lib/index.js` 静态 import 了 `./state-file.mjs`，但 `files` 只列了 index/client/shell/solo-board
四个文件。`dsh plugin add github:...` 走 pnpm 的 git 安装，会按 `files` 打包（packlist），
装完 Host 半边会因缺模块加载失败——市场 review 也是因为这条打回的。npm 安装同理。

### 改动

- `files` 改成 `"lib/"`，整目录收进来，以后再加 `lib/` 下的文件不会再漏。
- README「装」一节改正：仓库现在**带** `tools/board_server.py`（多机用），单机则由
  v1.5.0 的 `lib/solo-board.mjs` 零配置自举；不再写「仓库不含该服务」。

### 验证

`npm pack --dry-run` 确认包含 `lib/state-file.mjs`；`node --check` 全过；回归全绿
（plugcheck 16/13、solo smoke 10+5、dispatch 76/76、board smoke 17/17、acceptance 11/11）。

## v1.5.0 — 2026-11-11

零配置也能用：第一次启用时，插件自己在 127.0.0.1 上起一个最小板子。

### 为什么

用户从插件市场装完 dsh-team 直接启用时，profile 里没有 `team` 配置（没有 token、
没有 boardUrl），过去的体验是**面板全空 + 板子 401**。要用起来得同时凑齐三样：
一台机器上跑着 Python 板子、拿到 board token、手改 `cordis.patch.yml`。这三道门槛
对「只想在一台机器上看看」的人完全不成立，worker-3 上就是这样卡住的。

### 改动

- 新增 `lib/solo-board.mjs`：随包的 Node 最小板子，只做 solo 需要的子集——
  `create / claim / take / untake / attach / mark / beat / release / caps / metrics /
  say / seen`，语义对齐 `tools/board_server.py`（take 守 `dispatch=auto`、holder 冲突
  409、mark 的身份校验与状态白名单、release 归属、caps/metrics 大小上限）。
  **只绑 `127.0.0.1`**，token 默认 `randomBytes(24)` 随机生成，`timingSafeEqual` 比较；
  状态写 `<stateDir>/solo-board.json`（tmp+rename、0600）。
- `lib/index.js`：零配置（`!cfg.token && !cfg.boardUrl`）时自动 `startSoloBoard`，
  把生成的 token/boardUrl 写进第二层配置 `config.json` 并 trace
  `solo 板子已启动 …（仅 127.0.0.1，token 自动生成）`；`baseUrl()` 首次调用前 await 它
  就绪；cleanup 时关闭监听（状态文件留着，下次接着用）。
- doctor：新增 `solo` 信息项（显示地址与状态目录），响应带 `solo: true|false`；
  有 solo 板子时不再误报 `config-token`。
- 显式配了 token/boardUrl 的用户完全不受影响；`DSH_TEAM_SOLO=0` 或配置
  `solo: false` 可关掉自举。

### 边界

- solo 板子只能本机用（进程内、127.0.0.1、随机端口），**不能**替代多机作业板：
  接团队仍要用 `tools/board_server.py` + 共享 token。
- 邀请码 / 首次启用向导还没做（下一版）；现在要接入团队仍是手填 boardUrl+token。

### 验证

新增 `scripts/solo-board-smoke.mjs`（10 项：起板/无 token 只回 ok/401/建认领心路/
重启持久化/close 后不应答）与 `scripts/solo-bootstrap-smoke.mjs`（5 项：零配置自举、
config 写入、无 token 401、cleanup 关监听、显式配置不启 solo），全部通过；回归：
plugcheck `tools=16 routes=13`、reload A/B/C/D、ui-guard 10/10、state-file 16/16、
config-persist 9/9、dispatch-recovery 76/76、board-server-smoke 17/17、acceptance 11/11。

## v1.4.2 — 2026-11-11

doctor 的一个假警报。

### 修了什么

- `lib/index.js` 的 `doctor` 检查读的是 `cfg.boardToken`，而这个字段从来不存在（配置字段叫
  `token`）。后果：**即使 token 配好了，面板也永远报 `config-token 没有配置板子 token`**，
  v1.4.0 上线后一直被当成真的失联。改成 `cfg.token`。
- `scripts/ui-guard-smoke.mjs` 增加断言：apply 时传了 token，`doctor.checks` 里就不得出现
  `config-token`（发版前抓这个 bug 的回归测试）。

### 说明

- 这个 bug 只影响 doctor 的显示，不影响实际鉴权：板子读写、派工、同步一直用的是
  `cfg.token`，所以「面板报错但任务能跑」的怪状态就是它造成的。
- worker-2 本轮未上线（板子 `last_seen` 约 9 小时前，hub 只有 worker-1 一条 Established），
  与本版本无关，等那台机器恢复后重启 DSH 即可。

### 验证

plugcheck `tools=16 routes=13`；ui-guard 10/10；reload A/B/C/D；state-file 16/16；
config-persist 9/9；dispatch-recovery 76/76；board-server-smoke 17/17；acceptance 11/11。

## v1.4.1 — 2026-11-09

配置的第二层兜底：profile patch 被整份重写时，插件不再跟着失联。

### 为什么

2026-11-09 22:57，`C:\Users\<you>\.dsh\profiles\desktop\cordis.patch.yml` 被外部重写成
889 B / 4 条，`- id: team` 与 `- id: remote-agent` 整块消失（当天第二次丢块）。后果不是
「面板报个错」，而是：team 没有 token → 板子 401；hub 退回默认只监听 `127.0.0.1:19387`
→ 两台副机全部掉线、队列排着不动。`dsh-remote-agent` 本来有 `instance.json` 兜底，
但那份文件从来没生成过；team 则完全没有兜底。

### 改动

- **`lib/index.js` 增加 `<stateDir>/config.json`**（`DSH_TEAM_STATE_DIR` 覆盖，默认
  `~/.dsh/dsh-team`）。白名单只存 9 个键：`token`、`boardUrl`、`machine`、`dispatchRole`、
  `allowedRoots`、`dispatchApproval`、`timeoutMs`、`shellTimeoutMs`、`maxOutputBytes`。
  规则：loader/patch 显式给了值 → 以它为准并回写存档（用户改配置仍然生效）；缺省 →
  用存档兜底。这样「谁把 patch 写坏了」不再等于「整机失联」。
- **doctor 更诚实**：新增 `config-saved` 警告（列出哪些键来自存档），响应增加
  `configSource: "patch" | "saved"`。看到这条就说明 patch 又被重写了。
- **`scripts/config-persist-smoke.mjs`**：9 项断言——C1 空配置全部走存档、C2 显式值覆盖
  存档、C3 混合（显式覆盖、缺省续用上一轮写回值）。
- **本机补了 `~/.dsh-remote-agent/instance.json`**（`role: hub`、`listenHost: 0.0.0.0`、
  `listenPort: 19387`、`nodeToken`，ACL 仅本人）：即使 patch 再次丢掉 remote-agent 块，
  hub 仍按存档起在 19387 并认副机的 token。

### 验证

`config-persist-smoke` 9/9；plugcheck `tools=16 routes=13`；reload-smoke A/B/C；state-file
16/16；ui-guard 9/9；dispatch-recovery 76/76；board-server-smoke 17/17；acceptance 11/11。

### 仍未做

- 没查清是哪个宿主组件在重写 patch。下一步：启动时与 canonical 副本对比，缺块就恢复并
  在 doctor 里报错（比「靠人记得恢复」可靠）。

## v1.4.0 — 2026-11-09

运维自愈第一批：让「装没装上、跑没跑对」这件事有据可查，并且撞车时不再整机重启。

### 板子（`tools/board_server.py`，第一次进仓库）

- **权威副本进 git**：以前板子只存在于共享盘 `_tools`，改动不进版本库、CI 也测不到。
  现在仓库里的 `tools/board_server.py` 是源，部署用 `scripts/install-board.ps1`。
- **`/api/health` 带 `build`**：取源文件 sha256 前 12 位。v1.3.11 曾出现「以为 M1 已生效、
  实际旧进程还在服务」的误判；以后先看 `build` 对不对，再谈行为。
- **`scripts/install-board.ps1`**：哈希比较后复制（旧文件留 `.bak-<时间戳>`）→ 停监听端口的
  进程 → 清陈旧锁（锁里的 pid 还活着就拒绝）→ 从 `_dsh/board-tokens.txt` 读 token 启动 →
  25 秒内等 health → 校验 `version=4`、`build` 与源一致、`authTokens` 枚数、
  `singleInstance=true`。日志写 `_board/install-board.log`；支持 `-OnlyCheck` / `-DryRun`。
- **CI 跑板子 smoke**：`board-server-smoke.py` 默认指向仓库副本，Actions 用 Python 3.12 执行。

### 插件（`lib/index.js` / `lib/client.js`）

- **doctor + 面板红条**：新增 `/api/board/ui/doctor`（回环 + 自定义头保护），每 30 秒检查
  配置 token/machine、板子连通与新鲜度（>120s）、在线 worker、hub `/nodes`、降级路由数、
  调度器心跳（>max(30s, tick×5)）、暂停/报错状态。面板在有 error 时显示红条、只有 warn 时
  黄条，逐条给 message 与 hint。
- **路由注册幂等化**：撞 `duplicate route` 时只跳过那一条并记入降级列表（trace + doctor
  上报），工具、定时器、调度器照常启动；非 duplicate 的注册失败仍然整插件回滚。
  以前一次撞名会把 16 个资源全 rollback，只能整机重启（这周发生过两次）。
- **D6 账本收尾**：板子自己的 `reconcile_once` 先把任务标成终态时，`syncRemote` 的终态
  分支不会执行，账本条目以前要等 12h TTL；现在同步时先扫一遍板上终态任务并清账。
- 版本号从 `package.json` 读取并随 doctor 返回，便于对照「部署版本 ≠ 运行版本」。

### 测试

- `board-server-smoke.py` **17/17**（仓库副本，health 含 `build`）。
- plugcheck `tools=16 routes=13`（新增 doctor）；ui-guard **9/9**（doctor 外部 Host 403、
  回环 200）。
- reload-smoke 场景 A/B/D 全过：B 改为「降级加载不抛错、旧路由仍在、cleanup 不误删」，
  新增 D「doctor 单条撞名，其余 12 条照常注册」。
- dispatch-recovery **76/76**：新增 R25（板上已终态 → 账本条目被清，其它条目保留）。
- state-file 16/16；acceptance（fixtures）11/11。

### 部署

- 板子已用 `install-board.ps1` 实跑：旧 pid 43092 → 新 pid 15840，`build` 与源一致，
  `authTokens=1`、`singleInstance=true`。
- 插件仍需重启 DSH 才装载；热重载不会再让整个插件回滚，但旧实例的路由仍优先，doctor 会
  报 `routes` 降级——看到它就该重启，而不是以为已经生效。

### 仍未做

- 板子进程仍由脚本/计划任务守护，没有做成 Windows 服务；`install-board.ps1` 重启期间
  有 1–2 秒不可用（面板会短暂报错）。
- doctor 只做诊断，不自动修复（例如不会自己重启板子或重读配置）。

## v1.3.11 — 2026-11-09

安全修补第三批（复核清单里的 D6 / M1 / M2 / M4 / L2 / F10）。板子改动同样只在本机共享盘
`_tools` 那份权威副本里，git 只记录插件与测试。

### 插件（`lib/index.js`）

- **D6 跨 Host 回写护栏不再是死代码**：板子 `do_attach` 会把 `taker`/`holder` pop 掉，
  旧护栏 `t.taker` 在真板上从来没成立过。新增本机「远端任务账本」
  `remote-owners-<machine>.json`（12 小时 TTL）：attach 成功记 `{taskId, remoteId}`，
  `syncRemote` 发现板上的 `remote_id` 与本机记的不一致 → 判定被别的 Host 重派，跳过回写；
  写回终态后清账。
- **M4 板子地址 pin**：自动探测只在第一次做，成功后写 `<state>/board-url.json`，以后启动
  先试 pin（不再广播式问 `<host-pc>` / `<board-host>` / `127.0.0.1`）。要重新探测
  就设 `DSH_TEAM_BOARD_REPIN=1` 启动一次（或在状态目录删掉 `board-url.json`）。
- **F10 注释修正**：在线判定的心跳来自插件（`remoteSyncMs=6s`），不是计划任务
  `gp_presence` —— 那个任务从来没装过，注释与文档都不该那么写。

### 板子（`board_server.py`，部署在共享盘 `_tools`）

- **M1 身份校验**：`do_mark` / `do_release` 在任务已有 `machine` 时，**非回环**调用必须带
  `machine`（执行机）或 `holder`，否则 400 `identity-required`。以前「双方都提供才比较」
  意味着省略字段就能绕过 —— 持 token 者可关掉任意任务。`do_POST` 注入 `__client`
  供判断，本机 GUI/插件走回环不受影响。
- **M2 抗打**：连接 `settimeout(15)`（半开连接最多占 15 秒）；并发槽
  `BoundedSemaphore`（`GP_BOARD_MAX_CONN`，默认 32），满了回 `503 Busy`。
- **L2 大小上限**：`caps` 8 KB、`metrics.live` 4 KB（超了 413）、`seed` 单次最多 200 条、
  任务总数最多 5000。合并后的 caps 也卡 2× 上限。

### 测试

- `dispatch-recovery-smoke` **74/74**：R19 改成账本语义（板上 `remote_id` 被改写 →
  `mark=0`、板上状态不被覆盖）。
- `board-server-smoke.py` **17 项**：新增 L1（无 token 的 health 只有 `ok`）、M1（局域网
  匿名 mark/release 400、带 machine 放行）、L2（caps/metrics/seed 三个 413）。
- plugcheck `tools=16 routes=12`；reload-smoke A/B/C；state-file 16/16；ui-guard 7/7；
  acceptance（fixtures）11/11。

### 仍未做

- D6 的账本只覆盖「本机派过的任务」；从未由本机派过的任务不追踪（这是预期：本机本来
  就不该回写它）。
- M2 只限并发、不排队；L2 的 seed 上限是条数不是字节。
- 板子改动需要重启进程才生效（`board_server.py` 不在 git 里，部署说明见
  `docs/issue-10/08-exec-policy.md` §13.3）。

## v1.3.10 — 2026-11-09

安全修补第二批（上一轮复核里"能当场改代码"的 7 项），外加两处测试保真修复。

### 插件（`lib/client.js`）

- **D3 暂停失败不再继续归档**：以前宿主回 `paused:false` 或暂停接口 404 时，`paused`
  恒为 false 却继续 release —— 副机在跑、板上已 superseded，同步器也不再 watch 它（幽灵
  任务）。现在两次暂停都没成功就**直接中止**并给出可读提示。
- **D4 `runCleanup` 补 try/catch/finally**：任何一步抛错都不会再把 `cleanBusy` 卡在 true
  （按钮永久变灰），`finally` 里统一 `setCleanBusy(false)` 并尽力 `pauseDispatch(0)`。

### 板子（`board_server.py`，部署在共享盘 `_tools`）

- **F1 单实例锁按端口隔离**：锁文件名从 `state.json.lock` 改成 `state.json.<port>.lock` ——
  只按 state 路径加锁时，换一个 `--state` 就能再起一个进程绑同一端口。另加
  `BoardServer(ThreadingHTTPServer)`：`allow_reuse_address=False` + Windows
  `SO_EXCLUSIVEADDRUSE`，绑定失败打印「绑定 xxx 失败」并以 1 退出。
- **F3 机器名大小写归一**：`do_mark` / `do_beat` / `do_release` 两侧都过 `_canon_machine`
  再比 —— 以前 `worker-1` 认领的任务，`worker-1` 永远 409，客户端再也更新不了自己的任务。
- **F9 reconcile 失败不再静默**：扫描异常写入 `RECONCILE_ERROR` 并在 `/api/health`
  的 `reconcileError` 回显、stderr 打一行；恢复后自动清空。

### 脚本

- **F5 `team-hardening.ps1` 键级 upsert**：只改自己负责的 9 个键，`writeTimeoutMs` /
  `dispatchTickMs` / `unknownGraceMs` 等未被管理的键与注释原样保留（以前整块重写会静默丢掉）。
- **F7 `自驱.ps1` release 失败不再带走守护进程**：四处 `Invoke-BoardAction '/api/release'`
  收敛成 `Release-Task`，失败写 `_pending-releases.jsonl`，下一轮 `Replay-PendingReleases`
  自动补报；不再以码表外的 exit 1 退出。

### 测试

- `scripts/fake-board.mjs` 的 `/api/mark` 补上归属校验（以前完全不校验，D2 那类 bug
  在 smoke 里永远测不出来）：machine 规范化比较、holder 精确比较，均只在双方给值时生效。
- `dispatch-recovery-smoke` 新增 **R24**：待补绑任务归执行机（worker-2）、调度器是 host，
  远端任务已消失 → 必须按执行机名 mark 成 failed 并清掉待补绑记录（**74/74**）。
- 新增 `scripts/board-server-smoke.py`：真板子契约测试 —— ①同端口不同 state 的第二实例
  必须拒绝启动；②`worker-1` 认领后 `worker-1` 可 beat/mark/release、`worker-2` 仍 409。找不到板子
  脚本（CI 的 Linux runner）时跳过并 exit 0。

### 仍未做（下一轮）

D6（`syncRemote` 的 taker 护栏是死代码）、M1（mark/release 省略字段绕过归属）、
M2（无 socket 超时/并发上限）、M4（boardUrl 自动探测）、L2（caps/metrics 无上限）、
F10（`gp_presence` 计划任务仍不存在）。

## v1.3.9 — 2026-11-08

安全修补第一批（三专家复审的必改项 + 共享盘秘密清理）。这一版的目标不是"再加功能"，而是把
上一轮审计里能当场关掉的洞关掉，并把"令牌被写进日志"这条路一起堵上。

### 插件（`lib/index.js`）

- **D1 修掉 `HUB_TASKS_LIMIT` 的作用域 bug**：它原来只在 `reconcileUnknownDispatches` 的
  IIFE 里声明，`escalateExpiredJournal` 引用它会抛 `ReferenceError`，而 `escalateExpiredJournal`
  排在队列循环之前 —— 每 tick 都会把整轮派工打断，且日志只有一句 `dispatch loop error`。
  现在 `HUB_TASKS_LIMIT` 提到模块级，两份内联的"反查窗口是否覆盖发出时刻"判断合并成
  `hubWindowCoversTime(rows, since)`（D5 判据不一致一并修掉）。
- **D2 修掉多机部署的 mark 归属错**：`attachTask` 与 `retryPendingAttach` 的
  `/api/mark {status:'failed'|'blocked'}` 原来传 `machine: cfg.machine`（调度器自己的名字），
  而板子比的是执行机名字 ⇒ 多机部署必然 409、任务卡在 claimed、待补绑记录清不掉。
  现在分别传 `machineName` 与 `info.machine || cfg.machine`。

### 板子（`board_server.py`，共享盘）

- **入站与出口双重脱敏**：新增 `_SECRET_RULES` / `redact()` / `redact_obj()`，覆盖
  `nt_…`、`ghp_…`、`github_pat_…`、`sk-…`、`AQ.…`、独立 40 位十六进制与
  `x-board-token` 一类键值行。`/api/board` 出口整体过滤；`reconcile_once` 拼 note 前过滤；
  `say`/`create`/`mark`/`release`/`claim` 的文本在**写入边界**就过滤 —— 明文不再落进
  `state.json`，也就不会被镜像同步出去。
- **`/api/health` 公开面收敛**：无 token 只回 `{"ok":true}`，任务数、令牌枚数、版本、路由表
  这些侦察信息要带 token 才给（守护脚本只判 `ok`，不受影响）。
- **请求体与租约收敛**：`MAX_BODY_BYTES = 1 MB`（超限直接读空，不再把线程挂住）；
  `_minutes()` 把租约夹到 1–1440 分钟（负数会让任务立刻过期，非数字会把异常回显成 500）。

### 运维

- 共享盘 `_keys/gemini.txt`（明文 Google key）已移出共享盘，改放本机
  `%USERPROFILE%\.dsh\secrets\gemini.txt`（ACL 只给当前用户）；`setup-modlens.ps1` 的默认
  密钥路径同步更新。**密钥本身仍需到上游撤销重建**。
- 共享盘里的旧 `nt_…` 已替换为 `<nodeToken>`；新增 `_tools\scan-share-secrets.ps1`
  做日常扫描（真实令牌形状 → ERROR，字段名/占位符 → INFO）。

### 验证

`node --check` / plugcheck `tools=16 routes=12` / reload-smoke A-B-C / dispatch-recovery 71/71 /
state-file 16/16 / ui-guard 7/7 / acceptance 11/11（acc-11 1.09s）。
运行时：无 token `/api/health` → `{"ok":true}`；含假令牌的 `say` 文本在 `/api/board` 里显示为
`<redacted>`，原始串不出现。

### 仍未做（需要窗口/重启）

- 副机 `dispatchApproval` 是否改 `manual`（会中断自动派工，等用户拍板）。
- 板子 8965 的防火墙收窄到三台机器。
- 第 2 层：分档 token、任务级 claimSecret、exec 白名单、日志走 hub 不走共享盘。

## v1.3.8 — 2026-11-08

CI 修红。v1.3.6 的 acc-11 在本机是绿的、在 GitHub Actions 两个平台都是红的，原因是**两者跑在
不同的"身份状态"上**：

- `reportCaps()` 有个前置闸门 `identityState().assessed` —— 本机没做过评估就跳过上报，以免把
  一台没评估过的机器写进板子。本机 `~/.dsh-board/identity.json` 是早前评估留下的，所以 acc-11
  等上线瞬间就成功（0.84s）；CI runner 上没有这个文件，caps 永不发出，10 秒后报
  `本机迟迟没在板子上线（caps 没上报）`。
- 同样的问题也意味着 **acc-11 在本机是假绿的**：它测的不是"插件会自己上报"，而是"这台机器
  以前评估过"。

### 改法

1. `lib/index.js`：身份目录支持 `DSH_TEAM_IDENTITY_DIR` 覆盖（默认仍是 `~/.dsh-board`），
   验收才能在一个干净的"未评估"状态下跑。
2. `scripts/acceptance.mjs`：acc-11 把 `DSH_TEAM_IDENTITY_DIR` 指到临时目录，并显式调用
   `board_assess { force: true }` —— 这正是真部署里"新机器第一次上线"的路径，比等一个
   历史文件更接近现实。
3. 等上线的轮询从 40 次放宽到 60 次（15 秒），给慢 runner 留余量。

### 验证

| 检查 | 结果 |
| --- | --- |
| 本机有 `identity.json` 时 `node scripts/acceptance.mjs` | 11/11，acc-11 0.78s |
| **把 `identity.json` 移走**再跑（等价 CI） | 11/11，acc-11 1.11s |
| `plugcheck` / `reload-smoke` / `dispatch-recovery` / `state-file` / `ui-guard` | PASS / A+B+C / 71/71 / 16/16 / 7/7 |

## v1.3.7 — 2026-11-08

三方复审里**不需要重启**的那批。两条都是"别人能替我动手"的口子，先关掉。

### 修好的

1. **安全 F1 — 插件 GUI 的写通道没闸门（Critical）**：`/api/board/ui/*` 只抓 Cookie，不校验
   Host / Origin / 自定义头。任何能打到 `127.0.0.1:<GUI 端口>` 的页面都能建一条
   `mode=exec, dispatch=auto` 的任务，等于在所有副机上执行 PowerShell。现在每个 handler 前
   过 `uiGuard(req)`：Host 必须回环或在 `uiAllowedHosts`、带 `Origin` 时必须同源、非 GET 必须
   带 `x-dsh-team-ui: 1` + JSON Content-Type。面板自己（`lib/client.js`）已统一带上。
2. **F3/F9 — TTL 升级会用截断列表断言"远端没有"**：`escalateExpiredJournal()` 补上
   `absenceProvable()`（`/tasks` 未截断，或最老一条 `updatedAt` 早于 `sentAt - 5s`）；否则只做
   `blockRetryAt = now + 60s` 并留日志。同轮刚补绑成功的任务（`attachedThisRound`）不再被
   escalate 误标 blocked。
3. **B4 — 假板子语义向真板子对齐**：`take` 写 `taker`、`attach` 置 `running` + 刷 240 分钟
   lease + 清 `taker/holder/dispatch`、`mark` 加状态白名单且 `queued` 时清 `remote_id`。
   这几条之前让 `holderIsUs` / `takerIsUs` / 跨 Host 回写守卫在验收里全是零覆盖。
4. **脚本卫生（安全 F2 的后续）**：`team-hardening.ps1` 输出打码（以前把含 token 的整块配置
   打进 stdout，而 stdout 会落进共享盘 `_remote-logs`）；`_remote-logs` 里已有的两条明文已替换。
   `board_guard_keepalive.ps1` 探活改 `/api/health`（`/api/board` 要 token，401 会让守护每
   10 分钟被误杀）；`board-presence.ps1`、`自驱.ps1` 的读写都带 `x-board-token`。
5. **ACL（安全 F4/F5）**：`_tools` / `_board` / `_remote-logs` 不再继承
   `Authenticated Users:(M)`，显式只留本机所有者与共享盘服务账号可写、`Users` 只读执行；
   `C:\Users\Public\gp_*_hidden.vbs` 的 `INTERACTIVE/SERVICE/BATCH` 降到只读；
   `<repo-root>\_tools\gp-daemon.ps1` 去掉 `Authenticated Users` 写权。

### 没做的（F11，判定为非缺陷）

`syncRemote()` 读 `t.taker` 做归属护栏，而 `do_attach` 会 `pop("taker")` —— 但 attach 之后任务
本来就归本机，护栏只在任务被别的 Host 重新认领（taker 被重新写上）时才需要，所以不改。

### 验证

| 检查 | 结果 |
| --- | --- |
| `node scripts/ui-guard-smoke.mjs` | 7/7 |
| `node scripts/plugcheck.mjs` | PASS tools=16 routes=12 |
| `node scripts/reload-smoke.mjs` | 场景 A/B/C 全部通过 |
| `node scripts/dispatch-recovery-smoke.mjs` | 71/71 |
| `node scripts/state-file-smoke.mjs` | 16/16 |
| `node scripts/acceptance.mjs`（fixtures + 默认素材） | 10/10 + acc-11 |

### 还要重启才能做的

hub nodeToken 轮换（旧值在公开 git 历史里）、board token 再轮换（当前枚在 `_remote-logs` 里
出现过）、仓库历史清 token（filter-repo 强推或转 private + 撤 PR）。

## v1.3.6 — 2026-11-08

三方复审（代码审查 / 遗留系统 / 安全审计）后的第一批修复。**派工与同步共用闸门**是本版最重的一条：
它让"远端跑完了、板上永远收不到"变成随机现象，而验收恰好跑在绿的半边。

### 修好的

1. **B1 派工与同步互相饿死（Critical）** — `dispatchState` 拆成 `dispatching` / `syncing` 两个闸门。
   以前共用一个 `busy`，语义还是"忙就丢弃"：`dispatchTickMs === remoteSyncMs` 时两个定时器落在同一
   timers phase，dispatch 在第一个 `await` 让出时 `busy` 仍为 true，同一轮里的 sync 回调直接
   `return` —— 远端终态永远不回写。实测修前 `node scripts/acceptance.mjs` 三次两红
   （`acc-11 … 16.39s 同步回写没发生（板子 status=claimed）`），修后三次全绿（0.83s）。
2. **B2 真板子模式不再跑派工用例** — acc-11 在真板子模式下默认 `跳过`：它会建一条 `dispatch:auto`
   的任务并让它跑在真机上，而测试本身没有收尾职责。要真跑必须显式 `GP_ACCEPT_ALLOW_DISPATCH=1`。
3. **B3 "只派一次"现在有断言** — 假 hub 加 `GET /api/_test/stats`（`dispatchCount`/`remoteCount`/
   `remoteIds`），acc-11 在 done 之外断言"只派了 1 次、远端只留 1 条"。以前只看 `remote_id` 非空，
   重复派工留下最后一条也能过。
4. **F2 接管者删不掉记录（High）** — `journalDrop` 以前死认 `rec.holder`：接管者按"崩溃处理"
   拿到了处理权，却在这里被否掉，记录一路留到 TTL；之后每一轮都命中远端并重新 attach，板上
   done 被翻回 running、lease 无限续期。现在与 `holderUsable` 同一口径：超 `INSTANCE_TAKEOVER_MS`
   未更新才允许接管删除，并留一行 trace。
5. **F1 认领/澄清不看归属（High）** — `reconcileUnknownDispatches` 循环头加 `holderUsable`，
   `/api/untake`、`/api/mark` 全部带上 `machine` + `holder`。以前 untake 不带 holder，板子那层
   "双方都提供才比较"的校验直接放行，同机第二个实例能把别人在飞的 claimed 任务放回队列再派一条。
6. **板子 do_mark 校验归属** — 与 untake/release 同口径：传了就比对（`machine`、`holder`），
   传了但不匹配回 409；旧版插件不带这两个字段，行为不变。

### 还没修（按复审顺序，另起版本）

- F3 escalate 缺 `absenceProvable` 截断保护；F9 retry/escalate 同 tick 竞态；F8 observer/pause 仍写板子；
  F11 syncRemote 的 taker 护栏在主窗口失效（`do_attach` 会 pop taker）。
- B4 假板子仍与真板子有系统性偏差（take 不写 taker、attach 不置 running、mark 无白名单、永不 stale）。
- 安全 P0：`/api/board/ui/*` 未鉴权（可被页面 XSS/CSRF 借道 RCE）、board token 曾出现在共享盘
  `_remote-logs`、hub nodeToken 仍等于公开历史值、共享盘 ACL 允许 worker 改守护脚本、
   仓库历史仍含旧 token。

### 验证

| 套件 | 结果 |
| --- | --- |
| `node scripts/plugcheck.mjs` | PASS tools=16 routes=12 |
| `node scripts/reload-smoke.mjs` | 场景 A/B/C 全部通过 |
| `node scripts/dispatch-recovery-smoke.mjs` | 71/71 |
| `node scripts/state-file-smoke.mjs` | 16/16 |
| `node scripts/acceptance.mjs`（fixtures） | 10/10 + acc-11 |
| `node scripts/acceptance.mjs`（默认素材） | 10/10 + acc-11 |
| acceptance 连跑三次 | 三次全绿（B1 修前 2/3 红） |

## v1.3.5 — 2026-11-08

第四轮复核的**测试保真**项（F11/F12）：验收与回归里那套「假板子」和真板子在
taker / dispatch / lease 上系统性偏差，派工链路从来没有被验收覆盖过。

**① 派工链路进验收（acc-11）**

`scripts/fake-board.mjs` 现在同时当 remote-agent hub 的最小替身：实现了插件真正
调用的四个端点 —— `/api/remote-agent/ui/nodes`、`/tasks`（按 `?node=` 过滤、
`updatedAt` 倒序、`slice(0,200)`）、`/task`（找不到回 `404 {error:'task-unknown'}`）、
`/dispatch`（生成 `ui-fake-N`，状态 running）。另加一个验收专用
`POST /api/_test/remote-complete`，用来模拟「副机干完了」。

`scripts/acceptance.mjs` 在原来 10 条用例之后新增 **acc-11 派工链路**：第二次
`apply()` 打开 `autoDispatch`（独立状态目录 + `dispatchTickMs/remoteSyncMs=300`），
`board_dispatch` 建单 → 等板上 `remote_id` 出现（take→dispatch→attach 走完）→
模拟远端 completed → 等板子 `status==='done'`（syncRemote 回写）。任一环没发生
就判失败，并把原因写进报表。

**② 假板子与真板子对齐**

- `do_create` 以前把 `machine` 写成空串，真板子会把 `machine/owner/dispatch` 一起
  落下 —— 于是「指定机器建单」在假板子上等于没指，派工链路一测就露馅。
- 保持 v1.3.3 的 holder 语义：同机不同实例 → `409 held-by-other-instance`；
  `attach/untake/release{queued}` 清 `holder`，`untake` 与 `release{queued}` 清
  `remote_id`（复核 F8）。

**验证**

- `node scripts/acceptance.mjs`（默认素材）：11/11，acc-11 走完整条派工链路。
- `GP_ACCEPT_FIXTURES=1 node scripts/acceptance.mjs`：11/11（CI 用的就是这条）。
- plugcheck `PASS tools=16 routes=12`；reload-smoke A/B/C；dispatch-recovery 71/71；
  state-file 16/16。

**仍未做**：hub `nodeToken` 轮换（旧值已公开，需三台一起重启）；仓库历史里
`1068cab` 仍留着旧 nodeToken（转 private 或 filter-repo 重写历史）。

## v1.3.4 — 2026-11-08

第三轮复核（代码审查 + 遗留系统 + AI 安全审计）的**不重启可做项**：同机双实例的
journal 串账、升级 blocked 的时序与判据、状态文件的守卫与看板的鉴权加固。

**① 同机两个 Host 共用一份 journal，会互相删凭据（🔴）**

journal 文件名只由 `machine + boardUrl` 决定，同机两个 DSH 进程写同一份。B 实例
`journalSet(taking)` 把 A 的 `unknown` 覆盖掉，take 拿到 409 之后再 `journalDrop` ——
删掉的是 **A 的记录**。A 崩在 dispatch/attach 之间时，板上停在 claimed、本地一条凭据
都不剩，12 分钟租约过期后被重派，同一条任务在副机上跑两遍。

- 条目带 `holder`（`<machine>#<pid>-<rand>`）：`journalSet` 自动盖章；
  `journalDrop` 只删自己的；别人的记录超过 90 秒没更新才允许接管（`dispatch journal takeover`）。
- resume 侧同样按 holder 过滤（resume 不过 `/api/take`，没有板子那层护栏），
  队列认领前也先看这条记录是不是别人正在处理。
- 面板/工具可见 `holder` 与 `leaseUntil`（`snapshot()` 以前不映射这两个字段）。

**② 补绑与升级 blocked 的时序（🔴/N1）**

- `escalateExpiredJournal()` 跳过 `pendingAttach` 里正在补绑的任务 —— 同 tick 刚补绑
  成功就被标 blocked，会出现"板上 blocked、副机上还在跑"。
- 反查 `/tasks` 失败时不再往下标 blocked：查不到 ≠ 没有，推迟 60 秒再判。
- `released` 相位到 TTL 只清账，不再被无条件标 blocked（它已经放回队列，由队列重派）。

**③ 观测与细节**

- take 返回 401/403 时打一行 `dispatch 认领被拒（HTTP 401）：板子鉴权不通过…` ——
  以前被 `isUnknownOutcome` 归为"已知失败"，只退避不记日志，板上零痕迹。
- `dispatchRole` 拼错（`Observer`/`readonly`）按 owner 跑但会明确告警；
  `dispatchTickMs`/`remoteSyncMs` 用有限性判断，不再让 `Number(0) || 6000` 吞掉 0。
- `heldTraced`/`revokedTraced`/`pendingNoted` 改成有界集合（`rememberOnce`），不再只增不减。
- `retryPendingAttach` 的失败分支加 60 秒退避（以前 `tries % 20 === 0` 恒真，每 4 秒
  打一次 `/api/mark` + 一行日志）；补绑放弃前先反查远端，命中就只补绑不标 blocked。
- dispose 的每一步都包 `safeStep`：某一步抛异常不会连带跳过 disposers/定时器清理。

**④ 测试**

- 新增 **R22**（同机另一实例的在途记录：不补发、不删除、holder 不变）、
  **R23**（反查接口 500 时不许标 blocked、凭据保留、板上状态不改）。
- `state-file-smoke` 用例 5 改成**确定断言**（锁是目录 → 必须是 `wait-timeout` 且内容不改写），
  并新增 5b「真僵尸锁（utimes 老化）→ rename 抢占 → 拿到锁并写入」：**16/16**。
- 变异验证：去掉 holder 护栏 → R22 挂（dispatch=1）；把反查失败当"没有" → R23 挂
  （mark=1、板上 blocked）。全套 71/71。

**⑤ 板子与守护脚本（不重启 DSH 就能生效的部分）**

- `board_server.py` v4：无 token **拒绝启动**（fail-closed）、单实例锁（Windows 上用
  `OpenProcess` + `GetExitCodeProcess` 判存活，`os.kill(pid,0)` 在 Windows 上会误判僵尸）、
  Origin 白名单（`GP_BOARD_ORIGINS`）、`Content-Type: application/json` 校验、看板 HTML
  全量 `html.escape`、token 按 bytes 比较（非 ASCII 不再抛 TypeError）。
- `do_release`/`do_mark`/`do_untake` 增加 holder 校验；`release{queued}` 恢复 `dispatch`；
  `mark{queued}` 清 `taker/holder/remote_id`；`remote_id:''` 改成 `pop`。
- `board_guard.ps1` / `启动作业板.bat` 改 fail-closed：探活看公开的 `/api/health`（以前
  探 `/api/board`，401 被当成"挂了"→ 拉起无 token 的裸板子）、token 从
  `%USERPROFILE%\.dsh\board-tokens.txt` 读，读不到就只告警不启动。
- `host_watch.ps1` / `进度播报.ps1` 读板子时带 `x-board-token`。
- 明文 token 洗地：仓库里 `docs/issue-10/05-*` 的 nodeToken 真值已改为 `<nodeToken>`
  （commit `0fd2043`）；共享盘 25 个文件里的 hub token / 旧 board token 已替换为占位符；
  板子改为双 token 过渡（`GP_BOARD_TOKENS`），旧枚等三台 Host 换完再撤。

**尚未做（需要重启 DSH）**：轮换 hub `nodeToken`（旧值已公开，必须换）、给 worker-1/worker-2
换新 board token、板子撤旧 token、清 `%TEMP%` 与共享盘的 token 文件与会话残留、
仓库历史清 token（改 private 或 filter-repo）。

## v1.3.3 — 2026-11-08

上一轮复核（代码审查 + 遗留系统）剩下的 7 组问题。三组会真的做错事，先修这三组。

**① 状态文件锁可能把 Host 主线程卡死（🔴）**

`withFileLock()` 在"僵尸锁抢不掉"时走 `continue`，把 `waitMs` 预算整个绕过了；
锁路径又恰好是个目录时（`rmSync` 报 EISDIR 被吞、`openSync('wx')` 在 Windows 上
仍回 EEXIST），循环永不退出。探针里子进程 4019ms 被 SIGTERM 才停 —— 在真 Host 里
就是主线程永久阻塞，而且一行日志都没有。

- 任何分支都必须过预算：`outOfBudget()` 在循环末尾统一判，超时返回
  `{ ok:false, busy:true, error:'wait-timeout' }`。
- 抢僵尸锁改用原子 `renameSync`（`<lock>.stale-<pid>` 抢到再删），不再 `rm + open`
  两手；（复核 F9 的 TOCTOU 一并消掉）。
- 抢锁失败连续 40 次 → `stale-lock-stuck`；成功抢占连续 5 次 → `stale-lock-churn`
  —— 两种病态都如实返回，不硬写也不空转。
- `fn()` 抛异常转成 `{ ok:false, why:'fn threw' }`，不逃到 `dispatchOnce` / `dispose`。
- `dispose()` 的每一步改成 `safeStep(name, fn)`：某一步失败只 trace，不影响后面
  释放 disposers 与定时器。

**② 同一台机器上两个 DSH 进程会重复派工（复核 F1）**

板子 `do_take` 对"同一个 machine"是幂等续租（200 + reentrant），于是同机的第二个
进程会把第一个的占位当成自己的重入，两边都往下 `/dispatch` —— 同一条板上任务在
副机上跑两遍。

- 插件每次 apply 生成实例身份 `INSTANCE_HOLDER = <machine>#<pid>-<随机>`，
  `/api/take` 一并上报 `holder`。
- 板子 `do_take`：同 machine 但 holder 不同 → `409 已被同机的另一个实例占住`；
  attach / untake / release(queued) 清 holder。
- 顺带修 F8：untake / release(queued) 把任务放回队列时清掉 `remote_id` ——
  否则带着 remote_id 回 queued 的任务会被所有 Host 的 `!t.remote` 过滤跳过，
  永远派不出去。
- ⚠️ 需要重启板子服务（8965）才生效；旧板子会忽略 `holder` 字段，插件侧行为不变。

**③ observer / probe / 退避 / TTL 四处逻辑错位**

- observer 闸门原来在 `dispatchOnce` 最前面，把 `retryPendingAttach()` 与
  `escalateExpiredJournal()` 一起跳过 —— 在途任务无人收尾。现在先做收尾，再闸门。
- `dispatchRole` 拼错（`Observer` / `readonly`）原来静默变 owner，现在归一化后
  仍认不出的值会在 ready 时 trace 配置值，并按 owner 运行。
- `probeRemoteTask()` 原来把任何 404 都当"远端没有这条任务"并直接标 failed；
  现在只认 `task-unknown`（hub 的真实契约），其它 404 归 `known:null` 继续观察。
- `retryPendingAttach()` 标 blocked 失败后 `tries` 不再增长，`tries % 20 === 0`
  恒真 → 每 4 秒一次 /api/mark + 一条日志；现在失败后 60 秒再试
  （`pendingAttachRetryAt`），成功或清理时删除。
- TTL 过期条目原来先从盘上抹掉、下一 tick 才升级 blocked，中间崩溃即永久丢凭据；
  现在过期条目带 `expired:true` 留在盘上，升级成功才 `journalDrop()`。

**④ 细节与测试保真**

- `Number(x) || 6000` / `|| 4000` 会吞 0：`dispatchTickMs` / `remoteSyncMs` 改
  `Number.isFinite` 判断；`bumpBackoff` 的指数上限 4 → 5，与注释的 5 分钟一致。
- `heldTraced` / `revokedTraced` / `pendingNoted` 换成 `rememberOnce()`（上限 2000，
  超了按插入顺序淘汰），长跑不再只增不减。
- `state-file-smoke` 补两条负向用例：锁路径是目录、状态目录的父路径是文件。
- `reload-smoke` 场景 B 原来只 `console.log`，现在断言"旧实例未 cleanup 时第二次
  apply 必须因路由撞名失败、且旧路由不动"，并计入失败。
- `dispatch-recovery-smoke` 的假板子开始建模 taker/holder（`/api/take` 不再硬编码
  `taker='host'`，同机异实例回 409；attach 清 taker/holder；untake 清 remote_id），
  新增 **R21**：同机两实例并发只允许派一次。
- `acceptance.mjs`：`autoDispatch:false`、状态目录走临时 `DSH_TEAM_STATE_DIR`、
  `GP_BOARD_PY` 指向真板子时必须显式 `--allow-live-board`，否则拒绝运行。

验证：`plugcheck PASS tools=16 routes=12`；`reload-smoke` A/B/C 全过；
`dispatch-recovery-smoke` **65/65**（R1–R21）；`state-file-smoke` **12/12**；
`acceptance` fixtures 10/10 + 真板子模式拒绝运行（退出码 2）。
变异验证：去掉 `holder: INSTANCE_HOLDER` → R21 挂（dispatch=2、远端两条）。

## v1.3.2 — 2026-11-08

文档：新增 `docs/issue-10/08-exec-policy.md`（#10-4）—— 部署级命令执行策略。

写清四件事：

- `sh_*` 的真实能力边界：`allowedRoots` 只对路径参数做 realpath 前缀比较，
  **不限制命令内容**；超时只 kill 直接子进程；执行账号就是 DSH 当前用户。
- 四条通道的默认状态与守卫：板子 8965（默认无 token、绑 0.0.0.0）、remote-agent
  hub 19387（nodeToken + TOFU pin）、插件 GUI 路由（无鉴权但只监听 127.0.0.1）、
  `sh_*`（路径白名单）。
- 按可能性排序的威胁模型 + 四台机的推荐配置表（owner/observer、allowedRoots 别留空、
  需要把关的机器把 dispatchApproval 设 manual）。
- 明确不做的事：不做沙箱、不做 RBAC、不做审计合规、不清理孙进程。

README 增加"文档索引"表，并在 `allowedRoots` 注释里指向这份文档。

## v1.3.1 — 2026-11-08


复核里剩下的「多实例并发写 journal」：`dispatch-journal` / `pending-attach` 都是
"读回磁盘 → 合并 → 原子写"，原子写挡不住两台 Host 同时读改写（A 写 [x,a]、B 写
[x,b]，a 就没了；同理两边各自删也可能把对方刚清的记录写回来）。

- 新增 `lib/state-file.mjs`：`withFileLock()`（`<file>.lock` + O_EXCL，僵尸锁超时
  抢占，等不到返回 busy 而不是硬写）、`writeStateJson()`（tmp+rename、退避重试）、
  `sleepSync()`。原 index.js 里的本地副本删除，避免两套实现漂移。
- `saveDispatchJournal()` / `savePendingAttach()` 的读-合并-写整段进锁；拿不到锁时
  trace 写明"被另一个实例锁着、内存里还有几条在途，下一轮再试"，墓碑保留。
- 新增 `scripts/state-file-smoke.mjs`（8 项）：4 个子进程 × 10 次并发读改写不丢
  更新、僵尸锁可抢占、活锁返回 busy 且不写、锁释放后立刻能写、原子写无残留。
  用例必须用 `spawn` 真并发（`spawnSync` 会退化成串行，变异验证时踩过）。
- `dispatch-recovery-smoke` 新增 R20：journal 旁放 5 分钟前的僵尸锁，派工照常完成。
- CI 增加 `node scripts/state-file-smoke.mjs` 一步。

验证：state-file-smoke 8/8；dispatch-recovery-smoke **61/61**；plugcheck
`PASS tools=16 routes=12`、reload-smoke、acceptance 不受影响。变异验证：去掉锁 →
并发用例 40 掉到 9。

## v1.3.0 — 2026-11-08


#10-2 说"先明确谁有 autoDispatch 权"，另外复核里一直挂着「attach 不校验远端仍在」
这件事（v1.2.2 交付时故意没做，因为单看"查不到"会把好任务误标 blocked）。这一版
把三件事一起做了，都不需要板子改协议：

- **`dispatchRole`: owner / observer**（默认 owner）。observer 的 `dispatchOnce()`
  第一行就返回 —— 它连 reconcile 都不跑，否则同一块板子上的两台 Host 会互相把对方
  在跑的任务 untake 回队列。observer 仍会回写自己历史上派出去的任务终态。
- **attach 前核实远端任务还在**：`attachTask()` 先 `GET /api/remote-agent/ui/task`，
  404 就不写 `remote_id`，把板子任务标 failed（note 写清原因），并清掉待补绑记录。
  查不清（超时/5xx）时照旧容错，不阻拦 attach。
- **回写前校验任务归属**：`syncRemote()` 发现板上 `taker` 已经不是本机就不再写终态
  （日志每任务一行 `remote sync skip …`）——被别的机器抢走的任务不再被旧 Host 覆盖。
- 新增配置 `remoteSyncMs`（回写节拍，默认 6000ms；隔离 harness 压到 300ms）。

验证：`dispatch-recovery-smoke` 新增 R17（observer 不派工）、R18（远端查不到 →
不 attach、remote_id 为空、板子 failed）、R19（任务被别的机器认领后不回写），
共 **59/59** 通过；变异验证 M5/M6/M7 三组分别被 R17/R18/R19 抓住（连旧的 M1–M4
一起，七组全中，恢复后复跑全绿）。plugcheck 仍 `PASS tools=16 routes=12`，
reload-smoke 场景 A/C、acceptance 10/10 不受影响。

文档：`docs/issue-10/07-dispatch-roles.md`。

## v1.2.4 — 2026-11-08


v1.2.3 把「反查不到 ⇒ 放回队列」这类误判按 goal 与时间窗口收紧了，但还剩一条：
**反查列表本身会被截断**。hub 的 `/tasks` 是 `tasks.slice(0, 200)`、按 `updatedAt`
倒序 —— 节点上任务攒到 200 条以后，我们这条在途任务会被切到窗口外，"查不到"就变成了
"远端没有"，于是 untake 再派一条：**又是一次重复执行**。

- **截断时不判定"没有"**：`/tasks` 返回正好 200 条、且可见窗口里最老的一条还比
  发出时刻新 ⇒ 无法确认远端有没有这条任务。此时保持 `unknown`，记 `unresolved`
  次数，不再 untake、不再重派。
- **有界收尾**：`unresolved` 到 3 轮仍无法确认 ⇒ 走同一套 blocked 升级（标板子、
  写清"远端任务列表被截断，请人工确认"），不会无限挂着。
- **反面同样要成立**：窗口确实覆盖到发出时刻（可见最老记录早于 `sentAt`）时，
  "没有"是可判定的，照常放回队列 —— 否则一个永久卡住的节点会把所有任务都锁死。

验证：`dispatch-recovery-smoke.mjs` 扩到 **52 项**，新增
R16（200 条全比发出时刻新 → untake=0、dispatch=0）、
R16b（窗口跨过发出时刻 → 照常澄清 untake=1）。
变异验证：把截断判定退回"一律可以判定没有" → R16 立刻挂（untake=1、dispatch=1）。
`plugcheck` `PASS tools=16 routes=12`、`reload-smoke` 场景 A/C、`node --check` 均通过。

## v1.2.3 — 2026-11-08

代码审查工程师用 5 个探针把 v1.2.0–v1.2.2 又打穿了一遍：**修住的都是"理想路径"，
剩下的漏洞全在"远端那条任务到底建没建"这个中间态**。这一版按复核给的顺序补齐。

- **D3 reconcile 抢在快照之前**：原来 reconcile 拿不到板上 `remote_id`，崩在
  "attach 成功、删 journal 之前"时会把**正在跑**的任务 untake 再派一条，而且 untake
  之后 `syncRemote` 不再盯它（watched 只含 running/claimed/stale），旧任务的结果
  永远回写不了。现在 `dispatchOnce()` 先取快照再 reconcile；板上已有 `remote` → 只清账
  不动板子；板上 `running` → 一律不允许 untake。
- **D4 同 goal 的两条板子任务认领同一条远端任务**：`matched` 只排除"本轮已分配"的，
  不排除板上**其它任务已经引用**的 `remote_id`。现在建 `occupied` 集合参与候选过滤，
  且**只有唯一候选才认领**（多候选宁可不猜）。
- **D2 goal 全等比较 + 5 s 跨机窗口**：板子存原文，remote-agent `hub/ui-routes.js`
  落库前会 `body.goal.trim()`，两边空格不同就判"远端没有"→ 重派。探针实测 4 秒内
  副机真建了 7 条同名任务、板上 `remote_id` 仍为空。现在两侧都走 `normGoal()`
  （合并连续空白、去首尾）。
- **D1 attempts 上限永远到不了**：untake 成功就删条目，下一轮 `attempts` 从 0 起算，
  `MAX_DISPATCH_ATTEMPTS` 和 2 h TTL 都是死代码（探针 9 秒内 dispatch=15 / untake=14）。
  现在澄清后写 `phase:'released'` 并**保留 attempts**，只有 attach 成功或 mark 确认
  成功才删条目；同时加 `taking` 相位（take 成功、请求还没发出去时就崩的场景，防 S7 孤儿）。
- **S2 永久 4xx 无退避**：探针 6 秒内 dispatch=29。现在 `dispatchBackoff` 指数退避
  （15 s 起、翻倍、封顶 5 min），日志写明"多少秒后再试"。
- **D5 墓碑清得太早**：`journalRemoved.clear()` 跑在写盘之前，写盘一失败，已删条目
  会被下一次"读回-合并"复活（探针 P5）。现在写成功后才清墓碑；`writeStateJson` 的
  rename 重试带 20/50/100 ms 退避。
- **D6 mark blocked 失败仍删凭据**：板上留永久 `claimed` 却没人再管（探针 P3）。
  现在只有 `marked.ok` 才删，失败保留并 `blockRetryAt = +60s`。
- **S3 journalSet 写盘失败仍继续发**：现在"发请求前那次 unknown 写"失败就 untake
  回来并跳过本轮（宁可晚一轮，也不在状态没落盘时发不可撤回的请求）。
- **S5 TTL 升级前先查远端**：可能把"其实已经建好、只是回执丢了"的任务标成 blocked，
  而 blocked 不在 `syncRemote` 的 watched 里。现在升级前按 `normGoal` + `sentAt` 反查，
  命中就只补绑。**S4** `retryPendingAttach` 加了 20 次上限，到顶标 blocked。
- **S1 暂停假成功**：`dispatch-pause` 只等 3 s，写超时 20 s，超时仍回 `paused:true`，
  面板据此把在途任务 release 成 superseded。现在返回体多一个 `stopped` 字段，面板
  `runCleanup()` 会二次确认；仍停不住就**不归档任何任务**并提示稍后再点。

验证：`dispatch-recovery-smoke.mjs` 扩到 **48 项**（R1–R15，含 R12b），新增
R9（goal 空白差异仍能反查）、R10（mark 恒 500 时凭据不丢）、R11（在跑的任务绝不 untake）、
R12/R12b（同 goal 不共享远端任务、不抢别人已占用的）、R13（写盘失败后被删条目不许复活）、
R14（永久 4xx 有退避）、R15（结果永远未知 → attempts 有界、最终 blocked）。
变异验证三组：`normGoal` 退回裸比较 → R9 挂；去掉 `occupied` → R12b 挂；
`released` 退回直接删条目 → R15 挂（dispatch=8）。恢复后 48/48 全绿，
`plugcheck` `PASS tools=16 routes=12`、`reload-smoke` 场景 A/C、`node --check` 均通过。

## v1.2.2 — 2026-11-08

v1.2.1 修完会"双跑"的两条之后，接着补复核清单里剩下的状态文件纪律与暂停竞态。
这一版不改派工决策，只让**在途状态不再丢、暂停真的停得住**。

- **H6 journal 整文件覆盖**：`saveDispatchJournal()` 以前只按内存内容整文件重写，
  同一台机器上第二个 Host 实例刚写进去的在途条目会被抹掉。现在与 `pendingAttach`
  同一套纪律：**先读回磁盘 → 合并（内存覆盖）→ 原子写**，本实例删掉的条目留
  墓碑（`journalRemoved`），避免被合并"复活"。临时文件名也从共用的 `<file>.tmp`
  改成 `<file>.<pid>.tmp`（两个实例同时写会互相踩临时文件）。
- **H7 写盘失败静默**：原来 `save failed` 只打一句 message，读的人无从判断后果。
  现在带文件路径、错误码、内存里还剩几条，并说明"下一次状态变化会再试"。
  `writeStateJson()` 对 `renameSync` 做 3 次重试（Windows 上偶发 `EPERM`）。
- **reconcile 未受暂停/inFlight 保护**：reconcile 里有 `untake`/`mark` 两个远端写，
  以前既不计入 `inFlight` 也不看 `pausedUntil` —— 面板"暂停 → 读快照 → 归档"期间
  它仍可能在改板子。现在整段包进 `inFlight`，且每条开始前复检暂停。
- **每个 unknown 条目各打一次 `/tasks`**：改为按 `nodeId` 缓存，同一节点本轮只查一次；
  失败结果也缓存（否则 20 s 写超时会把整轮 busy 拖满）。

验证：`dispatch-recovery-smoke.mjs` 加到 **27 项**，新增
R8（另一个实例在启动后写入一条在途记录，本实例派工落盘时必须保留它）。
变异验证：把合并逻辑退回"只按内存写"，R8 立刻失败（`[]`，记录被抹掉）。
`plugcheck` `PASS tools=16 routes=12`、`reload-smoke` 场景 A/C、`node --check` 均通过。

## v1.2.1 — 2026-11-08

v1.2.0 的派工恢复在两位复核者（遗留系统工程师 / 代码审查工程师）手里被打穿了两处，
而且失效方式都是**同一条任务跑两遍**。这一版修的是"状态机本身能不能表达「已发出、结果未知」"。

- **B1 `claimed` 相位混用**：v1.2.0 是「先写 `claimed` → 再 POST → 成功后才删」，
  于是 `claimed` 同时表示"肯定没发出"和"可能已发出"。POST 在飞（最长 20 s）时崩掉，
  恢复路径不 take、不查询、直接补发 → 副机上已有的任务被派第二遍。
  现在 `claimed` **只表示 dispatch 一次都没发出**；真正发请求之前先落盘
  `phase=unknown` + `sentAt` + `attempts`。旧版本遗留的 `claimed`（无 `attempts`）
  在加载时按 `unknown` 处理，`sentAt` 取 `at - 20 s` 保守回退。
- **B2 反查窗口用错时间点**：v1.2.0 用 `since = at - 5 s`，而 `at` 是**失败那一刻**，
  已包含整段请求耗时（写超时可达 20 s）—— 远端任务的 `createdAt` 恒在窗口外，
  于是每次都误判"没发出去"再重派一次。现在下界按**发出时刻** `sentAt - 5 s` 算，
  并加 `until = at + 5 s` 上界；同一轮内用 `matched` 集合防止两条板子任务绑到同一条远端。
- **B3 字段名写错**：drop 分支读 `t.remote_id`，而 `snapshot()` 映射出来的是 `remote`，
  导致"板上已回绑"的分支永远不成立，残留 `claimed` 会被直接补发、`remote_id` 被覆盖。
- **H3 attach 与 journal 的先后**：以前先删 journal 再 attach，崩在中间会留下
  "板上 claimed、无 remote_id、无 pendingAttach、无 journal" 的孤儿任务。现在
  journal 活到 attach 有结论为止（失败那一路由 `pendingAttach` 接管）。
- **H4/H5 无界重派 + 静默丢弃**：新增 `MAX_DISPATCH_ATTEMPTS = 3`，到上限后把任务
  标 `blocked` 并写明原因（不再无限 untake 重派；也不再让 2 小时 TTL 把未决条目
  静默扔掉，过期条目改为逐条升级 `blocked`）。
- **中档三条**：板上 taker 是别的机器时不再当成本机"已认领未发出"补发；
  `untake` 只有成功或 409 才清条目（超时/5xx 保留，下一轮再试）；
  `unknownGraceMs: 0` 不再被 `|| 30000` 吃掉。
- **测试**：`dispatch-recovery-smoke.mjs` 从 14 项加到 **25 项**，新增
  R4（慢请求窗口：`sentAt=now-15s`、`at=now`，必须认出远端那条任务）、
  R5（板上已回绑 → 不补发、`remote_id` 不被覆盖）、
  R6（taker 是别的机器 → 不抢单）、R7（attempts 到上限 → 标 blocked、不再派工）。
  并做了变异验证：把 B2/B3 的旧写法改回去，R4/R5 会各自失败（`dispatch=1`、
  `remote_id` 被新号覆盖），证明用例真的能抓住这两个缺陷。
- **回归**：`plugcheck` `PASS tools=16 routes=12`；`reload-smoke` 场景 A/C 全过；
  `node --check lib/index.js` 通过。

## v1.2.0 — 2026-11-08

派工恢复（GitHub issue #10 建议 1）的第一版实现。v1.1.13 把写路径超时抬到 20 s
只是"多等一会"，这一版回答的是**超时之后到底发没发出去**。

- **问题**：一条任务的派工要跨三步 —— `take`（板子认领）→ `POST /api/remote-agent/ui/dispatch`
  （真正派出）→ `attach`（回绑远程任务号）。任何一步只要"发出去却没收到回执"（超时、
  连接被断、5xx），v1.1.x 都是 `untake` 之后下一轮重来。对 `take`/`attach` 尚可，
  对 `dispatch` 是错的：超时那一刻副机上可能已经开跑，重派就是同一条任务跑两遍。
- **做法**：把在途派工的状态持久化到
  `~/.dsh/dsh-team/dispatch-journal-<machine>-<boardTag>.json`，只留三个相位：
  - `claimed` —— 板子已认领、dispatch 还没发出。崩在这里（或认领结果未知），
    下一轮按板上 `taker/status` 判定：确实占着就直接补发，**不重新 take**；
  - `unknown` —— dispatch 已发出但结果未知。下一轮**先查询**：拿 `goal` + 创建时间
    去 `/tasks` 反查，远端确有这条任务就只补绑定、绝不重派；确认没有（超过
    `unknownGraceMs`，默认 30 s）才 `untake` 放回队列重派一次；
  - 回绑失败的那一支不进这里，仍由 `pendingAttach` 负责（只重试 attach）。
- **超时**：写路径（POST）默认 `max(cfg.timeoutMs, 20000)`，读路径保持 `cfg.timeoutMs`
  —— 调度 tick 不会被慢写拖长；`writeTimeoutMs` / `dispatchTickMs` / `unknownGraceMs`
  可配，仅用于隔离验证。
- **观测**：新增四条日志，故障时直接看得见走到了哪一步：
  `dispatch resume …（不重新 take）`、`take unknown …（下一轮按板上 taker 判定）`、
  `dispatch unknown …（先查远端再决定，不重派）`、
  `dispatch recovered …（结果未知 → 远端确有此任务，只补绑不重派）`。
- **验证**：新增 `scripts/dispatch-recovery-smoke.mjs`（假板子 + 假 hub，14 项断言）：
  - R1 结果未知但远端已建任务 → `/dispatch` 只调 1 次、`attach` 1 次、`untake` 0 次；
  - R2 结果未知且远端确实没有 → 澄清后 `untake` 1 次、重派 1 次、最终只建 1 条远端任务；
  - R3 已认领未发出（崩溃恢复）→ `take` 0 次、直接补发并回绑。
  另外 `plugcheck`（`PASS tools=16 routes=12`）与 `reload-smoke`（场景 A/C）无回归。

## v1.1.13 — 2026-11-08

派工恢复当天顺手修掉的一个"看起来只是面板不刷新"的问题。

- **现象**：DSH 重启后第一次 `caps` 上报打出 `caps reported ok=false machine=host shell=true`，
  但机器明明是好的，下一个 10 分钟周期又可能自己好起来。
- **根因**：板子写路径比读路径慢——实测 `POST /api/caps` 用 **6111 ms**，
  而 `call()` 对所有请求共用 `cfg.timeoutMs = 8000 ms`，启动瞬间（板子还在处理
  `/api/board` 的 110 KB 快照）就容易贴边触发 AbortError，被记成 `ok=false`。
- **修法**：
  - `call(method, path, body, opts)` 支持按调用覆盖超时；`caps` 上报用
    `Math.max(cfg.timeoutMs, 20000)` 的独立超时，不再和读路径抢同一根橡皮筋。
  - `caps reported ok=… took=NNNms`：加上实际耗时；失败时再补 `status=` / `error=`，
    以后一眼能分清是超时（`status=0`）、4xx 还是 5xx，不必手工复现。
- 副作用范围：只动了 `call` 的可选参数与 `reportCaps`，其余调用点超时行为不变。
- 说明：板子 `/api/board` 单次约 6–7 s / ~110 KB 仍是真的慢，根治在板子侧
  （增量查询或缓存）；插件侧这次只是把写路径从读路径的超时里摘出来。

## v1.1.12 — 2026-11-08

派工停机 8 小时才被发现，问题不在派工逻辑，而在**它停下来的方式**。

- **现象**：2026-11-07 深夜建的两条 `dispatch: auto` 任务（worker-2 agent / worker-1 exec）一直
  停在 `queued`，板子上没有任何报错，`_runtime.log` 里也找不到一条 take / dispatch / skip。
- **根因（环境）**：11-07 晚 profile 重建时 `cordis.patch.yml` 被截断过，
  `remote-agent` 那一行（hub，`<board-host>:19387`）丢了，包还在但插件没被加载。
  `GET /api/remote-agent/ui/nodes` 落到通用鉴权围栏上返回 401 ⇒ dsh-team 拿到的节点表为空。
- **根因（代码）**：`dispatchOnce()` 在「节点表为空」和「读板子失败」两处都是
  `return 0` —— 一句话都不记。于是故障表现成"任务永远排队"，而非"派工通道断了"。
- **修法**：这两处各补一条限流日志（60 秒最多一条）：
  - `dispatch idle: remote-agent 没有在线节点（nodes 请求失败: …/nodes=0），检查 hub 是否加载、19387 是否在听、worker 是否连上`
  - `dispatch idle: 读板子失败 <error>（<hint>）`
- 判据：只要 hub 挂了，日志一分钟内就会自证，不必再靠"任务为什么不动"反推。

## v1.1.11 — 2026-11-07

受控重载实测（DSH `0.2.2-rc.1`）暴露的问题与修法：

- **现象**：面板「禁用 → 启用」dsh-team 之后，新实例在第一条路由上抛
  `webserver: duplicate exact route "/api/board/ui/summary"`，整插件 `failed`，面板与工具全部僵住，
  只能重启 DSH 才能装回来。日志里 apply 跑到第 5 行就断了，没有任何 dispose 记录，
  而旧实例的 caps 心跳还在继续刷（`caps reported ok=true`）。
- **根因判定**（用新增的 `scripts/reload-smoke.mjs` 隔离复现，不碰真实 DSH）：
  插件自己的 cleanup 是干净的 —— apply → cleanup → apply 到同一个 webserver，
  12 条路由清空后重新注册不撞名。这次是**宿主没有调用插件的 cleanup 就再次 mount**，
  属于宿主侧热重载限制；插件侧能做的是"失败时别留半套、并且说清楚原因"。
- **sh_\* 四个工具的 disposer 没收进回收清单**（`lib/shell.js` 只注册不返回，`lib/index.js` 也没接）：
  cleanup 之后工具表里还留着 4 个 `sh_*`，重载一次多一套。现在 `registerShellTools` 外面包一层
  只转发 `tools.register` 的收集器，和 12 条路由一起回收（reload-smoke A5 用例）。
  - 收集器第一版写成 `Object.create(ctx)` 再赋值 `.tools`，在真宿主上直接抛
    `cannot set property "tools" in multiple fibers` —— cordis 的 ctx 是带服务 setter 的代理，
    派生对象上再赋值等于重复声明服务。整个 apply 停在这一行之前，插件 entry 变 `failed`，
    面板桌宠只剩 🐟 占位（`<img>` 取不到 `/api/board/ui/pet.png` 时的 fallback）。
    改为普通转发对象后正常；reload-smoke 的假 ctx 也加了同样的 setter 保护，防止再犯。
- **半装载整体回滚**（`lib/index.js`）：路由注册中途抛错时，把已经注册的工具/路由/事件订阅全部摘掉
  再抛，日志 `apply aborted before ready, rolling back N resource(s)`；撞上 `duplicate ... route`
  时额外打一条提示：上次实例没被卸载，热重载不安全，需要重启 DSH。
- **卸载路径补日志**（`lib/index.js`）：`dispose start resources=N` → `dispose released resources=N`
  → `dispose done`。以前卸载路径一行日志都没有，排障时无法判断"到底有没有人调过 cleanup"。
- **新增 `scripts/reload-smoke.mjs`**：假 webserver 复刻 `dsh-host-webserver` 的语义
  （同路径第二次注册即 `throw`，disposer 只删自己那条），跑三个场景 ——
  A 正常重载必须全绿、B 旧实例没 cleanup 时的失败形态（只记录）、C 注册到一半失败的整轮回滚必须全绿。

验证：`node --check lib/index.js` 0 错、`node scripts/reload-smoke.mjs` A/C 全过、`plugcheck` PASS（16 工具 / 12 路由）。

## v1.1.10 — 2026-11-01

朋友复核 #8 / #9（基线 v1.1.9 / `3cb8753`，均已复现）的最小修法：

- **#9 待回绑记录按身份隔离 + 合并写入**（`lib/index.js`）：
  - 文件从全用户共享的 `~/.dsh/dsh-team/pending-attach.json` 改为
    `pending-attach-<machine>-<boardTag>.json`（machine 取本机身份，boardTag 取配置的 boardUrl
    的 sha1 前 8 位），同一系统用户下的多个 Host/profile 不再互相覆盖。
  - 写入改为"先读回磁盘 → 按 taskId 合并（本实例内存优先）→ 剔除已补绑成功的条目 → 写临时文件再 rename"
    的原子流程，另一个实例补绑成功也不会把本进程尚未恢复的记录整文件抹掉。
  - 首次升级会回退读旧的全用户共享文件，日志 `pending attach migrated from legacy file`，
    不丢 v1.1.9 已记录的待补绑任务。
- **#8 暂停要真的停手**（`lib/index.js`）：
  - `dispatchOnce` 的循环内、每条任务开始前重新检查 `pausedUntil`，中途设暂停会立即 `break`，
    不再出现"暂停已确认、本轮仍 take/dispatch"。
  - `dispatchState.inFlight` 包住 take→dispatch→attach；`/api/board/ui/dispatch-pause` 设置暂停后
    等 inFlight 归零（最多 3 秒）才返回，回执新增 `inFlight` / `waitedMs`。

验证：`node --check` 0 错、`plugcheck` PASS（16 工具 / 12 路由）；运行时验证见 v1.1.11
（面板「禁用→启用」重载实测 + `scripts/reload-smoke.mjs` 隔离复现，证据见
`docs/issue-10/04-reload-smoke-2026-11-07.md`）。

## v1.1.9 — 2026-11-01

待补绑记录的读回路径加固（#4 的收尾，受控重载测试发现的两处）：

- **兼容单个对象**（`lib/index.js` `loadPendingAttach()`）：`savePendingAttach()` 写的是数组，
  但手工编辑/旧格式可能是单个对象，原来 `Array.isArray()` 判假就静默跳过 ——
  "记录明明在、却一条都没补绑"。现在统一归一成数组再读。
- **读取失败留痕**：`loadPendingAttach()` 的 catch 不再吞掉异常，非 `ENOENT`
  会记 `pending attach load failed: …`，避免同类问题再次变成查不出来的静默 bug。

验证（受控重载）：先写入一条指向假远程号的记录 → 重启 → 日志出现
`pending attach restored: 1 条待补绑`，随后 `attach retried ok bd-pendattach2-191950
remote=ui-pendprobe-191950`，板子任务转 `running` 且 `remote_id` 已写，文件回到 `[]`。

## v1.1.8 — 2026-11-01

复核遗留的三处调度器健壮性缺口（对应 issue #2 / #4 / #7 的二次复核意见）：

- **#2 批量派工不回加负载**（`lib/index.js`）：`load` 只在每轮轮询开始时按 running 任务算一次，
  循环里派出成功后不回加，导致同一轮的多条「自动派工」全压到第一台机器
  （两台空闲时 4 条空 machine 任务全给 worker-1）。现在每派出成功一条就 `load[机器] += 1`。
- **#4 待回绑记录只存内存**（`lib/index.js`）：`pendingAttach` 原来只在内存、`dispose` 时直接清空，
  插件热重载后新实例拿不到「板子任务号 → 远程任务号」的映射，板上那条永远卡在 `claimed`。
  现在落盘到 `~/.dsh/dsh-team/pending-attach.json`（TTL 6 小时），apply 时读回，
  由 `retryPendingAttach()` 补绑 —— 只补绑，绝不重派（否则远程会跑两遍）。
- **#7 syncRemote 生命周期复查**（`lib/index.js`）：原来只在入口检查 `disposed`，
  等待 snapshot / 远程任务列表返回之后、逐条写板子之前没有复查，
  卸载瞬间挂起的请求返回后旧实例仍会写板子。现在每个 await 之后与循环每条之前都复查。

## v1.1.7 — 2026-11-01

作业板面板的三处可用性问题 + 清理任务与调度器的竞态：

- **「已完成」视图**（`lib/client.js`）：原先只有「未完成 / 全部 / 打回」三个视图，
  完成的任务只能去「全部」里翻。新增 `done` 视图，按 `updated_at` 倒序，
  每行显示「完成于 X 前」+ 完整时间 tooltip + 结果摘要；四个 tab 都带计数。
  顺手修了「全部」把已完成任务也算进「进行 0」的问题。
- **清理未完成的历史任务**（`lib/client.js` + `lib/index.js`）：新增「清理 N」入口，
  只对 `queued / stale / failed / blocked` 生效（`running / claimed` 双保险不碰）。
  板子不支持物理删除，所以「清理」= 用 `/api/release` 归档成 `superseded`，
  确认弹窗里写清楚这一点、列出待清理条目、支持备注、逐条报进度与失败原因。
  宿主侧 release 白名单补上 `superseded` 并给默认 note（以前会被静默改写成 `done`，
  等于把失败任务伪造成完成）。
- **nodeId 与机器别名归一**（`lib/client.js` + `lib/index.js`）：面板上的「远程同事」
  行、任务行、机器卡、派工弹窗以前混着 `<host-2>` 和 `worker-2` 两种写法。
  现在 `/api/board/ui/summary` 附带 `nodeMap`（nodeId → 板子机器名），面板统一按
  机器名显示，nodeId 只留在 tooltip 里。
- **派工弹窗 / 清理弹窗的对比度**：副标题、卡片正文、徽章、选中态、离线卡在暗色
  主题下都在 0.45~0.85 的透明度里叠，几乎读不清。改为实色层级（正文 `#e6edf3`、
  次要 `#c9d1d9`、徽章浅底 `#21262d`），选中态加左侧亮条，离线卡用虚线边框 +
  红点而不是整卡降透明。
- **清理与调度器的竞态**：清理是「读快照 → 逐条归档」，这几秒里调度器可能把某条
  `queued` 任务 `take` 走并派到副机，随后的 release 会把正在跑的任务作废。
  现在清理前先 `POST /api/board/ui/dispatch-pause` 让宿主调度器停手（上限 10 分钟、
  会自然过期），开跑前再拉一次最新快照；若某条已是 `queued` 且带 `taker`，
  先走新增的 `/api/board/ui/untake` 退占位再归档，409 时按最新状态判「跳过」而不是硬归档。
  跳过与失败分开统计，不再把「被别的机器抢走」算成失败。
- **`call()` 保留错误响应体**（`lib/index.js`）：板子非 200 时以前只留 `error` 字符串，
  现在带上 `status` 与 `body`，面板能区分「被别人抢走了（409）」和真正的故障。

## v1.1.6 — 2026-11-01

修掉外部扫描报的 7 条问题（example-owner/dsh-team #1~#7）和派工弹窗的可读性：

- **#1 `sh_write` 可经 junction 绕过 `allowedRoots`**（`lib/shell.js`）：`realPath()`
  以前把所有 `realpath` 错误都当"路径不存在"，退回字面路径，于是
  `allowed\link\new.txt`（link 指向白名单外、文件还没建）能通过白名单。
  现在只对 `ENOENT` 向上找最近存在的祖先再拼回剩余段，其它错误上抛，
  `withinRoots()` 遇到异常一律判"不在白名单"（fail-closed）。
- **#2 两台以上副机在线时"自动派工"始终 queued**（`lib/index.js`）：`pickNode()`
  以前只在恰好一台在线副机时兜底。现在按板子上 running 的任务数挑最闲的那台。
- **#3 nodeId / 机器别名转换不完整**：新增 `machineAlias()`，任务里写
  `<host-2>` 或 `worker-2` 都能选中同一台；`/api/board/ui/summary` 附带
  `nodeMap`（nodeId → 机器名），面板把两者合成一张卡。
- **#4 dispatch 成功但 attach 失败会丢失 remote taskId**：新增 `pendingAttach`
  与 `retryPendingAttach()`，每轮 dispatch 前只重试回绑（绝不重复派发），
  只有 attach 成功才计入 `dispatched`。
- **#5 面板交付/打回没带 `task.machine`**（`lib/client.js`）：release 请求体补上
  machine，多机在跑时不再用本机身份释放别人的占位。
- **#6 `pendingNoted` 写入失败后阻止重试**：改成 `/api/mark` 成功后才记入集合。
- **#7 dispose 只清定时器**：新增 `disposed` 标志，dispose 时先置位并清空
  `pendingAttach`；在飞的 dispatch/sync 会提前退出，认领后未派发的任务会
  `/api/untake` 放掉。
- **派工弹窗对比度**：卡片改用实体底色（`#1c2129`）、文字 `#e6edf3`/`#adbac7`、
  徽章浅底描边、选中态 `rgba(88,166,255,0.22)` + 2px 亮边 + 左侧亮条，
  离线卡改虚线不再整卡半透明。

## v1.1.5 — 2026-11-01

不含运行时代码改动，只把当天的现场修复沉淀成可复用脚本 `scripts/worker-patches/`：

- `fix-agent-model.ps1`：给副机 profile 补 `agent-default-model`
  （provider `deepseek-account` / model `deepseek-flash`）。缺这段时副机 agent
  会话会落到 `deepseek-official` 路由，本地报 `no API key for provider route`，
  一次模型请求都不会发出。
- `patch-followup-role.ps1`：修 `dsh-remote-agent` 的 `runner.js` —— `agent.followup`
  投递任务书时缺 `role`/`id`，导致每条无角色消息在 `serialize()` 里抛
  `TypeError: Cannot read properties of undefined (reading 'content')`，
  再被包成 `DeepSeek Messages transport failed / TRANSPORT`。
- `patch-transport-retry.ps1`（可选）：把节点传输层遇到 `duplicate-node` 等错误时的
  `this.stop()` 改成 `destroy + scheduleReconnect`，避免被顶下线后永久失联。
- `restart-dsh.ps1` / `start-dsh-now.cmd`：通过计划任务或手动双击重启副机 DSH，
  能活过被杀的进程本身（不要在 exec 任务里杀了宿主原地拉起）。
- 四个 ps1 均用真实原始文件做过端到端演练与幂等复测；`transport.js` 补丁产出
  `26372 -> 26709 chars`，与副机上实际打出的结果一致。

## v1.1.4 — 2026-11-01

- **看板 machine 列被 nodeId 覆盖**：`dispatchOnce()` 回执时把 remote-agent 的
  `nodeId`（`<host-2>`）当成机器名写给 `/api/attach`，于是板子上同一台
  worker-2 一会儿叫 `worker-2`、一会儿叫 `<host-2>`（历史 9 条任务已留下这个写法）。
  现在回执统一走 `boardMachineName(nodeMachine(node))`，折回规范名
  `host / worker-1 / worker-2 / worker-3`；认领、心跳、回执三处口径一致。
  只影响新派出的任务，历史任务不改名。
- 附当日现场报告 `docs/summary-report-2026-11-01.md`。

## v1.1.3 — 2026-11-01

两个在真机上反复咬人的问题：

- **goal 超 300 字被板子截断**：`board_server.py` 的 `do_create` 存的是 `goal[:300]`，
  exec 命令被截成半句后会在副机上炸出 `ParserError … The string is missing the
  terminator`（2026-11-01 现场踩了两次）。`board_dispatch` 与 `/api/board/ui/create`
  现在建单前就拒绝，并把「长逻辑写成共享盘脚本、这里只传一句调用」写进 hint。
- **终态 note 只有「远程 completed」**：`syncRemote` 改为优先把副机最后一条
  `[stdout]` 日志写进板子 note，交付信息一眼可见；对象型 error 也能读出来了。
  注意这条依赖板子的 `do_mark` 支持 `note` 字段 —— 运行中的板子进程要重启才会加载。

## v1.1.2 — 2026-10-31

修 v1.1.1 之后暴露的**静默卡住**：任务真的派出去了，却永远停在副机审批里。

- 根因：remote-agent 的 `validateTaskStart` 对 `mode: exec` 的任务默认
  `approval: 'manual'`（`protocol.js:433-438`）——hub 挂起任务等面板批准，
  超时 30 分钟自动拒绝。Host 调度器派发时没传 `approval`，于是命令类任务
  一律挂 `pending_approval`；而 `syncRemote` 只认终态，板上就一直显示 running。
- 修法一：Host 调度器派发时显式带 `approval`。新配置项 `dispatchApproval`
  （默认 `'auto'`，设成 `'manual'` 可退回人工审批）。
- 修法二：`syncRemote` 遇到 `pending_approval` 时在板子上标一次 note
  （"等待副机审批…"），不再无声无息。
- 现场验证：worker-1 修好 `transportMode` 之后两条 exec 任务 4 秒内被 Host 派给
  remote-agent（`dispatched … remote=ui-…`），随后在副机侧挂审批 —— 本版就是
  为这一步补的。

## v1.1.1 — 2026-10-30

修复 v1.1.0 的致命一步：Host 调度器派不出去。

v1.1.0 把派发搬进 Host 之后，`POST /api/remote-agent/ui/dispatch` 在真实宿主上一直 401 ——
remote-agent 的 UI 路由每个请求都过 DSH 的浏览器鉴权围栏（`connection.requestRejection`），
后台进程没有会话 cookie 就不放行，于是任务永远停在 `queued`（plugcheck 用假 fetch，没暴露）。

- Host 调度器改用 `connection.authenticatedUrl()` 把本进程的 launch token 拼进一次 `/` 请求，
  换会话 cookie；缓存 10 分钟，遇到 401 自动重换一次并重试
- 副机 `nodeId`（Windows 计算机名，如 `<host-2>`）与板子机器别名（`worker-2`）按
  `MACHINE_BY_HOSTNAME` 对齐，忽略大小写/连字符；首次拿到节点列表时把映射写进 `_runtime.log`
- 调度器新增可诊断日志：`take skip` / `dispatch skip`（没有匹配的在线节点）/ `dispatch failed`
- plugcheck 增补一组断言：换 cookie、401 后重试、`nodeId` 别名匹配

## v1.1.0 — 2026-10-30

架构升级版：把「派发」和「终态回写」从浏览器搬进 Host 进程，补上 v1.0.2 遗留的
5 项 P1/P2（复核第 6/7/12/13/17 项）。20 项复核的逐条状态见 `docs/review-response.md`。

### 架构：Host 侧调度器（复核 #6）

- 新增 Host 后台 `dispatchOnce()`（4 秒）：对 `dispatch:'auto'` 且 `queued/stale` 的任务，
  先 `POST /api/take` 原子占位，再 `POST /api/remote-agent/ui/dispatch`，成功后
  `POST /api/attach` 回绑；失败 `POST /api/untake` 放回队列并写明原因
- 新增 Host 后台 `syncRemote()`（6 秒）：拉 `/api/remote-agent/ui/tasks`，把
  `completed → done`、`failed/aborted/interrupted/rejected → failed` 回写板子
- 浏览器不再轮询 remote-agent（删掉约 5.4 KB 的 `bgDispatch` 整段）：多开不再重复派工，
  关掉页面任务也不会停；面板「派工」只负责建单（`dispatch:'auto'`）
- 新配置 `autoDispatch`（默认 `true`），设 `false` 可退回「建单后手动 `remote_task`」的旧流程

### 板子协议（服务端需同步升级）

- 调用 `POST /api/take {task_id, machine, minutes?}` 原子占位：`dispatch` 必须为 `auto`、
  状态必须是 `queued`/过期 `claimed`、且没有被别人占住；`machine` 仍记真正执行机，
  占位者单独记 `taker`；同一 `taker` 重复调用是续租（`reentrant:true`）
- 新增 `POST /api/untake {task_id, machine}`：放回队列（`status=queued`、`dispatch=auto`）
- `POST /api/claim` 改为**原地合并**：旧实现整条覆盖会抹掉 `goal/title/mode/workspace/remote_id`
- `POST /api/create` 支持 `workspace` 字段；`POST /api/mark` 支持 `note`；`POST /api/attach` 清 `taker`
- 可选鉴权：服务端设 `GP_BOARD_TOKEN` 后，写请求必须带 `x-board-token` 头（本插件用配置里的
  `token` 自动带上）；不设则行为不变
- `/api/health` 增加 `auth` / `version` / `routes`，方便确认对面装的是哪个版本

### 修复（复核 #7 #12 #13 #17）

- **`sh_run` 输出流式限流**：`runOnce` 在 `data` 回调里就按 `maxOutputBytes` 截断（继续 drain
  管道，不阻塞子进程），不再把整段输出攒进内存最后才裁；超限体现在 `truncated`
- **`snapshot(limit)` 支持 `limit=0` 取全量**：`board_list` 改用全量快照，`limit` 上限提到 500，
  不再因为先裁 200 条导致 `total` 封顶、`done/superseded` 被切掉
- **`dispose()` 完整卸载**：清掉 `caps/live/dispatch/sync` 四个定时器、退订 `agent/created`、
  清 `portedAgents`；插件重载不再叠加定时器继续上报
- **能力探测不再阻塞**：`collectCaps` 改 async，5 个版本探测用 `execFile` 并发 + 10 分钟 TTL
  （原先串行 `spawnSync`，最坏阻塞 15 秒，还包含一次 Windows PowerShell 5.1 启动）

### 测试

- `scripts/plugcheck.mjs` 扩到 11 组断言：新增「建单带 `dispatch:'auto'`」「Host 调度器
  `take → dispatch → attach`」「`aborted` 折成 `failed`」「230 条任务不被截断」「`dispose()`
  清掉 4 个定时器」；定时器用 `setInterval` 打桩捕获后手动触发，不真跑、不挂住进程

## v1.0.2 — 2026-10-30

外部复核（20 项）后的热修版。判定与逐项证据见 `docs/review-response.md`；本次只修不依赖外部服务、
能在本仓库内闭合的问题。

### 修复（严重）

- **面板「派工」不再假成功**：`doDispatch` 先建板子任务（此前调的是根本不存在的 `/api/board/ui/create`），
  再回绑远程任务；任何一步失败都会在面板上报错并返回 `false`，不再出现「远程真派出、板子无记录」
- **有副机时点「派工」不再抛 `ReferenceError`**（`busyN` → `c.busyN`）
- **agent 层 `sh_*` 工具找回 `allowedRoots` / 超时 / 输出上限**：配置原先只挂在 `cfg` 上，
  agent 会话拿到的却是 `undefined`，导致根目录白名单退化成「不限制」
- **任务 ID 冲突**：`bd-` 前缀后追加 4 位 UUID，同毫秒建单不再撞板子的 409
- **`allowedRoots` 改为 realpath 比较**（Windows 忽略大小写），符号链接/junction 绕不过去；
  README 同步说明它只是路径白名单、拦不住命令内容本身

### 修复（一般）

- 面板任务标题改取 `t.title`（此前恒显示「(无标题)」或把备注当标题）；`goal` 不再被裁到 160 字
- 派工回写板子时保留真实执行机（`machine` 取请求体，缺省才用本机配置）
- `board_caps` / `board_metrics` 在板子不可达时返回 `ok:false`，不再回「没有匹配的机器」
- 面板认领/交付/打回失败会在面板上报错（此前 409 静默）
- 切任务时清空产物与备注草稿，不再把 A 的草稿提交进 B
- `apply()` 日志里的配置已脱敏（`token` 等键打码），不再把明文密钥写进 `_runtime.log`
- 删除 Panel 内引用未定义 `resolveNodeId` 的重复派工逻辑（改由 Host 侧 `bgDispatch` 统一负责）
- 「远程同事」入口的隐藏改为可还原（记录/恢复原内联 `display`，卸载时还原），并去掉全局
  `!important` 属性选择器
- 字号循环修正为读 16/18/20（此前读 15/17/19，刷新后必然回档）

### 测试

- `scripts/plugcheck.mjs` 重写：16 工具契约、`render` 返回文本块、四条 GUI 路由、标题/`goal` 不被裁、
  agent 层共享 `allowedRoots`、板子不可达时 `board_caps` 返回 `ok:false`；全程 `stubFetch`，不连真板子

## v1.0.1 — 2026-10-30

首个公开发布版。

### 功能

- **12 个 `board_*` 工具**：`board_status` / `board_list` / `board_claim` / `board_beat` /
  `board_done` / `board_fail` / `board_say` / `board_attach` / `board_dispatch` /
  `board_caps` / `board_assess` / `board_metrics`
- **4 个 `sh_*` 工具**：`sh_run` / `sh_read` / `sh_write` / `sh_list`（副机 worker 会话默认没有
  pwsh / read / write，这四个补上；从 dsh-shell 合并进来）
- **侧栏「作业板」面板**：任务表（筛选/搜索/展开/认领/交付/打回）、机器能力卡、一行派工、桌宠
- **Host 路由** `/api/board/ui/*`：浏览器不直接跨网访问板子服务

### 修复

- 桌宠立绘不再回退到本机绝对路径（`C:/work/pet/大肥鱼.png`）；包内 `assets/pet.png`
  缺失时返回可读的 404，而不是拿空路径去 `readFile`
- `sh_run` 工具描述里的示例路径改为 `notes.txt`，不再指向作者机器上的目录
- `package.json` 的 `files` 补上 `assets/pet.png`，从 npm/打包安装时不再缺立绘

### 文档

- 补齐 `repository` / `bugs` / `homepage` / `author` 与 LICENSE 署名
- README 安装示例换成真实仓库地址；配置段 `petImage` 改为留空用随包立绘
- `scripts/plugcheck.mjs` 注释修正为 16 个工具（12 个 `board_*` + 4 个 `sh_*`）
