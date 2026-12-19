# v2.10.3 发布审计汇总（最终候选 7e07ecd；真机 D1–D8 未在最终候选重跑）

- **版本 / 代码候选**：`@wfcj/dsh-job-board@2.10.3`；分支 `release/v2.10.3-consolidated`；代码候选 HEAD `7e07ecd206c33ec110b1c6c6979a237d1a3a7aa2`；父提交 `df8524c18d9ccd36f5564469e2f976852eb38918`；基线 tag `v2.10.1`（`7ffb147e61d4a2d2318642456081a7b6c653b0a8`）。
- **档案绑定**：本档案由 `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1` 在代码候选 `7e07ecd` 的 clean 工作树上重采（exit=0），采集时间 `2026-12-19T14:16:26Z`（base-head）～`2026-12-19T14:17:03Z`（commands，UTC）。随后仅新增本 `docs/audit-2.10.3/` 审计留档文件；审计文件的归档提交不改变任何代码、测试、门禁或发布包内容（npm 包不含 `docs/audit-*`）。
- **当前裁决**：**BLOCKED（不可发布）**。`counterproof/summary.json` 为 `verdict=BLOCKED`、`freshly_executed=0`、`carried_over=0`；`check-release-audit --strict` 实际 exit=1（见 §8）。无 waiver，本版 `waiver_allowed_this_release=false`，不沿用 2.10.2 豁免，不沿用旧候选 D 证据。
- **已真实完成（与本档案分开记录，不替代 D1–D8）**：tester r3 在 `7e07ecd` 上代码与本地门禁 PASS（非整链发布 PASS）；release-manager 重新 `npm pack`、生成 zip/校验和/prep 脚本、同步真实共享目录并跑 `check-deploy-defaults --require-share` exit 0；audit-collect 5 条覆盖命令全部 exit 0。
- **未关闭阻断**：① 真机/等价通道 D1–D8 未在最终候选与最终包上重跑（本档案最直接阻断）；② 独立安全终审总体 **FAIL**，唯一阻断为证据/隐私卫生 P1-1（证据目录含个人目录/私网地址形态的日志与 profile 备份副本，凭据值为 `<redacted>` 占位，非代码漏洞；由 release-hygiene 负责处置，尚未关闭）；③ 真实 DSH GUI/读屏人工验收未由本档案验证；④ 远端 GitHub Actions 未触发；⑤ 发布动作（push/tag/GitHub Release/npm publish）均未执行且需用户明确授权。

## 1. 范围与档案绑定

| 项目 | 实际值 |
|---|---|
| 代码候选 HEAD | `7e07ecd206c33ec110b1c6c6979a237d1a3a7aa2` |
| 父提交 | `df8524c18d9ccd36f5564469e2f976852eb38918` |
| 基线 tag / SHA | `v2.10.1` / `7ffb147e61d4a2d2318642456081a7b6c653b0a8` |
| 版本 | `2.10.3` |
| 采集命令 | `node scripts/audit-collect.mjs --version 2.10.3 --base v2.10.1` |
| 采集退出码 | `0`（耗时约 38.1s；环境需真实 Python 3.12 前插 PATH 并设 `DSH_PYTHON`，临时目录指向空间充足磁盘） |
| `scope/base-head.txt` | `base=v2.10.1`, `base_sha=7ffb147e…`, `head=7e07ecd206c33ec110b1c6c6979a237d1a3a7aa2`, `collected_at=2026-12-19T14:16:26.393Z` |
| 审计范围路径 | `scope/changed-files.txt` 共 **141** 文件（`git diff --name-only v2.10.1...HEAD` 为 143 文件，`SCOPE_PATHS` 排除 `.gitignore`、`.npmignore` 两个打包/忽略配置） |
| 全量范围统计 | `git diff --shortstat v2.10.1...7e07ecd` = **143 files changed, 22423 insertions(+), 1453 deletions(-)**；区间内 36 个提交 |
| `scope/changed-paths.diff` | 1,699,922 B；collector 整行脱敏 30 处历史标识命中行（仅作用于 diff，新树门禁不变）；写后自检 0 命中 |
| 本档案声明 | 不沿用 777855a / bd6fec4 的采集数字、共享盘记录或 D 证据；不修改门禁脚本、不造 waiver、不填假计数 |

## 2. 五条覆盖命令（全部在 7e07ecd 上重采，exit 0）

| 命令 | exit | 关键结果 | 日志 |
|---|---:|---|---|
| `node scripts/check-text.mjs` | 0 | `check-text PASSED（488 warning(s)）`（含历史审计留档长行告警，不影响退出码） | `coverage/check-text.log` |
| `node scripts/plugcheck.mjs` | 0 | `PASS  name=@wfcj/dsh-job-board  tools=18  routes=38` | `coverage/plugcheck.log` |
| `node scripts/client-render-smoke.mjs` | 0 | `PASS  client-render-smoke：114/114 项（插件 v2.10.3 常显于面板标题区）` | `coverage/smoke-client.log` |
| `node --test`（collector 按白名单展开 `test\worker\*.test.mjs`） | 0 | `tests 1013 / pass 1010 / fail 0 / cancelled 0 / skipped 3 / todo 0`（duration 32.5s） | `coverage/unit-test.log` |
| `node scripts/worker/pack-check.mjs` | 0 | `pack-check: PASS — @wfcj/dsh-job-board@2.10.3，70 文件 / 1522356 B（unpacked 2862838 B），解包全文本扫描 0 命中（含内置凭证规则）` | `coverage/pack-check.log` |

补充说明：collector 的 5 条命令**不是**完整发布门禁，不替代 `check-identifiers --require-rules`、`check-release-audit --strict`、真实共享盘 `--require-share`、完整 `npm run smoke` 与 D1–D8 真机证据。3 条 skipped 未计 PASS，属于既有环境/重型用例跳过（同 tester r3 报告：全量单测 1013/1010/0/3）。首次 collector 运行因默认 PATH 的 `python` 解析到 WindowsApps 别名导致 ALLFIX-H05-2 报告 `python must be available… 9009 !== 0`（unit-test exit 1）；将真实 Python 3.12.10 目录前插 PATH 并设 `DSH_PYTHON` 后重跑全绿，本档案记录的是重跑结果与真实环境，不隐藏首次失败。

## 3. 反证路径状态（文件级 141 条）

| 状态 | 数量 | 说明 |
|---|---:|---|
| `EXECUTED` | 80 | 最终候选 7e07ecd 上有真实自动化执行/断言证据（`npm test` 1013/1010/0/3、`npm run smoke` 15/15、静态/安全/打包门禁或本轮 audit-collect 等）；逐项 `evidence` 见 `counterproof/paths.json` |
| `UNEXECUTED` | 17 | 2 个 GitHub Actions 工作流（远端未触发）+ 15 个部署/安装/运维脚本（仅静态/结构断言，本轮未在真实环境执行） |
| `NOT_APPLICABLE` | 44 | 纯文档/历史审计留档/非执行元数据（含 `test/required-cases.json` 账本、`package.json`、忽略配置），已注明仅静态核对 |
| `UNKNOWN` | 0 | 无未分类项 |

`UNEXECUTED` 的 CP 编号：`CP-001`、`CP-002`（`.github/workflows/*`）；`CP-075`、`CP-077`～`CP-088`、`CP-091`、`CP-092`（`scripts/deploy/*.ps1/.cmd` 与 `scripts/enable-maint-write.ps1`、`scripts/install-board.ps1`、`scripts/remove-old-package.ps1`、`scripts/set-team-config.ps1`）。

口径限制（不夸大）：本表是**文件级**路径项，每条证据明确写出「未采集 V8 逐行覆盖率，不声称分支/行全覆盖」；`EXECUTED` 仅表示该文件被对应测试/烟测/门禁加载或断言，不等于新增的每个分支都被覆盖。`UNEXECUTED` 不视为反证通过，也不替代 D1–D8。

## 4. 最终包指纹与共享盘记录

- 最终包位置（中性相对路径）：`release-evidence-2.10.3/integration/release-manager-final/release/wfcj-dsh-job-board-2.10.3.tgz`。
- 大小 **1,522,356 B**；SHA-256 **`2F1367A922C20ED61D8EDB11C7C75AC9AEF00F66CD91CE9FAB7CC8BA50F8B48A`**（与 tester r3 独立 `npm pack` 产物逐字节一致）；npm shasum（sha1）`d075912c203f71b1f8752e13ca2c7ca7e9b7204b`；entryCount 70；unpacked 2,858,638 B。
- `wfcj-dsh-job-board-2.10.3.tgz.sha256` 96 B（内容 `2f1367a9…b48a  wfcj-dsh-job-board-2.10.3.tgz`，SHA-256 `e469dc337d9cad9f084fc97aae9b2cf85af1d7ea4a4df5963d1cb6076c1e91db`）。
- `wfcj-dsh-job-board-2.10.3.zip` **1,573,138 B**，SHA-256 `b29a4cd600f6c4edac1464c985dc6821a35ae396c0a0338b05983f75743d409d`，70 entries，与 tgz 逐条目同字节。
- 包内容核对：0 个 `test/`、0 个 `docs/audit*` 证据、0 个 `install-manifest.json`、0 个本地规则文件；包内 docs 仅 `api-contract.md`、`operator-playbook.md`。
- prep 脚本：`prep-upgrade-2103.ps1`（4,739 B，SHA-256 `290efd5b3c82222923a7691888496d448ecf8201f3b1dc92c171bd657b44bb9d`，语法错误 0，`$ExpectedSha256` 等于最终包哈希，自动扫描最新 2.10.3 tgz，不硬编码整包名）；`prep-upgrade-2103.cmd`（748 B，SHA-256 `ee31056b4208d312a9fba540bbde71f02a7701037913d3e0bb88361df1ee3dbe`，CRLF=32、bareLF=0、非 ASCII=0）。
- 共享盘同步：本轮向真实共享目录写入 20 个文件（13 个 `MIRRORED_SCRIPTS`、2 个 `RESTART_SCRIPTS`、最终 tgz/sha256/zip/prep ps1/prep cmd），逐文件 `sha_after == repo_sha` 全部一致；同步前的旧候选 2.10.3 产物（75 候选包 1,502,586 B / `935C468E…698E` 及其 prep 脚本等）已备份到 `release-evidence-2.10.3/integration/release-manager-final/backup-share/`（20 条清单）；历史 2.10.1/2.10.2 包未覆盖。记录：`release-manager-final/logs/share-sync-manifest.json`。
- 严格检查：在最终候选工作树执行 `DSH_SHARE_DIR=<共享目录> node scripts/deploy/check-deploy-defaults.mjs --require-share`，**exit=0**，末行 `check-deploy-defaults: PASSED — share: PASS`；仅 15 条旧版 `prep-upgrade-*.cmd` 仍指向各自旧包的 WARN，无 error。日志：`release-manager-final/logs/check-deploy-defaults-require-share.log`（`.exit`=0）。未使用 `--allow-share-skip` / `DSH_ALLOW_SHARE_SKIP`。共享盘 `README-升级.md` 仍描述旧版本（范围外未改，不视为发布门禁）。

## 5. 独立测试与安全结论（引用，不篡改）

- tester r3 裁决：**PASS（仅限“代码与本地门禁”范围）**，不是整链发布 PASS。全量 `npm test` exit 0（1013/1010/0/3）、`npm run smoke` exit 0（15/15 PASS + 1 项既有 legacy SKIP 不计 PASS）、ALLFIX-H07 定向 5/5、独立 mock 探针 probes-shell-r2 17/17 与 probes-shell-r3 23/23、identifiers 973 tracked 文本 / 0 命中 / 28 规则、pack-check 70 文件 / 1,522,356 B / 0 命中。证据：`release-evidence-2.10.3/integration/tester-final-r3/验收报告-r3.md` 及原始日志。tester r3 另记录 gitignored 本地 `install-manifest.json` 全量哈希有 2 条测试文件过期（运行时 4 个关键文件校验通过；该文件不入 npm 包），属非阻断观察，本档案不改写为“全量哈希通过”。
- security-reviewer 终审（前置报告针对 `df8524c`，增量附录针对 `7e07ecd`）：**总体 FAIL**，唯一阻断为 **P1-1 证据/隐私卫生**（非代码漏洞）；**代码安全层 PASS_WITH_DEFERRED**。当前未关闭计数：P0=0、P1=1、P2=1、P3=3（`df8524c` 时 P2-1 祖先链深度 fail-open 已在 `7e07ecd` 关闭并经附录复核；剩余 P2-2、P3-1、P3-2、P3-3 为非阻断/延期项）。详见 `security-evidence.md` 与 `release-evidence-2.10.3/integration/security-final/`。
- 未越界声明（相对 v2.10.1）：`docs/audit-2.10.3/` 之外无 tracked 源码/测试/门禁改动由本档案引入；本档案不主张“全仓/证据目录零明文”，只陈述已实际执行并留痕的检查。

## 6. 发布证据 D1–D8（最终候选 7e07ecd 上均未重跑 → 全部 BLOCKED）

**关键事实**：此前留档的 D 证据绑定的是旧候选与旧包（`bd6fec4` / `777855a` 与 70 条目的 `935C468E…698E` tgz）：例如 `release-evidence-2.10.3/integration/d1-local-exec.txt` 明确写 `candidate_head: bd6fec4…`、`package_sha256: 935C468E…698E`；`integration/d1-host/` 的安装/重启日志时间为旧候选验收窗口（12:25–12:48）；旧 `summary.md` 记录的 worker-A `bd-tw*` 任务与 host `bd-tx*` 任务亦为 `777855a` 时段。最终代码候选 `7e07ecd` 与最终包 `2F1367A9…B48A` 之后没有新的安装、重启或真机任务回执可核。因此本档案对 D1–D8 全部记 **BLOCKED（未在最终候选/最终包上执行）**，`freshly_executed=0`、`carried_over=0`，不沿用旧记录、不创建 waiver。

| 项目 | 定义 | 当前状态 | 机器/通道 | 已有真实证据（仅限最终候选/最终包） | 缺失项 / 备注 |
|---|---|---|---|---|---|
| D1 本机 exec/本机通道验收 | host（或等价 host 通道）在最终候选/最终包上执行 exec 验收 | BLOCKED | host / 等价本地 exec 通道 | 无（最终 HEAD 与最终包上无新回执） | 需在最终包安装/重启后的新实例上派发 exec 探针并回传 task_id/status/exit/result；旧 bd6fec4 的 local-exec 记录与 777855a 的 host 任务不计入本档案 |
| D2 远端 exec 通道探针 | 远端 worker A 在最终包上执行 `scriptPath` exec | BLOCKED | 远端 worker A | 无（最终 HEAD 与最终包上无新回执） | 需在安装最终包 2F1367A9…B48A 并重启后的远端 worker 新实例上实跑 exec 探针，回传任务记录与实例标识 |
| D3 远端 agent 默认模型 | 远端 worker A 默认/auto 模型 agent 验收 | BLOCKED | 远端 worker A | 无（最终 HEAD 与最终包上无新回执） | 需在新实例上以默认模型派发 agent 任务并回传 answer、result.ok、预算与 session/实例 |
| D4 远端 agent 本机清单模型 | 远端 worker A 指定本机在线清单模型 | BLOCKED | 远端 worker A | 无（最终 HEAD 与最终包上无新回执） | 需在新实例上指定本机清单模型实跑 agent 并回传任务记录 |
| D5 远端 agent 云模型 | 远端 worker A 使用云模型 | BLOCKED | 远端 worker A | 无（最终 HEAD 与最终包上无新回执） | 需在新实例上以云模型实跑 agent 并回传任务记录 |
| D6 第二远端 worker | 第二台远端 worker B 完成 agent 验收 | BLOCKED | 远端 worker B（第二远端） | 无（最终 HEAD 与最终包上无新回执） | 必须在 worker B 独立执行并回传，不得用 worker A 或 host 结果替代；建议同时补其 version 探针 |
| D7 不存在模型 fail-closed | 远端 worker 对不存在模型 fail-closed 拒绝 | BLOCKED | 远端 worker | 无（最终 HEAD 与最终包上无新回执） | 需在最终包新实例上用不存在模型名派发，回传预期 `status=blocked`、真实 reason 与 task_id；`blocked` 为预期安全拒绝，不是发布失败 |
| D8 版本与实例探针 | 最终包部署重启后多机维护通道 `version` 探针报告 `plugin=2.10.3` 与新实例 | BLOCKED | host 与远端 worker | 无（最终 HEAD 与最终包上无新回执） | 需在安装最终包并重启后的 host 与各 worker 上调用维护通道 `version`，回传 `plugin=2.10.3`、新 pid/实例标识（旧 host 28724 与旧 worker 实例均绑定旧候选，不计） |

> 以上 8 行全部 BLOCKED；`freshly_executed=0`、`carried_over=0` 如实记录；无 waiver。`counterproof/summary.json` 的 `reason` 写明同一结论。

## 7. 剩余阻断与可执行补采步骤

1. **D1–D8 在最终候选/最终包上重跑（P0-3 真机证据门）**：
   - 先由有权限的人把最终包 `wfcj-dsh-job-board-2.10.3.tgz`（1,522,356 B / SHA-256 `2F1367A9…B48A`）部署到目标 host/worker（共享盘同名包已逐字节一致，prep 脚本 `prep-upgrade-2103.ps1/.cmd` 就绪），重启 DSH 并以新实例回传 version 探针（D8）。
   - 在最终包新实例上依次执行：D1（host 或等价本地 exec 通道 exec 探针，记录 task_id、mode=exec、status=done、exit=0、result.ok）；D2（远端 worker exec 探针）；D3/D4/D5（默认模型、本机清单模型、云模型 agent，记录真实 model 与 answer）；D7（不存在模型名，记录预期 blocked 与真实 reason）；D6（第二远端 worker B 独立 agent 验收）。每条回执须含 `fresh_for: "2.10.3"`、最终包 SHA-256、实例标识与原始时间。
   - 回执到位并独立核对后，方可由审计责任人更新 `counterproof/summary.json`（`freshly_executed=N`、`verdict=PASS`）与 `summary.md`/`security-evidence.md`，再重跑 `node scripts/check-release-audit.mjs --strict` 留日志。当前阶段不得预填。
   - 旧 bd6fec4 / 777855a 的 D 证据与任务记录保留为历史轨迹，但不能计入最终候选新鲜度。
2. **P1-1 证据/隐私卫生（由 release-hygiene 处置，不在本档案写权限内）**：
   - 待处置对象（相对 `release-evidence-2.10.3/integration/`）：`d1-host/` 的 profile 备份副本（含 `channelSecrets`/`token` 键，值已 `<redacted>`，但仍有个人目录与私网地址形态字段）与安装/重启日志；`release/superseded-bd6fec4/npm-pack.log`；`tester/`、`tester-final/`、`tester-final-r2/`、`tester-r2/` 部分日志中的个人路径/示例内网地址（大量命中为测试夹具，需在扫描说明中区分）。
   - 建议步骤：把原始 profile 备份移出证据目录或替换为仅含必要白名单字段的脱敏摘要；对相关日志做个人目录/私网地址占位符归一化，保留等价证据不删证；对整个证据目录重跑递归凭据/隐私扫描并留 0 命中日志（测试夹具排除项逐条列明）；处置完成后由 security-reviewer 复核关闭 P1-1。本档案只扫描自身文档/生成的日志，不声称整个证据目录已清零。
3. **真实 DSH GUI/读屏与产品体验走查**：窄屏/宽屏、浅色/深色、键盘与读屏、桌宠与弹窗边界、面板可开/派工不白屏/任务终态等需在真实 DSH GUI 与读屏环境人工走查并留档；客户端渲染烟测 114/114 与单测不替代真实 GUI/读屏验收。
4. **远端 CI**：`.github/workflows/plugcheck.yml`、`public-release-gate.yml` 本轮未触发（CP-001/CP-002），需在授权 push 后观察远端运行结果。
5. **发布动作本身**：push、tag、GitHub Release、npm publish 均未在本轮执行；须在以上证据门通过并获得用户明确授权后按发布程序进行。npm 发布仍需用户人工两步（含 OTP），Lead/子代理不代跑 `npm login`/`npm publish`。

## 8. 当前严格校验实际输出（exit=1）

在最终代码候选 `7e07ecd`（及仅新增审计文件的归档提交）上运行：

```text
DSH_SHARE_DIR=<共享目录> node scripts/check-release-audit.mjs --strict
```

实际结果（完整 stdout/stderr 见 `release-evidence-2.10.3/integration/release-manager-final/logs/release-audit-strict.log`）：

```text
[FAIL] check-release-audit (--strict): docs/audit-2.10.3/ 审计留档或真机新鲜度校验未通过
  - counterproof/summary.json verdict 必须为 'PASS'，实际："BLOCKED"
  - 严格模式要求本版本真机新执行（freshly_executed > 0 且 carried_over === 0），实际：freshly_executed=0、carried_over=0；且未找到合法的用户批准豁免文件 docs/audit-2.10.3/counterproof/release-waiver.json
```

这是诚实证据门的预期红灯，不是脚本故障；不得通过改脚本、假计数、waiver 或跳过绕过。`npm run prepublishOnly` 整链同样记录在 `release-manager-final/logs/prepublishOnly.log`（见 `release-manager-final/最终发布准备报告.md`）。

## 9. 相关档案与证据位置（均为中性相对路径）

- 本档案目录：`docs/audit-2.10.3/`（`summary.md`、`security-evidence.md`、`scope/`、`commands/`、`coverage/`、`counterproof/paths.json`、`counterproof/summary.json`）。
- 最终包、prep 脚本、共享盘同步清单、严格检查日志、收尾报告与证据清单：`release-evidence-2.10.3/integration/release-manager-final/`（`release/`、`logs/`、`backup-share/`、`scripts/`、`最终发布准备报告.md`、`evidence-manifest.json`）。
- tester r3：`release-evidence-2.10.3/integration/tester-final-r3/`（`验收报告-r3.md` 与原始日志、pack）。
- security-reviewer：`release-evidence-2.10.3/integration/security-final/`（`final-security-report.md`、`final-security-addendum-7e07ecd.md`、`addendum-7e07ecd/` 日志、`evidence-manifest.json`）。
- 历史候选证据（不计入最终候选新鲜度）：`release-evidence-2.10.3/integration/security/`、`integration/d1-host/`、`integration/d1-local-exec.txt`、`integration/release/`（旧 777855a 报告与包）。
