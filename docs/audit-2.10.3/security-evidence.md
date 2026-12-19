# v2.10.3 安全与隐私证据索引（最终候选 6c91ef3）

本文件只汇总与索引本轮可核验的安全/隐私相关证据，不替代独立安全终审、不替代人类签收，也不构成整版发布批准。

## 1. 绑定对象

- 最终代码候选：`6c91ef330132ac105850ac78eac86373e7536a4f`（短 `6c91ef3`，parent `22159ff`）
- 最终包：`wfcj-dsh-job-board-2.10.3.tgz`，70 文件，1,523,194 B，SHA-256 `D7A4C35453914D9EA62C65BEBBCEDB91A7C44C002E4444B2149941E8E0727EEC`

## 2. 本轮实跑（release-manager，2026-12-19，证据见 `release-evidence-2.10.3/integration/release-manager-final/final-6c91ef3/logs/`）

| 检查 | 命令（在最终工作树） | exit | 关键输出 |
| --- | --- | --- | --- |
| 文本/标识检查 | `node scripts/check-text.mjs`（audit-collect 采集） | 0 | `check-text PASSED（488 warning(s)）`；警告为历史文档类，不计 PASS 但非失败，原始日志见 `coverage/check-text.log` |
| 打包内容扫描 | `node scripts/worker/pack-check.mjs`（audit-collect 采集） | 0 | 70 文件 / 1,523,194 B（unpacked 2,860,962 B），解包全文本扫描 0 命中（含内置凭证规则） |
| 插件面检查 | `node scripts/plugcheck.mjs` | 0 | tools=18 routes=38 |
| 客户端离线渲染 | `node scripts/client-render-smoke.mjs` | 0 | 114/114（不等于真实 GUI/读屏验收） |
| 共享盘严格校验 | `DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board node scripts/deploy/check-deploy-defaults.mjs --require-share` | 0 | `PASSED — share: PASS`（15 条历史旧 prep WARN） |
| 发布审计严格模式 | `node scripts/check-release-audit.mjs --strict` | 见 §4 | 因最终候选 D1–D8 真机证据缺失（BLOCKED）失败，不是 PASS |
| 整链 | `npm run prepublishOnly` | 见 §4 | 见 `logs/prepublishOnly.log` |

范围六要素（上述文本/打包扫描）：对象为最终候选 6c91ef3 的 npm 打包产物 70 个成员与 audit-collect 5 条本地命令输出；规则版本为仓库 `scripts/check-text.mjs`、`scripts/worker/secret-patterns.mjs` 等随候选 6c91ef3；排除项为 git 历史旧提交、未跟踪/忽略文件、`release-evidence-*`、外审副本、真实 profile/机器配置（均未扫描，不能推出其全清）；检查时间为 2026-12-19 23:44（UTC+8）起；证据为 `coverage/*.log`、`commands/commands.json` 及日志目录。

## 3. 独立安全终审与卫生清理（引用，本轮独立核验文件哈希一致）

- 代码安全终审：`integration/security-final/final-security-report-r6-final-6c91ef3.md`，SHA-256 `7F305B46896902B0EF0D882806BFB3E1A7A76DAABDCC92E875829AB63EE84F71`。结论：6c91ef3 相对 22159ff 仅一行文档计数差异；R6 增量代码安全 PASS，P0=P1=P2=P3=0；R5-P2-1、R5-P3-1 已 CLOSED。报告声明不是整版发布批准，未执行真机/D1–D8。
- 证据/凭据卫生 P1-1：`integration/hygiene-final/cleanup-report.md`（修订 2）与 `evidence-scan.json`。最终重扫：规则 `evidence-hygiene-scan-final/1.1`（41 条规则名，base64 存于 JSON），scannedAt `2026-12-19T14:49:39.218Z`，scannedFiles 486 / 4,665,228 B，binarySkipped 16 / 24,308,812 B（16 个 npm 包归档另行成员内存扫描，见 `archive-scan-summary.json`），tooLargeSkipped 0，readErrors 0，hitCount 0，distinctFilesWithHits 0，byRule 空。口径为卫生扫描器覆盖的文本形态；未扫描的目录/历史不在此结论内。独立复核与签收由 Lead/复核角色负责，本档案不代替。

## 4. 本档案自检与限制

- 本目录来源：scope/commands/coverage 由 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1` 在 6c91ef3 上生成；counterproof 由证据目录内 `build-final-audit-paths.mjs` 填入；summary/security-evidence 由 release-manager 手写。
- 报告与档案使用逻辑别名/相对路径，不含真实凭据、OTP、token、个人账号目录、内网 IP、真实主机名或共享盘绝对路径；原始实时共享盘副本不进入仓库与本目录。
- 未验证项（均为阻断/待办，不签 PASS）：D1–D8 真机派工矩阵（§6 全部 BLOCKED，freshly_executed=0）；真实 GUI/多视口/主题/缩放/键盘/读屏人工验收；远端 GitHub Actions 云 CI；npm 两步 2FA 发布；P1-1 清理的独立复核签收。
