# v2.10.3 发布证据归档总结（候选 a4691a3）

> 归档角色：release-rebuild（续作 TASK-38；原 release-manager 在该任务起始因上游 HTTP 429 失败，未改任何文件）。本文件只记录当前候选 a4691a3 可核验的事实与明确边界；所有路径为逻辑别名：`<WORKTREE>` 隔离最终工作树、`<RELEASE_EVIDENCE>` 外部证据根、`<SHARE_ROOT>` staging 共享盘根。未扫描/未授权/未执行项按其真实状态披露，不写成 PASS。

## 1. 候选与提交链
- 版本：**2.10.3**；分支 `release/v2.10.3-consolidated`。
- 代码候选 / 归档父提交：**`a4691a366635985de654af8f73aea26e70d06c50`**（short `a4691a3`）；parent `074ff9aefc94f6be3c8717f4c6921457654ef7c7`。
- 候选包含：v2.10.1 基线 `7ffb147e` 之上的 v2.10.3 全部整改、docs-only 归档 commit（6780177 / 074ff9a）与 CI 跨平台修复 cherry-pick `59aff9f` -> `a4691a3`（6 文件 +87/-30，未改文档声明）；docs-only 归档 commit 仅改 `docs/audit-2.10.3/**`，其父提交为 a4691a3，实际归档 HEAD 与文件清单哈希见外部 evidence manifest。
- 范围：`git diff v2.10.1..a4691a3` 共 **157** 个变更文件（`changed-files.txt` / 整行脱敏 `changed-paths.diff`）；audit-collect 采集时 worktree 为 clean 候选（采集命令退出码全为 0）。本轮仅 docs/audit 变更，未改源码、测试、CI workflow、package 元数据或包内代码。

## 2. 最终 npm 包与共享盘 staging
- 从 `<WORKTREE>` 候选 a4691a3 执行 `npm pack --ignore-scripts`：`wfcj-dsh-job-board-2.10.3.tgz`，**70 文件**，**1,525,680 B**（1,525,680 bytes；解包 2,868,326 B），**SHA-256 `9B789758DB385AAA3968B8CF24FC54443D5078A62EA43F72C31B972B4B4B5A61`**。
- 共享盘 staging `<SHARE_ROOT>/_tools/dsh-job-board/`：
  - `wfcj-dsh-job-board-2.10.3.tgz`（1,525,680 B，SHA-256 同上）与 `.tgz.sha256`（SHA-256 sidecar）；
  - `wfcj-dsh-job-board-2.10.3.zip`、`prep-upgrade-2103.cmd`（CRLF/ASCII，748 B）、`prep-upgrade-2103.ps1`（4,739 B）；
  - 因为候选含 3 个部署脚本 cherry-pick 更新，同步刷新共享盘 `_tools/dsh-job-board/` 的 `upgrade-worker.ps1`、`install-agent-worker.ps1`、`fix-worker-1-after-boot.ps1` 镜像（与候选逐文件 SHA-256 一致，旧版已备份至外部证据 `backup-share-deploy-a4691a3/`，记录 `share-deploy-sync-record.json`）。
- 具体文件字节数与 SHA-256 以外部 `evidence-manifest.json` / `release/share-sync-record.json` 为准；包内无源码修改、无 docs/audit 下的本机忽略日志入库。

## 3. 门禁实跑记录（当前候选 a4691a3）
- **tester TASK-36 独立复跑**（报告 10,102 B，SHA-256 `014af3fb…0d45`；完整 `014af3fbb0e088e65383d729635a563b64f8b9c6dee1b223f3ce5f3f6aa934d5`）：在其环境执行 `npm run prepublishOnly` 仅最后一步 `--require-share` exit 1（调用环境未设 `DSH_SHARE_DIR`），前序链真实通过：identifiers 986/0（28 规则）、maintenance 10/10、client-render 114/114、`npm test` **1024 tests / 1021 pass / 0 fail / 3 skip**、pack-check 70 文件 / 1,525,680 B、audit strict 结构 PASS；独立 smoke **15/15**（另 1 legacy skip）。不把其失败最后一步记为通过。
- **security-reviewer TASK-37 / R9 增量复核**：报告 15,956 B，SHA-256 `62eea57b85f0f22a7209dfae62a79d496cebb987e7f616327f2dadc23ff30173`；对 a4691a3 增量 **PASS**，P0=P1=P2=P3=0。仅为声明的增量复核，不是整版终审，F-05 与延期项不因此消失。
- **本轮 release-rebuild `npm run prepublishOnly`（真实 `DSH_SHARE_DIR` 配置完整执行）**：npm run prepublishOnly 真实 exit 0，耗时 188.975 s；完整链 Check Identifiers 986 tracked files/0 hits/28 rules、check-text PASSED（488 legacy warnings）、check-release-audit --strict PASS、gate（plugcheck tools=18/routes=38、maintenance 10/10、client-render 114/114、npm test 1024/1021/0/3、pack-check 70 文件 1,525,680 B）、check-deploy --require-share share PASS、smoke-all 15/15 PASS（另 1 legacy SKIP）、最终 pack-check PASS。WARN 为非阻断但如实登记，SKIP 不计 PASS。。详细命令/退出码/耗时/计数日志位于 `<RELEASE_EVIDENCE>/integration/release-manager-final/final-a4691a3/logs/` 与 `gate-results.json`。
- **`node scripts/check-release-audit.mjs --strict`**：exit 0：[PASS] check-release-audit (--strict): docs/audit-2.10.3/ 留档、counterproof=PASS、D 矩阵校验通过。
- **`node scripts/deploy/check-deploy-defaults.mjs --require-share`**：exit 0：check-deploy-defaults: PASSED — share: PASS（仅历史旧版 prep 文件 WARN；未使用 DSH_ALLOW_SHARE_SKIP）。
- 本轮 audit-collect（5 条命令全 exit 0）：`check-text` 1635 ms、`plugcheck` 577 ms、`smoke-client` 790 ms、`unit-test` 52876 ms、`pack-check` 2000 ms；外部总耗时 63.145 s（`coverage/` 下完整日志为本机 .gitignore 忽略文件，不入库；摘要见 `commands/results.jsonl` 与外部 logs）。其中 unit-test 计数与 TASK-36 一致：1024 / 1021 / 0 / 3。

## 4. D1–D8 矩阵（当前候选全新实跑，freshly executed）
- 证据目录 `<RELEASE_EVIDENCE>/integration/final-d-matrix-a4691a3/`：`d-matrix.json` 45,546 B SHA-256 `5ed396006c0622d5889e07ff76066276f06afd157d5c4ef356548dcd56f022cb`；`report.md` 28,061 B `0299ed05d5a8bcf08a0b6dc217db02f494c05b436034cb25c00265e22896ab4e`；`environment.json` 8,848 B；`hygiene-scan.json` 3,600 B；原始探针 `raw/` 与脱敏日志 `logs/`。生成时间 2026-12-20T14:23:15.217+08:00，矩阵 **PASS，8/8**（PASS 8 / FAIL 0 / BLOCKED 0），`fresh_for=2.10.3`，无 carried_over。
- 实验环境：隔离三节点（host / worker-1 / worker-3）运行从候选包解包的插件 2.10.3，加本机回环本地推理服务加载真实小模型权重；不是生产主机/真实云账号/云模型。
- 逐项：D1 host exec **PASS**（真实执行 exit 0，865 ms）；D2 worker-1 exec **PASS**（exit 0，675 ms）；D3 worker-1 agent 默认/auto **PASS**（本地回环推理真实回答 D3-2103-AGENT-OK，2314 ms）；D4 显式已列本地模型 **PASS**（真实回答 D4-2103-LOCAL-OK，1506 ms）；D5 worker-1 cloud **PASS（受控阻断行为）**：blocked/agent-provider-auth-required，refunded:2/20、净扣 0（467 ms），**非云推理成功**；D6 worker-3 cloud **PASS（受控阻断行为）**：blocked/agent-provider-auth-required，refunded:0/20、净扣 0（467 ms）；D7 未知/未配置模型 **PASS（受控拒绝）**：blocked/agent-model-unknown（261 ms）；D8 维护通道 `version` **PASS**：worker-1 上报 plugin=2.10.3，instance pid=11984（466 ms）。
- 绑定：三节点均来自候选内嵌包（70 文件、1,525,680 B、tgz SHA-256 `9B789758DB385AAA3968B8CF24FC54443D5078A62EA43F72C31B972B4B4B5A61`；三个隔离安装副本 package source tree 相同）；旧候选绑定已全部替换，不存在借用旧候选矩阵冒充 fresh。

| 行 | 项目 | 状态 | 结果摘要 | 备注 |
|---|---|---|---|---|
| D1 | host exec | PASS | 真实执行 exit 0（865 ms） | 隔离实验室 host 节点 |
| D2 | worker-1 exec | PASS | 真实执行 exit 0（675 ms） | 隔离实验室 worker-1 节点 |
| D3 | worker-1 agent 默认/auto 模型 | PASS | 本地回环推理真实回答 D3-2103-AGENT-OK（2314 ms） | 加载本地小模型权重，非云端推理 |
| D4 | 显式已列本地模型 | PASS | 本地回环推理真实回答 D4-2103-LOCAL-OK（1506 ms） | 非云端推理 |
| D5 | worker-1 cloud 任务 | PASS | 受控 blocked/agent-provider-auth-required，refunded:2/20、净扣 0（467 ms） | PASS 指受控阻断与退款符合预期，不表示云推理成功 |
| D6 | worker-3 cloud 任务 | PASS | 受控 blocked/agent-provider-auth-required，refunded:0/20、净扣 0（467 ms） | PASS 指受控阻断与退款符合预期，不表示云推理成功 |
| D7 | 未知/未配置模型 | PASS | 受控 blocked（未配置模型拒绝码，261 ms；原因码见本节正文） | 拒绝行为符合预期 |
| D8 | 维护通道 version | PASS | worker-1 上报 plugin=2.10.3，instance pid=11984（466 ms） | 隔离实例版本核实 |

## 5. 当前仍开放 / 延期 / 不可写成 PASS 的事项
- **F-05（P1，OPEN_UNVERIFIED）**：远端 GitHub Actions CI run 50576896375 attempt 2（head ef7fbc544a320d26df52d0dbb512c0e0f3bf89e8，非当前候选 a4691a3）双 OS 在步骤 13 `Require internal identifiers secret` 失败、后续 skipped；GitHub secrets total_count=0，`DSH_INTERNAL_IDENTIFIERS` secret 未配置。该失败不是候选代码断言失败，但 fail-closed 不记 PASS。本轮任务禁止 push，未重跑远端 CI、未配置 secret；F-05 保持 OPEN_UNVERIFIED（owner release-operator/user），待用户配置 secret 并在最终候选上重跑双 OS 全绿并归档才可闭环。历史内审 final b12400b 以 B-01 环境阻断确认。
- **历史独立只读内审 final（audited_head b12400b，早于当前候选 a4691a3）**：裁决保持 **BLOCKED** 不改写；候选代码 P0/P1=0；F-01..F-04 按证据/用户书面确认 FIXED_VERIFIED；INT-01 P2、INT-02 P3、INT-03 P3 及 F-06/F-07/F-08、DEF-04 经用户最终书面决定延期至 2.10.4；原报告三件哈希 EFBD76BB…F532463 / 9C3C898B…F7A621 / A6F5377C…79DC528 与裁决保留在 signoffs.json。R9 增量 PASS 与 TASK-36/本轮 prepublishOnly 是当前候选新证据，不替代整版独立终审，不改写历史。
- **延期项（USER-DEFER-2.10.3-FINAL-20261220，target 2.10.4）**：DEF-01=F-06/R7-P3-1、DEF-02=F-07/R7-P3-2、DEF-03=F-08/R8-P3-1、DEF-04=CC-01 CI 预发布 tag 过滤附注、DEF-05=INT-01（P2 完整读屏/触控人工验收缺口）、DEF-06=INT-02（P3 证据根 37 规则形态 5 条假阳性）、DEF-07=INT-03（P3 AI 二手签收台账/绑定治理）。均保留 owner/target/expiry/regression_guard，不写已修、不写成本版 waiver、不宣告风险消失。
- **人类签收（signoffs.json）**：按用户 2026-12-20 最终书面记录（经 Lead 转达）保留 refs `USER-SIGNOFF-2.10.3-FINAL-20261220` / `USER-DEFER-2.10.3-FINAL-20261220`。8 类中 6 类 **SIGNED**（historical_credential_handling、behavior_compat_changes、deferred_risk_and_release_claims、real_gui_ux_a11y_acceptance、architecture_debt_timeline、real_machine_d_evidence_acceptance）；gate_assertion_waiver **NOT_APPLICABLE**；**release_irreversible_ops PENDING、approval_ref=null**。`waiver_allowed_this_release=false`、`waivers=[]`。以上是用户书面决定的 AI 登记，不称用户逐字节签名 HEAD；不包含任何发布不可逆授权。
- 本归档未执行 push、tag、GitHub Release、npm publish、npm login、真实 profile 修改或真实机器重启；共享盘 staging 包/部署镜像同步是按本次 release-rebuild 派工留下的证据重建产物。发布前仍需用户单独放行不可逆动作并闭环 F-05。

## 6. 反证台账与 skip ledger
- `counterproof/paths.json`：157 个 changed files 对应 CP-001..CP-157（文件级，不冒充函数/行级）；状态计数 **EXECUTED 83 / UNEXECUTED 18 / NOT_APPLICABLE 56 / UNKNOWN 0**。UNEXECUTED 共 18 项，主要为当前环境不可执行/需真实机器或远端 CI 的部署 .ps1/.cmd 与 GitHub workflow，保持 UNEXECUTED 不计 PASS；新增 docs/audit-2.10.3/skip-ledger.* 归 NOT_APPLICABLE；`scripts/deploy/check-deploy-defaults.mjs` 因本轮真实 `--require-share` exit 0 记 EXECUTED。
- `counterproof/summary.json`：`verdict=PASS` 仅指新鲜度/D 门禁（freshly_executed=8, carried_over=0, waivers=[]）；已移除旧候选 final_rerun/旧包哈希绑定，更新 `skip_ledger` 新字节数/哈希与 D 矩阵源哈希。
- `skip-ledger.json` / `skip-ledger.md`：保留 SKIP-01..03 并绑定 a4691a3 重跑观察（1024/1021/0/3）。SKIP-01/02 为 OPT_IN_HEAVY（未开 `DSH_HEAVY_EXEC_TESTS=1`），替代证据为较早 r6 的 `exec-heavy-smoke` 实跑（exit 0，2/2/0），不计 unit PASS；TASK-36 smoke-all 15/15 另 1 legacy skip 分别记账；SKIP-03 为 Windows 账户 EPERM 不能创建符号链接，保持 COVERAGE_GAP / UNVERIFIED_ON_WINDOWS_ACCOUNT，无本轮替代实跑，F-05 未闭环前无 Linux CI 通过证据。`waiver_allowed=false`、`waivers=[]`、`approved_by_or_PENDING=PENDING`。

## 7. 归档文件与哈希约定
- 仓库 tracked 审计文件（12 个）：`summary.md`、`security-evidence.md`、`signoffs.json`、`skip-ledger.md`、`skip-ledger.json`、`scope/base-head.txt`、`scope/changed-files.txt`、`scope/changed-paths.diff`、`commands/commands.json`、`commands/results.jsonl`、`counterproof/paths.json`、`counterproof/summary.json`。
- `coverage/*.log` 属 `.gitignore` 忽略的本机工作树日志（保留在本机用于复核计数），**不入库、不外发、不声称包内包含**。
- 外部 `<RELEASE_EVIDENCE>/integration/release-manager-final/final-a4691a3/evidence-manifest.json` 列全量仓库审计文件/包/共享盘 staging/外部报告哈希、最终 docs-only 归档 HEAD 与提交链；本文件内自引用哈希以 manifest 为准（manifest 自身不列入自身哈希，由 sidecar `evidence-manifest.sha256` 固定）。
- 历史 F-02 材料卫生证据保留在 security-evidence.md §4，并明确其为历史事实/不冒充当前候选全量重跑。
