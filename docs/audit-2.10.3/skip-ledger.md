# v2.10.3 `npm test` 3 个 skip 明细台账（LR-07）

- 适用候选：`6745e1d7aed0ca451ff3afc2540eca4b53c67704`（代码修复 `2e85333`）；`docs/audit-2.10.3/**` 归档不改变包指纹（70 文件 / 1,524,881 B / SHA-256 `E2C619ABA4E85260F4C5DCEE96CF3481BCF5F31D91579C2C6B3EE8B608B88DD7`）。
- 记录时间：2026-12-20T13:40:00+08:00；记录者：release-manager，按 Lead 转达的 tester 只读核查事实登记（不改测试/源码）。
- 运行口径：`npm test` = `node --test test/worker/*.test.mjs`（116 文件），**tests 1024 / pass 1021 / fail 0 / cancelled 0 / skipped 3 / todo 0**。本台账逐条说明 3 个 skip，**均不计 PASS、不计入 unit 通过数**。
- 性质：本台账是 LR-07 的说明/限制台账，**不是豁免**。`signoffs.json` 的 `gate_assertion_waiver` 仍为 `NOT_APPLICABLE`、`waiver_allowed_this_release=false`、`waivers=[]`；不改变用户签收语义。机器可读版本：`skip-ledger.json`（同目录）。
- 范围限制：仅记录这 3 个 skip 的名称/位置/条件/实跑观察/替代证据/覆盖缺口；不推出整体测试全量覆盖，也不宣称 Windows 与其它平台等价。

| skip_id | test_name | file_line | skip_kind / gate_or_env | observed_reason | run_scope | substitute_evidence | coverage_gap | owner | disposition | expiry | approved_by_or_PENDING |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **SKIP-01** | `真机：用真 pwsh 跑一个脚本（有 pwsh 才跑）` | `test/worker/exec-runner.test.mjs:304-305`（skip 判定 L305） | `OPT_IN_HEAVY`；`DSH_HEAVY_EXEC_TESTS=1` 才运行 | 默认 unit 运行未设置该开关，走 heavy 开关 skip；tester r6 观察到 `skipped=3` 之一 | `npm test` 的 unit 运行；不计入 unit PASS | `scripts/exec-heavy-smoke.mjs` 实跑（真实 pwsh 脚本）：tester 复跑 exit 0，tests 2 / pass 2 / skip 0，543ms；tester r6 smoke-all 15/15 PASS。替代证据与被 skip 的 unit 用例分别记账，不等于该 unit 用例 PASS | 默认 unit 中该用例未执行；替代 smoke 仅在其声明范围内提供真实 pwsh 脚本链路证据 | tester | `SUBSTITUTE_EVIDENCE_RECORDED_NOT_UNIT_PASS` | 2.10.4 review（重新核对开关/用例/替代证据） | `PENDING` |
| **SKIP-02** | `killTree：真实 Windows 超时杀掉整棵进程树（F-01 集成）` | `test/worker/exec-runner.test.mjs:543-544`（skip 判定 L544） | `OPT_IN_HEAVY`；`DSH_HEAVY_EXEC_TESTS=1` 才运行 | 默认 unit 运行未设置该开关，走 heavy 开关 skip；tester r6 观察到 `skipped=3` 之一 | `npm test` 的 unit 运行；不计入 unit PASS | `scripts/exec-heavy-smoke.mjs` 实跑通过：tester 复跑 exit 0，tests 2 / pass 2 / skip 0，其中该真实 Windows 用例 6576ms；tester r6 smoke-all 15/15 PASS。替代证据与被 skip 的 unit 用例分别记账，不等于该 unit 用例 PASS | 默认 unit 中该用例未执行；替代 smoke 提供真实 Windows 超时杀进程树链路实跑证据，不推出所有环境竞争已覆盖 | tester | `SUBSTITUTE_EVIDENCE_RECORDED_NOT_UNIT_PASS` | 2.10.4 review（重新核对开关/用例/替代证据） | `PENDING` |
| **SKIP-03** | `pickLatestTarball：拒绝符号链接，且错误不回显绝对路径` | `test/worker/host-pkgdir.test.mjs:62-67`（`fs.symlinkSync` L67 被拒后 skip；核心断言 L70，路径不回显 L71-72） | `ENV_PERMISSION`；当前 Windows 账户 `fs.symlinkSync(target, link, 'file')` 返回 `EPERM errno -4048`，无权限创建文件符号链接即 skip | 本机当前 Windows 账户无符号链接创建权限；tester r6 观察到 `skipped=3` 之一 | `npm test` 的 unit 运行（Windows 账户）；核心断言 L70 **本机未执行** | 截至本归档：**无其他运行时测试覆盖该符号链接拒绝分支的实跑证据**；不得写 PASS、不得称 POSIX 专属。若后续 Linux CI 的 `npm test` 实跑通过（待 CI 结果确认），可如实补充跨平台通过证据与命令/exit/计数/日志路径/commit，但仍保留 Windows 侧 skip 与未验证披露 | **COVERAGE_GAP / `UNVERIFIED_ON_WINDOWS_ACCOUNT`**：`pickLatestTarball` 拒绝符号链接的核心断言 L70 与路径不回显断言 L71-72 在本机账户未执行、无替代实跑覆盖；本版未验证面，不计 PASS | tester | `UNVERIFIED_ON_WINDOWS_ACCOUNT` | 待 Linux CI 实跑结果与 2.10.4 review（统一 skip 口径前持续披露） | `PENDING` |

## 备注

1. SKIP-01/02 的替代证据来自 `exec-heavy-smoke`（opt-in smoke），可追溯但不改变默认 `npm test` 里这两条被 skip 的事实；不得汇总为“unit 1024 全过”。
2. SKIP-03 与第 12 步既有 legacy smoke SKIP 不同源；本台账只登记 unit 的 3 个 skip，legacy smoke SKIP 见 §8/prepublishOnly 记录，同样不计 PASS。
3. 字段定义：`skip_id / test_name / file_line / skip_kind / gate_or_env / observed_reason / run_scope / substitute_evidence / coverage_gap / owner / disposition / expiry / approved_by_or_PENDING`；`approved_by_or_PENDING` 全部 `PENDING`（非豁免申请，不代用户批准，不改变 `waivers=[]`）。
4. 哈希与重算：本文件加入 `docs/audit-2.10.3/` 后按最终提交与证据目录 `release-manager-final/evidence-manifest.json` 重算；它是审计文档，不在 npm 包内，包 SHA-256 保持 `E2C619ABA4E85260F4C5DCEE96CF3481BCF5F31D91579C2C6B3EE8B608B88DD7`。
