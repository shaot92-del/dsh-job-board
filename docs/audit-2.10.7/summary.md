# v2.10.7 审计留档与证据汇总（含人类提前书面批准豁免）

> **性质：2027-01-01 发版准备留档。** 人类维护者本人（唯一发布审批人）已提前书面批准 `counterproof/release-waiver.json`（`approval_ref=human-approval-20270101-v2107-waiver`，用户消息 `m07004`，`approved_at=2027-01-01T17:58:56+08:00`）。`counterproof/summary.json` 顶层 `verdict=PASS` 仅在 waiver 机制下由 `scripts/check-release-audit.mjs --strict` 输出 **`PASS_WITH_WAIVER`**；D1–D8 如实保持 `BLOCKED` / `NOT_RUN`、不计真机 PASS（`freshly_executed=0`、`carried_over=8`、`waived_rows=D1–D8`）。D9–D12、A1 未纳入本次豁免且保持 `NOT_RUN`。本结论不是无豁免 PASS，不是 D1–D8 真机 PASS，也不是发布授权（`release_authorization_status=NOT_GRANTED`）。

## 1. 身份、时点与总结论

| 项 | 值 |
|---|---|
| 版本 / 候选分支 | `2.10.7` / `release/v2.10.7`（基于本地 main `fc30565f7f4c728b06dff0403f0736da54d6b5d3` 的本地候选提交；未 push、未 tag、未发布） |
| 留档角色 | v2.10.7 发版准备 coder 子代理（DeepSeek 本地 coder，不是 Agy 单飞）：整理已合并 PR #34 事实、版本/文档同步与人类书面豁免留档；不是独立 tester、独立审计员、安全审查员或人类签收人 |
| 留档时点 | 2027-01-01（Asia/Shanghai） |
| 反证顶层 verdict | `PASS`（仅在 waiver 机制下）：`freshly_executed=0`、`carried_over=8`、`not_release_authorization=true`、`release_authorized=false`；严格门禁输出 `PASS_WITH_WAIVER` |
| 豁免凭据 | `counterproof/release-waiver.json`：`approver=人类维护者本人`、`approved_at=2027-01-01T17:58:56+08:00`、`approval_ref=human-approval-20270101-v2107-waiver`、`approved_by_user_message=m07004`、`waived_rows=D1..D8` |
| D1–D8 行判定 | PASS 0 / FAIL 0 / BLOCKED 8（均未真机执行，`status=NOT_RUN`，经人类维护者本人提前书面批准豁免，不计真机 PASS） |
| D9–D12、A1 | NOT_RUN（5 项），未纳入本次 D1–D8 豁免，不计 PASS |
| DSH 0.4.0 真机在线派工 E2E / D3–D6 | `PENDING`：待 v2.10.7 发布并升级从机后立即真机复测闭环；本轮不伪造真机新执行 |
| 真机 GUI | 本轮无新 GUI 改动、无新增真实 GUI 人工验收记录（`PENDING`）；v2.10.6 Track B GUI 人工验收为上一版人类实测结论，不冒充本轮新测 |
| 发布授权 / 动作 | 发布授权状态 `NOT_GRANTED`；本留档不含也不授权 push、tag、GitHub Release 或 `npm publish` |

## 2. 本轮范围与已合并事实（PR #34）

| PR / 合并 | 改动与事实 | 验证口径 |
|---|---|---|
| PR #34 / merge `fc30565f7f4c728b06dff0403f0736da54d6b5d3`（commit `54bcd96` + `cd50171`） | 基线 main 即该 merge commit（父为 v2.10.6 发布 `3bdab77`）。`lib/worker/agent-runner.js`（+129 行级改动）：DSH 0.4.0+ 优先走 `ctx.agents.create(...)`，保留 DSH 0.3.x `ctx.agentLoop.createAgent(ctx, options)` 回退；`agents` / `agentLoop` / `agentPresets` / `sessions` 服务每次调用现查（动态获取，不缓存晚注册的 `null`）；0.4.0 路径经 `ctx.agentPresets.resolve/mount` 在创建前落实 worker preset，取消带 `cause`（`cancel({ kind: 'user' })`），旧版保持无参；`agent/error` 的 `{ agent, turn, step, error }` 载荷归因到对应会话，报 `agent-error` 不伪装 `done`。`lib/index.js`（+9 行级）：worker 会话不再把 `board_*` 写工具注册进 own 层（DSH 0.4.0 `tools.restrict({ deny })` 只过滤继承层），由 worker 侧 `WORKER_SESSION_DENY` 遮掉写/控制工具；操作员/主会话 own 层注册不受影响。`lib/worker/index.js`：`agent/created` 处理在缺少 `actx`/`actx.tools`、`tools.restrict` 不可用或返回非函数、preset 未配置/解析失败（`agent-preset-required` / `agent-preset-unavailable`）或非预期内部错误时，标记限制失效、尽力取消并以 `WORKER_TOOL_RESTRICT_FAILED` 抛错否决创建（fail-closed）。 | 新增 `test/worker/agent-host-dsh040.test.mjs`（602 行），扩展 `test/worker/index.test.mjs`、`test/worker/agent-runner.test.mjs`，`test/required-cases.json` 登记 DSH040-01～DSH040-10。据 PR #34 阶段独立 tester 复验记录：1150 tests / 1146 pass / 4 skip（预期/环境 skip 不计 PASS）；该数字是 PR #34 合并前阶段结果，**不是** v2.10.7 最终候选 HEAD 的默认档 `npm run gate` 整链结果。最终整链由独立 Agy Orchestrator tester 实跑，结果见外部发布交接单，本留档不编造最终输出。 |

本轮发版准备同时同步 6 处版本常量（`package.json`、`lib/worker/version.js`、`lib/client.js`、`CHANGELOG.md` 顶部、`tools/board_server.py`、`lib/solo-board.mjs` 回退）与当前文档版本基线/安装示例至 `2.10.7`；除版本常量与文档外不改产品逻辑。

## 3. 人类签收（真机 GUI）

- **本轮无新增签收**：v2.10.7 无新 GUI 改动，本轮未进行新的真实 DSH GUI 人工验收；`counterproof/summary.json` 的 `human_signoffs.track_b_gui_real_dsh_0_4_0` 据实记为 `status=PENDING`、`signed_off=false`。
- **上一版事实（不冒充本轮新测）**：v2.10.6 的 Track B（`TODO-2104-07`）真实 DSH 0.4.0 GUI 人工验收由人类维护者本人于 2026-12-29 实测 PASS 并签收（检查更新本地反馈闭环与原生插件详情跳转均正常），见 `docs/audit-2.10.6/summary.md`；该结论只覆盖 v2.10.6 的 Track B UX 验收，不代表 v2.10.7 新测，也不替代 D1–D8 真机矩阵或 DSH 0.4.0 真机在线派工 E2E。

## 4. D1–D8 多机真机矩阵与扩展项

| 行 | 隔离角色 / 模式 / 路由模型 | 原始终态与记录摘要 | 行判定 | 备注 |
|---|---|---|---|---|
| D1 | host / exec / 无模型 | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；单测/smoke 不替代；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D2 | worker-1 / exec / 无模型 | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；单测/smoke 不替代；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D3 | worker-1 / agent / 空（auto） | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；DSH 0.4.0 真机在线派工 E2E / D3–D6 当前 PENDING，待发布升级从机后立即实测闭环；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D4 | worker-1 / agent / 本机清单内模型 | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；DSH 0.4.0 真机在线派工 E2E / D3–D6 当前 PENDING，待发布升级从机后立即实测闭环；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D5 | worker-1 / agent / 云模型 | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；DSH 0.4.0 真机在线派工 E2E / D3–D6 当前 PENDING，待发布升级从机后立即实测闭环；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D6 | worker-3 / agent / 云模型 | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；DSH 0.4.0 真机在线派工 E2E / D3–D6 当前 PENDING，待发布升级从机后立即实测闭环；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D7 | 任意 / agent / 不存在的模型 | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；单测/smoke 不替代；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |
| D8 | 任意 / maint / version | 未执行 | BLOCKED | v2.10.7 多机真机矩阵未执行；单测/smoke 不替代；经人类维护者本人提前书面批准豁免（`human-approval-20270101-v2107-waiver`）；保持 NOT_RUN，不计真机 PASS。 |

扩展项：`D9`–`D12`（故障/恢复/升级回滚真机演练）与 `A1`（真实 App 联调）均为 `NOT_RUN`、不计 PASS，且**未纳入本次豁免**；`release-waiver.json` 的 `waived_rows` 仅列 D1–D8，并在 `extended_items_not_waived` 与 `scope_note` 中明确排除这 5 项。

## 5. 豁免字段、理由与反假绿口径

- `release-waiver.json`：`version=2.10.7`；`waived_rows=["D1","D2","D3","D4","D5","D6","D7","D8"]`（非空、无重复、仅 D1..D8）；`approver=人类维护者本人`；`approved_at=2027-01-01T17:58:56+08:00`；`approval_ref=human-approval-20270101-v2107-waiver`；`approved_by_user_message=m07004`；`scope_note` 明确仅覆盖 D1–D8、D9–D12/A1 不适用、任何 P0/P1 不豁免。
- **豁免理由（如实）**：v2.10.7 是 DSH 0.4.0 `ctx.agents.create` 兼容发版（适配 DSH 0.4.0 agents API，保留 DSH 0.3.x `agentLoop.createAgent` 回退，并做 worker 工具限制 fail-closed 安全加固）；DSH 0.4.0 真机在线派工 E2E 与 D3–D6 当前为 `PENDING`，待 v2.10.7 发布并升级从机后立即真机复测闭环；本轮不伪造真机新执行，人类维护者本人作为唯一发布审批人提前书面批准豁免 D1–D8 多机真机矩阵。豁免不声称已完成多机真机，不伪造 `freshly_executed`，不计真机 PASS。
- `counterproof/summary.json`：`version=2.10.7`；`verdict=PASS`（脚本硬性 schema，严格模式结合 waiver 输出 `PASS_WITH_WAIVER`）；`freshly_executed=0`、`carried_over=8`（与 `waived_rows` 数相等）；`d_matrix` 8 行均为 `verdict=BLOCKED`、`status=NOT_RUN`、`fresh_for=""`；`not_release_authorization=true`、`release_authorized=false`、`release_authorization_status=NOT_GRANTED`。
- 本豁免仅绑定 v2.10.7，不静默继承 v2.10.6 的任何审批、数字或结论；未复制旧版 `ZERO_INCOMPATIBILITY`、Track B PASS 或任何测试计数为新版本真机证据。`PASS_WITH_WAIVER` ≠ 无豁免 PASS，≠ D1–D8 真机 PASS，≠ DSH 0.4.0 真机在线派工 E2E PASS，≠ 发布授权。

## 6. 验证范围、未决项与下一步

- **定向自检**：发版准备 coder 实跑并外置保存 `check-maintenance-rules`、`check-release-audit --strict`、安装清单相关定向单测、`git diff --check` 的原始输出（见 `<V2107_RELEASE_EVIDENCE>` 下日志与 `coder-release-prep-report.md`）；不预写整链结果，不把定向自检之和称为默认档 `npm run gate`。
- **最终整链待跑**：`npm run gate` 默认档对最终候选 HEAD 的结果留待独立 Agy Orchestrator tester 实跑并写入外部状态卡/发布门交接单；本文不预写、不宣称该整链已通过。PR #34 阶段独立 tester 的 1150 tests / 1146 pass / 4 skip 仅作该阶段记录，不等同于最终默认档门禁。
- **DSH 0.4.0 真机项 `PENDING`**：真机在线派工 E2E 与 D3–D6 尚未在真机执行；D1–D8 本版按上述书面 waiver 豁免；D9–D12、A1 未豁免且保持 `NOT_RUN`。这些项均不计 PASS、不声称已闭环。
- **历史保留项（不计 PASS）**：`check-text` 历史基线 WARN、deploy 历史 WARN 保留、默认档 `npm test` 的预期/环境 skip（含 `pickLatestTarball` 符号链接 skip）均不计 PASS，实数以 tester 原始日志为准。
- **发布后闭环**：`npm run verify:public` 需正式发版后由发布门执行；v2.10.7 发布并升级从机后立即进行 DSH 0.4.0 真机在线派工 E2E / D3–D6 真机复测闭环。
- **安全/兼容声明边界**：本留档仅汇总已合并 PR #34 事实、版本/文档同步与人类书面豁免，不声称完成独立安全审计、DSH 0.4.0 全量真机兼容验收或跨机真机验收；共享盘、运行中生产 `board_server.py`/state、profile 安装副本本轮均未改动。
- **下一步**：独立 Agy Orchestrator tester 整链终验 → 外部状态卡/发布门交接单 → 等人类最终明确发布授权（`NOT_GRANTED` 期间不 push、不打 tag、不发布）。
