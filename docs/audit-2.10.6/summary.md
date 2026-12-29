# v2.10.6 审计留档与证据汇总（含人工批准豁免）

> **性质：2026-12-29 发版准备留档。** 人类维护者本人已书面批准 `counterproof/release-waiver.json`（`approval_ref=human-approval-20261229-v2106-waiver`，用户消息 `m05436`）。`counterproof/summary.json` 顶层 `verdict=PASS` 仅在 waiver 机制下由 `scripts/check-release-audit.mjs --strict` 输出 **`PASS_WITH_WAIVER`**；D1–D8 如实保持 `BLOCKED` / `NOT_RUN`、不计真机 PASS（`freshly_executed=0`、`carried_over=8`、`waived_rows=D1–D8`）。D9–D12、A1 未纳入本次豁免且保持 `NOT_RUN`。本结论不是无豁免 PASS，不是 D1–D8 真机 PASS，也不是发布授权（`release_authorization_status=NOT_GRANTED`）。

## 1. 身份、时点与总结论

| 项 | 值 |
|---|---|
| 版本 / 候选分支 | `2.10.6` / `release/v2.10.6`（基于本地 main `da6c1b3380bda3089fbffa42093ef46949ed171f` 的本地候选提交；未 push、未 tag、未发布） |
| 留档角色 | v2.10.6 发版准备 coder 子代理：整理既有合并事实与人类签收/豁免留档；不是独立审计员、安全审查员或人类签收人 |
| 留档时点 | 2026-12-29（Asia/Shanghai） |
| 反证顶层 verdict | `PASS`（仅在 waiver 机制下）：`freshly_executed=0`、`carried_over=8`、`not_release_authorization=true`、`release_authorized=false`；严格门禁输出 `PASS_WITH_WAIVER` |
| 豁免凭据 | `counterproof/release-waiver.json`：`approver=人类维护者本人`、`approved_at=2026-12-29T20:16:05+08:00`、`approval_ref=human-approval-20261229-v2106-waiver`、`approved_by_user_message=m05436`、`waived_rows=D1..D8` |
| D1–D8 行判定 | PASS 0 / FAIL 0 / BLOCKED 8（均未真机执行，`status=NOT_RUN`，经人类维护者本人书面批准豁免，不计真机 PASS） |
| D9–D12、A1 | NOT_RUN（5 项），未纳入本次 D1–D8 豁免，不计 PASS |
| Track B GUI 人工验收 | 人类维护者本人 2026-12-29 实测 PASS 并签收；`TODO-2104-07` 关闭/已验收；仅覆盖该 Track B UX 验收 |
| 发布授权 / 动作 | 发布授权状态 `NOT_GRANTED`；本留档不含也不授权 push、tag、GitHub Release 或 `npm publish` |

## 2. 本轮范围与已合并事实（PR #29–#32）

| PR / 合并 | 改动与事实 | 验证口径 |
|---|---|---|
| PR #29 / merge `5f6c8dc`（commit `6ac25f5`） | 仅 `test/worker/doctor-rescue.test.mjs`（+20/−6）。`B1D-RESCUE-02` 并发 3 路 doctor 子场景由固定 120ms 睡眠与 20ms interval 的拍数竞速改为事件驱动等待真实跑满 `REQUIRED_EVENT_LOOP_TICKS=3` 拍，`finally` 清理 ticker，保留单飞去重/超时/缓存断言；`B1D-RESCUE-HEAVY` 仅 heavy 档，真实 pwsh 冷启动查询超时上限 5000ms→20000ms，仍要求真实退出并落入「未布置」分类。 | 测试时序稳定性修改，不改产品逻辑；最终候选整链由独立 tester 复跑。 |
| PR #30 / merge `273b304`（commit `1213eec`） | 合并 diff 仅 `docs/HANDOFF.md`（+17/−21）：将 v2.10.5 发布事实、GitHub Packages 第二渠道与可见性待办、`verify:public` 未完全闭环及下一阶段任务整理为当前快照。**该合并 diff 未改 `AGENTS.md`。** | 纯治理文档修改，无产品逻辑变更。 |
| PR #31 / merge `eb7cc24`（commit `d231c28`） | `tools/board_server.py` 的 `do_claim`、`do_create` 在 `with STATE_LOCK:` 内写入前调用 `_canon_machine(machine)`（+7 行），复用已有规范键/别名，修复大小写变体导致任务 `machine`/`owner` 与事件重复或与机器表不一致；未登记机器保留原名，`task_id` 原样，响应/错误码/权限/票据/lease/fencing 不变；历史 `state.json` 不迁移。`test/worker/machine-map.test.mjs` 新增 5 条行为回归（+203 行）。 | 独立 tester 定向验证 PASS（`machine-map` 16/16、默认档全量 exit 0 且 4 条预期/环境 skip 不计 PASS）；最终整链仍由 tester 对最终 HEAD 复跑。 |
| PR #32 / merge `da6c1b3`（commit `126796d`） | Track B `TODO-2104-07`：`lib/client.js` 版本徽标自检本地反馈闭环（自检中/已自检·本地时间/离线失败可重试、在途抑制、旧响应不覆盖、`aria-busy`/`role=status`、减少动效）＋升级指引在宿主提供 `pluginNavigation.openBundle` 时可选显示「打开原生插件详情」；同步 README、ADR-004、UI 指南；CU-05～CU-08 假 DOM 回归与既有 CU-04 无头布局。 | 自动测试仅有限证据；真实 DSH 0.4.0 GUI 人工验收由人类维护者本人 2026-12-29 实测 PASS 并签收（见 §3）。 |

## 3. 人类签收（Track B 真实 GUI 人工验收）

- **签收人**：人类维护者本人（唯一发布审批人）。
- **时间**：2026-12-29（Asia/Shanghai）。
- **对象与结论**：PR #32（Track B `TODO-2104-07`）的真实 DSH 0.4.0 GUI 人工验收 **PASS 并签收**：检查更新的本地反馈闭环与原生插件详情跳转均正常。
- **据实状态**：`TODO-2104-07` 标记关闭/已验收；`counterproof/summary.json` 的 `human_signoffs.track_b_gui_real_dsh_0_4_0` 记录 `status=PASS`、`signed_off=true`、`signed_off_by=人类维护者本人`。
- **边界**：自动测试（假 DOM、无头布局）仍只作有限证据；本签收只覆盖所列 Track B GUI 验收，不替代、不扩展为 D1–D8 多机真机矩阵 PASS，也不等于发布授权。

## 4. D1–D8 多机真机矩阵与扩展项

| 行 | 隔离角色 / 模式 / 路由模型 | 原始终态与记录摘要 | 行判定 | 备注 |
|---|---|---|---|---|
| D1 | host / exec / 无模型 | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D2 | worker-1 / exec / 无模型 | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D3 | worker-1 / agent / 空（auto） | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D4 | worker-1 / agent / 本机清单内模型 | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D5 | worker-1 / agent / 云模型 | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D6 | worker-3 / agent / 云模型 | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D7 | 任意 / agent / 不存在的模型 | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D8 | 任意 / maint / version | 未执行 | BLOCKED | v2.10.6 多机真机矩阵未执行；单测/smoke/GUI 人工签收不替代；经人类维护者本人 2026-12-29 书面批准豁免（`human-approval-20261229-v2106-waiver`）；保持 NOT_RUN，不计真机 PASS。 |

扩展项：`D9`–`D12`（故障/恢复/升级回滚真机演练）与 `A1`（真实 App 联调）均为 `NOT_RUN`、不计 PASS，且**未纳入本次豁免**；`release-waiver.json` 的 `waived_rows` 仅列 D1–D8，并在 `extended_items_not_waived` 与 `scope_note` 中明确排除这 5 项。

## 5. 豁免字段、理由与反假绿口径

- `release-waiver.json`：`version=2.10.6`；`waived_rows=["D1","D2","D3","D4","D5","D6","D7","D8"]`（非空、无重复、仅 D1..D8）；`approver=人类维护者本人`；`approved_at=2026-12-29T20:16:05+08:00`；`approval_ref=human-approval-20261229-v2106-waiver`；`approved_by_user_message=m05436`；`scope_note` 明确仅覆盖 D1–D8。
- **豁免理由（如实）**：v2.10.6 为维护/Track B 版本；Track B 真实 DSH 0.4.0 GUI 人工验收已由人类维护者本人 2026-12-29 实测 PASS 并签收（检查更新本地反馈闭环＋原生插件详情跳转均正常）；批准豁免 D1–D8 多机真机矩阵。豁免不声称已完成多机真机，不伪造 `freshly_executed`，不计真机 PASS。
- `counterproof/summary.json`：`version=2.10.6`；`verdict=PASS`（脚本硬性 schema，严格模式结合 waiver 输出 `PASS_WITH_WAIVER`）；`freshly_executed=0`、`carried_over=8`（与 `waived_rows` 数相等）；`d_matrix` 8 行均为 `verdict=BLOCKED`、`status=NOT_RUN`、`fresh_for=""`；`not_release_authorization=true`、`release_authorized=false`、`release_authorization_status=NOT_GRANTED`。
- 本豁免不静默继承 v2.10.5 的任何审批、数字或结论；未复制旧版 `ZERO_INCOMPATIBILITY` 或 heavy 测试计数。`PASS_WITH_WAIVER` ≠ 无豁免 PASS，≠ D1–D8 真机 PASS，≠ 发布授权。

## 6. 验证范围、未决项与下一步

- **定向自检**：发版准备 coder 仅实跑并外置保存 `check-maintenance-rules`、`check-release-audit --strict`、`check-text --require-git`、`git diff --check` 的原始输出（见 `<V2106_RELEASE_EVIDENCE>/coder-prep-checks.log` 与 `coder-release-prep-report.md`），不预写整链结果。
- **最终整链待跑**：`npm run gate` 默认档最终候选 HEAD 的结果留待独立 Agy Orchestrator tester 实跑并写入外部状态卡/发布门交接单；本文不预写、不宣称该整链已通过。
- **历史保留项（不计 PASS）**：`check-text` 历史基线约 487 条 WARN（实数以本次原始日志为准，不清零、不声称清零）；deploy 历史 WARN 保留；默认档 `npm test` 预期 4 条 skip（3 条 heavy 开关 + 1 条 `pickLatestTarball` 符号链接权限 skip），skip 不计 PASS。
- **发布后闭环**：`npm run verify:public` 需正式发版后由发布门执行；GitHub Packages private 可见性与自动镜像链路待实测验证。
- **安全/兼容声明边界**：本留档仅汇总本轮已合并事实与人类签收/豁免，不声称完成独立安全审计、DSH 0.4.0 全量兼容专项审计或跨机真机验收；D9–D12、A1、真实多机 D1–D8 均未执行。
- **下一步**：独立 Agy Orchestrator tester 整链复验 → 外部状态卡/发布门交接单 → 等用户最终明确发布授权（`NOT_GRANTED` 期间不 push、不打 tag、不发布）。
