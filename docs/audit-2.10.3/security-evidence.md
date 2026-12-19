# v2.10.3 安全与隐私证据索引（最终候选 d37ef1d）

本文件只汇总与索引本轮可核验的安全/隐私相关证据，不替代独立安全终审、不替代人类签收，也不构成整版发布批准。

## 1. 绑定对象

- 最终代码候选：`d37ef1dffb67d78b7817b53474c25fc53f7c7be8`（短 `d37ef1d`，parent `665cd54`；仅 `CHANGELOG.md` 与 `docs/architecture/architecture.md` 两处文档计数同步，无源码/脚本/测试/配置变更）
- 代码修复候选（安全终审对象）：`665cd5452a64cd8dbe8a491cd52ee119bad83d71`（短 `665cd54`，`lib/worker/agent-runner.js` +40、`test/required-cases.json` +6、`test/worker/agent-runner-provider-auth.test.mjs` +158）
- 最终包：`wfcj-dsh-job-board-2.10.3.tgz`，70 文件，1,524,022 B，SHA-256 `9ACFA77B49F9FFBDDFD986F76F19A6475CE74F52CC332A1C8DC78765A22AC460`（证据目录 `release-evidence-2.10.3/integration/release-manager-final/final-d37ef1d/release/`；共享盘同哈希）

## 2. 本轮实跑（release-manager，2026-12-20 00:47–01:00 UTC+8，证据见 `release-evidence-2.10.3/integration/release-manager-final/final-d37ef1d/logs/`）

| 检查 | 命令（在最终工作树，HEAD=d37ef1d） | exit | 关键输出 |
| --- | --- | --- | --- |
| 文本/标识检查（采集） | `node scripts/check-text.mjs`（audit-collect 调用） | 0 | `check-text PASSED（488 warning(s)）`；WARN 为历史文档长行等提示，不计 PASS 但非失败，原始日志见 `docs/audit-2.10.3/coverage/check-text.log` |
| 打包内容扫描（采集） | `node scripts/worker/pack-check.mjs`（audit-collect 调用） | 0 | 70 文件 / 1,524,022 B（unpacked 2,864,058 B），解包全文本扫描 0 命中（含内置凭证规则） |
| 插件面检查（采集） | `node scripts/plugcheck.mjs` | 0 | tools=18 routes=38 |
| 客户端离线渲染（采集） | `node scripts/client-render-smoke.mjs` | 0 | 114/114（不等于真实 GUI/读屏验收） |
| 全量单测（采集） | `node --test test\\worker\\*.test.mjs`（116 文件） | 0 | tests 1021 / pass 1018 / fail 0 / skipped 3（2 heavy 开关、1 符号链接权限，不计 PASS） |
| 共享盘严格校验 | `DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board node scripts/deploy/check-deploy-defaults.mjs --require-share` | 0 | `check-deploy-defaults: PASSED — share: PASS`（仅历史旧版 prep 指向旧包的 WARN，非 error） |
| 发布审计严格模式 | `node scripts/check-release-audit.mjs --strict` | 见 `summary.md` §8 与 logs | 提交前实跑结果见 `logs/check-release-audit-strict-precommit.log`；提交后在最终 HEAD 复跑结果见 `logs/check-release-audit-strict.log` |
| 整链（提交后的最终 HEAD + 最终包） | `npm run prepublishOnly`、`npm run gate` | 见 `summary.md` §8 与 logs | 逐命令退出码/耗时/关键输出见 `logs/prepublishOnly.log`、`logs/gate.log` |

范围六要素（上述文本/标识/打包扫描）：①对象范围：最终候选 `d37ef1d` 的 tracked 文本（check-text/check-identifiers 口径）与 npm 打包产物 70 个成员（pack-check 口径）；②文件数：包 70 文件 / 1,524,022 B（unpacked 2,864,058 B）；`d37ef1d` tracked 文件数见 prepublishOnly 日志中 check-identifiers 实跑输出（tester r5/R7 在 `665cd54` 独立实跑为 983 个 tracked 文本文件 / 0 命中 / 28 条规则）；③规则版本：随候选 `d37ef1d` 的 `scripts/check-text.mjs`、`scripts/worker/check-identifiers.mjs`、`scripts/worker/secret-patterns.mjs`；④明确排除项：git 历史旧提交、未跟踪/忽略文件、`release-evidence-*`、外审副本、真实 profile/机器配置、二进制解包全文均未由上述扫描覆盖，不能推出其全清；⑤检查时间：2026-12-20 00:47（UTC+8）起 audit-collect 采集，00:58 起提交后门禁实跑；⑥证据：`docs/audit-2.10.3/coverage/*.log`、`commands/commands.json` 与 logs 目录。

## 3. 独立安全终审与卫生清理（引用，本轮独立核验文件哈希一致）

- 代码安全终审：`release-evidence-2.10.3/integration/security-final/final-security-report-r7-665cd54.md`（15,838 B，SHA-256 `9A7982FB53845CA53EAED41E25E55B4EC6520D84E30CC10EB51B68132A192008`）。结论：`665cd54` 增量代码安全 **PASS**，新增 P0=0 / P1=0 / P2=0 / P3=2 非阻断观察。R7-P3-1：`PROVIDER_AUTH_ERR_RE` 短语匹配分类器覆盖边界（泛化 `plugin requires authentication` 归类 blocked；HTTP 401 authentication failed / Invalid API key / 独立 missing credentials 仍 failed；D5/D6 真实缺登录文案命中，不构成绕过）。R7-P3-2：`refund()` 文件锁失败返回值无 `ok` 字段，运行期仅 `refunded.ok===false` 才告警，锁失败缺 warning，note 无条件写 `budget=refunded:<used>/<limit>`（不会超退/负数/重复退）。R7 明示不是整版最终审计或发布批准；其卫生扫描仅新增 6 个文件，不能推出整个证据目录零明文；历史真实 profile 凭据待决项属人类处置，不在代码修复范围。R7 证据：定向 60/60、MR-10 10/10（tests=116）、identifiers 983 tracked / 0 命中 / 28 rules、R7 pack-check 70 文件 / 0 命中、`git diff --check` exit 0、R7 探针 ReDoS 0.4–14.69ms。
- 证据/凭据卫生 P1-1（hygiene 角色产出，本档案引用不代签）：`release-evidence-2.10.3/integration/hygiene-final/cleanup-report.md`（修订 2，29,403 B，SHA-256 `89DA8B3F450FF0AEBB8B8B9990A549A87CE672659C63BC98C2BED57DED3C086B`）与 `evidence-scan.json`（3,490 B，SHA-256 `1406E3483460598F00BBFD20B771710410CCD7A134B7C1A99A7510961BD71620`）。最终重扫：规则 `evidence-hygiene-scan-final/1.1`（41 条规则名，base64 存于 JSON），scannedAt `2026-12-19T14:49:39.218Z`，scannedFiles 486 / 4,665,228 B，binarySkipped 16 / 24,308,812 B（16 个 npm 包归档另行成员内存扫描，见 `archive-scan-summary.json`），tooLargeSkipped 0，readErrors 0，hitCount 0，distinctFilesWithHits 0，byRule 空。口径为卫生扫描器覆盖的文本形态与当时文件集；未扫描的目录/历史/二进制全文不在此结论内。独立复核与人类签收由 Lead/复核角色负责，本档案不代替。
- 最终隔离真机矩阵卫生自证：`integration/final-d-matrix-d37ef1d/hygiene-scan.json`（4,614 B，SHA-256 `3A8725E15B86380151C2DF428896D1D7C3CE1542E10DD878B9A51C0B8236D32A`）：`verdict=CLEAN`、`hit_count=0`、`files_with_hits=0`、规则 `hygiene-scan-2026-12-20.3`，范围该矩阵目录 70 个常规文件 / 196,150 B（自身排除）。

## 4. 本档案自检与限制

- 本目录来源：`scope/`、`commands/`、`coverage/` 由 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1` 在 `d37ef1d` 代码树（collection_head = d37ef1d + 仅 docs/audit 归档提交）上生成（exit 0，约 1 分钟）；`counterproof/paths.json` 与 `counterproof/summary.json` 由证据目录内 `build-final-audit-paths.mjs` 生成（只写这两个文件）；`summary.md` 与 `security-evidence.md` 由 release-manager 手写。
- 报告与档案使用逻辑别名/相对路径与脱敏值，不含真实凭据、OTP、token、个人账号目录、内网 IP、真实主机名或共享盘绝对路径；矩阵原始日志中所有合成测试 token 为一次性隔离值，不进入仓库档案；原始共享盘副本不进入仓库与本目录。
- 未验证/非阻断项（不签为 PASS）：真实 DSH GUI/多视口/主题/缩放/键盘/读屏人工验收；远端 GitHub Actions 云 CI（未 push 未触发）；npm 两步 2FA 发布与 GitHub Release/tag；独立内审与八类人类签收；R7-P3-1、R7-P3-2 作为后续维护版本观察项如实保留；D5/D6 仅证明可操作 blocked 与预算退还，不宣称云模型推理成功或生产真机部署。
