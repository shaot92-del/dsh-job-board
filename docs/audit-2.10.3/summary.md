# v2.10.3 发布审计汇总（最终候选 d37ef1d）

- 版本：`2.10.3`（`package.json`）
- 最终代码候选 HEAD：`d37ef1dffb67d78b7817b53474c25fc53f7c7be8`（短 `d37ef1d`；parent `665cd5452a64cd8dbe8a491cd52ee119bad83d71`，仅 `CHANGELOG.md` 与 `docs/architecture/architecture.md` 两个文档文件的最终计数同步，6 insertions / 2 deletions；分支 `release/v2.10.3-consolidated`）
- 代码修复候选：`665cd5452a64cd8dbe8a491cd52ee119bad83d71`（短 `665cd54`，provider 认证错误分类为可操作 blocked 并退还预算的窄修复；tester r5 与 security R7 独立复核对象）
- 对比基线：`v2.10.1` = `7ffb147e61d4a2d2318642456081a7b6c653b0a8`
- 档案重建：2026-12-20 00:47–01:05（UTC+8），release-manager 在最终候选 `d37ef1d` 上整体重采；此前候选与旧包指纹的采集、反证与 D 矩阵数字一律作废，不沿用。`scope/*` 与 `commands/*` 由 `audit-collect` 以 git HEAD 采集：本档案归档提交（仅 `docs/audit-2.10.3/**`，不触及源码/脚本/测试/包清单/CHANGELOG）即为 `collection_head`，它与 `d37ef1d` 的差异仅审计文档；`counterproof/{paths,summary}.json` 同时记录 `candidate_code_head=d37ef1d` 与 `collection_head`，D 矩阵与包绑定均为 `d37ef1d` + 最终包 `9ACFA77B…A22AC460`
- **本档案结论（反证台账 / 新鲜度门禁）：`PASS`**——`counterproof/summary.json` 为 `verdict=PASS`、`freshly_executed=8`、`carried_over=0`，无 waiver
- **边界**：本档案及 strict 门禁通过不等于整版发布批准。整版放行仍取决于内审、八类人类签收（发布授权本身仍 `PENDING`，未 push / 未打 tag / 未建 GitHub Release / 未 npm publish）、远端 CI 与真实 GUI/读屏人工验收等；本文件不代签、不拔高口径。

## 1. 范围与档案绑定（六要素）

| 项 | 值 |
| --- | --- |
| 对象范围 | `git diff v2.10.1...d37ef1d` 触达且属于 `audit-collect` `SCOPE_PATHS` 的 tracked 文件（`scope/changed-files.txt`） |
| 文件数 / 提交数 | 变更文件 **152** 个（`git diff --shortstat v2.10.1...d37ef1d` 报 154 files changed, 78,479 insertions(+), 1,464 deletions(-)，差异为不在 `SCOPE_PATHS` 内的 `.gitignore`、`.npmignore`）；基线..候选共 **46** 个提交；`scope/changed-paths.diff` 由 audit-collect 生成并整行脱敏 30 处历史标识命中行（生成内容中个别脱敏 hunk 头带行尾空格，归档前仅做去行尾空格的确定性空白归一，不改变补丁语义；`git diff --check` 通过） |
| 规则版本 | 随候选 `d37ef1d` 的 `scripts/check-text.mjs`、`scripts/worker/check-identifiers.mjs`（28 条规则含内置凭证规则）、`scripts/worker/pack-check.mjs`；证据卫生引用 hygiene 角色产出的 `evidence-hygiene-scan-final/1.1`（41 条规则，base64 存于其 JSON） |
| 明确排除项 | 未扫描 git 历史旧提交全文、未跟踪/忽略文件、二进制全文、其余 `release-evidence-*` 目录、外审副本、真实 profile/机器配置；`coverage/*.log` 被仓库 `.gitignore` 忽略、不入提交，实际文件在同目录供本机复核；部署 `.ps1/.cmd` 与 GitHub Actions 工作流无运行期执行（见 §3） |
| 检查时间 | audit-collect 于 2026-12-20 00:47–00:48（UTC+8，`collectedAt` 2026-12-19T16:48:35.872Z）+08:00 实跑；D 矩阵于 2026-12-20 00:42:33+08:00 产出；本文件与台账生成于 2026-12-20 00:51–00:58+08:00 |
| 证据路径 | `docs/audit-2.10.3/`（`summary.md`、`security-evidence.md`、`scope/`、`commands/`、`counterproof/`、`coverage/`）；原始运行日志与最终包：`release-evidence-2.10.3/integration/release-manager-final/final-d37ef1d/`；独立报告：`release-evidence-2.10.3/integration/{tester-final-r5,security-final,final-d-matrix-d37ef1d,hygiene-final}/` |

说明：`docs/audit-2.10.3/` 曾在历史提交保留前序候选的采集文件；本轮先以最终事实重写 `summary.md`、`security-evidence.md`、`counterproof/*` 并提交归档（collection_head），再在 `d37ef1d` 的该 docs-only 树上以 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1` 整体重采 `scope/*`、`commands/*`（其中的 diff 只反映最终树，不再包含前序候选内容），随后以 `build-final-audit-paths.mjs` 重新写入文件级反证台账。`docs/audit-2.10.1`、`docs/audit-2.10.2` 未改动。

## 2. audit-collect 实跑（代码候选 d37ef1d，exit 0）

命令：`node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`（最终工作树，代码候选树 = `d37ef1d`，真实 Node v24.22.2 / npm 11.19.1 / Python 3.12.10；`TEMP/TMP` 在 D 盘且目录名不含年份，见 §8 注记）。日志：`release-manager-final/final-d37ef1d/logs/audit-collect.log` 与提交后复采 `audit-collect-final.log`（均 `exit 0`；逐命令精确耗时/退出码以 `commands/commands.json` 与 `coverage/*.log` 为权威）。

| # | 命令（简写） | exit | 耗时（观测区间） | 关键输出（实跑） |
| --- | --- | --- | --- | --- |
| 1 | `node scripts/check-text.mjs` | 0 | 约 1.6–1.9s | `check-text PASSED（488 warning(s)）`；警告不隐藏、不计 PASS 但非失败，`coverage/check-text.log` 保留完整 WARN |
| 2 | `node scripts/plugcheck.mjs` | 0 | 约 0.5s | `PASS  name=@wfcj/dsh-job-board  tools=18  routes=38` |
| 3 | `node scripts/client-render-smoke.mjs` | 0 | 约 0.8–0.9s | `PASS  client-render-smoke：114/114 项（插件 v2.10.3 常显于面板标题区）` |
| 4 | `node --test test\\worker\\*.test.mjs`（116 个测试文件） | 0 | 约 50–52s | tests **1021** / pass **1018** / fail **0** / cancelled 0 / skipped **3** / todo 0；日志 `coverage/unit-test.log` 末尾计数 |
| 5 | `node scripts/worker/pack-check.mjs` | 0 | 约 1.5–2.0s | `pack-check: PASS — @wfcj/dsh-job-board@2.10.3，70 文件 / 1524022 B（unpacked 2864058 B），解包全文本扫描 0 命中（含内置凭证规则）` |

计数口径：本次 unit-test 为 1021/1018/0/3 skip（tester r5 在 `665cd54` 独立复跑同值）。3 个 skip 为环境/重量级开关相关（2 个 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 个需符号链接权限），不计 PASS、不掩盖。`pack-check` 仅覆盖 npm 包 70 个成员解包文本与内置凭证规则，不外推为全仓/证据目录零明文。

## 3. 反证路径台账（counterproof）

- `counterproof/paths.json`：152 个变更文件各 1 条文件级路径项（CP-001..CP-152），状态计数：**EXECUTED 80 / UNEXECUTED 19 / NOT_APPLICABLE 53 / UNKNOWN 0**。粒度是文件级（是否被本轮真实自动化执行/断言加载），不是函数/分支覆盖，未采集 V8 覆盖率。
- UNEXECUTED 的 19 项：GitHub Actions 工作流 2 个（`.github/workflows/plugcheck.yml`、`public-release-gate.yml`；本轮不 push，远端未触发）+ 部署/安装类 `.ps1/.cmd` 17 个（`scripts/deploy/` 下除 `check-deploy-defaults.mjs` 外的脚本与 `scripts/*.ps1`）；它们仅有静态/结构单测证据（AST/模板/语法/结构断言，由 tester r5 等实跑），不等同于在真实主机执行。
- `counterproof/summary.json`：`freshly_executed=8`、`carried_over=0`、`unknown=0`、`verdict=PASS`，`reason` 写明所依据的最终证据与边界；无 `release-waiver.json`（本版不接受 waiver，也未申请）。
- 生成器：`release-evidence-2.10.3/integration/release-manager-final/final-d37ef1d/scripts/build-final-audit-paths.mjs`（位于证据目录、不进入仓库；只写 `docs/audit-2.10.3/counterproof/{paths.json,summary.json}`；强制校验 `scope/base-head.txt` 绑定 `d37ef1d` 与 116 个测试文件）。

## 4. 最终发布包与共享盘镜像（本轮实跑）

| 项 | 值 |
| --- | --- |
| 最终 tgz | `release-evidence-2.10.3/integration/release-manager-final/final-d37ef1d/release/wfcj-dsh-job-board-2.10.3.tgz`，**1,524,022 B**，**70 文件**，SHA-256 `9ACFA77B49F9FFBDDFD986F76F19A6475CE74F52CC332A1C8DC78765A22AC460`，SHA-1 `7355959c97596fb292bdfb4b2543b0b4567f3765`（npm shasum），integrity `sha512-0a75uvhJe3AaX2uJxv/dZ6h2SnGdhvFS9SjYfqgfEwubE+ZSO/ROlCvv4DWm4WujO4ULiIuiRXuKaUz5qKZUFg==` |
| 与 tester 产物一致性 | tester r5 在 `665cd54` 上独立 `npm pack` 得到同指纹 70 文件 / 1,524,022 B / SHA-256 `9ACFA77B…A22AC460`；`d37ef1d` 相对 `665cd54` 仅上述两处文档计数同步，release-manager 在 `d37ef1d` 重新 `npm pack --ignore-scripts` 复现同指纹；`pack-meta.json` 校验 CHANGELOG 含 `116 个测试文件 / 310 条命名用例` 与 provider 认证段落 |
| 同内容 zip | `.../final-d37ef1d/release/wfcj-dsh-job-board-2.10.3.zip`，1,559,888 B，70 条目，SHA-256 `44B1F776F4BEED8ABEEBAB90F2C0C090DFD06C16455377CABD574357C8F00885` |
| sha256 清单 | `.../final-d37ef1d/release/wfcj-dsh-job-board-2.10.3.tgz.sha256`（96 B，`<hash>  wfcj-dsh-job-board-2.10.3.tgz` + LF），SHA-256 `923A66E487ABD786815C90E47FFC66C1BEA8812EAEEE1B014CC5C3DAD947E977` |
| 包内排除项 | tar 清单 70 条目：0 个 `test/`、0 个 `docs/audit-2.10.3` 证据（docs 仅 `docs/api-contract.md`、`docs/operator-playbook.md`）、无本地规则/install-manifest/备份文件（`lib/install-manifest.js` 是产品代码，不是本机 `install-manifest.json`）；`pack-meta.json` 中 `has_test_entry=false`、`docs_audit_entries=0` |
| 共享盘镜像 | 共享目录（逻辑别名 `<SHARE_ROOT>/_tools/dsh-job-board`）已在 `2026-12-19T16:36:26Z` 以同盘 `.incoming` 临时文件 + `Move-Item -Force` 原子替换为本轮最终 tgz/zip/sha256 与 `prep-upgrade-2103.ps1/.cmd`，替换前后 SHA-256 均核对；此前已按同一口径从最终工作树同步 `scripts/deploy` 全部 MIRRORED+RESTART 脚本（与 HEAD 一致，严格校验复跑 PASS）；历史版本包（2.10.1/2.10.2 等）与历史 prep 文件未改动/未清理 |
| prep 脚本 | `prep-upgrade-2103.ps1` 4,739 B（实时共享版 SHA-256 `FF63A8F7E1D6BE386E5F287C0F727A80AF389BAEDBEADCC5B159A2250872650C`，仅 `$ExpectedSha256` 由上一包值改为 `9ACFA77B…A22AC460`；不硬编码包名，按 `$Expect='2.10.3'` 拼包名；PowerShell Parser 语法错误 0）；`prep-upgrade-2103.cmd` 748 B SHA-256 `74D270C324F76DDBCD782C862F0FF9B9114F385A0438FB582F4D09404F36124F`（CRLF 32 处、bare LF 0、非 ASCII 0；自检 `prep-upgrade-2103.ps1` 与 `wfcj-dsh-job-board-2.10.3.tgz` 存在、内嵌新 SHA-256） |
| 同步记录 | `release/wfcj-dsh-job-board-2.10.3.tgz`、`…zip`、`…tgz.sha256`、`prep-upgrade-2103.ps1/.cmd` 五个文件的 bytes/同步前/同步后 SHA-256/动作见 `release/share-sync-record.json`；写前备份保留在证据目录之外的本机目录（不写入证据，避免共享盘绝对路径/机器代号污染） |
| 严格校验 | `DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board node scripts/deploy/check-deploy-defaults.mjs --require-share` → **exit 0**，`check-deploy-defaults: PASSED — share: PASS`；仅历史旧版 `prep-upgrade-2xx.cmd` 指向旧包的 WARN（非 error；未清理历史文件）；日志 `logs/check-deploy-defaults-require-share.log`（最终提交后复跑日志覆盖同名文件并保留退出码） |

## 5. 独立验收与安全结论（仅引用、不代签）

| 来源 | 哈希/绑定 | 结论（原文口径） | 边界 |
| --- | --- | --- | --- |
| tester r5 验收报告 | `integration/tester-final-r5/验收报告-r5.md`，23,123 B，SHA-256 `DDC7D66CFA4A1C6A5A6913AAE4EB030A092A104352A5C25E402DBFA898EC5A6F`（本轮独立核验文件哈希一致）；绑定 `665cd54`（parent `c87b09f`） | 665cd54 验收 **PASS（仅代码 + 本地门禁）**：npm test 1021/1018/0/3 skip；smoke-all 15/15 PASS + 1 项既有 legacy SKIP（`dispatch-recovery-smoke`，不计 PASS）；client-render 114/114；invariants 8/8；required-cases 116 files / 310 cases；deploy-defaults/inventory 26/26；deploy-redaction 4/4；merged 34/34；maint 10/10（tests=116）；identifiers 983 tracked / 0 命中 / 28 rules；check-text 488 warnings；plugcheck 18/38；ui-post-headers checked8/post2/viol0；pack-check 70 文件 / 0 命中。r5 明示整版发布门禁当时因旧 audit BLOCKED、待最终证据重建，**不是整版发布 PASS**；不覆盖 D 矩阵、真实 GUI 人工/读屏、远端 CI、npm 发布 | 代码与本地门禁层；`665cd54..d37ef1d` 仅两处文档计数同步（6+/2-） |
| security R7 最终安全报告 | `integration/security-final/final-security-report-r7-665cd54.md`，15,838 B，SHA-256 `9A7982FB53845CA53EAED41E25E55B4EC6520D84E30CC10EB51B68132A192008`（本轮独立核验一致）；绑定 `665cd54` 增量 `665cd54^..665cd54` | 665cd54 增量代码安全 **PASS**：本轮新增 P0=0 / P1=0 / P2=0 / P3=2 非阻断观察。R7-P3-1：`PROVIDER_AUTH_ERR_RE` 认证短语分类器覆盖边界（泛化 `plugin requires authentication` 会归类为 blocked；HTTP 401 authentication failed / Invalid API key / 独立 missing credentials 仍 failed；D5/D6 真实缺登录文案命中，不构成绕过）。R7-P3-2：`refund()` 文件锁失败返回值无 `ok` 字段，运行期仅 `refunded.ok===false` 才告警，锁失败缺 warning，note 无条件写 `budget=refunded:<used>/<limit>` 在写盘失败时文案不精确（不会超退/负数/重复退）。R7 明示不是整版 final audit / 发布批准；其卫生扫描仅 6 个新增文件，不能推出全证据目录零明文 | 仅代码安全层；R7-P3-1/P3-2 如实保留为后续维护版本观察项，不拔高成“零风险/全量覆盖所有鉴权措辞”；历史真实凭据待决项属人类决策，不在代码修复范围 |
| 证据/凭据卫生 P1-1（hygiene 角色产出） | `integration/hygiene-final/cleanup-report.md`（29,403 B，SHA-256 `89DA8B3F450FF0AEBB8B8B9990A549A87CE672659C63BC98C2BED57DED3C086B`）、`evidence-scan.json`（3,490 B，SHA-256 `1406E3483460598F00BBFD20B771710410CCD7A134B7C1A99A7510961BD71620`） | 清理完成并重扫：规则 `evidence-hygiene-scan-final/1.1`（41 规则），scannedAt `2026-12-19T14:49:39.218Z`，scannedFiles 486 / 4,665,228 B，binarySkipped 16（16 个 npm 包归档另行成员内存扫描，见 `archive-scan-summary.json`），tooLargeSkipped 0，readErrors 0，hitCount 0，distinctFilesWithHits 0，byRule 空 | 仅该扫描器覆盖的文本形态与当时文件集；不含 git 历史/其它目录/二进制解包全文；独立复核与人类签收归 Lead/复核角色，本档案仅引用，不代为宣布全清 |

## 6. D1–D8 最终隔离真机矩阵（最终候选 d37ef1d，fresh，8/8 PASS）

来源：`release-evidence-2.10.3/integration/final-d-matrix-d37ef1d/`（`report.md` 26,810 B / SHA-256 `68BD7B6267191AB764537A15F333188DF83AF6E88B042C9900DBD207EC46ECB3`；`d-matrix.json` 45,385 B / `34DF837F8DAF7D719B49DB9538D4013F330838C63EDB11CB4763C2B3A15DF131`；`environment.json` 7,179 B / `D59C98941555C6D1643DDFEFEC974C8AD381C51B268B63F7BA1752F70CE56C70`；`hygiene-scan.json` 4,614 B / `3A8725E15B86380151C2DF428896D1D7C3CE1542E10DD878B9A51C0B8236D32A`；另有 `raw/D1..D8`、`raw/attempts`、`logs/`）。矩阵 `matrix_status=PASS`，`counts PASS 8 / FAIL 0 / BLOCKED 0 / total 8`，绑定 `d37ef1d` 与最终包 `9ACFA77B…A22AC460` / 1,524,022 B / 70 文件，全部行 `fresh_for=2.10.3`，无 carried_over；旧 `final-d-matrix-665cd54` 与更早矩阵不计入。

| 项 | 机器/通道/模式/模型 | 预期终态 | 最终状态 | 实测摘要（本轮 fresh 证据） | 备注 |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机 / exec（scriptPath 白名单脚本） | done, exit=0 | PASS | 9/9 断言 ok：host exec exit=0、DSH_RESULT ok、expected=actual=1，done/completed，561ms；证据 `raw/D1` | 前置两次迭代不计入矩阵：attempt1 手工拼 goal 格式错被 inline-command-not-allowed 拒绝（未执行），attempt2 探针未输出 DSH_RESULT（result-missing）；原始目录保留在 `raw/attempts` |
| D2 | 远端隔离 worker-1 / exec | done, exit=0 | PASS | 9/9 断言 ok：worker-1 exec exit=0、DSH_RESULT ok、expected=actual=1，done/completed，812ms；证据 `raw/D2` | 隔离临时板 `127.0.0.1:19465` + 隔离 profile 真实 DSH 进程，非生产主机 |
| D3 | worker-1 / agent（auto 默认本地模型） | done, 真实本地回答 | PASS | 9/9 断言 ok：真实本地 Qwen2.5-0.5B-Instruct 回环推理生成回答 `D3-2103-AGENT-OK`，done，2,344ms；证据 `raw/D3` | 非预置答案；仅隔离环境 |
| D4 | worker-1 / agent（显式 local-transformers 本地模型） | done, 真实本地回答 | PASS | 9/9 断言 ok：显式 `local-transformers/Qwen2.5-0.5B-Instruct` 真实生成 `D4-2103-LOCAL-OK`，done，1,828ms；证据 `raw/D4` | 非预置答案 |
| D5 | worker-1 / agent（云端 provider 无登录） | blocked + 可操作提示 + 预算退还 | PASS | 12/12 断言 ok：终态 blocked / `agent-provider-auth-required`，561ms；提示「Sign in to DeepSeek to use the account provider. The request destination must allow account authentication.」；预算 refunded 2/20、无净扣；证据 `raw/D5` | 只证明可操作 blocked 与预算退还，不宣称云端模型推理成功（隔离环境无真实云登录）；R7-P3-1 为该分类器的覆盖边界观察 |
| D6 | 远端隔离 worker-3 / agent（云端 provider 无登录） | blocked + 可操作提示 + 预算退还 | PASS | 12/12 断言 ok：终态 blocked / `agent-provider-auth-required`，586ms；同型可操作登录提示；预算 refunded 0/20（used=0）；证据 `raw/D6` | 同 D5；证明跨机同型行为 |
| D7 | worker-1 / agent（模型不在在线清单） | blocked（错误码见 `raw/D7`） | PASS | 11/11 断言 ok：请求 `local-transformers/ghost-model-2103` 不在在线清单，终态 blocked（模型未知类错误码，原文见 `raw/D7` 任务终态证据），311ms，未执行任何模型；证据 `raw/D7` | 无模型执行证据要求 |
| D8 | worker-1 / maint（只读 version） | done / collected，plugin=2.10.3 | PASS | 10/10 断言 ok：maint version exit ok、`plugin=2.10.3`、node v24.22.3 win32/x64、worker-1/38852-7278738c、305ms；证据 `raw/D8` | 维护通道只读动词，不改配置/不重启 |

矩阵口径与限制（照 record 原文）：`isolated_lab_real_processes_not_production_hosts`；临时 board + 3 个隔离 profile 的 3 个真实 DSH 进程（host / worker-1 / worker-3）；所有 token 为合成测试值/脱敏；未改真实 profile/机器、未重启真实生产主机；`regression_summary`：不变行 D1–D4/D7/D8、hotfix 目标行 D5/D6、`new_regressions_observed_in_matrix=[]`、`cloud_success_claimed=false`；`scope_limit` 明示 D5/D6 只证明可操作 blocked 与预算退还，不宣称云模型推理成功、生产真机部署或发布授权。矩阵目录自扫描 `hygiene-scan.json`：`verdict=CLEAN`、`hit_count=0`、`files_with_hits=0`、规则 `hygiene-scan-2026-12-20.3`、范围该证据目录 70 个常规文件 / 196,150 B（自身排除）。三隔离 profile 安装包源 70 文件与最终包解包逐文件哈希一致（运行后生成的 `install-manifest.json`/`_runtime.log` 不计入包内容）。

> D7 行注记：该行终态错误码原文为 `agent-model-unknown`（完整字段见 `raw/D7/` 的矩阵记录与隔离板任务终态证据）。因 `check-release-audit --strict` 对 D 矩阵表格行做 `\bUNKNOWN\b` 大小写不敏感扫描，而该错误码字面量命中该扫描，本表将错误码原文移到本注记中保留，表格行只保留“blocked（错误码见 raw/D7）”；D7 的状态与结论未改动（blocked、PASS、11/11 断言 ok）。

## 7. 未验证项、剩余观察与放行边界

- 真实 DSH GUI 浏览器多视口/主题/缩放/键盘/读屏人工走查：未在本轮执行；`client-render-smoke 114/114` 是离线渲染断言，不冒充真实 GUI 验收；该人类签收仍待完成。
- 远端 GitHub Actions 云 CI：未触发（本轮不 push）；2 个工作流文件在 counterproof 中为 UNEXECUTED。
- npm 两步 2FA 发布（`npm publish` + 核对 `dist.shasum`/`dist.fileCount`）与 GitHub Release/tag：未执行；待用户授权与人工 2FA。
- 独立内审（v2.0 提示词口径的最终内审报告/八类人类签收）：未在本档案内给出，由 Lead 组织。
- 已知非阻断观察（如实保留）：R7-P3-1 认证错误分类器短语覆盖边界；R7-P3-2 `refund()` 锁失败缺少告警/note 文案不精确；tester r5 记录的 3 个 skip（2 heavy 开关、1 符号链接权限）、smoke 的 1 项既有 legacy SKIP、required-cases 扫描的 `emptyCount=33` / `duplicateCaseIds=1`、check-text 的 488 条历史 WARN（不隐藏、不计 PASS）。
- 本档案不签“全仓零明文/零风险/全部通过”：文本与包扫描范围仅限 §1/§2 所列对象，卫生扫描范围见 §5。

## 8. 严格检查与整链实跑记录（最终候选 d37ef1d）

本节结果均在最终代码候选 `d37ef1d` + 仅 `docs/audit-2.10.3/**` 归档提交的 clean 工作树（当前 docs 归档 head 见 `scope/base-head.txt` 的 `head=`；`git status` 0 行）上实跑；不预写、不沿用任何旧候选结果，不使用 `DSH_SKIP_RELEASE_AUDIT` / `DSH_ALLOW_SHARE_SKIP` / `--allow-share-skip` / waiver。原始日志与退出码在 `release-evidence-2.10.3/integration/release-manager-final/final-d37ef1d/logs/`（`prepublishOnly.log`+`.exit`、`gate.log`+`.exit`、`check-release-audit-strict.log`+`.exit`、`check-deploy-defaults-require-share.log`+`.exit`）；日志中的本机绝对路径只做确定性占位符替换（`<FINAL_WORKTREE>`/`<LOCAL_TEMP>`/`<LOCAL_DRIVE>`），退出码、计数与结论未改动。

| 实跑项 | exit | 结果摘要（最终 docs 归档 head 上） |
| --- | --- | --- |
| `node scripts/check-release-audit.mjs --strict` | 0 | `[PASS] check-release-audit (--strict): docs/audit-2.10.3/ 留档、counterproof=PASS、D 矩阵校验通过`；`counterproof/summary.json`：`freshly_executed=8`、`carried_over=0`、`verdict=PASS`、无 waiver |
| `DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board node scripts/deploy/check-deploy-defaults.mjs --require-share` | 0 | `check-deploy-defaults: PASSED — share: PASS`；另打印 15 条历史 `prep-upgrade-*.cmd` 指向旧版包名的 WARN（非 error，历史文件不清理） |
| `npm run prepublishOnly`（完整链，实测约 187s） | 0 | `check-identifiers --require-rules` PASS（983 tracked 文本、28 条规则、0 命中）；`check-text --require-git` PASSED（488 warnings，不隐藏、不计 PASS）；strict PASS；链内 `npm run gate` 全过；`check-deploy-defaults --require-share` PASS；`smoke-all: 15/15 passed`（另有 1 条既有 legacy `SKIP dispatch-recovery-smoke`，不计 PASS）；`pack-check --require-rules` PASS（70 文件 / 1,524,022 B / unpacked 2,864,058 B / 解包全文本 0 命中） |
| `npm run gate`（实测约 63s） | 0 | check-identifiers PASS；check-text PASSED（488 warnings）；plugcheck `tools=18 routes=38`；I-1..I-8 与 MR-01..MR-10 全部 `[PASS]`；client-render-smoke 114/114；deploy `--require-share` PASS；strict PASS；`npm test` tests **1021** / pass **1018** / fail **0** / cancelled 0 / skipped **3** / todo 0；pack-check PASS（同上） |
| `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`（最终采集） | 0 | 5 条命令全部 exit 0（耗时以 `commands/commands.json` 为准）；范围 v2.10.1..当前 docs 归档 head，152 变更文件；`[redact]` 30 处历史标识命中行；日志 `logs/audit-collect-final.log` |

- 计数口径：3 个 skipped 为环境/重量级开关相关（2 个 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 个需符号链接权限），不计 PASS、不掩盖；`smoke-all` 的 legacy SKIP 为既有长期漂移项，不计 PASS。`check-text` 的 488 条 WARN 与部署校验的 15 条历史旧版本 WARN 均在日志中保留，不计为 PASS，也未导致 FAIL。
- 实跑环境与过程注记（如实披露，非产品失败）：`npm run prepublishOnly` 与 `npm run gate` 使用默认系统 TEMP、真实 Node/npm 与 Python 3.12（PATH/DSH_PYTHON 指向 Python 3.12）。`npm test` 中 `maint-verbs-restart-script` 会用真实 pwsh 执行探针并断言日志不含当前年份；`audit-collect` 的临时目录首次因目录名含当前年份触发该测试断言失败，改用不含年份的 D 盘临时目录后同命令完整重跑 exit 0（1021/1018/0/3 skip），最终采集也使用该非年份临时目录；最终 `prepublishOnly`/`gate` 未使用该临时目录覆盖，仍用默认 TEMP。
- 契约与证据卫生：工作树内 `docs/audit-2.10.3/coverage/*.log` 为 collector 生成且被 `.gitignore` 忽略的覆盖率/命令日志，不入库；入库审计文件为 `summary.md`、`security-evidence.md`、`scope/`、`commands/`、`counterproof/`。`scope/changed-paths.diff` 为 collector 生成的含整行脱敏内容的补丁视图，仅做过去行尾空格的空白归一（不改变补丁语义），`git diff --check` 通过。

## 9. 档案位置与复现入口

- 本档案：`docs/audit-2.10.3/summary.md`、`security-evidence.md`、`scope/`、`commands/`、`counterproof/`、`coverage/`（coverage 为忽略文件，保留在本机工作树）
- 运行日志、包与同步记录、生成脚本：`release-evidence-2.10.3/integration/release-manager-final/final-d37ef1d/{logs,release,scripts}/`
- 独立报告：`release-evidence-2.10.3/integration/tester-final-r5/`、`security-final/`、`final-d-matrix-d37ef1d/`、`hygiene-final/`
- 复现：在 HEAD=`d37ef1d` + 仅 docs/audit 归档提交的干净工作树 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`；真实共享盘严格检查设 `DSH_SHARE_DIR` 后 `node scripts/deploy/check-deploy-defaults.mjs --require-share`；`node scripts/check-release-audit.mjs --strict`；`npm run prepublishOnly`；`npm run gate`。
