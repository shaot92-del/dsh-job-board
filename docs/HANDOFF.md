# 当前交接状态（仅保留最新快照，≤40 行）

> 更新时间：2026-12-28 | 更新人：v2.10.5 收口施工子代理
> 规则：只写当前真实状态，每次阶段收尾直接覆写，不保留历史流水账；禁止写入本机绝对路径、账号名、主机名或凭据。

## 1. 最新主线基线与发版候选
- 隔离候选：`v2.10.5`（分支 `release/v2.10.5`），代码基线 `0eef4cea6c70f6cc213b30b4f9bf14b5cb84dab5`（父 `c4dd0829650b7d7f59421c966d4fd615dc80f340`、`5daf63578d191a10abd0fa0fed08d5bf0d08bff8`），其上追加本纯文档提交。
- 状态：未 merge、未 push、未打 tag、未建 Release、未发布、**未获最终发布授权（`NOT_GRANTED`）**；`npm run smoke` 整链与 `prepublishOnly` 整链未跑。
- `tester-r2` 实数（`0eef4ce`）：heavy `npm test` exit 0（1129/1128/0/1，`FAULT-WIRING-02` PASS，看门狗 6/6 PASS，3 条 heavy PASS）；隔离看门狗 smoke exit 0（30,865 ms，`dshPidsUntouched=8`）；`pack-check --require-rules` exit 0（75 文件 / 1,596,405 B / 0 命中）。

## 2. 已合入变更与同步
- PR #13～#26：见 `CHANGELOG.md`（PUB-07..10、门禁顺序固化、安全端口、更新检查隔离、异步有界探针、BoardServer backlog、DEF-01..05、F-01、NEW-01..03/08）。
- `0eef4ce`：看门狗 `Get-HeartbeatAge` 改用 `Invoke-WebRequest` + `JsonDocument`（fail-closed）与 6 项单测；lifecycle smoke 加 `-DryRun` 隔离保护；`README.md` 补回故障矩阵说明。
- 共享盘镜像：`rescue-start-helper.ps1` 已备份旧件并与仓库同步（哈希一致待最终 `npm run gate` 见证）。

## 3. 审计留档与豁免
- `docs/audit-2.10.5/summary.md` 与 `counterproof/summary.json` 已存在并同步 `0eef4ce` / `tester-r2` 实数（历史 `c4dd082` 数据保留作追溯）。
- `counterproof/release-waiver.json` 已按用户 `m04107` 书面批准落盘：`version=2.10.5`、`waived_rows=D1–D8`、`approval_ref=human-approval-20261228-v2105-waiver`。
- `check-release-audit --strict` 输出 **`PASS_WITH_WAIVER`**（≠ 无豁免 PASS / ≠ 真机 PASS / ≠ 发布授权）；`D1–D8` 仍如实 `BLOCKED`/`NOT_RUN` 不计 PASS，`D9–D12`/`A1` 保持 `NOT_RUN`。
- 豁免 reason 中 `ZERO_INCOMPATIBILITY` 审计对象为 `dsh-hardgate` 候选 `379f9d4`，非 `dsh-job-board` 兼容专项审计（见 CHANGELOG 兼容审计范围说明）。

## 4. 已知限制与 OPEN（不得计为 PASS）
- `TODO-2104-06`（OPEN）：真实公网三渠道 `verify:public -- --version 2.10.5` 待发版后由发布门闭环。
- `TODO-2104-07`（OPEN，Track B/P2）：版本徽标/升级入口人工验收延期至下一版。
- 1 条 `pickLatestTarball` 符号链接 skip（当前账户无权限，不提权不计 PASS）；`check-text` 487 WARN 历史基线。
- GUI/UX/a11y 人工 8 项烟测 `PENDING`；独立安全审查（外部/内部）`NOT_RUN`；`rootcause-dsh-rescue-start-*.log` 按 LR-05 排除。

## 5. 下一步
- 独立 tester 对本纯文档提交复跑最终 `npm run gate`（含共享盘检查）并记录于外置状态卡 → 交用户转交 GitHub 发布门（仍待用户明确最终发布授权）。
