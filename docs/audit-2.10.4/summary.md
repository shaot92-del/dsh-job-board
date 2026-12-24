# v2.10.4 发布验收审计留档

> **性质：docs-only 证据归档，不是发布授权，也不是外部 AI 外审报告。** 本归档按 Lead `m00317` 裁定采用原始 tester 的契约验收观：顶层 `counterproof/summary.json` 的 `verdict=PASS` 仅表示 D1–D8 **按 WI §5.2 书面契约验收标准满足、可进入归档**。原始 `fresh-evidence.json` 保持原样且其整体保守裁决仍为 `BLOCKED`；D5/D6 的任务终态仍为 `blocked`、真实云推理 **未执行**，矩阵行判定保持 `BLOCKED`，不能写成 8/8 PASS、全部任务 done 或云端已测。

> **归档修订 2（标识脱敏规范化，2026-12-24）：** 按发布链路标识门禁反馈，仅修订归档文档/归档副本中的旧机器代称：两个旧代称分别替换为中性逻辑别名 `<LEGACY_MAINT_HOST_A>` / `<LEGACY_MAINT_HOST_B>`，并同步重算归档副本字节数/SHA-256。原始外部报告、原始台账与冻结物未改；事实、数值、裁决、计数、模型 ID、发现与限制均未改。归档安全报告副本不再声称与原始报告同哈希，原始报告仍以原 SHA-256 登记。

## 1. 身份、时点与总结论

| 项 | 值 |
|---|---|
| 版本 / 分支 | `2.10.4` / `chore/v2.10.4-cleanup` |
| 代码基线 / 证据主体 | `eb4e77f07b260c315a5cefe131baec386d7ab9df`（冻结候选、冻结 r2、D 矩阵主体）；归档 docs-only 提交只新增本目录，不改代码/测试/包/门禁 |
| 归档组装者 | 本地施工子代理 `release-2104`；只读汇总与证据写入，不是独立审计员、安全审查员或人类签收人 |
| 归档组装时点 | 2026-12-24 22:02 +08 左右（精确生成时间见各 JSON `generated_at`） |
| D1–D8 实际执行窗口 | `2026-12-24T13:49:32.367Z`–`2026-12-24T13:49:52.862Z` |
| 冻结包指纹 | 1,573,145 B，SHA-256 `64B8334C9866E0CD4EB654C88420644FA200AF5E780AF67B7EDC93AF56DD1E89` |
| **反证顶层 verdict** | **`PASS`（仅契约验收观，可进入归档）**；`original_fresh_evidence_verdict=BLOCKED`、`cloud_inference_executed=false`、`not_release_authorization=true` |
| D1–D8 执行/沿用 | 本版本真实执行 `freshly_executed=8`、沿用 `carried_over=0`；原始任务 `done` 5 条（D1/D2/D3/D4/D8）、`blocked` 3 条（D5/D6/D7） |
| D1–D8 行判定 | **PASS 6（D1/D2/D3/D4/D7/D8）/ FAIL 0 / BLOCKED 2（D5/D6）/ NOT_RUN 0**；独立 `contract_acceptance` 为 8/8 |
| D9–D12、A1 | **NOT_RUN（5 项）**；不用单测、smoke、渲染或人工反馈替代 |
| 人类签收 | 仅精简 8 项核心烟雾：其余 7 项获用户签收，版本徽标反馈不作 PASS（TODO-2104-07）；不是 61 项全过，不是 D 行或发布授权 |
| 独立内部安全审查 | 已完成：`deepseek-flash` / `sec-2104-final`，`PASS_WITH_DEFERRED`，无新 P0/P1，新 P2 `F-01`（后续维护建议，不阻断本版）；**不是外部 AI 外审** |
| 外部 AI 全量审计 | **未开展、无报告、未提供外审模型 ID**；不以内部安全审查冒充外审 |
| 发布授权 / 动作 | **未给出**；本归档无 push、tag、Release、npm publish、共享盘同步、真实 profile/<LEGACY_MAINT_HOST_A>/凭据操作 |

机械门禁口径：`scripts/check-release-audit.mjs --strict` 要求顶层 `verdict=PASS`、D1–D8 行无未知状态、BLOCKED 行备注写明实质原因，以及 `freshly_executed>0 && carried_over===0`。本归档如实满足；D5/D6 的 BLOCKED 行带实质原因，`verdict=PASS` 来自原始 tester 的 `acceptance-clarification.md` 并由 Lead 裁定采用，不修改 raw、不伪造 `release-waiver.json`、不把 D5/D6 行改为 PASS。归档预检在外部只读 fixture 上实跑 strict，结果见外部 `strict-precheck-final.log`；提交后对最终 docs HEAD 的只读 strict 输出见外部 `final-commit-receipt.md`（不在同一提交内自引用）。

## 2. 证据来源与路径别名

入库文档不含宿主个人绝对目录、原始 profile、真实凭据或主机私有信息。逻辑别名：`<CANDIDATE>` 候选 checkout；`<PHASE_B_EVIDENCE>` 阶段 B 外部证据根；`<PHASE_B_EVIDENCE>/real-acceptance-v2/` 新 tester 真实 D 证据；`<PHASE_B_EVIDENCE>/security-review/` 内部安全审查原始目录；`<PHASE_A_EVIDENCE>` 阶段 A 独立测试报告/日志；`<FREEZE_EVIDENCE>` 冻结记录、交接、tarball。`scope/evidence-manifest.json` 逐文件记账原始输入与归档副本的字节数/SHA-256；`scope/candidate-identity.json` 记录候选基线身份与关键指纹。原始外部材料未被本角色改写。

## 3. 真实 D1–D8 新鲜证据

### 3.1 执行环境、来源与契约验收依据

- 原始 tester 报告 `<PHASE_B_EVIDENCE>/real-acceptance-v2/tester-report.md`：7,691 B，SHA-256 `78898b1f0e8223d1a398d955463435a7231b292f10508540d9696c8602a27024`。
- 原始机读总账 `fresh-evidence.json`：15,596 B，SHA-256 `6624bfb6fc3b4f382e3a05d58261ad033be2f76977243e49a0c049ed7a122ba1`；**保持原样，保守整体 verdict 为 `BLOCKED`**，其中记录真实任务状态、云推理未执行和范围限制。逐轮总账 `raw/d-matrix-run.json`：9,479 B，SHA-256 `6423e22b39e8384f8f6ec1cd80557be564d9b9364e6327a33649cc4373be54c2`。
- 原始 tester 的独立验收澄清 `<PHASE_B_EVIDENCE>/real-acceptance-v2/acceptance-clarification.md`：8,185 B，SHA-256 `083a2d8219cabf0c55a059a4aff165cea0f5efae3565337963fbc69b99a76ef5`，原文完整归档于 `reports/acceptance-clarification.md`（同字节/同 SHA-256）。它依据 WI §5.2 lines 141–142：D5/D6 实际任务为带可操作指引的 blocked（缺云登录/API key，预算已退，非静默 failed），命中书面允许的可操作 blocked 分支；D7 为预期模型拒绝。原始 `fresh-evidence.json` 未被覆盖，其保守 `BLOCKED` 继续披露；Lead `m00317` 裁定以该验收观作为顶层 counterproof `verdict=PASS` 的来源。该澄清本身也限定：不认证云推理、跨物理机、D9–D12、A1、外审或发布授权。
- 驱动为纯 Node ESM + Python，本轮未新写 PowerShell 验收启动器。D1/D2 的 exec 载荷为冻结 r2 既有只读 `scripts/probe-caps.ps1`，由真实隔离 worker 执行；不是旧 AV 事件中的启动器。
- 环境为**同一物理机上的隔离多进程拓扑**：真实冻结 `tools/board_server.py`（SHA-256 `0d7fc33200f004891bf3b9adb5952eae1decc256499666faa5bfed5409dfa3cb`）加 3 个隔离 DeepSeek Harness 进程（角色 `host` 14301、`worker-1` 14311、`worker-3` 14313）；各实例来自冻结 r2 包、版本 `2.10.4`、解包 73 文件、与冻结树不匹配数 0。另有本机真实 Qwen2.5-0.5B-Instruct 服务（14321），非 mock。**不是跨物理机、<LEGACY_MAINT_HOST_A>、<LEGACY_MAINT_HOST_B>、真实用户 profile 或原 GUI/板服务验收。**
- `raw/logs/cleanup.json`（2,014 B，SHA-256 `83330016cfec8e0036cc4934bd182ac63b794f5561299a12e114e53a0850354c`）记录停止隔离进程 PID 52312、17040、42144、25976、11780，释放 14301/14311/14313/14321/18965；原 14200 PID 4356、8965 PID 34864 未动。本角色只读核对，未操作进程。

### 3.2 逐行矩阵（D1–D8）

| 行 | 隔离角色 / 模式 / 路由模型 | 原始终态与记录摘要 | 行判定 | 备注与限制 |
|---|---|---|---|---|
| D1 | host / exec / 无模型 | `done`；`worker:host`、`exit=0`、`dur=6504ms`；task `d1-2104-safe-host-exec-001`；raw reason `result-missing` | PASS | 冻结只读探针由真实隔离 host worker 执行并退出 0；既有探针不输出结构化 DSH result，故 raw reason 为 result-missing，tester 报告接受 done/exit=0。不是云、不是新写 PS 驱动。 |
| D2 | worker-1 / exec / 无模型 | `done`；`worker:worker-1`、`exit=0`、`dur=6409ms`；task `d2-2104-safe-worker1-exec-001`；raw reason `result-missing` | PASS | 同一冻结只读探针由真实隔离 worker-1 执行；同样有结果标记限制，不能写成探针返回结构化结论。 |
| D3 | worker-1 / agent / 请求模型空（auto） | `done`；`stage=agent`、`allow=any`、`preset=standard`、`budget=0/50`、`dur=1911ms`、`answer="D3-2104-AGENT-OK"`；`remote_id` 空 | PASS | 本机默认模型真实本地 Qwen 推理返回可核文本；不是云模型。 |
| D4 | worker-1 / agent / `local-transformers/Qwen2.5-0.5B-Instruct` | `done`；`allow=any`、`preset=standard`、`budget=1/50`、`dur=1335ms`、`answer="D4-2104-LOCAL-OK"`；`remote_id` 空 | PASS | 清单内本机自托管真实推理；`remote_id` 空，非远程云模型。 |
| D5 | worker-1 / agent / `deepseek-account/deepseek-flash` | `blocked`；`agent-provider-auth-required`；`budget=refunded:2/50`；note 要求登录 DeepSeek 且请求目的地允许账户认证；`remote_id` 空 | BLOCKED | 无云凭据、可操作 blocked（非静默 failed，预算已退）；契约验收 PASS，但云推理未执行，行判定保持 BLOCKED，不计云推理 PASS、不写云端 done。 |
| D6 | worker-3 / agent / `deepseek-official/deepseek-flash` | `blocked`；同一原因码；`budget=refunded:0/50`；note 明示无该路由 API key，并指导通过凭据服务配置或启动环境导出；`remote_id` 空 | BLOCKED | 无云凭据、可操作 blocked（非静默 failed）；契约验收 PASS，但云推理未执行，行判定保持 BLOCKED，不计云推理 PASS。worker-3 仅同机隔离进程，非第二物理机；未读取/填写真实凭据。 |
| D7 | worker-1 / agent / `local-transformers/ghost-model-2104` | `blocked`；预期模型拒绝原因码见原始记录与反证 JSON；`dur=186ms`；note 指模型不在在线清单并提示可用模型/检查配置；未执行推理 | PASS | 预期的 fail-closed 拒绝，契约验收 PASS；任务终态确实为 blocked，不是任务成功完成或真实推理。 |
| D8 | worker-1 / maint / 无模型，只读 `version` | `done`；`reason=collected`、`dur=279ms`；`verb=version ok=1 plugin=2.10.4 node=v24.22.3 win32/x64` | PASS | 仅验证真实派工只读版本返回 `plugin=2.10.4`；未验证 maint 写动作、升级写入、回滚或跨机升级。 |

> 计数口径：行判定 PASS 6 / BLOCKED 2；行 `contract_acceptance` 8/8 PASS。D7 为预期拒绝行 PASS；D5/D6 虽契约满足，但真实云推理未执行所以行判定 BLOCKED。**顶层 verdict=PASS 是契约验收可归档，不是 8/8 行 PASS、不是云推理通过。** 原始 D7 任务原因码字面值保存在 `counterproof/summary.json` 的 `raw_reason` 与原始文件，不在矩阵行内展开。

逐行原始证据（各文件 SHA-256 见 `scope/evidence-manifest.json`）：

| 行 | `raw/Dx/summary.json` SHA-256 | 原始证据（相对 `<PHASE_B_EVIDENCE>/real-acceptance-v2/`） |
|---|---|---|
| D1 | `0c5b9b59b6285e0c86926ed4de9a1673b4feb81e3b956c67eae229a7b08f315b` | `raw/D1/summary.json`、`final-task.json`、`events.json` |
| D2 | `71eed8288814434c9ac284f1171ecb70467e7edb36586ee1f0308bace75a9ddd` | `raw/D2/summary.json`、`final-task.json`、`events.json` |
| D3 | `5171ec60b717aad844cdf02992a627144710e7ddf2422719e1533f306ea2f365` | `raw/D3/summary.json`、`final-task.json`、`events.json` |
| D4 | `fdbc420cda4da3e597222542c07604b09d1824bc8bec5cb4c5804de59958b64c` | `raw/D4/summary.json`、`final-task.json`、`events.json` |
| D5 | `9f215f23f208649a2f6134530953db78243546619e8f2a8288733d24548f0b4f` | `raw/D5/summary.json`、`final-task.json`、`events.json` |
| D6 | `f99a8aec6855e37776617dfafba004cd71b316a4f437f3b0efa04aafb8b9f443` | `raw/D6/summary.json`、`final-task.json`、`events.json` |
| D7 | `727b2acde337a979fdd94acd1a4165d191b39f7cde29d1c3413d24490f1a2744` | `raw/D7/summary.json`、`final-task.json`、`events.json` |
| D8 | `3cfd2d8b2aec047b291b5ac1682783cbbf7473bdef0fdc49d53c8f55a57de7e7` | `raw/D8/summary.json`、`final-task.json`、`events.json` |

### 3.3 未运行扩展项

D9、D10、D11、D12（Issue #10 故障/恢复/升级回滚真机演练）与 A1（真实 App 联调）均为 `NOT_RUN`。原因：本轮优先完成 D1–D8 与隔离清理，演练未在该 harness 执行；验收根无真实 App 联调目录。阶段 A 单测、`dispatch-recovery-smoke`、渲染、smoke 均不替代；D8 仅只读 maint version，不能替代 maint 写动词或回滚。`counterproof/paths.json` 中额外项为 `UNEXECUTED`/`NOT_RUN`，不加入 strict 的 D1–D8 新鲜度分母。

## 4. 阶段 A 测试与冻结基线门禁

### 4.1 阶段 A 独立 tester 已备证据

对象为 `eb4e77f…`。报告 `<PHASE_A_EVIDENCE>/tester/testfix-verify-report.md`（18,231 B，SHA-256 `525416d10b09a154b43f9a3a8d3d25abc45dec00988ce1c5f2af241098a82109`）及 `testfix-verify/` 原始日志核对：

- 默认 `npm test` 两次各 1088 tests / 1085 pass / 0 fail / **3 skipped**；2 条 heavy 默认跳过、1 条符号链接权限限制，跳过未验证不计 PASS。
- 定向端口套件 3 次各 26/26 pass；定向 safe-port 3/3；旧 helper + 新断言红色探针 1 pass/2 fail（预期红，不计通过）。
- 定向 heavy `exec-runner` 38/38 pass；**仅定向文件，heavy 整链仍 INCOMPLETE。**
- 自动 `smoke` 16/16；`pack-check` exit 0，73 文件 / 1,573,145 B（unpacked 3,019,178 B），声明规则下解包文本 0 命中；独立重打包 tgz 与冻结包同 SHA-256。0 命中仅限该解包文本和规则范围，不是 git 历史/忽略文件/全仓零敏感形态。
- 阶段 A 静态检查含 identifiers 1003 tracked/28 规则/0 命中、check-text 487 WARN、deploy 15 WARN、client-render-smoke 114/114 等，详见 `coverage/README.md`。
- `<PHASE_A_EVIDENCE>/cleanup-reviewer-testfix.md`（21,204 B）是阶段 A r2 测试修复只读复核，不是安全审查；r1 `ba559fc…` 的 `frozen-candidate-report.md` 是历史阻断报告，不与 r2 结果混用。
- CI 仅引用冻结交接既有记录：GitHub Actions run `51097548576`、success、`headSha=eb4e77f…`；本角色未重新查询 GitHub。CI success 不代表最终 docs HEAD 整链、D 行或人工验收。

### 4.2 冻结候选基线 `eb4e77f` 的命令（不是最终 docs HEAD）

证据 `<PHASE_B_EVIDENCE>/gates-baseline/`：

| 命令 | 实际结果 | 关键输出 / 证据 |
|---|---|---|
| `npm run gate` | **exit 1** | identifiers 当前 tracked 1003 文本/28 规则 0 命中；check-text PASS 带 **487 WARN**；plugcheck PASS 同时有旧 ignored `install-manifest.json` 安装完整性告警（其大小/哈希与当前 `lib/index.js`、`lib/client.js` 不符），不是已证明本版源码无误，不得隐去；client-render-smoke 114/114；deploy `PASSED — share: PASS` 带 **15 条旧分发脚本 WARN**；最终 strict FAIL（缺汇总与反证）。整链未到后续全量单测/pack-check。`gate-raw.log` 43,665 B / `ea2ead2d10198dfe2e2750ee967fdd4b8a8bf8812eaa0221e8137b0673bf6e55`。 |
| `npm run prepublishOnly` | **exit 1** | identifiers、check-text（487 WARN）后同样在 strict 因缺两文件失败，没有整链通过证据。`prepublishOnly-raw.log` 25,676 B / `2277b224a74ba8436dff2e280b768e2383a27012cd8e683829e93f114caede34`。 |
| `npm run verify:public`（无参） | **exit 1** | `invalid-args` 缺 `--version`，仅证用法失败。`verify-public-raw.log` 162 B / `d769146cdab76c8f12097cd43c71546b9f9e0ea81b1e1559ac3021d2c9f19303`。 |
| `npm run verify:public -- --version 2.10.4` | **exit 1** | `SUMMARY FAIL version=2.10.4 (0/3 passed)`：github `github-tag-mismatch`（remoteTag missing）；npm `npm-latest-mismatch`（latest=2.10.2）；market `network-error`：响应体 `16,793,600 > 16,777,216 bytes`，在读目录时 fail-closed，未到条目/版本比较。`verify-public-with-version-raw.log` 503 B / `bf49eaf55357557745122a76777f0938b7cda6d770dd3ddd25894f6c84f54154`。 |

基线元数据 `run-meta.json` 4,578 B / `fd60e73136315fc307cbd8df768e92098339cce2cdcd4f9a604711db4064dac4`；起止状态日志记录 HEAD/分支稳定。报告记录 ignored 运行日志在检查期写入，不属源码提交。完整命令与限制见 `commands/commands.json`、`coverage/README.md`。归档组装者未重跑这些套件；最终 docs HEAD 的完整 gate/prepublishOnly/verify:public 由 Lead 另派 tester。

## 5. 人工验收：限定签收，不是全量 PASS

来源 `<PHASE_B_EVIDENCE>/step4/user-manual-signoff-20261224.md`：14,154 B / 92 行，SHA-256 `c577772e7e8d08f26a232b2ef7454c307676353aca5766b37532c4d60e807b79`；外置 TODO-2104-07 登记 12,587 B / 82 行，SHA-256 `b7ce32d638ece2df09870569e73e670605210d95cec40ca16305bddfd90b94e9`。

- 用户 `m00323` 实测“版本徽标无正常反馈 其余正常”；`m00351` 选方案 A，徽标项静默视为已知 P2 UX、外置 TODO-2104-07，本轮不改代码。`m00569` 明确其余 7 项签收通过、徽标点击反馈延到下个维护版本，范围仅精简 8 项。
- 因而只写：**精简 8 项中其余 7 项获用户签收；版本徽标点击反馈子项不作 PASS、延后维护版本。** 不是 8 项各自独立完整技术 PASS，不是 61 项全过或全部 UX/无障碍通过；口头反馈与截图是限定人工证据，不是本归档独立复测。
- 用户早先 `m00261` 批准以 8 项核心烟雾替代原 61 项；`manual-acceptance-checklist.md` 是参考且未全部执行，`step4/summary.md` 是早先准备状态，不作最终通过报告。
- 读屏 4 项、触控 2 项按 `m10906` **Deferred、未实测、不计 PASS**；视口×缩放仅抽检精简、未逐格覆盖，不计全面通过。
- 辅助材料见 manifest：四张截图（加载、主面板、暗/亮主题）及停止隔离日志 129 B / `ef2b9791542b185e14ae8189908e4aa7b25e032a56e559145313eed1a9473c02`，记录 `ISOLATED_STOPPED PID=31392 PORT=14224 EXIT=0` 与起止时间；后续 PID/端口核对为原操作记录。该停止针对早先人工验收隔离实例，不是本轮 D harness 进程。
- **签收不替代 D 矩阵、不构成 release-waiver、不授予发布权限，不静默继承。**

## 6. 保留的 WARN、SKIP、INCOMPLETE、DEFERRED 与外置 TODO

| 编号/类别 | 证据要点与限制 | 状态/处置 |
|---|---|---|
| TODO-2104-05 | `<PHASE_B_EVIDENCE>/step3/TODO-2104-05-followup-registration.md`，5,726 B，SHA-256 `9f4e4aa69833c6da622f5b855e5df9fe0d0c59a3b81cc73cb89b74756391c2a4`。阶段 A heavy 整链挂起 INCOMPLETE；归因中等置信度指向测试机计划任务服务/权限/策略与 `Get-ScheduledTaskInfo` 超时的环境交互，不是已证实整链根因。生产 doctor 调用有 timeout=1200ms，但缺进程树强杀兜底及历史孤儿进程隐忧。定向 exec-runner 38/38 不能替代 heavy 整链。 | **OPEN、后续高优、未修复**；不写成已修或已证明本次测试创建残留进程。 |
| TODO-2104-06 | `<PHASE_B_EVIDENCE>/TODO-2104-06-followup-registration.md`，5,528 B，SHA-256 `42d09c7a581ba2c77e15e5d9e5858b866ba450917fa92d4dc695d6d557164709`。`verify:public --version 2.10.4` 市场目录响应体 16,793,600 B 超硬编码 16,777,216 B 上限 16,384 B；写入保护 fail-closed，未进入目录版本判断，不能归为目录陈旧或条目缺失。 | **OPEN、后续维护、未修复**；不放宽门禁或隐藏限制。 |
| TODO-2104-07 | `<PHASE_B_EVIDENCE>/TODO-2104-07-followup-registration.md`。版本徽标点击只静默重取自检、无进度/成功反馈，既有测试为静态归因，非新抓包；不是死按钮或安全问题。 | **OPEN / P2 / UX / Track B，下个维护版本，未修复、不作 PASS**；需后续交互设计与真实浏览器/人工验收。 |
| 安全 F-01 | 独立内部审查新发现 P2，详见 `reports/security-review-deepseek-flash.md`。maint done outbox 在板未确认且 worker 重启后，因内存票据丢失得到 `403 maint-ticket-required` 并被当永久拒绝删 outbox；不阻断本版，建议后续维护 TODO 并补故障回归，不得明文持久化票据。 | **PASS_WITH_DEFERRED；新 P2 延后建议、未修复**；截至归档未收到 F-01 专属 TODO 编号/状态，不虚构编号；不等同于既有 TODO-2104-05/06/07 已闭环。 |
| WARN | check-text 487；deploy 15（日志实际含 `share: PASS`，仍有旧分发脚本 WARN）；plugcheck 旧 ignored install-manifest 1 条完整性告警。 | 原样保留、不汇总为全绿；实际日志优先于交接概括。 |
| SKIP / INCOMPLETE | 默认测试各 3 skip；heavy 整链 INCOMPLETE。 | 不计 PASS；定向 heavy 38/38 仅定向。 |
| Deferred | 读屏/触控、版本徽标 UX、安全 F-01 后续建议。 | 不计 PASS；显式披露、不继承为未来豁免。 |
| 基线门禁失败 | gate/prepublishOnly/verify:public 均 exit 1（冻结候选基线）；最终 docs HEAD 完整整链尚未由组装者运行。 | 保留真实失败/未跑边界；归档 strict 预检与提交后只读 strict 见外部日志，不等于整链或发布通过。 |

补充：阶段 B 早先真实验收尝试曾出现本地启动器被安全软件启发式删除、调用退出 1，未形成可用 D 矩阵；外部只读分析 `<PHASE_B_EVIDENCE>/av-false-positive-analysis.md`（60,855 B，哈希见 manifest）认为现有回环健康与录制证据强烈支持误分类，但厂商最终复核未取得、未访问隔离区，不宣称主机绝对安全或全仓零风险。该事件属于验收工具/环境限制，**未改生产代码、未改 AV、不作为 D 行证据**；后到的 `real-acceptance-v2` 使用纯 Node ESM/Python 驱动器与冻结既有探针取得上列真实结果。

## 7. 独立内部安全审查与外部 AI 外审状态

- **外部 AI 全量审计：未开展、无实际报告。** 本归档不提供外部审计模型 ID，不照搬旧版 `docs/audit-2.10.3` 或历史模型/结论/计数；旧版仅作格式参考。
- **独立内部安全审查已完成并归档。** 执行者 `sec-2104-final`；审计模型 ID **`deepseek-flash`**；DSH 本地冷启动独立子代理的只读内部安全审查，**不是 agy/外部 AI 外审**。原始外部报告 `<PHASE_B_EVIDENCE>/security-review/security-review-deepseek-flash.md` 36,071 B / SHA-256 `f4915f3c89720453e026e3b0fb0953d5ce63e8c204a6702e49e1075cba1400f9`；归档副本 `reports/security-review-deepseek-flash.md` 36987 B / SHA-256 `ea990a110b646b3731d327fe8f989c78a762960b932a92b879b97bede98cf3a9`。归档规范化仅将宿主绝对路径与旧机器代称替换为逻辑别名、统一 LF，并附加非正文归档说明（修订 2 增补旧机器代称脱敏；原始报告未改，归档副本哈希独立重算、不再与原始同哈希）；标题/正文模型 ID、裁决、发现与数字未改。报告时间 2026-12-24 21:58:54 +08，审查基线/候选 `eb4e77f…`。
- **安全裁决：`PASS_WITH_DEFERRED`，无新 P0/P1，新发现 P2 F-01，不阻断本版。** F-01：`lib/worker/worker.js` 将 maint 票据从持久化中剥离但仅留内存表，worker 重启后仍在 journal 的 done outbox 缺票，板 `maint-ticket-required` 403 被列为永久拒绝码，进而在 `journalRejectSafe`/`rejectOutbox` 路径删除 outbox，任务正常回传结果丢失并可能靠 orphan recovery 收尾；非权限绕过、非假成功、非凭据泄露，故 P2。建议不持久化明文票据，改用板签发且可恢复的一次性 completion capability（绑定 task/attempt/epoch/holder），至少改为隔离/告警/可操作 blocked/管理员恢复，并加崩溃窗口故障回归。报告称 maint 写动词未实测、前端 XSS 未穷尽、不是全仓零风险；这些限制原样保留。
- 报告同时列出的既有后续项仍为 TODO-2104-05（OPEN，高优，doctor 超时与进程树/孤儿风险）、TODO-2104-06（OPEN，市场响应上限）、TODO-2104-07（OPEN/P2 UX 徽标，不作 PASS）；已批准延期引用不是本版永久豁免，不静默继承。内部报告只读已完成，不能消除 D5/D6 云推理未执行、D9–D12/A1 未跑或用户发布授权缺失。
- **规范口径：** `check-release-audit.mjs --strict` 机械检查不要求外部 AI 报告；本归档按 Lead 裁定如实记录“无外部 AI 外审、实际独立内部安全审查”，不虚构外审模型 ID 或报告。该治理口径是否满足当版用户签收由 Lead/用户决定；本归档不自行宣告外部审计完成或可发布。

## 8. 归档文件与复现边界

| 文件（相对本归档） | 用途 |
|---|---|
| `summary.md` | 本汇总：身份、契约验收口径、D 矩阵、基线/阶段 A、人工限定签收、保留项、内部安全审查与限制。 |
| `counterproof/summary.json` | 机读反证：顶层契约验收 `PASS`、原 `fresh-evidence` 保守 `BLOCKED` 保留、fresh 8/carried 0、行 PASS6/BLOCKED2、云推理未执行、非发布授权、内部安全裁决与归档哈希。 |
| `counterproof/paths.json` | CP-D1..D8 与扩展 CP-D9..D12/A1；`EXECUTED` 仅表示有真实记录，`outcome` 独立保留 PASS/BLOCKED/NOT_RUN，并记 `contract_acceptance`。 |
| `scope/candidate-identity.json` | 候选基线、分支、clean、package.json / lib solo-board / tgz 指纹。 |
| `scope/evidence-manifest.json` | 原始外部证据、归档副本的逻辑别名、字节数与 SHA-256。 |
| `commands/commands.json` | 冻结基线的真实 exit code、WARN/失败边界和归档 strict 预检；不预写未运行的最终整链。 |
| `coverage/README.md` | 阶段 A 覆盖计数、D 真实执行/未覆盖范围、人工/无障碍/安全治理边界。 |
| `reports/acceptance-clarification.md` | 原始 tester 契约验收澄清原文（同字节/哈希），顶层 verdict 的依据。 |
| `reports/security-review-deepseek-flash.md` | 独立内部安全审查归档副本（模型 ID `deepseek-flash`，`PASS_WITH_DEFERRED`、F-01 P2）；仅路径/旧机器代称别名化与 LF 规范化（修订 2）。 |

本归档是证据汇总与边界登记，不是重新执行的全量源码审计，不含新 V8 coverage；统计来自真实报告/原始日志，未把旧版 audit 当本版证据。零代码/零包指纹变化与提交后核对由外部 `final-commit-receipt.md` 记录。提交不授予发布授权，不执行任何 push/tag/publish。
