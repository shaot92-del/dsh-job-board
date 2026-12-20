# 证据卫生验证 — v2.10.3 freeze @ 72e653a2c5c0

## 规则与工具

- 规则版本：`freeze-evidence-hygiene/1.0`，17 条形态规则；输出 schema `evidence-hygiene-scan/v1`。
- 扫描形状：真实凭据/token 格式、私钥块、Authorization 原文、敏感赋值形态、个人用户目录、私有工作根、真实共享盘路径、UNC、私网 IP、邮箱、App 联调设备标识、本机个人显示名等。
- 扫描器为本轮证据整理临时编写的只读检查（不在仓库内，不修改被测项目）；结果以 JSON 记录在外部证据根：`<EVIDENCE_ROOT>/integration/final-72e653a/hygiene-scan.json`。

## 扫描范围（clean verdict 只针对这个范围）

1. 仓库 `docs/audit-2.10.3/` 下本轮全部新写文档/JSON（含本文件、summary、signoffs、security-evidence、skip-ledger、commands、scope、counterproof、coverage README）。
2. 外部 `integration/final-72e653a/` 下本轮新写报告、清单、脱敏日志（不含既有归档 `history/`、`backup-share-a4691a3/` 与产品分发文件 `release/`）。
3. 外部 `integration/final-d-matrix-72e653a/`（独立 D 矩阵原始证据，58 文件 / 169,851 B，既有独立结果 CLEAN）。

最终扫描的准确文件数、字节数、跳过文件计数、检查时间与 0 命中结论写在外部 `hygiene-scan.json`；该 JSON 本身是结果记录，不计入其输入文件集合。仓库内所有私人绝对路径、共享盘盘符/目录、TEMP 根、个人目录均替换为逻辑别名（如 `<REPO>`、`<SHARE_DIR>`、`<EVIDENCE_ROOT>`、`<TEMP_ROOT>`）。

## 明确排除项（不能推出全清）

- **不扫描** git 历史、未跟踪/忽略文件、npm 缓存、构建缓存、外审副本、用户 profile/配置、真实 token/密钥存储。
- 二进制/归档内容跳过（按扩展名，如 .tgz/.zip/.png 等）；压缩包内容由 pack-check 的独立规则覆盖，不由本形态扫描器覆盖。
- `integration/final-72e653a/history/`、`integration/final-72e653a/backup-share-a4691a3/` 为既有历史归档，不纳入本轮新写范围；`release/` 下的产品分发脚本包含真实共享盘交接路径/备用盘符属产品交付所需，作为分发文件单独校验哈希与行尾，不计入“新写证据 CLEAN”的计数。
- `integration/ext-r2-recheck/` 下的外部原始报告是保全的输入证据，未改写：其正文含用于说明的本地路径样例和合成凭据格式样例，会被扫描器命中，故明确排除出 0 命中范围；本轮仅以其哈希引用，并在新写文档中移除同类形态。
- 结论只能是：**上述范围内本轮新写证据 0 命中**；不能表述为整个证据根、外审副本、全仓或 git 历史“零明文/零风险”。

## 清理与命中记录

- 预跑原始日志在入证据前发现含本机 repo 根与 TEMP 路径（原始日志留在运行时，不入证据/仓库）；已替换为逻辑别名生成脱敏副本后再归档并在范围内重扫 0 命中。原始日志内部哈希与最终副本哈希见外部 manifest。
- 外部报告的原样输入不含真实已确认泄露的密钥/私钥；命中的是路径字面量与合成样例形态，因此按卫生规则排除而不是宣称其 0 命中。如后续要对外发送这些原文，须另行脱敏并重算派生副本哈希，同时保留来源哈希。
- 扫描器对平台测试用合成 UNC 名（`server/share` 形态）的误报采用精确字符串 allowlist，不放宽真实路径/私网/密钥规则。
