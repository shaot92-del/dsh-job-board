# v2.10.2 W4b 审计证据 — 当前状态与待补清单

- 候选被测对象：`fix/2.10.2-tri-audit` @ `eae990424abcfd73f6b6fbaeb44234c789ae002c`（clean）
- 采集日期：2026-12-17（UTC 2026-12-17T23:56Z）
- 角色：security-reviewer（独立审计证据准备 / 复核）
- 当前阶段：**证据骨架已真实采集；W4b 尚未完成，禁止填入 PASS，禁止发布**

## 一、已真实执行（本轮）

在候选 worktree 中以最终候选 `eae9904` 为被测对象执行：

```text
npm run audit:collect -- --version 2.10.2 --base v2.10.1
exit=0
```

- 基线：`v2.10.1`（annotated tag，解引用 commit `7ffb147e61d4a2d2318642456081a7b6c653b0a8`）→ HEAD `eae990424abcfd73f6b6fbaeb44234c789ae002c`；未更换基线。
- 范围：`scope/changed-files.txt` 共 **67** 个文件；`scope/changed-paths.diff` 为 `v2.10.1...HEAD` 的 scope 路径 diff（`redacted-diff-line` 脱敏 30 处历史标识命中行，由采集器记录）。
- 内部标识规则：采集时仅在进程环境注入未入库规则文件内容（未打印、未写入仓库）；采集器落盘自检与独立复扫均为 **0 命中**（审计目录 12 个文本文件，8 条规则）。

### 5 条命令结果（全部 exit 0，日志在 `coverage/`）

| 命令名 | 命令（均为候选 worktree 内执行） | exit | 日志关键结果 |
|---|---|---:|---|
| check-text | `node scripts/check-text.mjs` | 0 | `check-text PASSED（486 warning(s)）` |
| plugcheck | `node scripts/plugcheck.mjs` | 0 | `PASS name=@wfcj/dsh-job-board tools=18 routes=38` |
| smoke-client | `node scripts/client-render-smoke.mjs` | 0 | `PASS client-render-smoke：114/114 项（插件 v2.10.2）` |
| unit-test | `node --test test/worker/*.test.mjs`（完整文件清单见 `commands/commands.json`） | 0 | `tests 952 / pass 949 / fail 0 / cancelled 0 / skipped 3 / todo 0` |
| pack-check | `node scripts/worker/pack-check.mjs` | 0 | `PASS — @wfcj/dsh-job-board@2.10.2，69 文件 / 1482266 B（unpacked 2739685 B），解包全文本扫描 0 命中` |

> 说明：audit-collect 的 5 条命令是反证证据命令，**不是**完整发布门禁；它未运行 `check-identifiers --require-rules`（仅用规则做落盘后自检）、`check-text --require-git`、`check-release-audit --strict`、真实共享盘 `--require-share`、完整 `npm run smoke`、真机 D1–D8 与 UI/读屏走查。

### 当前证据目录文件（12 个骨架/日志文件 + 本备忘）

```text
scope/base-head.txt              scope/changed-files.txt       scope/changed-paths.diff
commands/commands.json           commands/results.jsonl
coverage/check-text.log          coverage/plugcheck.log        coverage/smoke-client.log
coverage/unit-test.log           coverage/pack-check.log
counterproof/paths.json          counterproof/summary.json
W4b-evidence-todo.md（本文件）
```

`counterproof/paths.json` 为 67 个文件 × 1 条占位路径，全部 `status: "UNKNOWN"`（id/description/evidence 为空）；`counterproof/summary.json` 为 `executed=0, unexecuted=0, unknown=67, notApplicable=0, verdict="BLOCKED"`，无 `freshly_executed`/`carried_over`。**本骨架不是反证结论，不得当作 PASS 使用。**

### 与 release 门禁的差距（只读复核）

```text
node scripts/check-release-audit.mjs --strict
exit=1
```

当前真实失败项：

1. 缺少 `docs/audit-2.10.2/summary.md`（尚无正式汇总与 D 矩阵）；
2. `counterproof/summary.json` 的 `verdict` 为 `BLOCKED`，必须完成 `paths.json` 取证后才能改写为 PASS；
3. 严格模式要求本版本真机新执行（`freshly_executed > 0` 且 `carried_over === 0`），当前缺少这两个字段，且没有用户批准的 `release-waiver.json`。

上述为**证据尚未到位**的预期红灯，不是候选代码/门禁缺陷；未伪造 summary、未填 PASS、未写 waiver。

## 二、W4b 待补证据清单（需 tester / Lead 提供，独立核验后我方可入档）

### A. 真机 D1–D8 矩阵（全部以 2.10.2 最终候选真实新执行）

行定义与四列表头可参考 `docs/audit-2.10.1/summary.md` 的“D 矩阵”表（仅为格式模板）；**禁止沿用 2.10.1 的 PASS 结论、旧 task_id、旧 remote_id 或旧结果充当 2.10.2 新证据**。行语义：

| 行 | 维度（角色无关描述） |
|---|---|
| D1 | 本机 exec（host / 本地等价） |
| D2 | 远端 worker exec scriptPath |
| D3 | 远端 worker agent 默认模型 |
| D4 | 远端 worker agent 本机模型 |
| D5 | 远端 worker agent 云模型 |
| D6 | 第二远端 worker agent |
| D7 | 远端 worker 不存在模型（预期 `agent-model-unavailable` 口径） |
| D8 | 远端 worker 版本探针（多机 `plugin=2.10.2` 等） |

每个 D 行请提供可核对的证据记录，至少包含：

- `task_id`：真实任务标识/名称；
- `status`：真实结果（PASS/FAIL/BLOCKED 等；不得用 UNKNOWN；不得把未执行写 PASS）；
- `note`：结果摘要（执行时间、角色/环境、期望与实际、失败或阻断时必须写明实质原因）；
- `remote_id`：远端任务号（如维护通道返回的 remote task id；本机任务注明 N/A）；
- 以及 `fresh_for: "2.10.2"` 的版本绑定信息（填 `counterproof/summary.json` 时用于核对新鲜度）。

口径要求：

- 只登记本轮在最终候选上**真实重新执行**的结果；`freshly_executed` / `carried_over` 必须按真实统计，目标为全量新跑（fresh > 0 且 carried_over = 0）；不能把 2.10.1 沿用项写成 fresh。
- 若某行确实无法执行而只能 BLOCKED：必须在备注列写明实质原因，并在 `summary.md` 明确标 BLOCKED；是否接受局部/豁免属发布决策，须由 Lead/用户明确给出依据与合法版本绑定的 `release-waiver.json`，**不由审查者自填**；不得将 BLOCKED 写成 PASS，不得出现 UNKNOWN。

### B. 真实共享盘严格校验

- 由持有真实共享盘的发布机/Lead 执行：设置真实 `DSH_SHARE_DIR` 后运行 `node scripts/deploy/check-deploy-defaults.mjs --require-share`（或 `DSH_REQUIRE_SHARE=1` 等价严格模式）；不得用 `--allow-share-skip`/`DSH_ALLOW_SHARE_SKIP=1` 代替。
- 提供：完整退出码、stdout 关键行（应显示通过/镜像校验结果，而非 SKIP）、13 个镜像脚本 + 2 个重启脚本/升级 prep 脚本与升级包版本/哈希核对结果、执行时间与环境（无需提供真实共享盘绝对路径）。
- 本轮未执行该检查，以免触碰共享目录；此为发布阻断缺口。

### C. UI 走查与负向门禁证据

- 真实 GUI/桌面与窄屏、浅色/深色主题、桌宠键盘（Enter/Space/Escape、折叠/展开）走查结果；读屏/可聚焦性走查记录（执行人、时间、是否通过、发现项）。
- 关键负向门禁的截图或日志与 exit/判定：桌宠主题事件白名单、模型 key 稳定、`worker_control approve` 缺失/空白/跨机拒绝、health uptime 展示、需展示的拒绝提示与无越权写入证据。
- 任何未执行的项须标 BLOCKED/未覆盖，不能写 PASS；截图/日志可外部提供路径或粘贴，待我复核后摘要入档。

### D. 包产物证据

- 在最终 `eae9904` 实际执行 `npm pack --dry-run --json` 或生成发布 tarball 后的文件列表、文件数、体积与 **SHA-256**；与 pack-check 结果（69 文件 / 1,482,266 B / unpacked 2,739,685 B）交叉核对；确认 tarball 不包含 `docs/audit-*`、规则文件、临时/覆盖文件。
- 若发布包由 W4b 实际生成，请给出 tarball 路径（只读核对）与哈希；本轮不自行发布、不写共享盘。

### E. 完整门禁 / smoke / identifiers 复跑日志（最终候选、干净环境）

- 真实共享盘校验齐全后的完整 `DSH_SHARE_DIR=<真实路径> npm run gate`（或等价严格 gate）exit 0 日志；
- `npm run smoke` 的完整日志（期望 15/15 PASS，`dispatch-recovery-smoke` 为设计内 legacy SKIP；记录真实 exit 与用例清单）；
- `node scripts/worker/check-identifiers.mjs --require-rules`（期望 tracked 文件全扫 0 命中；提供文件数/命中数，不打印真实规则）、`node scripts/worker/check-text.mjs --require-git`、`node scripts/worker/pack-check.mjs --require-rules`；
- `node scripts/check-maintenance-rules.mjs` 10/10 与 `npm test`（期望 952/949/0/3）；
- 备注：此前 W4 临时克隆 smoke 首轮曾出现一次与增量无关的 `state-file-smoke` 瞬态失败（14/15；隔离与连续复跑 16/16），W4b 必须在最终环境干净复跑并留存真实日志，不能沿用此前的 15/15 自述替代。

### F. GUI / 读屏 / POSIX 覆盖说明

- 明确哪些项目在本轮真机环境真实执行（Windows GUI/读屏、真实共享盘、多机升级/回滚、L3 真机）；如 POSIX 或真实读屏未实际执行，请标为未覆盖/待补，并说明是否由用户接受残余。不能以单元测试/渲染 smoke 代替真实 GUI 走查。

## 三、证据到位后的独立复核与入档步骤（待办，本轮不执行）

1. 核验 A–F 的日志/退出码/计数/哈希与候选 `eae9904` 一致；必要时只读复跑关键命令（不写共享盘、不发布）。
2. 填 `counterproof/paths.json`（67 个文件逐文件给出 id、description、真实 status、证据引用；状态词按文档约定，仅在有真实证据时记 EXECUTED）。
3. 根据逐路径与真机矩阵统计，独立填写 `counterproof/summary.json`（version 2.10.2、executed/unexecuted/unknown/notApplicable、freshly_executed、carried_over、verdict、reason、sources），确保计数与证据一致、无 UNKNOWN 遗留、不伪造。
4. 编写正式 `summary.md`：包含 D1–D8 真机矩阵（每格 task_id/status/note/remote_id）、门禁证据、W4/W4b 条件、残余风险与发布结论；不得出现 UNKNOWN；BLOCKED 行须在备注列写明实质原因。
5. 复跑 `node scripts/check-release-audit.mjs --strict`：仅当真实证据齐全且满足新鲜度/无 UNKNOWN/BLOCKED 说明等条件时方可 exit 0；若失败，如实报告为发布阻断，不放宽门禁、不自签 waiver。

## 四、本轮阻断与结论

- **audit-collect：exit 0**；5 条命令全部 exit 0；证据骨架真实落盘在 `docs/audit-2.10.2/`，候选 `git status --porcelain` 仅显示该未跟踪目录，未修改源码/测试/配置。
- **W4b 证据尚未完成**：`check-release-audit --strict` 当前 exit 1（缺 `summary.md`、`verdict=BLOCKED`、缺真机新鲜度）；D1–D8 真实矩阵、真实共享盘严格校验、UI/读屏走查、负向证据、包哈希与完整门禁/smoke 日志均待 tester/Lead 补齐。
- 未发现候选代码/门禁的新真实缺陷（本轮仅做证据采集与只读核验）；发布仍需用户授权，禁止在证据入档与严格门禁通过前 push/tag/publish。
