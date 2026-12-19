# v2.10.3 发布审计汇总（最终候选 6c91ef3）

- 版本：`2.10.3`（`package.json`）
- 代码候选 HEAD：`6c91ef330132ac105850ac78eac86373e7536a4f`（短 `6c91ef3`，parent `22159ff`；分支 `release/v2.10.3-consolidated`）
- 对比基线：`v2.10.1` = `7ffb147e61d4a2d2318642456081a7b6c653b0a8`
- 档案重建：2026-12-19（UTC+8 晚间，release-manager 在最终候选上重新采集；旧候选 7e07ecd/bd6fec4 的数字一律作废，不沿用）
- **当前裁决：`BLOCKED`（不具备发布条件；不得据此签 PASS）**
- 摘要：代码 + 本地自动化门禁全部实跑通过（见 §2、§5）；但 `check-release-audit --strict` 的硬性条件「本版本 D1–D8 真机新执行证据」在最终候选 6c91ef3 上缺失（`freshly_executed=0`、`carried_over=0`、无 waiver，且本版不接受 waiver），故 `counterproof/summary.json` 的 `verdict=BLOCKED`，严格检查与 `prepublishOnly` 均在此步失败。

## 1. 范围与档案绑定（六要素）

| 项 | 值 |
| --- | --- |
| 范围 | `git diff v2.10.1...6c91ef3` 触达的 tracked 文本文件（`scope/changed-files.txt`） |
| 文件数 | 变更文件 151 个（`git diff --shortstat` 报 153 files changed, 50256 insertions(+), 1464 deletions(-)，差异为 `.gitignore`、`.npmignore` 两个不在 `SCOPE_PATHS` 内的文件）；基线..候选共 42 个提交 |
| 规则版本 | 仓库内 `scripts/check-text.mjs`、`scripts/worker/check-identifiers.mjs`（dictionary 随候选 6c91ef3）；证据卫生引用 `evidence-hygiene-scan-final/1.1`（41 条规则） |
| 排除项 | 未扫描 git 历史旧提交全文、未跟踪/忽略文件、二进制与 `release-evidence-*`、外审副本、真实 profile/机器配置（本档案不涉）；`coverage/*.log` 被仓库 `.gitignore` 忽略，不入提交，实际文件在本机工作树 |
| 检查时间 | 2026-12-19 23:44（UTC+8）起 audit-collect 实跑；本文件生成于 2026-12-19 23:49（UTC+8） |
| 证据路径 | `docs/audit-2.10.3/`（本目录：`scope/`、`commands/`、`counterproof/`、`coverage/`、`security-evidence.md`、`summary.md`）；原始运行日志另存 `release-evidence-2.10.3/integration/release-manager-final/final-6c91ef3/logs/` |

说明：`docs/audit-2.10.3/` 此前在历史提交里带过旧候选的采集文件；本轮先以 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1` 在 6c91ef3 上整体重采覆盖（`scope/*`、`commands/*`、`counterproof/paths.json`、`counterproof/summary.json`），再以 `build-final-audit-paths.mjs` 写入文件级反证台账，最后以本文件替换旧 summary。旧 docs/audit-2.10.1、docs/audit-2.10.2 未改动。

## 2. audit-collect 实跑（6c91ef3，exit 0，56.4s）

命令：`node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`（在最终工作树、HEAD=6c91ef3、真实 Node v24.22.2 / Python 3.12.10 环境）。日志：`release-evidence-2.10.3/integration/release-manager-final/final-6c91ef3/logs/audit-collect.log`（exit 0）。

| # | 命令（简写） | exit | 耗时 | 关键输出（实跑） |
| --- | --- | --- | --- | --- |
| 1 | `node scripts/check-text.mjs` | 0 | 1.75s | `check-text PASSED（488 warning(s)）`；`WARN（488）` |
| 2 | `node scripts/plugcheck.mjs` | 0 | 0.50s | `PASS  name=@wfcj/dsh-job-board  tools=18  routes=38` |
| 3 | `node scripts/client-render-smoke.mjs` | 0 | 0.84s | `PASS  client-render-smoke：114/114 项（插件 v2.10.3 常显于面板标题区）` |
| 4 | `node --test test\worker\*.test.mjs`（115 个测试文件） | 0 | 49.6s | tests **1017** / pass **1014** / fail **0** / cancelled 0 / skipped **3** / todo 0；`duration_ms 49457.9103` |
| 5 | `node scripts/worker/pack-check.mjs` | 0 | 2.08s | `pack-check: PASS — @wfcj/dsh-job-board@2.10.3，70 文件 / 1523194 B（unpacked 2860962 B），解包全文本扫描 0 命中（含内置凭证规则）` |

计数口径说明：本次 unit-test 为 1017/1014/0/3 skip（tester r4 独立复跑同值）。3 个 skip 为环境/重量级开关相关（tester r4 注明：2 个 heavy 需 `DSH_HEAVY_EXEC_TESTS=1`、1 个需符号链接权限），不计 PASS、不掩盖。

## 3. 反证路径台账（counterproof）

- `counterproof/paths.json`：151 个变更文件各 1 条文件级路径项（CP-001..CP-151），状态计数：**EXECUTED 80 / UNEXECUTED 18 / NOT_APPLICABLE 53 / UNKNOWN 0**。粒度是文件级（是否被本轮真实自动化执行/断言加载），不是函数/分支覆盖，未采集 V8 覆盖率。
- UNEXECUTED 的 18 项：GitHub Actions 工作流 2 个（`.github/workflows/plugcheck.yml`、`public-release-gate.yml`，本轮无 push、远端未触发）+ 部署/安装类 `.ps1/.cmd` 16 个（`scripts/deploy/` 下除 `check-deploy-defaults.mjs` 外的脚本与 `scripts/*.ps1`）；它们仅有静态/结构单测证据（部署脚本 AST/模板断言 15/15、结构与行为探针等由 tester r4 实跑，不等同于在真实主机执行）。
- `counterproof/summary.json`：`freshly_executed=0`、`carried_over=0`、`unknown=0`、`verdict=BLOCKED`，`reason` 写明缺失项；无 `release-waiver.json`（本版 waiver 不允许，也未申请）。
- 生成器：`release-evidence-2.10.3/integration/release-manager-final/final-6c91ef3/scripts/build-final-audit-paths.mjs`（位于证据目录、不进入仓库；只写 `docs/audit-2.10.3/counterproof/{paths.json,summary.json}`）。

## 4. 最终发布包与共享盘镜像（本轮实跑）

| 项 | 值 |
| --- | --- |
| 最终 tgz | `release-evidence-2.10.3/integration/release-manager-final/final-6c91ef3/release/wfcj-dsh-job-board-2.10.3.tgz`，**1,523,194 B**，70 文件，SHA-256 `D7A4C35453914D9EA62C65BEBBCEDB91A7C44C002E4444B2149941E8E0727EEC`，SHA-1 `49ab4c3c0d2a009df0d2aee584f59e731e238b9c`（npm shasum），integrity `sha512-P4C6qG0gD7JXBwRgY8TvYJFzmRrUu//FmGNMqSgtGXFF1vXAXRj0AU46ZbfzDnHGuk0vuNavS/kMRDrrA5yIqA==` |
| 与 tester r4 一致性 | tester r4 在基线 22159ff 上独立打出的包（`integration/tester-final-r4/pack/`）同为 70 文件 / 1,523,194 B / SHA-256 `D7A4C354…7EEC` / 同 shasum 与 integrity；6c91ef3 相对 22159ff 仅一行文档计数改动，且本轮在 6c91ef3 上重新 `npm pack` 复现同指纹 |
| 同内容 zip | `.../final-6c91ef3/release/wfcj-dsh-job-board-2.10.3.zip`，1,559,061 B，70 条目，SHA-256 `64179F83DBDE20A41A251B96DE57AFFB2298CA055A276E25C36A87DD6841322F` |
| sha256 清单 | `.../final-6c91ef3/release/wfcj-dsh-job-board-2.10.3.tgz.sha256`（96 B，`<hash>  wfcj-dsh-job-board-2.10.3.tgz` + LF），SHA-256 `C72CC32866564AA934D41F2054F742C21864FE702E92200D9285BF3FE88F3414` |
| 包内排除项 | tar 清单 70 条目：0 个 `test/`、0 个 `docs/audit-2.10.3` 证据（docs 仅 `docs/api-contract.md`、`docs/operator-playbook.md`）、无本地规则/install-manifest/备份文件（`package/lib/install-manifest.js` 是产品代码，不是本机 `install-manifest.json`） |
| 共享盘镜像 | 共享目录（逻辑别名 `<SHARE_ROOT>/_tools/dsh-job-board`）已原子替换为本轮最终 tgz/zip/sha256 与 `prep-upgrade-2103.ps1/.cmd`；3 个漂移部署脚本（`upgrade-worker.ps1`、`install-agent-worker.ps1`、`fix-worker-1-after-boot.ps1`）已从最终工作树同步，其余 12 个 MIRRORED+RESTART 脚本比对一致无需改动；历史版本包（2.10.1/2.10.2 等）未动 |
| prep 脚本 | `prep-upgrade-2103.ps1` 4,739 B（实时共享版 SHA-256 `E1E14C7B06622CC2…`，仅 `$ExpectedSha256` 改为 `D7A4C354…7EEC`；不硬编码包名，按 `$Expect='2.10.3'` 拼包名；PowerShell Parser 语法错误 0）；`prep-upgrade-2103.cmd` 748 B SHA-256 `E5BB5DD978712CA9E31C7894C036D5B01A53815E9D5ED8A3BC741040B5CACF39`（CRLF 32 处、bare LF 0、非 ASCII 0；自检 `prep-upgrade-2103.ps1` 与 `wfcj-dsh-job-board-2.10.3.tgz` 存在、内嵌新 SHA-256）。证据内 `release/prep-upgrade-2103.ps1` 为脱敏存档副本（盘符路径替换为 `<REMOTE_SHARE>`/`<SHARE_PARENT>` 占位符，SHA-256 `6F9E1BFA6CE58268…`），`.cmd` 与实时共享版逐字节一致；实时生效以共享盘为准 |
| 同步记录 | `release/share-sync-record.json`（逐文件 bytes/同步前/同步后 SHA-256、原子替换方式）；写前备份保留在证据目录之外的本机目录（不入证据，避免共享盘绝对路径/机器代号污染） |
| 严格校验 | `DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board node scripts/deploy/check-deploy-defaults.mjs --require-share` → **exit 0**，`check-deploy-defaults: PASSED — share: PASS`，耗时 150ms，仅 15 条历史旧版 `prep-upgrade-2xx.cmd` 的「最新包不是它」WARN（非 error，未清理历史文件）；日志 `logs/check-deploy-defaults-require-share.log` |

## 5. 独立验收与安全结论（仅引用、不代签）

| 来源 | 哈希/绑定 | 结论（原文口径） | 边界 |
| --- | --- | --- | --- |
| tester r4 验收报告 | `integration/tester-final-r4/验收报告-r4.md`，SHA-256 `97D488A3A23F12BBB473FB64755AB7DBDF8C10EE30883190759EA6D43449032D`（本轮独立核验一致） | 6c91ef3 验收 **PASS**（仅代码 + 本地门禁）：npm test 1017/1014/0/3；smoke 15/15；定向回归 41/41；探针 24/24、9/9、11/11；deploy-defaults+inventory 30/30；deploy AST 15/15；identifiers 982 files/28 rules/0 hits；pack-check 70 文件/1,523,194 B/0 hits；check-text 488 warnings；plugcheck 18/38；check-ui-post-headers 8/2/0；check-invariants 8/8；check-maintenance-rules 10/10；client-render-smoke 114/114；required-cases 115 files/306 cases；deploy-redaction 4/4；solo-board-redact 8/8。tester r4 自报其 gate/prepublishOnly 实跑 exit 1 止于 release-audit，未计 PASS | 代码与本地门禁层；不含 D1–D8 真机、不含真实 GUI 人工/读屏、不含远端 CI、不是整版发布 PASS |
| security r6 final | `integration/security-final/final-security-report-r6-final-6c91ef3.md`，SHA-256 `7F305B46896902B0EF0D882806BFB3E1A7A76DAABDCC92E875829AB63EE84F71`（本轮独立核验一致） | 6c91ef3 相对 22159ff 仅一行 doc 计数；R6 增量代码安全 PASS：P0=P1=P2=P3=0；R5-P2-1、R5-P3-1 CLOSED | 仅代码安全层；报告声明不是整版发布批准，未执行真机/D1–D8 |
| hygiene-final（P1-1 证据卫生） | `integration/hygiene-final/cleanup-report.md`（修订 2）、`evidence-scan.json`（scannedAt 2026-12-19T14:49:39Z，规则 `evidence-hygiene-scan-final/1.1`，41 规则，scannedFiles 486 / 4,665,228 B，binarySkipped 16，hitCount 0，distinctFilesWithHits 0，byRule 空） | 清理完成并重扫 0 命中（文本扫描口径；二进制归档另有 16 个 npm 包成员内存扫描记录） | 由 hygiene 执行者产出，独立复核/签收归 Lead 与复核角色；本档案仅引用，不代为宣布全清（未扫 git 历史/其它目录/二进制解包全文） |

## 6. D1–D8 真机派工矩阵（最终候选 6c91ef3 上全部未重跑）

| 项 | 机器/通道/模式/模型 | 预期 | 当前状态 | 本轮已有证据 | 缺失原因 / 备注（需实质原因） |
| --- | --- | --- | --- | --- | --- |
| D1 | 本机 / exec | done, exit=0 | BLOCKED | 无绑定 6c91ef3 的 D1 记录；`integration/d1-host/` 与 `d1-local-exec.txt` 绑定的旧候选 | 最终候选 6c91ef3 未在本机执行 D1（本轮禁止改真实 profile / 重启真实主机），无本候选真机日志，故 BLOCKED 且不计 fresh |
| D2 | worker-1 / exec | done，note 带 worker:worker-1 | BLOCKED | 无绑定 6c91ef3 的 D2 记录；历史 D2 属于旧候选与旧包 | 需要在装有最终包 2.10.3（SHA-256 D7A4C354…7EEC）的远端 worker-1 真派 exec 并看终态，本轮无该证据，故 BLOCKED |
| D3 | worker-1 / agent / 空（auto） | 走本机 worker；done 或明确 agent-not-allowlisted | BLOCKED | 无绑定 6c91ef3 的 D3 记录 | 需最终包环境的 worker-1 真派 agent（auto）留存终态，本轮未运行真机，故 BLOCKED |
| D4 | worker-1 / agent / 本机清单内模型 | done，且 remote_id 为空 | BLOCKED | 无绑定 6c91ef3 的 D4 记录 | 需最终包环境的 worker-1 真派本机清单内模型并验证 remote_id 为空，本轮未运行真机，故 BLOCKED |
| D5 | worker-1 / agent / 云模型 | done 或可操作 blocked | BLOCKED | 无绑定 6c91ef3 的 D5 记录 | 需最终包环境的 worker-1 真派云模型看终态，本轮未运行真机，故 BLOCKED |
| D6 | worker-3 / agent / 云模型 | done 或可操作 blocked | BLOCKED | 无绑定 6c91ef3 的 D6 记录 | 需最终包环境的 worker-3 真派云模型看终态，本轮未运行真机，故 BLOCKED |
| D7 | 任意 / agent / 清单里不存在的模型 | 秒级 blocked，note 含「不在 … 在线清单」 | BLOCKED | 无绑定 6c91ef3 的 D7 记录 | 需最终包环境真派不存在模型并留存 blocked note，本轮未运行真机，故 BLOCKED |
| D8 | 任意 / maint / version | done，plugin=<ver> | BLOCKED | 无绑定 6c91ef3 的 D8 记录 | 需在已部署最终包 2.10.3 的机器经维护通道 version 回报 plugin=2.10.3，本轮未运行真机，故 BLOCKED |

## 7. 剩余阻断项与补采步骤（未闭环，不签 PASS）

1. **D1–D8 最终候选真机证据（硬阻断，不可豁免）**：在已安装最终包 2.10.3（tgz SHA-256 `D7A4C354…7EEC`，共享盘已同步）的机器上逐格真派一次并留存终态截图/板记录：
   - D1 本机 exec（需授权在本机安装/重启真实 profile，或由用户手动升级后用 `/api/board` 记录）；
   - D2–D5 在 worker-1（已升级到最终包）分别 exec、agent auto、agent 本机清单模型、agent 云模型；D6 在 worker-3 派 agent 云模型；
   - D7 任意机器派清单不存在的模型（秒级 blocked note）；D8 任意机器 maint `version` 回报 `plugin=2.10.3`。
   采完后把 8 行终态证据（job id、终态、note、remote_id 等）写入本目录并更新 `counterproof/summary.json` 的 `freshly_executed`/`verdict`，再重跑 `--strict`。
2. **真实 DSH GUI / 多视口 / 主题 / 缩放 / 键盘 / 读屏人工验收**：client-render-smoke 114/114 只是离线渲染断言，不等于真实 GUI 走查；需产品/人工签收。
3. **远端 GitHub Actions**：本轮无 push，`.github/workflows/*` 未触发（CP 台账 2 项 UNEXECUTED），首次云 CI 运行待发布后在远端观察。
4. **证据卫生 P1-1 独立复核与签收**：hygiene-final 已交清理报告与重扫 0 命中，需 Lead/独立复核签收归档；不属本档案自证。
5. **npm 两步 2FA 发布**：按约定由用户人工执行 `npm publish` 并输入 OTP，Lead/子代理不代跑；发布前不声称已发布成功。
6. **历史遗留 WARN**：共享目录 15 个旧版 `prep-upgrade-2xx.cmd` 指向旧包（`check-deploy-defaults` 仅 WARN，exit 0），不阻断严格检查，未清理。
7. **`coverage/*.log` 不入提交**：仓库 `.gitignore` 忽略 `*.log`，5 份覆盖日志存在于本机工作树，需以证据目录副本留档（见 `logs/` 与最终清单）。

## 8. 严格检查与 prepublishOnly 实跑记录（最终候选 6c91ef3）

（本节由 release-manager 在提交档案前先实跑 `--strict` 回填，随后在提交后的 clean 工作树上跑一次完整 `prepublishOnly`；原始输出与退出码同时保存于 `release-evidence-2.10.3/integration/release-manager-final/final-6c91ef3/logs/`，以日志文件为最终事实。）

- `node scripts/check-release-audit.mjs --strict`（在 6c91ef3 工作树实跑，138 ms）：**exit 1**，原始输出（日志 `logs/check-release-audit-strict.log`）：
  ```
  [FAIL] check-release-audit (--strict): docs/audit-2.10.3/ 审计留档或真机新鲜度校验未通过
    - counterproof/summary.json verdict 必须为 'PASS'，实际："BLOCKED"
    - 严格模式要求本版本真机新执行（freshly_executed > 0 且 carried_over === 0），实际：freshly_executed=0、carried_over=0；且未找到合法的用户批准豁免文件 docs/audit-2.10.3/counterproof/release-waiver.json
  ```
  该结果与预期一致：D1–D8 未在最终候选上执行，属诚实失败，不签 PASS。
- `npm run prepublishOnly`（在本档案提交后的干净工作树，HEAD = `6c91ef3` + 仅含 `docs/audit-2.10.3/**` 的审计归档提交，实跑环境：真实 Node v24.22.2 / Python 3.12.10、`DSH_SHARE_DIR=<SHARE_ROOT>/_tools/dsh-job-board`，未设 `DSH_SKIP_RELEASE_AUDIT` / 允许跳过开关）：**exit 1，耗时 8.46s**，按 npm 链式语义止于第 3 步 `check-release-audit --strict`。原始日志 `logs/prepublishOnly.log`（`logs/prepublishOnly.exit`=1；其中 `check-text` 输出的本机工作树绝对路径已按证据卫生规范替换为 `<FINAL_WORKTREE>` 占位符，其余逐字保留）。实跑结果：
  1. `node scripts/worker/check-identifiers.mjs --require-rules` → **exit 0**：`check-identifiers: PASS — 扫描 982 个 tracked 文本文件，0 命中（规则 28 条，含内置凭证规则）`
  2. `node scripts/check-text.mjs --require-git` → **exit 0**：扫描 925 个文件，`check-text PASSED（488 warning(s)）`（WARN 为历史审计长行等提示，不计 PASS 亦非失败）
  3. `node scripts/check-release-audit.mjs --strict` → **exit 1**（同 §8 上条：verdict=BLOCKED、freshly_executed=0、无合法豁免文件），链式 `&&` 由此终止
  4. 后续步骤 `npm run gate`、`check-deploy-defaults --require-share`（prepublishOnly 链内）、`npm run smoke`、`pack-check --require-rules`（链内）**本轮未在 prepublishOnly 内执行**（因第 3 步非零被链式短路），不计 PASS；其中 `check-deploy-defaults --require-share` 已单独实跑 exit 0 PASSED（§4），smoke 15/15、gate 其它子项与 npm test 1017/1014/0/3 由 tester r4 独立实跑记录（§5），audit-collect 五条命令本轮已实跑 exit 0（§2）。不绕过该失败、不改门禁、不使用任何 skip 开关。

## 9. 档案位置与复现入口

- 本档案：`docs/audit-2.10.3/summary.md`、`security-evidence.md`、`scope/`、`commands/`、`counterproof/`、`coverage/`
- 运行日志：`release-evidence-2.10.3/integration/release-manager-final/final-6c91ef3/logs/`
- 包与同步记录：`.../final-6c91ef3/release/`；构建/反证生成脚本：`.../final-6c91ef3/scripts/`
- 复现：在 HEAD=6c91ef3 的干净工作树 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1`；真实共享盘严格检查设 `DSH_SHARE_DIR` 后 `node scripts/deploy/check-deploy-defaults.mjs --require-share`；`node scripts/check-release-audit.mjs --strict`；`npm run prepublishOnly`（需真实 Node/Python 与 `TEMP` 可写）。
