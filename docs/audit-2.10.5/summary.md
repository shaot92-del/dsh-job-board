# v2.10.5 阶段 A 证据汇总与审计留档骨架

> **性质：阶段 A 证据汇总骨架（`verdict=BLOCKED`），不是发布授权，不是阶段 D 真机验收通过，也不是外部 AI 外审报告。** 本留档仅按真实已取得证据落盘；未执行或待人工确认的项一律如实标为 `BLOCKED` / `NOT_RUN` / `PENDING`，不伪造 D 矩阵真机 PASS、不伪造 `release-waiver.json`。

## 1. 身份、时点与总结论

| 项 | 值 |
|---|---|
| 版本 / 分支 | `2.10.5` / `release/v2.10.5` |
| 阶段 A 独立 tester 证据主体 HEAD | `c4dd0829650b7d7f59421c966d4fd615dc80f340`（父提交 `5daf63578d191a10abd0fa0fed08d5bf0d08bff8`） |
| 后续变更说明 | 在 `c4dd082` 之上存在针对看门狗心跳解析、lifecycle smoke 隔离、`README.md` 故障矩阵说明与本留档骨架的修复提交；这些变更**须由独立 tester 另行复验**，本留档 §4 所引数字仅对应 `c4dd082` 基线 |
| 归档组装者 | 本地施工子代理（v2.10.5 coder）；仅整理已有 tester 报告，不是独立审计员、安全审查员或人类签收人 |
| **反证顶层 verdict** | **`BLOCKED`**（阶段 D 真机派工未执行、`freshly_executed=0`、`carried_over=0`、`not_release_authorization=true`） |
| D1–D8 行判定 | **PASS 0 / FAIL 0 / BLOCKED 8（D1–D8 均未真机执行） / NOT_RUN 0（行判定统一标记为 BLOCKED 并附原因）** |
| D9–D12、A1 | **NOT_RUN（5 项）**；单测、smoke 与静态检查不替代真机或 App 联调 |
| 人工验收 / 安全审查 | 核心 8 项烟雾与 GUI/UX/a11y `PENDING`；独立安全审查（外部/内部）`NOT_RUN` |
| 发布授权 / 动作 | 发行授权状态 **`NOT_GRANTED`**；本留档不含 push、tag、Release 或 `npm publish` |

机械门禁说明：`scripts/check-release-audit.mjs --strict` 要求 `counterproof/summary.json` 顶层 `verdict === 'PASS'` 且 `freshly_executed > 0 && carried_over === 0`（或存在合法且版本绑定的 `release-waiver.json`）。当前如实保留 `verdict=BLOCKED` 与 `freshly_executed=0`，故 `--strict` 会按预期仅因这两项未闭环阶段 D 阻断而退出 1；待真机 D1–D8 完成并核验后方可更新。

## 2. 证据来源、逻辑别名与新版 Sidecar 口径（WI §6.6）

入库文档不含宿主个人绝对目录、原始 profile、主机名、内网地址、旧机器代称或真实凭据。逻辑别名如下：

- `<CANDIDATE>`：隔离发布候选工作树（分支 `release/v2.10.5`）。
- `<V2105_TESTER_EVIDENCE>`：独立 tester 只读验收外部证据目录（`c4dd082` 基线）。

新版 Sidecar 口径（遵循 `docs/release-work-instruction.md` §6.6）：

- 本留档**未新建任何指向未入库外部原件的 `.sha256` sidecar 文件**（`archived_copy_sidecars_created=0`）。
- 外部原件保持原样只读、未被本角色修改或搬运入库。
- 独立 tester 报告 `<V2105_TESTER_EVIDENCE>/report.md` 实测字节数：`15671` B，SHA-256：`c176c50ab56fa44d9208cffd2e97404e3d93174a5ad957dcee678e156169e2b2`。
- **排除文件（LR-05）**：`rootcause-dsh-rescue-start-*.log` 属外部落入文件（含主机标识与外部规则命中），**已明确排除**，未收入本目录、未修改、未删除。
- **LR-05 扫描原始告警披露**：tester 报告记录 `hardgate_scan_secrets` 在 `<V2105_TESTER_EVIDENCE>/` 全目录 20 文件上的原始结论为 `status="BLOCK"`（`blockingCount=1`），命中位于 `02-npm-test-heavy.stdout.log:772`，经 tester 只读核对为 Node 测试标题中的只读字段名（非真实凭据，属规则误报）；原始日志与原始 `BLOCK` 结论原样保留，未篡改。

tester 报告登记的 18 份原始日志文件 SHA-256（外部只读引用，未随仓复制）：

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
| D1 | host / exec / 无模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |
| D2 | worker-1 / exec / 无模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |
| D3 | worker-1 / agent / 空（auto） | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |
| D4 | worker-1 / agent / 本机清单内模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |
| D5 | worker-1 / agent / 云模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |
| D6 | worker-3 / agent / 云模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |
| D7 | 任意 / agent / 不存在的模型 | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |
| D8 | 任意 / maint / version | 未执行 | BLOCKED | v2.10.5 阶段 D 真机派工尚未执行；本留档仅汇总阶段 A 证据，待真机实跑后更新，单测与 smoke 不替代真机验收。 |

扩展项状态：`D9`–`D12`（故障/恢复/升级回滚真机演练）与 `A1`（真实 App 联调）均为 `NOT_RUN`。原因：阶段 D 尚未执行，单测与 `dispatch-recovery-smoke` 不替代真机演练或 App 联调。

## 4. 阶段 A 独立 tester 实测证据（对象：`c4dd082`）

运行环境（引自 `<V2105_TESTER_EVIDENCE>/report.md`）：PowerShell 7.6.9 Core / Node `v24.22.2` / npm `11.19.1` / Windows NT `10.0.26300.0` / Python `3.12.10`；未设置 `DSH_SKIP_RELEASE_AUDIT`、`DSH_ALLOW_SHARE_SKIP` 或 `DSH_SHARE_DIR`。

| 步骤 | 命令 | exit | 关键实数与状态 |
|---|---|---:|---|
| 02-npm-test-heavy | `DSH_HEAVY_EXEC_TESTS=1 npm test` | 1 | `tests=1123` / `pass=1121` / `fail=1` / `skipped=1` / `cancelled=0` / `todo=0`（68,272.97 ms）；唯一 fail：`FAULT-WIRING-02`（`README.md` 缺少 `dispatch-recovery-smoke` / `故障矩阵`）；3 条 heavy 用例全部执行并通过；唯一 skip：`pickLatestTarball`（当前账户不能创建文件符号链接） |
| 03-npm-run-gate | `npm run gate`（带规则 env） | 1 | 前 7 步完成（`check-identifiers` 1071/0/28、`check-text` 997 文件 / 487 WARN、`plugcheck` tools=18 routes=38 并含 111 B `install-manifest.json` stderr 告警、`ui-post-headers` 8/2/0/0、`invariants` 8/8、`MR` 10/10、`client-render-smoke` 114/114）；止于第 8 步 `check-deploy-defaults`（`DSH_SHARE_DIR` 未设置 fail-closed，0 条逐行 WARN）；后 3 步未走到 |
| 04-npm-run-prepublishOnly | `npm run prepublishOnly`（带规则 env） | 1 | 外层前 2 步完成（`check-identifiers` 1071/0/28、`check-text` 997/487 WARN），进入嵌套 `npm run gate` 后同样止于第 8 步 `check-deploy-defaults`；外层后 4 步未走到（stderr 0 B） |
| 05-npm-run-verify-public | `npm run verify:public`（离线无参） | 1 | `FAIL [cli] invalid-args 缺少 --version 参数` |
| 06-diag-check-release-audit-strict | `node scripts/check-release-audit.mjs --strict` | 1 | 定向观测：当时缺 `docs/audit-2.10.5/summary.md` 与 `counterproof/summary.json` |
| 07-diag-pack-check-require-rules | `node scripts/worker/pack-check.mjs --require-rules` | 0 | 定向观测：`@wfcj/dsh-job-board@2.10.5`，75 文件 / `1595065` B（unpacked `3088853` B），声明规则下解包全文本扫描 0 命中（不等同全仓或 git 历史零敏感） |
| 08-diag-check-deploy-defaults-require-share | `node scripts/deploy/check-deploy-defaults.mjs --require-share` | 1 | 定向观测：fail-closed（`DSH_SHARE_DIR` 未设置） |
| 09-diag-npm-run-smoke | `DSH_HEAVY_EXEC_TESTS=1 npm run smoke` | 超时 | 工具上限 `120000` ms 未完成，无落盘日志，不计通过 |

3 条 `DSH_HEAVY_EXEC_TESTS=1` 实跑通过项：`B1D-RESCUE-HEAVY`（6,476.8948 ms）、`真机：用真 pwsh 跑一个脚本`（1,154.8477 ms）、`killTree`（7,047.7989 ms）。

## 5. 人工验收、安全审查与发布门禁缺口

- 真实 DSH GUI / 多视口 / 主题 / 缩放 / 键盘 / 读屏与核心 8 项烟雾：`PENDING`（自动 DOM 与渲染 smoke 不替代人工签收）。
- 独立安全审查（外部 AI 审计与内部冷启动复审）：`NOT_RUN`。
- 公网三渠道闭环 `npm run verify:public -- --version 2.10.5`：`NOT_RUN`。
- 人类最终发布授权：`NOT_GRANTED`。
- `DSH_SHARE_DIR` 真实共享盘镜像检查与完整 `npm run gate` / `prepublishOnly` / `npm run smoke`：`BLOCKED` / 未完整走完。

## 6. 非阻断观察项

- **看板 `/api/board` 返回 `machines` 含仅大小写不同的重复键**：2026-12-28 发现本机 pwsh 7.6.9 `ConvertFrom-Json` 遇仅大小写不同的重复键会抛解析异常，导致旧版 `scripts/deploy/rescue-start-helper.ps1` 的 `Get-HeartbeatAge` 误返回 `99999` 触发强杀重启。客户端看门狗已按 fail-closed 方案修复（改用 `Invoke-WebRequest` + `System.Text.Json.JsonDocument`、容忍重复键并取最新 `last_seen`、异常一律返回 `$null`），`scripts/rescue-lifecycle-smoke.mjs` 已加 `-DryRun` 与隔离保护；看板侧重复键清理本次不改，登记为非阻断观察项。

## 7. 声明边界与下一步

- 本目录仅如实汇总 `c4dd082` 阶段 A 证据与未闭环缺口；`c4dd082` 之后的施工改动必须由独立 tester 复验。
- 当前 `scripts/check-release-audit.mjs --strict` 预期仅因以下两项真实未闭环阻断而退出 1：`counterproof/summary.json` `verdict` 为 `BLOCKED`（非 `'PASS'`），以及 `freshly_executed=0`、`carried_over=0` 且无合法 `release-waiver.json`。
- 禁止以本骨架或局部定向通过宣称「全部通过」或「可发布」。
