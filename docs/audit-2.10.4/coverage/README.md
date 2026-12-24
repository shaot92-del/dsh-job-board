# v2.10.4 覆盖说明

本文件说明归档时已有哪些真实执行记录、各自覆盖什么、哪些未覆盖。它不是新的全量源码审计报告；未在候选仓重跑 `audit-collect.mjs`，未伪造覆盖率百分比，未把定向测试、自动烟雾或人工反馈升级为 D 行真机结果。

> **归档修订 2（标识脱敏规范化，2026-12-24）：** 按发布链路标识门禁反馈，归档副本中的两个旧机器代称分别替换为中性逻辑别名 `<LEGACY_MAINT_HOST_A>` / `<LEGACY_MAINT_HOST_B>`，并重算归档安全报告副本字节数/SHA-256；仅修订归档表述与脱敏副本，原始外部报告/台账未改，事实、数值、裁决、模型 ID 与限制不变。

## 1. 对象、时点与裁决口径

- 版本 `2.10.4`；冻结代码基线 / 证据主体 `eb4e77f07b260c315a5cefe131baec386d7ab9df`。归档 docs-only 提交仅新增 `docs/audit-2.10.4/**`，不改源码、测试、package/lock、门禁；文档 HEAD 与代码基线不同不表示源码有变更，外部 final-commit-receipt 记录零代码 diff 证明。
- 阶段 A 独立 tester 与阶段 B D1–D8 记录绑定同一冻结候选/冻结 r2 包。原始日志留外部证据根；归档保存结构化汇总、报告副本、关键来源哈希与边界，未复制 profile、凭据或无关运行时文件。
- **顶层 `verdict=PASS` 是契约验收观**：原始 tester `acceptance-clarification.md` 按 WI §5.2 lines 141–142 认定 D5/D6 为可操作 blocked（缺云凭据、预算已退、非静默 failed），连同 D1–D4/D7/D8 共 8/8 行满足书面契约验收标准；原始 `fresh-evidence.json` 未改、其保守整体 verdict 仍 `BLOCKED`，`cloud_inference_executed=false`、`not_release_authorization=true`。这不表示 8 行全部 PASS、全部 done 或云端已测。

## 2. 阶段 A：自动测试与静态门禁（独立 tester 原始记录）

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

## 3. 阶段 B：冻结候选基线门禁（不是最终 docs HEAD）

四类命令原始记录在 `commands/commands.json` 与外部 `gates-baseline/`：

- `npm run gate` exit 1：identifiers/check-text/plugcheck/client-render-smoke/deploy 等前置有输出，随后 strict 因缺少本归档 `summary.md` 与 `counterproof/summary.json` 失败；其后全量单测/pack-check 没跑到。WARN 包括 check-text 487、plugcheck 旧 ignored `install-manifest.json` 安装完整性告警、deploy 15 条旧分发脚本告警。WARN 原样保留，旧清单告警不等于本版源码安装完整性已验证。
- `npm run prepublishOnly` exit 1：同样停在 strict，没有整链通过证据。
- 无参 `npm run verify:public` exit 1：缺 `--version`，只证用法错误。
- `npm run verify:public -- --version 2.10.4` exit 1：`0/3`。GitHub 无对应 remote tag；npm `latest` 仍 `2.10.2`；market 目录响应体 `16,793,600 B` 超硬编码 `16,777,216 B`，fail-closed `network-error`，未进入条目/版本比较。前两项与未发布一致；market 登记 TODO-2104-06，未改源码/门禁。

归档组装者未运行完整 `gate` / `prepublishOnly` / `verify:public` 或 `npm test`。预检只用未改 strict 检查器读取外部 fixture（含真实候选 `package.json` 与 staging 副本），退出 0；提交后最终 docs HEAD 的只读 strict 与零代码 diff 存外部 `final-commit-receipt.md`。完整整链由 Lead 另派 tester 在新 HEAD 复跑，本归档不预写其结果。

## 4. 阶段 B：真机/隔离进程验收覆盖

- D1–D8 共 8 行在本版本冻结 r2 与隔离进程环境实际派发并留原始记录：`freshly_executed=8`、`carried_over=0`；行判定 `PASS=6`、`BLOCKED=2`、`FAIL=0`、`NOT_RUN=0`，原始任务 `done` 5 / `blocked` 3。独立 `contract_acceptance=8/8 PASS`：D1/D2/D3/D4/D7/D8 显式 PASS；D5/D6 无云凭据产生可操作 blocked（非静默 failed，预算 refund），命中 WI §5.2 lines 141–142 分支。逐行见 `summary.md`、`counterproof/summary.json`、`counterproof/paths.json`。
- D5/D6 行 verdict 保持 **BLOCKED**：真实云推理未执行，契约满足不等于云推理 PASS，`cloud_inference_executed=false`。D7 行 PASS 指预期 fail-closed 拒绝，实际任务终态亦为 blocked。
- 覆盖范围仅**同物理机上的隔离多进程拓扑**，非跨物理机、真实用户 profile、<LEGACY_MAINT_HOST_A>、<LEGACY_MAINT_HOST_B> 部署验收。D3/D4 推理来自本机真实 Qwen2.5-0.5B-Instruct；D8 仅只读 `maint version`，不覆盖写动词、升级、回滚。
- D9–D12 故障/恢复/升级回滚演练与 A1 真实 App 联调均 **NOT_RUN**（5 项），不用阶段 A 单测、自动渲染或 smoke 替代。

## 5. 人工体验与无障碍覆盖

- 用户签收仅限**精简 8 项核心烟雾**：用户 `m00569` 明确其余 7 项通过，版本徽标点击反馈延后下个维护版本 TODO-2104-07，**不作 PASS**；不能写 8 项全部独立完整通过。人工反馈不是 AI 技术复测或发布授权。
- 读屏 4 项、触控 2 项：Deferred，未实测，不计 PASS。
- 视口×缩放：仅抽检精简与四张辅助截图，未逐格覆盖，不计 PASS。
- 原 61 项清单仅参考、未全部执行；`step4/summary.md` 是早期准备状态，不是最终签收结果。
- 用户签收转录、TODO-2104-07 登记、截图与隔离停止日志原文留外部，归档记录来源字节/SHA-256。

## 6. 安全、架构与发布治理覆盖

- **外部 AI 全量审计：未开展、无报告、无外审模型 ID。** 不冒称外部审计完成，不照搬旧版本结果。
- **独立内部安全审查：已实际完成并归档。** 执行者 `sec-2104-final`，审计模型 ID `deepseek-flash`，DSH 本地冷启动独立只读审查（非外部 agy 外审）。原始外部报告 36,071 B / SHA-256 `f4915f3c89720453e026e3b0fb0953d5ce63e8c204a6702e49e1075cba1400f9`；归档 `reports/security-review-deepseek-flash.md` 36987 B / SHA-256 `ea990a110b646b3731d327fe8f989c78a762960b932a92b879b97bede98cf3a9`。仅宿主绝对路径与旧机器代称逻辑别名化、统一 LF、附非正文说明（修订 2 增补旧机器代称脱敏；原始报告未改，原始哈希仍为 `f4915f3c89720453e026e3b0fb0953d5ce63e8c204a6702e49e1075cba1400f9`）；裁决/发现/模型 ID 未改。
- 安全裁决 **`PASS_WITH_DEFERRED`**，无新 P0/P1，新发现 **F-01 P2**：maint done outbox 在板未确认 + worker 重启窗口因仅内存票据丢失而收到 `403 maint-ticket-required`，被列永久拒绝后删除 outbox，正常回传结果丢失但非权限绕过、假成功或凭据泄露。不阻断本版，建议后续维护 TODO 与故障回归、不得明文持久化票据；截至归档未收到 F-01 专属 TODO 编号/状态，不虚构。既有 TODO-2104-05/06/07 仍 OPEN，未修复。
- 报告边界：r2 增量只读与静态审查非穷尽，不构成动态渗透/故障注入；maint 写动词、升级/回滚未实测，前端 XSS 未穷尽，未发现新 P0/P1 不等于零风险。内外审治理口径由 Lead/用户判断，本角色不假称外审或发布授权。
- R1-2 的七路径×多态真实 UI 截图矩阵、R1-3 完整旧包 FAIL/新版 PASS 负向门禁、架构/ADR/威胁模型/运维文档治理的当版全量更新：未声称全部完成；仅上列限定人工反馈、阶段 A 红色探针与既有文档，不混算全量通过。

## 7. 已知 WARN / SKIP / INCOMPLETE / Deferred 一览

| 类别 | 事项 | 状态/口径 |
|---|---|---|
| WARN | check-text 487；deploy 15；plugcheck 旧 ignored manifest 安装完整性告警 | 基线真实输出，原样保留，不汇总为 PASS。 |
| SKIP | 默认单测两次各 skipped 3 | 2 heavy 默认跳过 + 1 symlink 限制，未验证。 |
| INCOMPLETE | heavy 整链 | 仍 INCOMPLETE；定向 exec-runner 38/38 仅定向。 |
| OPEN 后续高优 | TODO-2104-05 | doctor 超时/进程树清理与孤儿隐忧，未修复；归因置信度/边界见 summary。 |
| OPEN 后续维护 | TODO-2104-06 | 市场目录响应体超过 16 MiB 硬上限；fail-closed，未修复。 |
| OPEN/P2/UX/Track B | TODO-2104-07 | 版本徽标无更新状态点击无正常反馈；下个维护版本，不作 PASS。 |
| PASS_WITH_DEFERRED / P2 | 安全 F-01 | 独立内部审查发现；后续维护 TODO + 故障回归建议，未修复、不阻断本版；未收到专属 TODO 编号。 |
| Deferred | 读屏 4、触控 2、徽标 UX、F-01 后续 | 不计 PASS；F-01 是延后建议而非用户长期豁免。 |
| 未覆盖/抽检精简 | 视口×缩放逐格组合 | 不计全面通过。 |
| 行 BLOCKED / 云推理未执行 | D5、D6 | 无云凭据，可操作 blocked 且预算退；契约验收 PASS，但行判定保持 BLOCKED、不计云推理 PASS。 |
| NOT_RUN | D9–D12、A1 | 不以单测/烟雾替代。 |
| 未开展/未跑 | 外部 AI 外审；最终 docs HEAD 完整整链 | 无外审报告；内部安全审查已完成。完整整链由 Lead 另派 tester，归档只记外部预检与提交后只读 strict。 |
