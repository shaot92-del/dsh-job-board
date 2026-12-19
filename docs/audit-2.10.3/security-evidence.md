# v2.10.3 安全复核证据摘要（绑定代码候选 7e07ecd）

- 本文件只摘要独立 security-reviewer 的结论与本轮可核对的测试事实，不改写其报告原文，不替代 D1–D8，不宣称“全仓/证据目录零明文”。
- 审查人：security-reviewer（独立只读终审；只写 `release-evidence-2.10.3/integration/security-final/` 证据目录）。
- 前置报告：`release-evidence-2.10.3/integration/security-final/final-security-report.md`（task-34，审查基线 `777855a`、候选 `df8524c18d9ccd36f5564469e2f976852eb38918`）。
- 增量附录：`release-evidence-2.10.3/integration/security-final/final-security-addendum-7e07ecd.md`（增量范围 `df8524c..7e07ecd`，1 个提交；前置报告的结论原样保留，本文件仅登记增量与当前计数）。

## 1. 裁决与计数（截至 7e07ecd 增量复核）

| 维度 | 裁决 | 说明 |
|---|---|---|
| 总体裁决 | **FAIL** | 唯一阻断为 **P1-1 证据/隐私卫生**（证据目录含个人目录/私网地址形态的日志与 profile 备份副本；凭据字段值为 `<redacted>` 占位，非代码漏洞）。处置方为 release-hygiene，未在本档案关闭；无 waiver。 |
| 代码安全层 | **PASS_WITH_DEFERRED** | `7e07ecd` 未引入新的 P0/P1 代码问题；P2-1 已在该提交关闭；剩余 P2-2、P3-1、P3-2、P3-3 为非阻断/延期项。 |

当前未关闭计数：**P0 = 0，P1 = 1（证据隐私，非代码），P2 = 1，P3 = 3**。本轮关闭：P2-1（1 项）。

## 2. P2-1 关闭要点（7e07ecd）

- 根因（`df8524c` 时）：`lib/shell.js` 的 `readlinkTargetsUnc` 祖先链循环受固定深度上限限制，耗尽后跳出并返回“未发现/未查完即安全”，超过深度的祖先 symlink 路径可在 `realpathSync.native` 前 fail-open。
- 修复（`7e07ecd`）：`lib/shell.js` 增加盘符相对路径拒绝（`^[A-Za-z]:(?![\\/])`），祖先上限提升为 `MAX_ANCESTORS=4096` 并跟踪 `reachedRoot`/`followedLink`，遍历未完成且未到根时 fail-closed 拒绝；配套新增 `ALLFIX-H07-5` 回归用例并登记 `test/required-cases.json`。
- 独立复核：`addendum-7e07ecd/` 下定向测试 `node --test test/worker/v2103-allfix-regressions.test.mjs test/worker/clean-guards.test.mjs` exit 0、29/29 pass；全量 `npm test` exit 0（1013 tests / 1010 pass / 0 fail / 3 skipped / 0 todo，3 skip 未计 PASS）；`check-maintenance-rules` exit 0 10/10 项、tests=115 registered；`check-invariants` exit 0 8 项。
- tester r3 独立复验（另一套只读 mock 探针）：ALLFIX-H07 定向 5/5；`probes-shell-r2` 17/17；`probes-shell-r3` 23/23（`ancestor-UNC-depth-4096/4097/5000` 均 `ok=false, native=0`；4 种盘符相对链接目标与 4 种直接盘符相对输入均在 syscall 前拒绝；`hops-32-legal` 允许、`hops-33-deny` 拒绝）。以上均为 mock-fs 断言，不等于真实 OS/SMB 实测。

## 3. P1-1 阻断证据（未关闭，摘要）

审查报告记录的证据/problem 类型（本文件不复写原文中的路径或地址）：

- `integration/d1-host/`：存在含 `channelSecrets`/`token` 键的 profile 备份副本（两处值均为 `<redacted>` 占位，未发现原文凭据），以及含个人目录或私网地址形态的安装/重启日志。
- `integration/release/superseded-bd6fec4/npm-pack.log`：个人目录形态路径。
- `integration/tester/`、`tester-final/`、`tester-final-r2/`、`tester-r2/`：部分日志含个人目录/示例内网地址；另有大量命中为测试夹具（需在扫描说明中区分）。
- 独立扫描脚本对 worktree + 指定证据子树共 2250 个文件扫描命中 572 处（含大量占位符/测试夹具）；报告明确未发现原始 token/Key/Authorization 明文，因此定级 P1 而非 P0，但仍为发布阻断（LR-05）。
- 处置责任：release-hygiene 负责移出/替换原始 profile 备份、对相关日志做个人目录/私网地址占位符归一化、保留等价证据并重跑整个证据目录的递归扫描留痕；完成后由 security-reviewer 复核关闭。本档案只覆盖 `docs/audit-2.10.3/` 自身文本与 release-manager 生成的脱敏日志，不声称整个证据目录已清零。

## 4. 其他非阻断/延期项（来自独立安全报告）

- P2-2、P3-1（operator `/api/say` 限流桶在归属校验前扣减，仅自拒绝服务）、P3-2、P3-3：独立报告列为非阻断/延期项；本档案不改写其定级，也不自行宣告关闭。详见 `final-security-addendum-7e07ecd.md`。

## 5. 证据位置

- `release-evidence-2.10.3/integration/security-final/final-security-report.md`、`final-security-addendum-7e07ecd.md`、`evidence-manifest.json`、`scan-hygiene.mjs`、`addendum-7e07ecd/` 原始日志、`10..21` 独立复跑日志。
- `release-evidence-2.10.3/integration/tester-final-r3/验收报告-r3.md` 与原始日志（含 `probes-shell-r2/r3.log`、`allfix-h07.log`、`npm-test.log`、`smoke.log`、`check-identifiers.log`、`pack-check.log`）。
- 本档案 `docs/audit-2.10.3/coverage/*.log` 与 `commands/*`。
