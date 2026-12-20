# 证据卫生验证 — v2.10.3 freeze @ 72e653a2c5c0

## 规则与工具

- 规则版本：`freeze-evidence-hygiene/2.0`，**20 条**形态规则；输出 schema `evidence-hygiene-scan/v1`。
- 原有 17 条：真实凭据/token 格式、私钥块、Authorization 原文、敏感赋值形态、个人用户目录、私有工作根、真实共享盘路径、UNC、私网 IP、邮箱、App 联调设备标识、本机个人显示名等。
- v2.0 新增 3 条（INT-F2）：`file-uri-drive-path`（`file:///+` 本机盘符绝对 URI）、`forward-slash-private-root`（正斜杠形式的本机盘符私有工作根/TEMP/用户目录等）、`json-escaped-private-root`（JSON 字符串中双反斜杠转义形式的本机盘符私有根）。替换顺序覆盖 JSON 转义双反斜杠、正斜杠、普通反斜杠，避免只改一种形态。
- 扫描器为本轮证据整理临时编写的只读检查（不在仓库内，不修改被测项目）；结果以 JSON 记录在外部证据根：`<EVIDENCE_ROOT>/integration/final-72e653a/hygiene-scan.json`。

## 扫描范围（clean verdict 只针对这个范围）

1. 仓库 `docs/audit-2.10.3/` 下全部文本（含本文件、summary、signoffs、security-evidence、skip-ledger、commands、scope、counterproof、coverage README）。
2. 外部 `integration/final-72e653a/` 下全部文本：最终报告/清单/脱敏日志、`history/` 下已脱敏历史快照副本（仅作历史，不代表当前结论）；排除产品分发脚本、二进制/归档与超过大小上限的历史原始大 diff。
3. 外部 `integration/final-d-matrix-72e653a/`（独立 D 矩阵原始证据，当前实测 **59 文件 / 173451 B**；原独立扫描结果 CLEAN，此处修复旧文档误写的 58 文件 / 169,851 B）。

最终扫描的准确文件数、字节数、跳过文件计数、每条规则命中数、检查时间与 0 命中结论写在外部 `hygiene-scan.json`；该 JSON 本身是结果记录，不计入其输入文件集合。仓库与最终证据文本内所有私人绝对路径、共享盘盘符/目录、TEMP 根、个人目录及 URI/正斜杠/JSON 转义变体均替换为逻辑别名（如 `<REPO>`、`<SHARE_DIR>`、`<EVIDENCE_ROOT>`、`<TEMP_ROOT>`）。

## 明确排除项（不能推出全清）

- **不扫描** git 历史、未跟踪/忽略文件、npm 缓存、构建缓存、外审副本、用户 profile/配置、真实 token/密钥存储。
- 二进制/归档内容跳过（按扩展名，如 .tgz/.zip/.png 等）；压缩包内容由 pack-check 的独立规则覆盖，不由本形态扫描器覆盖。
- 真实映射路径仅允许出现在两份产品升级脚本（`release/prep-upgrade-2103.ps1` 与 `backup-share-a4691a3/prep-upgrade-2103.ps1`，名称以实际文件为准）：它们属产品交付所需，作为分发文件单独校验哈希与行尾，明确剔除出报告文本扫描结果；`release/` 下 canonical-sanitized 模板与其余证据文本仍纳入扫描。
- `integration/final-72e653a/history/` 内已脱敏的快照文本纳入扫描（仅证明当前文本形态干净，不背书其历史结论）；超过大小上限的旧原始 diff、二进制/归档不扫其内容。
- `integration/ext-r2-recheck/` 下的外部原始报告是保全的输入证据，未改写：其正文含用于说明的本地路径样例和合成凭据格式样例，会被扫描器命中，故明确排除出 0 命中范围；本轮仅以其哈希引用，并在新写文档中移除同类形态。
- `integration/audit-v2-r4/` 为独立内审只读产物，不属于本证据重建范围，不修改、不纳入扫描；外审单副本亦不扫描。
- 结论只能是：**上述声明的最终证据文本范围内，20 条规则 0 命中**；不能表述为整个证据根、外审副本、全仓或 git 历史“零明文/零风险”。

## 清理与命中记录

- **INT-F2 实测经过**：旧版 `freeze-evidence-hygiene/1.0`（17 规则）与旧脱敏器只替换普通反斜杠路径，旧 `hygiene-scan.json` 因此误判 CLEAN；独立内审实测最终日志仍含正斜杠 `file:///+` 盘符 URI（如堆栈行）与 DIAG JSON 转义 TEMP 根。该旧“0 命中”结论已撤回并作废。
- **修复措施**：扩展扫描器到 20 条规则（新增上述 3 条）并扩展脱敏器覆盖 JSON 转义双反斜杠、正斜杠与普通反斜杠；对仓内文档和外部最终证据文本递归扫描，对全部归档日志副本重新脱敏；归档副本哈希与依赖它们的 manifest 全部重算。
- 原始未脱敏日志只留在运行时，用新扫描器实测旧原始最终日志命中正斜杠 URI/正斜杠私有根/JSON 转义私有根等形态（不再宣称 0）；脱敏后的归档副本与新扫描器复测结果、最终报告的哈希以外部 manifest / hygiene-scan.json 为准。
- 外部报告的原样输入不含真实已确认泄露的密钥/私钥；命中的是路径字面量与合成样例形态，因此按卫生规则排除而不是宣称其 0 命中。如后续要对外发送这些原文，须另行脱敏并重算派生副本哈希，同时保留来源哈希。
- 扫描器对平台测试用合成 UNC 名（`server/share` 形态）的误报采用精确字符串 allowlist，不放宽真实路径/私网/密钥规则。
