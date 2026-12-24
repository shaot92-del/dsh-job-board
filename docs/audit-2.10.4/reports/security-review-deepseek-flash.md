# v2.10.4 阶段 B 独立只读安全审查报告 — 审计模型 `deepseek-flash`

- 审计模型 ID：`deepseek-flash`（DSH 宿主默认本地子代理模型）
- 审计执行者：`sec-2104-final`
- 模式：`readonly_internal_security_review`
- 报告性质：**独立内部安全审查、非外部 AI 外审、非发布授权、非用户验收代签**
- 报告时间：2026-12-24 21:58:54 +08:00（Asia/Shanghai）
- 对象版本：`@wfcj/dsh-job-board` v2.10.4（候选/冻结 r2 源码提交 `eb4e77f07b260c315a5cefe131baec386d7ab9df`）
- 对比基线：`72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a`；已批准修正提交 `ba559fc3516b16da82f93219d58b188bb3ba86e5`
- 裁决：**`PASS_WITH_DEFERRED`**（仅为本独立内部安全审查结论；不阻断 v2.10.4，不等于整体验收/发布门通过，不构成发布授权）

> 一句话结论：在本次实际审查范围与静态证据下，未发现新的 P0/P1 安全缺陷，未发现越权修改已登记延期 TODO；新发现 1 项不阻断本版的 **P2 正确性/可恢复性缺陷（F-01）**。测试、发布门与人工验收存在多项 `SKIP / WARN / INCOMPLETE / BLOCKED / NOT_RUN / DEFERRED`，不得合并为“全部 PASS”。

## 1. 范围、方法、独立性与限制

### 1.1 范围与方法

- 对象：候选仓 `<CANDIDATE>`、冻结副本 `<FROZEN_R2>`、规范 tarball `<FREEZE_EVIDENCE>\pkg-r2\wfcj-dsh-job-board-2.10.4.tgz`。
- 只读方法：`git rev-parse` / `branch` / `status` / `log` / `diff` / `show` 等只读命令、`Get-FileHash`、只读文件读取与 `rg` 静态检索、人工沿调用链复核。对源码关键点直接读取候选文件当前行号；未运行候选产品代码、未运行测试、未运行门禁、未执行任何 `.ps1`、未调用网络发布、未修改/暂存/提交候选仓、冻结树、测试、文档、tarball、profile 或共享盘。
- 未读取真实 profile 凭据或 token 原文。写入范围仅本报告目录；唯一交付文件为本报告。
- 重点审查面：租约/fencing/身份校验、看板派工与恢复路径、worker 持久 outbox/journal、维护通道完成回执、脱敏与凭据落盘边界、持久化/锁/并发、前端与其余产品变更的本次改动范围。对全部 8,614 行新增及 288,244 行删除的 v2.10.4 总差异**没有**逐行穷尽；结论限于实际审查的证据和范围，不是形式化安全证明。

### 1.2 独立性声明

- 本审查为新冷启动只读安全审查员 `sec-2104-final`，不延续前序任何会话，不是开发、测试修复或发布操作的参与者，不代表用户授权。
- 本报告为 **DSH 本地冷启动独立内部安全审查**，实际审计模型 ID 为 `deepseek-flash`；不是外部 AI 外审，不复制或冒用旧版审计结论/模型身份，不编造不存在的 v2.10.4 外部外审报告或模型 ID。
- 本轮未从外部 AI 外审副本取证；已检索交接/证据清单范围内亦无 v2.10.4 外部 AI 外审副本可登记。本报告不能充作外部 agy 外审或用户发布批准。

### 1.3 证据限制（诚实保留）

- 阶段 B fresh D1–D8 是**单物理机上三个隔离 DSH 进程**的证据，不是跨物理机、<LEGACY_MAINT_HOST_A> 或 <LEGACY_MAINT_HOST_B> 实测。
- D5/D6 因无真实云凭据只得到可操作 `blocked`，云推理未实际运行；D9–D12/A1 `NOT_RUN`；D8 仅测试只读 `maint version`，未测试 `maint` 写动词，也未覆盖 F-01 的崩溃恢复路径。
- 阶段 A 重测试整链 `INCOMPLETE`，自动测试/门禁/verify:public 与人工签收各自有明确限制，详见 §5。
- 本轮只做静态安全审查，未做动态渗透、未做真实故障注入；F-01 为源码调用链确定性推导，未在本阶段修改候选或运行复现驱动。
- TODO-2104-05/06/07 等 OPEN 项在本版未修；延期不抹去残余风险，也不使相关点变成 PASS。

## 2. 基线指纹与零源码/测试改动核对

### 2.1 本轮只读复核结果

| 项目 | 实际值 | 核对 |
|---|---|---|
| 候选分支 | `chore/v2.10.4-cleanup` | 实测 |
| 候选 HEAD | `eb4e77f07b260c315a5cefe131baec386d7ab9df` | 实测，符合任务指定 |
| 候选 `git status --porcelain=v1` | 0 行 | 本轮审查开始时实测；报告写入后再次复核见最终证据块 |
| 冻结 r2 HEAD | `eb4e77f07b260c315a5cefe131baec386d7ab9df` | 实测，与候选同提交 |
| 冻结 r2 `git status --porcelain=v1` | 0 行 | 实测 |
| 候选相对冻结 r2 | `git diff --name-only eb4e77f... -- .` 无输出 | 两者工作树一致（同提交，均干净） |
| 规范 tarball 字节数 | `1,573,145` B | 实测一致 |
| 规范 tarball SHA-256 | `64b8334c9866e0cd4eb654c88420644fa200af5e780af67b7edc93af56dd1e89` | 实测一致 |
| r2 增量 `ba559fc..eb4e77f` | 5 文件：`test/required-cases.json`、`test/worker/safe-port.mjs`、`test/worker/safe-port.test.mjs`（新增）、`test/worker/transport.test.mjs`、`test/worker/v2103-cross-end-redaction.test.mjs`；`+194/-51` | 实测：r2 相对已批准修正只改测试，无产品源码/脚本/文档变更 |
| `lib/solo-board.mjs` 在 r2 增量中 | 0 行 | 实测；SHA-256 `9f246bd2e01155e1f51e234b43141c74b323cd79b89390fc891597745e6170f7` 与外部台账登记一致 |

- v2.10.4 整个版本相对 `72e653a` 的总差异为 `78 files changed, 8614 insertions(+), 288244 deletions(-)`，包含大量 `docs/audit-2.10.3` 旧审计归档清理/搬移；这是已冻结候选的历史差异，不等于阶段 B 允许改代码。阶段 B **尚未生成 docs-only 最终 HEAD**，本报告基线仍是 r2 源码提交 `eb4e77f`。
- 本审查只写外置报告目录，候选与冻结树均未发生源码、测试、文档或配置改动；报告落盘后的复核结果见最终答复证据块。

### 2.2 本次直接读取的关键源码指纹

| 文件 | 字节数 | SHA-256 |
|---|---:|---|
| `lib/worker/worker.js` | 68,516 | `ff796db8005b4ae53f69ebfd360f3904fffed619d4fbb3127f710dbcf13be6be` |
| `lib/worker/worker-journal.js` | 23,901 | `77bb91fee1a1e8c982ff39d800b0e409b6f8c527249d2fdf6ba82e4c7fc342e8` |
| `lib/solo-board.mjs` | 61,938 | `9f246bd2e01155e1f51e234b43141c74b323cd79b89390fc891597745e6170f7` |
| `tools/board_server.py` | 176,293 | `0d7fc33200f004891bf3b9adb5952eae1decc256499666faa5bfed5409dfa3cb` |

## 3. 已批准合同、延期与 TODO 状态核对

### 3.1 已批准事项（不是新缺陷，本版不顺手修）

依据外置 `deferral-and-followup-ledger.md`（SHA-256 `9346b4bb3c0003d80edae60856fb30f506a7f39000dbd9b4fe58025d7c83dd3e`）及派单转录；本审查员未直接读取用户原始界面消息，批准来源以台账转录为准：

- 用户书面批准 `m10906`（2026-12-22 22:18 +08，经台账转述）**仅适用于 v2.10.4**：C1–C14 合同变更用于本版；`journalMaxEntries` 仅文档修正已完成（`ba559fc`，不是新增公开配置键，实际内部默认 `DEFAULT_MAX_ENTRIES=500`，见 `lib/worker/worker-journal.js:27`）。后续版本不静默继承。
- DEF-01（P2）、DEF-02..05（P3）经批准延期后续维护版本，本版未修，非新缺陷；读屏/触控相关 P2 延期，但**不豁免阶段 B 真实 GUI/无障碍人工验收流程**。
- 其他已登记延期/风险不是本审查的“新 P0/P1”，不因此阻断；但也不写成已修复或已验证安全。

### 3.2 TODO 状核（阶段 B 只登记、不改代码）

| 编号 | 状态/证据 | 核对结论 |
|---|---|---|
| TODO-2104-01 | OPEN，后续维护版本；`lib/solo-board.mjs:1329-1360` 旧禁用端口表 + 耗尽轮次仍 resolve 风险（外部 `cleanup-reviewer-testfix.md`） | 外部登记；r2 相对 `ba559fc` 对 `lib/solo-board.mjs` 改为 0 行，文件哈希与台账一致；本版未顺手修 |
| TODO-2104-02 | OPEN；`scripts/acceptance.mjs:58-62,66-81` 旧 `isBlockedPort` 表风险 | 外部登记，未作为本版修改目标，不属于新增 P0/P1 |
| TODO-2104-03 | OPEN；`test/worker/solo-board-port.test.mjs` 旧期望集合 | 外部登记；r2 增量为 0 行，未顺手改 |
| TODO-2104-04 | OPEN/非阻断；`test/worker/safe-port.test.mjs` 与 helper 同源 oracle 可选加固 | 外部登记，不阻断；不把“24 次成功”当穷尽证明 |
| TODO-2104-05 | OPEN，高优可靠性，目标后续维护版本；`step3\TODO-2104-05-followup-registration.md` | `doctor` 同步调用真实 `Get-ScheduledTaskInfo` 阻塞/超时树级清理风险，中高置信度归因，未证实的阶段 A 挂起根因不冒称已证实；本阶段零代码改动，未修。保留为残余风险，不阻断本版但不得视为已解决 |
| TODO-2104-06 | OPEN；`TODO-2104-06-followup-registration.md` | `verify:public` 市场目录 JSON `16,793,600 > 16,777,216` B 超限，fail-closed `network-error`；独立于发布状态的技术失败，未修。保留为 OPEN，不阻断冻结但使公开闭环门仍 FAIL |
| TODO-2104-07 | OPEN / P2 UX / Track B / 后续维护版本；`TODO-2104-07-followup-registration.md`、`step4\user-manual-signoff-20261224.md` | 用户 `m00569` 将版本徽标点击反馈延后下个维护版本，本版不改代码；该问题真实反馈缺口，**本版不作 PASS**，不记已修，不静默继承 |

- 小结：从候选=冻结 r2、r2 仅 5 个测试文件增量、外置登记时间与哈希核查看，**未观察到在冻结后越权修复 TODO-2104-01..07 的证据**。阶段 B 后续 docs-only 归档不属于产品修复，仍不得触碰源码/测试/包内容。

## 4. 安全/正确性审查发现

### 4.1 严重度汇总

| 严重度 | 数量 | 说明 |
|---|---:|---|
| P0 | 0 | 未发现 |
| P1 | 0 | 未发现 |
| P2 | 1 | **F-01 新发现**：维护任务完成结果跨进程重启补写时丢失内存票据，被永久拒绝并清理持久 outbox；不阻断本版，建议登记后续维护版本修复 |
| P3 | 0 新确认 | 旧协议残余等列为 INFO/残余风险，不冒称新已证实漏洞 |
| INFO | 若干 | 兼容性/降级模式/残余风险与审查覆盖说明 |

### 4.2 F-01 [P2，新发现，正确性/可恢复性，非权限绕过] 维护任务终态结果在“持久 outbox 已落盘、板端未确认、worker 重启”窗口丢失完成票据并被永久清理

**结论与影响**

当 `maint` 任务执行完成 `done`、结果已持久写入 journal outbox，但回写看板因断网/超时等未成功，且 worker 进程在板端确认前退出时：重启后运行期票据表为空，补写不带 `maintTicket`；板端按默认配置返回 `403 maint-ticket-required`；worker 把该码归为永久拒绝并删除 outbox/claim/payload。结果是**已完成结果无法归档、终态可能长期停在运行态直至孤儿回收，且持久结果被静默清理只留诊断计数**。这是新发现的可恢复性/正确性缺陷，影响维护任务高价值终态可靠投递；不是越权执行，不会伪造维护回执成功，故定 P2，不触发本次“新 P0/P1 才阻断”的阻断条件。

**精确代码证据与机理链**

1. 生成结果时仅在内存中附带维护票据，持久化 body 主动删掉票据：
   - `lib/worker/worker.js:568-576`：`status === 'done' && isMaintMode(task.mode) && task.maint_ticket` 时 `body.maintTicket = String(task.maint_ticket)`；随即 `const persistBody = { ...body }; delete persistBody.maintTicket;`，再以 `deliverOutcome({... body: persistBody }, ticket)` 投递。
2. journal 持久化白名单不含票据（这正是避免明文凭据落盘的预期安全边界）：
   - `lib/worker/worker-journal.js:351-374`：只持久化 `status/note/reason/result/artifact`，注释明确“不持久化任何票据/凭据类字段”；`readOutboxPayload` 返回的 payload 因而没有 `maintTicket`。
3. 票据只保存在进程内 Map，重启即失：
   - `lib/worker/worker.js:219`：`const runtimeTickets = new Map();`
   - `lib/worker/worker.js:783-807`：只有 `persistent === true && ticket` 才 `runtimeTickets.set(delivery.attemptId, ticket)`；未持久化到磁盘。
   - `lib/worker/worker.js:637-658`：`flushOne` 对 `entry.source === 'journal'` 读取 payload 后执行 `ticket = runtimeTickets.get(entry.attemptId) || ''`。新进程启动后该 Map 为空，补写拿不到票据。
   - `lib/worker/worker.js:673`：`if (ticket) params.maintTicket = ticket;`，空票据时请求不带完成票据。
4. 板端默认 fail-closed 拒绝无票完成，只有“已经终态”的重复回执才可能 200 幂等：
   - `tools/board_server.py:1523-1547`：对 `status=="done"`、`mode=="maint"` 且有 `maint_ticket` 的任务，`supplied` 为空且未启用 `GP_BOARD_LEGACY_GRACE=1` 时返回 `403 {"error":"maint-ticket-required", ...}`；有票据也必须常量时间匹配。
   - `tools/board_server.py:1648-1661`：同 epoch 且板端任务**已处于相同终态**才返回 200 `idempotent`；否则才走 `_maint_receipt_check(t, body, status)`。因此“板端尚未收到终态”的 outbox 补写必定先失败，而不是安全幂等成功。
5. worker 将这类失败归入不可重试并删除唯一持久结果：
   - `lib/worker/worker.js:41-52`：`PERMANENT_OUTBOX_CODES` 含 `maint-ticket-required`，且 `code` 匹配 `/^maint-ticket-/` 即 `retryable:false`。
   - `lib/worker/worker.js:692-703`：不可重试时对 journal 条目调用 `journalRejectSafe(entry, ...)`，随后删除 `runtimeTickets` 并 `stats.outboxRejected += 1`，只记 warn 日志与诊断计数。
   - `lib/worker/worker-journal.js:463-475`：`rejectOutbox` 删除 `state.outbox[taskId]`、对应 claim 并 `pushDiag`，再移除 payload 文件。
   - `lib/worker/worker.js:590-599`：若首次同步投递路径已归为 permanent，同样只计数/记 warn；即便结果刚执行完，也会被清理而非保留待恢复。
6. 结果可能已在 journal 中持久化并保留 note/result 正文，理论上可供人工取回，但正常自动恢复路径不会再把该条目送回板端；进程崩溃后无任何机制重建 `runtimeTickets`。

**触发条件与证据边界**

- 触发条件精确为：维护任务完成 `done`（任务带服务端 `maint_ticket`）→ 结果 enqueue 到 journal 成功 → 板端 mark 未成功（断网、超时、5xx 重试耗尽等）→ worker 在板端确认前重启/崩溃 → 新进程 flush 该 journal outbox → 403 `maint-ticket-required` → 永久清理。
- 若进程未重启，同一进程内存 Map 仍持有票据，普通暂时网络失败可继续补写；若重启时板端已经成功而仅响应丢失，重启后的幂等 200 分支可成功。这不是“所有维护任务都失败”，而是上述崩溃窗口的确定性恢复缺口。
- D8 仅执行只读 `maint version`，未执行写动词，也不包含故障/重启，不能证明此路径通过；本轮未执行维护动作、未写 worker state，因此结论基于源码静态推导。
- 没有发现由此获得额外权限：板端默认仍 fail-closed 拒绝无票 done，worker 也不会伪造 `maint_receipt_verified`。因此不定 P0/P1，也不把它误写成已证实凭据泄露。

**修复建议（本阶段不实施）**

- 不得简单把原始 `maintTicket` 写进 journal/outbox（会破坏当前“票据不落盘”的安全边界）。
- 推荐二选一并补行为回归：
  1. **可恢复的完成授权**：与板端协议协同，为已 claimed 的维护 attempt 提供不落明文的可恢复回执能力（例如由服务端签发/校验绑定 taskId+attemptId+lease_epoch+holder 的一次性完成能力，或安全重取机制）；重启后仍能证明是该 attempt，且仅能完成一次。
  2. **至少不静默删除**：对带 maint 的持久 outbox 遇到 `maint-ticket-required` 不从 journal 直接清除，保留/quarantine 结果并告警、将板端任务明确转可操作 `blocked` 或提供管理员取回工具；不能把“永久拒绝”当普通过期无价值结果丢弃。
- 回归测试：维护 done → 板不可达 → outbox 持久化 → 模拟进程重启（runtimeTickets 清空）→ 板恢复 → 断言终态回执得到验证且只完成一次；以及无恢复凭据时保留结果并显式 blocked、绝不清空持久结果。现有阶段 A outbox 测试/通用 idempotent 测试不能替代此维护专项用例。

### 4.3 已审查面与未发现的新 P0/P1（含残余风险/INFO）

以下为实际阅读的代码/差异面，未发现新的 P0/P1；不代表这些面“零风险”：

1. **认证、身份与 epoch fencing**：核对 `tools/board_server.py:1020-1052` `_fence_reject`、`:1612-1665` `do_mark` 及 `lib/worker/worker.js:31-88, ...`。
   - fenced 任务携带过期 epoch 返回 `409 lease-epoch-stale`；未带 epoch 返回 `409 lease-epoch-required`，优先于 identity/holder/terminal 兼容分支；`isFenceConflict` 与 `classifyOutboxFailure` 识别该协议错误。终态同 epoch 重复 mark 返回 200 idempotent 且不重写终态；`fenced_ok` 由 `(machine, lease_epoch)` 绑定，machine 不一致仍拒绝，去掉回环 `is_local` 豁免后仍要求 machine/holder 身份。静态检查未见由此引入新的无票据成功或跨机回写。
   - **INFO 残余 1**：`status == "superseded"` 归档在 `board_server.py:1029-1030` 被有意豁免 epoch 校验，为旧管理员/归档接口兼容；这仍是持有相应写 token 的授权面内的覆盖能力，不应视为普通 worker 写路径，也不是新的未授权漏洞。建议后续版本评估是否用独立管理员能力隔离。
   - **INFO 残余 2（旧协议兼容）**：`parseLeaseFromTask`（`worker.js:78-82`）只有 `lease_protocol >= 2` 且 epoch 存在才启用 fenced；旧协议任务回退 holder-scoped 校验（`_fence_reject` 最后分支）。滚动升级期间的 legacy 任务没有 epoch 防延迟写，属已声明兼容边界；D9–D12 升级/回滚故障演练 `NOT_RUN`，不能宣称端到端升级恢复已实测通过。
2. **派工恢复与调度所有权**：只读核对 `lib/dispatch-service.js`、`lib/solo-board.mjs` 与 `lib/worker/worker.js` 的 claim / attach / markRunning / beat / reconcile 恢复路径。`markRunning` 在 `isFenceConflict` 时于本地任务真正执行前跳过（`worker.js:442` 及相邻判断），claim 响应含 `leaseEpoch/protocol` 才升级为新协议；恢复/重试路径在静态代码上仍保留 attemptId/leaseEpoch 传递。未在本报告断言所有状态矩阵均安全；本轮未做故障注入，对丢失响应/网络分区/双 worker 的运行时竞争证明主要依赖阶段 A 定向测试记录而非本审查复现。
3. **凭据、脱敏与 journal 内容**：journal 显式白名单字段且 `persistBody` 去除维护票据，未在新增持久化路径中发现明文凭据字段；state 目录/文件锁和权限见 `worker-journal.js`。没有打印真实 token/凭据原文，未读取真实 profile。F-01 正是这一安全边界与可恢复性目标冲突的缺口；本报告不建议用“持久化明文票据”方式修复。未对全部日志/UI 脱敏做穷尽证明，残余由测试与红队另行覆盖。
4. **持久化、锁、并发与文件路径**：核对 `lib/worker/worker-journal.js`、`lib/state-file.mjs` 的原子写/锁封装、payload 文件命名（由 taskId/attemptId 派生哈希）、entry 数上限默认 500、payload 大小拟合、attemptId 比对后 ack/reject。未发现明显的路径穿越、旧 attempt 误删新 attempt outbox 或跨任务结果覆盖；`journal` 不可写/未配置时降级为内存 outbox（`worker.js:794-807`）是已知设计降级，进程崩溃会丢失该内存结果，属残余可用性风险（错误日志/计数可观测，不等同于持久恢复成功）。
5. **维护通道**：核对 `maint_ticket` 生成/回传、`_maint_receipt_check` 常量时间比对、仅已终态幂等 200 绕过票据校验的路径（该路径不改变结果，未见鉴权绕过）。维护写动作在阶段 B D8 未实测；F-01 为维护 done 回写专项缺口，其他 maint 写动词的参数/allowlist/吊销路径不在本轮新增代码审查的充分验证范围，残余风险保留。
6. **前端/XSS/注入与其他产品代码**：本轮总体差异包含 `lib/client.js`、`lib/index.js`、脚本与测试的大量行为保持清洗/合同变更；审查了差异范围与恢复/租约相关调用链，未对全部前端渲染插值、HTML 注入、命令执行入口逐点重审。未发现新的已证实问题，但**不宣称前端/命令执行面零风险**；v2.10.3 旧外审结论未移用于本版。

## 5. 对阶段 A 测试、基线门禁、verify:public、fresh D1–D8 与人工签收的独立评价

> 以下数字来自外部原始日志/报告/转录与本轮只读复核；本审查员未重跑这些测试/门禁/网络检查，不把它们冒充本审查的实跑结果。各项状态严格区分，不允许合并为全绿。

| 证据项 | 独立评价（标签） | 事实、范围与限制 |
|---|---|---|
| 候选/冻结/tarball 指纹 | **PASS（仅基线一致性）** | 见 §2；等于冻结 r2，不等于测试/发布通过与产品零缺陷 |
| 阶段 A 默认 `npm test` | **PASS（主套件，带 SKIP）** | 1088 tests / 1085 pass / 0 fail / 3 skip；2 个 heavy 默认跳过 + 1 个 symlink 权限限制跳过未提权，均不计 PASS |
| 阶段 A heavy 整链（tests） | **INCOMPLETE，不计 PASS** | 曾 >10min 挂起中止；定向 `exec-runner` 38/38 不等于整链完成。TODO-2104-05 记录高优怀疑面，未直接证实挂起根因；不作为整体自动测试通过证明 |
| `npm run smoke` | **PASS（该范围）** | 16/16 报告；不覆盖真物理多机、D5/D6 云推理、全部无障碍/维护写/重启窗口 |
| 基线 `gate`（eb4e77f） | **FAIL（exit 1，最终门未通过）** | 在预期缺失 `docs/audit-2.10.4/summary.md` 和 `counterproof/summary.json` 处 strict 失败；仅基线缺档证据，不能记最终 gate PASS |
| 基线 `prepublishOnly`（eb4e77f） | **FAIL（exit 1，整链 INCOMPLETE）** | 同样因缺 `docs/audit-2.10.4` 审计文件在 strict 失败，未到后续全链；不能把前置子检查拼成 prepublishOnly PASS |
| 子检查 identifiers | **PASS（有限范围）** | 仅当前 tracked 1003 文件/28 规则/0 命中；未扫 git 历史、未跟踪/忽略文件、构建产物、日志、副本、tarball；不能推出“全仓清零/零明文/零内部标识” |
| 子检查 check-text | **PASS，但带 487 WARN** | WARN 不隐藏；不升级为无警告 |
| 子检查 plugcheck | **PASS，但带旧告警** | 18 tools / 38 routes；旧 ignored install-manifest 2 文件 size/hash 告警非本版修改，仍不得写成无告警全清 |
| client-render-smoke | **PASS（114/114，该自动渲染范围）** | 自动渲染不等于真实 DSH GUI/视口/键盘/读屏人工验收 |
| deploy / share 子检查 | **PASS，但带 15 WARN** | 15 条旧分发脚本 WARN；share 子检查通过不代表发布已同步或授权共享盘操作 |
| `verify:public -- --version 2.10.4` | **FAIL（0/3，现状）** | 发布前真实基线：tag missing；npm latest 2.10.2 != 2.10.4；market 响应 16,793,600 > 16,777,216 上限 `network-error`（TODO-2104-06 OPEN）。发布后必须在授权发布动作完成后重验；不可写成发布闭环通过 |
| D1 host exec | **PASS（隔离进程拓扑）** | `done` exit0；使用冻结 r2 已有只读 `probe-caps.ps1`，非本阶段新写 PS 驱动；结果缺结构化 `dsh-result` 但退出 0/终态 done，仍按 exec 执行结果记 |
| D2 worker-1 exec | **PASS（隔离进程拓扑）** | `done` exit0；同一物理机隔离进程，不等于跨 PC |
| D3 worker-1 agent auto | **PASS（本地真实推理）** | 配置本地 `local-transformers/Qwen2.5-0.5B-Instruct`，返回 `D3-2104-AGENT-OK`；本地推理非云 |
| D4 worker-1 agent 指定本地模型 | **PASS（本地真实推理）** | 返回 `D4-2104-LOCAL-OK`，`remote_id` 空；符合本地/直连不误入远程桥；非云 |
| D5 worker-1 cloud model | **BLOCKED（契约 PASS，不计云推理 PASS）** | 无真实云凭据，`blocked` `agent-provider-auth-required`、预算 refund、有登录指引；满足 WI 可操作 blocked 契约，但真实云推理未运行。WI 明确 `verdict=BLOCKED` 不能作为通过，故单行 BLOCKED、不计 PASS |
| D6 worker-3 cloud model | **BLOCKED（契约 PASS，不计云推理 PASS）** | 无真实云凭据，`blocked`、预算 refund、API key 配置指引；同上，单行 BLOCKED、不计 PASS |
| D7 worker-1 不存在模型 | **PASS** | `blocked` 186ms、`agent-model-unknown`、note 含不在在线清单并给可用本地模型；是预期可操作拒绝，不是模型成功执行 |
| D8 worker-1 maint version | **PASS（仅只读 version）** | `done` `verb=version ok=1 plugin=2.10.4`；只读探测不得与维护写通道混算；不能证明 maint done 回写/恢复完善 |
| D9–D12 故障/恢复/升级回滚 | **NOT_RUN** | 无证据；不得以阶段 A 单测/`dispatch-recovery-smoke` 替代真实演练，F-01 正属未覆盖的恢复窗口 |
| A1 App 联调 | **NOT_RUN** | 未执行 |
| 人工验收（精简 8 项） | **部分用户签收确认；整体非 8/8 PASS；版本徽标不作 PASS** | 用户 `m00323` 实测“版本徽标无正常反馈，其余正常”，`m00351` 选方案 A 延期，`m00569` 确认其余各项全部通过验收。签收仅限精简 8 项核心烟雾；①加载/②主面板/④主题有部分截图辅助，⑤键盘焦点/Esc、⑥桌面缩放、⑦窄窗宽度无逐动作/逐格独立截图或日志，仅登记为用户签收确认，不伪称 AI 独立技术 PASS；③高频交互中版本徽标反馈缺口使该项整体不作 PASS；⑧停止隔离由 Lead 执行日志/事后核对 + 用户确认，本审查未运行停止脚本。不是 61 项全量，不是发布授权 |
| 读屏 4 项 / 触控 2 项 | **DEFERRED（未测，不计 PASS）** | `m10906` 延期不豁免真实 GUI/无障碍人工验收流程；未实测不记通过 |
| 视口 × 缩放组合 | **仅抽检，其余未覆盖** | 未逐格执行/未覆盖部分不计 PASS |
| 外审证据 | **无可登记 v2.10.4 外部 AI 外审副本** | 已检索范围内不存在；本报告为 DSH 内部独立安全审查，不伪造外审 |
| 测试工具 AV 误报事件 | **INFO（工具/环境记录，不作产品缺陷或通过依据）** | `av-false-positive-analysis.md` 仅说明测试工具误报事件，本审查未执行其中任何脚本；不据此宣称无告警/无风险，也不替代 fresh 证据。`real-acceptance-v2` 改用 Node ESM/Python 驱动后如实记录未出现 AV 弹窗/告警/拦截；D1/D2 复用已有只读 probe 非新 PS 驱动 |
| CI run `51097548576` | **交接记录，未独立联网复验** | 无凭据/未强求联网；handoff 记 success head `eb4e77f`，仅作背景，不改写本轮基线/门禁事实 |
| 阶段 B docs-only 最终 HEAD 与最终门禁 | **NOT_RUN / 尚未存在** | 归档尚未写、最终 docs-only HEAD 尚未产生，最终完整 gate/prepublishOnly/strict 尚未执行；在本报告基线不能称最终发布门通过 |

## 6. 是否阻断、条件建议与裁决

### 6.1 是否阻断 v2.10.4

- **不阻断 v2.10.4 冻结/本阶段推进**：未发现新的 P0/P1 或硬性不可接受的安全漏洞；已批准延期 DEF/TODO 不阻断；新发现 F-01 属 P2 可靠性缺口，建议后续维护版本修复并补恢复回归，不触发本任务的阻断门槛。
- 本“不阻断”仅为本独立内部安全审查的通过/不阻断意见，**不等于**：
  - 最终文档/压缩包/发布门已通过；
  - D5/D6 云推理、D9–D12、A1、无读屏/触控/全量 GUI 验收已通过；
  - 已验证维护写动作/崩溃恢复无缺陷（F-01 表明并非如此，D8 只测只读 version）；
  - TODO-2104-05/06/07 已解决或已获豁免；
  - 用户已给出发布授权。发布授权必须由用户另行给出。

### 6.2 对 docs-only 归档、最终门禁与发布门的建议（均为条件建议，不是授权）

1. **docs-only 归档**：可在不修改源码/测试/包内容/冻结物的前提下，另行提交 `docs/audit-2.10.4` 审计留档（写本报告结论、F-01、D1–D8 fresh 及限制、延期/TODO 状态）。归档提交会改变 Git HEAD；最终冻结/包指纹/证据报告必须明确 r2 源码 `eb4e77f`、docs-only HEAD 与新/沿用 tarball 的对应关系，不能混写为同一 HEAD。不要把本报告写成外审、不要把签收写成 8/8 全 PASS、不要写成全部发布门通过。
2. **最终门禁**：在最终 docs-only HEAD 重新完整执行要求的 gate/prepublishOnly/strict 与必要的反证/审计检查；要求各必需项真正通过，任何 SKIP/WARN/INCOMPLETE/超时不得汇总为 PASS。当前基线 exit1 是待归档缺档，不能以它判产品失败，也不能以局部子检查替代整链；TODO-2104-05 的 heavy 链风险应继续保留并如实登记，不在阶段 B 顺手改代码或绕过门禁。
3. **真机/发布证据门**：D5/D6 仍是 BLOCKED，不能算两条通过；若 WI 或最终审计要求 D1–D8 全量无 BLOCKED，则须由授权执行者用真实可操作云凭据补测，或由用户/审计流程明确裁决（本审查员不代为豁免）。D9–D12/A1 保持 NOT_RUN，除非另有授权补做；单物理机证据不得写成跨机验证。TODO-2104-05/06/07 与 DEF 仅按各自批准/登记范围处理，不静默继承到后续版本。
4. **发布闭环**：当前 `verify:public` 0/3 FAIL，不是通过；`TODO-2104-06` 市场响应体积上限仍 OPEN。仅当用户另行授权实际发布动作后，重验 GitHub/npm/market 三通道（以及干净 profile 在线安装路径）全 PASS 才可宣告发布闭环。任何发布动作均不得由本审查员执行或代用户授权。
5. **人工/无障碍验收**：保留“精简 8 项、其中版本徽标不作 PASS、⑤–⑦仅用户口头/签收确认无逐动作独立证据、61 项未全量、读屏/触控 DEFERRED、视口缩放仅抽检”的限制说明；不得用 m10906 或本安全结论豁免真实 GUI/无障碍人工验收流程。
6. **F-01 处置**：建议另立外置后续维护待办（如 TODO-2104-08，仅建议编号）记录 `lib/worker/worker.js` 与 `tools/board_server.py` 的精确行号/机理/影响/回归需求；本阶段不修改冻结候选，不在发布说明宣称“维护结果断网重启补写已完整恢复”。其是否进入 v2.10.5 或是否获独立延期批准由用户/Lead 后续决定；本报告不越权批准延期或发布。

### 6.3 最终裁决

**`PASS_WITH_DEFERRED`**

- 唯一裁决枚举为 `PASS_WITH_DEFERRED`（严格只用规定的四种枚举之一）；理由是本次内部安全审查未发现新 P0/P1，存在已获书面批准的 DEF/延期，并新增 1 项不阻断本版的 P2 F-01。
- `PASS_WITH_DEFERRED` 仅描述安全审查判断，**不是**对外审通过的声明，不是完整发布审计通过，不是验收全部通过，不是发布授权。发布前/发布后的其他硬门仍有上述 BLOCKED/FAIL/NOT_RUN/INCOMPLETE，必须按各自流程处理。

## 7. 输入证据清单与 SHA-256（本轮实际读取/核验）

> 超过以下清单的原始日志/模型输出未全部重读；任务包、外置交接/台账、阶段 B 测试与真机报告、签收转录已按派单与关键章节核对。以下哈希为本轮 `Get-FileHash -Algorithm SHA-256` 实测（小写十六进制）。未将任何真实凭据/隔离 profile token 文件纳入内容读取或哈希清单。

| 证据 | 字节数 | SHA-256 |
|---|---:|---|
| `docs/release-work-instruction.md`（冻结 r2） | 18,166 | `c030021ee0e5ccba12ab1e3e6f574ad28cfc33ddaa93babbe95cfcf54e000a12` |
| `docs/release-audit-standard-R1.md`（冻结 r2） | 6,927 | `d5a4cea37b8eef4c84a03280649e0407dd3b22b245f25b7e5e0dc9e02a8f785d` |
| `handoff-v2.10.4-20261223.md` | 30,939 | `6e52a268160b7e734fe2ce04531ebf4fb643947a2bfc659c4bba69e3eebd4170` |
| `freeze-record.md` | 11,637 | `3df6feacef8c3e56d33d359f347c6f0e76139fcdbf829ded9fc0e8b2e1601238` |
| `deferral-and-followup-ledger.md` | 7,313 | `9346b4bb3c0003d80edae60856fb30f506a7f39000dbd9b4fe58025d7c83dd3e` |
| `release-chain-preflight.md` | 26,547 | `1a212f84cdcdc90e7aba4035c0febc00e0c56be1e3e666c12326eb94935e53b8` |
| `release-2104\evidence-inventory.md` | 26,065 | `1bafab26bbfcc1e9135246ea25a31e280ad1351a2284b2caf3b2ed94a600e696` |
| `gates-baseline\run-meta.json` | 4,578 | `fd60e73136315fc307cbd8df768e92098339cce2cdcd4f9a604711db4064dac4` |
| `av-false-positive-analysis.md` | 60,855 | `f6b064548e35418306c1dec167b506c939851cf2b454723a203ee7db3789e9e3` |
| `step3\TODO-2104-05-followup-registration.md` | 5,726 | `9f4e4aa69833c6da622f5b855e5df9fe0d0c59a3b81cc73cb89b74756391c2a4` |
| `TODO-2104-06-followup-registration.md` | 5,528 | `42d09c7a581ba2c77e15e5d9e5858b866ba450917fa92d4dc695d6d557164709` |
| `TODO-2104-07-followup-registration.md` | 12,587 | `b7ce32d638ece2df09870569e73e670605210d95cec40ca16305bddfd90b94e9` |
| `step4\user-manual-signoff-20261224.md` | 14,154 | `c577772e7e8d08f26a232b2ef7454c307676353aca5766b37532c4d60e807b79` |
| `real-acceptance-v2\tester-report.md` | 7,691 | `78898b1f0e8223d1a398d955463435a7231b292f10508540d9696c8602a27024` |
| `real-acceptance-v2\fresh-evidence.json` | 15,596 | `6624bfb6fc3b4f382e3a05d58261ad033be2f76977243e49a0c049ed7a122ba1` |
| `real-acceptance-v2\raw\d-matrix-run.json` | 9,479 | `6423e22b39e8384f8f6ec1cd80557be564d9b9364e6327a33649cc4373be54c2` |
| 阶段 A `testfix-verify-report.md` | 18,231 | `525416d10b09a154b43f9a3a8d3d25abc45dec00988ce1c5f2af241098a82109` |
| 阶段 A `cleanup-reviewer-testfix.md` | 21,204 | `7757d5c5f8580c4230724a790b84d749316c7ff814739375692a43c33634a974` |
| 规范 tarball `wfcj-dsh-job-board-2.10.4.tgz` | 1,573,145 | `64b8334c9866e0cd4eb654c88420644fa200af5e780af67b7edc93af56dd1e89` |

- 说明：清单中 `handoff`、`freeze-record`、`release-chain-preflight`、`av-false-positive-analysis`、阶段 A 两报告等，本轮只读哈希/关键摘要核对；原始证据全文未全部逐行重读。原始测试/门禁/真机执行者对其日志完整性负责，本报告独立指出其限制，不复制旧审计结论。

## 8. 本轮实际只读命令/退出状态与报告证据块

- `git -C <CANDIDATE> rev-parse HEAD` / `branch --show-current` / `status --porcelain=v1`：exit 0；输出 `eb4e77f...`、`chore/v2.10.4-cleanup`、0 行。冻结 r2 同命令：exit 0；同 HEAD、0 行；`git diff --name-only eb4e77f -- .` 无输出，exit 0。
- `Get-Item` / `Get-FileHash -Algorithm SHA256`（规范 tarball、上述输入清单、关键源码）：exit 0；结果与 §2、§7 一致。
- `git -C ... diff --name-status ba559fc..eb4e77f`、`git diff --shortstat ba559fc..eb4e77f`、`git log -3 --format=%H %s`、`git diff --name-only eb4e77f -- .`：exit 0；证明 r2 相对修正只改 5 个测试文件 `+194/-51`、solo-board 0 行、候选=冻结。
- 只读 `grep/read`：读取 `worker.js`、`worker-journal.js`、`board_server.py`、`lib/solo-board.mjs` 相关源码与测试/签收/待办文件；未写回、未执行这些文件。无 `.ps1` 执行、无 `npm test` / `npm run gate` / `npm run publish` / 网络发布调用、无凭据读取。
- 唯一写操作：在 `<PHASE_B_EVIDENCE>\security-review\` 新建目录并写本报告 `security-review-deepseek-flash.md`。未写入候选仓、冻结树、tarball、profile、共享盘或其他位置。
- 报告文件路径：`<PHASE_B_EVIDENCE>\security-review\security-review-deepseek-flash.md`。报告自身落盘后的字节数/SHA-256 与候选最终 HEAD/status 复核结果见交给 Lead 的最终答复证据块；自哈希不在文件内部自引用。
- 审计模型 ID 再次确认：`deepseek-flash`；性质再次确认：DSH 本地冷启动独立只读内部安全审查，非外部 AI 外审，非发布授权，非用户签收。

---

## 归档规范化说明（非原报告正文）

- 本文件为独立内部安全审查报告原文的归档副本；审计模型 ID 保持为 `deepseek-flash`，执行者 `sec-2104-final`，裁决保持 `PASS_WITH_DEFERRED`，新发现 `F-01`（P2）及其余审查边界不变。
- 归档规范化（修订 2）：将宿主绝对路径规范化为逻辑别名，将两个旧机器代称替换为中性逻辑别名 `<LEGACY_MAINT_HOST_A>` / `<LEGACY_MAINT_HOST_B>`（仅为入库标识脱敏），并统一 LF；未改写事实、数值、结论、计数、发现或建议。原始外部文件保持未改，SHA-256：`f4915f3c89720453e026e3b0fb0953d5ce63e8c204a6702e49e1075cba1400f9`（36,071 B）；归档副本字节数/SHA-256 由 `scope/evidence-manifest.json` 与 `summary.md` 单独记录，不再与原始文件同哈希。
- 本报告是实际完成的独立内部只读安全审查，不是外部 AI 外审；不替代发布授权、用户签收、完整发布审计或未执行的 D9–D12/A1。
