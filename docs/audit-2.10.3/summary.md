# dsh-job-board v2.10.3 — 发布证据重建（冻版代码 `72e653a2c5c0`）

> **结论口径（务必按范围引用）**：冻结代码 `72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a` 的本地自动/技术验证路径 **PASS**：完整 `npm run prepublishOnly` 链退出码 0、真实共享盘 gate PASS、单测 1032 pass / 0 fail / 3 已登记 skip、smoke 15 个可运行案例全过 / 1 个既有 legacy skip、D1–D8 fresh。**这不是发布放行，也不是用户人工验收完成**：用户在 2026-12-21 07:52:31 书面确认 2026-12-20 对 CC-01～CC-08 的批准继续覆盖冻结代码 72e653a 及其 R2 行为变更，因此 `behavior_compat_changes` 按窄范围记 SIGNED；完整真实 DSH GUI/UX/无障碍与其余六类人类签收仍为 PENDING，远端 CI 未执行（未 push），且 F1(P2)+F2/F3/F4/TR-05(P3) 仅为用户批准的 2.10.4 延期项。

## 1. 冻版绑定

| 项 | 值 |
|---|---|
| 版本 / 分支 | 2.10.3 / `release/v2.10.3-consolidated` |
| 冻版代码 HEAD | `72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a` |
| 冻版代码 parent | `14fc1107de115e1697e40288645aa7b52eaa41fb` |
| 发布范围基线 | `v2.10.1` = `7ffb147e61d4a2d2318642456081a7b6c653b0a8` |
| 本证据重建变更范围 | 仅 `docs/audit-2.10.3/`；证据基线 `1cf340a153213b14c7c8f5c67beb1d117352d837` 在 `72e653a` 之上；其后 H2/H3 卫生修复与 H4 合同延续批准记录的 docs-only 提交精确哈希与 diff stat 记录在外部证据 manifest |
| 代码不变式 | 证据基线与后续 docs-only 修复提交的 `lib/`、`tools/`、`scripts/`、`test/`、`package.json` 均与 `72e653a` 完全一致 |
| 证据/签收文档更新时刻 | 冻版技术证据实测于 2026-12-21 02:11 +08:00（Asia/Shanghai），H3 完成 v2.0 内审 INT-F2/INT-F4 卫生/数字修复（freshly_executed=20，carried_over=0）；H4 docs-only 更新于 2026-12-21T07:57:16+08:00，只补录用户行为兼容合同延续批准、有限桌面走查延续记录与同步证据哈希，不重写实测结果 |

上一轮 `docs/audit-2.10.3/` 与外部旧证据绑定的是 a4691a3 候选；本次没有把旧结论、旧 D 矩阵或旧 CI 通过记录搬来当 72e653a 的证据。历史材料保存在仓库 git 历史与外部归档中。

### 1.1 H4 docs-only：行为兼容合同延续批准与有限走查记录

- **用户书面确认**：2026-12-21 07:52:31（Asia/Shanghai），用户确认其 2026-12-20 对 CC-01～CC-08 的书面批准继续覆盖冻结代码 `72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a` 及其 R2 行为变更；`approval_ref=USER-CC-2.10.3-CARRYOVER-72E653A-20261221`。该确认由 Lead 自本对话转达，原文关键句与来源说明记在 `signoffs.json` 的 `approval_register`，approval_ref 为用户书面确认指定的标识。
- **合同台账**：`contract_changes` 逐项补录 CC-01..CC-08（每项 `approved:true`、`approval_ref=USER-CC-2.10.3-CARRYOVER-72E653A-20261221`，保留 2026-12-20 原批准引用），files 为 `6f70aedebfc457a3f39fcb4249b1df988311629f..72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a` 实际改动文件；CC-05 明列 R2 TR-01..TR-06/三端脱敏/Authorization/PYTHON_EXE/失败处理增量，CC-03 明列三端一致性回归，CC-04/CC-06/CC-08 同步列出相关增量。审计归档快照不计作行为合同文件。
- **签收边界**：`behavior_compat_changes` 因此为 **SIGNED**（仅 CC-01..CC-08/行为兼容与 R2 行为变更的延续批准；不授予发布不可逆动作、不签收其他 PENDING 类、不构成 waiver）。`deferred_risk_and_release_claims` 仍为原有 01:03 窄范围 SIGNED（DEF-01..DEF-05 延期至 2.10.4）。`real_gui_ux_a11y_acceptance` 仍 **PENDING**：仅记录用户确认 2026-12-20 有限桌面走查结论延续有效（`lib/client.js` 在 a4691a3..72e653a 与 a4691a3..H3 零改动），读屏/触控按已批 P2 延期至 2.10.4；不把有限走查记作完整真实 GUI/UX/a11y 人工验收。其余 PENDING 项不变。证据卷 `signoffs.json` 的 `docs_commit` 与 `scope/base-head.txt` 明确写冻结代码/证据基线/前序 H3，H4 精确哈希由外部 manifest 记录，无悬空占位。

## 2. 结果总表（真实执行结果）

| 检查 | 结果 | 证据范围 / 备注 |
|---|---|---|
| `check-identifiers --require-rules` | PASS | 992 个 tracked 文本文件，0 命中，28 条规则（含内置凭据规则）；仅 tracked 文本，不代表 git 历史/未跟踪/构建产物全清 |
| `check-text --require-git` | PASSED with warnings | exit 0；preliminary 冻版运行 491 条 warning（主要是历史文档/coverage 的超长行跳过重复检测）。WARN 不算 PASS，明细在运行日志 |
| `check-release-audit --strict` | PASS | docs/audit-2.10.3 留档存在、counterproof verdict=PASS、D 矩阵 fresh_for 一致 |
| `npm run gate` | 全链 exit 0 | 含 plugcheck（tools=18 routes=38）、I-1..I-8、MR-01..MR-10、client-render-smoke 114/114、deploy share PASS、strict audit、unit test、pack-check |
| `npm test` | 1035 tests：1032 pass / 0 fail / 0 cancelled / 3 skipped / 0 todo | `duration_ms 77626.9517`（72e653a 预跑，约 77.6s；docs-only 修复提交上的最终复跑结果见外部 manifest）；3 条 skip 逐条登记于 skip-ledger，不计 PASS |
| `npm run smoke`（显式 TEMP=TMP） | exit 0：15 PASS / 1 SKIP | `dispatch-recovery-smoke` 为既有 legacy drift skip；可运行集合 15/15；进程继承 C 盘旧 TEMP 时曾出现 rescue-lifecycle-smoke 口径失败，用户已改用户级 TEMP/TMP，当前运行需显式对齐 |
| `check-deploy-defaults --require-share` | PASSED — share: PASS | 环境显式 `DSH_SHARE_DIR` 指向真实共享目录；未使用任何跳过开关。默认未设 DSH_SHARE_DIR 时该门 fail-closed |
| `pack-check --require-rules` | PASS | `@wfcj/dsh-job-board@2.10.3`，70 files / 1,526,664 B；unpacked 2,870,548 B；解包全文本扫描 0 命中 |
| `npm run prepublishOnly` | **exit 0** | 完整链真实执行；preliminary elapsed 227.726s；docs-only 修复提交上的最终复跑结果与耗时见外部 final manifest/log |
| 独立 tester `tester-ext-r2b` | 自动/技术面通过（其原报告因环境缺 DSH_SHARE_DIR/TEMP 标 BLOCKED，已按环境事实说明） | npm test 相同计数；新增定向 8/8 PASS；旧回归定向 88/88 PASS；维护规则 10/10；identifiers 992/0 hit；详见 §5 |
| 独立安全复核 `sec-reviewer-ext-r2b` | PASS（非发布授权） | P0=0 / P1=0；P2=1 + P3=3 + TR-05 残余 P3 已获用户批准延期至 2.10.4；见 security-evidence.md |
| 真机/隔离矩阵 D1–D8 | 8/8 fresh executed，矩阵 PASS | 真实 host / worker-1 / worker-3 探针；D5/D6/D7 的 BLOCKED 属预期诚实失败；见 §4 |

### 2.1 重要口径（不得汇总成“全绿/零风险”）

- 默认共享盘门禁在未设置 `DSH_SHARE_DIR` 时 **fail-closed**；设 `DSH_ALLOW_SHARE_SKIP=1` 得到的 exit 0 带共享盘 INCOMPLETE，**不是 PASS**，本证据不采用。
- 冻结版本在默认继承 C 盘旧 TEMP 时 smoke 有 rescue 临时目录口径不匹配失败；用户已把用户级 TEMP/TMP 改为 `<TEMP_ROOT>`，并明确同意验收时显式 `TEMP=TMP=<TEMP_ROOT>`。该显式对齐的 PASS 必须与进程继承旧值的情形区分，不能写成默认环境全绿。
- 3 条单测 skip + 1 条 smoke skip 保留，不计入 PASS，也不作为门禁断言 waiver（本版 waivers=[]）。
- 自动 DOM/client 渲染测试只是有限证据，真实 DSH GUI/多视口/主题/缩放/键盘/读屏及产品体验仍待用户亲自验收。

## 3. 发布包与共享盘

本轮包由冻版代码重新生成并经独立 npm pack 复现，与运行产物一致：

| 产物 | 字节数 | SHA-256 / 备注 |
|---|---:|---|
| `wfcj-dsh-job-board-2.10.3.tgz` | 1,526,664 | `2F0AFC8655549E137161609108F39D2C1CD0CA907ADED2FBC8FD9E563089BF44` |
| `wfcj-dsh-job-board-2.10.3.tgz.sha256` | 96 | 文本哈希记录，哈希见外部 manifest |
| `wfcj-dsh-job-board-2.10.3.zip` | 1,577,372 | 哈希见外部 manifest |
| `prep-upgrade-2103.ps1` | 4,739 | 非 .cmd 保持 LF 的分发副本（LF=86、CRLF=0）；canonical 4,730 B 另列；哈希见 manifest |
| `prep-upgrade-2103.cmd` | 748 | ASCII + CRLF，bare LF=0；调用名自检见外部记录 |

- npm 包内：70 files / 1,526,664 B / unpacked 2,870,548 B / shasum `885a2143e2c6ec47f0d5c7035b69472194fb20d5`。
- 共享盘为工作区交接所用的真实共享目录（证据内逻辑别名 `<SHARE_DIR>`）；同步文件清单、逐文件哈希与行尾复核记录见 `integration/final-72e653a/share-sync-record.json`。
- 该同步是任务派工下的证据/分发包交接，不是 npm publish / git push / tag / GitHub Release 授权；本轮未执行上述发布动作，未改任何 token/profile。
- pack-check 的解包全文本扫描 0 命中仅覆盖 npm 解包文本（70 文件口径，规则含内置凭据规则）；未覆盖 git 历史、未跟踪文件、外审副本、tarball 二进制字节内部、日志备份，不能表述为全仓/全历史零明文。

## 4. D1–D8 真机/隔离矩阵（fresh）

来源：`integration/final-d-matrix-72e653a/d-matrix.json`（sha256 `2d2867e65c520f36374a57f49a83d1207988d8f2f819eaed791806f1d2e02161`）；报告 `report.md` sha256 `bf35ff9ff0506a529aec814bdc91cefe9dadbace49cae57c74d6df4e8807188c`；环境 `environment.json` sha256 `fee986a5655e228f75800e63491eaf38cdce76f3c1e64838abc67494559e256d`；该目录独立卫生扫描 CLEAN（实测 **59 文件 / 173,451 B**，计数与字节数按当前目录重新实测；详见其 hygiene-scan.json）。8 行均 `fresh_for=2.10.3`，不是复用旧矩阵。

| ID | 机器 | 类型 | 路由/模型 | 行判定（observed 终态） | 备注 |
|---|---|---|---|---|---|
| D1 | host | exec | auto / default | PASS（observed done / completed） | stage=exec exit=0 dur=641ms result=ok expected=1 actual=1; reason marker D1-2103-HOST-EXEC-OK |
| D2 | worker-1 | exec | auto / default | PASS（observed done / completed） | stage=exec exit=0 dur=658ms result=ok expected=1 actual=1; reason marker D2-2103-WORKER1-EXEC-OK |
| D3 | worker-1 | agent | auto / default | PASS（observed done） | stage=agent auto/default budget=0/20 dur=3049ms answer D3-2103-AGENT-OK; expected PASS |
| D4 | worker-1 | agent | local-transformers/Qwen2.5-0.5B-Instruct | PASS（observed done） | stage=agent explicit local-transformers/Qwen2.5-0.5B-Instruct budget=1/20 dur=1232ms answer D4-2103-LOCAL-OK; expected PASS |
| D5 | worker-1 | agent | deepseek-account/deepseek-flash | PASS（observed blocked / agent-provider-auth-required） | expected blocked: isolated env has no cloud login (agent-provider-auth-required); budget refunded:2/20, prior net used baseline 2, final used 2, net consumed by row 0; row_status PASS |
| D6 | worker-3 | agent | deepseek-account/deepseek-flash | PASS（observed blocked / agent-provider-auth-required） | expected blocked: isolated env has no cloud login (agent-provider-auth-required); budget refunded:0/20, baseline 0, final used 0, net consumed by row 0; row_status PASS |
| D7 | worker-1 | agent | local-transformers/ghost-model-2103 | PASS（observed blocked / model-not-in-online-list） | expected blocked: requested ghost model is not in worker online list (model-not-in-online-list); available Qwen2.5-0.5B-Instruct shown; row_status PASS |
| D8 | worker-1 | maint | auto / default | PASS（observed done / collected） | stage=maint verb=version ok=1 plugin=2.10.3 node=v24.22.3 win32/x64 workerMode=on approvalMode=manual allowlist=1 agent=on agentAllowlist=1 maintenanceEnabled=1; row_status PASS |

要点：D1 host exec、D2 worker-1 exec、D3 worker-1 agent、D4 worker-1 本地模型、D8 维护只读 version 均真实成功（D8 回报 `plugin=2.10.3`）。D5/D6 云端路由在无密钥条件下诚实 blocked，net 消耗 0；D7 未知模型 blocked 并给出可用模型；未伪造成功、未写入/输出任何真实 key。D 矩阵是机器级能力验证，不等于用户对真机证据的人类签收（该签收项 PENDING）。

## 5. 独立复跑与安全复核输入

| 来源（相对 <EVIDENCE_ROOT>） | 字节 | SHA-256 | 收取口径 |
|---|---:|---|---|
| `integration/ext-r2-recheck/tester-after-fix-r2b.md` | 35,666 | `e275de3ff326bd1163c8e3f0115f005f019941ad479f5333d1797f35f6f8ff18` | 独立 tester 对 72e653a 的复跑原始报告；其 BLOCKED 结论限于当时未设 DSH_SHARE_DIR 与默认 TEMP 的环境差异，不掩盖技术计数 |
| `integration/ext-r2-recheck/security-after-fix-r2b.md` | 22,886 | `098a8c5b3878fb2a8f0c659c86009f81d2b65636ebd7b8028d205b341f2119e7` | 独立安全复核 PASS，P0/P1=0；残余项见 security-evidence.md |

- tester 实测：`npm test` exit 0，1035 tests / 1032 pass / 0 fail / 3 skipped，duration_ms 85476.7459；新增定向 8/8；旧回归定向 88/88；维护规则 10/10（MR-01 6-way synced）；`check-text --require-git` pass（491 WARN）；`check-identifiers --require-rules` pass（992 tracked, 0 hit, 28 rules）；显式 TEMP 下 smoke exit 0、15 PASS / 1 SKIP。
- 本次 72e653a 预跑与 docs-only 修复提交上的最终复跑均以 1035 tests / 1032 pass / 0 fail / 3 skipped 为口径（预跑 duration_ms 77626.9517；最终复跑耗时与计数见外部 manifest 与 final 日志），耗时波动正常；targeted/legacy 定向数字来源于独立 tester 报告而非本轮重跑；本轮未修改 tester 报告原文。
- 外部报告原文含私有路径示例与用于测试的凭据格式样例，按证据卫生规则没有复制进仓库文档；它们的原始哈希固定在本表，便于审计溯源。

## 6. 安全结论与用户批准的延期（摘要）

独立复核 `sec-reviewer-ext-r2b` 对 72e653a：**PASS，P0=0，P1=0**。非阻断项全部登记为 2.10.4 延期，未写成已修或已豁免：

| 编号 | 级别 | 说明 | 状态 | 目标版本 |
|---|---|---|---|---|
| DEF-01 | P2 | 带引号 JSON/字典敏感键绕过三端弱脱敏规则 | DEFERRED_APPROVED | 2.10.4 |
| DEF-02 | P3 | 敏感头名称被吞 | DEFERRED_APPROVED | 2.10.4 |
| DEF-03 | P3 | Digest/OAuth 多参数认证值尾部残留 | DEFERRED_APPROVED | 2.10.4 |
| DEF-04 | P3 | 良性 PWD 路径被过度遮挡 | DEFERRED_APPROVED | 2.10.4 |
| DEF-05 | P3 | 极端退款失败 refund().ok=false 仍写 refunded 字样 | DEFERRED_APPROVED | 2.10.4 |

- 用户批准依据：本次会话 2026-12-21 01:03（Asia/Shanghai）用户书面回复「可以」，答复了包含上述 F1(P2)+F2/F3/F4(P3)+TR-05 残余 P3 延期清单的请示；`approval_ref=USER-MSG-2026-12-21T01:03+08:00-EXT-R2B-DEFERRALS`。批准范围仅限这些非阻断项的 2.10.4 延期，不是 P0/P1 豁免（本版 0 个 P0/P1），不是行为兼容/gate waiver/发布授权。
- 已知风险：F1 带引号敏感键在弱规则端的绕过仍存在于 2.10.3；F2 敏感头名被吞、F3 Digest/OAuth 多参数尾部残留、F4 良性 PWD 路径误遮、TR-05 极端 `refund().ok=false` 仍写 refunded 字样均为非阻断残留。详见 `security-evidence.md`。
- 安全复核中未发现真实凭据泄露进当前文档；本轮不执行任何 token 吊销/改动，App 联调 operator 与 admin 保持原状。

## 7. 人类签收矩阵（AI/Lead 不得代签）

| 类别 | 状态 | approval_ref | 范围 / 说明 |
|---|---|---|---|
| release_irreversible_ops | PENDING | — | Irreversible release actions incl. git push, tag, GitHub Release, npm publish/login, profile/token changes. No user authorization for those actions was given in this freeze task; only docs/evidence rebuild, package rebui |
| historical_credential_handling | PENDING | — | No new user signoff on historical credential rotation/disposal was given in this round. App integration operator token and admin are retained untouched; no token/profile was modified or revoked. Evidence hygiene here is  |
| behavior_compat_changes | SIGNED | USER-CC-2.10.3-CARRYOVER-72E653A-20261221 | User written confirmation at 2026-12-21T07:52:31+08:00: the 2026-12-20 approvals of CC-01..CC-08 continue to cover frozen code 72e653a and its R2 behavior changes. LIMITED to behavior-compatibility contract carryover (see signoffs.json contract_changes, 8 items approved:true with the same ref); not release authorization, not a waiver (waivers=[]; no P0/P1 waiver), not an acceptance of other PENDING categories; automatic tests are not human signoff. |
| gate_assertion_waiver | PENDING | — | No waiver requested or granted; waivers=[]. Documented skips are not waived assertions and are not counted as PASS. Shared-directory gate PASS was achieved without a skip switch; fail-closed behavior was preserved. |
| deferred_risk_and_release_claims | SIGNED | USER-MSG-2026-12-21T01:03+08:00-EXT-R2B-DEFERRALS | LIMITED SCOPE ONLY: user approved registering ext-r2b F1(P2), F2(P3), F3(P3), F4(P3) and the TR-05 residual P3 as deferred to 2.10.4, non-blocking for v2.10.3. These remain known risks, not fixed or waived for all purpos |
| real_gui_ux_a11y_acceptance | PENDING | — | COMPLETE real DSH GUI/UX/a11y human acceptance (multi-viewport, themes, zoom, keyboard, screen reader, independent acceptance) has NOT been signed and remains PENDING. Limited carryover only: user confirmed at 2026-12-21T07:52:31+08:00 that the 2026-12-20 limited desktop walkthrough conclusion remains valid because lib/client.js is unchanged from a4691a3 through 72e653a/H3; screen-reader/touch checks are deferred to 2.10.4 per the previously approved P2. Recorded as USER-MSG-2026-12-21T07:52:31+08:00-GUI-CARRYOVER limited-walkthrough carryover, not full acceptance; AI/Lead did not sign. |
| architecture_debt_timeline | PENDING | — | No human signoff for architecture debt/timeline was captured this round. Existing architecture documentation remains as-is; this rebuild only records release evidence and makes no new architecture claim. |
| real_machine_d_evidence_acceptance | PENDING | — | Fresh D1–D8 machine/isolation matrix evidence for 72e653a exists and its automated outcomes are recorded, including honest expected BLOCKED outcomes on D5/D7. Human acceptance/signoff of real-machine evidence by the user |

- **已记录的两项用户书面批准均为窄范围**：① 2026-12-21 01:03 延期风险与对外口径（仅上述 DEF-01..DEF-05 延期至 2.10.4）；② 2026-12-21 07:52:31 行为兼容合同延续批准（仅 CC-01..CC-08 及其 R2 行为变更继续适用于冻结代码 72e653a，`USER-CC-2.10.3-CARRYOVER-72E653A-20261221`）。两者都不是 P0/P1 waiver，也都不是发布授权。其余六类（release_irreversible_ops、historical_credential_handling、gate_assertion_waiver、real_gui_ux_a11y_acceptance、architecture_debt_timeline、real_machine_d_evidence_acceptance）仍 PENDING。
- **完整真实 GUI/UX/无障碍人工验收尚未完成**：只记录了用户确认的有限桌面走查结论延续（limited desktop walkthrough carryover，`USER-MSG-2026-12-21T07:52:31+08:00-GUI-CARRYOVER`）与读屏/触控延期至 2.10.4；这不是完整人类验收。由用户后续亲自操作并签收，本证据不声称已验收、可发布或可以发布到 npm/GitHub。
- 本轮未 push、未打 tag、未创建 GitHub Release、未 npm publish/login、未修改或吊销任何 token/profile。

## 8. 卫生验证（证据目录自身）

- 规则集：`freeze-evidence-hygiene/2.1`（**23 条**形态规则，输出 schema `evidence-hygiene-scan/v1`）：在 v1.0 的 17 条规则基础上，v2.0 新增 3 条——本机盘符的正斜杠绝对路径、`file:///+` 本机盘符的 URI、JSON 双反斜杠转义形式的私有根/TEMP 字面量；v2.1 再加 3 条——任意 `file:///` 后紧跟路径字符的 URI（含 scheme 与逻辑别名 `<REPO>` 直接相连的残片形态；本段不写该完整字面量本身）、任意正斜杠盘符绝对路径（不误报嵌入路径段中的合成测试名）、JSON 转义的私有根正斜杠路径。原 17 条覆盖真实凭据/格式样例、Authorization 原文、私钥块、个人目录、私有工作根、共享盘路径形态、UNC、私网地址、邮箱、联调设备标识等。
- INT-F2 修复后，仓内文档与外部最终证据文本使用逻辑别名（repo、share、evidence、TEMP 根均不写真实私人绝对路径；访问它们产生的 URI/正斜杠/JSON 转义形式同样替换为别名）；归档副本已脱敏，原始运行日志仅留运行时且不入证据/仓库。最终扫描的真实文件数/字节/时间/跳过类型/命中=0 限定结论写入外部 `integration/final-72e653a/hygiene-scan.json`，范围与限制见 `hygiene-verification.md`。
- **明确排除与不能推出的范围**：不扫描 git 历史、未跟踪/忽略文件、npm 缓存/构建缓存、独立内审目录 `audit-v2-r4` 与外审副本；二进制/归档（tarball、zip、png 等）按类型跳过内容扫描；两份真实映射盘符的产品升级脚本（`release/` 与 `backup-share-a4691a3/` 的 `prep-upgrade-2103.ps1`）作为分发物单独校验哈希/行尾，不计入报告文本扫描；外部 `ext-r2-recheck` 原始报告为保全输入，未改写且不在 0 命中范围。因此只能声明“声明的最终证据文本范围内，23 条规则 0 命中”，不能声明全历史/全目录/全仓零敏感形态。
- 扫描命中处理记录：旧版 17 规则扫描曾把两份最终日志判为 CLEAN，但内审实测仍含正斜杠 URI 与 JSON 转义私路（INT-F2，P1）；第一轮改为 20 规则（v2.0）后仍有 `file:///` scheme 残片且规则未覆盖逻辑别名 URI，该轮 CLEAN 同样作废；第二轮改为 23 规则（v2.1）并整段剥离 scheme，对全部最终证据文本递归重扫、保留每个范围的实际命中/排除计数。全部旧日志副本已重新脱敏并重算哈希；扫描器对平台合成 UNC 测试夹具前缀的误报通过精确 allowlist 处理并记录，不放宽真实私网/个人路径规则。

## 9. 证据六要素速查（LR-04 / LR-12）

1. **Identifier / tracked-text 扫描**：scope=repo tracked 文本；file_count=992；rules_version=check-identifiers 28 rules（含内置凭据规则）；exclusions=未跟踪、git 历史、构建产物、tarball/证据目录未由此命令扫描；checked_at=preliminary frozen-head run 2026-12-21T01:14+08:00；evidence=`integration/final-72e653a/logs/prepublishOnly-prerun-72e653a.log` + 外部 final log。结论限定：当前 tracked 文本 0 命中。
2. **pack-check 解包文本扫描**：scope=2.10.3 npm tarball 解包文本；file_count=70；rules_version=pack-check --require-rules 内置规则；exclusions=未解包二进制字节/历史/外审副本；checked_at=同上；evidence=同上（PASS，0 命中）。结论限定：该包解包全文本 0 命中。
3. **证据卫生扫描**：scope=仓库 docs/audit-2.10.3 全部文本 + 外部 integration/final-72e653a 全部文本（含已脱敏历史快照与最终报告/清单/日志）+ integration/final-d-matrix-72e653a；rules_version=freeze-evidence-hygiene/2.1（23 规则，含两轮 URI/路径扩展共 6 条）；exclusions 见 §8 与 hygiene-verification.md；checked_at/文件数/字节/命中数=外部 hygiene-scan.json；evidence=`integration/final-72e653a/hygiene-scan.json`。结论限定：该声明范围内 CLEAN、0 命中，不是全历史/全目录证明。

## 10. 一键复现（本机，逻辑环境说明）

```powershell
# 在已检出的冻版仓库根目录；<REAL_SHARE_DIR> 为实际共享盘交接目录
$env:DSH_SHARE_DIR = '<REAL_SHARE_DIR>'
$env:TEMP = '<TEMP_ROOT>'; $env:TMP = '<TEMP_ROOT>'
Remove-Item Env:DSH_ALLOW_SHARE_SKIP -ErrorAction SilentlyContinue
Remove-Item Env:DSH_SKIP_RELEASE_AUDIT -ErrorAction SilentlyContinue
npm run prepublishOnly 2>&1 | Tee-Object -FilePath <LOG_PATH>
# 期望：exit 0；单测 1035 tests / 1032 pass / 0 fail / 3 skipped；smoke 15 PASS / 1 SKIP；share: PASS；pack-check PASS
```

完整链顺序：check-identifiers --require-rules → check-text --require-git → check-release-audit --strict → npm run gate → check-deploy-defaults --require-share → npm run smoke → pack-check --require-rules。任何一步非 0 均不得宣称通过；skip/warn/INCOMPLETE 不计 PASS。

## 11. 证据索引

- `counterproof/summary.json`、`counterproof/paths.json`：反证路径逐条状态（20 executed / 3 unexecuted / 0 unknown）。
- `signoffs.json`：八类人类签收（behavior_compat_changes 与 deferred_risk_and_release_claims 各按自身窄范围 SIGNED，其余六类 PENDING）、用户批准登记（范围/原话来源）、CC-01..CC-08 合同台账与 5 项延期清单。
- `security-evidence.md`：独立复核结论与延期风险台账。
- `skip-ledger.json` / `skip-ledger.md`：4 条 skip 的 kind、位置、原因、不计 PASS 说明。
- `hygiene-verification.md`：卫生扫描范围、规则、排除项与外部结果指针。
- `commands/commands.json` / `commands/results.jsonl`：冻版完整链各步命令与结果。
- `scope/`：版本范围底账。外部（`<EVIDENCE_ROOT>`）：`integration/final-72e653a/`（release/、logs/、final-report.md、manifest.json、share-sync-record.json、hygiene-scan.json）、`integration/final-d-matrix-72e653a/`。

> **H4 docs-only 记录更新**：2026-12-21T07:57:16+08:00（Asia/Shanghai）。本次只更新签收/证据文档与外部证据哈希；冻结代码、npm 2.10.3 包、zip、两枚 prep 分发脚本与共享盘 5 文件均未变，H3 上实测的 prepublishOnly 结果保持为最近一次完整链证据，不伪造 H4 重跑。H4 后按 `check-release-audit.mjs --strict` 复核，结果与最终哈希由外部 `integration/final-72e653a/manifest.json` 记录。
