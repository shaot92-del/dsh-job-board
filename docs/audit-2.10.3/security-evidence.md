# Security Evidence — v2.10.3（候选 a4691a3）

> 本文件为代码候选 `a4691a3`（`a4691a366635985de654af8f73aea26e70d06c50`）与 TASK-39 记录的 CI 验证 docs head `5601094`（`5601094141fd39e8d29f0ba89236fa7581134aba`）、最终独立内审审计 head `e42dac9`（`e42dac9dd2a8933ca7c30b1a94306a0955715f02`）及 TASK-40 INT2-01 docs-only 纠正的安全/反证证据索引与历史证据边界说明。仅记录已真实产出、可核验的报告与哈希；未实跑、未获授权或未闭环事项明确标注，不写成 PASS。最终独立冷启动内审 internal-auditor-final2 在 e42dac9 的裁决为 **NO_GO**（首要阻断 F-02 P1 OPEN_REGRESSED；INT-01 P2 UNVERIFIED；INT2-01 P2 由 TASK-40 仅作文档分类纠正；release_irreversible_ops PENDING），不构成发布授权。逻辑别名：`<WORKTREE>` 为隔离最终工作树，`<RELEASE_EVIDENCE>` 为外部证据根，`<SHARE_ROOT>` 为 staging 共享盘根。

## 1. 当前候选（a4691a3）增量安全复核 R9 — PASS（增量，不等于整版终审）
- 报告：`<RELEASE_EVIDENCE>/integration/security-final/final-security-report-r9-a4691a3.md`，15,956 B，SHA-256 `62eea57b85f0f22a7209dfae62a79d496cebb987e7f616327f2dadc23ff30173`。
- 结论：对 `a4691a3`（含 CI 跨平台修复 cherry-pick 59aff9f 等相对父候选的增量）独立增量复核 **PASS**，P0=P1=P2=P3=0，无新增阻断安全发现。该结论只覆盖其声明的增量范围，不冒充对整仓/整版的终审，也不消除既有的历史延期项。
- 报告与最终内审历史输入见 signoffs.json 的 refs 与 later evidence manifest；R9 原报告未复制进仓库。

## 2. 当前候选（a4691a3）独立功能复跑 tester TASK-36
- 报告：`<RELEASE_EVIDENCE>/tester/task-36-a4691a3/验收报告-task36-a4691a3.md`，10,102 B，SHA-256 `014af3fbb0e088e65383d729635a563b64f8b9c6dee1b223f3ce5f3f6aa934d5`。
- 结果：`npm run prepublishOnly` 在该次环境**仅最后一步 `--require-share` exit 1**（未设 `DSH_SHARE_DIR`），其前 gate 链全部真实通过：identifiers 986/0/28 规则、maintenance 10/10、client-render 114/114、`npm test` **1024 tests / 1021 pass / 0 fail / 3 skip**、pack-check 70 文件 / 1,525,680 B、audit strict 结构 PASS；独立 smoke 15/15（另 1 legacy skip）。报告未把失败的最后一步记为 PASS。
- 本轮 release-rebuild 在配置真实 `DSH_SHARE_DIR` 后重跑完整 `npm run prepublishOnly` 的结果：**npm run prepublishOnly 真实 exit 0，耗时 188.975 s；完整链 Check Identifiers 986 tracked files/0 hits/28 rules、check-text PASSED（488 legacy warnings）、check-release-audit --strict PASS、gate（plugcheck tools=18/routes=38、maintenance 10/10、client-render 114/114、npm test 1024/1021/0/3、pack-check 70 文件 1,525,680 B）、check-deploy --require-share share PASS、smoke-all 15/15 PASS（另 1 legacy SKIP）、最终 pack-check PASS。WARN 为非阻断但如实登记，SKIP 不计 PASS。**；详见 `<RELEASE_EVIDENCE>/integration/release-manager-final/final-a4691a3/gate-results.json` 与 logs。若该链出现任何 SKIP/WARN/INCOMPLETE，均按实证记录，不并入 PASS。

## 2A. 真实远端 GitHub Actions CI 绿灯（TASK-39 新证据，F-05 闭环依据）
- 运行：**run 50592551848（attempt 1，workflow_dispatch，workflow plugcheck）在 head 5601094（5601094141fd39e8d29f0ba89236fa7581134aba，即代码候选 a4691a3 之上的 docs-only 提交）结论 success；两个 job 全部 success：self-check (windows-latest) id 156109452455 173s、self-check (ubuntu-latest) id 156109452674 110s；每个 job 36/36 steps success、无 failed/skipped step；URL https://github.com/shaot92-del/dsh-job-board/actions/runs/50592551848**。
- 元数据与日志归档：`<RELEASE_EVIDENCE>/integration/release-manager-final/final-a4691a3/ci-run-50592551848-20261220/run-50592551848-summary.json`（16,768 B，SHA-256 `07828964312d05b3917dff52c3899605eaf6f2952584aed552b77b4da766b323`）与 `ci-run-50592551848-20261220/run-50592551848-full.log`（1,716,211 B，SHA-256 `284182bb321322ba75606aa6f76e5c7a5592aa518c1ec187bfe0b84effffc6ba`；hosted runner 家目录路径以 `<RUNNER_HOME>` 脱敏，消息/计数/退出码不变）。
- 两 job 全步骤结果：windows-latest id `156109452455`（173s，started 2026-12-20T06:42:46Z → completed 2026-12-20T06:45:39Z）、ubuntu-latest id `156109452674`（110s，2026-12-20T06:42:52Z → 2026-12-20T06:44:42Z）；均 36 steps / 36 success / 0 failed / 0 skipped step，`Require internal identifiers secret` step 在两 OS 均 success。
- 核心断言（两 OS 均通过）：check-identifiers tracked text files **986 / hits 0 / 28 rules**；check-text **PASSED，488 warnings**（非阻断、如实登记）；maintenance **10/10**；client-render **114/114**；pack-check **70 files / 1,525,680 B / unpacked 2,868,326 B / 0 hits**。
- `npm test`：windows-latest **1024 tests / 1018 pass / 0 fail / 6 skipped**（skipped：2 条 OPT_IN_HEAVY `382`,`399` + 4 条需真实 cordis/dsh scope 的 T1–T4 `433`–`436`）；ubuntu-latest **1024 tests / 967 pass / 0 fail / 57 skipped**（Windows/PowerShell 专用或环境门控）。**skip 均未计 PASS**；明细见 summary.json `assertions.unit_tests.*.skipped_tests`。
- 代表性强覆盖：回归测试 `pickLatestTarball：拒绝符号链接，且错误不回显绝对路径` 在 Windows 与 Ubuntu job 均 `ok 420` passed，由 CI 双平台真实覆盖符号链接拒绝分支（本机 unit SKIP-03 仍保留为 SKIP，不追溯转 PASS）。
- 未计入 PASS 的跳过项：CI 步骤 `check-deploy-defaults` 因 runner 无共享盘、设 `DSH_ALLOW_SHARE_SKIP=1`，日志明确 `share: SKIPPED` / `INCOMPLETE`，仅作披露（共享盘 PASS 以本机真实 `DSH_SHARE_DIR` 的 `--require-share` exit 0 单独留证）；`exec-heavy-smoke` 仅 Windows 2/2 pass、Ubuntu skipped=2（Windows PowerShell 专用）；acceptance `acc-04` 两 OS 因无测试视频/ffmpeg skipped，不计 ffprobe 覆盖。CI 其余步骤无 SKIP/WARN 被计为测试 PASS（仅平台 Node.js 20 deprecation 注释 warning，不属测试断言）。
- 绑定说明：CI 运行于 head `5601094141fd39e8d29f0ba89236fa7581134aba`，它是代码候选 `a4691a3` 之上的 docs-only commit（`git diff a4691a3..5601094` 仅 `docs/audit-2.10.3/**`），未改代码/依赖/CI workflow/package 元数据，包哈希不变（70 文件 / 1,525,680 B / SHA-256 `9B789758DB385AAA3968B8CF24FC54443D5078A62EA43F72C31B972B4B4B5A61`）。F-05 由此真实 CI 绿灯闭环为 **CLOSED_VERIFIED**；历史独立只读内审 final b12400b 的 BLOCKED 裁决原样保留，不改写历史裁决；新证据已由最终独立冷启动内审 **internal-auditor-final2** 在 e42dac9 上复核：F-05 保持 **CLOSED_VERIFIED**，但整版裁决 **NO_GO**（首要阻断 F-02 P1 OPEN_REGRESSED，另 INT-01 UNVERIFIED、INT2-01 已由 TASK-40 文档纠正；见 §6）。

## 3. D1–D8 隔离实验室证据（当前候选重建，freshly executed）
- 矩阵目录：`<RELEASE_EVIDENCE>/integration/final-d-matrix-a4691a3/`（`d-matrix.json`、`report.md`、`environment.json`、`hygiene-scan.json`、`raw/`、`logs/`）。
- 候选包（从 a4691a3 重建）：70 文件 / 1,525,680 B，SHA-256 `9B789758DB385AAA3968B8CF24FC54443D5078A62EA43F72C31B972B4B4B5A61`（与共享盘 staging tgz 一致）；三台隔离节点由同一解包树部署，运行插件版本 2.10.3。
- 矩阵总体：**PASS — 8/8**（PASS 8 / FAIL 0 / BLOCKED 0），生成时间 2026-12-20T14:23:15.217+08:00；每行均带可复现探针与断言。覆盖对象是隔离实验室三节点（host / worker-1 / worker-3）+ 本机回环本地推理（加载真实本地小模型权重），**不是**真实生产主机、真实云账号或云端推理。
- 逐项：
  - D1 PASS：host exec 真实执行 exit 0（865 ms）；D2 PASS：worker-1 exec 真实执行 exit 0（675 ms）。
  - D3 PASS：worker-1 agent 默认/auto 模型经本地回环推理完成，真实回答含预期标记（2314 ms）；D4 PASS：显式选择已列本地模型完成，真实回答含预期标记（1506 ms）。二者为本地权重推理，不代表云端模型或真实 API 额度成功。
  - D5 PASS（受控阻断行为符合预期）：worker-1 cloud 任务结束为 blocked / reason=agent-provider-auth-required，预算 refunded:2/20、净扣 0（467 ms）；**不表示云推理成功**。
  - D6 PASS（受控阻断行为符合预期）：worker-3 cloud 任务 blocked / agent-provider-auth-required，refunded:0/20、净扣 0（467 ms）；**不表示云推理成功**。
  - D7 PASS（受控拒绝行为符合预期）：不存在/未配置的模型被拒 blocked / agent-model-unknown（261 ms）。
  - D8 PASS：维护通道只读 `version` 成功，worker-1 上报 plugin=2.10.3 且实例 pid 对应当前隔离进程（466 ms）。
- 与旧候选边界：旧 docs 曾绑定此前旧候选的旧包/旧矩阵；本次均已重绑到 a4691a3 的全新实跑矩阵（freshly_executed=8, carried_over=0, waivers=[]）。（历史旧候选标识与旧包哈希不再作为当前绑定出现。）

## 4. 历史安全与卫生证据（保留作历史事实，不冒充当前候选全量重跑）
- F-02 历史材料卫生整改 r3（**仅历史记录，已被最终内审 final2 推翻为当前不成立**）：报告 `hygiene-remediation-r3/report.md` 29,116 B SHA-256 `F5985BB6…84E1`；`scan-final.json` 4,146 B `E172FE7A…1784`；`SHA256SUMS` 430 B `6F533266…6CA9`。独立卫生复核 r1 的 PASS_WITH_DEFERRED（P2-1 已由重签关闭、P3-1 为观察项）仅描述当时材料状态。最终内审 final2 在 2026-12-20T07:07:27Z 用同一 37 规则扫描器对当前全证据根 fresh 复扫：**1,445 文件 / 1,410 文本 / 22,721,878 B / 424 命中 / 15 文件**（67 命中/5 文件为 r3 后新生成物的真实路径形态，357/10 为合成夹具/临时 runner 路径；credential_hits=0、无故意造假证据），判 **F-02 OPEN_REGRESSED（P1）**，r3 零命中与“F-02 已闭环”口径不能用于当前状态；清理由 release-hygiene 进行中、无 waiver 可接受。
- R7/R8 历史安全增量观察项：DEF-01（F-06）、DEF-02（F-07）、DEF-03（F-08），均经用户 2026-12-20 最终书面决定延期至 2.10.4（approval_ref `USER-DEFER-2.10.3-FINAL-20261220`），不宣称已修、不豁免 P0/P1/P2。
- 独立只读内审 final（历史输入，audited_head b12400b，早于当前候选 a4691a3）：原裁决 BLOCKED、候选代码 P0/P1=0、F-05 远端 CI secret 未配置环境阻断 OPEN_UNVERIFIED；该历史报告原样保留不改，不因当前增量复核 PASS 或后续新证据而改写历史。当前候选 a4691a3 的增量 R9 PASS 与 tester TASK-36 记录见上，不替代整版独立终审。最终独立冷启动内审 internal-auditor-final2 在 e42dac9 上的新裁决 NO_GO 与 F-02/INT2-01 见 §6。

## 5. 当前状态、仍延期或待复核、不得写成 PASS 的事项
- **F-05（P1）— CLOSED_VERIFIED（真实 CI 绿灯闭环，TASK-39）**：旧失败 run 50576896375 attempt 2（head ef7fbc5，`DSH_INTERNAL_IDENTIFIERS` secret 未配置）仅作历史事实保留；TASK-39 新真实 run **50592551848** attempt 1 在 head **5601094**（docs-only over a4691a3）两 OS jobs 全绿、每个 36/36 steps success，详见 §2A 与外部归档 `ci-run-50592551848-20261220/run-50592551848-summary.json` / `ci-run-50592551848-20261220/run-50592551848-full.log`。无 failed step；skip/warning 项未计 PASS 并逐项披露。CI 内的 check-deploy-defaults share 步骤为 SKIPPED/INCOMPLETE，**不**代替本机真实共享盘 `--require-share` 证据。
- **独立内审 final（b12400b）历史 BLOCKED**：保留原报告与裁决不改写；当前候选有 R9 增量 PASS（仅增量）、TASK-36 复跑、TASK-38 prepublishOnly 完整 exit 0 与 TASK-39 真实 CI 双 OS 绿灯（head 5601094）。这些新证据已由新的独立冷启动内审 **internal-auditor-final2** 在 e42dac9 复核，结论 **NO_GO**（见 §6），不由归档角色自判通过；`release_irreversible_ops` 仍 PENDING。
- **F-02（P1）— OPEN_REGRESSED（不延期、不豁、当前首要阻断）**：最终内审 final2 的 fresh 全证据根 37 规则复扫暴露 r3 之后新增真实路径字面量/脱敏脚本替换表等卫生回归（424 命中/15 文件，67/5 真实路径形态；credential_hits=0、无故意造假证据）。清理由 release-hygiene 进行中，无 waiver 可接受，不因 `historical_credential_handling` 历史有限 SIGNED 或任何风险延期而解锁；本文件不改证据根、不宣称当前零敏感。
- **延期项**：F-06/F-07/F-08、INT-01（P2，完整读屏/触控/多视口独立人工验收缺口，UNVERIFIED）、INT-02（P3，已被重开的 F-02 取代的历史观察）、INT-03（P3，AI 二手签收台账/绑定治理）、DEF-04（CI 预发布 tag 过滤留 2.10.4）均经 `USER-DEFER-2.10.3-FINAL-20261220` 批准延期至 2.10.4；风险不消失、不写已修、非 waiver。**INT2-01（P2，最终签收台账分类错误）**由 TASK-40 仅作确定性文档纠正（gate_assertion_waiver 适用 SIGNED 仅延期接受且无 APPROVED waiver；real_gui_ux_a11y_acceptance PENDING；用户 refs 保留；不改内审原报告），见 §6。
- **HYG-01（P2 工具/门禁债，2.10.4 维护台账追加；非 v2.10.3 阻断项、v2.10.3 不施工）**：用户 2026-12-20 15:21 +08:00 书面要求（approval_ref `USER-2.10.4-HYGIENE-20261220`）把 `v2.10.4 统一卫生门禁 check-hygiene.mjs + fix-hygiene.mjs` 记入 `signoffs.json` `deferred_items`，owner `coder + tester`、target `2.10.4`、expiry `2.10.4 review`、status `DEFERRED_APPROVED`；四硬约束：①动态内存替换表（运行时 `os.homedir`/`userInfo`/`hostname`/`cwd`/`DSH_SHARE_DIR`/ignored 规则文件生成，源码/配置/dry-run/报告/日志只输出占位符名、规则 ID、脱敏指纹，不落真实原值）；②共享 `sanitizeOutput()` 源头写盘前脱敏（日志采集器/测试证据/报告生成器接入），`fix-hygiene --dry-run/--apply` 仅兜底清洗历史证据与报告目录，白名单严禁触碰 `lib/`、`scripts/`、`test/`，apply 后自动重跑 `check-hygiene`；③`check-hygiene` 焊死归档最后一步：扫文件名/目录名+文本内容+解包 tarball，输出六要素，未解释命中非 0；临时脚本/备份/探针/中间物放 `_work` 或系统临时目录，禁止进证据归档根；作为 evidence-manifest/SHA256SUMS 生成脚本最后强制前置卡口，非 0 拒绝出 manifest；④合成夹具回归（盘符路径夹具、含用户名文件名、GitHub runner 路径稳定检出且不误伤占位符），行为级单测 required-cases 登记；regression_guard 含 prepublishOnly/证据根 fresh 扫描集成。仅登记为 2.10.4 维护需求，不表示已实现/已修复，不豁 P0/P1/P2，不改变 v2.10.3 的 F-02 P1 OPEN_REGRESSED 与先按当前 37 条规则清理闭环要求。
- **发布不可逆动作**：signoffs.json 中 `release_irreversible_ops` 保持 **PENDING / approval_ref=null**；TASK-39 归档未执行 push/tag/GitHub Release/npm publish/npm login/真实 profile 修改/真实机器重启（分支 push 与 gh workflow run 由 Lead 按用户授权另行执行，CI 结果由本归档记录）；共享盘 staging 包与部署脚本镜像按 TASK-38 派工同步并留痕，不构成上述发布授权。
- **本机 3 条 unit skip**：见 skip-ledger.md/json；均不计 PASS，SKIP-03 本机为 COVERAGE_GAP/UNVERIFIED_ON_WINDOWS_ACCOUNT，但 TASK-39 CI 双 OS 回归测试已真实覆盖该符号链接拒绝分支（§2A），本机 skip 不追溯转为 PASS。CI 的 Windows 6 skip / Ubuntu 57 skip 单独披露，不计 PASS。

## 6. 最终独立冷启动内审 final2（audited_head e42dac9）与 TASK-40 签收分类纠正
- 来源（旁置只读原件，未复制入仓库、未改写）：`dsh-job-board-internal-audit-final2-20261220/report.md`，20,905 B，SHA-256 `7c7c88df8c15685f6f1ba46f46c622f3220aad30c5819b49ad9e37d9c05a2972`；`internal-audit-result.json`，51,822 B，SHA-256 `c4e9fa44cc5d2d298f24c0035578f7765e9a89a789ec1e7995ecd9ddab2b1fcd`；auditor_id `deepseek-flash / internal-auditor-final2 / fresh independent cold-start subagent`，checked_at `2026-12-20T15:13:00+08:00`，`candidate_commit=e42dac9dd2a8933ca7c30b1a94306a0955715f02`，`code_candidate_commit=a4691a366635985de654af8f73aea26e70d06c50`，`candidate_tree_clean=true`，`verdict=NO_GO`。
- 裁决依据（不代判、不改写）：未闭环 P1 **F-02 OPEN_REGRESSED**（证据根隐私/卫生回归及以过期 r3 零命中声称当前 F-02 已关闭；fresh 复扫 1,445 文件/424 命中/15 文件；67/5 真实路径形态与 357/10 合成夹具/临时 runner 路径；credential_hits=0、无故意造假证据）→ §4.1.1/§4.1.7 首要命中 NO_GO；此外硬门 4（真实 DSH GUI/读屏/触控及完整独立人工验收）UNVERIFIED（INT-01 P2 风险延期不豁免）、硬门 7 真机 D1–D8 仅隔离三节点/本机回环小模型实验不足以证明真实生产主机/云推理、`real_gui_ux_a11y_acceptance=PENDING`、`release_irreversible_ops=PENDING`。F-05 经 final2 复核保持 **CLOSED_VERIFIED**；历史 b12400b 的 BLOCKED 原样保留；历史 `historical_credential_handling` 的 SIGNED 仅有限历史范围，不构成当前零命中或 F-02 豁免；无任何 APPROVED waiver。
- **TASK-40 仅处理 INT2-01（P2）签收台账分类确定性纠正**（本轮只改 `docs/audit-2.10.3/**`，未改代码/测试/证据根/包/CI/外部 manifest，未 push/tag/publish，未代签、未新增用户同意）：

| 签收项 | 纠正后状态 | 依据/限定 |
|---|---|---|
| historical_credential_handling | SIGNED（有限历史范围） | 保留原用户 refs/签署时间；仅历史有限陈述，不表示当前证据根零命中、不豁 F-02 P1 |
| behavior_compat_changes | SIGNED | 用户书面签收保留（含 CC 历史批准 refs） |
| deferred_risk_and_release_claims | SIGNED | 风险接受/披露口径；不豁 P0/P1/P2，新 F-02 P1/INT-01 UNVERIFIED 不在既有接受范围 |
| architecture_debt_timeline | SIGNED | 架构文档/债务时间线保留 |
| real_machine_d_evidence_acceptance | SIGNED | 仅接受隔离实验室 D 矩阵边界披露，不等同真实生产主机/云推理证据 |
| gate_assertion_waiver | **SIGNED（适用签收；仅延期接受）** | 原 NOT_APPLICABLE 错误；依据 `USER-DEFER-2.10.3-FINAL-20261220` + prior `USER-DEFER-2.10.3-P3-20261220` 仅登记 DEF-01..07 延期至 2.10.4；`waiver_allowed_this_release=false`、`waivers=[]`、无 APPROVED waiver、不豁 P0/P1/P2、FAIL 不转 PASS |
| real_gui_ux_a11y_acceptance | **PENDING**（approval_ref=null、signed_at=null） | 原 SIGNED 超出证据；保留 USER-GUI-2.10.3-20261220 有限走查与用户风险接受/延期记录引用，缺独立 UI/产品验收人身份/角色/日期/方法/缺陷/截图或遥测/完整读屏/触控/多视口证据，不称完整验收 SIGNED；INT-01 风险延期至 2.10.4 |
| release_irreversible_ops | **PENDING**（approval_ref=null） | 未授权发布；TASK-40 未执行任何不可逆发布动作；待证据闭环后由用户单独放行 |

- 同口径已同步：`signoffs.json`（含 approval_register AR-20261220-05、final2_internal_audit_input、findings_status F-02=OPEN_REGRESSED）、`summary.md`、`counterproof/summary.json`、`skip-ledger.md/json`（gate_assertion_waiver 分类纠正并重算两文件 SHA-256）。历史审计报告、旧候选记录与外部 manifest 均未改写；外部 manifest 仍绑定 e42dac9，本 TASK-40 docs-only commit 的哈希待 Lead 后续安排重绑。
