# 当前交接状态（仅保留最新快照，≤40 行）

> 更新时间：2026-12-29 | 更新人：Lead（v2.10.6 发版准备）
> 规则：只写当前真实状态，每次阶段收尾直接覆写；禁止写入本机绝对路径、账号名、主机名或凭据。

## 1. 当前基线与发布候选
- 本地 `main`：`da6c1b3380bda3089fbffa42093ef46949ed171f`（含已合并 PR #29–#32）。
- 发布候选分支 `release/v2.10.6` 在隔离 worktree 准备中：仅本地提交，未 push、未 tag、未发布；实际候选 SHA 以施工回执与外部证据中的提交记录为准。
- 已合并一句话：PR #29 doctor-rescue 并发/重负载测试时序稳定；PR #30 `docs/HANDOFF.md` 快照与治理同步（合并 diff 未改 `AGENTS.md`）；PR #31 BoardServer create/claim 机器名归一；PR #32 Track B 版本徽标自检反馈闭环 + 可选原生插件详情入口。
- v2.10.5 已发布事实保留：npmjs `@wfcj/dsh-job-board@2.10.5` 与 tag/GitHub Release 已建（非本轮主线）。

## 2. 人类签收与豁免
- 人类维护者本人 2026-12-29 已实测签收 Track B 真实 DSH 0.4.0 GUI 人工验收 PASS：检查更新本地反馈闭环与原生插件详情跳转均正常；自动测试仍只作有限证据。
- v2.10.6 已获书面批准签署 `docs/audit-2.10.6/counterproof/release-waiver.json`：豁免 D1–D8 多机真机矩阵，`approval_ref=human-approval-20261229-v2106-waiver`，`approved_at=2026-12-29T20:16:05+08:00`，用户消息 `m05436`。
- 豁免仅覆盖 D1–D8：如实登记 `freshly_executed=0`、`carried_over=8`，不伪造新执行、不计真机 PASS；D9–D12、A1 未纳入豁免且保持 `NOT_RUN`；`PASS_WITH_WAIVER` ≠ 无豁免 PASS / ≠ 真机 PASS / ≠ 发布授权。
- 发布授权仍需用户另行明确授予（`release_authorization_status=NOT_GRANTED`）；本轮不执行任何 GitHub 远端操作。

## 3. 未闭环与验证边界
- `npm run gate` 默认档最终 HEAD 整链结果待独立 Agy Orchestrator tester 实跑并写入外部状态卡；本文件不预写结果。
- 预期保留的历史告警/跳过均不计 PASS：`check-text` 487 WARN、deploy 历史 WARN、默认档 4 skip（3 heavy + 1 `pickLatestTarball` 符号链接 skip）；实际以 tester 原始日志为准。
- `verify:public` 需发版后由发布门闭环；GitHub Packages private 可见性与自动镜像链路待实测验证。
- D1–D8 多机真机矩阵未执行（经人类批准豁免）；Track B 人工签收与自动测试不得替代 D1–D8 真机 PASS。

## 4. 下一步
- 独立 Agy Orchestrator tester 对最终候选 HEAD 做整链复验 → 出状态卡/发布门交接单 → 等用户最终发布授权。
