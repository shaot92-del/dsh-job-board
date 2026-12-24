# v2.10.4 阶段 B D1–D8 门禁口径澄清说明（acceptance-clarification）

- 角色：原始独立 tester（`real-acceptance-v2`）
- 时间：2026-12-24（Asia/Shanghai）
- 对象版本：`2.10.4`（`eb4e77f07b260c315a5cefe131baec386d7ab9df`）
- **原件未改动声明**：本文件仅为外部补充说明；未修改 `fresh-evidence.json`、`tester-report.md`、`raw/**` 及任何仓库/冻结树/tarball 文件。未重跑任务，未启动进程，未执行发布动作。

---

## 1. D5 / D6 是否满足 WI §5.2 的「或可操作 blocked」分支？

**结论：满足（行级契约验收符合度 = `PASS`）。但「云模型推理是否真实执行」必须分开表述，实测为 `false`。**

依据 `docs/release-work-instruction.md` §5.2（第 141–142 行）原文：

| # | 目标机 | mode | model | 期望 |
|---|---|---|---|---|
| D5 | worker-1 | agent | 云模型 | done 或 **可操作 blocked**（说缺 provider/登录），不许沉默 failed |
| D6 | worker-3 | agent | 同上 | 同上 |

对照真实任务终态证据（均来自 `raw/d-matrix-run.json` 与对应 `raw/D5/`、`raw/D6/`）：

- **D5**（`d5-2104-safe-worker1-agent-cloud-001`）：`status="blocked"`、`reason="agent-provider-auth-required"`、`budget=refunded:2/50`、`dur=72ms`、`note` 明确给出可操作提示：`Sign in to DeepSeek to use the account provider. The request destination must allow account authentication.`（非沉默 `failed`）
- **D6**（`d6-2104-safe-worker3-agent-cloud-001`）：`status="blocked"`、`reason="agent-provider-auth-required"`、`budget=refunded:0/50`、`dur=67ms`、`note` 明确给出可操作提示：`llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment`（非沉默 `failed`）

两个维度必须严格拆开记录，不得混同：

1. **WI §5.2 行级契约验收符合度（contract acceptance）**：
   - D5：`PASS`（命中「可操作 blocked」，指明缺登录，预算已退还，无沉默 failed）
   - D6：`PASS`（命中「可操作 blocked」，指明缺 `DEEPSEEK_API_KEY`，预算已退还，无沉默 failed）
   - 连同 D1/D2/D3/D4/D7/D8 全部命中各自期望（其中 D7 本身期望即为秒级 `blocked` 且含「不在在线清单」），D1–D8 契约符合度为 **`8/8`**。
2. **云模型推理是否真实执行**：
   - `cloud_inference_executed = false`。因隔离 profile 不携带真实 DeepSeek 账号登录或 `DEEPSEEK_API_KEY`，D5/D6 **均未完成真实云端推理**。不得把这两行写成「已验证云模型推理成功」。

---

## 2. 原 `fresh-evidence.json` 整体 `verdict: "BLOCKED"` 应如何解读？

**结论：把它解读为「D1–D8 契约验收未通过」是不准确的；它表达的是保守口径下的「未完成真实云推理 + 仍有其它范围/审计限制」。**

- 原 `fresh-evidence.json` 同时写入了：
  - `verdict: "BLOCKED"`
  - `contract_verdict: "PASS"`
  - `verdict_note`：明确说明 D5/D6 满足 WI §5.2 缺凭据时的可操作 `blocked`（非沉默 failed），但因未验证真实云推理，按最严格保守口径单行和整体标为 `BLOCKED`，以防下游在未披露限制的情况下将其误当成「全云推理实测 PASS」。
- 对 `docs/release-work-instruction.md` §5.2 第 148 行（`` `verdict=BLOCKED`/缺行不能作为通过 ``）与 §3 第 83 行（`counterproof/summary.json` 的 `verdict` 必须为 `PASS`；`summary.md` 允许有写明实质原因的 `BLOCKED` 行）的独立解释：
  - 第 148 行的禁止条款约束的是**作为整体审计结论的 `verdict=BLOCKED` 或缺失 D 行**（与 `scripts/check-release-audit.mjs:280` 机械校验一致）。
  - 它**不**否定 D5/D6 自身在第 141–142 行明确允许的「可操作 blocked」验收分支；同样，D7 的任务终态 `blocked` 也是期望通过态。
- **治理边界（非常重要）**：
  - 本说明**仅澄清 D1–D8 对 WI §5.2 条文的符合度**。
  - **是否将 `docs/audit-2.10.4/counterproof/summary.json` 的 `verdict` 置为 `PASS`**，仍须由 Lead / 独立审计员 / 用户裁定：
    - 若口径采纳 WI §5.2 原文「可操作 blocked」即满足 D5/D6 验收标准，则 D1–D8 层面具备 `acceptance_verdict = "PASS"`（同时必须显式披露 `cloud_inference_executed=false`、单机隔离拓扑、D9–D12/A1 `NOT_RUN`）；
    - 若发布/审计方要求**必须实跑真实云端推理**才能放行（不接受「可操作 blocked」分支），则门禁**继续阻断**，须在有授权真实云凭据的环境下补跑 D5/D6 或由用户书面豁免。
  - 本说明**不**构成发布授权，**不**替代独立安全/全量外审，**不**替代跨物理机验收或 D9–D12 / A1 验收。

---

## 3. 机读 Acceptance View（只读补充视图，原件不变）

```json
{
  "schema": "dsh-job-board.real-acceptance.acceptance-view/v1",
  "version": "2.10.4",
  "fresh_for": "2.10.4",
  "candidate_head": "eb4e77f07b260c315a5cefe131baec386d7ab9df",
  "source_evidence": {
    "fresh_evidence_json": "fresh-evidence.json",
    "fresh_evidence_sha256": "6624bfb6fc3b4f382e3a05d58261ad033be2f76977243e49a0c049ed7a122ba1",
    "tester_report_md": "tester-report.md",
    "tester_report_sha256": "78898b1f0e8223d1a398d955463435a7231b292f10508540d9696c8602a27024",
    "raw_d_matrix_run_json": "raw/d-matrix-run.json",
    "raw_d_matrix_run_sha256": "6423e22b39e8384f8f6ec1cd80557be564d9b9364e6327a33649cc4373be54c2",
    "original_evidence_unmodified": true
  },
  "original_fresh_evidence_verdict": "BLOCKED",
  "acceptance_verdict": "PASS",
  "contract_verdict": "PASS",
  "rows_criteria_met": "8/8",
  "freshly_executed": 8,
  "carried_over": 0,
  "cloud_inference_executed": false,
  "topology": "single physical machine isolated processes",
  "d9_d12_a1": "NOT_RUN",
  "maint_write_verbs_tested": false,
  "not_release_authorization": true,
  "rows": [
    { "id": "D1", "task_id": "d1-2104-safe-host-exec-001", "task_status": "done", "original_row_verdict": "PASS", "contract_acceptance": "PASS", "cloud_inference_executed": false },
    { "id": "D2", "task_id": "d2-2104-safe-worker1-exec-001", "task_status": "done", "original_row_verdict": "PASS", "contract_acceptance": "PASS", "cloud_inference_executed": false },
    { "id": "D3", "task_id": "d3-2104-safe-worker1-agent-auto-001", "task_status": "done", "original_row_verdict": "PASS", "contract_acceptance": "PASS", "cloud_inference_executed": false },
    { "id": "D4", "task_id": "d4-2104-safe-worker1-agent-local-001", "task_status": "done", "original_row_verdict": "PASS", "contract_acceptance": "PASS", "cloud_inference_executed": false },
    { "id": "D5", "task_id": "d5-2104-safe-worker1-agent-cloud-001", "task_status": "blocked", "original_row_verdict": "BLOCKED", "contract_acceptance": "PASS", "criterion_branch": "actionable-blocked (WI §5.2 line 141)", "reason": "agent-provider-auth-required", "cloud_inference_executed": false },
    { "id": "D6", "task_id": "d6-2104-safe-worker3-agent-cloud-001", "task_status": "blocked", "original_row_verdict": "BLOCKED", "contract_acceptance": "PASS", "criterion_branch": "actionable-blocked (WI §5.2 line 142)", "reason": "agent-provider-auth-required", "cloud_inference_executed": false },
    { "id": "D7", "task_id": "d7-2104-safe-worker1-agent-ghost-001", "task_status": "blocked", "original_row_verdict": "PASS", "contract_acceptance": "PASS", "criterion_branch": "expected-model-unknown-blocked (WI §5.2 line 143)", "reason": "agent-model-unknown", "cloud_inference_executed": false },
    { "id": "D8", "task_id": "d8-2104-safe-worker1-maint-version-001", "task_status": "done", "original_row_verdict": "PASS", "contract_acceptance": "PASS", "cloud_inference_executed": false }
  ],
  "caveat": "acceptance_verdict=PASS applies strictly to the WI §5.2 written criteria for D1-D8 on single-physical-machine isolated processes. It does NOT certify real cloud model inference, cross-machine execution, D9-D12, A1, independent audit completion, or release authorization."
}
```
