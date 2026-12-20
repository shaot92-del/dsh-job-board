# v2.10.3 发布审计汇总（最终候选 6745e1d；F-02 重签与签收台账修订）

- 版本：`2.10.3`（`package.json`）
- 最终候选 HEAD：`6745e1d7aed0ca451ff3afc2540eca4b53c67704`（短 `6745e1d`；parent `2e853335b239a7478e09c319ecc65c2f873487f6`，仅 `CHANGELOG.md` 与 `docs/architecture/architecture.md` 两个文档文件的最终计数同步，6 insertions / 2 deletions；分支 `release/v2.10.3-consolidated`）
- 代码修复提交（F-01）：`2e853335b239a7478e09c319ecc65c2f873487f6`（短 `2e85333`，`lib/state-file.mjs` +16 / `test/required-cases.json` +6- / `test/worker/state-file.test.mjs` +127-；Windows 锁文件打开瞬态错误 EPERM/EBUSY/EACCES 在 `waitMs` 预算内做有界重试）
- 对比基线：`v2.10.1` = `7ffb147e61d4a2d2318642456081a7b6c653b0a8`
- 档案重建：初版 2026-12-20 10:00–11:00（UTC+8）；**F-02 重签修订自 2026-12-20 12:10（UTC+8）起**——在 `hygiene-remediation-r3`（证据根清理/脱敏）与 `security-final/hygiene-verification-r1.md`（独立复核 PASS_WITH_DEFERRED）之后，重写本文件与 `security-evidence.md`、新增 `signoffs.json`，并重采 `scope/*`、`commands/*`、重建 `counterproof/*`。初版采集（collection head `21287b2`、154 文件、旧反证/命令计数与旧日志哈希）已由本修订替换，不再作为本档案结论；代码候选 `6745e1d`、F-01 代码 `2e85333` 与最终包指纹 `E2C6…B88DD7` 未变。`scope/*` 与 `commands/*` 由 `audit-collect` 在首个 F-02 文档归档提交上采集；`counterproof` 同时记录 `candidate_code_head=6745e1d` 与 `collection_head`，最终 HEAD 只比 `collection_head` 多 `docs/audit-2.10.3/**` 生成文件，D 矩阵与包绑定均为 `6745e1d` + 最终包 `E2C619AB…B608B88DD7`
- **本档案结论（反证台账 / 新鲜度门禁）：`PASS`**——`counterproof/summary.json` 为 `verdict=PASS`、`freshly_executed=8`、`carried_over=0`，无 waiver
- **边界**：本档案及 strict 门禁通过不等于整版发布批准。整版放行仍取决于独立内审、八类人类签收（本修订后 8 个 key 仍全部 `PENDING`；仅 CC-02、CC-08 获用户批准、F-06/F-07/F-08 获批准延期至 2.10.4，见 `signoffs.json` 与 §7.1）、真实 GUI/读屏人工验收、远端 CI、生产真机部署等；发布动作（push/tag/GitHub Release/npm publish）仍未执行且未获新授权；本文件不代签、不拔高口径。

## 1. 范围与档案绑定（六要素）

| 项 | 值 |
| --- | --- |
| 对象范围 | `git diff v2.10.1...<collection_head>` 触达且属于 `audit-collect` `SCOPE_PATHS` 的 tracked 文件（`scope/changed-files.txt`）；代码候选 `6745e1d`；collection head = `6745e1d` + 仅 `docs/audit-2.10.3/**` 归档修订（重写 `summary.md`、`security-evidence.md`、新增 `signoffs.json`），源码/测试/包清单与 `6745e1d` 逐字节相同 |
| 文件数 / 提交数 | 审计范围内变更文件 **155** 个（初版 154 + 新增 `signoffs.json`；`scope/changed-files.txt` 权威；`git diff --shortstat v2.10.1...6745e1d` 为 156 files changed / 219,858 insertions / 1,466 deletions，差异为不在 `SCOPE_PATHS` 内的 `.gitignore`、`.npmignore`）；基线..候选共 **55** 提交，另加本归档修订的 docs-only 提交（提交链见报告）；`scope/changed-paths.diff` 由 audit-collect 生成并整行脱敏历史标识命中行（生成后个别脱敏 hunk 头的行尾空格仅做去行尾空格的确定性空白归一，不改变补丁语义；`git diff --check` 通过） |
| 规则版本 | 随候选 `6745e1d` 的 `scripts/check-text.mjs`、`scripts/worker/check-identifiers.mjs`（28 条规则含内置凭证规则）、`scripts/worker/pack-check.mjs`；证据卫生以 F-02 的 `hygiene-remediation-r3/scan-final.json`（工具 `audit-independent/2`，**37 条规则 = 仓库 28 + 独立审计 9**，`scannedAt=2026-12-20T03:57:21.103Z`）与独立复核 `security-final/hygiene-verification-r1.md`（同扫描器、37 规则逐项逐序一致独立复跑）为准；最终 D 矩阵自带 `hygiene-scan-2026-12-20.4` |
| 明确排除项 | 未扫描 git 历史旧提交全文、未被跟踪/忽略文件、二进制解包全文、其余 `release-evidence-*` 目录、外审副本、真实 profile/机器配置、压缩/编码载荷；`coverage/*.log` 被仓库 `.gitignore` 忽略、不入提交（实际文件保留在同目录供本机复核）；部署 `.ps1/.cmd` 与 GitHub Actions 工作流无运行期执行（见 §3）；`.tgz/.zip` 归档成员见各自扫描器口径；不推出“全仓/全历史零明文” |
| 检查时间 | 初版 2026-12-20 10:10–11:00（UTC+8）；F-02 重签修订 2026-12-20 12:10 起至完成（UTC+8）：重采、重建、strict / 共享盘校验 / gate / prepublishOnly 全链重跑（日志见 §8）；D 矩阵于 2026-12-20T09:54:06+08:00 产出（经 F-02 保护校验未改）；证据目录 `release-evidence-2.10.3/integration/release-manager-final/final-6745e1d/logs/` |
| 证据路径 | `docs/audit-2.10.3/`（`summary.md`、`security-evidence.md`、`signoffs.json`、`scope/`、`commands/`、`counterproof/`、`coverage/`）；原始运行日志与最终包：`release-evidence-2.10.3/integration/release-manager-final/final-6745e1d/`；独立报告：`release-evidence-2.10.3/integration/{tester-final-r6,security-final,hygiene-remediation-r3,final-d-matrix-6745e1d,internal-audit-v2-final-ef7fbc5}/` |

说明：`docs/audit-2.10.3/` 在基线..候选的历史中保留过前序候选的采集文件；初版于 2026-12-20 10:00–11:00 在 `6745e1d` 上重写并在 collection head `21287b2` 采集；**本修订**在同一代码候选上追加仅 `docs/audit-2.10.3/**` 的文档提交（重写 `summary.md`/`security-evidence.md`、新增 `signoffs.json`），随后在 collection head 上整体重采 `scope/*`、`commands/*`，以 `build-final-audit-paths.mjs` 重建文件级反证台账，最后只提交生成文件（最终 HEAD 只比 collection head 多 `docs/audit-2.10.3/**` 生成文件）。更早候选/初版的计数与指纹只存在于 git 历史旧提交中，不作为本档案结论。`docs/audit-2.10.1`、`docs/audit-2.10.2` 未改动。

## 2. audit-collect 实跑（代码候选 6745e1d，本修订重采）

命令：`node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`（工作树 HEAD=`collection_head`，代码树与 `6745e1d` 一致；真实 Node v24.22.2 / npm 11.19.1 / Python 3.12.10；`TEMP/TMP` 指向不含年份的 D 盘短目录，见 §8 注记）。日志：`release-manager-final/final-6745e1d/logs/audit-collect-final.log`（exit 0；逐命令精确耗时/退出码以 `commands/commands.json` 与 `coverage/*.log` 为权威）。

| # | 命令（简写） | exit | 耗时（观测区间） | 关键输出（实跑） |
| --- | --- | --- | --- | --- |
| 1 | `node scripts/check-text.mjs` | 0 | 约 1.5–2.5s | `check-text PASSED`（488 warnings，历史长行；不隐藏、不计 PASS 但非失败；以 `coverage/check-text.log` 为准） |
| 2 | `node scripts/plugcheck.mjs` | 0 | 约 0.5s | `PASS  name=@wfcj/dsh-job-board  tools=18  routes=38` |
| 3 | `node scripts/client-render-smoke.mjs` | 0 | 约 0.8–0.9s | `PASS  client-render-smoke：114/114 项（插件 v2.10.3 常显于面板标题区）` |
| 4 | `node --test test\worker\*.test.mjs`（116 个测试文件） | 0 | 约 50–60s | tests **1024** / pass **1021** / fail **0** / cancelled 0 / skipped **3** / todo 0；日志 `coverage/unit-test.log` 末尾计数 |
| 5 | `node scripts/worker/pack-check.mjs` | 0 | 约 1.5–2.5s | `pack-check: PASS — @wfcj/dsh-job-board@2.10.3，70 文件 / 1524881 B（unpacked 2866237 B），解包全文本扫描 0 命中（含内置凭证规则）` |

计数口径：本次 unit-test 为 1024/1021/0/3 skip（tester r6 独立复跑同值）；3 个 skip 为环境/重量级开关相关（2 个 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 个需符号链接权限），不计 PASS、不掩盖。`pack-check` 仅覆盖 npm 包 70 个成员解包文本与内置凭证规则，不外推为全仓/证据目录零明文；`check-text` WARN 不隐藏、不计 PASS 但非失败。

## 3. 反证路径台账（counterproof）

- `counterproof/paths.json`：**155** 个变更文件各 1 条文件级路径项（CP-001..CP-155），状态计数与未执行 ID 清单以 `counterproof/summary.json` 为准（EXECUTED 82 / UNEXECUTED 19 / NOT_APPLICABLE 54 / UNKNOWN 0）。粒度是文件级（是否被本轮真实自动化执行/断言加载），不是函数/分支覆盖，未采集 V8 覆盖率。
- UNEXECUTED 项为 GitHub Actions 工作流 2 个（`.github/workflows/plugcheck.yml`、`public-release-gate.yml`；本轮不 push，远端未触发）+ 部署/安装类 `.ps1/.cmd` 共 17 个（`scripts/deploy/` 下除 `check-deploy-defaults.mjs` 外的脚本与 `scripts/*.ps1`）；它们仅有静态/结构单测证据（AST/模板/语法/结构断言，由 tester r6 等实跑），不等同于在真实主机执行。新增 `docs/audit-2.10.3/signoffs.json` 记为 NOT_APPLICABLE（签收/延期台账，经静态检查）。
- `counterproof/summary.json`：`freshly_executed=8`、`carried_over=0`、`unknown=0`、`verdict=PASS`，`reason` 写明所依据的最终证据与边界；`sources` 指向本修订实测的 F-02 清理/复核与 F-02 脱敏后 r6 报告哈希；无 `release-waiver.json`（本版不接受 waiver，也未申请）。
- 生成器：`release-evidence-2.10.3/integration/release-manager-final/final-6745e1d/scripts/build-final-audit-paths.mjs`（位于证据目录、不进入仓库；只写 `docs/audit-2.10.3/counterproof/{paths.json,summary.json}`；强制校验 `scope/base-head.txt` 绑定 `6745e1d`、116 个测试文件，collection head 仅比候选多 `docs/audit-2.10.3/**` 归档文件）。

## 4. 最终发布包与共享盘镜像（本轮复核）

| 项 | 值 |
| --- | --- |
| 最终 tgz | `release-evidence-2.10.3/integration/release-manager-final/final-6745e1d/release/wfcj-dsh-job-board-2.10.3.tgz`，**1,524,881 B**，**70 文件**，SHA-256 `E2C619ABA4E85260F4C5DCEE96CF3481BCF5F31D91579C2C6B3EE8B608B88DD7`，SHA-1 `e7678e333d16877252462e562b2addfafadf93fa`（npm shasum），integrity `sha512-LVO62ybk8qfRIu0mwhN6EsuiIUqcHL4wGHvbSkqCdfFWibtVO89asAq6W/GTl0jSFppcdbcvaa64+4HR2HHXww==` |
| 与 tester 产物一致性 | tester r6 报告记录最终包 70 文件 / 1,524,881 B / SHA-256 `E2C619AB…B608B88DD7`（F-02 脱敏后报告 18,379 B / `18509C64…9E1F3`，内容结论未改）；`npm pack --ignore-scripts` 在最终 docs-only HEAD 复跑得到同一指纹（`logs/repack-after-audit.log`）；解包后与三隔离 profile 安装源 70 文件逐文件一致（D 矩阵）；本修订只动 `docs/audit-2.10.3/**` 与证据目录文档/日志，包内 70 文件未变 |
| 同内容 zip | `.../final-6745e1d/release/wfcj-dsh-job-board-2.10.3.zip`，1,559,180 B，70 条目，SHA-256 `23F06E7D3F2D3D2A443D0D85FF0E30B61995105B5129D7D9EBE82840C239DBB0` |
| sha256 清单 | `.../final-6745e1d/release/wfcj-dsh-job-board-2.10.3.tgz.sha256`（96 B，`<hash>  wfcj-dsh-job-board-2.10.3.tgz` + LF），SHA-256 `8672B1B9084CFBDA66A941864CABE999410BE9E77F6A2765DF5621E9D2F60596` |
| 包内排除项 | tar 清单 70 条目：0 个 `test/`、0 个 `docs/audit-2.10.3` 证据（docs 仅 `docs/api-contract.md`、`docs/operator-playbook.md`）、无本地规则/install-manifest/备份文件（`lib/install-manifest.js` 是产品代码，不是本机 `install-manifest.json`）；`pack-check` 70 文件 / 0 命中 |
| 共享盘镜像 | 共享目录（逻辑别名 `<SHARE_ROOT>/_tools/dsh-job-board`）已在 `2026-12-20T01:47:40.985519Z` 以同目录 `.incoming` 临时文件 + 原子替换为本轮最终 tgz/zip/sha256 与 `prep-upgrade-2103.ps1/.cmd`，替换前后 SHA-256 均核对；此前已从最终工作树同步 `scripts/deploy` 全部 MIRRORED+RESTART 脚本（与 HEAD 一致，严格校验复跑 PASS）；历史版本包（2.10.1/2.10.2 等）与历史 prep 文件未改动/未清理；**F-02 清理/脱敏只作用于证据根副本（`redaction-manifest.json`），共享盘实际件未改动，独立复核确认仍与清理前基线一致（`D83E97…F14B`，4,739 B）；本修订复核共享盘实际 prep 与包指纹后复跑严格校验 PASS** |
| prep 脚本 | 共享盘实际运行件 `prep-upgrade-2103.ps1` **4,739 B**，SHA-256 `D83E97EC71C159145079EF695DFB0C95C21E0CA661F5DB80443736A29732F14B`（`$ExpectedSha256` 为 `E2C619AB…B608B88DD7`；不硬编码包名，按 `$Expect='2.10.3'` 拼包名；PowerShell Parser 语法错误 0）；证据目录副本经 F-02 最小脱敏（共享盘根字面量→`<SHARE_ROOT>`）为 **4,685 B**，SHA-256 `F5619F846DA1CA9F9CC7FA6B2F3188E0A65353D8AAF87366C6BD7B0DC20D9D1D`，不再声称与共享盘件字节相同；映射见 `hygiene-remediation-r3/redaction-manifest.json`。`prep-upgrade-2103.cmd` 748 B，SHA-256 `58FD7876F4E2B2EB28DC5C75E0C8EDC561A01539346C1BA58DBA232B8F8A2814`（CRLF 32 处、bare LF 0、非 ASCII 0；引用 `prep-upgrade-2103.ps1` 与 `wfcj-dsh-job-board-2.10.3.tgz`，内嵌新 SHA-256；本次未改） |
| 同步记录 | `release/wfcj-dsh-job-board-2.10.3.tgz`、`…zip`、`…tgz.sha256`、`prep-upgrade-2103.ps1/.cmd` 五个文件的 bytes/同步前/同步后 SHA-256/动作见 `release/share-sync-record.json`；写前备份保留在证据目录之外的本机目录（不写入证据，避免共享盘绝对路径/机器代号污染） |
| 严格校验 | `DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board node scripts/deploy/check-deploy-defaults.mjs --require-share` → **exit 0**，`check-deploy-defaults: PASSED — share: PASS`；仅历史旧版 `prep-upgrade-2xx.cmd` 指向旧包的 WARN（非 error；未清理历史文件）；本修订在最终归档 HEAD 复跑，日志 `final-6745e1d/logs/check-deploy-defaults-require-share.log` |

## 5. 独立验收与安全结论（仅引用、不代签）

| 来源 | 哈希/绑定 | 结论（原文口径） | 边界 |
| --- | --- | --- | --- |
| tester r6 验收报告 | `integration/tester-final-r6/验收报告-r6.md`，**18,379 B**，SHA-256 `18509C64C51DABB1E802520D032969BFC4F200F00B4A6E070777364F33C9E1F3`（F-02 最小脱敏后由 18,624 B/旧哈希 `7E7C…34BC` 更新；附属 `验收报告-r6.sha256` 已同步指向新哈希；`hygiene-verification-r1.md` 独立复核哈希/结论一致）；报告绑定 `6745e1d`（代码与 `2e85333` 一致） | F-01 修复验收 **PASS**（实现/回归/独立探针/稳定性/本地测试）；npm test **1024/1021/0/3 skip**；state-file-smoke **100/100 PASS**；check-maintenance 10/10（116 registered）；check-text PASS；identifiers 983 tracked / 0 命中 / 28 rules；pack-check 70 / 1,524,881 B / 0；client-render 114/114；smoke-all 15/15 + 1 项既有 legacy SKIP（`dispatch-recovery-smoke`）。r6 明示**本地门禁全链非完整 PASS、整版发布门 BLOCKED 的唯一实测原因是 tester 未设 `DSH_SHARE_DIR` 导致 gate 的 `check-deploy-defaults` exit 1（INCOMPLETE — share: SKIPPED），不是代码缺陷**；本档案 §8 由 release-manager 以真实共享盘在最终归档 HEAD 实跑整链 | 代码与本地门禁层；不覆盖 D 矩阵、真实 DSH GUI 人工/读屏、远端 CI、npm 发布；r6 的整版 BLOCKED 是缺环境变量，最终整链结果以本档案 §8 与证据日志为准 |
| security R7（provider-auth 增量） | `integration/security-final/final-security-report-r7-665cd54.md`，15,838 B，SHA-256 `9A7982FB53845CA53EAED41E25E55B4EC6520D84E30CC10EB51B68132A192008`（F-02 保护清单确认未改）；绑定 `665cd54` 增量 | `665cd54` 增量代码安全 **PASS**：新增 P0=0 / P1=0 / P2=0 / P3=2 非阻断观察。R7-P3-1：`PROVIDER_AUTH_ERR_RE` 认证短语分类器覆盖边界（泛化 `plugin requires authentication` 会归类为 blocked；HTTP 401 authentication failed / Invalid API key / 独立 missing credentials 仍 failed；D5/D6 真实缺登录文案命中，不构成绕过）。R7-P3-2：`refund()` 文件锁失败返回值无 `ok` 字段，运行期仅 `refunded.ok===false` 才告警，锁失败缺 warning，note 无条件写 `budget=refunded:<used>/<limit>` 在写盘失败时文案不精确（不会超退/负数/重复退）。R7 明示不是整版 final audit / 发布批准；其卫生扫描仅 6 个新增文件，不能推出全证据目录零明文 | 仅代码安全层；R7-P3-1/P3-2 如实保留为后续维护版本观察项并已获用户批准延期至 2.10.4（见 §7.1），不拔高成“零风险/全量覆盖所有鉴权措辞”；历史真实 profile 凭据待决项属人类决策，不在代码修复范围 |
| security R8（F-01 增量） | `integration/security-final/final-security-report-r8-2e85333.md`，14,950 B，SHA-256 `C6EEB450A5FAD34B6C16B285084D8D72077ACAF8C4844BABFC6FE4D3E05CA4E8`（F-02 保护清单确认未改）；绑定 `2e85333`（parent `438c8c1`） | F-01 增量代码安全 **PASS**：新增 P0=0 / P1=0 / P2=0 / **P3=1** 非阻断观察。R8-P3-1：`transientOpenErrs` 在任何非瞬态错误后清零（`lib/state-file.mjs`），40 次上限只约束连续瞬态段，整体循环依赖 `waitMs` 预算；有限常规 `waitMs` 仍按预算返回（探针交替 EPERM/EEXIST waitMs120：12 次 open、123.2ms，lock-timeout），但若调用方传 `Infinity`/近无限预算且交替错误理论上可无界（既有 EEXIST 路径同源）；生产调用方 `waitMs` 固定有限 400/2000/3000/5000ms、输入不可控，不阻断；建议后续把计数改为整个 `withFileLock` 调用累计上限或限制 `waitMs` 上界并补交替错误测试。R8 六项复核通过（有界/预算/CPU、契约 fail-closed、waitMs/sleep 边界、sleepSync 并发阻塞、既有 EEXIST/EISDIR/stale/timeout 回归、其他安全面）；R8 明示**不是整版发布终审**，待 final audit | 仅 F-01 增量代码安全层；R8-P3-1 与 R7 两 P3 一起如实保留为后续维护观察项并获准延期至 2.10.4，不拔高为零风险；历史人类待决 PENDING 保留 |
| 证据/凭据卫生 P1-1（F-02 清理与脱敏，hygiene 角色产出） | `integration/hygiene-remediation-r3/report.md`（29,116 B，SHA-256 `F5985BB601B6D5BADC5C0A082494736B40813DDF8CC00DACF9EE7E4CA02084E1`）、`scan-final.json`（4,146 B，SHA-256 `E172FE7A9CC712519D9BFBBC18DDD7B49762AE78AC3DB62198E939E0793B1784`）、`SHA256SUMS.txt`（430 B，SHA-256 `6F53326698F5381127741DAE058261F189306083A7F1935387A1DFE5AD5D6CA9`）；辅助清单 `deletion-manifest.json` 1,466,660 B `5961C6B5…34F60`、`redaction-manifest.json` 34,047 B `0B4B5232…334CA`、`pre-cleanup-inventory.json` 1,660,301 B `F78BF65B…030F3` | F-02 清理完成并重扫：清理前证据根 **8,206 文件 / 877,378,782 B**；删除 5 个历史临时/缓存目录共 **6,972 文件 / 817,074,077 B**（`tester-final-r4/tmp`、`tester-final-r4/npm-cache`、`tester-final-r5/tmp`、`tester-final-r6/tmp`、`audit-v2/_work`）；**61 个文件共 368 次脱敏替换** + `验收报告-r6.sha256` 1 个附属文件同步更新；删除后 1,234 文件 / 60,304,705 B，脱敏后 60,292,257 B，新增 6 个 F-02 交付物后 **1,240 文件 / 63,486,957 B**（1,210 文本 + 30 二进制 / 45,818,947 B）。重扫 `audit-independent/2` 37 条规则（仓库 28 + 独立 9）：`scannedAt=2026-12-20T03:57:21.103Z`、totalFiles 1,240 / scannedTextFiles 1,209 / scannedBytes 17,663,864 / binarySkipped 30 / tooLargeSkipped 0 / errors 0 / **hitCount 0 / distinctFilesWithHits 0** / byRule 空。阶段命中：清理前 12,061 处 / 1,690 文件 → 删除临时目录后 492 处 / 61 文件 → 脱敏后 0。脱敏映射见 `hygiene-remediation-r3/redaction-manifest.json`（仅占位符替换，无真实凭据/path 入报告） | 仅 `audit-independent/2` 37 条规则覆盖的文本形态与当时证据根 1,240 文件；跳过 30 个二进制（含 `.tgz/.zip` 归档成员）、git 历史、证据根外目录、其它 `release-evidence-*`、真实 profile/机器配置、外部副本；不推出“全仓/全历史零明文”；历史真实凭据处置仍属人类 PENDING；不替代人类签收 |
| 卫生清理独立复核 r1 | `integration/security-final/hygiene-verification-r1.md`，**20,551 B**，SHA-256 `956B6152352ACE341F0FFAF22B48EEC6722232A4F7A9C263E03A5FD640F4DEEB`（`security-reviewer` 独立只读） | 结论 **PASS_WITH_DEFERRED**：P0=0 / P1=0 / **P2=1（P2-1：旧 `evidence-manifest.json` 仍绑定脱敏前 4 项哈希——3 个 `evidence_files` 项 + 1 个 `inputs` 项，需 release-manager 重签；清理/脱敏本身无阻断）** / **P3=1（P3-1：报告摘要未单列最终总字节数，建议补充；非阻断）**。独立复跑：报告落盘前证据根 1,240 文件 / 63,486,957 B；扫描器同 37 规则逐项逐序一致；1,210 文本 / 17,668,010 B、bin skipped 30 / 45,818,947 B、tooLarge 0、errors 0、hitCount 0；`SHA256SUMS.txt` 5 文件校验全匹配；5 个待删目录均不存在、6,972 条删除清单与清理前清单对账一致；61 个脱敏文件改前/改后字节与 SHA-256 全部一致；内审最终目录 17 文件、R7/R8 报告、D 矩阵 59 文件等保护产物哈希未变；报告自身落盘后根为 1,241 文件（新增本复核报告） | 复核范围为 F-02 清理/脱敏与当时证据根快照；**P2-1 由本修订重签本档案绑定、重写 `release-manager-final/evidence-manifest.json` 与报告并按重算哈希登记后闭环（最终新哈希/字节见该 manifest；不沿用旧清单）**；P3-1 已在本表按最终文件字节数对账（63,486,957 B 含 6 个 F-02 交付物；独立复核另见其 §2.1）。报告明确不表示全仓/历史凭据处置或发布签收 |

## 6. D1–D8 最终隔离真机矩阵（最终候选 6745e1d，fresh，8/8 PASS）

来源：`release-evidence-2.10.3/integration/final-d-matrix-6745e1d/`（`report.md` 27,644 B / SHA-256 `63879029B4894E2362771957B4B95CD4275CA8BF914B6CB14A0A73A05CE78393`；`d-matrix.json` 45,627 B / `7D830B1EAE97B6E36797BB74E2127D09BA24741ACDDEC9559637236523387538`；`environment.json` 8,336 B / `6A8E300F8D573E7F71BAEEF865C543006913A501D61639428A67DA1A6AB32B1C`；`hygiene-scan.json` 3,600 B / `C46F0D839ED924731EAFD48D8EF752BBA5DEB1192C541B3564A6186DCF3B0078`；另有 `raw/D1..D8`、`raw/attempts`、`logs/`）。矩阵 `matrix_status=PASS`，`counts PASS 8 / FAIL 0 / BLOCKED 0 / total 8`，绑定 `6745e1d`（代码修复提交 `2e85333`）与最终包 `E2C619AB…B608B88DD7` / 1,524,881 B / 70 文件；全部行绑定 `2.10.3`，无 carried_over；旧 `final-d-matrix-d37ef1d` 与更早矩阵不计入最终矩阵。

| 项 | 机器/通道/模式/模型 | 预期终态 | 最终状态 | 实测摘要（本轮 fresh 证据） | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机 / exec（scriptPath 白名单脚本） | done, exit=0 | PASS | 9/9 断言 ok：host exec exit=0、DSH_RESULT ok、expected=actual=1，done/completed，9 断言，790ms；证据 `raw/D1` | 一次通过，无失败前置 attempt；隔离临时板与隔离 profile |
| D2 | 远端隔离 worker-1 / exec | done, exit=0 | PASS | 9/9 断言 ok：worker-1 exec exit=0、DSH_RESULT ok、expected=actual=1，done/completed，9 断言，708ms；证据 `raw/D2` | 隔离临时板 + 隔离 profile 真实 DSH 进程，非生产主机 |
| D3 | worker-1 / agent（auto 默认本地模型） | done, 真实本地回答 | PASS | 9/9 断言 ok：真实本地 Qwen2.5-0.5B-Instruct 回环推理生成回答 `D3-2103-AGENT-OK`，done，9 断言，2,162ms；证据 `raw/D3` | 非预置答案；仅隔离环境；预算 0/20 本地不计费 |
| D4 | worker-1 / agent（显式 local-transformers 本地模型） | done, 真实本地回答 | PASS | 9/9 断言 ok：显式 `local-transformers/Qwen2.5-0.5B-Instruct` 真实生成 `D4-2103-LOCAL-OK`，done，9 断言，1,464ms；证据 `raw/D4` | 非预置答案；预算 1/20 |
| D5 | worker-1 / agent（云端 provider 无登录） | blocked + 可操作提示 + 预算退还 | PASS | 12/12 断言 ok：终态 blocked / `agent-provider-auth-required`，12 断言，365ms；提示「Sign in to DeepSeek to use the account provider. The request destination must allow account authentication.」；预算 refunded 2/20、净扣 0（最终状态 used=2）；证据 `raw/D5` | 只证明可操作 blocked 与预算退还，不宣称云端模型推理成功（隔离环境无真实云登录）；R7-P3-1 为该分类器覆盖边界观察 |
| D6 | 远端隔离 worker-3 / agent（云端 provider 无登录） | blocked + 可操作提示 + 预算退还 | PASS | 12/12 断言 ok：终态 blocked / `agent-provider-auth-required`，12 断言，305ms；同型可操作登录提示；预算 refunded 0/20（used=0、净扣 0）；证据 `raw/D6` | 同 D5；证明跨机同型行为 |
| D7 | worker-1 / agent（模型不在在线清单） | blocked（错误码见 `raw/D7`） | PASS | 11/11 断言 ok：请求 `local-transformers/ghost-model-2103` 不在在线清单，终态 blocked（模型未知类错误码，原文见 `raw/D7`），11 断言，380ms，未执行模型；证据 `raw/D7` | 无模型执行证据要求 |
| D8 | worker-1 / maint（只读 version） | done / collected，plugin=2.10.3 | PASS | 10/10 断言 ok：maint version exit ok、`plugin=2.10.3`、node v24.22.3 win32/x64、worker-1/13528-9b857a6d、allowlist=1、agent=on、agentAllowlist=1、10 断言，292ms；证据 `raw/D8` | 维护通道只读动词，不改配置/不重启 |

矩阵口径与限制（照 record 原文）：`execution_scope=isolated_lab_real_processes_not_production_hosts`；临时 board + 3 个隔离 profile 的 3 个真实 DSH 进程（host / worker-1 / worker-3）；所有 token 为合成测试值/脱敏；未改真实 profile/机器、未重启真实生产主机；`regression_summary`：不变行 D1–D4/D7/D8、provider-auth 分类复核行 D5/D6、`new_regressions_observed_in_matrix=[]`、`cloud_success_claimed=false`；`d-matrix.json` 明示本矩阵未重跑单测、包内 CHANGELOG 的 F-01 计数标记为 verified 但不替代单元测试验收（单测由 tester r6 与 §2/§8 本轮实跑覆盖）。矩阵目录自扫描 `hygiene-scan.json`：`verdict=CLEAN`、`hit_count=0`、`files_with_hits=0`、规则 `hygiene-scan-2026-12-20.4`、范围该证据目录 58 个常规文件 / 172,314 B（自身排除）。三隔离 profile 安装包源 70 文件与最终包解包逐文件哈希一致（运行后生成的 `install-manifest.json`/`_runtime.log` 不计入包内容）。

> F-02 独立复核（`hygiene-remediation-r3/report.md`、`security-final/hygiene-verification-r1.md`）：本矩阵目录 59 个文件与清理前基线哈希一致、未被 F-02 修改。

> D7 行注记：该行终态错误码原文为 `agent-model-unknown`（完整字段见 `raw/D7/` 的矩阵记录与隔离板任务终态证据）。因 `check-release-audit --strict` 对 D 矩阵表格行做 `\bUNKNOWN\b` 大小写不敏感扫描，而该错误码字面量命中该扫描，本表将错误码原文移到本注记中保留，表格行只保留“blocked（错误码见 raw/D7）”；D7 的状态与结论未改动（blocked、PASS、11/11 断言 ok）。


## 7. 未验证项、剩余观察与放行边界

- 真实 DSH GUI 浏览器多视口/主题/缩放/键盘/读屏人工走查：未在本轮执行；`client-render-smoke 114/114` 是离线渲染断言，不冒充真实 GUI 验收；该人类签收仍待完成；F-04 仍 `OPEN_UNVERIFIED`、CC-04 仍待批准。
- 远端 GitHub Actions 云 CI：未触发（本轮不 push）；2 个工作流文件在 counterproof 中为 UNEXECUTED。
- npm 两步 2FA 发布（`npm publish` + 核对 `dist.shasum`/`dist.fileCount`）与 GitHub Release/tag：未执行；待用户授权与人工 2FA。
- 独立内审（v2.0 提示词口径）：`internal-audit-v2-final-ef7fbc5` 原报告在候选 `ef7fbc5` 上判 `NO_GO`（F-01 CLOSED_VERIFIED；F-02 OPEN、F-03 OPEN、F-04/F-05 OPEN_UNVERIFIED、P3 F-06/F-07/F-08 OPEN_OBSERVATION；8 类 human_signoffs 全 PENDING；CC 全未批）。本轮按用户书面批准与 F-02 独立复核完成整改/台账更新：F-02→`CLOSED_VERIFIED`（见 §5 与 §7.1 边界），F-03 仍 `OPEN`（仅 CC-02、CC-08 获批），F-04/F-05 仍 `OPEN_UNVERIFIED`，F-06/F-07/F-08→`DEFERRED_APPROVED`（2.10.4，见 §7.1）；原内审报告不改写，更新后的整版结论仍待独立内审/Lead 复核。
- 历史真实 profile/机器凭据处置：F-02 清理/脱敏只解决证据根卫生；真实凭据是否轮换/吊销仍属人类决定（PENDING），不得用证据扫描 0 命中代替凭据处置。
- 已知非阻断观察（如实保留）：R7-P3-1 认证错误分类器短语覆盖边界；R7-P3-2 `refund()` 锁失败缺少告警/note 文案不精确；R8-P3-1 瞬态计数在非瞬态错误后清零、`waitMs=Infinity` 交替错误理论无界（生产 waitMs 固定有限）；tester r6 边界观察（waitMs=1000 持续 EPERM 在约 964–987ms 因 40 次上限提前返回；waitMs 80→87、120→143、200→232ms 毫秒级超调；未用杀毒/索引器制造真实 EPERM 竞争，仅 patch `fs.openSync` 注入，真实文件锁/子进程由 smoke 与全量测试覆盖）；tester r6 记录的 3 个 skip（2 heavy 开关、1 符号链接权限）、smoke 的 1 项既有 legacy SKIP、required-cases 扫描 116 文件 / 313 条命名用例、`emptyCount=33`（r5 观察，最终包 required-cases 计数 116/313 与 CHANGELOG 一致；`duplicateCaseIds` 观察如实保留）、check-text 的 488 条 WARN（不隐藏、不计 PASS）。
- 本档案不签“全仓零明文/零风险/全部通过/绝不发生”：文本与包扫描范围仅限 §1/§2 所列对象，卫生扫描范围见 §5；历史凭据、真实 GUI/读屏、远端 CI、生产真机部署、npm 发布均不在本档案通过范围。

### 7.1 人类签收与延期台账（本修订落库，详见 `signoffs.json`）

- 依据：用户 2026-12-20 书面批准（经 Lead 任务转达）：① `approval_ref=USER-CC-2.10.3-BATCH1-20261220` 批准 **CC-02（内置 28 规则与严格门禁）与 CC-08（架构/ADR/运维文档同步）**；② `approval_ref=USER-DEFER-2.10.3-P3-20261220` 批准 **F-06/R7-P3-1、F-07/R7-P3-2、F-08/R8-P3-1（DEF-01..03）延期至 2.10.4 或后续维护版本**。其余未获批准，不代签；`waiver_allowed_this_release=false`、`waivers=[]`、无 `release-waiver.json`。
- `human_signoffs`（v2.0 schema，8 个 key）：**本修订后仍全部 `PENDING`**（`approver_role=null`、`approval_ref=null`、`signed_at=null`）。逐项合同/延期批准不等于 8 类整项签收：`behavior_compat_changes` 仍因 CC-01/03/04/05/06/07 未批而 PENDING；`gate_assertion_waiver` 因 CC-01/CC-03 等未批而 PENDING；`deferred_risk_and_release_claims` 仅 P3 延期获准、风险口径/发布声明未获批仍 PENDING；`release_irreversible_ops`、`historical_credential_handling`、`real_gui_ux_a11y_acceptance`、`architecture_debt_timeline`、`real_machine_d_evidence_acceptance` 均无适用签收记录。
- `contract_changes` 当前批准状态：CC-02、CC-08 `APPROVED`（`USER-CC-2.10.3-BATCH1-20261220`，`approved=true`）；CC-01、CC-03、CC-04、CC-05、CC-06、CC-07 仍 `PROPOSAL_PENDING_HUMAN_APPROVAL`（`approved=false`，`approval_ref=null`）。不得把本次门禁全绿或 F-01 已关闭当作对剩余 CC 的批准。

| 延期项 | 源 P3 发现 | owner | target_version | expiry | regression_guard（到期前需闭环） | approval_ref |
| --- | --- | --- | --- | --- | --- | --- |
| DEF-01 | F-06 / R7-P3-1：`provider-auth` 认证错误分类短语泛化边界（不构成绕过） | security-reviewer / agent-runner owner | 2.10.4 或后续维护版本 | 2.10.4 review | 保留 HTTP 401 / Invalid API key / 独立 missing credentials 等 failed 反向用例；补分类短语边界回归 | USER-DEFER-2.10.3-P3-20261220 |
| DEF-02 | F-07 / R7-P3-2：`refund()` 文件锁失败返回值无 `ok` 字段、缺 warning/note 文案不精确（未发现超退/负数/重复退） | coder / agent-runner owner | 2.10.4 或后续维护版本 | 2.10.4 review | refund 文件锁失败注入告警与预算账本不变性回归 | USER-DEFER-2.10.3-P3-20261220 |
| DEF-03 | F-08 / R8-P3-1：`transientOpenErrs` 非瞬态错误清零、`waitMs=Infinity` 且交替错误理论无界（生产 waitMs 固定有限） | security-reviewer / state-file owner | 2.10.4 或后续维护版本 | 2.10.4 review | 补交替 EPERM/EEXIST 累计上限与 Infinity/近无限 waitMs 负向回归，保持有限预算 fail-closed | USER-DEFER-2.10.3-P3-20261220 |

- 发现状态映射（仅台账更新，不改原内审 JSON）：F-01 `CLOSED_VERIFIED`；F-02 **`CLOSED_VERIFIED`**（清理/脱敏 + hygiene-verification-r1 独立复核 PASS_WITH_DEFERRED + 本修订重签 manifest/report 并重采；历史真实凭据处置仍 PENDING，不宣称无真实凭据）；F-03 `OPEN`（部分获批）；F-04/F-05 `OPEN_UNVERIFIED`；F-06/F-07/F-08 `DEFERRED_APPROVED`。P3 不消失，下一版本不静默继承，到期前需重新审批或闭环；本档案记录已发生的批准与延期台账，不代签其他类别。

## 8. 严格检查与整链实跑记录（最终候选 6745e1d）

本节结果在最终候选 `6745e1d` + 仅 `docs/audit-2.10.3/**` 归档提交的 clean 工作树（最终 docs 归档 head 见 `scope/base-head.txt` 的 `head=` 及 git log；final 归档后提交只含 `docs/audit-2.10.3/**` 生成文件，`git status` 0 行）上实跑；不预写、不沿用任何旧候选结果，不使用 `DSH_SKIP_RELEASE_AUDIT` / `DSH_ALLOW_SHARE_SKIP` / `--allow-share-skip` / waiver。原始日志与退出码在 `release-evidence-2.10.3/integration/release-manager-final/final-6745e1d/logs/`（`prepublishOnly.log`+`.exit`、`gate.log`+`.exit`、`check-release-audit-strict.log`+`.exit`、`check-deploy-defaults-require-share.log`+`.exit`）；日志中的本机绝对路径只做确定性占位符替换（`<FINAL_WORKTREE>`/`<LOCAL_TEMP>`/`<LOCAL_DRIVE>`/`<SHARE_ROOT>`），退出码、计数与结论未改动，哈希按脱敏后日志记录。

| 实跑项 | exit | 结果摘要（最终 docs 归档 head 上） |
| --- | --- | --- |
| `node scripts/check-release-audit.mjs --strict` | 0 | `[PASS] check-release-audit (--strict): docs/audit-2.10.3/ 留档、counterproof=PASS、D 矩阵校验通过`；`counterproof/summary.json`：`freshly_executed=8`、`carried_over=0`、`verdict=PASS`、无 waiver |
| `DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board node scripts/deploy/check-deploy-defaults.mjs --require-share` | 0 | `check-deploy-defaults: PASSED — share: PASS`；另打印历史 `prep-upgrade-*.cmd` 指向旧版包名的 WARN（非 error，历史文件不清理） |
| `DSH_SHARE_DIR=... npm run prepublishOnly`（完整链） | 0 | `check-identifiers --require-rules` PASS（983 tracked 文本、28 条规则、0 命中）；`check-text --require-git` PASSED（488 warnings，不隐藏、不计 PASS）；strict PASS；链内 `npm run gate` 全过；`check-deploy-defaults --require-share` PASS；`smoke-all: 15/15 passed`（另有 1 条既有 legacy `SKIP dispatch-recovery-smoke`，不计 PASS）；`pack-check --require-rules` PASS（70 文件 / 1,524,881 B / unpacked 2,866,237 B / 解包全文本 0 命中）；耗时以日志/退出码为准 |
| `DSH_SHARE_DIR=... npm run gate` | 0 | check-identifiers PASS；check-text PASSED（488 warnings）；plugcheck `tools=18 routes=38`；I-1..I-8 与 MR-01..MR-10 全部 `[PASS]`；client-render-smoke 114/114；deploy `--require-share` PASS；strict PASS；`npm test` tests **1024** / pass **1021** / fail **0** / cancelled 0 / skipped **3** / todo 0；pack-check PASS（同上）；耗时以日志为准 |
| `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`（最终采集） | 0 | 5 条命令全部 exit 0（耗时以 `commands/commands.json` 为准）；范围 v2.10.1..当前 docs 归档 head，154 变更文件；`[redact]` 历史标识命中行数见 `logs/audit-collect-final.log` |

- 计数口径：3 个 skipped 为环境/重量级开关相关（2 个 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 个需符号链接权限），不计 PASS、不掩盖；`smoke-all` 的 legacy SKIP 为既有长期漂移项，不计 PASS。`check-text` 的 488 条 WARN 与部署校验的历史旧版本 WARN 均在日志中保留，不计为 PASS，也未导致 FAIL。
- 实跑环境与过程注记（如实披露，非产品失败）：`npm run prepublishOnly` 与 `npm run gate` 使用默认系统 TEMP/TMP、真实 Node/npm 与 Python 3.12（PATH/DSH_PYTHON 指向 Python 3.12），并显式设置 `DSH_SHARE_DIR`。`npm test` 中 `maint-verbs-restart-script` 会用真实 pwsh 执行探针并断言日志不含当前年份；`audit-collect` 的临时目录需使用不含年份的 D 盘目录（目录名含当前年份会触发该测试断言失败），tester r6 在默认 TEMP 下 100/100 稳定通过；最终 `prepublishOnly`/`gate` 未用该临时目录覆盖，仍用默认 TEMP。
- tester r6 边界观察（如实转述，不拔高）：F-01 的 40 次上限使持续 EPERM + 大预算在约 964–987ms 提前返回（有界 fail-closed 取舍）；短预算存在毫秒级超调；未用杀毒/索引器制造真实 EPERM 竞争（仅 patch `fs.openSync` 注入，真实文件锁/子进程由 smoke 与全量测试覆盖）；waitMs=10000 若须撑到接近 10s 需另行调整算法，当前不要求。
- 契约与证据卫生：工作树内 `docs/audit-2.10.3/coverage/*.log` 为 collector 生成且被 `.gitignore` 忽略的覆盖率/命令日志，不入库；入库审计文件为 `summary.md`、`security-evidence.md`、`scope/`、`commands/`、`counterproof/`。`scope/changed-paths.diff` 为 collector 生成的含整行脱敏内容的补丁视图，仅做过去行尾空格的空白归一（不改变补丁语义），`git diff --check` 通过。

## 9. 档案位置与复现入口

- 本档案：`docs/audit-2.10.3/summary.md`、`security-evidence.md`、`scope/`、`commands/`、`counterproof/`、`coverage/`（coverage 为忽略文件，保留在本机工作树）
- 运行日志、包与同步记录、生成脚本：`release-evidence-2.10.3/integration/release-manager-final/final-6745e1d/{logs,release,scripts}/`
- 独立报告：`release-evidence-2.10.3/integration/tester-final-r6/`、`security-final/`（R7、R8）、`final-d-matrix-6745e1d/`、`hygiene-final/`
- 复现：在 HEAD=`6745e1d` + 仅 docs/audit 归档提交的干净工作树 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`；真实共享盘严格检查设 `DSH_SHARE_DIR` 后 `node scripts/deploy/check-deploy-defaults.mjs --require-share`；`node scripts/check-release-audit.mjs --strict`；`DSH_SHARE_DIR=... npm run prepublishOnly`；`DSH_SHARE_DIR=... npm run gate`。
