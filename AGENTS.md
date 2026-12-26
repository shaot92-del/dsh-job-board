# 项目守则（Maintenance-Only / Org-L+）

## 1. 新对话 / 上下文压缩冷启动必做
任何新开会话或经历上下文压缩后，动手前**必须**依次完成：
1. 通读本文件与 `docs/HANDOFF.md`（获取当前最新基线、在途 PR 与未闭环待办），并核对当前工作树路径、`git status --short` 与 `HEAD` 是否基于最新 `origin/main`；
2. 按需查阅三份权威文档：
   - 维护与机械门禁：`docs/maintenance-rules.md`（L0–L3 分级、冻结边界、`MR-01`～`MR-10`）
   - 发布作业指导：`docs/release-work-instruction.md`（含 §6.6 sidecar 新老划断与外部锚点）
   - 发布审阅入口：`docs/templates/release-status-card.md`（≤80 行单页状态卡）

## 2. 角色与硬边界（不可越权）
- **人类负责人**：唯一自然人决策者；范围裁定、例外/风险接受、门禁脚本变更批准（LR-11），以及**唯一不可逆发布授权人**（合并 `main`、打 tag、建 Release、npm publish，AI 不可代签）。
- **AI Lead（本地主对话）**：拆解任务、调度子代理、核对状态卡与证据、维护本地文档与 `docs/HANDOFF.md`；**不直接写产品源码/单测、不亲自跑全量测试套件、不执行任何 GitHub 远端操作（不 fetch/push/建 PR/建 Release）**。
- **coder（按需子代理）**：在授权范围内改代码与单测；不得改门禁脚本/断言迁就实现，不得执行发布。
- **tester（按需独立会话）**：必须与 coder **分会话执行**；负责跑门禁与测试、留存原始日志、如实报告 exit code 与 WARN/SKIP/BLOCKED/挂起实数，**发现问题只报告、不私自改代码凑绿**。
- **GitHub 发布门对话**：专责全部 GitHub 远端操作（`git fetch`、`push`、建 PR；人类明确授权后执行 tag、GitHub Release 正文写入外部对照锚点、`npm publish`）。
- **变更请求合并入口（DSH Forge）**：PR 通过发布门复核且 CI 全绿后，优先由**人类负责人**在 DSH 右侧「变更请求」（或左侧「代码评审」）面板直接点击合并；该面板通过本机已登录的 `gh` CLI 调用 GitHub API，是真实远端合并，默认不再要求人类跳转 GitHub 浏览器。GitHub 发布门对话只在人类当次明确授权时方可代为执行合并（如 `gh pr merge`），不自行合并、不自动打 tag/Release/publish；合并后由发布门 `git fetch` 同步 `origin/main`，核对 merge commit、tree 与主分支 CI。

## 3. 门禁、审计与反假绿底线
1. **改/验分离与代码审计**：涉及源码或门禁变更提交前，需经安全审计与代码审查（无未决 P0/P1 项）；审核遵循 `docs/review/auditor-protocol.md`。每 3 个维护版本、任意 L2 高危改动或公开发布前，另起独立会话做全量审计。
2. **不造假绿**：`WARN / SKIP / BLOCKED / INCOMPLETE / NOT_RUN` 一律不得计为 PASS；任何 `exit 0` 都必须附带实数汇报（含 `check-text` 与 `check-deploy-defaults` 历史 WARN 总数）。
3. **P2 与紧急修复**：P2 可带病发布，但必须登记在状态卡「未闭环/例外项台账」或 `CHANGELOG.md`；紧急修复可缩小审计范围（仅审本次 diff），但不得跳过审计与人类授权。
4. **明确不做（防过度治理）**：日常维护期不拆双门、不建本地 Hash Chain、不建常设评审委员会与多余脚本；除非并发 AI 代理 ≥3、年发布 ≥12 次或有外部合规审计，否则保持本轻量基线。

## 4. 交接与规则剪枝纪律（日落习惯）
1. **动态交接**：每次阶段收尾或上下文接近上限时，由 AI Lead 覆写更新 `docs/HANDOFF.md`（≤40 行，仅留当前状态，不写流水账、不写入本机绝对路径与凭据）。
2. **规则剪枝**：防规则只增不减——每新增 1 条治理条款或每完成 1 次正式发版，须顺手删减或合并至少 1 条过时条款；守住硬上限 `AGENTS.md` ≤50 行、`docs/HANDOFF.md` ≤40 行、`release-status-card.md` ≤80 行。
