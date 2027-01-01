# 当前交接状态（仅保留最新快照，≤40 行）

> 更新时间：2027-01-01 | 更新人：v2.10.7 发版准备 coder（DeepSeek 本地子代理，不是 Agy 单飞）
> 规则：只写当前真实状态，每次阶段收尾直接覆写；禁止写入本机绝对路径、账号名、主机名或凭据。

## 1. 当前基线与发布候选
- 本地 `main`：`fc30565f7f4c728b06dff0403f0736da54d6b5d3`（含已合并 PR #34）。
- 发布候选分支 `release/v2.10.7` 在隔离 worktree 准备：仅本地提交，未 push、未 tag、未发布；实际候选 SHA 以施工回执与外部证据中的提交记录为准。
- 版本：`2.10.7`（6 处版本常量 + 当前文档版本基线/安装示例同步）。

## 2. DSH 0.4.0 适配内容（PR #34）
- DSH 0.4.0+ 优先走 `ctx.agents.create`，保留 DSH 0.3.x `ctx.agentLoop.createAgent` 回退；`agents` / `agentLoop` / `agentPresets` / `sessions` 服务动态获取（每次调用现查，不缓存晚注册的 null）；0.4.0 路径经 `ctx.agentPresets.resolve/mount` 落实 worker preset，取消带 `cause`；运行期 `agent/error` 载荷归因到对应会话。
- 安全加固：worker 会话不把 `board_*` 写工具注册进 own 层（DSH 0.4.0 `tools.restrict` 只过滤继承层），由 `WORKER_SESSION_DENY` 遮掉写/控制工具；限制无法确认生效时以 `WORKER_TOOL_RESTRICT_FAILED` 否决创建（fail-closed）。
- 回归：`test/worker/agent-host-dsh040.test.mjs`（DSH040-01～DSH040-10）与 `test/worker/index.test.mjs` 扩展；PR #34 阶段独立 tester 记录为 1150 tests / 1146 pass / 4 skip（skip 不计 PASS），非最终默认档整链结果。

## 3. 验证口径与豁免
- 独立 Agy Orchestrator tester 对最终候选 HEAD 的默认档整链复验：待终验，结果以外部状态卡/发布交接单为准，本文件不预写。
- v2.10.7 已获人类维护者本人提前书面批准签署 `docs/audit-2.10.7/counterproof/release-waiver.json`：仅豁免 D1–D8 多机真机矩阵，`approval_ref=human-approval-20270101-v2107-waiver`，`approved_at=2027-01-01T17:58:56+08:00`。
- 豁免理由：v2.10.7 是 DSH 0.4.0 `ctx.agents.create` 兼容发版；DSH 0.4.0 真机在线派工 E2E / D3–D6 当前 `PENDING`，待 v2.10.7 发布并升级从机后立即真机复测闭环；本轮不伪造真机新执行（`freshly_executed=0`、`carried_over=8`）。
- D1–D8 保持 `NOT_RUN` / `BLOCKED`，不计真机 PASS；D9–D12、A1 未纳入豁免且保持 `NOT_RUN`；任何 P0/P1 不豁免。`PASS_WITH_WAIVER` ≠ 无豁免 PASS / ≠ 真机 PASS / ≠ 发布授权。
- 真机 GUI：本轮无新 GUI 改动；v2.10.6 Track B GUI 人工验收为上一版人类实测结论，不冒充本轮新测。

## 4. 边界与下一步
- 发布授权 `NOT_GRANTED`：本准备不授权发布，不 push、不打 tag、不 publish、不做 GitHub 远端操作；待人类最终发布授权。
- 共享盘、运行中生产 `board_server.py` / state、profile 安装副本本轮均未改动。
- 下一步：独立 tester 终验 → 外部发布交接单 → 人类最终发布授权 → 发布并升级从机后立即做 DSH 0.4.0 真机在线派工 E2E / D3–D6 复测闭环。
