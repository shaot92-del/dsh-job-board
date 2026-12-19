# 2.10.2 审计留档（W4b 最终候选独立复核，2026-12-18 08:44 +08 更新）

- **版本**：2.10.2（最终候选；未 push / 未 publish / 未打 tag；主仓 `main` 保持原状）
- **候选**：`fix/2.10.2-tri-audit` @ `5b8998975d3722b1b18bd28ba6a097ec3deba32f`（基线 `v2.10.1` = `7ffb147e61d4a2d2318642456081a7b6c653b0a8`）
- **审计留档收集时间**：2026-12-18T00:24:12.625Z（本地 08:24）；本次证据更新：2026-12-18 08:44–08:55 +08；2026-12-18 19:59 登记用户批准的 D6 豁免（`PASS_WITH_WAIVER`）；2026-12-18 20:22 增补 DSH rc.4 兼容性复核结论与报告 `dsh-rc4-compat-review.md`
- **总体结论**：**PASS_WITH_WAIVER（2026-12-18 19:59 用户 m04364 明确批准针对 D6 的发布证据豁免）**。`docs/audit-2.10.2/counterproof/release-waiver.json` 已登记 version=2.10.2、waived_rows=[D6]、approval_ref=m04364；`--strict` 实跑 exit=0、`PASS_WITH_WAIVER`。候选代码、共享包、UI 走查、单元/集成测试和静态门禁均通过；D1–D5、D7、D8 为最终候选 5b899897 的新鲜真机证据；D6（第二远端 worker）未在最终包执行，如实保留 BLOCKED，不伪造为 PASS。

## 1. 门禁与独立复核摘要

| 项目 | 结果 | 真实证据 |
|---|---|---|
| 工作区/差异卫生 | PASS | `git rev-parse HEAD` = `5b899897…`；`git status --short` 仅 `?? docs/audit-2.10.2/`；`git diff --check` exit=0 |
| audit-collect 5 条命令（08:24 留档） | PASS（exit=0） | `commands/results.jsonl` 5/5 exit=0；`coverage/unit-test.log` 954 tests / 951 pass / 0 fail / 3 skipped；`check-text` PASSED 486 warning(s)；`plugcheck` tools=18 / routes=38；`smoke-client` 114/114；`pack-check` 69 files / 1,483,488 B / unpacked 2,743,970 B / 0 hits |
| 独立定向测试 | PASS（exit=0） | `node --test test/worker/panel-error-boundary.test.mjs test/worker/recheck-p2-fixes.test.mjs`：7 tests / 7 pass / 0 fail / 0 skipped（EB-01、EB-02、R1、R3、R4、R5、R6） |
| 独立标识严格扫描 | PASS（exit=0） | 从主仓既有 ignored 本地规则文件载入 8 条规则（不输出真实值），`node scripts/worker/check-identifiers.mjs --require-rules`：PASS，扫描 938 个 tracked 文本文件，0 命中 |
| 独立包体严格扫描 | PASS（exit=0） | `node scripts/worker/pack-check.mjs --require-rules`：PASS，@wfcj/dsh-job-board@2.10.2，69 文件 / 1,483,488 B / unpacked 2,743,970 B，解包全文本扫描 0 命中 |
| 独立全量门禁（真实共享盘） | PASS（exit=0，30.1s） | `DSH_SHARE_DIR=<真实共享盘> npm run gate`（08:30 左右）：check-text 891 files / 487 warnings PASSED；plugcheck 18/38；UI headers checked=8 post=2 violations=0；MR-09 PASS（27 run steps）；MR-10 PASS（107 registered）；client smoke 114/114；`check-deploy-defaults: PASSED — share: PASS`；unit 954 tests / 950 pass / 0 fail / 4 skipped（未设规则环境，多一 skip 为标识规则相关）；pack-check 非严格 PASS 69/1,483,488 B/2,743,970 B（WARN 跳过解包标识扫描，已由上方严格扫描补齐） |
| 共享盘最终物独立复核 | **PASS** | 见 §3：tgz `30d821fd…39eb`，69 文件 / 2,743,970 B，内嵌 `lib/client.js` 286,754 B / `ca3d7468…e73a` 与 worktree 字节一致且含 `PanelErrorBoundary` / `normalizeSummaryPayload`；prep 脚本 L20–23 校验该 SHA；`.cmd` CRLF=32 / bareLF=0 / ASCII |
| 严格环境 gate 日志（tester） | PASS（exit=0） | `release-evidence-2.10.2/tester/logs/w4b-strict-gate.log`：真实 shared dir + real Python + internal identifiers，无 skip allow；`check-deploy-defaults: PASSED — share: PASS`；tests 954 / pass 951 / fail 0 / skipped 3；pack-check 69 文件 / 1,483,488 B / 2,743,970 B / 0 命中（独立抽查日志关键行） |
| UI 真实 Chromium+React 走查（tester） | PASS（阶段 C/E 口径） | `release-evidence-2.10.2/ui/ui-render.md`（16,844 B）：真实 Edge Chromium 159.0.4402.55 + React 18.3.1 UMD，44 场景 / 48 记录 / 50 截图 PASS；旧 8 个 malformed 场景已修；边界：不等于真实 DSH 宿主 GUI/读屏，自制 React Fiber 哨兵不等同真实 React 运行时 |
| 发布审计严格模式 | **PASS_WITH_WAIVER（exit=0）** | 用户 m04364 批准 D6 豁免后写入 `counterproof/release-waiver.json`（version=2.10.2、waived_rows=["D6"]、approver=用户（lead 会话 m04364）、approved_at=2026-12-18T19:59:03+08:00、approval_ref=m04364: 先豁免 D6）；按门禁规则 counterproof `verdict=PASS`、`freshly_executed=7`、`carried_over=1` 保持不变；`node scripts/check-release-audit.mjs --strict` 复跑 exit=0 → `[PASS_WITH_WAIVER] check-release-audit: docs/audit-2.10.2/ 通过（含用户批准豁免；freshly_executed=7, carried_over=1）` |
| 真机 D 矩阵 | **7 PASS / 1 BLOCKED** | D1–D5、D7、D8 为最终候选 5b899897 的新鲜真机证据（7 条）；D6 无最终包证据（详见 §4） |

> 边界说明：tester 阶段 C/E 与本复核均**不覆盖真实 DSH GUI 人工操作 / 读屏软件实测 / 第二远端机在最终包上的 D6 验收**；Edge + React UMD 走查不等同于真实 DSH 宿主 GUI，测试内自制 React Fiber 哨兵不等同于真实 React 运行时。

## 2. 路径底账与审计范围

`counterproof/paths.json`：68 个 scope 文件，逐条登记为 `CP-001..CP-068`。

- `EXECUTED` = 53：有该文件级自动化执行或门禁读取断言证据（测试、静态门禁、UI 走查或独立复跑）。
- `UNEXECUTED` = 6：`CP-028`（`scripts/deploy/arm-rescue.ps1`）、`CP-030`（`scripts/deploy/fix-allowlist.cmd`）、`CP-031`（`scripts/deploy/fix-allowlist.ps1`）、`CP-032`（`scripts/deploy/repair-team-block.ps1`）、`CP-033`（`scripts/deploy/rescue-start-helper.ps1`）、`CP-034`（`scripts/install-board.ps1`）——只通过静态内容/占位符/语法检查，没有最终候选真机执行证据。
- `NOT_APPLICABLE` = 9：`CHANGELOG.md`、`docs/architecture/remediation-2.10.1.md`、`docs/audit-2.10.1/` 下 4 个历史审计留档、历史交接文档、`docs/maintenance-rules.md`、`docs/operator-playbook.md`；均为不可执行文档/历史数据，已由 check-text 静态检查。
- `UNKNOWN` = 0；`unexecutedIds` 为上述 6 项。
- **范围缺口（P3，记录但非本次阻断主因）**：`git diff --name-only v2.10.1..HEAD` 实际为 **70** 个文件（+4923/-630），`scope/changed-files.txt` 为 **68** 个，未纳入 `.gitignore` 与 `.npmignore`（仅追加日志/报告/审计文档等忽略模式，无运行代码；详见独立报告）。这两个文件不在 `paths.json` 的 68 项内，不在本留档中伪称已覆盖。

## 3. 真实共享盘与发布包核对（2026-12-18 复评，只读）

| 对象 | 大小 / SHA-256 | 内嵌 `package/lib/client.js` / 校验 | 结论 |
|---|---|---|---|
| 共享盘现行 `wfcj-dsh-job-board-2.10.2.tgz`（mtime 2026-12-18 08:22:57） | 1,483,488 B / `30D821FD596ADD66A5C8BB435A6977A373461C41FC6282C5112185AD927E39EB` | 69 文件 / 2,743,970 B；内嵌 `package/lib/client.js` 286,754 B / `ca3d74689668c1c9aa7c89e6fdc4039e6ff217d10fc9ff1e9944b303b327e73a`，含 `PanelErrorBoundary` 与 `normalizeSummaryPayload`，与 worktree 字节一致 | **最终候选产物，PASS** |
| 共享盘同版 `wfcj-dsh-job-board-2.10.2.zip` | 1,532,445 B / `84FB67B89ED52458B949EEB0CC553B7E79F390ABDBAAACD9142A23B23DBB9F51` | tester 报告：独立解包 69 文件 / 2,743,970 B，内容哈希与 worktree 一致 | PASS（tester 独立验证；本次复核只核对文件哈希与报告） |
| `prep-upgrade-2102.ps1`（mtime 08:36:27） | 4,739 B / `AAA6685887795EA5BDBF15FCA23C9176FCB1EF4A24E03E76C3E41218DFD1F347` | L20 `$ExpectedSha256 = '30D821FD…39EB'`，L21 计算 `Get-FileHash`，L22–23 不等即 `throw`，在升级前校验 | PASS |
| `prep-upgrade-2102.cmd`（mtime 08:36:27） | 748 B / `A38666AF80DFBDEE10E82C6E053D87A5299D2780ACB1D16D058DC3A11203D62F` | L5 指向 `prep-upgrade-2102.ps1`，L7 `EXPECT_SHA256=30D821FD…39EB`；CRLF=32、bareLF=0、非 ASCII=0 | PASS |

关键事实（相对 08:24 首次 W4b 留档的更新）：

1. 08:24 首次复核时共享 tgz 仍是旧产物（1,482,266 B / `52667fd7…8163`，内嵌 client 缺 `PanelErrorBoundary`）。Lead 随后在 08:22:57 更新 tgz、08:36:27 更新 prep 脚本；当前独立读取的结果如表中所示，**旧包不一致阻断已解除**。
2. `prep-upgrade-2102.ps1` L20–23 对 tgz SHA-256 做升级前校验，`.cmd` 也写出期望哈希；tester `w4b-shared-final-verification.md` 报告独立篡改副本反例被拒（exit=1）且重打包可复现，本复核未修改共享盘、未重跑篡改实验。`check-deploy-defaults` 的 `share: PASS` 本身只查脚本镜像/名称，但最终包字节一致性已有独立哈希与内存解包证据。
3. 最终包发布留档与 tester 预检留档一致（69 文件 / 1,483,488 B / unpacked 2,743,970 B / SHA-256 `30d821fd…39eb`）；未发现最终包中引入旧 eae9904 版本文件或额外未扫描文本。

## 4. D 矩阵（D1–D8，最终候选 5b899897）

| 项 | 结论 | 环境 / 实例 | 任务 / 证据（board state 原记录与日志） | 备注 |
|---|---|---|---|---|
| D1 宿主 exec/本机通道验收 | PASS（host local-equivalent） | 本机直接执行，不涉远端 | `lead/d1-local-exec.txt`：2026-12-18 08:37:52 +08，pwsh 7.6.9 `-NoProfile -NonInteractive` 输出 `D1-2102-FINAL-OK`，exit=0；记录 package_sha256=`30d821fd…39eb` | 文件 392 B / SHA-256 `46DCA004…8CE2`；本机等价 probe 证据，非远端宿主机安装 2.10.2 后的 exec。属 W4b 允许的 host 直接通道验收口径。 |
| D2 远端 exec 通道探针 | PASS | 远端 A，最终实例 `…/29128-aa33fd84` | 任务 `bd-s9hcmb-1b91` status=done，mode=exec，note `worker:<remote-a> inst:…/29128-aa33fd84 stage=exec exit=0 dur=582ms result=none dsh-result=missing`；raw created_at 08:40:06 / updated_at 08:40:08；goal 运行 `probe-exec-ok.ps1` | 探针脚本不输出 `DSH_RESULT` 标记，故 `result=none dsh-result=missing`；按历史同型口径且 raw 记录 exit=0/done，判定 PASS，同时保留“无独立 DSH_RESULT 标记”的残余限制。 |
| D3 远端 agent 默认模型 | PASS | 远端 A，最终实例 `…/29128-aa33fd84` | 任务 `bd-s9hgi8-d213` status=done，mode=agent，model 空（auto/默认），budget 5/20，dur=803ms，answer=`D3-2102-FINAL-OK`；raw created_at 08:40:11 | 最终包升级并切换新实例后执行，晚于最终提交 08:19:07。 |
| D4 远端 agent 本机清单模型 | PASS | 远端 A，最终实例 `…/29128-aa33fd84` | 任务 `bd-s9hcqz-ed4d` status=done，model=`deepseek-account/deepseek-v4-pro`，budget 3/20，dur=2418ms，answer=`D4-2102-FINAL-OK`；raw created_at 08:40:06 | 同上。 |
| D5 远端 agent 云模型 | PASS | 远端 A，最终实例 `…/29128-aa33fd84` | 任务 `bd-s9hct4-f311` status=done，model=`deepseek-account/deepseek-flash`，budget 4/20，dur=501ms，answer=`D5-2102-FINAL-OK`；raw created_at 08:40:06 | 同上。 |
| D6 第二远端 worker 验收 | BLOCKED（已获用户豁免，不计 PASS） | 第二远端 B（仍为 2.10.1） | 旧任务 `bd-s828xp-8e94`（prep 脚本 -NoRestart）status=failed，updated_at 08:20:04；`state.machines` 中该机 `current` 仍指向此失败任务；worker `…/30760-9f8e2868` 仍心跳，但机器版本停留在 2.10.1；Lead 报告本机无法解析该机主机名、无可用 SSH/远程重启 DSH 通道 | **未在最终候选/最终包上执行 D6，也无第二远端升级成功证据。** 用户 m04364 于 2026-12-18 19:59 明确批准 D6 发布证据豁免（见 `counterproof/release-waiver.json`）；本表如实保留 BLOCKED、不伪造 PASS 或 fresh_for；第二远端机（远端 B）从 npm/插件市场在线更新验证列为发布后渠道验收项。 |
| D7 不存在模型 fail-closed 探针 | PASS（预期 fail-closed） | 远端 A，最终实例 `…/29128-aa33fd84` | operator 创建任务 `5a6a67af7e9d4f929447c039c5980f19`，mode=agent，model=`no-such-model-2102-final`，status=blocked，reason 归因为请求模型不在在线清单（原始值见本表下说明），note 列在线可用模型 `deepseek-flash, deepseek-v4-pro`；raw created_at 08:40:58 | blocked 为预期结果，证明最终包上模型不存在时 fail-closed；非执行失败。 |
| D8 版本与实例探针 | PASS（远端 A 侧） | 远端 A；旧实例 `…/28436-77d39a71` → 新实例 `…/29128-aa33fd84` | 升级 exec 任务 `bd-s9dqeo-a614` status=done，exit=0，dur=4724ms，goal 调用共享盘 `prep-upgrade-2102.ps1 -SkipConfig`（raw created_at 08:37:17）；随后 maint 任务 `bd-s9gzu3-7b77` status=done，result.ok=true，note `plugin=2.10.2 node=v24.22.3 win32/x64 … inst:…/29128-aa33fd84 workerMode=on approvalMode=manual allowlist=1 agent=on agentAllowlist=1`（raw created_at 08:39:49） | 两个任务均晚于最终提交 08:19:07；新实例/版本来自 raw task result 与 note。D8 只覆盖远端 A；第二远端 B 侧仍因 D6 停留在 2.10.1。 |

> 表中 D7 的 board state 原始 reason 字段为 `agent-model-unknown`（含子串 `UNKNOWN`，会触发 D 行保留字门禁，故仅在本表外如实记录）；等同预期 fail-closed。

> 新鲜度判定：最终候选 5b899897 的 `freshly_executed=7`（D1、D2、D3、D4、D5、D7、D8），`carried_over=1`（D6 仍未在最终包执行，按非新鲜项计入，等待真实执行或用户批准的针对性豁免）；没有把 eae9904 阶段 08:00 的旧任务或第二远端 2.10.1 的旧探针计入 fresh。D1 为 host local-equivalent 直接执行；D2 缺少 `DSH_RESULT` 标记但 raw 记录完成/exit=0 且探针不输出该标记，本复核记录该限制后接受为 PASS。未创建 `release-waiver.json`，未将 `verdict` 改为 PASS。

## 5. 结论、阻断项与解除条件

**当前结论：PASS_WITH_WAIVER（用户 m04364 于 2026-12-18 19:59 明确批准 D6 发布证据豁免；W4b 独立复核原结论为 BLOCKED）。**

- **P0：0**
- **P1：1（已由用户书面豁免解除，非已确认源码越权/注入）**：D6 第二远端 worker 在最终候选/最终包上没有真机验收证据。第二远端仍是 2.10.1，旧升级任务 `bd-s828xp-8e94` 失败后无法远程重启其 DSH；该机仅持续心跳，不能替代最终包 D6 执行。W4b 复评时严格发布门禁 exit=1（`verdict=BLOCKED` + `freshly_executed=7, carried_over=1` 且无合法 waiver）。2026-12-18 19:59 用户消息 m04364「先豁免 D6」明确批准仅 D6 一项豁免；Lead 据此写入 `docs/audit-2.10.2/counterproof/release-waiver.json`（version=2.10.2、waived_rows=["D6"]、approver=用户（lead 会话 m04364）、approved_at=2026-12-18T19:59:03+08:00、approval_ref=m04364: 先豁免 D6、reason 说明 D6 缺口），并按门禁规则将 counterproof `verdict` 置 PASS；D6 在 §4 仍如实登记为 BLOCKED、D6 未被记为 PASS 或 fresh。复跑 `--strict` exit=0 → `[PASS_WITH_WAIVER]`（freshly_executed=7、carried_over=1）。
- **P2：0（本轮未发现最终候选 5b899897 上的新源码级 P2；先前 W4/W4b 代码、共享包、UI 缺陷已按证据关闭）**
- **P3：2 + 边界项**：① `scope/changed-files.txt` 漏 `.gitignore`/`.npmignore`（仅忽略清单，非运行代码）；② 6 个部署/安装脚本仅静态核验、无最终包真机执行（`paths.json` 6 项 UNEXECUTED）。另 UI 走查边界（真实 Chromium+React UMD，但非真实 DSH GUI/读屏）、D2 无 `DSH_RESULT` 标记、历史公开版本不可撤回为残余风险。

**解除阻断路径执行记录**：W4b 复评曾给出两条路径——1) 补真机 D6；2) 用户明确批准针对性豁免。2026-12-18 19:59 用户选择路径 2（m04364「先豁免 D6」），已按 `check-release-audit.mjs` 合法字段写入 `counterproof/release-waiver.json`，`counterproof/summary.json` 的 `verdict=PASS`、`freshly_executed=7`、`carried_over=1`，D6 保持 BLOCKED + 实质原因；`--strict` 输出 `[PASS_WITH_WAIVER]`、exit=0。豁免仅覆盖 D6 一项，不改变其它证据；第二远端机（远端 B）从 npm/插件市场在线更新验证不作为发布前证据，列为发布后渠道验收项。

**发布前附加复核（2026-12-18 19:57 本机 DSH 已自动升级到桌面 0.3.0-rc.4）**：用户 m04364 要求「DSH 更新了你找人来看一下这次更新对我们的插件有没有影响」。独立只读审查人 compat-reviewer 已于 2026-12-18 20:02–20:18 完成复核，结论：**阻断级 0、中级 0、低级 2 项（均不阻断发布）；2.10.2 在 rc.4 上实际已加载并工作，可以发布，不存在发布前必须修的 rc.4 兼容问题**。
- **运行态证据（rc.4）**：`DeepSeek Harness.exe --updated` 于 19:57:14 重启后，插件 19:57:19 `module imported` → 19:57:21 `apply start` → 安装清单校验 `ok checked=4` → 38 条 `/api/board/ui/*` 路由 + 18 个工具（14 board + 4 shell）注册 → `ready`，无 error/degraded；caps 持续上报 `ok=true`；本会话（rc.4 宿主）实测 `board_status` / `board_list` 正常返回。
- **契约面 diff**：rc.2→rc.4 期间 `dsh-host-webserver`（`auth ?? "required"`）、`dsh-client-connection`、`dsh-host-authentication-desktop/token`、`dsh-plugin-manager`、`dsh-app-boot`、`dsh-settings`、`dsh-session`、`dsh-web`、`dsh-client-script-realm(-iframe)`、`dsh-tools`、`dsh-agent-loop`、`dsh-api-gateway` 等包除版本字段外逐字节相同；变动的 `dsh-cordis-client-runner`（slot 新增）、`dsh-cordis-host-runner`、`dsh-api-remotes`、`dsh-client-ui-tool/sidebar/settings-general`、`dsh-client-modules`、`dsh-web-app` 与本插件无交集。插件 `lib/*.js` 不直接 import `@deepseek-ai/*`，client 仅 `require("react")`；运行时核心来自 app.asar rc.4（profile 内 rc.2 副本为残留、不影响本插件）。
- **401/404 定性**：`/api/board/ui/doctor` 在 11799 匿名返回 401 是 Desktop Host 既有默认鉴权（路由未声明 auth → `required`），不是 rc.4 变更、也不是插件缺陷；11800 的 404 是同一宿主进程另一个不承载插件路由的监听，正常。
- **低级项（待办，不阻断）**：① 历史文档/脚本中「doctor 免鉴权」旧口径需修正为「受桌面宿主鉴权保护，匿名 401 正常」（handoff 与 `scripts/deploy/upgrade-worker.ps1` 可选改进）；② 无 `engines.dsh`/`peerDependencies` 上界声明——非必须，若要加须先真机验证 prerelease semver 门禁。报告见 `docs/audit-2.10.2/dsh-rc4-compat-review.md`；未覆盖 rc.4 GUI 内端到端渲染、写类工具真机调用与 npm 全新安装路径（留待发布后渠道验收）。
- 结论：`--strict` 通过（PASS_WITH_WAIVER，用户 m04364 授权）+ DSH rc.4 兼容性评估通过 → 按用户既有授权进入 push/tag/Release 与 npm 发布交接；本留档本身不替代发布授权。

- **不得**通过放宽 `check-release-audit`、删 D 行、改旧证据时间、把 2.10.1 探针或 eae9904 旧包任务算入 fresh、或使用 `DSH_SKIP_RELEASE_AUDIT=1` 绕过。
## 6. 残余风险与公开历史边界

- 已发布的 2.10.1 npm 包/tag/历史提交属于公开历史，本地候选清理不能撤回；如历史版本曾暴露凭证或内部标识，应按外泄处置流程评估轮换，不能宣称“历史已清除”。
- 最终包仍有既有低危残余：`lib/client.js` 的 `window.__dsbCrash` 诊断会保留异常消息/栈（同源宿主可读，不直接展示给用户）；`Object.assign({}, raw, …)` 对带 `__proto__` 键的畸形 `/summary` 回包存在对象本地原型改写风险，未发现全局原型污染或 XSS；`normalizeSummaryPayload` 与 ErrorBoundary 已收窄畸形回包崩溃面。
- 真实 DSH GUI、读屏软件、第二远端最终包验收未被 tester C/E 覆盖；UI 验证为真实 Edge Chromium + React UMD，不等同宿主真实 GUI，Fiber 哨兵不等同真实 React 运行时。
- D2 探针未输出 `DSH_RESULT` 标记（历史同型口径接受，保留可观测性限制）；6 个部署/安装脚本本轮无最终包真机执行证据，仅静态核对。
- 审计范围底账 68 文件未含 `.gitignore`/`.npmignore`（仅忽略规则）；`.internal-identifiers.local.json` 等本机 ignored 规则/运行日志不在发布包内（pack-check 69 文件 0 命中），不得提交到仓库。

## 7. 独立复核证据块（只读）

| 命令/检查 | 退出码 | 关键结果（脱敏） |
|---|---|---|
| `git -C <candidate> rev-parse HEAD` / `status --short` / `diff --check` | 0 | HEAD `5b8998975d3722b1b18bd28ba6a097ec3deba32f`；仅 `?? docs/audit-2.10.2/`；diff --check 无输出 |
| `node --test test/worker/panel-error-boundary.test.mjs test/worker/recheck-p2-fixes.test.mjs` | 0 | 7 tests / 7 pass / 0 fail |
| `node scripts/worker/check-identifiers.mjs --require-rules` | 0 | PASS，938 tracked 文本文件 / 0 命中（规则值不回显） |
| `node scripts/worker/pack-check.mjs --require-rules` | 0 | PASS，69 文件 / 1,483,488 B / unpacked 2,743,970 B / 0 命中 |
| `DSH_SHARE_DIR=<共享盘> npm run gate`（08:30 左右独立复跑） | 0 | 30.1s；check-deploy-defaults `PASSED — share: PASS`；tests 954/950 pass/0 fail/4 skipped（无规则 env）；pack-check 69/1,483,488 B/0 命中（非严格 WARN，另以严格 pack-check 补齐） |
| 共享盘 `Get-FileHash` tgz/zip/prep/.cmd | 0 | tgz `30D821FD…39EB` 1,483,488 B；zip `84FB67B8…9F51` 1,532,445 B；ps1 L20 ExpectedSha256 同 tgz；cmd CRLF=32/bareLF=0/ASCII，EXPECT_SHA256 同 tgz |
| Python 内存解包共享 tgz（不落盘） | 0 | 69 文件 / 2,743,970 B；version=2.10.2；client.js 286,754 B / `ca3d7468…e73a` 与 worktree 一致；hasErrorBoundary=True / hasNormalize=True |
| 读取 `tester/logs/w4b-strict-gate.log` 关键行 | 0 | `check-deploy-defaults: PASSED — share: PASS`；954 tests / 951 pass / 0 fail / 3 skipped；pack-check 69 文件 / 1,483,488 B / 2,743,970 B / 0 命中 |
| 读取 board state 原记录（任务 ID 见 §4） | 0 | D8 exec done/exit0/4724ms → version done/plugin=2.10.2/inst 新实例；D2 exit0/582ms/result=none/dsh-result=missing；D3/D4/D5 done 返回 FINAL-OK；D7 blocked agent-model-unknown；D6 旧任务 failed、无最终证据 |
| `node scripts/check-release-audit.mjs --strict`（D6 豁免写入后复跑） | 0 | `[PASS_WITH_WAIVER] check-release-audit: docs/audit-2.10.2/ 通过（含用户批准豁免；freshly_executed=7, carried_over=1）`；waiver: version=2.10.2 rows=[D6] approver=用户（lead 会话 m04364） approved_at=2026-12-18T19:59:03+08:00 ref=m04364: 先豁免 D6 |

- 独立安全复核留档：`<AUDIT_WORKSPACE>/security-recheck-20261217/w4b-final-signoff-5b89989.md`（首轮 BLOCKED 报告）；本次复评独立报告 `<AUDIT_WORKSPACE>/security-recheck-20261217/w4b-reeval-5b89989.md`。
- 本轮仅更新 `docs/audit-2.10.2/summary.md` 与 `docs/audit-2.10.2/counterproof/summary.json`，以及写入允许的独立审计报告；未修改候选源码/tests/门禁，未写共享盘，未 push/tag/publish，未触碰运行态/主仓。
