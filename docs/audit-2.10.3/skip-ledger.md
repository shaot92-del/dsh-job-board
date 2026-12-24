# Skip ledger — v2.10.3 @ 72e653a2c5c0

> skip 一律 **不计 PASS**。本轮 waivers=[]，没有申请或批准任何 gate assertion waiver；人类签收项 `gate_assertion_waiver` 仍为 PENDING。

| ID | 测试 / 步骤 | 位置 | Kind | 原因（72e653a 实测） | 计 PASS |
|---|---|---|---|---|---|
| SKIP-01 | 真机：用真 pwsh 跑一个脚本（有 pwsh 才跑） | `test/worker/exec-runner.test.mjs:304-305` | OPT_IN_HEAVY | DSH_HEAVY_EXEC_TESTS 未设为 1，默认 npm test 跳过。 | 否 |
| SKIP-02 | killTree：真实 Windows 超时杀掉整棵进程树（F-01 集成） | `test/worker/exec-runner.test.mjs:543-544` | OPT_IN_HEAVY | 同样受 DSH_HEAVY_EXEC_TESTS 门控，默认跳过。 | 否 |
| SKIP-03 | pickLatestTarball：拒绝符号链接，且错误不回显绝对路径 | `test/worker/host-pkgdir.test.mjs:62-67` | ENVIRONMENT_PERMISSION | 当前 Windows 账户无创建 symlink 权限（EPERM），环境跳过。 | 否 |
| SKIP-04 | dispatch-recovery-smoke（legacy harness） | `scripts/smoke-all.mjs SKIP 列表` | LEGACY_HARNESS | v1.2.0 时代旧 harness 长期漂移（说明载 47/91），显式 SKIP；不计 PASS。 | 否 |

- 汇总：unit skipped=3（前两条 heavy opt-in + 一条 symlink 权限），smoke skipped=1（legacy harness）；总 skip=4，均不计入任何通过计数。
- 运行计数仍如实写作：`tests 1035 / pass 1032 / fail 0 / cancelled 0 / skipped 3 / todo 0`；smoke `15 PASS / 1 SKIP`（脚本自身摘要 smoke-all: 15/15 passed 指可运行案例）。
- 替代覆盖说明：exec-heavy-smoke 在 smoke 集合中 PASS；symlink 负向用例受账户权限限制未运行，不等于该断言已通过；dispatch-recovery-smoke 仍是未验证/已知漂移 gap。均不得在对外材料中省略或改写成全绿。
- 机器可读版本见 `skip-ledger.json`。
