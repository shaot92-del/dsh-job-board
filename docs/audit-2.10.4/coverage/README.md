# v2.10.4 覆盖说明

本文件说明归档时已有哪些真实执行记录、各自覆盖什么、哪些未覆盖。它不是新的全量源码审计报告；未在候选仓重跑 `audit-collect.mjs`，未伪造覆盖率百分比，未把定向测试、自动烟雾或人工反馈升级为 D 行真机结果。

> **归档修订 2（标识脱敏规范化，2026-12-24）：** 按发布链路标识门禁反馈，归档副本中的两个旧机器代称分别替换为中性逻辑别名 `<LEGACY_MAINT_HOST_A>` / `<LEGACY_MAINT_HOST_B>`，并重算归档安全报告副本字节数/SHA-256；仅修订归档表述与脱敏副本，原始外部报告/台账未改，事实、数值、裁决、模型 ID 与限制不变。
>
> **归档修订 3 补记（CU-04 证据同步，2026-12-24）：** 51 份 CU-04 原始外部证据保持只读不变；归档可读副本仅做逻辑别名、CRLF→LF、尾空白与 JSON 格式规范化。落库后按真实组织标识规则复扫，再将其中配置的测试共享目录绝对路径替换为 `<SHARE_TEST_ROOT>`（3 处，仅归档副本），同步重算归档字节/哈希；`scope/cu04-archive-index.json` 逐文件记录原始→归档变换与两份独立哈希，原始/归档不声称字节相同。
>
> **归档修订 3（CU-04 证据同步，2026-12-24）：** 用户 `m00811` 仅授权 **test-only CU-04 定向修复、独立复验与留档**，非发布授权（`NOT_GRANTED`）。候选 `52d7e56…` 只修改测试文件；独立 tester 的真实两次定向复测、完整 `gate` 与 `prepublishOnly` 均 exit 0，详见 §4。所有 WARN/SKIP、D5/D6 BLOCKED、NOT_RUN 与待办保留，不写成全部通过或可发布。

## 1. 对象、时点与裁决口径

- 版本 `2.10.4`。**冻结代码基线 / D 矩阵与阶段 A 证据主体**：`eb4e77f07b260c315a5cefe131baec386d7ab9df`；**最新独立复验 HEAD**：`52d7e56acfdf5a13ce5840a37afeb0b585c6baad`（父 docs-only `c299cc9…`），唯一新增提交是 CU-04 测试修复。其后仅由 `release-2104` 增加 docs-only 修订 3；代码/测试复验对象始终是 `52d7e56`，不冒称 docs 提交自身重跑了整链。
- 阶段 A 独立 tester 与阶段 B D1–D8 记录绑定同一冻结候选/冻结 r2 包。原始日志留外部证据根；归档保存结构化汇总、报告副本、原始/归档哈希与边界，不复制 profile、凭据或无关运行时文件。修订 3 新增 51 个 CU-04 原件的脱敏可读副本，逐文件原→归档字节/哈希与变换见 `scope/cu04-archive-index.json`。
- **顶层 `verdict=PASS` 是契约验收观**：原始 tester `acceptance-clarification.md` 按 WI §5.2 lines 141–142 认定 D5/D6 为可操作 blocked（缺云凭据、预算已退、非静默 failed），连同 D1–D4/D7/D8 共 8/8 行满足书面契约验收标准；原始 `fresh-evidence.json` 未改、其保守整体 verdict 仍 `BLOCKED`，`cloud_inference_executed=false`、`not_release_authorization=true`。这不表示 8 行全部 PASS、全部 done 或云端已测。

## 2. 阶段 A：冻结基线自动测试与静态门禁（独立 tester 原始记录）

| 项目 | 真实观察结果 | 覆盖边界 |
|---|---|---|
| 默认 `npm test` 两次 | 各 `tests 1088 / pass 1085 / fail 0 / skipped 3` | 2 heavy 默认跳过 + 1 symlink 权限限制，跳过未验证不计 PASS。 |
| 定向端口套件三次 | 每次 26/26 pass | 仅相应端口测试文件，不是全仓每项均过。 |
| 定向 safe-port | 3/3 pass | 定向覆盖。 |
| 旧 helper + 新断言红色探针 | 1 pass / 2 fail（共 3），预期红 | 负向探针证明断言能拒绝旧行为，不计通过。 |
| 定向 heavy `exec-runner` | 38/38 pass | **仅该文件定向通过，不能代替 heavy 整链。** heavy 整链仍 INCOMPLETE，见 TODO-2104-05。 |
| `npm run smoke` | `smoke-all: 16/16 passed` | 自动烟雾，不是真实 GUI 人工验收或 D 行。 |
| `pack-check` | exit 0；73 文件 / 1,573,145 B（unpacked 3,019,178 B）；内置规则扫描解包文本 0 命中 | 仅该包解包文本与声明规则；不覆盖 git 历史、忽略文件、日志、二进制字节、外部副本。重打包 tgz 与冻结包 SHA-256 同 `64B8334C…`。 |
| 静态/渲染检查 | identifiers 当前 tracked 1003 文本/28 规则/0 命中；check-text PASS 带 487 WARN；plugcheck PASS；ui-post 0 violation；invariants 8/8；maintenance 10/10；client-render 114/114；deploy share PASS 带 15 WARN | 仅声明范围/规则内，WARN 保留；不能写全仓/全历史零敏感形态。 |

哈希见 `scope/evidence-manifest.json`。`frozen-candidate-report.md` 是 r1（`ba559fc…`）历史阻断，不与 r2 混用；`cleanup-reviewer-testfix.md` 是阶段 A r2 测试修复复核，不是安全审查。

## 3. 历史过程：冻结候选基线门禁（`eb4e77f`，不是最新 HEAD）

四类命令原始记录在 `commands/commands.json` 与外部 `gates-baseline/`；**这是真实历史失败，不覆写成从未失败，也不代表最新复验结果**：

- `npm run gate` exit 1：identifiers/check-text/plugcheck/client-render-smoke/deploy 等前置有输出，随后 strict 因缺少本归档 `summary.md` 与 `counterproof/summary.json` 失败；其后全量单测/pack-check 没跑到。WARN 包括 check-text 487、plugcheck 旧 ignored `install-manifest.json` 安装完整性告警、deploy 15 条旧分发脚本告警。WARN 原样保留，旧清单告警不等于本版源码安装完整性已验证。
- `npm run prepublishOnly` exit 1：同样停在 strict，没有整链通过证据。
- 无参 `npm run verify:public` exit 1：缺 `--version`，只证用法错误。
- `npm run verify:public -- --version 2.10.4` exit 1：`0/3`。GitHub 无对应 remote tag；npm `latest` 仍 `2.10.2`；market 目录响应体 `16,793,600 B` 超硬编码 `16,777,216 B`，fail-closed `network-error`，未进入条目/版本比较。前两项与未发布一致；market 登记 TODO-2104-06，未改源码/门禁。按用户 `m00811`，本地 `verify:public` 0/3 作为**发布后复验/已知工具限制 TODO-2104-06**登记，不能写成本地已通过。

初版归档组装者的只读 strict 与最终 docs HEAD 结果存外部 `release-2104/`（`strict-precheck-final.log`、`strict-final-revision2.log`、`final-commit-receipt.md`）；不预写未运行的整链结果。

## 4. 修订 3：CU-04 定向修复、独立复验与最新完整整链

### 4.1 变更边界与根因

- 提交 `52d7e56acfdf5a13ce5840a37afeb0b585c6baad`，父 `c299cc99e175a4847bb7b9ce2afa0c800f76a416`，subject `test(worker): fix CU-04 headless Edge launcher handoff and cleanup`。仅 `test/worker/console-update-notice.test.mjs`：+370/-48，34,970 B/896 行 `6b8f3870…` → 45,592 B/1,218 行 `acedd550…`；见 `scope/test-only-commit-evidence.json`。`git diff c299cc9..52d7e56 -- lib tools scripts package.json cordis.patch.yml` 为空；package.json `b344cca5…`、lib/solo-board.mjs `9f246bd2…`、冻结 tgz `64b8334c…` 不变。
- 根因限定于测试调度/清理：旧驱动把 Windows Edge launcher code 0 交接退出误当浏览器结束/失败，只对 launcher PID `kill()` 且立即 `rmSync`，不回收真正 headless 根及后代，可能留下 msedge 与 `dsh-cu-cdp-*` 临时目录。新驱动等待 `DevToolsActivePort`/真实 CDP target，按 browser exe+profile 范围 `taskkill /T /F` 回收、重试删除；CU-04 L1200–1218 11 条 Node assert + page target/ready 超时。只改测试，不是产品修复，不关闭其它 TODO 或安全 F-01。

### 4.2 定向复测与清理

- 两次独立复测（`verify/run1.*`、`run2.*`）：各 exit 0、tests 4 / pass 4 / fail 0 / skipped 0；CU-04 2,306.2615 ms / 2,286.3007 ms。sidecar 实际捕获真实 `msedge.exe --headless=new --remote-debugging-port=0 --user-data-dir=…dsh-cu-cdp-*`：根 PID 1656/profile `WgCwjz`/DevToolsActivePort 8388/HTTP 200；根 PID 51312/profile `TceXyf`/Port 3053/HTTP 200；目录由测试清理。前后全局 msedge 总数 33→33、匹配进程 0→0、两处 Temp 匹配目录 0→0。本机 Edge 被检出，唯一 skip 分支未走，不是由 skip 推定通过。
- 归档保留了两次完整 stdout/stderr、Run meta、sidecar JSON、复验报告、原始/规范化补丁与 verify manifest；原件/归档哈希见 `scope/cu04-archive-index.json`。报告自身限制：sidecar 采样是下界（名义约 80ms，CIM 约 0.24s），未持续轮询用户 Temp；Node `node:test` 无断言级插桩，证据是只读代码核对+实际 CDP+pass/无 skip；仅本地，不构成发布授权。
- `cleanup/` 清理证据 15 文件（原 11 + 补 4，旧哈希未改）：终止 7 个 headless 根 + 55 后代 = 62 进程，删除 63 个 `dsh-cu-cdp-*` 目录（`<TEST_TEMP_ROOT>` 54 + 用户 Temp 3+6），正常 msedge 33 保留，最终匹配目录 0、匹配 msedge 0。此为验收环境维护，不改生产代码，不证明 TODO-2104-05 生产 doctor 孤儿风险已修。

### 4.3 最新完整门禁（独立 tester 在 `52d7e56`，原环境 README 口径，无 skip/waiver/heavy 变量）

| 命令 | 真实结果 / 耗时 | 覆盖计数、WARN、SKIP（归档 `evidence/cu04/verify/` 完整原文） |
|---|---|---|
| `npm run gate` | exit 0 / 68,710.7 ms | identifiers 当前 tracked 1012 文本/28 规则/0 命中（不推出 git历史/忽略/全仓全清）；check-text 956 文件、**487 WARN**；plugcheck PASS tools18/routes38 + stderr 278 B 旧 ignored `install-manifest.json` 告警；ui checked8/post2/violations0；invariants 8/8；MR 10/10；client-render-smoke 114/114；deploy PASS share PASS、**15 WARN**；release-audit strict PASS（当时修订 2；修订 3 提交后另验）；`npm test` **tests1088/pass1085/fail0/cancelled0/skipped3/todo0**，CU-04 PASS；后置 pack-check PASS 73 文件/1,573,145 B/unpacked 3,019,178 B，解包全文本内置规则 0 命中。 |
| `npm run prepublishOnly` | exit 0 / 204,765.9 ms | 顶层 identifiers/check-text（487 WARN）/strict 全部通过；嵌套 gate 完整执行同计数、CU-04 PASS、pack-check PASS；顶层 `check-deploy-defaults --require-share` 实际执行 PASS share PASS、15 WARN；`smoke-all` 16/16 passed、0 fail、0 skip；顶层 pack-check 实际执行 PASS 73 文件/1,573,145 B/unpacked 3,019,178 B，解包文本按声明规则 0 命中。stderr 同 278 B，仅旧 manifest 告警；无 skip/waiver/heavy 变量。 |

- 两次完整 stdout/stderr **逐行保留、不截断、不删 warning/skip/失败**；归档可读副本仅做路径逻辑别名、CRLF→LF/尾空白及 JSON 格式规范化，原→归档字节与哈希对照见外部 `verify/gate.meta.json`、`prepublishOnly.meta.json` 及 `scope/cu04-archive-index.json`。stderr 原文与归档同哈希（无变换）；不得说零 WARN。
- 两个 skip 组仍为 heavy 2 + symlink 1，均非 CU-04，不计 PASS；定向 heavy 38/38 不替代 heavy 整链，后者仍 INCOMPLETE、TODO-2104-05 OPEN。运行后 tracked/untracked clean，HEAD `52d7e56`；ignored `_runtime.log` 自然改写，其余旧 ignored 文件存在，不是源码提交。
- 本角色未以其自述替代原始日志、未重跑整链；只读 strict 在归档提交后写入外部 `cu04-remediation/archive-verify/`。`gate`/`prepublishOnly` exit 0 仅代表这次真实命令的退出结果，不改变 D 矩阵、人工范围、待办、外审有无或发布授权。

## 5. 阶段 B：真机/隔离进程验收覆盖（原始对象 `eb4e77f`）

- D1–D8 共 8 行在本版本冻结 r2 与隔离进程环境实际派发并留原始记录：`freshly_executed=8`、`carried_over=0`；行判定 `PASS=6`、`BLOCKED=2`、`FAIL=0`、`NOT_RUN=0`，原始任务 `done` 5 / `blocked` 3。独立 `contract_acceptance=8/8 PASS`：D1/D2/D3/D4/D7/D8 显式 PASS；D5/D6 无云凭据产生可操作 blocked（非静默 failed，预算 refund），命中 WI §5.2 lines 141–142 分支。逐行见 `summary.md`、`counterproof/summary.json`、`counterproof/paths.json`。
- D5/D6 行 verdict 保持 **BLOCKED**：真实云推理未执行，契约满足不等于云推理 PASS，`cloud_inference_executed=false`。D7 行 PASS 指预期 fail-closed 拒绝，实际任务终态亦为 blocked。
- 覆盖范围仅**同物理机上的隔离多进程拓扑**，非跨物理机、真实用户 profile、<LEGACY_MAINT_HOST_A>、<LEGACY_MAINT_HOST_B> 部署验收。D3/D4 推理来自本机真实 Qwen2.5-0.5B-Instruct（仅本机补充）；D8 仅只读 `maint version`，不覆盖写动词、升级、回滚。
- D9–D12 故障/恢复/升级回滚演练与 A1 真实 App 联调均 **NOT_RUN**（5 项），不用阶段 A 单测、自动渲染、CU-04 定向测试或 smoke 替代。

## 6. 人工体验与无障碍覆盖

- 用户签收仅限**精简 8 项核心烟雾**：用户 `m00569` 明确其余 7 项通过，版本徽标点击反馈延后下个维护版本 TODO-2104-07，**不作 PASS**；不能写 8 项全部独立完整通过。人工反馈不是 AI 技术复测或发布授权。
- 读屏 4 项、触控 2 项：Deferred，未实测，不计 PASS。
- 视口×缩放：仅抽检精简与四张辅助截图，未逐格覆盖，不计 PASS。
- 原 61 项清单仅参考、未全部执行；`step4/summary.md` 是早期准备状态，不是最终签收结果。
- 用户签收转录、TODO-2104-07 登记、截图与隔离停止日志原文留外部，归档记录来源字节/SHA-256。CU-04 测试修复不改变此人工范围。

## 7. 安全、架构与发布治理覆盖

- **外部 AI 全量审计：未开展、无报告、无外审模型 ID。** 不冒称外部审计完成，不照搬旧版本结果。CU-04 复验是测试验证，不是新的外审或安全终审。
- **独立内部安全审查：已实际完成并归档。** 执行者 `sec-2104-final`，审计模型 ID `deepseek-flash`，DSH 本地冷启动独立只读审查（非外部 agy 外审）。原始外部报告 36,071 B / SHA-256 `f4915f3c89720453e026e3b0fb0953d5ce63e8c204a6702e49e1075cba1400f9`；归档 `reports/security-review-deepseek-flash.md` 36987 B / SHA-256 `ea990a110b646b3731d327fe8f989c78a762960b932a92b879b97bede98cf3a9`。仅宿主绝对路径与旧机器代称逻辑别名化、统一 LF、附非正文说明（修订 2；原始报告未改）；裁决/发现/模型 ID 未改。
- 安全裁决 **`PASS_WITH_DEFERRED`**，无新 P0/P1，新发现 **F-01 P2**：maint done outbox 在板未确认 + worker 重启窗口因仅内存票据丢失而收到 `403 maint-ticket-required`，被列永久拒绝后删除 outbox，正常回传结果丢失但非权限绕过、假成功或凭据泄露。不阻断本版，建议后续维护 TODO 与故障回归、不得明文持久化票据；截至归档未收到 F-01 专属 TODO 编号/状态，不虚构。
- 报告边界：r2 增量只读与静态审查非穷尽，不构成动态渗透/故障注入；maint 写动词、升级/回滚未实测，前端 XSS 未穷尽，未发现新 P0/P1 不等于零风险。内外审治理口径由 Lead/用户判断，本角色不假称外审或发布授权。
- R1-2 的七路径×多态真实 UI 截图矩阵、R1-3 完整旧包 FAIL/新版 PASS 负向门禁、架构/ADR/威胁模型/运维文档治理的当版全量更新：未声称全部完成；仅上列限定人工反馈、阶段 A 红色探针与既有文档，不混算全量通过。

## 8. 已知 WARN / SKIP / INCOMPLETE / Deferred / OPEN / 未覆盖一览

| 类别 | 事项 | 状态/口径 |
|---|---|---|
| WARN | 基线及最新 `52d7e56` 整链：check-text 487；deploy 15（日志实际 share PASS）；plugcheck 旧 ignored manifest 完整性告警（最新 stderr 278 B 一行） | 原样保留在归档原文日志，不删行、不汇总为 PASS。 |
| SKIP / INCOMPLETE | 最新完整门禁单测各 1088/1085/0/3 skip（heavy 2 + symlink 1）；CU-04 定向两次 4/4、0 skip；heavy 整链仍 INCOMPLETE | SKIP 不计 PASS；定向 heavy 38/38 仅定向，不推断 heavy 整链通过。 |
| 已修复并独立验通过（限 CU-04 测试侧） | CU-04 定向修复 run1/run2 exit0/CU-04 PASS；最新 gate/prepublishOnly exit0；环境清理 62 进程/63 目录 | 仅相应真实命令/测试范围，不等于全量通过、云推理、人工全量或发布授权。 |
| OPEN 后续高优 | TODO-2104-05 | doctor 超时/进程树清理与孤儿隐忧，未修复；归因置信度/边界见 summary；CU-04 只是测试侧清理，不关闭此项。 |
| OPEN 后续维护 | TODO-2104-06 | 市场目录响应体超过 16 MiB 硬上限；本地 verify:public 0/3；按用户 m00811 发布后复验/已知工具限制，未修复、不放宽门禁。 |
| OPEN/P2/UX/Track B | TODO-2104-07 | 版本徽标无更新状态点击无正常反馈；下个维护版本，不作 PASS。 |
| OPEN | TODO-2104-01、02、03、04 | 仍 OPEN，不因 CU-04 或最新整链 exit0 关闭；本归档不虚构闭环。 |
| PASS_WITH_DEFERRED / P2 | 安全 F-01 | 独立内部审查发现；后续维护 TODO + 故障回归建议，未修复、不阻断本版；未收到专属 TODO 编号。 |
| Deferred | 读屏 4、触控 2、徽标 UX、F-01 后续 | 不计 PASS；不继承为未来豁免。 |
| 未覆盖/抽检精简 | 视口×缩放逐格组合 | 不计全面通过。 |
| 行 BLOCKED / 云推理未执行 | D5、D6 | 无云凭据，可操作 blocked 且预算退；契约验收 PASS，但行判定保持 BLOCKED、不计云推理 PASS。 |
| NOT_RUN | D9–D12、A1 | 不以单测/烟雾/CU-04 替代。 |
| 未开展 | 外部 AI 外审 | 无外审报告/模型 ID；独立内部安全审查已完成并明示 `deepseek-flash`。 |
| 授权状态 | 发行授权 `NOT_GRANTED` | m00811 仅复验与留档；最终发布授权另行签发；未 push/tag/Release/publish。 |
