# Security Evidence — v2.10.3（候选 a4691a3）

> 本文件为代码候选 `a4691a3`（`a4691a366635985de654af8f73aea26e70d06c50`）与最终 CI 验证 docs head `5601094`（`5601094141fd39e8d29f0ba89236fa7581134aba`）的安全/反证证据索引与历史证据边界说明。仅记录已真实产出、可核验的报告与哈希；未实跑、未获授权或待新冷启动内审复核的事项明确标注，不写成 PASS。逻辑别名：`<WORKTREE>` 为隔离最终工作树，`<RELEASE_EVIDENCE>` 为外部证据根，`<SHARE_ROOT>` 为 staging 共享盘根。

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
- 绑定说明：CI 运行于 head `5601094141fd39e8d29f0ba89236fa7581134aba`，它是代码候选 `a4691a3` 之上的 docs-only commit（`git diff a4691a3..5601094` 仅 `docs/audit-2.10.3/**`），未改代码/依赖/CI workflow/package 元数据，包哈希不变（70 文件 / 1,525,680 B / SHA-256 `9B789758DB385AAA3968B8CF24FC54443D5078A62EA43F72C31B972B4B4B5A61`）。F-05 由此真实 CI 绿灯闭环为 **CLOSED_VERIFIED**；历史独立只读内审 final b12400b 的 BLOCKED 裁决原样保留，本轮新证据待**新的冷启动内审**独立复核，不改写历史裁决。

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
- F-02 历史材料卫生整改 r3（历史候选当时产物，本次未重做旧材料清理，只作历史引用）：报告 `hygiene-remediation-r3/report.md` 29,116 B SHA-256 `F5985BB6…84E1`；`scan-final.json` 4,146 B `E172FE7A…1784`；`SHA256SUMS` 430 B `6F533266…6CA9`。独立卫生复核 r1 结论 PASS_WITH_DEFERRED：P2-1 已由重签关闭，P3-1 为观察项，已归入用户批准延期台账（DEF-06/INT-02 相关口径以 signoffs.json 为准）。
- R7/R8 历史安全增量观察项：DEF-01（F-06）、DEF-02（F-07）、DEF-03（F-08），均经用户 2026-12-20 最终书面决定延期至 2.10.4（approval_ref `USER-DEFER-2.10.3-FINAL-20261220`），不宣称已修、不豁免 P0/P1/P2。
- 独立只读内审 final（历史输入，audited_head b12400b，早于当前候选 a4691a3）：原裁决 BLOCKED、候选代码 P0/P1=0、F-05 远端 CI secret 未配置环境阻断 OPEN_UNVERIFIED；该历史报告原样保留不改，不因当前增量复核 PASS 而改写历史。当前候选 a4691a3 的增量 R9 PASS 与 tester TASK-36 记录见上，不替代整版独立终审。

## 5. 当前状态、仍延期或待复核、不得写成 PASS 的事项
- **F-05（P1）— CLOSED_VERIFIED（真实 CI 绿灯闭环，TASK-39）**：旧失败 run 50576896375 attempt 2（head ef7fbc5，`DSH_INTERNAL_IDENTIFIERS` secret 未配置）仅作历史事实保留；TASK-39 新真实 run **50592551848** attempt 1 在 head **5601094**（docs-only over a4691a3）两 OS jobs 全绿、每个 36/36 steps success，详见 §2A 与外部归档 `ci-run-50592551848-20261220/run-50592551848-summary.json` / `ci-run-50592551848-20261220/run-50592551848-full.log`。无 failed step；skip/warning 项未计 PASS 并逐项披露。CI 内的 check-deploy-defaults share 步骤为 SKIPPED/INCOMPLETE，**不**代替本机真实共享盘 `--require-share` 证据。
- **独立内审 final（b12400b）历史 BLOCKED**：保留原报告与裁决不改写；当前候选有 R9 增量 PASS（仅增量）、TASK-36 复跑、TASK-38 prepublishOnly 完整 exit 0 与 TASK-39 真实 CI 双 OS 绿灯（head 5601094）。这些新证据尚待**新冷启动内审**独立复核（不可由归档角色自判通过），且不等同用户发布授权；`release_irreversible_ops` 仍 PENDING。
- **延期项**：F-06/F-07/F-08、INT-01（P2，完整读屏/触控无障碍人工验收缺口）、INT-02（P3，证据根 37 规则形态假阳性 5 条）、INT-03（P3，AI 二手签收台账/绑定治理）、DEF-04（CI 预发布 tag 过滤留 2.10.4）均经 `USER-DEFER-2.10.3-FINAL-20261220` 批准延期至 2.10.4；风险不消失、不写已修、非 waiver。
- **发布不可逆动作**：signoffs.json 中 `release_irreversible_ops` 保持 **PENDING / approval_ref=null**；TASK-39 归档未执行 push/tag/GitHub Release/npm publish/npm login/真实 profile 修改/真实机器重启（分支 push 与 gh workflow run 由 Lead 按用户授权另行执行，CI 结果由本归档记录）；共享盘 staging 包与部署脚本镜像按 TASK-38 派工同步并留痕，不构成上述发布授权。
- **本机 3 条 unit skip**：见 skip-ledger.md/json；均不计 PASS，SKIP-03 本机为 COVERAGE_GAP/UNVERIFIED_ON_WINDOWS_ACCOUNT，但 TASK-39 CI 双 OS 回归测试已真实覆盖该符号链接拒绝分支（§2A），本机 skip 不追溯转为 PASS。CI 的 Windows 6 skip / Ubuntu 57 skip 单独披露，不计 PASS。
