# v2.10.5 审计留档与证据汇总（含人工批准豁免）

> **性质：2026-12-28 更新。用户 `m04107` 已书面批准 `counterproof/release-waiver.json`（`approval_ref=human-approval-20261228-v2105-waiver`）。`counterproof/summary.json` 顶层 `verdict=PASS` 仅在豁免机制下由 `scripts/check-release-audit.mjs --strict` 输出 `PASS_WITH_WAIVER`；D1–D8 如实仍为 `BLOCKED` / `NOT_RUN`、不计真机 PASS（`freshly_executed=0`、`carried_over=8`、`waived_rows=D1–D8`）；D9–D12、A1 保持 `NOT_RUN`，其豁免依据同为 `m04107` 但在严格门禁 schema 外（`waived_rows` 仅允许 `D1..D8`）。本结论不是无豁免 PASS，不是真机 PASS，也不是发布授权（`release_authorization_status=NOT_GRANTED`）。**

## 1. 身份、时点与总结论

| 项 | 值 |
|---|---|
| 版本 / 分支 | `2.10.5` / `release/v2.10.5` |
| 代码复验主体 HEAD（`tester-r2`） | `0eef4cea6c70f6cc213b30b4f9bf14b5cb84dab5`（父提交 `c4dd0829650b7d7f59421c966d4fd615dc80f340`，基线 `5daf63578d191a10abd0fa0fed08d5bf0d08bff8`） |
| 留档整理角色 | 本地收口施工子代理；仅整理既有证据与用户批准豁免，不是独立审计员、安全审查员或人类签收人 |
| **反证顶层 verdict** | **`PASS`（仅在 waiver 机制下）**：`freshly_executed=0`、`carried_over=8`、`not_release_authorization=true`；`check-release-audit --strict` 输出 **`PASS_WITH_WAIVER`** |
| 豁免凭据 | `counterproof/release-waiver.json`（`approver`：人类维护者本人（用户 `m04107`）；`approved_at`：`2026-12-28T21:30:07+08:00`；`approval_ref`：`human-approval-20261228-v2105-waiver`；`waived_rows`：`D1..D8`） |
| 豁免口径披露 | `reason` 为审批人 m04107 书面批准原文照录；其中 `ZERO_INCOMPATIBILITY` 的报告对象为 `dsh-hardgate` 候选 `379f9d4`（非 `dsh-job-board` 兼容专项审计结论）；`dsh-job-board` 本身未做 DSH 0.4.0 兼容性专项审计，本版不宣称通过 0.4.0 兼容审计（见同仓 CHANGELOG.md 兼容审计范围说明）。 |
| D1–D8 行判定 | **PASS 0 / FAIL 0 / BLOCKED 8（均未真机执行，`status=NOT_RUN`，经用户 `m04107` 书面批准豁免、不计真机 PASS）** |
| D9–D12、A1 | **NOT_RUN（5 项）**；豁免依据同为 `m04107` 书面批准，但位于 `waived_rows` schema 外，不计 PASS |
| 人工验收 / 安全审查 | 核心 8 项烟雾与 GUI/UX/a11y `PENDING`；独立安全审查（外部/内部）`NOT_RUN` |
| 发布授权 / 动作 | 发布授权状态 **`NOT_GRANTED`**；本留档不含 push、tag、Release 或 `npm publish` |

## 2. 证据来源、逻辑别名与新版 Sidecar 口径（WI §6.6）

入库文档不含宿主个人绝对目录、原始 profile、主机名、内网地址、旧机器代称或真实凭据。逻辑别名如下：

- `<CANDIDATE>`：隔离发布候选工作树（分支 `release/v2.10.5`）。
- `<V2105_RELEASE_EVIDENCE>/tester-r2/`：`0eef4ce` 独立 tester 复验外部证据目录（29 文件，当前最新实测证据）。
- `<V2105_TESTER_EVIDENCE>`：`c4dd082` 阶段 A 独立 tester 只读验收外部证据目录（20 文件，历史基线）。

新版 Sidecar 口径（遵循 `docs/release-work-instruction.md` §6.6）：

- 本留档**未新建任何指向未入库外部原件的 `.sha256` sidecar 文件**（`archived_copy_sidecars_created=0`）。
- 外部原件保持原样只读、未被本角色修改或搬运入库。
- **排除文件（LR-05）**：`rootcause-dsh-rescue-start-*.log` 属外部落入文件（含主机标识与外部规则命中），**已明确排除**，未收入本目录、未修改、未删除。
- **历史基线 LR-05 扫描原始告警披露**：`c4dd082` 报告记录 `hardgate_scan_secrets` 在 `<V2105_TESTER_EVIDENCE>/` 全目录 20 文件上的原始结论为 `status="BLOCK"`（`blockingCount=1`），命中位于 `02-npm-test-heavy.stdout.log:772`，经 tester 只读核对为 Node 测试标题中的只读字段名（非真实凭据，属规则误报）；原始日志与原始 `BLOCK` 结论原样保留，未篡改。

历史基线（`c4dd082`）报告 `<V2105_TESTER_EVIDENCE>/report.md` 实测字节数：`15671` B，SHA-256：`c176c50ab56fa44d9208cffd2e97404e3d93174a5ad957dcee678e156169e2b2`。其登记的 18 份历史原始日志文件 SHA-256（外部只读引用，未随仓复制，仅供追溯，不代表 `0eef4ce` 最新状态）：

| 文件名 | 字节数 | SHA-256 |
|---|---:|---|
| `01-env.stderr.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `01-env.stdout.log` | 424 | `a7e01d1a85a6d7dca4fc59a82380f37c1a008b616f94653383ea88f54afd2538` |
| `02-npm-test-heavy.stderr.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `02-npm-test-heavy.stdout.log` | 114413 | `30cef78752e6443d61e48ee89b918c750f8b420c9326e29481b72668a47b2ea3` |
| `03-npm-run-gate.stderr.log` | 111 | `c5fe3add4a64c047ea217e506eca444da20bb1787308d564b692970e53d5187c` |
| `03-npm-run-gate.stdout.log` | 41275 | `1e72bbb39e53c9911afbf862b2c41016861014e2feaa5767a43f3db8a3d40e37` |
| `04-npm-run-prepublishOnly.stderr.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `04-npm-run-prepublishOnly.stdout.log` | 66718 | `b48099602e20ab5043b9bd9b2c74f3c7019c708794eb9e89be1696a99bb35419` |
| `05-npm-run-verify-public.stderr.log` | 76 | `ea30096792b017234cd51c9f71c0579c552b4e00b61cbcaf064f5321093a12fa` |
| `05-npm-run-verify-public.stdout.log` | 86 | `8eb8228d5faac8340029375657587969710bb35165df2768204e85cc8135c198` |
| `06-diag-check-release-audit-strict.stderr.log` | 233 | `bd5c70a9d1b4dfa26a7b7997100b8125e70c65e25e02d8c0c04ea4097be3c5b5` |
| `06-diag-check-release-audit-strict.stdout.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `07-diag-pack-check-require-rules.stderr.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `07-diag-pack-check-require-rules.stdout.log` | 156 | `ef17df26eab5f3affe2ea95732330652e252692557bfea807a075ccfe03286e7` |
| `08-diag-check-deploy-defaults-require-share.stderr.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `08-diag-check-deploy-defaults-require-share.stdout.log` | 237 | `c09e3778bc1c600521addc8e14f45a2c111cd931a9050ba05f74efb00a4dceea` |
| `10-final-git-verify.stderr.log` | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `10-final-git-verify.stdout.log` | 213 | `f9486d577a4184218b96c320a9c29196425ad19435fd981846c0ad25976f82cb` |

## 3. D1–D8 真机派工矩阵与扩展项（D9–D12、A1）

| 行 | 隔离角色 / 模式 / 路由模型 | 原始终态与记录摘要 | 行判定 | 备注与限制 |
|---|---|---|---|---|
| D1 | host / exec / 无模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |
| D2 | worker-1 / exec / 无模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |
| D3 | worker-1 / agent / 空（auto） | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |
| D4 | worker-1 / agent / 本机清单内模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |
| D5 | worker-1 / agent / 云模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |
| D6 | worker-3 / agent / 云模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |
| D7 | 任意 / agent / 不存在的模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |
| D8 | 任意 / maint / version | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工未执行；单测与 smoke 不替代真机验收；用户 `m04107` 书面批准豁免，不计真机 PASS。 |

扩展项状态与 schema 限制：`D9`–`D12`（故障/恢复/升级回滚真机演练）与 `A1`（真实 App 联调）均保持 `NOT_RUN`、不计 PASS。用户 `m04107` 批准豁免的范围涵盖 `D1–D8`、`D9–D12` 与 `A1`；因 `scripts/check-release-audit.mjs --strict` 的 `waived_rows` schema 仅接受 `D1..D8` 具体行号且数量须等于 `carried_over`，故 `counterproof/release-waiver.json` 内 `waived_rows` 仅列 `D1–D8`，`D9–D12`、`A1` 另行记录在 `extended_items_not_run` 与 `extended_note` 中。

## 4. `0eef4ce` 独立 tester 复验实测证据（`<V2105_RELEASE_EVIDENCE>/tester-r2/`，29 文件）

运行环境：PowerShell 7.6.9 Core / Node `v24.22.2` / npm `11.19.1` / Windows NT `10.0.26300`（时段：2026-12-28 20:37–20:45 +08:00）。

| 检查项 | 命令 | exit | 关键实数与状态 |
|---|---|---:|---|
| 03-npm-test-heavy | `DSH_HEAVY_EXEC_TESTS=1 npm test` | 0 | `tests=1129` / `pass=1128` / `fail=0` / `cancelled=0` / `skipped=1` / `todo=0`（`71,447.7645` ms）；`FAULT-WIRING-02` PASS；新增 `rescue-start-helper.test.mjs`（看门狗）6 项全 PASS；3 条 heavy 用例全部实跑 PASS（`B1D-RESCUE-HEAVY`、`真机：用真 pwsh 跑一个脚本`、`killTree`）；唯一 skip 为 `pickLatestTarball` 符号链接用例（当前账户无权限创建符号链接，不提权、不计 PASS） |
| 08-rescue-lifecycle-smoke | `node scripts/rescue-lifecycle-smoke.mjs` | 0 | `30,865` ms；输出 `PASS rescue-lifecycle: state=Running lines=2 dryRun=True dshPidsUntouched=8`；运行前后 8 个真实 DSH PID 与启动时间未变，计划任务 `DSHRescueLifecycleSmoke` 前后均 `ABSENT` |
| 07-pack-check-require-rules | `node scripts/worker/pack-check.mjs --require-rules` | 0 | `@wfcj/dsh-job-board@2.10.5`，75 文件 / `1,596,405` B（unpacked `3,093,294` B），声明规则下解包全文本扫描 0 命中（不等同全仓或 git 历史零敏感） |
| 04-npm-run-gate（历史观测） | `npm run gate`（20:37–20:45，未设 `DSH_SHARE_DIR`） | 1 | 前 7 步完成（`check-identifiers` 1074 tracked / 0 命中 / 28 规则、`check-text` 1000 文件 / 487 WARN、`plugcheck` tools=18 routes=38、`check-ui-post-headers` 8/2/0/0、`check-invariants` 8/8、`check-maintenance-rules` 10/10、`client-render-smoke` 114/114）；第 8 步 `check-deploy-defaults` 因未设 `DSH_SHARE_DIR` fail-closed |
| 05-check-release-audit-strict（豁免前历史观测） | `node scripts/check-release-audit.mjs --strict` | 1 | 当时 `verdict=BLOCKED`、`freshly_executed=0` 且无 `release-waiver.json`；本轮落盘用户豁免后须以本提交实跑输出为准 |

口径变更说明：`c4dd082` 基线旧测试数字（`1123/1121/1`）已被本轮 `0eef4ce` / `tester-r2` 实测（`1129/1128/0/1`）取代，不再作为最新状态；`pickLatestTarball` 符号链接 1 条 skip 不计 PASS；本最终文档提交后的整链 `npm run gate` 复跑结果见外置状态卡，本文件不预写未跑结果。

## 5. 人工验收、安全审查与发布门禁缺口

- 真实 DSH GUI / 多视口 / 主题 / 缩放 / 键盘 / 读屏与核心 8 项烟雾：`PENDING`（自动 DOM 与渲染 smoke 不替代人工签收）。
- 独立安全审查（外部 AI 审计与内部冷启动复审）：`NOT_RUN`。
- 公网三渠道闭环 `npm run verify:public -- --version 2.10.5`：`NOT_RUN`。
- 最终发布授权：`NOT_GRANTED`（仅待用户另行明确书面授权）。
- `npm run smoke` 整链：`NOT_RUN`（用户指令不跑）。
- `prepublishOnly` 整链：`NOT_RUN`。
- 共享盘镜像与最终整链 `npm run gate`：本机共享盘目录 `rescue-start-helper.ps1` 已与仓库同步（哈希一致由最终 `npm run gate` 日志见证）；最终文档提交后的整链 `npm run gate` 由独立 tester 复跑并记录于外置证据（本文件不假称已通过）。

## 6. 非阻断观察项

- **看板 `/api/board` 返回 `machines` 含仅大小写不同的重复键**：2026-12-28 发现本机 pwsh 7.6.9 `ConvertFrom-Json` 遇仅大小写不同的重复键会抛解析异常，导致旧版 `scripts/deploy/rescue-start-helper.ps1` 的 `Get-HeartbeatAge` 误返回 `99999` 触发强杀重启。客户端看门狗已按 fail-closed 方案修复（改用 `Invoke-WebRequest` + `System.Text.Json.JsonDocument`、容忍重复键并取最新 `last_seen`、异常一律返回 `$null`），`scripts/rescue-lifecycle-smoke.mjs` 已加 `-DryRun` 与隔离保护；看板侧重复键清理本次不改，登记为非阻断观察项。

## 7. 声明边界与下一步

- `scripts/check-release-audit.mjs --strict` 在本提交与 `counterproof/release-waiver.json` 落盘后输出 `PASS_WITH_WAIVER`；**`PASS_WITH_WAIVER` ≠ 无豁免 PASS，≠ 真机 PASS，≠ 发布授权**。
- `D1–D8` 真机矩阵仍如实为 `BLOCKED` / `NOT_RUN`，`D9–D12`、`A1` 仍为 `NOT_RUN`，`pickLatestTarball` 符号链接 skip 仍不计 PASS，`check-text` 487 WARN 历史基线如实保留。
- 禁止以本留档、`PASS_WITH_WAIVER` 或局部定向通过宣称「无豁免全通过」或「已获发布授权」。
- 下一步：独立 tester 对最终文档提交执行 `npm run gate` 复跑并留证 → 交用户转交 GitHub 发布门（仍待用户明确最终发布授权）。
