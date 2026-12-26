# 当前交接状态（仅保留最新快照，≤40 行）

> 更新时间：2026-12-27 | 更新人：AI Lead
> 规则：只写当前真实状态，每次阶段收尾直接覆写，不保留历史流水账；禁止写入本机绝对路径、账号名或凭据。

## 1. 最新主线基线
- 当前线上版本：`v2.10.4`（`Maintenance-Only`）
- 最新 `origin/main`：`65ff6a840250718e5186c1ac161e7d0d1361b592`
- 架构与门禁现状：`gate` 与 `prepublishOnly` 均已后移 `check-release-audit --strict`（MR-09 与 `GATE-ORDER` 守卫就绪）；`docs/templates/release-status-card.md` 与 `docs/release-work-instruction.md`（§6.6）均已落库。

## 2. 最近完成的架构收口 PR
- PR #14（`maintenance/gate-order-and-wi`）：门禁后移 + 角色口径对齐 + `GATE-ORDER` 守卫
- PR #15（`docs/status-card-and-release-anchor`）：新增 67 行发布状态卡模板 + sidecar 新老划断与外部锚点口径

## 3. 当前未闭环待办（Non-Green / 工程债）
- **【下轮 P0 最高优工程债】`TODO-GATEORDER-01`**：独立完整 `npm test` 曾出现 2 条既有 Python `board_server` 用例偶发失败（`ALLFIX-H05-2`、`I10R-01[python]`）及诊断复跑 `pairing-device-tokens.test.mjs` `SEC-01` 约 5 分钟挂起；日志留存于外部证据目录 `gate-order-wi-20261226/tester-evidence/`。
- **`check-text` 历史基线**：487 WARN（旧审计目录长行 JSON，未改脚本，状态卡如实报实数）。

## 4. 下一步第一件事
1. **下个维护轮次 P0**：优先单开分支排查并修复 `TODO-GATEORDER-01`，确保本地确定性测试既快又稳，杜绝长程任务挂起与“重跑赌绿”诱因；
2. 下一次 L1 正式发版时，启用 `docs/templates/release-status-card.md` 实战走完闭环，并按 `AGENTS.md` 第 4 节顺手对旧规则文档做一次剪枝。
